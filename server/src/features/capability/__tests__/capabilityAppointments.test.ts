import { createOrganisationStore } from "../../../db/organisation/organisation.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import { createCapabilityPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { auditEvents, competencyReviews, employees } from "../../../db/schema.js";
import * as appointments from "../../../db/capability/capabilityAppointments.js";
import { validateEmployeeInput } from "../../people/employeeInput.js";
import { createEmployeeStore } from "../../../db/people/employees.js";
import { createCapabilityExceptionStore } from "../../../db/capability/capabilityExceptions.js";
import request from "supertest";
import type { RequestHandler } from "express";
import { createApp } from "../../../http/app.js";
import { createApplicantProfileStore } from "../../../db/recruitment/applicantProfiles.js";
import type { QueryResultRow as RowDataPacket } from "pg";

vi.mock("../../../db/index.js", () => ({ db: undefined }));
const explicitUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const employeeInput = {
  firstName: "Fixture",
  lastName: "Subject",
  namecode: "subject",
  teamId: null,
  roleId: null,
  locationId: null,
  orgUnitId: 1,
};

it("preserves omission and explicit null while validating line manager IDs", () => {
  expect(validateEmployeeInput(employeeInput)).not.toHaveProperty("lineManagerId");
  expect(validateEmployeeInput({ ...employeeInput, lineManagerId: null })).toHaveProperty(
    "lineManagerId",
    null
  );
  expect(validateEmployeeInput({ ...employeeInput, lineManagerId: 2 })).toHaveProperty(
    "lineManagerId",
    2
  );
  for (const lineManagerId of [0, -1, 1.5, "2", true, {}, [], Number.MAX_SAFE_INTEGER + 1]) {
    expect(validateEmployeeInput({ ...employeeInput, lineManagerId })).toBeUndefined();
  }
});

describe.skipIf(!explicitUrl)("capability appointments and reporting lines on PostgreSQL", () => {
  let fixture: Awaited<ReturnType<typeof createCapabilityPostgresFixture>>;
  async function waitForGraphWaiters(expected: number) {
    let waiters = 0;
    for (let attempt = 0; attempt < 100 && waiters < expected; attempt++) {
      const { rows: rows } = await fixture.pool.query<RowDataPacket>(
        "SELECT COUNT(DISTINCT waiting.pid) AS n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0",
        [fixture.schemaName]
      );
      waiters = Number(rows[0]!.n);
      if (waiters < expected) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(waiters).toBe(expected);
  }
  beforeAll(async () => {
    fixture = await createCapabilityPostgresFixture(explicitUrl!);
    await fixture.pool.query("INSERT INTO teams (id,name) VALUES (30,'Fixture team')");
    await fixture.pool.query("INSERT INTO disciplines (id,name) VALUES (10,'Fixture discipline')");
    await fixture.database
      .insert(employees)
      .values([
        {
          id: 1,
          firstName: "Fixture",
          lastName: "Subject",
          namecode: "subject",
          securityRole: "user",
        },
        {
          id: 2,
          firstName: "Fixture",
          lastName: "Reviewer",
          namecode: "reviewer",
          securityRole: "user",
        },
        { id: 3, firstName: "Fixture", lastName: "Lead", namecode: "lead", securityRole: "user" },
        {
          id: 4,
          firstName: "Fixture",
          lastName: "Admin",
          namecode: "admin",
          securityRole: "admin",
        },
        {
          id: 5,
          firstName: "Fixture",
          lastName: "Manager",
          namecode: "manager",
          securityRole: "manager",
        },
        {
          id: 6,
          firstName: "Fixture",
          lastName: "Disabled",
          namecode: "disabled",
          securityRole: "user",
          disabled: true,
        },
        {
          id: 7,
          firstName: "Fixture",
          lastName: "Roleless",
          namecode: "roleless",
          securityRole: null,
        },
      ])
      .returning();
    await fixture.pool.query(
      'INSERT INTO employee_org_scope_grants ("employeeId","orgUnitId","includeDescendants") VALUES (5,1,false)'
    );
  }, 30000);
  afterAll(async () => {
    await fixture?.cleanup();
  });

  it("allows only settings administrators to appoint capability leaders", async () => {
    const store = appointments.createCapabilityAppointmentStore(fixture.database);
    for (const username of ["subject", "manager", "roleless", "disabled", "unmatched"]) {
      await expect(store.replaceDisciplineLead(10, 3, username)).rejects.toMatchObject({
        status: 403,
      });
      await expect(
        store.replaceMobilityCoordinators([{ employeeId: 3, departmentIds: [1] }], username)
      ).rejects.toMatchObject({
        status: 403,
      });
      await expect(store.getConfiguration(username)).rejects.toMatchObject({ status: 403 });
    }
    for (const id of [6, 7, 999]) {
      await expect(store.replaceDisciplineLead(10, id, "admin")).rejects.toMatchObject({
        status: 409,
        code: "invalid_appointment",
      });
      await expect(
        store.replaceMobilityCoordinators([{ employeeId: id, departmentIds: [1] }], "admin")
      ).rejects.toMatchObject({
        status: 409,
      });
    }
    await store.replaceDisciplineLead(10, 3, "admin");
    await store.replaceMobilityCoordinators([{ employeeId: 3, departmentIds: [1] }], "admin");
    expect(await store.getConfiguration("admin")).toEqual({
      disciplineLeads: [{ disciplineId: 10, employeeId: 3 }],
      teamLeads: [],
      mobilityCoordinatorIds: [3],
      mobilityCoordinators: [
        { employeeId: 3, name: "Fixture Lead", appEnabled: true, departmentIds: [1] },
      ],
    });
    expect(await store.context("lead")).toMatchObject({
      employeeId: 3,
      disciplineIds: [10],
      teamIds: [],
      mobilityCoordinator: true,
    });
    expect(await store.context("manager")).toMatchObject({
      employeeId: 5,
      disciplineIds: [],
      teamIds: [30],
      mobilityCoordinator: false,
    });
    expect(await store.resolveActor("lead")).toEqual({
      employeeId: 3,
      username: "lead",
      securityRole: "user",
    });
    expect(
      (await fixture.database.select().from(employees).where(eq(employees.id, 3)))[0]?.securityRole
    ).toBe("user");
    const audits = await fixture.database.select().from(auditEvents);
    expect(audits.map((row) => row.action)).toEqual([
      "discipline_lead_changed",
      "mobility_coordinators_changed",
    ]);
    expect(audits.every((row) => row.changedBy === "admin" && row.changedByEmployeeId === 4)).toBe(
      true
    );
    expect(JSON.stringify(audits)).not.toMatch(/answers|narrative|evidence/);
    await store.replaceMobilityCoordinators([], "admin");
    await store.replaceDisciplineLead(10, null, "admin");
    expect(await store.context("lead")).toMatchObject({
      employeeId: 3,
      disciplineIds: [],
      teamIds: [],
      mobilityCoordinator: false,
    });
  });

  it("rebinds only open reviews and rolls back appointments with their metadata audits", async () => {
    const store = appointments.createCapabilityAppointmentStore(fixture.database);
    await fixture.pool.query(
      "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (101,'Fixture qualification',10)"
    );
    await fixture.pool.query(
      'INSERT INTO capability_scale_versions (id,revision,levels,"createdByEmployeeId") VALUES (1,1,jsonb_build_array(),4)'
    );
    await fixture.pool.query(
      'INSERT INTO competency_framework_versions (id,"competencyId",revision,state,snapshot,"createdByEmployeeId") VALUES (201,101,1,\'published\',jsonb_build_object(),3)'
    );
    await fixture.database
      .insert(employees)
      .values([
        {
          id: 8,
          firstName: "Fixture",
          lastName: "Self submitted",
          namecode: "self-submitted-subject",
          securityRole: "user",
        },
        {
          id: 9,
          firstName: "Fixture",
          lastName: "Reviewer submitted",
          namecode: "reviewer-submitted-subject",
          securityRole: "user",
        },
      ])
      .returning();
    const states = [
      "draft",
      "self_submitted",
      "reviewer_submitted",
      "approved",
      "rejected",
      "withdrawn",
    ] as const;
    await fixture.database
      .insert(competencyReviews)
      .values(
        states.map((state, index) => ({
          id: 100 + index,
          employeeId: index === 1 ? 8 : index === 2 ? 9 : 1,
          reviewerEmployeeId: 2,
          approverEmployeeId: 3,
          competencyId: 101,
          frameworkVersionId: 201,
          state,
          createdByEmployeeId: 1,
        }))
      )
      .returning();
    await fixture.pool.query(
      "INSERT INTO competency_assessments (\"reviewId\",phase,\"authorEmployeeId\",answers,\"createdByEmployeeId\") VALUES (101,'reviewer',2,jsonb_build_array(jsonb_build_object('narrative','PRIVATE EVIDENCE')),2)"
    );
    await fixture.pool.query(
      "INSERT INTO competency_assessments (\"reviewId\",phase,\"authorEmployeeId\",answers,\"createdByEmployeeId\") VALUES (102,'approver',3,jsonb_build_array(jsonb_build_object('narrative','OUTGOING DRAFT')),3)"
    );
    const { rows: evidenceBefore } = await fixture.pool.query(
      "SELECT * FROM competency_assessments WHERE phase = 'reviewer'"
    );
    await store.replaceDisciplineLead(10, 3, "admin");
    const employeeAccess = createEmployeeStore(fixture.database);
    await employeeAccess.setSecurityRole(1, "user", "admin", {
      expected: { securityRole: "user", specialistAssignments: [] },
      disciplineLead: {
        expected: [{ disciplineId: 10, leadEmployeeId: 3 }],
        selected: [10],
      },
    });
    const reviews = await fixture.database
      .select()
      .from(competencyReviews)
      .orderBy(competencyReviews.id);
    expect(reviews.map((row) => [row.state, row.approverEmployeeId, row.version])).toEqual(
      states.map((state, index) => [state, index < 3 ? 1 : 3, index < 3 ? 2 : 1])
    );
    const { rows: evidenceAfter } = await fixture.pool.query(
      "SELECT * FROM competency_assessments WHERE phase = 'reviewer'"
    );
    expect(evidenceAfter).toEqual(evidenceBefore);
    const {
      rows: [outgoing],
    } = await fixture.pool.query("SELECT * FROM competency_assessments WHERE phase = 'approver'");
    expect(outgoing).toMatchObject({
      authorEmployeeId: 3,
      answers: [{ narrative: "OUTGOING DRAFT" }],
      version: 2,
      supersededAt: expect.any(Date),
      submittedAt: null,
    });
    const audits = await fixture.database
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, "review_approver_rebound"));
    expect(audits.map((row) => [row.entityId, row.details])).toEqual(
      [100, 101, 102].map((id) => [id, { before: 3, after: 1 }])
    );
    expect(JSON.stringify(await store.getConfiguration("admin"))).not.toMatch(
      /PRIVATE|answers|reviewer/
    );
    await fixture.pool.query(
      "CREATE OR REPLACE FUNCTION fixture_fail_rebind_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.action = 'security_role_changed' THEN RAISE EXCEPTION USING MESSAGE='fixture audit failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_fail_rebind BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fixture_fail_rebind_function()"
    );
    try {
      await expect(
        employeeAccess.setSecurityRole(2, "manager", "admin", {
          expected: { securityRole: "user", specialistAssignments: [] },
          disciplineLead: {
            expected: [{ disciplineId: 10, leadEmployeeId: 1 }],
            selected: [10],
          },
        })
      ).rejects.toMatchObject({ cause: { code: "P0001", message: "fixture audit failure" } });
      expect(
        (await fixture.database.select().from(employees).where(eq(employees.id, 2)))[0]
          ?.securityRole
      ).toBe("user");
      expect((await store.getConfiguration("admin")).disciplineLeads).toEqual([
        { disciplineId: 10, employeeId: 1 },
      ]);
      expect(
        await fixture.database.select().from(competencyReviews).orderBy(competencyReviews.id)
      ).toEqual(reviews);
      expect(
        await fixture.database
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.action, "review_approver_rebound"))
      ).toEqual(audits);
    } finally {
      await fixture.pool.query("DROP TRIGGER fixture_fail_rebind ON audit_events");
    }
    await store.replaceDisciplineLead(10, null, "admin");
    expect(
      (await fixture.database.select().from(competencyReviews).orderBy(competencyReviews.id)).map(
        (row) => row.approverEmployeeId
      )
    ).toEqual([null, null, null, 3, 3, 3]);
  });

  it("lets an authorised people manager set a real line manager", async () => {
    const store = createEmployeeStore(fixture.database);
    for (const lineManagerId of [1, 6, 999]) {
      await expect(
        store.update(1, { ...employeeInput, lineManagerId }, "manager")
      ).rejects.toMatchObject({ status: 409 });
    }
    const updated = await store.update(1, { ...employeeInput, lineManagerId: 2 }, "manager");
    expect(await store.update(1, { ...employeeInput, lineManagerId: 7 }, "manager")).toMatchObject({
      lineManagerId: 7,
    });
    await store.update(1, { ...employeeInput, lineManagerId: 2 }, "manager");
    expect(updated).toMatchObject({ id: 1, lineManagerId: 2 });
    expect(
      await store.update(1, { ...employeeInput, lastName: "Changed" }, "manager")
    ).toMatchObject({ lineManagerId: 2 });
    expect(
      await store.update(1, { ...employeeInput, lineManagerId: null }, "manager")
    ).toMatchObject({ lineManagerId: null });
    const created = await store.create(
      { ...employeeInput, namecode: "new-report", lineManagerId: 2 },
      "manager"
    );
    expect(created).toMatchObject({ lineManagerId: 2, securityRole: null });
    await expect(
      store.create({ ...employeeInput, namecode: "invalid-report", lineManagerId: 6 }, "manager")
    ).rejects.toMatchObject({ status: 409 });
  });

  it("rolls back employee reporting lines histories and creates when their audit fails", async () => {
    const store = createEmployeeStore(fixture.database);
    await fixture.pool.query("INSERT INTO pay_bands (id,name) VALUES (1,'Fixture band')");
    await fixture.pool.query(
      "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (102,'Fixture rollback qualification',10)"
    );
    await fixture.pool.query(
      "INSERT INTO roles (id,name,title,\"payBandId\",\"competencyId\") VALUES (20,'Fixture role','Fixture title',1,102)"
    );
    await appointments
      .createCapabilityAppointmentStore(fixture.database)
      .replaceDisciplineLead(10, 3, "admin");
    const exceptionStore = createCapabilityExceptionStore(fixture.database);
    const exception = await exceptionStore.createException(
      { employeeId: 1, targetRoleId: 20, reason: "Synthetic reporting rollback setup" },
      "manager"
    );
    await exceptionStore.decideException(
      exception.id,
      { decision: "approve", reason: "Synthetic bound approval", version: exception.version },
      "lead"
    );
    await store.update(
      1,
      {
        ...employeeInput,
        teamId: 30,
        roleId: 20,
        lineManagerId: null,
      },
      "manager"
    );
    const snapshot = async () => {
      const rows: unknown[] = [];
      for (const table of [
        "employees",
        "employee_team_history",
        "employee_role_history",
        "audit_events",
      ]) {
        rows.push((await fixture.pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows);
      }
      return rows;
    };
    const before = await snapshot();
    await fixture.pool.query(
      "CREATE OR REPLACE FUNCTION fixture_fail_employee_audit_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.\"entityType\" = 'employee' THEN RAISE EXCEPTION USING MESSAGE='fixture employee audit failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_fail_employee_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fixture_fail_employee_audit_function()"
    );
    try {
      await expect(
        store.update(1, { ...employeeInput, lineManagerId: 2 }, "manager")
      ).rejects.toThrow();
      expect(await snapshot()).toEqual(before);
      await expect(
        store.create(
          { ...employeeInput, namecode: "rollback-create", teamId: 30, lineManagerId: 2 },
          "manager"
        )
      ).rejects.toMatchObject({ cause: { message: "fixture employee audit failure" } });
      expect(await snapshot()).toEqual(before);
    } finally {
      await fixture.pool.query("DROP TRIGGER fixture_fail_employee_audit ON audit_events");
    }
  });

  it("rejects indirect reporting cycles under concurrent graph edits on PostgreSQL", async () => {
    const store = createEmployeeStore(fixture.database);
    await fixture.database
      .insert(employees)
      .values(
        [50, 51, 52, 60, 61].map((id) => ({
          id,
          namecode: `graph-${id}`,
          firstName: "Fixture",
          lastName: `Graph ${id}`,
          securityRole: "user",
        }))
      )
      .returning();
    const input = (id: number, lineManagerId: number | null) => ({
      ...employeeInput,
      namecode: `graph-${id}`,
      lastName: `Graph ${id}`,
      lineManagerId,
    });
    await store.update(50, input(50, 51), "manager");
    await store.update(51, input(51, 52), "manager");
    await expect(store.update(52, input(52, 50), "manager")).rejects.toMatchObject({
      status: 409,
      code: "reporting_cycle",
    });

    // Hold the first graph row so both real pooled transactions must overlap.
    // Verify engine lock waits before releasing, rather than trusting timing.
    const blocker = await fixture.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees ORDER BY id LIMIT 1 FOR UPDATE");
    const operations = [
      store.update(60, input(60, 61), "manager"),
      store.update(61, input(61, 60), "manager"),
    ];
    const settled = Promise.allSettled(operations);
    try {
      await waitForGraphWaiters(2);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    const results = await settled;
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected").map((result) => result.reason)
    ).toEqual([expect.objectContaining({ status: 409, code: "reporting_cycle" })]);
    const graph = await fixture.database.select().from(employees);
    expect(
      graph.find((row) => row.id === 60)?.lineManagerId === 61 &&
        graph.find((row) => row.id === 61)?.lineManagerId === 60
    ).toBe(false);
  });

  it("enforces existing people-edit authority and safe reporting conflicts over HTTP", async () => {
    const store = createEmployeeStore(fixture.database);
    const authenticate: RequestHandler = (req, _res, next) =>
      req.logIn({ uid: req.body.username, authorizedByGroupSearch: true }, (error) =>
        next(error ?? undefined)
      );
    const app = createApp({
      organisationStore: createOrganisationStore(fixture.database),
      employeeStore: store,
      authenticate,
      databaseCheck: async () => {
        await fixture.pool.query("SELECT 1");
        return true;
      },
      roleLookup: async (username) => (await store.findByNamecode(username))?.securityRole ?? null,
    });
    const manager = request.agent(app);
    await manager
      .post("/api/auth/login")
      .send({ username: "manager", password: "test" })
      .expect(200);
    const blocked = await manager
      .patch("/api/employees/1")
      .send({ ...employeeInput, lineManagerId: 6 })
      .expect(409);
    expect(blocked.body).toEqual({
      error: "Select an active line manager",
      code: "invalid_line_manager",
    });
    await manager
      .patch("/api/employees/1")
      .send({ ...employeeInput, lineManagerId: 2 })
      .expect(200);
    const list = await manager.get("/api/employees").expect(200);
    expect(list.body.find((row: { id: number }) => row.id === 1)).toMatchObject({
      lineManagerId: 2,
    });
    await manager
      .patch("/api/employees/4")
      .send({ ...employeeInput, lineManagerId: 2 })
      .expect(403);
    await manager
      .patch("/api/employees/5")
      .send({ ...employeeInput, lineManagerId: 2 })
      .expect(403);
    const user = request.agent(app);
    await user.post("/api/auth/login").send({ username: "subject", password: "test" }).expect(200);
    await user
      .patch("/api/employees/2")
      .send({ ...employeeInput, lineManagerId: 3 })
      .expect(403);
    expect(
      (await fixture.database.select().from(employees).where(eq(employees.id, 4)))[0]?.lineManagerId
    ).toBeNull();
  });

  it("validates and locks the graph for applicant-to-employee reporting lines", async () => {
    const store = createApplicantProfileStore(fixture.database);
    const applicant = await store.create(
      { firstName: "Fixture", lastName: "Conversion" },
      "manager"
    );
    await expect(
      store.createOrLinkEmployee(
        applicant.id,
        { employee: { ...employeeInput, namecode: "conversion-invalid", lineManagerId: 6 } },
        "manager"
      )
    ).rejects.toMatchObject({ status: 409, code: "invalid_line_manager" });
    expect(
      (
        await fixture.pool.query<RowDataPacket>('SELECT "employeeId" FROM applicants WHERE id=$1', [
          applicant.id,
        ])
      ).rows[0]!.employeeId
    ).toBeNull();
    const blocker = await fixture.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees ORDER BY id LIMIT 1 FOR UPDATE");
    const conversion = store.createOrLinkEmployee(
      applicant.id,
      { employee: { ...employeeInput, namecode: "converted", lineManagerId: 2 } },
      "manager"
    );
    try {
      await waitForGraphWaiters(1);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    const converted = await conversion;
    expect(converted.status).toBe("linked");
    const rows = await fixture.database
      .select()
      .from(employees)
      .where(eq(employees.namecode, "converted"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ lineManagerId: 2, securityRole: null, competencyId: null });
  });

  it("resolves current appointment scopes without inheriting settings authority", async () => {
    const store = appointments.createCapabilityAppointmentStore(fixture.database);
    await store.replaceDisciplineLead(10, 3, "admin");
    await fixture.pool.query('UPDATE employees SET "teamId"=30,"lineManagerId"=3 WHERE id=1');
    await store.replaceMobilityCoordinators([{ employeeId: 3, departmentIds: [1] }], "admin");
    for (const username of ["admin", "manager", "subject"]) {
      await expect(store.requireDisciplineLead(username, 10)).rejects.toMatchObject({
        status: 404,
      });
      if (username === "subject")
        await expect(store.requireTeamLead(username, 30)).rejects.toMatchObject({ status: 404 });
      else
        expect(await store.requireTeamLead(username, 30)).toMatchObject({
          securityRole: username === "admin" ? "admin" : "manager",
        });
      await expect(store.requireMobilityCoordinator(username)).rejects.toMatchObject({
        status: 404,
      });
    }
    expect(await store.requireDisciplineLead("lead", 10)).toMatchObject({
      employeeId: 3,
      securityRole: "user",
    });
    expect(await store.requireTeamLead("lead", 30)).toMatchObject({ employeeId: 3 });
    expect(await store.requireMobilityCoordinator("lead")).toMatchObject({ employeeId: 3 });
    await expect(store.requireDisciplineLead("lead", 999)).rejects.toMatchObject({ status: 404 });
    await expect(store.requireTeamLead("lead", 999)).rejects.toMatchObject({ status: 404 });
    await fixture.database.update(employees).set({ disabled: true }).where(eq(employees.id, 3));
    await expect(store.requireDisciplineLead("lead", 10)).rejects.toMatchObject({ status: 403 });
    await fixture.database
      .update(employees)
      .set({ disabled: false, securityRole: null })
      .where(eq(employees.id, 3));
    await expect(store.requireTeamLead("lead", 30)).rejects.toMatchObject({ status: 403 });
    await fixture.database
      .update(employees)
      .set({ securityRole: "user" })
      .where(eq(employees.id, 3));
    const staleContext = await store.context("lead");
    expect(staleContext.teamIds).toEqual([30]);
    await fixture.pool.query('UPDATE employees SET "teamId"=NULL,"lineManagerId"=NULL WHERE id=1');
    await store.replaceMobilityCoordinators([], "admin");
    await store.replaceDisciplineLead(10, null, "admin");
    await expect(store.requireTeamLead("lead", 30)).rejects.toMatchObject({ status: 404 });
    await expect(store.requireMobilityCoordinator("lead")).rejects.toMatchObject({ status: 404 });
    await expect(store.requireDisciplineLead("lead", 10)).rejects.toMatchObject({ status: 404 });
  });

  it("keeps review manager snapshots unchanged by reporting-line edits", async () => {
    await fixture.pool.query(
      "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (103,'Fixture pinned routing',10)"
    );
    await fixture.pool.query(
      'INSERT INTO competency_framework_versions (id,"competencyId",revision,state,snapshot,"createdByEmployeeId") VALUES (203,103,1,\'published\',jsonb_build_object(),3)'
    );
    await fixture.database
      .insert(competencyReviews)
      .values({
        id: 301,
        employeeId: 1,
        reviewerEmployeeId: 2,
        approverEmployeeId: 3,
        competencyId: 103,
        frameworkVersionId: 203,
        state: "self_submitted",
        createdByEmployeeId: 1,
      })
      .returning();
    const before = await fixture.database
      .select()
      .from(competencyReviews)
      .where(eq(competencyReviews.id, 301));
    expect(before).toHaveLength(1);
    await createEmployeeStore(fixture.database).update(
      1,
      { ...employeeInput, lineManagerId: 3 },
      "manager"
    );
    expect(
      await fixture.database.select().from(competencyReviews).where(eq(competencyReviews.id, 301))
    ).toEqual(before);
  });

  it("rolls back coordinator replacements with audit failures", async () => {
    const store = appointments.createCapabilityAppointmentStore(fixture.database);
    await store.replaceMobilityCoordinators([{ employeeId: 2, departmentIds: [1] }], "admin");
    const before = await store.getConfiguration("admin");
    const auditsBefore = await fixture.database.select().from(auditEvents);
    await fixture.pool.query(
      "CREATE OR REPLACE FUNCTION fixture_fail_roster_audit_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.action = 'mobility_coordinators_changed' THEN RAISE EXCEPTION USING MESSAGE='fixture roster audit failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_fail_roster_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fixture_fail_roster_audit_function()"
    );
    try {
      await expect(
        store.replaceMobilityCoordinators(
          [
            { employeeId: 1, departmentIds: [1] },
            { employeeId: 3, departmentIds: [1] },
          ],
          "admin"
        )
      ).rejects.toThrow();
      expect(await store.getConfiguration("admin")).toEqual(before);
      expect(await fixture.database.select().from(auditEvents)).toEqual(auditsBefore);
    } finally {
      await fixture.pool.query("DROP TRIGGER fixture_fail_roster_audit ON audit_events");
    }
  });

  it("audits the preserved reporting line rather than recording an omitted field as cleared", async () => {
    const store = createEmployeeStore(fixture.database);
    await store.update(1, { ...employeeInput, lineManagerId: 2 }, "manager");
    await store.update(1, { ...employeeInput, lastName: "Omitted manager" }, "manager");
    const [event] = await fixture.database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.entityType, "employee"),
          eq(auditEvents.entityId, 1),
          eq(auditEvents.action, "updated")
        )
      )
      .orderBy(desc(auditEvents.id))
      .limit(1);
    expect(event?.details).toMatchObject({
      before: { lineManagerId: 2 },
      after: { lineManagerId: 2, lastName: "Omitted manager" },
    });
  });
});
