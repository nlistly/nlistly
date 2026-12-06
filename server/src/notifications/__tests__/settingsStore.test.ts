import { describe, it, expect } from "vitest";
import { validateEventSetting, validateTemplate, createEmailAdminStore } from "../settingsStore.js";
import type { EmailDatabase } from "../store.js";
import { defaultEvent, defaultTemplate } from "../settings.js";
describe("audited email settings", () => {
  it("registers induction email disabled and rejects standalone delivery", () => {
    const event = defaultEvent("induction_work");
    expect(event).toMatchObject({ enabled: false, cadence: "digest" });
    expect(validateEventSetting("induction_work", { ...event, enabled: true })).toMatchObject({
      enabled: true,
      cadence: "digest",
    });
    expect(() => validateEventSetting("induction_work", { ...event, cadence: "daily" })).toThrow(
      "Unsupported event cadence"
    );
  });
  it.each([
    ["event", false],
    ["event", true],
    ["template", false],
    ["template", true],
  ] as const)(
    "persists only mutable %s content (legacy=%s) while retaining complete audit snapshots",
    async (kind, legacy) => {
      const initial = kind === "event" ? defaultEvent("screen_cvs") : defaultTemplate();
      const { version: _version, ...content } = initial;
      const mutable: Record<string, unknown> = { ...content };
      delete mutable.type;
      const persisted = legacy ? { ...initial, version: 999 } : mutable;
      const calls: { sql: string; params: unknown[] }[] = [];
      const db: EmailDatabase = {
        async query(sql, params = []) {
          calls.push({ sql, params: [...params] });
          if (sql.includes("FROM organisation_control")) return { rows: [{ id: 1 }], rowCount: 1 };
          if (sql.includes("FROM employees"))
            return {
              rows: [{ id: 73, namecode: "admin.fixture", securityRole: "admin", disabled: false }],
              rowCount: 1,
            };
          if (sql.startsWith("SELECT"))
            return {
              rows: [
                {
                  setting_key: kind === "event" ? "screen_cvs" : "template",
                  version: 1,
                  value: persisted,
                },
              ],
              rowCount: 1,
            };
          return { rows: [], rowCount: 1 };
        },
        transaction: (work) => work(db),
      };
      const store = createEmailAdminStore(db);
      const after =
        kind === "event"
          ? await store.saveEvent("screen_cvs", initial, "admin.fixture")
          : await store.saveTemplate(initial, "admin.fixture");
      expect(
        JSON.parse(
          String(calls.find((call) => call.sql.startsWith("INSERT INTO email_settings"))?.params[1])
        )
      ).toEqual(mutable);
      expect(
        JSON.parse(
          String(calls.find((call) => call.sql.startsWith("UPDATE email_settings"))?.params[0])
        )
      ).toEqual(mutable);
      expect(after).toEqual({ ...initial, version: 2 });
      const audit = calls.find((call) => call.sql.startsWith("INSERT INTO email_setting_audit"));
      expect(JSON.parse(String(audit?.params[3]))).toEqual(initial);
      expect(JSON.parse(String(audit?.params[4]))).toEqual(after);
    }
  );
  it.each([false, true])(
    "derives API metadata from SQL for legacy=%s JSON without changing documents",
    async (legacy) => {
      const event = defaultEvent("screen_cvs");
      const template = defaultTemplate();
      const { type: _type, version: _eventVersion, ...eventContent } = event;
      const { version: _templateVersion, ...templateContent } = template;
      const eventDocument = legacy
        ? { ...event, type: "panel_assigned", version: 999 }
        : eventContent;
      const templateDocument = legacy ? { ...template, version: 999 } : templateContent;
      const originalEvent = JSON.stringify(eventDocument);
      const originalTemplate = JSON.stringify(templateDocument);
      const db: EmailDatabase = {
        async query() {
          return {
            rows: [
              { setting_key: "screen_cvs", version: 7, value: eventDocument },
              { setting_key: "template", version: 8, value: JSON.stringify(templateDocument) },
            ],
            rowCount: 2,
          };
        },
        transaction: (work) => work(db),
      };
      const result = await createEmailAdminStore(db).read();
      expect(result.events.find((setting) => setting.type === "screen_cvs")).toEqual({
        ...event,
        version: 7,
      });
      expect(result.template).toEqual({ ...template, version: 8 });
      expect(result.template).not.toHaveProperty("type");
      expect(JSON.stringify(eventDocument)).toBe(originalEvent);
      expect(JSON.stringify(templateDocument)).toBe(originalTemplate);
    }
  );
  it("normalizes native int8 settings versions and freshly locked employee/control identities", async () => {
    const calls: { text: string; values: unknown[] }[] = [];
    const db: EmailDatabase = {
      async query(text, values = []) {
        calls.push({ text, values });
        if (text.includes("FROM organisation_control")) return { rows: [{ id: "1" }], rowCount: 1 };
        if (text.includes("FROM employees"))
          return {
            rows: [{ id: "73", namecode: "admin.fixture", securityRole: "admin", disabled: false }],
            rowCount: 1,
          };
        if (text.startsWith("SELECT"))
          return {
            rows: [{ setting_key: "screen_cvs", version: "7", value: defaultEvent("screen_cvs") }],
            rowCount: 1,
          };
        return { rows: [], rowCount: 1 };
      },
      transaction: (work) => work(db),
    };
    const store = createEmailAdminStore(db);
    expect((await store.read()).events.find((row) => row.type === "screen_cvs")?.version).toBe(7);
    expect(
      (
        await store.saveEvent(
          "screen_cvs",
          { ...defaultEvent("screen_cvs"), version: 7 },
          "admin.fixture"
        )
      ).version
    ).toBe(8);
    expect(
      calls.find((call) => call.text.startsWith("INSERT INTO email_setting_audit"))?.values[2]
    ).toBe(73);
  });
  it("starts disabled, rejects independent timezones/unsupported cadence and sanitises editor content", () => {
    expect(defaultEvent("panel_assigned").enabled).toBe(false);
    expect(() =>
      validateEventSetting("screen_cvs", { ...defaultEvent("screen_cvs"), cadence: "immediate" })
    ).toThrow(/cadence/i);
    expect(() =>
      validateEventSetting("screen_cvs", { ...defaultEvent("screen_cvs"), timeZone: "UTC" })
    ).toThrow(/field/i);
    expect(
      validateEventSetting("screen_cvs", {
        ...defaultEvent("screen_cvs"),
        bodyHtml: '<p onclick="bad">Safe</p>',
      }).bodyHtml
    ).toBe("<p>Safe</p>");
    expect(
      validateTemplate({
        ...defaultTemplate(),
        logo: {
          mime: "image/png",
          base64:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0ioAAAAASUVORK5CYII=",
          alt: "Brand",
          hiddenField: "not-a-template-field",
        },
      }).logo
    ).not.toHaveProperty("hiddenField");
    expect(() =>
      validateTemplate({
        ...defaultTemplate(),
        logo: { mime: "image/svg+xml", base64: "PHN2Zz4=", alt: "x" },
      })
    ).toThrow(/logo/i);
  });
  it("accepts account case only while persisting the freshly authorized numeric employee ID", async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const db: EmailDatabase = {
      async query(sql, params = []) {
        calls.push({ sql, params: [...params] });
        if (sql.includes("FROM organisation_control")) return { rows: [{ id: 1 }], rowCount: 1 };
        if (sql.includes("FROM employees"))
          return {
            rows: [{ id: 73, namecode: "admin.fixture", securityRole: "admin", disabled: false }],
            rowCount: 1,
          };
        if (sql.startsWith("SELECT"))
          return { rows: [{ version: 1, value: defaultEvent("screen_cvs") }], rowCount: 1 };
        return { rows: [], rowCount: 1 };
      },
      transaction: (work) => work(db),
    };
    const store = createEmailAdminStore(db);
    expect(
      (await store.saveEvent("screen_cvs", defaultEvent("screen_cvs"), "ADMIN.FIXTURE")).version
    ).toBe(2);
    expect(
      calls.find((call) => call.sql.includes("INSERT INTO email_setting_audit"))?.params[2]
    ).toBe(73);
    expect(calls.find((call) => call.sql.includes("INSERT INTO email_settings"))?.params[2]).toBe(
      73
    );
    expect(calls.find((call) => call.sql.startsWith("UPDATE email_settings"))?.params[2]).toBe(73);
    for (const actor of [" admin.fixture", "admin.fixture ", "admin.fixtúre"])
      await expect(
        store.saveEvent("screen_cvs", defaultEvent("screen_cvs"), actor)
      ).rejects.toMatchObject({ status: 403 });
  });
  it.each(["event", "template"] as const)(
    "requires current active exact-identity admin inside the %s write transaction before settings locks",
    async (kind) => {
      for (const actor of [
        null,
        { namecode: "admin.fixture", securityRole: "user", disabled: 0 },
        { namecode: "admin.fixture", securityRole: null, disabled: 0 },
        { namecode: "admin.fixture", securityRole: "admin", disabled: 1 },
        { namecode: "admin.fixtúre", securityRole: "admin", disabled: 0 },
      ]) {
        const calls: string[] = [];
        const db: EmailDatabase = {
          async query(text) {
            calls.push(text);
            if (text.includes("FROM organisation_control"))
              return { rows: [{ id: 1 }], rowCount: 1 };
            if (text.includes("FROM employees"))
              return { rows: actor ? [actor] : [], rowCount: actor ? 1 : 0 };
            if (text.startsWith("SELECT"))
              return {
                rows: [
                  {
                    version: 1,
                    value: kind === "event" ? defaultEvent("screen_cvs") : defaultTemplate(),
                  },
                ],
                rowCount: 1,
              };
            return { rows: [], rowCount: 1 };
          },
          transaction: (work) => work(db),
        };
        const store = createEmailAdminStore(db);
        await expect(
          kind === "event"
            ? store.saveEvent("screen_cvs", defaultEvent("screen_cvs"), "admin.fixture")
            : store.saveTemplate(defaultTemplate(), "admin.fixture")
        ).rejects.toMatchObject({
          status: 403,
          message: "Administrator access is required to change email settings.",
        });
        expect(calls[0]).toMatch(/organisation_control.*FOR UPDATE/);
        expect(calls[1]).toMatch(/employees.*FOR UPDATE/);
        expect(calls.some((text) => /email_settings|email_setting_audit/.test(text))).toBe(false);
      }
    }
  );
});
