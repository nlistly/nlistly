import type { EmailTask, EmailEventType, EmailEventSetting, EmailMode } from "@nlistly/shared";
import { enqueueEmail, type EmailSqlSession, type EmailStore } from "./store.js";
import type { LoadedEmailSettings } from "./worker.js";
import { dueWindow } from "./schedule.js";

export const DIGEST_SELECTOR_KEY = "@digest-current";
/** Stable assignment revision key prevents duplicate business-command retries. Never sends inside the transaction. */
export function enqueueImmediateEmail(
  tx: EmailSqlSession,
  input: { task: EmailTask; eventKey: string; now: Date },
  settings: EmailEventSetting[]
): Promise<boolean> {
  const event = settings.find((e) => e.type === input.task.type);
  if (!event?.enabled || event.cadence !== "immediate") return Promise.resolve(false);
  return enqueueEmail(tx, {
    eventType: input.task.type,
    recipientId: input.task.recipientId,
    eventKey: input.eventKey,
    windowKey: "immediate",
    tasks: [input.task],
    now: input.now,
  });
}
export interface EmailSchedulerDependencies {
  mode: EmailMode;
  store: Pick<EmailStore, "enqueue">;
  loadSettings(): Promise<LoadedEmailSettings>;
  /** Return ONLY actual panel/notes owners, assigned eligible recruiters, or named eligible hiring manager.
   * Must use same outstanding-work/scope predicates as home actions. No departmental fallback. */
  readTasks(type: EmailEventType): Promise<readonly EmailTask[]>;
}
export interface EmailScheduler {
  tick(now?: Date): Promise<number>;
}
function grouped(tasks: readonly EmailTask[]): Map<number, EmailTask[]> {
  const result = new Map<number, Map<string, EmailTask>>();
  for (const task of tasks) {
    if (
      !Number.isSafeInteger(task.recipientId) ||
      task.recipientId < 1 ||
      !task.key ||
      task.key === DIGEST_SELECTOR_KEY ||
      task.key.length > 191
    )
      throw new Error("Invalid scheduled email task");
    const bucket = result.get(task.recipientId) ?? new Map<string, EmailTask>();
    bucket.set(`${task.type}:${task.key}`, task);
    result.set(task.recipientId, bucket);
  }
  return new Map([...result].map(([id, bucket]) => [id, [...bucket.values()]]));
}
export function createEmailScheduler(deps: EmailSchedulerDependencies): EmailScheduler {
  return {
    async tick(now = new Date()) {
      if (deps.mode === "disabled") return 0;
      const { timeZone, events, template } = await deps.loadSettings();
      const digestWindow = dueWindow(template.digest, now, timeZone);
      const digestTasks: EmailTask[] = [];
      let count = 0;
      for (const event of events) {
        if (!event.enabled || event.cadence === "disabled") continue;
        if (event.type === "induction_work" && event.cadence !== "digest") continue;
        const window = dueWindow(event, now, timeZone);
        const digest = digestWindow && (event.cadence === "digest" || event.includeInDigest);
        if (!window && !digest) continue;
        const tasks = await deps.readTasks(event.type);
        if (tasks.some((t) => t.type !== event.type))
          throw new Error("Task reader returned a different event type");
        if (window)
          for (const [recipientId, refs] of grouped(tasks))
            if (
              await deps.store.enqueue({
                eventType: event.type,
                eventKey: "scheduled",
                recipientId,
                windowKey: `${timeZone}:${window.key}`,
                tasks: refs,
                now,
              })
            )
              count++;
        if (digest) for (const task of tasks) digestTasks.push(task);
      }
      if (digestWindow)
        for (const [recipientId, refs] of grouped(digestTasks))
          if (
            await deps.store.enqueue({
              eventType: "digest",
              eventKey: "digest",
              recipientId,
              windowKey: `${timeZone}:${digestWindow.key}`,
              tasks:
                refs.length > 5000
                  ? [...new Set(refs.map((ref) => ref.type))].map((type) => ({
                      type,
                      recipientId,
                      key: DIGEST_SELECTOR_KEY,
                    }))
                  : refs,
              now,
            })
          )
            count++;
      return count;
    },
  };
}
