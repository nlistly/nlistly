import type {
  EmailEventSetting,
  EmailTemplate,
  EmailMode,
  EmailTask,
  EmailRecipient,
  EmailRenderItem,
} from "@nlistly/shared";
import type { EmailStore, ClaimedEmail } from "./store.js";
import { DIGEST_CONTENT } from "./settings.js";
import { type EmailTransport, SendFailure, validMailbox } from "./transport.js";
import { renderEmail } from "./templates.js";
import { DIGEST_SELECTOR_KEY } from "./scheduler.js";
export interface LoadedEmailSettings {
  timeZone: string;
  events: EmailEventSetting[];
  template: EmailTemplate;
}
export interface RevalidatedEmailTask {
  recipient: EmailRecipient;
  item: EmailRenderItem;
}
/** Must use current active/app-enabled recipient + role/scope + actual named ownership/panel + outstanding predicate. */
export type EmailTaskRevalidator = (task: EmailTask) => Promise<RevalidatedEmailTask | null>;
export type EmailDigestRevalidator = (
  recipientId: number,
  types: readonly EmailEventSetting["type"][]
) => Promise<{
  recipient: EmailRecipient;
  items: EmailRenderItem[];
  total: number;
  overflowLinks: EmailRenderItem[];
} | null>;
export interface EmailWorkerDependencies {
  mode: EmailMode;
  appUrl: string;
  store: EmailStore;
  transport: EmailTransport;
  loadSettings(): Promise<LoadedEmailSettings>;
  revalidate: EmailTaskRevalidator;
  revalidateDigest?: EmailDigestRevalidator;
  clock?: () => Date;
}
/** Dispatch budget, not a delivery SLA. Age is anchored to original enqueue time;
 * retries never renew it or revive terminal rows. */
export const SCHEDULED_DISPATCH_MAX_AGE_MS = 6 * 60 * 60 * 1000;
export interface EmailWorker {
  runOnce(): Promise<number>;
}
export function createEmailWorker(deps: EmailWorkerDependencies): EmailWorker {
  const now = deps.clock ?? (() => new Date());
  async function finish(
    row: ClaimedEmail,
    state: "retry" | "failed" | "ambiguous",
    reason: string
  ) {
    const instant = now();
    if (state === "retry" && row.attempts >= 5)
      return deps.store.finish(row.id, row.leaseToken, "failed", "retry_limit_reached", instant);
    if (state === "retry")
      return deps.store.finish(
        row.id,
        row.leaseToken,
        state,
        reason,
        instant,
        new Date(+instant + Math.min(3600000, 30000 * 2 ** Math.max(0, row.attempts - 1)))
      );
    return deps.store.finish(row.id, row.leaseToken, state, reason, instant);
  }
  return {
    async runOnce() {
      if (deps.mode === "disabled") return 0;
      const settings = await deps.loadSettings();
      const rows = await deps.store.claim(now(), 1); // bounded serial send; lease cannot age behind a batch
      for (const row of rows) {
        if (
          row.windowKey !== "immediate" &&
          +now() - Date.parse(row.createdAt) > SCHEDULED_DISPATCH_MAX_AGE_MS
        ) {
          await deps.store.finish(
            row.id,
            row.leaseToken,
            "cancelled",
            "schedule_window_expired",
            now()
          );
          continue;
        }
        const current: RevalidatedEmailTask[] = [];
        const selectors =
          row.eventType === "digest" && row.tasks.some((task) => task.key === DIGEST_SELECTOR_KEY);
        let digest: Awaited<ReturnType<EmailDigestRevalidator>> = null;
        try {
          const types = new Set<EmailEventSetting["type"]>();
          for (const task of row.tasks) {
            const event = settings.events.find((e) => e.type === task.type);
            if (
              !event?.enabled ||
              (task.type === "induction_work" &&
                (row.eventType !== "digest" || event.cadence !== "digest")) ||
              event.cadence === "disabled" ||
              (row.eventType === "digest" &&
                event.cadence !== "digest" &&
                !event.includeInDigest) ||
              (row.windowKey === "immediate" && event.cadence !== "immediate")
            )
              continue;
            if (selectors) {
              if (task.key !== DIGEST_SELECTOR_KEY || task.recipientId !== row.recipientId)
                throw new Error("Invalid digest selector");
              types.add(task.type);
              continue;
            }
            const item = await deps.revalidate(task);
            if (
              item &&
              item.recipient.id === row.recipientId &&
              item.recipient.active &&
              validMailbox(item.recipient.email)
            )
              current.push(item);
          }
          if (types.size) {
            if (!deps.revalidateDigest) throw new Error("Digest revalidation unavailable");
            digest = await deps.revalidateDigest(row.recipientId, [...types]);
            if (
              digest &&
              (digest.recipient.id !== row.recipientId ||
                !digest.recipient.active ||
                !validMailbox(digest.recipient.email) ||
                !digest.total)
            )
              digest = null;
          }
        } catch {
          await finish(row, "retry", "revalidation_unavailable");
          continue;
        }
        if (!digest && !current.length) {
          await deps.store.finish(
            row.id,
            row.leaseToken,
            "cancelled",
            "no_current_relevant_work",
            now()
          );
          continue;
        }
        const recipient = digest?.recipient ?? current[0]!.recipient;
        // A concurrently changed address must not mix two recipient identities in one mail.
        if (current.some((item) => item.recipient.email !== recipient.email)) {
          await finish(row, "retry", "recipient_changed_during_revalidation");
          continue;
        }
        let rendered: ReturnType<typeof renderEmail>;
        try {
          const event =
            row.eventType === "digest"
              ? DIGEST_CONTENT
              : settings.events.find((e) => e.type === row.eventType)!;
          rendered = renderEmail(event, settings.template, {
            recipientName: recipient.name,
            eventName: row.eventType.replace(/_/g, " "),
            items: digest?.items ?? current.map((item) => item.item),
            total: digest?.total,
            overflowLinks: digest?.overflowLinks,
            appUrl: deps.appUrl,
          });
        } catch {
          await finish(row, "failed", "invalid_message_content");
          continue;
        }
        if (deps.mode === "preview") {
          await deps.store.finish(row.id, row.leaseToken, "preview", null, now());
          continue;
        }
        if (!(await deps.store.markSending(row.id, row.leaseToken, now()))) continue;
        let result: { state: "accepted" | "preview" };
        try {
          result = await deps.transport.send({
            ...rendered,
            to: recipient.email,
            messageId: row.messageId,
            logoMime: settings.template.logo?.mime,
          });
        } catch (error) {
          const failure =
            error instanceof SendFailure
              ? error
              : new SendFailure("ambiguous", "smtp_outcome_unknown");
          await finish(row, failure.state, failure.reason);
          continue;
        }
        // Never catch/retry this write after successful SMTP: restart recovery marks a stale sending row AMBIGUOUS.
        await deps.store.finish(row.id, row.leaseToken, result.state, null, now());
      }
      return rows.length;
    },
  };
}
