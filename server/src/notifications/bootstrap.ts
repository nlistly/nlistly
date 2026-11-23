import { eq } from "drizzle-orm";
import type { OrganisationDatabase } from "../db/organisation/organisation.js";
import { organisationControl } from "../db/schema.js";
import { createNotificationApplication, type NotificationApplication } from "./application.js";
import { createNotificationDomain } from "./domain.js";
import type { EmailDatabase } from "./store.js";
import { readEmailConfig, type EmailTransport } from "./transport.js";

export interface NotificationBootstrapOptions {
  database: OrganisationDatabase;
  mailDatabase: EmailDatabase;
  environment: Record<string, string | undefined>;
  transport?: EmailTransport;
  onFailure?: (operation: "schedule" | "worker") => void;
}

/** Entry-point composition: environment/pools are explicit and never read here implicitly. */
export function createNotificationBootstrap(
  options: NotificationBootstrapOptions
): NotificationApplication {
  const config = readEmailConfig(options.environment);
  return createNotificationApplication({
    config,
    database: options.mailDatabase,
    domain: createNotificationDomain(options.database),
    async getTimeZone() {
      const [control] = await options.database
        .select({ timeZone: organisationControl.timeZone })
        .from(organisationControl)
        .where(eq(organisationControl.id, 1));
      if (!control) throw new Error("Organisation setup is required before notifications can run.");
      return control.timeZone;
    },
    transport: options.transport,
    onFailure: options.onFailure,
  });
}
