import { PUSH_EVENT_TYPES } from "@nlistly/shared";
import type { PushTaskDomain } from "../notifications/domain.js";
import type { PushStore, StoredPushSubscription } from "./store.js";
import type { PushTransport } from "./transport.js";

export interface PushWorkerDependencies {
  store: PushStore;
  domain: PushTaskDomain;
  transport: PushTransport;
  isSessionActive(hash: string): Promise<boolean>;
  clock?: () => Date;
}

export function createPushWorker(deps: PushWorkerDependencies) {
  const clock = deps.clock ?? (() => new Date());
  function retryAt(attempts: number, error?: unknown): Date {
    const now = clock().getTime();
    let after = now + Math.min(3_600_000, 30_000 * 2 ** (attempts - 1));
    const headers = error && typeof error === "object" && "headers" in error ? error.headers : null;
    const value =
      headers && typeof headers === "object" && "retry-after" in headers
        ? headers["retry-after"]
        : null;
    if (typeof value === "string") {
      const instant = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
      if (Number.isFinite(instant)) after = Math.max(after, instant);
    }
    // Beyond the six-hour queue budget the receipt will cancel, never send early
    // merely to clamp a provider's longer Retry-After.
    return new Date(Math.min(after, now + 21_600_001));
  }
  return {
    async scan(): Promise<void> {
      await deps.store.cleanup(clock());
      for (const subscription of await deps.store.activeSubscriptions(clock())) {
        if (!(await deps.isSessionActive(subscription.sessionHash))) {
          await deps.store.revokeSession(subscription.sessionHash);
          continue;
        }
        for (const type of PUSH_EVENT_TYPES) {
          if (type === "induction_work") continue;
          const tasks = subscription.events.includes(type)
            ? await deps.domain.readTasks(subscription.employeeId, type)
            : [];
          await deps.store.reconcile(subscription, type, tasks, clock());
        }
      }
    },
    async runOnce(): Promise<number> {
      const delivery = await deps.store.claim(clock());
      if (!delivery) return 0;
      const activationId =
        delivery.type === "induction_work" ? (delivery.key.split(":")[2] ?? "") : undefined;
      const currentSubscription = () =>
        deps.store.currentSubscription(
          delivery.subscriptionId,
          delivery.revision,
          clock(),
          activationId
        );
      let subscription: StoredPushSubscription | null;
      try {
        subscription = await currentSubscription();
        if (
          !subscription ||
          !subscription.events.includes(delivery.type) ||
          !(await deps.isSessionActive(subscription.sessionHash)) ||
          !(await deps.domain.revalidate({
            type: delivery.type,
            key: delivery.key,
            recipientId: subscription.employeeId,
          }))
        ) {
          await deps.store.finish(delivery, "cancelled", clock());
          return 1;
        }
        // Scope reads can wait. Recheck the subscription/session immediately
        // before dispatch; already-started network sends cannot be recalled.
        subscription = await currentSubscription();
        if (
          !subscription ||
          !subscription.events.includes(delivery.type) ||
          !(await deps.isSessionActive(subscription.sessionHash))
        ) {
          await deps.store.finish(delivery, "cancelled", clock());
          return 1;
        }
      } catch {
        // No provider call began: this failure is safe to retry, unlike a timeout
        // during sending or a failed acceptance-state commit afterwards.
        await deps.store.finish(
          delivery,
          delivery.attempts < 5 ? "retry" : "failed",
          clock(),
          retryAt(delivery.attempts)
        );
        return 1;
      }
      try {
        await deps.transport.send(subscription, delivery.id);
      } catch (error) {
        const code =
          error &&
          typeof error === "object" &&
          "statusCode" in error &&
          typeof error.statusCode === "number"
            ? error.statusCode
            : undefined;
        if (code === 404 || code === 410) {
          await deps.store.removeSubscription(subscription.id, subscription.revision);
        } else if (
          (code === 429 || (code !== undefined && code >= 500 && code <= 599)) &&
          delivery.attempts < 5
        ) {
          await deps.store.finish(delivery, "retry", clock(), retryAt(delivery.attempts, error));
        } else {
          await deps.store.finish(delivery, code === undefined ? "ambiguous" : "failed", clock());
        }
        return 1;
      }
      // A successful provider request followed by a failed state write is uncertain,
      // not a transport failure. Let lease recovery preserve that distinction.
      await deps.store.finish(delivery, "accepted", clock());
      return 1;
    },
  };
}
export type PushWorker = ReturnType<typeof createPushWorker>;
