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
  const currentMigrationCount = journal.entries.length;
  journal.entries = journal.entries.slice(0, entries);
  await writeFile(journalPath, JSON.stringify(journal));
  return { directory, assetsDirectory, currentMigrationCount };
}
describe.skipIf(!explicit)("offer upgrades through the classified installation path", () => {
  it.each([1, 2, 3, 4, 5])(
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
        // Prefix 4 has historical rows but no active template. Prefix 5 has two
        // active definitions and a newer inactive one. Both have real intake sources.
        if (entries >= 4) {
          await fixture.pool.query(`
            INSERT INTO org_units (id, name, "parentId") VALUES (91, 'Graduate department', 1);
            UPDATE employees SET "orgUnitId" = 91;
            INSERT INTO teams (id, name, "orgUnitId") VALUES (91, 'Upgrade team', 1);
            INSERT INTO graduate_templates (id, name, enabled, steps)
            VALUES
              (91, 'Upgrade template', ${entries === 5}, '[{"title":"Rotation","months":6}]'),
              (92, 'Newest active', ${entries === 5}, '[{"title":"Latest","months":8}]'),
              (93, 'Newer inactive', false, '[{"title":"Inactive","months":9}]');
            INSERT INTO graduates (id, "sourceEmployeeId", "createdByEmployeeId", "templateId", "templateName")
            SELECT 91, id, id, 91, 'Upgrade template' FROM employees;

            INSERT INTO pay_bands (id, name) VALUES (91, 'Upgrade band');
            INSERT INTO disciplines (id, name) VALUES (91, 'Upgrade discipline');
            INSERT INTO competencies (id, name, "disciplineId") VALUES (91, 'Upgrade competency', 91);
            INSERT INTO roles (id, name, title, "payBandId", "competencyId")
            VALUES (91, 'Upgrade role', 'Upgrade role', 91, 91);
            INSERT INTO locations (id, name) VALUES (91, 'Upgrade site');
            INSERT INTO rar_statuses (id, name, "sortOrder") VALUES (91, 'Upgrade status', 1);
            INSERT INTO rars (id, link, quantity, "orgUnitId", "roleId", "locationId", "statusId", "createdByEmployeeId")
            SELECT 91, 'Recruitment text as stored', 1, 1, 91, 91, 91, id FROM employees;
            INSERT INTO applicants (id, "firstName", "lastName", "employeeId")
            SELECT 91, 'Linked', 'Applicant', id FROM employees;
            INSERT INTO rar_applicants (id, "rarId", "applicantId", "workflowStateId")
            SELECT 91, 91, 91, id FROM workflow_states WHERE name = 'Hired';
            INSERT INTO graduates (id, "sourceApplicationId", "createdByEmployeeId")
            SELECT 92, 91, id FROM employees;
            INSERT INTO graduate_rotations
              (id, "graduateId", position, title, months, "startsOn", "endsOn", "teamId", "orgUnitId", "leadId")
            SELECT 91, 91, 1, 'Rotation', 6, '2027-01-01', '2027-07-01', 91, 1, id FROM employees;
          `);
        }
        const beforeRotation =
          entries >= 4
            ? (
                await fixture.pool.query(
                  "SELECT to_jsonb(r) - 'outsideDepartment' AS row FROM graduate_rotations r"
                )
              ).rows
            : [];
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
          employees.map((employee) => ({ ...employee, specialistAssignments: [] }))
        );
        const installed = (
          await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id")
        ).rows;
        expect(installed).toHaveLength(old.currentMigrationCount);
        expect(installed.slice(0, ledger.length)).toEqual(ledger);
        expect((await fixture.pool.query("SELECT count(*)::int AS n FROM graduates")).rows).toEqual(
          [{ n: entries >= 4 ? 2 : 0 }]
        );
        const templates = (
          await fixture.pool.query(
            'SELECT id::int, name, enabled, "orgUnitId"::int, steps FROM graduate_templates ORDER BY id'
          )
        ).rows;
        expect(templates.filter((row) => row.enabled)).toEqual(
          entries === 5
            ? [
                {
                  id: expect.any(Number),
                  name: "Newest active",
                  enabled: true,
                  orgUnitId: 1,
                  steps: [{ title: "Latest", months: 8 }],
                },
                {
                  id: expect.any(Number),
                  name: "Newest active",
                  enabled: true,
                  orgUnitId: 91,
                  steps: [{ title: "Latest", months: 8 }],
                },
              ]
            : []
        );
        expect(templates.filter((row) => !row.enabled)).toEqual(
          entries >= 4
            ? [
                {
                  id: 91,
                  name: "Upgrade template",
                  enabled: false,
                  orgUnitId: null,
                  steps: [{ title: "Rotation", months: 6 }],
                },
                {
                  id: 92,
                  name: "Newest active",
                  enabled: false,
                  orgUnitId: null,
                  steps: [{ title: "Latest", months: 8 }],
                },
                {
                  id: 93,
                  name: "Newer inactive",
                  enabled: false,
                  orgUnitId: null,
                  steps: [{ title: "Inactive", months: 9 }],
                },
              ]
            : []
        );
        expect(
          (
            await fixture.pool.query(
              'SELECT "programmeOrgUnitId"::int, "templateId"::int, "templateName" FROM graduates ORDER BY id'
            )
          ).rows
        ).toEqual(
          entries >= 4
            ? [
                { programmeOrgUnitId: 91, templateId: 91, templateName: "Upgrade template" },
                { programmeOrgUnitId: 1, templateId: null, templateName: null },
              ]
            : []
        );
        const rotation = (
          await fixture.pool.query(
            `SELECT to_jsonb(r) - 'outsideDepartment' AS row, "outsideDepartment" FROM graduate_rotations r`
          )
        ).rows;
        expect(rotation).toEqual(
          beforeRotation.map((row) => ({ ...row, outsideDepartment: false }))
        );
        expect(
          (await fixture.pool.query("SELECT count(*)::int AS n FROM graduate_rars")).rows
        ).toEqual([{ n: 0 }]);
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
      ).toEqual([{ n: old.currentMigrationCount }]);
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
