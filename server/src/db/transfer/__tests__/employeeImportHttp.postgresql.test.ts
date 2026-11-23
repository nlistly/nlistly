import request from "supertest";
import { expect, it, vi } from "vitest";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createEmployeeImportStore } from "../employeeImport.js";
import { createEmployeeStore } from "../../people/employees.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
import { createApp } from "../../../http/app.js";
vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
const input = {
  csv: "Namecode,First name,Last name,Department\nada,Ada,Lovelace,SDG",
  mapping: { namecode: 0, firstName: 1, lastName: 2, department: 3 },
};
it.skipIf(!url)(
  "enforces real mounted HTTP authority and revalidates changed reference data before committing employees",
  async () => {
    const f = await createRecruitmentPostgresFixture(url!);
    try {
      await f.pool.query(
        "INSERT INTO employees(id,\"firstName\",\"lastName\",namecode,\"securityRole\") VALUES (1,'Admin','Fixture','admin','admin')"
      );
      const app = createApp({
        authenticate: (req, _res, next) =>
          req.logIn({ uid: "admin", authorizedByGroupSearch: true }, (error) =>
            next(error ?? undefined)
          ),
        employeeStore: createEmployeeStore(f.database),
        employeeImportStore: createEmployeeImportStore(f.database),
        organisationStore: createOrganisationStore(f.database),
        databaseCheck: async () => true,
      });
      await request(app).post("/api/data-transfer/employees/import").send(input).expect(401);
      const client = request.agent(app);
      await client
        .post("/api/auth/login")
        .send({ username: "admin", password: "synthetic-only" })
        .expect(200);
      for (const role of ["user", "recruiter", "manager", null]) {
        await f.pool.query('UPDATE employees SET "securityRole"=$1 WHERE id=1', [role]);
        await client.get("/api/data-transfer/employees/template").expect(403);
        await client.post("/api/data-transfer/employees/import").send(input).expect(403);
      }
      expect((await f.pool.query("SELECT id FROM employees")).rowCount).toBe(1);
      expect((await f.pool.query("SELECT id FROM audit_events")).rowCount).toBe(0);
      await f.pool.query("UPDATE employees SET \"securityRole\"='admin' WHERE id=1");
      const preview = await client
        .post("/api/data-transfer/employees/preview")
        .send(input)
        .expect(200);
      expect(preview.body).toMatchObject({ valid: true, ready: 1 });
      await f.pool.query("UPDATE org_units SET name='Renamed' WHERE id=1");
      const invalid = await client
        .post("/api/data-transfer/employees/import")
        .send(input)
        .expect(400);
      expect(invalid.body).toMatchObject({ status: "invalid", preview: { valid: false } });
      expect((await f.pool.query("SELECT id FROM employees")).rowCount).toBe(1);
      await f.pool.query("UPDATE org_units SET name='SDG' WHERE id=1");
      await client
        .post("/api/data-transfer/employees/import")
        .send(input)
        .expect(201, { status: "imported", created: 1 });
      expect(
        (await f.pool.query("SELECT * FROM employees WHERE namecode='ada'")).rows[0]
      ).toMatchObject({
        firstName: "Ada",
        lastName: "Lovelace",
        securityRole: null,
        competencyId: null,
        orgUnitId: 1,
      });
      expect(
        (await f.pool.query("SELECT * FROM audit_events WHERE \"entityType\"='employee'")).rows[0]
      ).toMatchObject({ action: "created", changedByEmployeeId: 1 });
    } finally {
      await f.cleanup();
    }
  },
  60000
);
