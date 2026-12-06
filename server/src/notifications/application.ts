import type { NotificationRouteDependencies } from "./notificationRoutes.js";
import { createEmailStore, type EmailDatabase } from "./store.js";
import { createEmailAdminStore } from "./settingsStore.js";
import { createEmailScheduler, type EmailSchedulerDependencies } from "./scheduler.js";
import {
  createEmailWorker,
  type EmailDigestRevalidator,
  type EmailTaskRevalidator,
} from "./worker.js";
import { createSmtpService, type EmailConfig, type EmailTransport } from "./transport.js";
import { createNotificationLoop } from "./runtime.js";

export type NotificationApplicationRoutes = Pick<
  NotificationRouteDependencies,
  "store" | "deliveries" | "services"
>;
export interface NotificationApplicationDependencies {
  config: EmailConfig;
  database: EmailDatabase;
  domain: {
    readTasks: EmailSchedulerDependencies["readTasks"];
    revalidate: EmailTaskRevalidator;
    revalidateDigest?: EmailDigestRevalidator;
  };
  getTimeZone(): Promise<string>;
  transport?: EmailTransport;
  onFailure?: (operation: "schedule" | "worker") => void;
}
export interface NotificationApplication {
  routes: NotificationApplicationRoutes;
  start(): void;
  stop(): Promise<void>;
}

/** No global pool/environment: boot explicitly supplies the current authorised domain readers. */
export function createNotificationApplication(
  deps: NotificationApplicationDependencies
): NotificationApplication {
  const store = createEmailAdminStore(deps.database);
  const outbox = createEmailStore(deps.database);
  const transport = deps.transport ?? createSmtpService(deps.config);
  const loadSettings = async () => {
    const [settings, timeZone] = await Promise.all([store.read(), deps.getTimeZone()]);
    return { ...settings, timeZone };
  };
  const scheduler = createEmailScheduler({
    mode: deps.config.mode,
    store: outbox,
    loadSettings,
    readTasks: (type) => deps.domain.readTasks(type),
  });
  const worker = createEmailWorker({
    mode: deps.config.mode,
    appUrl: deps.config.appUrl,
    store: outbox,
    transport,
    loadSettings,
    revalidate: (task) => deps.domain.revalidate(task),
    revalidateDigest: deps.domain.revalidateDigest?.bind(deps.domain),
  });
  const loop = createNotificationLoop({
    mode: deps.config.mode,
    scheduler,
    worker,
    onFailure: deps.onFailure,
  });
  let stopping: Promise<void> | undefined;
  return {
    routes: {
      store,
      deliveries: outbox,
      services: {
        mode: deps.config.mode,
        appUrl: deps.config.appUrl,
        getTimeZone: deps.getTimeZone,
      },
    },
    start: () => loop.start(),
    stop: () => (stopping ??= loop.stop().finally(() => transport.close())),
  };
}
