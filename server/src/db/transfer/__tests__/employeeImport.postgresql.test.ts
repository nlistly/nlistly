import { expect, it, vi } from "vitest";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createEmployeeImportStore } from "../employeeImport.js";
vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
const input = {
  csv: "Namecode,First name,Last name,Department,Role,Location,Line manager,Team\nada,Ada,Lovelace,SDG,Engineer,Adelaide,newboss,Platform\nnewboss,New,Manager,SDG,Engineer,Adelaide,admin,Platform",
  mapping: {
    namecode: 0,
    firstName: 1,
    lastName: 2,
    department: 3,
    role: 4,
    location: 5,
    lineManager: 6,
    team: 7,
  },
};
it.skipIf(!url)(
  "atomically imports employees, reporting lines, history and audits; rejects reruns and rolls back audit failure",
  async () => {
    const f = await createRecruitmentPostgresFixture(url!);
    try {
      await f.pool.query(
        "INSERT INTO employees(id,\"firstName\",\"lastName\",namecode,\"securityRole\") VALUES (1,'Admin','Fixture','admin','admin')"
      );
      await f.pool.query("INSERT INTO pay_bands(id,name) VALUES (2,'Band')");
      await f.pool.query("INSERT INTO disciplines(id,name) VALUES (2,'Software')");
      await f.pool.query(
        "INSERT INTO competencies(id,name,\"disciplineId\") VALUES (2,'Engineering',2)"
      );
      await f.pool.query(
        "INSERT INTO roles(id,name,title,\"payBandId\",\"competencyId\") VALUES (2,'Engineer','Engineer',2,2)"
      );
      await f.pool.query("INSERT INTO locations(id,name) VALUES (3,'Adelaide')");
      await f.pool.query("INSERT INTO teams(id,name,\"orgUnitId\") VALUES (4,'Platform',1)");
      const store = createEmployeeImportStore(f.database);
      expect(await store.preview(input, "ADMIN")).toMatchObject({ valid: true, total: 2 });
      expect((await f.pool.query("SELECT id FROM employees")).rowCount).toBe(1);
      expect(await store.import(input, "ADMIN")).toEqual({ status: "imported", created: 2 });
      const people = (
        await f.pool.query(
          'SELECT id,namecode,"lineManagerId","securityRole","roleId","teamId","locationId","orgUnitId" FROM employees ORDER BY id'
        )
      ).rows;
      const ada = people.find((row) => row.namecode === "ada");
      const boss = people.find((row) => row.namecode === "newboss");
      expect(ada).toMatchObject({
        lineManagerId: boss.id,
        securityRole: null,
        roleId: 2,
        teamId: 4,
        locationId: 3,
        orgUnitId: 1,
      });
      expect(boss.lineManagerId).toBe(1);
      for (const table of ["employee_role_history", "employee_team_history"])
        expect((await f.pool.query(`SELECT * FROM ${table}`)).rowCount).toBe(2);
      expect(
        (
          await f.pool.query(
            "SELECT * FROM audit_events WHERE action='created' AND \"entityType\"='employee'"
          )
        ).rowCount
      ).toBe(2);
      expect(await store.import(input, "admin")).toMatchObject({
        status: "invalid",
        preview: { valid: false },
      });
      expect((await f.pool.query("SELECT id FROM employees")).rowCount).toBe(3);
      const snapshot = async () =>
        Promise.all(
          ["employees", "employee_role_history", "employee_team_history", "audit_events"].map(
            async (table) => (await f.pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows
          )
        );
      const before = await snapshot();
      await f.pool.query(
        "CREATE FUNCTION reject_import_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture audit failure'; END $$"
      );
      await f.pool.query(
        "CREATE TRIGGER reject_import_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_import_audit()"
      );
      await expect(
        store.import(
          {
            ...input,
            csv: input.csv.replaceAll("ada", "grace").replaceAll("newboss", "secondboss"),
          },
          "admin"
        )
      ).rejects.toMatchObject({ cause: { code: "P0001", message: "fixture audit failure" } });
      expect(await snapshot()).toEqual(before);
      await f.pool.query("UPDATE employees SET \"securityRole\"='manager' WHERE id=1");
      await expect(store.import(input, "admin")).rejects.toMatchObject({ status: 403 });
    } finally {
      await f.cleanup();
    }
  },
  60000
);
