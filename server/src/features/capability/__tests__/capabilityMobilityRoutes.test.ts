import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
import type { QueryResultRow as RowDataPacket } from "pg";
import { execFileSync } from "node:child_process";
vi.mock("../../../db/index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("private mobility on real PostgreSQL and authenticated HTTP", () => {
  let f: Awaited<ReturnType<typeof createReviewFixture>>;
  beforeAll(async () => {
    f = await createReviewFixture(url!, { prepareLeadDraft: true });
  }, 30000);
  afterAll(async () => f?.cleanup());
  async function unchangedDomain() {
    const tables = [
      "employees",
      "employee_role_history",
      "employee_team_history",
      "applicants",
      "rars",
      "rar_applicants",
      "employee_competency_awards",
      "competency_reviews",
      "competency_assessments",
    ];
    return Promise.all(
      tables.map(
        async (table) =>
          (await f.pool.query<RowDataPacket>(`SELECT * FROM ${table} ORDER BY id`)).rows
      )
    );
  }
  async function waitForEmployeeWaiters(minimum: number) {
    let count = 0;
    for (let attempt = 0; attempt < 150 && count < minimum; attempt++) {
      const { rows: rows } = await f.pool.query<RowDataPacket>(
        "SELECT COUNT(*) AS n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name ='employees'",
        [f.schemaName]
      );
      count = Number(rows[0]!.n);
      if (count < minimum) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(count).toBeGreaterThanOrEqual(minimum);
  }
  async function role(id: number) {
    const framework = await f.target();
    await f.pool.query(
      "INSERT INTO pay_bands (id,name) VALUES (10,'Synthetic band') ON CONFLICT DO NOTHING"
    );
    await f.pool.query(
      'INSERT INTO roles (id,name,title,"payBandId","competencyId") VALUES ($1, $2, $3,10,$4)',
      [id, `Role ${id}`, `Title ${id}`, framework.competencyId]
    );
    return framework;
  }
  it("explores all job roles using the same exact award membership rule", async () => {
    expect(
      (await (await f.agent("subject")).get("/api/capability/mobility/roles").expect(200)).body
    ).toEqual([]);
    const required = await role(10);
    const other = await role(20);
    const subject = await f.agent("subject");
    const review = await f.reviewerSubmitted(1, required.competencyId);
    const approved = (
      await (
        await f.agent("lead")
      )
        .post(`/api/capability/reviews/${review.id}/decision`)
        .send({
          decision: "approve",
          reason: "Below-target recognition remains exact",
          makePrimary: true,
          version: review.version,
        })
        .expect(200)
    ).body;
    const second = await f.reviewerSubmitted(2, other.competencyId);
    await (
      await f.agent("lead")
    )
      .post(`/api/capability/reviews/${second.id}/decision`)
      .send({ decision: "approve", reason: "", makePrimary: true, version: second.version })
      .expect(200);
    const roles = (await subject.get("/api/capability/mobility/roles").expect(200)).body;
    expect(roles.map((r: { id: number }) => r.id)).toEqual([10, 20]);
    expect(roles[0]).toMatchObject({
      id: 10,
      name: "Role 10",
      title: "Title 10",
      requiredQualification: { id: required.competencyId, disciplineId: 10 },
      readiness: { state: "recognised", requiredCompetencyId: required.competencyId },
      expectations: {
        state: "configured",
        framework: { id: required.id, snapshot: required.snapshot },
      },
    });
    expect(JSON.stringify(roles)).not.toMatch(
      /vacancy|salary|payBand|transfer|reviewId|answers|narrative|score|rankPercentage/
    );
    const reviewerRoles = (
      await (await f.agent("reviewer")).get("/api/capability/mobility/roles").expect(200)
    ).body;
    expect(reviewerRoles[0].readiness.state).toBe("not_recorded");
    const draft = await f.frameworks.createFramework(
      required.competencyId,
      { scaleVersionId: f.scale.id, criteria: [{ criterionId: f.criterion.id, targetRank: 1 }] },
      "lead"
    );
    expect(
      (await subject.get("/api/capability/mobility/roles")).body[0].expectations.framework.id
    ).toBe(required.id);
    const latest = await f.frameworks.publishFramework(
      draft.id,
      { version: draft.version },
      "lead"
    );
    expect(
      (await subject.get("/api/capability/mobility/roles")).body[0].expectations.framework.id
    ).toBe(latest.id);
    await f.frameworks.retireFramework(latest.id, { version: latest.version }, "lead");
    expect((await subject.get("/api/capability/mobility/roles")).body[0]).toMatchObject({
      readiness: { state: "recognised" },
      expectations: { state: "not_configured", framework: null },
    });
    await (
      await f.agent("lead")
    )
      .post(`/api/capability/awards/${approved.award.id}/revoke`)
      .send({
        reason: "Revoked recognition",
        replacementAwardId: null,
        version: approved.award.version,
      })
      .expect(200);
    expect((await subject.get("/api/capability/mobility/roles")).body[0].readiness.state).toBe(
      "not_recorded"
    );
    for (const query of ["employeeId=2", "openOnly=true", "roleId=10"])
      await subject.get(`/api/capability/mobility/roles?${query}`).expect(400);
    await request(f.app("subject")).get("/api/capability/mobility/roles").expect(401);
  });
  it("keeps interests private to the employee and appointed coordinators", async () => {
    await role(30);
    await f.pool.query(
      "INSERT INTO teams (id,name) VALUES (70,'Line manager is not a coordinator')"
    );
    await f.pool.query('UPDATE employees SET "teamId"=70,"lineManagerId"=3 WHERE id=8');
    await f.pool.query(
      "INSERT INTO capability_mobility_interests (\"employeeId\",\"roleId\",message,\"coordinatorNote\",\"createdByEmployeeId\") VALUES (1,30,'Private interest sentinel','Private coordinator note',1),(2,30,'Other interest','Other note',2)"
    );
    const subject = await f.agent("subject");
    const lead = await f.agent("lead");
    const own = (await subject.get("/api/capability/mobility/interests").expect(200)).body;
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({
      subject: { id: 1, firstName: "Synthetic", lastName: "Subject" },
      role: { id: 30, readiness: { state: "not_recorded" } },
      message: "Private interest sentinel",
      coordinatorNote: "Private coordinator note",
      state: "submitted",
      version: 1,
    });
    for (const username of ["lead", "admin", "manager", "reviewer", "replacement"]) {
      const client = await f.agent(username);
      await client.get("/api/capability/mobility/interests?scope=inbox").expect(404);
      const records = (await client.get("/api/capability/mobility/interests").expect(200)).body;
      expect(JSON.stringify(records)).not.toContain("Private interest sentinel");
      await client.get(`/api/capability/mobility/interests/${own[0].id}`).expect(404);
    }
    await f.appointments.replaceMobilityCoordinators(
      [{ employeeId: 3, departmentIds: [1] }],
      "admin"
    );
    const inbox = (await lead.get("/api/capability/mobility/interests?scope=inbox").expect(200))
      .body;
    expect(inbox).toHaveLength(2);
    expect(inbox.find((i: { subject: { id: number } }) => i.subject.id === 1)).toEqual(own[0]);
    expect((await lead.get("/api/capability/mobility/interests")).body).toEqual([]);
    expect(JSON.stringify(inbox)).not.toMatch(
      /reviewId|assessment|answers|evidence|actions|securityRole|lineManager|salary|payBand/
    );
    for (const query of [
      "employeeId=1",
      "scope=all",
      "scope[]=inbox",
      "scope=inbox&scope=own",
      "scope=inbox&roleId=30",
      "from=2026-01-01",
    ])
      await lead.get(`/api/capability/mobility/interests?${query}`).expect(400);
    await f.appointments.replaceMobilityCoordinators([], "admin");
    await lead.get("/api/capability/mobility/interests?scope=inbox").expect(404);
    for (const username of ["roleless", "disabled"]) {
      const client = await f.agent(username);
      await client.get("/api/capability/mobility/interests").expect(403);
      await client.get("/api/capability/mobility/roles").expect(403);
    }
  });
  it("acknowledges closes and withdraws interests without assigning roles or creating applications", async () => {
    await role(40);
    await f.appointments.replaceMobilityCoordinators(
      [{ employeeId: 3, departmentIds: [1] }],
      "admin"
    );
    await f.pool.query("INSERT INTO teams (id,name) VALUES (90,'Existing assignment')");
    await f.pool.query('UPDATE employees SET "roleId"=40,"teamId"=90 WHERE id=1');
    await f.pool.query(
      'INSERT INTO employee_role_history ("employeeId","roleId","startedAt","createdByEmployeeId") VALUES (1,40,\'2020-01-01\',1)'
    );
    await f.pool.query(
      'INSERT INTO employee_team_history ("employeeId","teamId","startedAt","createdByEmployeeId") VALUES (1,90,\'2020-01-01\',1)'
    );
    await f.pool.query(
      'INSERT INTO applicants (id,"firstName","lastName","employeeId") VALUES (90,\'Existing\',\'Recruitment identity\',1)'
    );
    await f.pool.query(
      "INSERT INTO rar_statuses (id,name,\"sortOrder\") VALUES (90,'Existing status',1)"
    );
    await f.pool.query("INSERT INTO locations (id,name) VALUES (90,'Existing location')");
    await f.pool.query(
      "INSERT INTO workflow_states (id,name,\"sortOrder\") VALUES (90,'Existing state',1)"
    );
    await f.pool.query(
      'INSERT INTO rars (id,link,"roleId",quantity,"locationId","statusId","createdByEmployeeId") VALUES (90,\'https://example.test/existing\',40,1,90,90,1)'
    );
    await f.pool.query(
      'INSERT INTO rar_applicants (id,"rarId","applicantId","workflowStateId") VALUES (90,90,90,90)'
    );
    // The history-reader's ordinary authority is independent of mobility custody.
    await f.pool.query(
      'INSERT INTO employee_org_scope_grants ("employeeId","orgUnitId","includeDescendants") VALUES (6,1,false)'
    );
    const subject = await f.agent("subject");
    const lead = await f.agent("lead");
    const review = await f.reviewerSubmitted(2);
    await lead
      .post(`/api/capability/reviews/${review.id}/decision`)
      .send({
        decision: "approve",
        reason: "Existing recognition is not mobility",
        makePrimary: false,
        version: review.version,
      })
      .expect(200);
    const baseline = await unchangedDomain();
    const created = (
      await subject
        .post("/api/capability/mobility/interests")
        .send({ roleId: 40, message: "  Private mobility motivation  " })
        .expect(201)
    ).body;
    expect(created).toMatchObject({
      subject: { id: 1 },
      role: { id: 40 },
      message: "Private mobility motivation",
      state: "submitted",
      version: 1,
      coordinatorNote: null,
      closedAt: null,
    });
    await subject
      .post("/api/capability/mobility/interests")
      .send({ roleId: 40, message: "Duplicate" })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("interest_exists"));
    for (const username of ["admin", "manager", "reviewer", "replacement"]) {
      const client = await f.agent(username);
      for (const command of ["withdraw", "acknowledge", "close"])
        await client
          .post(`/api/capability/mobility/interests/${created.id}/${command}`)
          .send(command === "withdraw" ? { version: 1 } : { version: 1, note: "Intrusion" })
          .expect(404);
    }
    await subject
      .post(`/api/capability/mobility/interests/${created.id}/acknowledge`)
      .send({ version: 1, note: "Intrusion" })
      .expect(404);
    const acknowledged = (
      await lead
        .post(`/api/capability/mobility/interests/${created.id}/acknowledge`)
        .send({ version: 1, note: "  Coordinator response  " })
        .expect(200)
    ).body;
    expect(acknowledged).toMatchObject({
      state: "acknowledged",
      coordinatorNote: "Coordinator response",
      version: 2,
    });
    await subject
      .post("/api/capability/mobility/interests")
      .send({ roleId: 40, message: "Still duplicate" })
      .expect(409);
    await lead
      .post(`/api/capability/mobility/interests/${created.id}/close`)
      .send({ version: 1, note: "Stale" })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("stale_version"));
    const closed = (
      await lead
        .post(`/api/capability/mobility/interests/${created.id}/close`)
        .send({ version: 2, note: "Discussion complete, not a transfer" })
        .expect(200)
    ).body;
    expect(closed).toMatchObject({ state: "closed", version: 3 });
    expect(Number.isFinite(Date.parse(closed.closedAt))).toBe(true);
    await subject
      .post(`/api/capability/mobility/interests/${created.id}/withdraw`)
      .send({ version: 3 })
      .expect(409);
    await lead
      .post(`/api/capability/mobility/interests/${created.id}/acknowledge`)
      .send({ version: 3, note: "No reopen" })
      .expect(409);
    const next = (
      await subject
        .post("/api/capability/mobility/interests")
        .send({ roleId: 40, message: "New historical row" })
        .expect(201)
    ).body;
    expect(next.id).not.toBe(created.id);
    await subject
      .post(`/api/capability/mobility/interests/${next.id}/withdraw`)
      .send({ version: 1 })
      .expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ state: "withdrawn", version: 2 }));
    await lead
      .post(`/api/capability/mobility/interests/${next.id}/close`)
      .send({ version: 2, note: "No reopen" })
      .expect(409);
    const direct = (
      await subject
        .post("/api/capability/mobility/interests")
        .send({ roleId: 40, message: "Direct close allowed" })
        .expect(201)
    ).body;
    await lead
      .post(`/api/capability/mobility/interests/${direct.id}/close`)
      .send({ version: 1, note: "" })
      .expect(200);
    expect(
      (await subject.get("/api/capability/mobility/interests")).body.filter(
        (i: { role: { id: number } }) => i.role.id === 40
      )
    ).toHaveLength(3);
    expect(await unchangedDomain()).toEqual(baseline);
    const { rows: audit } = await f.pool.query<RowDataPacket>(
      "SELECT * FROM audit_events WHERE \"entityType\"='capability_mobility_interest'"
    );
    expect(audit).toHaveLength(7);
    expect(JSON.stringify(audit)).not.toMatch(
      /motivation|Coordinator response|Discussion complete|New historical|Direct close/
    );
    const { rows: history } = await f.pool.query<RowDataPacket>(
      "SELECT * FROM audit_events WHERE \"entityType\"='employee'"
    );
    expect(JSON.stringify(history)).not.toMatch(/motivation|Coordinator response/);
    const employeeHistory = (
      await (await f.agent("manager")).get("/api/employees/1/history").expect(200)
    ).body;
    expect(JSON.stringify(employeeHistory)).not.toMatch(
      /motivation|Coordinator response|Discussion complete|New historical|Direct close/
    );
  });
  it("strictly validates mobility commands and never accepts caller identity or state", async () => {
    await role(50);
    await f.appointments.replaceMobilityCoordinators(
      [{ employeeId: 3, departmentIds: [1] }],
      "admin"
    );
    const subject = await f.agent("subject");
    const lead = await f.agent("lead");
    const input = { roleId: 50, message: "Valid" };
    for (const extra of [
      { employeeId: 2 },
      { subjectId: 2 },
      { state: "acknowledged" },
      { roleId: "50" },
      { roleId: 0 },
      { message: "" },
      { message: " " },
      { message: "x".repeat(2001) },
      { message: ["coerced"] },
    ])
      await subject
        .post("/api/capability/mobility/interests")
        .send({ ...input, ...extra })
        .expect(400);
    await subject
      .post("/api/capability/mobility/interests")
      .send({ roleId: 999999, message: "No role" })
      .expect(404);
    const interest = (
      await subject
        .post("/api/capability/mobility/interests")
        .send({ ...input, message: "x".repeat(2000) })
        .expect(201)
    ).body;
    for (const id of ["01", "1e2", "-1", "0"])
      await subject
        .post(`/api/capability/mobility/interests/${id}/withdraw`)
        .send({ version: 1 })
        .expect(400);
    for (const command of ["acknowledge", "close"]) {
      for (const extra of [
        { version: "1" },
        { version: 0 },
        { version: 1.5 },
        { note: null },
        { note: ["coerced"] },
        { note: "x".repeat(4001) },
        { state: "closed" },
        { employeeId: 2 },
        { message: "Edit forbidden" },
      ])
        await lead
          .post(`/api/capability/mobility/interests/${interest.id}/${command}`)
          .send({ version: 1, note: "", ...extra })
          .expect(400);
      await lead
        .post(`/api/capability/mobility/interests/999999/${command}`)
        .send({ version: 1, note: "" })
        .expect(404);
    }
    await subject
      .post(`/api/capability/mobility/interests/${interest.id}/withdraw`)
      .send({ version: 1, note: "Forbidden" })
      .expect(400);
    const ack = (
      await lead
        .post(`/api/capability/mobility/interests/${interest.id}/acknowledge`)
        .send({ version: 1, note: "x".repeat(4000) })
        .expect(200)
    ).body;
    await lead
      .post(`/api/capability/mobility/interests/${interest.id}/acknowledge`)
      .send({ version: ack.version, note: "Repeat" })
      .expect(409);
    await subject
      .post(`/api/capability/mobility/interests/${interest.id}/withdraw`)
      .send({ version: ack.version })
      .expect(200);
    for (const username of ["disabled", "roleless"])
      await (
        await f.agent(username)
      )
        .post("/api/capability/mobility/interests")
        .send(input)
        .expect(403);
  });
  it("rolls back every interest mutation when its metadata audit fails", async () => {
    await role(60);
    await f.appointments.replaceMobilityCoordinators(
      [{ employeeId: 3, departmentIds: [1] }],
      "admin"
    );
    const subject = await f.agent("subject");
    const lead = await f.agent("lead");
    const snapshot = async () => ({
      domain: await unchangedDomain(),
      interests: (
        await f.pool.query<RowDataPacket>("SELECT * FROM capability_mobility_interests ORDER BY id")
      ).rows,
      audits: (await f.pool.query<RowDataPacket>("SELECT * FROM audit_events ORDER BY id")).rows,
    });
    const fail = async (run: () => Promise<unknown>) => {
      const before = await snapshot();
      await f.pool.query(
        "CREATE OR REPLACE FUNCTION fixture_fail_mobility_audit_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.\"entityType\"='capability_mobility_interest' THEN RAISE EXCEPTION USING MESSAGE='private audit sentinel', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_fail_mobility_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fixture_fail_mobility_audit_function()"
      );
      try {
        await run();
        expect(await snapshot()).toEqual(before);
      } finally {
        await f.pool.query("DROP TRIGGER fixture_fail_mobility_audit ON audit_events");
      }
    };
    await fail(async () => {
      await subject
        .post("/api/capability/mobility/interests")
        .send({ roleId: 60, message: "Must rollback" })
        .expect(500)
        .expect(({ body }) => expect(JSON.stringify(body)).not.toMatch(/sentinel|SQL|rollback/));
    });
    const created = (
      await subject
        .post("/api/capability/mobility/interests")
        .send({ roleId: 60, message: "Retained" })
        .expect(201)
    ).body;
    for (const command of ["acknowledge", "close", "withdraw"])
      await fail(async () => {
        await (command === "withdraw" ? subject : lead)
          .post(`/api/capability/mobility/interests/${created.id}/${command}`)
          .send(command === "withdraw" ? { version: 1 } : { version: 1, note: "Never persist" })
          .expect(500);
      });
    const ack = (
      await lead
        .post(`/api/capability/mobility/interests/${created.id}/acknowledge`)
        .send({ version: 1, note: "Retained note" })
        .expect(200)
    ).body;
    await fail(async () => {
      await lead
        .post(`/api/capability/mobility/interests/${created.id}/close`)
        .send({ version: ack.version, note: "Never close" })
        .expect(500);
    });
  });
  it("serializes independent duplicate submissions and competing terminal commands with real lock waiters", async () => {
    await role(70);
    await f.appointments.replaceMobilityCoordinators(
      [{ employeeId: 3, departmentIds: [1] }],
      "admin"
    );
    const subject = await f.agent("subject");
    const second = await f.agent("subject");
    const lead = await f.agent("lead");
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    const input = { roleId: 70, message: "Concurrent interest" };
    const first = subject
      .post("/api/capability/mobility/interests")
      .send(input)
      .then((r) => r);
    const other = second
      .post("/api/capability/mobility/interests")
      .send(input)
      .then((r) => r);
    try {
      await waitForEmployeeWaiters(2);
    } finally {
      await blocker.query("COMMIT");
      blocker.release();
    }
    const submissions = await Promise.all([first, other]);
    expect(submissions.map((r) => r.status).sort()).toEqual([201, 409]);
    const created = submissions.find((r) => r.status === 201)!.body;
    expect(submissions.find((r) => r.status === 409)!.body.code).toBe("interest_exists");
    const block = await f.pool.connect();
    await block.query("BEGIN");
    await block.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    const withdraw = subject
      .post(`/api/capability/mobility/interests/${created.id}/withdraw`)
      .send({ version: 1 })
      .then((r) => r);
    const close = lead
      .post(`/api/capability/mobility/interests/${created.id}/close`)
      .send({ version: 1, note: "Concurrent close" })
      .then((r) => r);
    try {
      await waitForEmployeeWaiters(2);
    } finally {
      await block.query("COMMIT");
      block.release();
    }
    const commands = await Promise.all([withdraw, close]);
    expect(commands.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(commands.find((r) => r.status === 409)!.body.code).toBe("stale_version");
    const { rows: rows } = await f.pool.query<RowDataPacket>(
      'SELECT * FROM capability_mobility_interests WHERE "employeeId"=1 AND "roleId"=70'
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.version).toBe(2);
    const { rows: audits } = await f.pool.query<RowDataPacket>(
      'SELECT * FROM audit_events WHERE "entityType"=\'capability_mobility_interest\' AND "entityId"=$1',
      [created.id]
    );
    expect(audits).toHaveLength(2);
    expect((await subject.get("/api/capability/mobility/interests")).body).toContainEqual(
      commands.find((r) => r.status === 200)!.body
    );
  });
  it("rechecks revoked coordinators and disabled subjects after actual employee lock waits", async () => {
    await role(80);
    await f.appointments.replaceMobilityCoordinators(
      [{ employeeId: 3, departmentIds: [1] }],
      "admin"
    );
    const subject = await f.agent("subject");
    const lead = await f.agent("lead");
    const created = (
      await subject
        .post("/api/capability/mobility/interests")
        .send({ roleId: 80, message: "Retain when authority revoked" })
        .expect(201)
    ).body;
    const block = await f.pool.connect();
    await block.query("BEGIN");
    await block.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    const acknowledge = lead
      .post(`/api/capability/mobility/interests/${created.id}/acknowledge`)
      .send({ version: 1, note: "Revoked actor" })
      .then((r) => r);
    try {
      await waitForEmployeeWaiters(1);
      await f.appointments.replaceMobilityCoordinators([], "admin");
    } finally {
      await block.query("COMMIT");
      block.release();
    }
    expect((await acknowledge).status).toBe(404);
    expect((await subject.get("/api/capability/mobility/interests")).body).toContainEqual(created);
    const disabled = await f.pool.connect();
    await disabled.query("BEGIN");
    await disabled.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    const withdraw = subject
      .post(`/api/capability/mobility/interests/${created.id}/withdraw`)
      .send({ version: 1 })
      .then((r) => r);
    try {
      await waitForEmployeeWaiters(1);
      await disabled.query("UPDATE employees SET disabled=true WHERE id=1");
    } finally {
      await disabled.query("COMMIT");
      disabled.release();
    }
    expect((await withdraw).status).toBe(403);
    await f.pool.query("UPDATE employees SET disabled=false WHERE id=1");
    expect((await subject.get("/api/capability/mobility/interests")).body).toContainEqual(created);
    await f.appointments.replaceMobilityCoordinators(
      [{ employeeId: 3, departmentIds: [1] }],
      "admin"
    );
    const coordinator = await f.pool.connect();
    await coordinator.query("BEGIN");
    await coordinator.query("SELECT id FROM employees WHERE id=3 FOR UPDATE");
    const close = lead
      .post(`/api/capability/mobility/interests/${created.id}/close`)
      .send({ version: 1, note: "Disabled coordinator" })
      .then((r) => r);
    try {
      await waitForEmployeeWaiters(1);
      await coordinator.query("UPDATE employees SET disabled=true WHERE id=3");
    } finally {
      await coordinator.query("COMMIT");
      coordinator.release();
    }
    expect((await close).status).toBe(403);
    await f.pool.query("UPDATE employees SET disabled=false WHERE id=3");
    expect((await subject.get("/api/capability/mobility/interests")).body).toContainEqual(created);
  });
  it("uses one current-authority inbox snapshot across an independent note and appointment commit", async () => {
    await role(90);
    await f.appointments.replaceMobilityCoordinators(
      [{ employeeId: 3, departmentIds: [1] }],
      "admin"
    );
    const created = (
      await (
        await f.agent("subject")
      )
        .post("/api/capability/mobility/interests")
        .send({ roleId: 90, message: "Snapshot interest" })
        .expect(201)
    ).body;
    const owned = new URL(url!);
    owned.pathname = `/${f.schemaName}`;
    let committed = false;
    const queries: string[] = [];
    const database = f.snapshotDatabase(f.pool, (query) => {
      queries.push(query);
      if (committed || !query.includes('from "capability_mobility_interests"')) return;
      committed = true;
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
        import { Client } from 'pg';
        const c = new Client({ connectionString: process.argv[1] }); await c.connect();
        try {
          await c.query("BEGIN");
          await c.query("UPDATE capability_mobility_interests SET \\"coordinatorNote\\"=$1,version=version+1 WHERE id=$2", ['After snapshot', Number(process.argv[2])]);
          await c.query('DELETE FROM capability_mobility_coordinators');
          await c.query("COMMIT");
        } finally { await c.end(); }
      `,
          owned.toString(),
          String(created.id),
        ],
        { cwd: process.cwd(), stdio: "pipe", timeout: 10000 }
      );
    });
    const client = request.agent(f.app("lead", undefined, { database }));
    await client
      .post("/api/auth/login")
      .send({ username: "lead", password: "fixture" })
      .expect(200);
    const inbox = (await client.get("/api/capability/mobility/interests?scope=inbox").expect(200))
      .body;
    expect(committed).toBe(true);
    expect(inbox).toContainEqual(created);
    expect(
      queries.filter((q) => q.startsWith("select ")),
      queries.join("\n")
    ).toHaveLength(9);
    expect(queries.join(" ")).not.toMatch(
      /for update|for share|competency_reviews|capability_development_actions/
    );
    await client.get("/api/capability/mobility/interests?scope=inbox").expect(404);
    await f.appointments.replaceMobilityCoordinators(
      [{ employeeId: 3, departmentIds: [1] }],
      "admin"
    );
    expect(
      (await client.get("/api/capability/mobility/interests?scope=inbox")).body
    ).toContainEqual({ ...created, coordinatorNote: "After snapshot", version: 2 });
  });
  it("rejects a nameless appointment and keeps a retained row visible as inactive", async () => {
    const admin = await f.agent("admin");
    const route = "/api/employees/5/security-role";
    const save = (expected: number[], selected: number[]) =>
      admin.patch(route).send({
        securityRole: "user",
        expected: { securityRole: "user", specialistAssignments: [] },
        mobilityCoordinator: { expected, selected },
      });
    const roster = async () =>
      (await f.pool.query('SELECT * FROM capability_mobility_coordinators ORDER BY "employeeId"'))
        .rows;
    const audits = async () => (await f.pool.query("SELECT * FROM audit_events ORDER BY id")).rows;
    await f.appointments.replaceMobilityCoordinators([], "admin");
    try {
      await f.pool.query("UPDATE employees SET namecode=NULL WHERE id=5");
      const before = await audits();
      await save([], [1])
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("invalid_appointment"));
      await expect(
        f.appointments.replaceMobilityCoordinators([{ employeeId: 5, departmentIds: [1] }], "admin")
      ).rejects.toMatchObject({
        code: "invalid_appointment",
      });
      expect(await roster()).toEqual([]);
      expect(await audits()).toEqual(before);
      await f.pool.query("UPDATE employees SET namecode='replacement' WHERE id=5");
      await f.appointments.replaceMobilityCoordinators(
        [{ employeeId: 5, departmentIds: [1] }],
        "admin"
      );
      const retained = await roster();
      await f.pool.query("UPDATE employees SET namecode=NULL WHERE id=5");
      await admin
        .get("/api/capability/appointments")
        .expect(200)
        .expect(({ body }) =>
          expect(body.mobilityCoordinators).toContainEqual({
            employeeId: 5,
            name: "Synthetic Replacement",
            appEnabled: false,
            departmentIds: [1],
          })
        );
      const appointed = await audits();
      await f.appointments.replaceMobilityCoordinators(
        [{ employeeId: 5, departmentIds: [1] }],
        "admin"
      );
      expect(await roster()).toEqual(retained);
      expect(await audits()).toEqual(appointed);
      await save([], [])
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("mobility_coordinator_conflict"));
      expect(await audits()).toEqual(appointed);
      await save([1], [1]).expect(200);
      expect(await roster()).toEqual(retained);
      expect((await audits()).slice(appointed.length)).toMatchObject([
        { action: "security_role_changed" },
      ]);
      await save([1], []).expect(200);
      expect(await roster()).toEqual([]);
    } finally {
      await f.pool.query("UPDATE employees SET namecode='replacement' WHERE id=5");
      await f.appointments.replaceMobilityCoordinators([], "admin");
    }
  });

  it("changes only the selected employee's private inbox authority through the access editor", async () => {
    await role(31);
    const admin = await f.agent("admin");
    const lead = await f.agent("lead");
    const replacement = await f.agent("replacement");
    const subject = await f.agent("subject");
    const inbox = "/api/capability/mobility/interests?scope=inbox";
    const created = (
      await subject
        .post("/api/capability/mobility/interests")
        .send({ roleId: 31, message: "Access editor fixture interest" })
        .expect(201)
    ).body;
    const route = (id: number) => `/api/employees/${id}/security-role`;
    const input = (expected: number[], selected: number[]) => ({
      securityRole: "user",
      expected: { securityRole: "user", specialistAssignments: [] },
      mobilityCoordinator: { expected, selected },
    });
    const roster = async () =>
      (await f.pool.query('SELECT * FROM capability_mobility_coordinators ORDER BY "employeeId"'))
        .rows;
    const snapshot = async () => ({
      roster: await roster(),
      employees: (await f.pool.query("SELECT * FROM employees ORDER BY id")).rows,
      disciplines: (await f.pool.query("SELECT * FROM disciplines ORDER BY id")).rows,
      audits: (await f.pool.query("SELECT * FROM audit_events ORDER BY id")).rows,
    });
    await f.appointments.replaceMobilityCoordinators(
      [{ employeeId: 5, departmentIds: [1] }],
      "admin"
    );
    try {
      const [unrelated] = await roster();
      const before = await snapshot();
      await admin
        .put("/api/capability/appointments/mobility")
        .send({ employeeIds: [] })
        .expect(404);
      await lead
        .patch(route(5))
        .send(input([1], []))
        .expect(403);
      await lead.get("/api/capability/appointments").expect(403);
      await admin
        .patch(route(4))
        .send(input([], [1]))
        .expect(403);
      await admin
        .patch(route(7))
        .send(input([], [1]))
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("invalid_appointment"));
      await admin
        .patch(route(8))
        .send({
          ...input([], [1]),
          securityRole: null,
          expected: { securityRole: null, specialistAssignments: [] },
        })
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("invalid_appointment"));
      await lead.get(inbox).expect(404);
      await admin.get(inbox).expect(404);
      expect(await snapshot()).toEqual(before);

      await admin
        .patch(route(3))
        .send(input([], [1]))
        .expect(200);
      expect((await roster()).find((row) => Number(row.employeeId) === 5)).toEqual(unrelated);
      await lead
        .get(inbox)
        .expect(200)
        .expect(({ body }) => expect(body).toContainEqual(created));
      await replacement.get(inbox).expect(200);
      const action = (name: string) => `/api/capability/mobility/interests/${created.id}/${name}`;
      await lead.post(action("acknowledge")).send({ version: 1, note: "Seen" }).expect(200);

      const appointed = await snapshot();
      expect(
        appointed.audits.filter((row) => row.action === "mobility_coordinators_changed").at(-1)
      ).toMatchObject({
        entityType: "capability_mobility_coordinators",
        details: { before: { departmentIds: [] }, after: { departmentIds: [1] } },
      });
      await admin
        .patch(route(3))
        .send({ ...input([], []), securityRole: "manager" })
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("mobility_coordinator_conflict"));
      expect(await snapshot()).toEqual(appointed);
      // Mobility changed first, then the stale discipline command rejects the whole save.
      await admin
        .patch(route(3))
        .send({
          ...input([1], []),
          securityRole: "manager",
          specialistAssignments: [{ role: "graduate", scope: "organisation", departmentIds: [] }],
          disciplineLead: {
            expected: [{ disciplineId: 10, leadEmployeeId: null }],
            selected: [10],
          },
        })
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("discipline_lead_conflict"));
      expect(await snapshot()).toEqual(appointed);

      await admin
        .patch(route(3))
        .send(input([1], []))
        .expect(200);
      await lead.get(inbox).expect(404);
      await lead.post(action("close")).send({ version: 2, note: "Closed" }).expect(404);
      await replacement.post(action("close")).send({ version: 2, note: "Closed" }).expect(200);
      expect(await roster()).toEqual([unrelated]);
      await admin
        .patch(route(3))
        .send(input([], [1]))
        .expect(200);
      // An omitted command preserves membership even when app access is cleared.
      await admin
        .patch(route(3))
        .send({
          securityRole: null,
          expected: { securityRole: "user", specialistAssignments: [] },
        })
        .expect(200);
      expect((await roster()).map((row) => Number(row.employeeId))).toEqual([3, 5]);
      const dormant = await snapshot();
      const restore = {
        securityRole: "user",
        expected: { securityRole: null, specialistAssignments: [] },
      };
      await admin
        .patch(route(3))
        .send(restore)
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("mobility_coordinator_conflict"));
      expect(await snapshot()).toEqual(dormant);
      await lead.get(inbox).expect(403);
      await admin
        .patch(route(3))
        .send({ ...restore, expected: { securityRole: "user", specialistAssignments: [] } })
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("security_access_conflict"));
      expect(await snapshot()).toEqual(dormant);
      await admin
        .patch(route(3))
        .send({
          ...restore,
          mobilityCoordinator: { expected: [], selected: [] },
        })
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("mobility_coordinator_conflict"));
      expect(await snapshot()).toEqual(dormant);
      await admin
        .patch(route(3))
        .send({
          ...restore,
          mobilityCoordinator: { expected: [1], selected: [1] },
        })
        .expect(200);
      expect(await roster()).toEqual(dormant.roster);
      expect((await snapshot()).audits.slice(dormant.audits.length)).toMatchObject([
        { action: "security_role_changed" },
      ]);
      await (await f.agent("lead")).get(inbox).expect(200);
      await admin
        .patch(route(3))
        .send({
          securityRole: null,
          expected: { securityRole: "user", specialistAssignments: [] },
        })
        .expect(200);
      await admin
        .patch(route(3))
        .send({
          ...restore,
          mobilityCoordinator: { expected: [1], selected: [] },
        })
        .expect(200);
      await (await f.agent("lead")).get(inbox).expect(404);
      expect(await roster()).toEqual([unrelated]);
      await admin.patch(route(8)).send(restore).expect(200);
      await admin
        .patch(route(8))
        .send({
          securityRole: null,
          expected: { securityRole: "user", specialistAssignments: [] },
        })
        .expect(200);
    } finally {
      await f.appointments.replaceMobilityCoordinators([], "admin");
    }
  });
});
