import { createApp } from "./app.js";
import type { Server } from "node:http";
import { db, pool } from "../db/index.js";
import { createNotificationBootstrap } from "../notifications/bootstrap.js";
import { createPostgresEmailDatabase } from "../notifications/store.js";
import { createInstallationStore } from "../installation/store.js";
import { BoundedSessionStore } from "../auth/sessionStore.js";
import { createPushApplication } from "../push/application.js";
import { readPushConfig } from "../push/config.js";
import { createPushSessions } from "../push/sessions.js";
import { createPushTaskDomain } from "../notifications/domain.js";

const notifications = createNotificationBootstrap({
  database: db,
  mailDatabase: createPostgresEmailDatabase(pool),
  environment: process.env,
  onFailure: (operation) => console.warn(`Email ${operation} failed; background work will retry.`),
});
const sessionStore = new BoundedSessionStore();
const push = createPushApplication({
  config: readPushConfig(process.env),
  database: createPostgresEmailDatabase(pool),
  domain: createPushTaskDomain(db),
  sessions: createPushSessions(sessionStore),
  onFailure: (operation) => console.warn(`Push ${operation} failed; background work will retry.`),
});
const installation = createInstallationStore(pool);
let workersStarted = false;
let shuttingDown = false;
async function startWhenReady(): Promise<void> {
  if (shuttingDown || workersStarted) return;
  if ((await installation.status()).state !== "ready" || shuttingDown || workersStarted) return;
  notifications.start();
  push.start();
  workersStarted = true;
}
// Existing installations retain their forward-upgrade path. An unreachable or
// incomplete database must not prevent the protected diagnostic UI from starting.
try {
  await installation.upgradeExisting();
} catch {
  console.warn("Database installation or upgrade requires attention.");
}
const app = createApp({
  notifications: notifications.routes,
  push,
  sessionStore,
  installation,
  onInstallationReady: startWhenReady,
});
const port = Number(process.env.PORT ?? 3000);
const listeners: Server[] = [];

listeners.push(
  app.listen(port, () => {
    console.log(`nlistly API listening on http://localhost:${port}`);
    void startWhenReady().catch(() =>
      console.warn("Background startup is waiting for database readiness.")
    );
  })
);

let recovery: Promise<void> | undefined;
const recoveryTimer = setInterval(() => {
  if (shuttingDown || workersStarted || recovery) return;
  recovery = (async () => {
    try {
      await installation.upgradeExisting();
      await startWhenReady();
    } catch {
      /* Safe diagnostics remain available; never reset or replay unknown DDL. */
    }
  })().finally(() => {
    recovery = undefined;
  });
}, 10_000);
recoveryTimer.unref();

let stopping: Promise<void> | undefined;
function shutdown(): Promise<void> {
  return (stopping ??= (async () => {
    shuttingDown = true;
    clearInterval(recoveryTimer);
    const draining = [notifications.stop(), push.stop()];
    const closing = listeners.map(
      (listener) =>
        new Promise<void>((resolve, reject) => {
          listener.close((error) => (error ? reject(error) : resolve()));
        })
    );
    const results = await Promise.allSettled([
      ...draining,
      ...closing,
      ...(recovery ? [recovery] : []),
    ]);
    try {
      await pool.end();
    } finally {
      sessionStore.close();
    }
    if (results.some((result) => result.status === "rejected"))
      throw new Error("Shutdown operation failed");
  })().catch(() => {
    console.error("nlistly shutdown failed.");
    process.exitCode = 1;
  }));
}
process.once("SIGTERM", () => {
  void shutdown();
});
process.once("SIGINT", () => {
  void shutdown();
});
