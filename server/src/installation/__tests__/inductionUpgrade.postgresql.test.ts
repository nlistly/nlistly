import { describe, expect, it } from "vitest";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { getTableName, isTable } from "drizzle-orm";
import type { Pool } from "pg";
import * as schema from "../../db/schema.js";
import { createInstallationStore, installationSchemaMetadata } from "../store.js";
import { createPostgresqlFixture } from "../../__tests__/fixtures/postgresqlFixture.js";

const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
const assets = fileURLToPath(new URL("../../../installation/", import.meta.url));
const migrations = fileURLToPath(new URL("../../../drizzle-postgresql/", import.meta.url));
const server = fileURLToPath(new URL("../../../", import.meta.url));

async function olderAssets(entries?: number) {
  const directory = await mkdtemp(join(tmpdir(), "nlistly-induction-upgrade-"));
  const assetsDirectory = join(directory, "installation");
  await cp(assets, assetsDirectory, { recursive: true });
  await cp(migrations, join(directory, "drizzle-postgresql"), { recursive: true });
  const path = join(directory, "drizzle-postgresql/meta/_journal.json");
  const journal = JSON.parse(await readFile(path, "utf8"));
  if (entries !== undefined) journal.entries = journal.entries.slice(0, entries);
  await writeFile(path, JSON.stringify(journal));
  return { directory, assetsDirectory };
}
async function tableNames(pool: Pool) {
  const result = await pool.query<{ tablename: string }>(
    "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='public' AND tablename != '__drizzle_migrations' ORDER BY tablename"
  );
  return result.rows.map((row) => row.tablename);
}
async function snapshotRows(pool: Pool, names: string[]) {
  const snapshot: Record<string, Record<string, unknown>[]> = {};
  for (const name of names) {
    if (!/^[a-z_]+$/.test(name)) throw new Error("Unexpected fixture table identifier");
    snapshot[name] = (
      await pool.query<{ row: Record<string, unknown> }>(
        `SELECT to_jsonb(t) AS row FROM "${name}" t ORDER BY to_jsonb(t)::text`
      )
    ).rows.map((row) => row.row);
  }
  return snapshot;
}
async function metadata(pool: Pool) {
  const client = await pool.connect();
  try {
    return await installationSchemaMetadata(client, "public");
  } finally {
    client.release();
  }
}
function retainedMetadata(groups: Awaited<ReturnType<typeof metadata>>, names: string[]) {
  const relations = new Set(names);
  return groups.map((group) =>
    group
      .filter((row) => {
        if (!relations.has(row.TABLE_NAME as string)) return false;
        return (
          !(
            row.TABLE_NAME === "push_deliveries" && row.CONSTRAINT_NAME === "push_delivery_event"
          ) &&
          !(
            row.TABLE_NAME === "push_subscriptions" &&
            row.CONSTRAINT_NAME === "push_subscription_events"
          )
        );
      })
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  );
}

describe.skipIf(!explicit)("induction upgrade through the classified installation path", () => {
  it.each([1, 2])(
    "preserves existing rows and metadata from journal prefix %s and repeats as a durable no-op",
    async (entries) => {
      const fixture = await createPostgresqlFixture(explicit!);
      const old = await olderAssets(entries);
      try {
        const prior = createInstallationStore(fixture.pool, {
          assetsDirectory: old.assetsDirectory,
        });
        await prior.initialize({
          organisationName: "Induction upgrade fixture",
          timeZone: "UTC",
          confirmSchema: fixture.database,
        });
        await prior.complete({
          username: "fixture-admin",
          firstName: "Fixture",
          lastName: "Administrator",
        });
        const names = await tableNames(fixture.pool);
        const rows = await snapshotRows(fixture.pool, names);
        const beforeMetadata = await metadata(fixture.pool);
        const ledger = (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id"))
          .rows;
        const run = () =>
          spawnSync(process.execPath, ["--import", "tsx", "src/db/migrate.ts"], {
            cwd: server,
            env: {
              PATH: process.env.PATH,
              HOME: process.env.HOME,
              TMPDIR: tmpdir(),
              NODE_ENV: "development",
              DATABASE_URL: fixture.url.href,
            },
            encoding: "utf8",
            timeout: 30000,
          });
        const result = run();
        expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
        expect(result.stdout).toContain("Database migrations are current.");
        expect(await createInstallationStore(fixture.pool).status()).toEqual({ state: "ready" });
        expect(await snapshotRows(fixture.pool, names)).toEqual({
          ...rows,
          employees: rows.employees.map((employee) => ({ ...employee, specialistAssignments: [] })),
        });
        const accessCompatibility = JSON.parse(
          await readFile(join(assets, "access-schema-compatibility.json"), "utf8")
        ) as { migrations: Array<{ after: Awaited<ReturnType<typeof metadata>> }> };
        const accessDelta = accessCompatibility.migrations[0]!.after;
        expect(retainedMetadata(await metadata(fixture.pool), names)).toEqual(
          retainedMetadata(
            beforeMetadata.map((group, index) => [...group, ...accessDelta[index]!]),
            names
          )
        );
        const installed = (
          await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id")
        ).rows;
        expect(installed.slice(0, ledger.length)).toEqual(ledger);
        const expectedTables = Object.values(schema).filter(isTable).map(getTableName).sort();
        expect(await tableNames(fixture.pool)).toEqual(expectedTables);
        const eventConstraint = (
          await fixture.pool.query<{ definition: string }>(
            "SELECT pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid WHERE t.relname='push_deliveries' AND c.conname='push_delivery_event'"
          )
        ).rows[0];
        expect(eventConstraint?.definition).toContain("induction_work");
        const actor = (
          await fixture.pool.query<{ id: string }>(
            "SELECT id FROM employees WHERE namecode='fixture-admin'"
          )
        ).rows[0]!;
        await fixture.pool.query(
          'INSERT INTO induction_members ("sourceEmployeeId","plannedOrgUnitId","createdByEmployeeId") VALUES ($1,$2,$3)',
          [actor.id, 1, actor.id]
        );
        const populated = await snapshotRows(fixture.pool, expectedTables);
        const second = run();
        expect({ status: second.status, stderr: second.stderr }).toEqual({ status: 0, stderr: "" });
        expect(await snapshotRows(fixture.pool, expectedTables)).toEqual(populated);
        expect(
          (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id")).rows
        ).toEqual(installed);
      } finally {
        await rm(old.directory, { recursive: true, force: true });
        await fixture.close();
      }
    },
    120000
  );

  it("initialises the current schema without historical hires and keeps a completed fresh install stable", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    try {
      const store = createInstallationStore(fixture.pool);
      await store.initialize({
        organisationName: "Fresh induction fixture",
        timeZone: "UTC",
        confirmSchema: fixture.database,
      });
      expect(await store.status()).toEqual({ state: "setup", stage: "administrator" });
      expect(
        (await fixture.pool.query("SELECT count(*)::int AS total FROM induction_members")).rows
      ).toEqual([{ total: 0 }]);
      await store.complete({
        username: "fixture-admin",
        firstName: "Fresh",
        lastName: "Administrator",
      });
      expect(await store.status()).toEqual({ state: "ready" });
      const names = await tableNames(fixture.pool);
      const before = await snapshotRows(fixture.pool, names);
      expect(before.capability_mobility_coordinator_departments).toEqual([]);
      const ledger = (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id"))
        .rows;
      await store.upgradeExisting();
      expect(await snapshotRows(fixture.pool, names)).toEqual(before);
      expect(
        (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id")).rows
      ).toEqual(ledger);
    } finally {
      await fixture.close();
    }
  }, 120000);

  it.each([1, 2])(
    "resumes administrator setup across the induction migration from prefix %s",
    async (entries) => {
      const fixture = await createPostgresqlFixture(explicit!);
      const old = await olderAssets(entries);
      try {
        await createInstallationStore(fixture.pool, {
          assetsDirectory: old.assetsDirectory,
        }).initialize({
          organisationName: "Resumed induction fixture",
          timeZone: "UTC",
          confirmSchema: fixture.database,
        });
        const marker = (
          await fixture.pool.query(
            'SELECT "installationId","baselineHash","baselineWhen" FROM installation_control'
          )
        ).rows;
        const current = createInstallationStore(fixture.pool);
        const admin = await current.complete({
          username: "fixture-admin",
          firstName: "Resumed",
          lastName: "Administrator",
        });
        expect(await current.status()).toEqual({ state: "ready" });
        expect(
          (
            await fixture.pool.query(
              'SELECT "installationId","baselineHash","baselineWhen" FROM installation_control'
            )
          ).rows
        ).toEqual(marker);
        expect(
          (await fixture.pool.query("SELECT count(*)::int AS total FROM employees")).rows
        ).toEqual([{ total: 1 }]);
        expect(
          Number(
            (await fixture.pool.query('SELECT "firstAdminEmployeeId" FROM installation_control'))
              .rows[0]!.firstAdminEmployeeId
          )
        ).toBe(admin.id);
        expect(
          (await fixture.pool.query("SELECT count(*)::int AS total FROM induction_members")).rows
        ).toEqual([{ total: 0 }]);
      } finally {
        await rm(old.directory, { recursive: true, force: true });
        await fixture.close();
      }
    },
    120000
  );

  it.each(["missing", "empty"])(
    "refuses a %s induction compatibility asset before changing the older installation",
    async (fault) => {
      const fixture = await createPostgresqlFixture(explicit!);
      const old = await olderAssets(2);
      const current = await olderAssets();
      try {
        const prior = createInstallationStore(fixture.pool, {
          assetsDirectory: old.assetsDirectory,
        });
        await prior.initialize({
          organisationName: "Compatibility refusal fixture",
          timeZone: "UTC",
          confirmSchema: fixture.database,
        });
        await prior.complete({
          username: "fixture-admin",
          firstName: "Existing",
          lastName: "Administrator",
        });
        const names = await tableNames(fixture.pool);
        const before = await snapshotRows(fixture.pool, names);
        const ledger = (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id"))
          .rows;
        const path = join(current.assetsDirectory, "induction-schema-compatibility.json");
        if (fault === "missing") await rm(path);
        else await writeFile(path, JSON.stringify({ format: 1, migrations: [] }));
        await expect(
          createInstallationStore(fixture.pool, {
            assetsDirectory: current.assetsDirectory,
          }).upgradeExisting()
        ).rejects.toMatchObject({ code: "installation_assets" });
        expect(await snapshotRows(fixture.pool, names)).toEqual(before);
        expect(
          (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id")).rows
        ).toEqual(ledger);
        expect(
          (
            await fixture.pool.query(
              "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename='induction_members'"
            )
          ).rows
        ).toEqual([]);
      } finally {
        await rm(old.directory, { recursive: true, force: true });
        await rm(current.directory, { recursive: true, force: true });
        await fixture.close();
      }
    },
    120000
  );

  it("refuses weaker installed push checks instead of repairing or accepting drift", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    try {
      const store = createInstallationStore(fixture.pool);
      await store.initialize({
        organisationName: "Drift refusal fixture",
        timeZone: "UTC",
        confirmSchema: fixture.database,
      });
      await store.complete({
        username: "fixture-admin",
        firstName: "Existing",
        lastName: "Administrator",
      });
      const ledger = (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id"))
        .rows;
      await fixture.pool.query("ALTER TABLE push_deliveries DROP CONSTRAINT push_delivery_event");
      await fixture.pool.query(
        "ALTER TABLE push_deliveries ADD CONSTRAINT push_delivery_event CHECK (length(event_type) > 0)"
      );
      const drifted = await metadata(fixture.pool);
      expect((await createInstallationStore(fixture.pool).status()).state).toBe("blocked");
      await expect(createInstallationStore(fixture.pool).upgradeExisting()).rejects.toMatchObject({
        code: "schema_blocked",
      });
      expect(await metadata(fixture.pool)).toEqual(drifted);
      expect(
        (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id")).rows
      ).toEqual(ledger);
    } finally {
      await fixture.close();
    }
  }, 120000);
});
