import request from "supertest";
import { expect, it, vi } from "vitest";
import { createApp } from "../../../http/app.js";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createCapabilityAppointmentStore } from "../capabilityAppointments.js";
import { createEmployeeStore } from "../../people/employees.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;

it.skipIf(!url)(
  "reads current direct-report and discipline eligibility through authenticated HTTP without inferring it from roles or teams",
  async () => {
    const f = await createRecruitmentPostgresFixture(url!);
    try {
      await f.pool.query("INSERT INTO teams(id,name) VALUES (101,'Fixture team')");
      await f.pool.query("INSERT INTO disciplines(id,name) VALUES (101,'Fixture discipline')");
      await f.pool
        .query(`INSERT INTO employees(id,"firstName","lastName",namecode,"securityRole","teamId","lineManagerId",disabled) VALUES
      (1,'Basic','User','basic','user',101,NULL,false),
      (2,'Reporting','User','supervisor','user',NULL,NULL,false),
      (3,'Indirect','User','indirect','user',NULL,NULL,false),
      (4,'Security','Manager','manager','manager',NULL,NULL,false),
      (5,'Security','Recruiter','recruiter','recruiter',NULL,NULL,false),
      (6,'Discipline','Lead','lead','user',NULL,NULL,false),
      (7,'Security','Admin','admin','admin',NULL,NULL,false),
      (8,'No','Access','roleless',NULL,NULL,NULL,false),
      (9,'Disabled','User','disabled','user',NULL,NULL,true),
      (10,'Active','Report','report',NULL,NULL,2,false),
      (11,'Inactive','Report','inactive',NULL,NULL,4,true),
      (12,'Inactive','Connector','connector',NULL,NULL,3,true),
      (13,'Indirect','Report','grandchild',NULL,NULL,12,false)`);
      await f.pool.query(
        'INSERT INTO employee_org_scope_grants("employeeId","orgUnitId","includeDescendants") VALUES (4,1,false)'
      );
      const appointments = createCapabilityAppointmentStore(f.database);
      await appointments.replaceDisciplineLead(101, 6, "admin");
      const app = createApp({
        authenticate: (req, _res, next) =>
          req.logIn({ uid: req.body.username, authorizedByGroupSearch: true }, (error) =>
            next(error ?? undefined)
          ),
        employeeStore: createEmployeeStore(f.database),
        organisationStore: createOrganisationStore(f.database),
        capabilityAppointmentStore: appointments,
        databaseCheck: async () => true,
      });
      for (const [username, reports, disciplineIds] of [
        ["basic", false, []],
        ["supervisor", true, []],
        ["indirect", false, []],
        ["manager", false, []],
        ["recruiter", false, []],
        ["lead", false, [101]],
        ["admin", false, []],
      ] as const) {
        const client = request.agent(app);
        await client
          .post("/api/auth/login")
          .send({ username, password: "synthetic-only" })
          .expect(200);
        const result = await client.get("/api/capability/context").expect(200);
        expect(result.body.hasDirectReports, username).toBe(reports);
        expect(result.body.disciplineIds, username).toEqual(disciplineIds);
        expect(result.headers["cache-control"]).toBe("no-store");
        expect(result.body).not.toHaveProperty("reports");
        if (username === "manager") expect(result.body.teamIds).toContain(101);
      }
      const supervisor = request.agent(app);
      await supervisor
        .post("/api/auth/login")
        .send({ username: "supervisor", password: "synthetic-only" })
        .expect(200);
      await f.pool.query('UPDATE employees SET "lineManagerId"=NULL WHERE id=10');
      expect(
        (await supervisor.get("/api/capability/context").expect(200)).body.hasDirectReports
      ).toBe(false);
      await appointments.replaceDisciplineLead(101, null, "admin");
      expect((await appointments.context("lead")).disciplineIds).toEqual([]);
      for (const username of ["roleless", "disabled", "missing"])
        await expect(appointments.context(username)).rejects.toMatchObject({ status: 403 });
      await request(app).get("/api/capability/context").expect(401);
    } finally {
      await f.cleanup();
    }
  },
  60000
);
