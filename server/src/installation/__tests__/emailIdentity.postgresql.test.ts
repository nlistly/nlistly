import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from "vitest";
import { getTableConfig } from "drizzle-orm/pg-core";
import { readFile } from "node:fs/promises";
import { emailOutbox, emailSettingAudit, emailSettings } from "../../db/emailSchema.js";
import { organisationSettingsInput } from "../../db/organisation/organisation.js";
import { createEmailScheduler } from "../../notifications/scheduler.js";
import { defaultEvent, defaultTemplate } from "../../notifications/settings.js";
import { enqueueEmail, type EnqueueEmail } from "../../notifications/store.js";
import { createPostgresqlFixture } from "../../__tests__/fixtures/postgresqlFixture.js";
import { installationSchemaMetadata } from "../store.js";

const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
const binaryKeys = [
  { table: emailSettings, column: emailSettings.settingKey, length: 40 },
  { table: emailSettingAudit, column: emailSettingAudit.settingKey, length: 40 },
  { table: emailOutbox, column: emailOutbox.eventType, length: 40 },
  { table: emailOutbox, column: emailOutbox.eventKey, length: 191 },
  { table: emailOutbox, column: emailOutbox.windowKey, length: 80 },
] as const;
const now = new Date("2026-10-31T22:35:00.000Z");
async function scheduledPayloads(): Promise<EnqueueEmail[]> {
  const captured: EnqueueEmail[] = [];
  for (const zone of ["Australia/Adelaide", "australia/adelaide"]) {
    const { timeZone } = organisationSettingsInput({ timeZone: zone, revision: 1 });
    expect(timeZone).toBe(zone);
    const scheduler = createEmailScheduler({
      mode: "preview",
      store: {
        async enqueue(input) {
          captured.push(input);
          return true;
        },
      },
      loadSettings: async () => ({
        timeZone,
        events: [{ ...defaultEvent("screen_cvs"), enabled: true }],
        template: defaultTemplate(),
      }),
      readTasks: async () => [
        { key: "rar:installation:1", type: "screen_cvs", recipientId: 42008 },
      ],
    });
    expect(await scheduler.tick(now)).toBe(1);
  }
  expect(captured.map((row) => row.windowKey)).toEqual([
    "Australia/Adelaide:2026-11-01",
    "australia/adelaide:2026-11-01",
  ]);
  return captured;
}

describe("case-sensitive email machine-key source contract", () => {
  for (const { table, column, length } of binaryKeys)
    it(`${getTableConfig(table).name}.${column.name} retains VARCHAR length and exact C collation`, () => {
      expect(getTableConfig(table).columns).toContain(column);
      expect(column.getSQLType()).toBe(`varchar(${length}) COLLATE "C"`);
      expect(column.mapToDriverValue("Australia/Adelaide")).toBe("Australia/Adelaide");
      expect(column.mapFromDriverValue("australia/adelaide")).toBe("australia/adelaide");
    });
  it("keeps string-valued ORM rows and original composite unique keys", () => {
    expectTypeOf<typeof emailSettings.$inferSelect.settingKey>().toEqualTypeOf<string>();
    expectTypeOf<typeof emailOutbox.$inferSelect.windowKey>().toEqualTypeOf<string>();
    expect(emailSettings.settingKey.primary).toBe(true);
    expect(
      [emailSettingAudit, emailOutbox].map((table) =>
        getTableConfig(table)
          .indexes.filter((index) => index.config.unique)
          .map((index) => ({
            name: index.config.name,
            columns: index.config.columns.map((column) => ("name" in column ? column.name : null)),
          }))
      )
    ).toEqual([
      [{ name: "email_audit_version", columns: ["setting_key", "version"] }],
      [
        {
          name: "email_outbox_dedupe",
          columns: ["event_type", "recipient_id", "event_key", "window_key"],
        },
      ],
    ]);
  });
});

describe.skipIf(!explicit)(
  "email identity parity on actual PostgreSQL baseline and native journal",
  () => {
    const fixtures: Awaited<ReturnType<typeof createPostgresqlFixture>>[] = [];
    beforeAll(async () => {
      const journal = JSON.parse(
        await readFile(
          new URL("../../../drizzle-postgresql/meta/_journal.json", import.meta.url),
          "utf8"
        )
      );
      for (const path of ["baseline", "native-journal"]) {
        const fixture = await createPostgresqlFixture(explicit!);
        fixtures.push(fixture);
        const sql = await readFile(
          path === "baseline"
            ? new URL("../../../installation/baseline.sql", import.meta.url)
            : new URL(`../../../drizzle-postgresql/${journal.entries[0].tag}.sql`, import.meta.url),
          "utf8"
        );
        for (const statement of sql
          .split("--> statement-breakpoint")
          .map((value) => value.trim())
          .filter(Boolean))
          await fixture.pool.query(statement);
        await fixture.pool
          .query(`INSERT INTO public.org_units (id,name) VALUES (42008,'Synthetic email organisation');
        INSERT INTO public.employees (id,"orgUnitId",namecode,"firstName","lastName") VALUES (42008,42008,'EmailFixture','Synthetic','Email')`);
      }
    }, 60_000);
    afterAll(async () => {
      for (const fixture of fixtures) await fixture.close();
    }, 60_000);
    it("accepts both literal scheduler windows and rejects only exact enqueue retries on both paths", async () => {
      const payloads = await scheduledPayloads();
      const observed = [];
      for (const { pool } of fixtures) {
        const decisions = [];
        for (const input of [...payloads, ...payloads])
          decisions.push(await enqueueEmail(pool, input));
        expect(decisions).toEqual([true, true, false, false]);
        const rows = (
          await pool.query(
            "SELECT event_type,recipient_id::int AS recipient_id,event_key,window_key,tasks,state,attempts::int AS attempts FROM public.email_outbox ORDER BY id"
          )
        ).rows;
        expect(rows).toEqual(
          payloads.map((input) => ({
            event_type: input.eventType,
            recipient_id: 42008,
            event_key: input.eventKey,
            window_key: input.windowKey,
            tasks: input.tasks,
            state: "queued",
            attempts: 0,
          }))
        );
        observed.push(rows);
      }
      expect(observed[0]).toEqual(observed[1]);
    });
    it("matches actual whole-schema semantics and all machine-key collations across both native paths", async () => {
      const observed = [];
      for (const fixture of fixtures) {
        const client = await fixture.pool.connect();
        try {
          const metadata = await installationSchemaMetadata(client, fixture.database);
          const keys = metadata[1]!.filter((row) =>
            binaryKeys.some(
              ({ table, column }) =>
                getTableConfig(table).name === row.TABLE_NAME && column.name === row.COLUMN_NAME
            )
          );
          expect(keys).toHaveLength(5);
          expect(keys.every((row) => row.collation === "pg_catalog.C")).toBe(true);
          observed.push(
            metadata.map((entries) =>
              entries.filter(
                (row) => !String(row.TABLE_NAME ?? "").startsWith("__drizzle_migrations")
              )
            )
          );
        } finally {
          client.release();
        }
      }
      expect(observed[0]).toEqual(observed[1]);
    });
  }
);
