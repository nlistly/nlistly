import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmailDatabase } from "../store.js";
import { readEmailConfig } from "../transport.js";
import { defaultEvent } from "../settings.js";

afterEach(() => vi.useRealTimers());

describe("notification application composition", () => {
  it("exposes only guarded-route dependencies and keeps disabled startup inert", async () => {
    vi.useFakeTimers();
    const { createNotificationApplication } = await import("../application.js");
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const database: EmailDatabase = { query, transaction: (work) => work(database) };
    const domain = { readTasks: vi.fn(async () => []), revalidate: vi.fn(async () => null) };
    const getTimeZone = vi.fn(async () => "Australia/Adelaide");
    const transport = { send: vi.fn(async () => ({ state: "accepted" as const })), close: vi.fn() };
    const application = createNotificationApplication({
      config: readEmailConfig({}),
      database,
      domain,
      getTimeZone,
      transport,
    });
    application.start();
    application.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(query).not.toHaveBeenCalled();
    expect(getTimeZone).not.toHaveBeenCalled();
    expect(domain.readTasks).not.toHaveBeenCalled();
    expect(domain.revalidate).not.toHaveBeenCalled();
    expect(transport.send).not.toHaveBeenCalled();
    expect(Object.keys(application.routes).sort()).toEqual(["deliveries", "services", "store"]);
    expect(application.routes.services).toMatchObject({
      mode: "disabled",
      appUrl: "https://nlistly.example",
    });
    expect(await application.routes.store.read()).toMatchObject({
      events: expect.any(Array),
      template: expect.any(Object),
    });
    expect(await application.routes.services.getTimeZone()).toBe("Australia/Adelaide");
    await application.stop();
    await application.stop();
    expect(transport.close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("connects current domain readers to scheduling/revalidation and previews without sending", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-12T00:00:00Z"));
    const { createNotificationApplication } = await import("../application.js");
    const task = { type: "panel_assigned" as const, key: "17", recipientId: 5 };
    const settings = [
      { ...defaultEvent("panel_assigned"), enabled: true, cadence: "immediate" },
      { ...defaultEvent("screen_cvs"), enabled: true, cadence: "daily", time: "00:00" },
    ];
    const completions: unknown[][] = [];
    let claimed = false;
    const query = vi.fn<EmailDatabase["query"]>(async (statement, values) => {
      if (statement.startsWith("SELECT setting_key"))
        return {
          rows: settings.map((value) => ({
            setting_key: value.type,
            value,
            version: value.version,
          })),
          rowCount: settings.length,
        };
      if (statement.startsWith("SELECT id FROM email_outbox")) return { rows: [], rowCount: 0 };
      if (statement.startsWith("SELECT * FROM email_outbox")) {
        if (claimed) return { rows: [], rowCount: 0 };
        claimed = true;
        return {
          rows: [
            {
              id: 1,
              event_type: "panel_assigned",
              recipient_id: 5,
              state: "queued",
              attempts: 0,
              tasks: [task],
              window_key: "immediate",
              message_id: "<fixture@example.test>",
              reason: null,
              created_at: new Date(),
              updated_at: new Date(),
            },
          ],
          rowCount: 1,
        };
      }
      if (statement.startsWith("SELECT")) throw new Error("Unexpected synthetic query");
      if (statement.startsWith("UPDATE email_outbox SET state = $1"))
        completions.push([...(values ?? [])]);
      return { rows: [], rowCount: 1 };
    });
    const database: EmailDatabase = { query, transaction: (work) => work(database) };
    const domain = {
      readTasks: vi.fn(async () => []),
      revalidate: vi.fn(async () => ({
        recipient: {
          id: 5,
          name: "Fictional Panellist",
          email: "employee5@example.test",
          active: true,
        },
        item: { title: "Own scheduled interview", path: "/" },
      })),
    };
    const transport = { send: vi.fn(async () => ({ state: "accepted" as const })), close: vi.fn() };
    const application = createNotificationApplication({
      config: readEmailConfig({ EMAIL_MODE: "preview" }),
      database,
      domain,
      getTimeZone: async () => "UTC",
      transport,
    });
    application.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(domain.readTasks).toHaveBeenCalledWith("screen_cvs");
    expect(domain.revalidate).toHaveBeenCalledWith(task);
    expect(completions.some((values) => values[0] === "preview")).toBe(true);
    expect(transport.send).not.toHaveBeenCalled();
    await application.stop();
    expect(transport.close).toHaveBeenCalledTimes(1);
  });
});
