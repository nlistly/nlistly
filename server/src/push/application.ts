import type { RequestHandler } from "express";
import type { EmailDatabase } from "../notifications/store.js";
import { createNotificationLoop } from "../notifications/runtime.js";
import type { PushConfig } from "./config.js";
import { createPushStore } from "./store.js";
import { createPushWorker } from "./worker.js";
import type { PushTaskDomain } from "../notifications/domain.js";
import { createPushTransport, type PushTransport } from "./transport.js";
import type { PushSessions } from "./sessions.js";

export interface PushApplicationDependencies {
  config: PushConfig;
  database: EmailDatabase;
  domain: PushTaskDomain;
  sessions: PushSessions;
  transport?: PushTransport;
  clock?: () => Date;
  onFailure?: (operation: "schedule" | "worker") => void;
}
export interface PushRouteGuards {
  guards: RequestHandler[];
  username(request: Parameters<RequestHandler>[0]): string;
}

/** Independent channel with the same serial, minute-scan, drain-before-SQL lifecycle. */
export function createPushApplication(deps: PushApplicationDependencies) {
  const store = createPushStore(deps.database, deps.domain.readInductionWork);
  const worker = createPushWorker({
    store,
    domain: deps.domain,
    transport: deps.transport ?? createPushTransport(deps.config),
    isSessionActive: (hash) => deps.sessions.isActive(hash),
    clock: deps.clock,
  });
  const loop = createNotificationLoop({
    mode: deps.config.enabled ? "live" : "disabled",
    scheduler: {
      async tick() {
        await worker.scan();
        return 0;
      },
    },
    worker,
    onFailure: deps.onFailure,
  });
  return {
    routes: {
      config: deps.config,
      store,
      sessions: deps.sessions,
      domain: deps.domain,
      clock: deps.clock,
    },
    start: () => loop.start(),
    stop: () => loop.stop(),
    async revokeSession(sessionId: string): Promise<void> {
      const hash = deps.sessions.forget(sessionId);
      await store.revokeSession(hash);
    },
  };
}
export type PushApplication = ReturnType<typeof createPushApplication>;
export type PushApplicationRoutes = PushApplication["routes"];
