import { afterEach, describe, expect, it, vi } from "vitest";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { createPostgresEmailDatabase, type EmailDatabase } from "../store.js";
import { readEmailConfig, type SmtpMessage } from "../transport.js";
import { defaultEvent, defaultTemplate } from "../settings.js";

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
  const postgresUrl = process.env.POSTGRES_TEST_DATABASE_URL;
  it.skipIf(!postgresUrl).each([true, false])(
    "dispatches through the real loop or retries a compact digest (reader present: %s)",
    async (withReader) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2030-01-01T09:00:00Z"));
      const { createNotificationApplication } = await import("../application.js");
      const fixture = await createRecruitmentPostgresFixture(postgresUrl!);
      try {
        await fixture.pool.query(
          `INSERT INTO employees (id,"firstName","lastName") VALUES (5,'Fictional','Operator')`
        );
        await fixture.pool.query(
          "INSERT INTO email_settings (setting_key,value,version,updated_by_employee_id,updated_at) VALUES ('induction_work',$1,1,5,$3),('template',$2,1,5,$3)",
          [
            JSON.stringify({ ...defaultEvent("induction_work"), enabled: true }),
            JSON.stringify({
              ...defaultTemplate(),
              digest: { cadence: "daily", time: "09:00", weekday: 1 },
            }),
            new Date(),
          ]
        );
        const send = vi.fn(async (_message: SmtpMessage) => ({ state: "accepted" as const }));
        const revalidateDigest = vi.fn(async () => ({
          recipient: {
            id: 5,
            name: "Fictional Operator",
            email: "operator@example.invalid",
            active: true,
          },
          items: Array.from({ length: 100 }, (_, i) => ({
            title: `Induction ${i + 1}`,
            path: `/induction/${i + 1}`,
          })),
          total: 5001,
          overflowLinks: [{ title: "Induction work", path: "/induction" }],
        }));
        const application = createNotificationApplication({
          config: { ...readEmailConfig({}), mode: "live" },
          database: createPostgresEmailDatabase(fixture.pool),
          domain: {
            readTasks: async () =>
              Array.from({ length: 5001 }, (_, i) => ({
                type: "induction_work",
                recipientId: 5,
                key: String(i + 1),
              })),
            revalidate: async () => null,
            ...(withReader ? { revalidateDigest } : {}),
          },
          getTimeZone: async () => "UTC",
          transport: { send, close: vi.fn() },
        });
        try {
          application.start();
          const rows = await vi.waitFor(async () => {
            const result = await fixture.pool.query("SELECT state,reason,tasks FROM email_outbox");
            expect(result.rows).toHaveLength(1);
            expect(result.rows[0]?.state).toMatch(/^(accepted|retry)$/);
            return result.rows;
          });
          expect(rows[0]?.tasks).toHaveLength(1);
          expect(rows[0]).toMatchObject(
            withReader
              ? { state: "accepted", reason: null }
              : { state: "retry", reason: "revalidation_unavailable" }
          );
          if (withReader) {
            expect(revalidateDigest).toHaveBeenCalledExactlyOnceWith(5, ["induction_work"]);
            expect(send).toHaveBeenCalledExactlyOnceWith(
              expect.objectContaining({
                to: "operator@example.invalid",
                subject: expect.stringContaining("5001 item(s)"),
                text: expect.stringContaining("4901 more item(s)"),
              })
            );
          } else {
            expect(send).not.toHaveBeenCalled();
          }
        } finally {
          await application.stop();
        }
      } finally {
        await fixture.cleanup();
      }
    },
    30_000
  );
});
