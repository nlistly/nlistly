import type { EmailMode } from "@nlistly/shared";
import type { EmailScheduler } from "./scheduler.js";
import type { EmailWorker } from "./worker.js";

export interface NotificationLoopDependencies {
  mode: EmailMode;
  scheduler: EmailScheduler;
  worker: EmailWorker;
  onFailure?: (operation: "schedule" | "worker") => void;
}
export interface NotificationLoop {
  start(): void;
  stop(): Promise<void>;
}

/** Process lifecycle only; durable delivery state remains in the database. */
export function createNotificationLoop(deps: NotificationLoopDependencies): NotificationLoop {
  if (deps.mode === "disabled") return { start() {}, async stop() {} };
  let started = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<boolean> | undefined;
  let lastSchedule = Number.NEGATIVE_INFINITY;

  function report(operation: "schedule" | "worker") {
    try {
      deps.onFailure?.(operation);
    } catch {
      /* Diagnostics cannot halt delivery recovery. */
    }
  }
  async function run(): Promise<boolean> {
    const instant = Date.now();
    let failed = false;
    if (instant - lastSchedule >= 60_000 || instant < lastSchedule) {
      lastSchedule = instant;
      try {
        await deps.scheduler.tick(new Date(instant));
      } catch {
        failed = true;
        report("schedule");
      }
    }
    if (started) {
      try {
        return (await deps.worker.runOnce()) > 0 && !failed;
      } catch {
        report("worker");
      }
    }
    return false;
  }
  function launch() {
    if (!started) return;
    const current = run();
    inFlight = current;
    void current.then((hasWork) => {
      if (inFlight === current) inFlight = undefined;
      if (started) {
        // One fresh serial claim per turn, yielding to I/O/shutdown even while
        // backlogged. Only idle/error turns pay the polling backoff.
        timer = setTimeout(launch, hasWork ? 0 : 2_000);
        timer.unref?.();
      }
    });
  }
  return {
    start() {
      if (started || closed) return;
      started = true;
      launch();
    },
    async stop() {
      closed = true;
      started = false;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      await inFlight;
    },
  };
}
