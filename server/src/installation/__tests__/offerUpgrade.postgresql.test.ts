import { describe, expect, it } from "vitest";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createInstallationStore } from "../store.js";
import { createPostgresqlFixture } from "../../__tests__/fixtures/postgresqlFixture.js";

const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
const assets = fileURLToPath(new URL("../../../installation/", import.meta.url));
const migrations = fileURLToPath(new URL("../../../drizzle-postgresql/", import.meta.url));
async function olderAssets(entries = 1) {
  const directory = await mkdtemp(join(tmpdir(), "nlistly-offer-upgrade-"));
  const assetsDirectory = join(directory, "installation");
  await cp(assets, assetsDirectory, { recursive: true });
  await cp(migrations, join(directory, "drizzle-postgresql"), { recursive: true });
  const journalPath = join(directory, "drizzle-postgresql/meta/_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8"));
  journal.entries = journal.entries.slice(0, entries);
  await writeFile(journalPath, JSON.stringify(journal));
  return { directory, assetsDirectory };
}
describe.skipIf(!explicit)("offer upgrades through the classified installation path", () => {
  it.each([1, 2])(
    "runs the actual migration CLI from journal prefix %s and is a durable no-op on repeat",
    async (entries) => {
      const fixture = await createPostgresqlFixture(explicit!);
      const old = await olderAssets(entries);
      try {
        const prior = createInstallationStore(fixture.pool, old);
        await prior.initialize({
          organisationName: "Upgrade fixture",
          timeZone: "UTC",
          confirmSchema: fixture.database,
        });
        await prior.complete({
          username: "fixture-admin",
          firstName: "Fixture",
          lastName: "Administrator",
        });
        const marker = (await fixture.pool.query("SELECT * FROM installation_control")).rows;
        const employees = (await fixture.pool.query("SELECT * FROM employees ORDER BY id")).rows;
        const ledger = (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id"))
          .rows;
        const run = () =>
          spawnSync(process.execPath, ["--import", "tsx", "src/db/migrate.ts"], {
            cwd: fileURLToPath(new URL("../../../", import.meta.url)),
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
        expect((await fixture.pool.query("SELECT * FROM installation_control")).rows).toEqual(
          marker
        );
        expect((await fixture.pool.query("SELECT * FROM employees ORDER BY id")).rows).toEqual(
          employees
        );
        const installed = (
          await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id")
        ).rows;
        expect(installed).toHaveLength(2);
        expect(installed.slice(0, ledger.length)).toEqual(ledger);
        expect(run().status).toBe(0);
        expect(
          (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id")).rows
        ).toEqual(installed);
      } finally {
        await rm(old.directory, { recursive: true, force: true });
        await fixture.close();
      }
    },
    60000
  );
  it("resumes first-administrator setup across the offer migrations", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    const old = await olderAssets();
    try {
      await createInstallationStore(fixture.pool, old).initialize({
        organisationName: "Resumed fixture",
        timeZone: "UTC",
        confirmSchema: fixture.database,
      });
      const current = createInstallationStore(fixture.pool);
      await current.complete({
        username: "fixture-admin",
        firstName: "Fixture",
        lastName: "Administrator",
      });
      expect(await current.status()).toEqual({ state: "ready" });
      expect(
        (await fixture.pool.query("SELECT count(*)::integer AS n FROM employees")).rows
      ).toEqual([{ n: 1 }]);
      expect(
        (await fixture.pool.query("SELECT count(*)::integer AS n FROM __drizzle_migrations")).rows
      ).toEqual([{ n: 2 }]);
    } finally {
      await rm(old.directory, { recursive: true, force: true });
      await fixture.close();
    }
  }, 30000);
  it.each(["missing", "changed", "empty", "migration-checksum"])(
    "refuses %s compatibility assets without changing the installed baseline",
    async (fault) => {
      const fixture = await createPostgresqlFixture(explicit!);
      const old = await olderAssets();
      const current = await olderAssets(2);
      try {
        const prior = createInstallationStore(fixture.pool, old);
        await prior.initialize({
          organisationName: "Asset fixture",
          timeZone: "UTC",
          confirmSchema: fixture.database,
        });
        await prior.complete({
          username: "fixture-admin",
          firstName: "Fixture",
          lastName: "Administrator",
        });
        const ledger = (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id"))
          .rows;
        const assetPath = join(current.assetsDirectory, "offer-schema-compatibility.json");
        if (fault === "missing") await rm(assetPath);
        if (fault === "changed") await writeFile(assetPath, '{"format":2}');
        if (fault === "empty") await writeFile(assetPath, '{"format":1,"migrations":[]}');
        if (fault === "migration-checksum") {
          const sqlPath = join(current.directory, "drizzle-postgresql/0001_offer_workflow.sql");
          await writeFile(
            sqlPath,
            `${await readFile(sqlPath, "utf8")}\n-- mismatched fixture bytes\n`
          );
        }
        await expect(
          createInstallationStore(fixture.pool, current).upgradeExisting()
        ).rejects.toMatchObject({ code: "installation_assets" });
        expect(
          (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id")).rows
        ).toEqual(ledger);
        expect(
          (await fixture.pool.query("SELECT to_regclass('public.offer_events') AS relation")).rows
        ).toEqual([{ relation: null }]);
      } finally {
        await rm(old.directory, { recursive: true, force: true });
        await rm(current.directory, { recursive: true, force: true });
        await fixture.close();
      }
    },
    30000
  );
  it.each(["old-check", "weaker-check", "extra-column"])(
    "still blocks %s schema drift after a successful upgrade",
    async (fault) => {
      const fixture = await createPostgresqlFixture(explicit!);
      try {
        const store = createInstallationStore(fixture.pool);
        await store.initialize({
          organisationName: "Drift fixture",
          timeZone: "UTC",
          confirmSchema: fixture.database,
        });
        await store.complete({
          username: "fixture-admin",
          firstName: "Fixture",
          lastName: "Administrator",
        });
        const ledger = (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id"))
          .rows;
        if (fault === "extra-column")
          await fixture.pool.query("ALTER TABLE employees ADD COLUMN unreviewed text");
        else {
          await fixture.pool.query(
            "ALTER TABLE push_subscriptions DROP CONSTRAINT push_subscription_events"
          );
          if (fault === "weaker-check")
            await fixture.pool.query(
              "ALTER TABLE push_subscriptions ADD CONSTRAINT push_subscription_events CHECK (jsonb_typeof(events) = 'array')"
            );
          else {
            const asset = JSON.parse(
              await readFile(join(assets, "offer-schema-compatibility.json"), "utf8")
            );
            const definition = asset.migrations[0].before[3].find(
              (row: { CONSTRAINT_NAME: string }) =>
                row.CONSTRAINT_NAME === "push_subscription_events"
            ).definition;
            await fixture.pool.query(
              `ALTER TABLE push_subscriptions ADD CONSTRAINT push_subscription_events ${definition}`
            );
          }
        }
        expect(await store.status()).toMatchObject({ state: "blocked" });
        await expect(store.upgradeExisting()).rejects.toMatchObject({ code: "schema_blocked" });
        expect(
          (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id")).rows
        ).toEqual(ledger);
      } finally {
        await fixture.close();
      }
    },
    30000
  );
});
