import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createPostgresqlFixture } from "../../__tests__/fixtures/postgresqlFixture.js";
import { createInstallationStore } from "../store.js";

const url = process.env.POSTGRES_TEST_DATABASE_URL;
const assets = fileURLToPath(new URL("../../../installation/", import.meta.url));
const migrations = fileURLToPath(new URL("../../../drizzle-postgresql/", import.meta.url));

describe.skipIf(!url)("specialist access upgrade through the native installation path", () => {
  it("preserves existing access boundaries and reruns without changing the ledger", async () => {
    const fixture = await createPostgresqlFixture(url!);
    const dir = await mkdtemp(join(tmpdir(), "nlistly-access-upgrade-"));
    try {
      const priorAssets = join(dir, "installation");
      const priorMigrations = join(dir, "drizzle-postgresql");
      await cp(assets, priorAssets, { recursive: true });
      await cp(migrations, priorMigrations, { recursive: true });
      const journalPath = join(priorMigrations, "meta", "_journal.json");
      const journal = JSON.parse(await readFile(journalPath, "utf8"));
      const currentMigrationCount = journal.entries.length;
      journal.entries = journal.entries.slice(0, 6);
      await writeFile(journalPath, JSON.stringify(journal));

      const prior = createInstallationStore(fixture.pool, { assetsDirectory: priorAssets });
      await prior.initialize({
        organisationName: "Access upgrade fixture",
        timeZone: "UTC",
        confirmSchema: fixture.database,
      });
      await prior.complete({
        username: "fixture-admin",
        firstName: "Fixture",
        lastName: "Administrator",
      });
      await fixture.pool.query(
        `INSERT INTO employees ("firstName", "lastName", namecode, "securityRole")
          VALUES ('Test', 'Recruiter', 'test-recruiter', 'recruiter'),
                 ('Test', 'Induction', 'test-induction', 'induction'),
                 ('Test', 'Graduate', 'test-graduate', 'graduate'),
                 ('Test', 'Manager', 'test-manager', 'manager'),
                 ('Test', 'Roleless', 'test-roleless', NULL)`
      );
      await fixture.pool.query(`INSERT INTO employee_org_scope_grants ("employeeId", "orgUnitId")
        SELECT employees.id, org_units.id FROM employees CROSS JOIN org_units
        WHERE employees.namecode IN ('test-recruiter', 'test-induction', 'test-manager')`);
      const scopes = async () =>
        (
          await fixture.pool.query(
            'SELECT * FROM employee_org_scope_grants ORDER BY "employeeId", "orgUnitId"'
          )
        ).rows;
      const before = await scopes();
      expect(before).toHaveLength(3);

      const current = createInstallationStore(fixture.pool);
      await current.upgradeExisting();
      expect(await current.status()).toEqual({ state: "ready" });
      const roles = async () =>
        (
          await fixture.pool.query(
            'SELECT namecode, "securityRole", "specialistAssignments" FROM employees ORDER BY namecode'
          )
        ).rows;
      expect(await roles()).toEqual([
        { namecode: "fixture-admin", securityRole: "admin", specialistAssignments: [] },
        {
          namecode: "test-graduate",
          securityRole: "user",
          specialistAssignments: [{ role: "graduate", scope: "organisation", departmentIds: [] }],
        },
        {
          namecode: "test-induction",
          securityRole: "user",
          specialistAssignments: [{ role: "induction", scope: "legacy", departmentIds: [] }],
        },
        { namecode: "test-manager", securityRole: "manager", specialistAssignments: [] },
        {
          namecode: "test-recruiter",
          securityRole: "user",
          specialistAssignments: [{ role: "recruiter", scope: "legacy", departmentIds: [] }],
        },
        { namecode: "test-roleless", securityRole: null, specialistAssignments: [] },
      ]);
      expect(await scopes()).toEqual(before);
      const ledger = async () =>
        (await fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id")).rows;
      const after = await roles();
      const beforeRerun = await ledger();
      expect(beforeRerun).toHaveLength(currentMigrationCount);
      await current.upgradeExisting();
      expect(await ledger()).toEqual(beforeRerun);
      expect(await roles()).toEqual(after);
    } finally {
      await fixture.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
