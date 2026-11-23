import { describe, expect, it, vi } from "vitest";
import type { db } from "../../db/index.js";
import { memoryDatabase } from "../../__tests__/fixtures/recruitmentTestDatabase.js";
import type { EmailDatabase } from "../store.js";

function fixture() {
  const control = memoryDatabase({
    organisation_control: [{ id: 1, timeZone: "Australia/Adelaide", revision: 1 }],
  });
  const query = vi.fn<EmailDatabase["query"]>(async () => ({ rows: [], rowCount: 0 }));
  const mailDatabase: EmailDatabase = { query, transaction: (work) => work(mailDatabase) };
  const transport = { send: vi.fn(async () => ({ state: "accepted" as const })), close: vi.fn() };
  return {
    control,
    database: control.database as unknown as typeof db,
    mailDatabase,
    query,
    transport,
  };
}

describe("explicit notification boot configuration", () => {
  it("uses the stored organisation zone and no hidden environment or database default", async () => {
    const { createNotificationBootstrap } = await import("../bootstrap.js");
    const f = fixture();
    const application = createNotificationBootstrap({
      database: f.database,
      mailDatabase: f.mailDatabase,
      environment: {},
      transport: f.transport,
    });
    expect(application.routes.services.mode).toBe("disabled");
    expect(await application.routes.services.getTimeZone()).toBe("Australia/Adelaide");
    f.control.rows.organisation_control![0]!.timeZone = "UTC";
    expect(await application.routes.services.getTimeZone()).toBe("UTC");
    f.control.rows.organisation_control = [];
    await expect(application.routes.services.getTimeZone()).rejects.toThrow(/organisation setup/i);
    await application.stop();
  });

  it("fails closed on invalid live configuration before constructing a usable service", async () => {
    const { createNotificationBootstrap } = await import("../bootstrap.js");
    const f = fixture();
    expect(() =>
      createNotificationBootstrap({
        database: f.database,
        mailDatabase: f.mailDatabase,
        environment: { EMAIL_MODE: "live" },
        transport: f.transport,
      })
    ).toThrow(/EMAIL_TENANT_ID/);
    expect(f.query).not.toHaveBeenCalled();
    expect(f.control.operations).toEqual([]);
  });
});
