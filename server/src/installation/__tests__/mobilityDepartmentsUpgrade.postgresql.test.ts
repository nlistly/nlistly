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

describe.skipIf(!url)("mobility coordinator departments", () => {
  it("backfills each previous appointment exactly once and preserves explicit later changes", async () => {
    const fixture = await createPostgresqlFixture(url!);
    const directory = await mkdtemp(join(tmpdir(), "nlistly-mobility-upgrade-"));
    try {
      const assetsDirectory = join(directory, "installation");
      const prefix = join(directory, "drizzle-postgresql");
      await cp(assets, assetsDirectory, { recursive: true });
      await cp(migrations, prefix, { recursive: true });
      const journalPath = join(prefix, "meta/_journal.json");
      const journal = JSON.parse(await readFile(journalPath, "utf8"));
      journal.entries = journal.entries.slice(0, 7);
      await writeFile(journalPath, JSON.stringify(journal));
      const prior = createInstallationStore(fixture.pool, { assetsDirectory });
      await prior.initialize({
        organisationName: "Mobility fixture",
        timeZone: "UTC",
        confirmSchema: fixture.database,
      });
      await prior.complete({ username: "admin", firstName: "Test", lastName: "Admin" });
      await fixture.pool.query(`
        INSERT INTO org_units (id, name) VALUES (2,'North'), (3,'South'), (4,'Vacant');
        INSERT INTO employees (id, "firstName", "lastName", "orgUnitId", disabled) VALUES
          (11,'One','Active',2,false), (12,'Two','Disabled',3,true), (13,'Three','Unappointed',2,false);
        INSERT INTO capability_mobility_coordinators ("employeeId","createdByEmployeeId")
          VALUES (11,1),(12,1);
      `);
      const roster = () =>
        fixture.pool.query('SELECT * FROM capability_mobility_coordinators ORDER BY "employeeId"');
      const ledger = () => fixture.pool.query("SELECT * FROM __drizzle_migrations ORDER BY id");
      const previousRoster = (await roster()).rows;
      const previousLedger = (await ledger()).rows;
      const current = createInstallationStore(fixture.pool);
      await current.upgradeExisting();
      const departments = () =>
        fixture.pool.query(
          'SELECT "employeeId"::int,"orgUnitId"::int FROM capability_mobility_coordinator_departments ORDER BY 1,2'
        );
      expect((await departments()).rows).toEqual([
        { employeeId: 11, orgUnitId: 2 },
        { employeeId: 12, orgUnitId: 3 },
      ]);
      expect((await roster()).rows).toEqual(previousRoster);
      const after = (await ledger()).rows;
      expect(after.length).toBeGreaterThan(previousLedger.length);
      expect(after.slice(0, previousLedger.length)).toEqual(previousLedger);
      expect(await current.status()).toEqual({ state: "ready" });
      await expect(
        fixture.pool.query("INSERT INTO capability_mobility_coordinator_departments VALUES (11,2)")
      ).rejects.toMatchObject({ code: "23505" });
      await expect(
        fixture.pool.query("INSERT INTO capability_mobility_coordinator_departments VALUES (13,2)")
      ).rejects.toMatchObject({ code: "23503" });
      await fixture.pool.query(
        "INSERT INTO capability_mobility_coordinator_departments VALUES (11,4)"
      );
      await expect(fixture.pool.query("DELETE FROM org_units WHERE id=4")).rejects.toMatchObject({
        code: "23001",
        constraint: "mobility_coordinator_departments_unit_fk",
      });
      await fixture.pool.query(
        'DELETE FROM capability_mobility_coordinators WHERE "employeeId"=12'
      );
      await fixture.pool.query('UPDATE employees SET "orgUnitId"=3 WHERE id=11');
      await current.upgradeExisting();
      expect((await ledger()).rows).toEqual(after);
      expect((await departments()).rows).toEqual([
        { employeeId: 11, orgUnitId: 2 },
        { employeeId: 11, orgUnitId: 4 },
      ]);
    } finally {
      await fixture.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
