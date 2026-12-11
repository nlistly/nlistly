import { Pool, type QueryResultRow as RowDataPacket } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
import { createEmployeeStore } from "../../../db/people/employees.js";
import { createApplicantProfileStore } from "../../../db/recruitment/applicantProfiles.js";
import { postgresPoolConfiguration } from "../../../db/poolConfiguration.js";
import { createCapabilityExceptionStore } from "../../../db/capability/capabilityExceptions.js";
import { createAdminStore } from "../../../db/settings/admin.js";
vi.mock("../../../db/index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("role assignment exceptions on real PostgreSQL and HTTP", () => {
  let f: Awaited<ReturnType<typeof createReviewFixture>>;
  let competencyId: number;
  beforeEach(async () => {
    f = await createReviewFixture(url!, { peopleEditorScope: true, prepareLeadDraft: true });
    competencyId = (await f.target()).competencyId;
    await f.pool.query("INSERT INTO pay_bands (id,name) VALUES (10,'Synthetic band')");
    await f.pool.query(
      "INSERT INTO roles (id,name,title,\"competencyId\",\"payBandId\") VALUES (10,'Starting','Starting',$1,10),(20,'Target','Target',$2,10)",
      [competencyId, competencyId]
    );
    await f.pool.query('INSERT INTO role_capability_settings("roleId") VALUES (10),(20)');
    await f.pool.query('UPDATE employees SET "roleId"=10 WHERE id=1');
    await f.pool.query(
      'INSERT INTO employee_role_history ("employeeId","roleId","startedAt","createdByEmployeeId") VALUES (1,10,NOW(),1)'
    );
  }, 120000);
  afterEach(async () => f?.cleanup());
  async function requestException(employeeId = 1, username = "manager") {
    return (
      await (
        await f.agent(username)
      )
        .post("/api/capability/assignment-exceptions")
        .send({ employeeId, targetRoleId: 20, reason: "Synthetic business exception" })
        .expect(201)
    ).body;
  }
  const employeeInput = (roleId: number | null) => ({
    firstName: "Synthetic",
    lastName: "Subject edited",
    namecode: "subject",
    roleId,
    teamId: null,
    locationId: null,
  });
  async function approveException() {
    const row = await requestException();
    return (
      await (
        await f.agent("lead")
      )
        .post(`/api/capability/assignment-exceptions/${row.id}/decision`)
        .send({ decision: "approve", reason: "Synthetic rationale", version: row.version })
        .expect(200)
    ).body;
  }
  async function snapshot() {
    const rows: Record<string, unknown> = {};
    for (const table of [
      "employees",
      "roles",
      "employee_role_history",
      "employee_team_history",
      "capability_assignment_exceptions",
      "employee_competency_awards",
      "audit_events",
      "applicants",
    ])
      rows[table] = (await f.pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows;
    rows.role_capability_settings = (
      await f.pool.query('SELECT * FROM role_capability_settings ORDER BY "roleId"')
    ).rows;
    return rows;
  }
  async function waitForAuthorityWaiters(count: number) {
    let waiters = 0;
    for (let attempt = 0; attempt < 150 && waiters < count; attempt++) {
      const { rows: rows } = await f.pool.query<RowDataPacket>(
        "SELECT COUNT(DISTINCT waiting.pid) n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name IN ('employees','organisation_control')",
        [f.schemaName]
      );
      waiters = Number(rows[0]!.n);
      if (waiters < count) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return waiters;
  }
  it("does not allow a renamed requester to approve their own exception", async () => {
    const admin = await f.agent("admin");
    await admin
      .patch("/api/employees/3/security-role")
      .send({
        securityRole: "manager",
        expected: { securityRole: "user", specialistAssignments: [] },
      })
      .expect(200);
    await f.pool.query(
      'INSERT INTO employee_org_scope_grants ("employeeId","orgUnitId","includeDescendants") VALUES (3,1,false)'
    );
    const row = await requestException(1, "lead");
    await admin
      .patch("/api/employees/3")
      .send({
        firstName: "Synthetic",
        lastName: "Lead",
        namecode: "renamed-lead",
        roleId: null,
        teamId: null,
        locationId: null,
      })
      .expect(200);
    const before = await snapshot();
    const renamed = await f.agent("renamed-lead");
    for (const decision of ["approve", "decline"]) {
      await renamed
        .post(`/api/capability/assignment-exceptions/${row.id}/decision`)
        .send({ decision, reason: "Same requester after rename", version: row.version })
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("self_approval"));
    }
    expect(await snapshot()).toEqual(before);
  });
  it("retains requester ownership across rename and namecode reuse", async () => {
    const row = await requestException();
    const admin = await f.agent("admin");
    await admin
      .patch("/api/employees/6")
      .send({
        firstName: "Synthetic",
        lastName: "Manager",
        namecode: "renamed-manager",
        roleId: null,
        teamId: null,
        locationId: null,
      })
      .expect(200);
    await admin
      .patch("/api/employees/5")
      .send({
        firstName: "Synthetic",
        lastName: "Replacement",
        namecode: "manager",
        roleId: null,
        teamId: null,
        locationId: null,
      })
      .expect(200);
    await admin
      .patch("/api/employees/5/security-role")
      .send({
        securityRole: "manager",
        expected: { securityRole: "user", specialistAssignments: [] },
      })
      .expect(200);
    const before = await snapshot();
    await (
      await f.agent("manager")
    )
      .post(`/api/capability/assignment-exceptions/${row.id}/withdraw`)
      .send({ version: row.version })
      .expect(404);
    expect(await snapshot()).toEqual(before);
    const withdrawn = (
      await (
        await f.agent("renamed-manager")
      )
        .post(`/api/capability/assignment-exceptions/${row.id}/withdraw`)
        .send({ version: row.version })
        .expect(200)
    ).body;
    expect(withdrawn).toMatchObject({
      state: "withdrawn",
      requestedByEmployeeId: 6,
      requestedByName: "Synthetic Manager",
      version: row.version + 1,
    });
    const { rows: stored } = await f.pool.query<RowDataPacket>(
      'SELECT "requestedByEmployeeId","requestedBySnapshot","createdByEmployeeId" FROM capability_assignment_exceptions WHERE id=$1',
      [row.id]
    );
    expect(stored[0]).toMatchObject({
      requestedByEmployeeId: 6,
      requestedBySnapshot: "manager",
      createdByEmployeeId: 6,
    });
  });
  it("keeps unverified historical approvals undecidable but independent of ordinary assignment", async () => {
    const row = await requestException();
    await f.pool.query(
      'UPDATE capability_assignment_exceptions SET "requestedByEmployeeId"=NULL WHERE id=$1',
      [row.id]
    );
    const historical = (
      await (await f.agent("manager")).get("/api/capability/assignment-exceptions").expect(200)
    ).body;
    expect(historical).toContainEqual(
      expect.objectContaining({
        id: row.id,
        requestedByEmployeeId: null,
        requestedByName: "manager",
      })
    );
    await (
      await f.agent("lead")
    )
      .post(`/api/capability/assignment-exceptions/${row.id}/decision`)
      .send({ decision: "approve", reason: "Unverified requester", version: row.version })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("requester_identity_unresolved"));
    await f.pool.query(
      'UPDATE capability_assignment_exceptions SET state=\'approved\',"decidedByEmployeeId"=3,"decisionReason"=\'Historical approval\',"approvedAt"=NOW(),version=2 WHERE id=$1',
      [row.id]
    );
    await (await f.agent("manager")).patch("/api/employees/1").send(employeeInput(20)).expect(200);
    expect(
      (
        await f.pool.query<RowDataPacket>(
          'SELECT state,"consumedAt","requestedByEmployeeId" FROM capability_assignment_exceptions WHERE id=$1',
          [row.id]
        )
      ).rows[0]
    ).toEqual({ state: "invalidated", consumedAt: null, requestedByEmployeeId: null });
  });
  it("rolls back requests decisions withdrawals and binding invalidation with their audits", async () => {
    const manager = await f.agent("manager"),
      lead = await f.agent("lead"),
      admin = await f.agent("admin");
    const exceptions = createCapabilityExceptionStore(f.database),
      people = createEmployeeStore(f.database),
      settings = createAdminStore(f.database);
    async function failingWrite(
      run: () => Promise<unknown>,
      entityType: string,
      runDirect: () => Promise<unknown>
    ) {
      const before = await snapshot();
      await f.pool.query(
        `CREATE OR REPLACE FUNCTION fixture_exception_audit_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW."entityType"='${entityType}' THEN RAISE EXCEPTION USING MESSAGE='synthetic audit failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_exception_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fixture_exception_audit_function()`
      );
      try {
        await run();
        expect(await snapshot()).toEqual(before);
        await expect(runDirect()).rejects.toMatchObject({
          cause: { code: "P0001", message: "synthetic audit failure" },
        });
        expect(await snapshot()).toEqual(before);
      } finally {
        await f.pool.query("DROP TRIGGER fixture_exception_audit ON audit_events");
      }
    }
    const request = { employeeId: 1, targetRoleId: 20, reason: "Private request" };
    const creation = { ...employeeInput(20), namecode: "new-audit", orgUnitId: 1 };
    await failingWrite(
      () => manager.post("/api/employees").send(creation).expect(500),
      "employee",
      () => people.create(creation, "manager")
    );
    await failingWrite(
      () => manager.post("/api/capability/assignment-exceptions").send(request).expect(500),
      "assignment_exception",
      () => exceptions.createException(request, "manager")
    );
    const row = await requestException(),
      path = `/api/capability/assignment-exceptions/${row.id}`;
    for (const decision of ["approve", "decline"]) {
      const input = { decision, reason: "Private rationale", version: 1 };
      await failingWrite(
        () => lead.post(`${path}/decision`).send(input).expect(500),
        "assignment_exception",
        () => exceptions.decideException(row.id, input, "lead")
      );
    }
    await lead
      .post(`${path}/decision`)
      .send({ decision: "approve", reason: "Private rationale", version: 1 })
      .expect(200);
    await failingWrite(
      () => manager.post(`${path}/withdraw`).send({ version: 2 }).expect(500),
      "assignment_exception",
      () => exceptions.withdrawException(row.id, { version: 2 }, "manager")
    );
    await failingWrite(
      () => manager.patch("/api/employees/1").send(employeeInput(null)).expect(500),
      "assignment_exception",
      () => people.update(1, employeeInput(null), "manager")
    );
    const other = await f.target();
    const input = {
      name: "Changed",
      title: "Changed",
      payBandId: 10,
      competencyId: other.competencyId,
    };
    await failingWrite(
      () => admin.patch("/api/admin/roles/20").send(input).expect(500),
      "role",
      () => settings.updateRole(20, input, "admin")
    );
    expect(
      (
        await f.pool.query<RowDataPacket>(
          "SELECT state,version FROM capability_assignment_exceptions WHERE id=$1",
          [row.id]
        )
      ).rows[0]
    ).toEqual({ state: "approved", version: 2 });
  });
  it("rechecks actor and privileged-target bounds inside a blocked role write", async () => {
    const approved = await approveException();
    const manager = await f.agent("manager");
    for (const scenario of ["target_privilege", "actor_role", "actor_disabled"] as const) {
      const blocker = await f.pool.connect();
      const id = scenario === "target_privilege" ? 1 : 6;
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM employees WHERE id=$1 FOR UPDATE", [id]);
      let pending: Promise<{ status: number }> | undefined;
      try {
        pending = manager
          .patch("/api/employees/1")
          .send(employeeInput(20))
          .then((r) => r);
        const waiters = await waitForAuthorityWaiters(1);
        if (scenario === "target_privilege")
          await blocker.query("UPDATE employees SET \"securityRole\"='admin' WHERE id=1");
        else if (scenario === "actor_role")
          await blocker.query("UPDATE employees SET \"securityRole\"='user' WHERE id=6");
        else await blocker.query("UPDATE employees SET disabled=TRUE WHERE id=6");
        await blocker.query("COMMIT");
        expect(waiters).toBe(1);
        expect((await pending).status).toBe(403);
        expect(
          (
            await f.pool.query<RowDataPacket>(
              'SELECT "roleId","roleAssignmentRevision" FROM employees WHERE id=1'
            )
          ).rows[0]
        ).toEqual({ roleId: 10, roleAssignmentRevision: 1 });
        expect(
          (
            await f.pool.query<RowDataPacket>(
              "SELECT state,version FROM capability_assignment_exceptions WHERE id=$1",
              [approved.id]
            )
          ).rows[0]
        ).toEqual({ state: "approved", version: 2 });
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await pending;
        await f.pool.query("UPDATE employees SET \"securityRole\"='user' WHERE id=1");
        await f.pool.query(
          "UPDATE employees SET \"securityRole\"='manager',disabled=FALSE WHERE id=6"
        );
      }
    }
  }, 30000);
  it("rechecks the current discipline appointment and binding after real lock waits", async () => {
    const pending = await requestException();
    const lead = await f.agent("lead"),
      admin = await f.agent("admin");
    const next = await f.target();
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    let decision: Promise<{ status: number }> | undefined;
    try {
      const update = admin
        .patch("/api/admin/roles/20")
        .send({
          name: "New requirement",
          title: "New requirement",
          payBandId: 10,
          competencyId: next.competencyId,
        })
        .then((r) => r);
      expect(await waitForAuthorityWaiters(1)).toBe(1);
      decision = lead
        .post(`/api/capability/assignment-exceptions/${pending.id}/decision`)
        .send({ decision: "approve", reason: "Blocked request", version: 1 })
        .then((r) => r);
      const waiters = await waitForAuthorityWaiters(2);
      await blocker.query("COMMIT");
      expect(waiters).toBe(2);
      expect((await update).status).toBe(200);
      expect((await decision).status).toBe(409);
      expect(
        (
          await f.pool.query<RowDataPacket>(
            'SELECT state,"decidedByEmployeeId" FROM capability_assignment_exceptions WHERE id=$1',
            [pending.id]
          )
        ).rows[0]
      ).toEqual({ state: "invalidated", decidedByEmployeeId: null });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await decision;
    }
    const fresh = await requestException();
    const second = await f.pool.connect();
    await second.query("BEGIN");
    await second.query("SELECT id FROM employees WHERE id=3 FOR UPDATE");
    let changed: Promise<{ status: number }> | undefined;
    try {
      changed = lead
        .post(`/api/capability/assignment-exceptions/${fresh.id}/decision`)
        .send({ decision: "approve", reason: "Old lead", version: 1 })
        .then((r) => r);
      const waiters = await waitForAuthorityWaiters(1);
      await second.query('UPDATE disciplines SET "leadEmployeeId"=5 WHERE id=10');
      await second.query("COMMIT");
      expect(waiters).toBe(1);
      expect((await changed).status).toBe(404);
      expect(
        (
          await f.pool.query<RowDataPacket>(
            'SELECT state,"decidedByEmployeeId" FROM capability_assignment_exceptions WHERE id=$1',
            [fresh.id]
          )
        ).rows[0]
      ).toEqual({ state: "pending", decidedByEmployeeId: null });
    } finally {
      await second.query("ROLLBACK");
      second.release();
      await changed;
    }
  }, 30000);
  it("serializes late external exception subjects behind requirement authority locks and rejects stale bindings", async () => {
    const admin = await f.agent("admin");
    const next = await f.target();
    const { rows: bindings } = await f.pool.query<RowDataPacket>(
      'SELECT e.id "employeeId",e."roleId" "startingRoleId",e."roleAssignmentRevision" "startingRoleRevision",r.id "targetRoleId",r."competencyId" "requiredCompetencyId",s."competencyRequirementRevision" "requiredCompetencyRevision" FROM employees e JOIN roles r ON r.id=20 JOIN role_capability_settings s ON s."roleId"=r.id WHERE e.id=1'
    );
    const binding = bindings[0]!;
    // The current settings prefix locks control1 and the whole employee graph
    // BEFORE discovering exception subjects. Latch at the first domain lock,
    // after discovery, rather than blocking the administrator halfway through
    // the graph and awaiting an INSERT whose employee FK that graph owns.
    const externalPool = new Pool(
      postgresPoolConfiguration({
        DATABASE_URL: f.connectionString,
        DATABASE_CONNECTION_LIMIT: "1",
      })
    );
    const blocker = await f.pool.connect(),
      external = await externalPool.connect();
    const blockerPid = Number((await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid);
    const externalPid = Number(
      (await external.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid
    );
    expect(externalPid).not.toBe(blockerPid);
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM disciplines WHERE id=10 FOR UPDATE");
    let update: Promise<{ status: number }> | undefined, insertion: Promise<unknown> | undefined;
    async function waitOn(table: string, ownedBlockerPid: number) {
      for (let attempt = 0; attempt < 150; attempt++) {
        const { rows: rows } = await f.pool.query<RowDataPacket>(
          `
          SELECT relation.name AS "tableName", waiting.pid, pg_blocking_pids(waiting.pid) AS "blockerPids",
                 waiting.wait_event AS "waitEvent"
          FROM pg_stat_activity waiting
          CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) "?([a-z_]+)') AS name) relation
          WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock'
            AND $3=ANY(pg_blocking_pids(waiting.pid)) AND relation.name=$2
            AND EXISTS (SELECT 1 FROM pg_locks held JOIN pg_class c ON c.oid=held.relation
                        WHERE held.pid=waiting.pid AND held.granted AND c.relname=$2
                          AND held.database=(SELECT oid FROM pg_database WHERE datname=$1))`,
          [f.schemaName, table, ownedBlockerPid]
        );
        if (rows.length) return rows;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return [];
    }
    try {
      update = admin
        .patch("/api/admin/roles/20")
        .send({ name: "Changed", title: "Changed", competencyId: next.competencyId, payBandId: 10 })
        .then((r) => r);
      const requirementWait = await waitOn("disciplines", blockerPid);
      expect(requirementWait).toHaveLength(1);
      expect(requirementWait[0]).toMatchObject({
        tableName: "disciplines",
        blockerPids: [blockerPid],
        waitEvent: "transactionid",
      });
      expect([blockerPid, externalPid]).not.toContain(requirementWait[0]!.pid);
      // A real external SQL writer carries the OLD requirement binding. No
      // mocked SQL, disabled FK checks or fabricated authority permits it past
      // the settings transaction's already-held employee locks.
      insertion = external.query(
        'INSERT INTO capability_assignment_exceptions ("employeeId","startingRoleId","startingRoleRevision","targetRoleId","requiredCompetencyId","requiredCompetencyRevision","requestedBySnapshot","requestedByEmployeeId","requestReason","createdByEmployeeId") VALUES ($1,$2,$3,$4,$5,$6,\'manager\',6,\'Independent bound request\',6)',
        [
          binding.employeeId,
          binding.startingRoleId,
          binding.startingRoleRevision,
          binding.targetRoleId,
          binding.requiredCompetencyId,
          binding.requiredCompetencyRevision,
        ]
      );
      void insertion.catch(() => undefined);
      const subjectWait = await waitOn("capability_assignment_exceptions", requirementWait[0]!.pid);
      expect(subjectWait).toHaveLength(1);
      expect(subjectWait[0]).toEqual({
        tableName: "capability_assignment_exceptions",
        pid: externalPid,
        blockerPids: [requirementWait[0]!.pid],
        waitEvent: "transactionid",
      });
      expect(
        (await f.pool.query<RowDataPacket>("SELECT id FROM capability_assignment_exceptions")).rows
      ).toEqual([]);
      await blocker.query("COMMIT");
      expect((await update).status).toBe(200);
      await insertion;
      expect(
        (
          await f.pool.query<RowDataPacket>(
            'SELECT r."competencyId",s."competencyRequirementRevision" FROM roles r JOIN role_capability_settings s ON s."roleId"=r.id WHERE r.id=20'
          )
        ).rows[0]
      ).toEqual({
        competencyId: next.competencyId,
        competencyRequirementRevision: binding.requiredCompetencyRevision + 1,
      });
      const { rows: exceptions } = await f.pool.query<RowDataPacket>(
        'SELECT id,state,version,"requiredCompetencyId","requiredCompetencyRevision" FROM capability_assignment_exceptions'
      );
      expect(exceptions).toHaveLength(1);
      expect(exceptions[0]).toMatchObject({
        state: "pending",
        version: 1,
        requiredCompetencyId: binding.requiredCompetencyId,
        requiredCompetencyRevision: binding.requiredCompetencyRevision,
      });
      const before = await snapshot();
      await (
        await f.agent("lead")
      )
        .post(`/api/capability/assignment-exceptions/${exceptions[0]!.id}/decision`)
        .send({ decision: "approve", reason: "Stale external binding", version: 1 })
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("exception_binding_changed"));
      expect(await snapshot()).toEqual(before);
      await (
        await f.agent("manager")
      )
        .patch("/api/employees/1")
        .send(employeeInput(20))
        .expect(200);
      expect(
        (
          await f.pool.query<RowDataPacket>(
            'SELECT state,"consumedAt" FROM capability_assignment_exceptions WHERE id=$1',
            [exceptions[0]!.id]
          )
        ).rows[0]
      ).toEqual({ state: "invalidated", consumedAt: null });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled([update, insertion]);
      external.release();
      await externalPool.end();
    }
  }, 30000);
  it("does not invert qualification and exception locks against classification history guards", async () => {
    const approved = await approveException();
    const manager = await f.agent("manager"),
      admin = await f.agent("admin");
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM capability_assignment_exceptions WHERE id=$1 FOR UPDATE", [
      approved.id,
    ]);
    let assign: Promise<{ status: number }> | undefined,
      reparent: Promise<{ status: number }> | undefined;
    async function waiters() {
      let count = 0;
      for (let attempt = 0; attempt < 150 && count < 2; attempt++) {
        const { rows: rows } = await f.pool.query<RowDataPacket>(
          "SELECT COUNT(DISTINCT waiting.pid) n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0",
          [f.schemaName]
        );
        count = Number(rows[0]!.n);
        if (count < 2) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return count;
    }
    try {
      assign = manager
        .patch("/api/employees/1")
        .send(employeeInput(20))
        .then((r) => r);
      // Confirm the assignment is inside its transaction, not merely queued by HTTP.
      for (let attempt = 0; attempt < 150; attempt++) {
        const { rows: rows } = await f.pool.query<RowDataPacket>(
          "SELECT COUNT(*) n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name ='capability_assignment_exceptions'",
          [f.schemaName]
        );
        if (Number(rows[0]!.n) > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      reparent = admin
        .patch(`/api/admin/competencies/${competencyId}`)
        .send({ name: "Reparent attempt", disciplineId: 20 })
        .then((r) => r);
      const count = await waiters();
      await blocker.query("COMMIT");
      expect(count).toBe(2);
      expect((await assign).status).toBe(200);
      expect((await reparent).status).toBe(409);
      expect(
        (
          await f.pool.query<RowDataPacket>(
            "SELECT state FROM capability_assignment_exceptions WHERE id=$1",
            [approved.id]
          )
        ).rows[0]!.state
      ).toBe("invalidated");
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.all([assign, reparent]);
    }
  }, 30000);
  it("serializes role assignment with concurrent revocation without making recognition an assignment gate", async () => {
    const review = await f.reviewerSubmitted(2, competencyId);
    const lead = await f.agent("lead"),
      manager = await f.agent("manager");
    const award = (
      await lead
        .post(`/api/capability/reviews/${review.id}/decision`)
        .send({ decision: "approve", reason: "", version: review.version, makePrimary: true })
        .expect(200)
    ).body.award as { id: number; version: number };
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    let revoke: Promise<{ status: number }> | undefined,
      assign: Promise<{ status: number }> | undefined;
    try {
      revoke = lead
        .post(`/api/capability/awards/${award.id}/revoke`)
        .send({ reason: "Concurrent revocation", replacementAwardId: null, version: award.version })
        .then((r) => r);
      expect(await waitForAuthorityWaiters(1)).toBe(1);
      assign = manager
        .patch("/api/employees/1")
        .send(employeeInput(20))
        .then((r) => r);
      const waiters = await waitForAuthorityWaiters(2);
      await blocker.query("COMMIT");
      expect(waiters).toBe(2);
      expect((await revoke).status).toBe(200);
      expect((await assign).status).toBe(200);
      const { rows: person } = await f.pool.query<RowDataPacket>(
        'SELECT "roleId","roleAssignmentRevision","competencyId" FROM employees WHERE id=1'
      );
      expect(person[0]).toEqual({ roleId: 20, roleAssignmentRevision: 2, competencyId: null });
      const { rows: events } = await f.pool.query<RowDataPacket>(
        "SELECT \"entityType\",action FROM audit_events WHERE (\"entityType\"='employee' AND action='updated') OR (\"entityType\"='competency_award' AND action='award_revoked') ORDER BY id"
      );
      expect(events.map((e) => e.entityType).sort()).toEqual(["competency_award", "employee"]);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.all([revoke, assign]);
    }
  }, 30000);
  it("rejects primary properties in persistence and applicant conversion without partial writes", async () => {
    const manager = await f.agent("manager"),
      profiles = createApplicantProfileStore(f.database),
      store = createEmployeeStore(f.database);
    const profile = await profiles.create({ firstName: "Primary", lastName: "Bypass" }, "manager");
    const before = await snapshot();
    for (const competencyId of [null, 101, undefined]) {
      const input = { ...employeeInput(null), namecode: "primary-bypass", competencyId };
      await expect(store.create(input, "manager")).rejects.toMatchObject({
        code: "primary_managed_by_awards",
      });
      await expect(store.update(1, input, "manager")).rejects.toMatchObject({
        code: "primary_managed_by_awards",
      });
      await expect(
        profiles.createOrLinkEmployee(profile.id, { employee: input }, "manager")
      ).rejects.toMatchObject({ code: "primary_managed_by_awards" });
      if (competencyId !== undefined)
        await manager
          .post(`/api/applicant-profiles/${profile.id}/employee`)
          .send({ employee: input })
          .expect(400)
          .expect(({ body }) => expect(body.code).toBe("primary_managed_by_awards"));
      expect(await snapshot()).toEqual(before);
    }
  });
  it("allows initial employee job roles while keeping applicant conversion roleless", async () => {
    const manager = await f.agent("manager"),
      profiles = createApplicantProfileStore(f.database);
    const profile = await profiles.create({ firstName: "New", lastName: "Applicant" }, "manager");
    const input = { ...employeeInput(20), namecode: "new-staff", orgUnitId: 1 };
    const before = await snapshot();
    await manager
      .post(`/api/applicant-profiles/${profile.id}/employee`)
      .send({ employee: input })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("initial_role_requires_assignment"));
    await expect(
      profiles.createOrLinkEmployee(profile.id, { employee: input }, "manager")
    ).rejects.toMatchObject({ code: "initial_role_requires_assignment" });
    expect(await snapshot()).toEqual(before);
    const created = (await manager.post("/api/employees").send(input).expect(201)).body;
    const direct = (await createEmployeeStore(f.database).create(
      { ...input, namecode: "direct-staff" },
      "manager"
    )) as { id: number };
    for (const id of [created.id, direct.id]) {
      expect(
        (
          await f.pool.query(
            'SELECT "roleId","competencyId","roleAssignmentRevision","securityRole" FROM employees WHERE id=$1',
            [id]
          )
        ).rows
      ).toEqual([
        { roleId: 20, competencyId: null, roleAssignmentRevision: 1, securityRole: null },
      ]);
      expect(
        (
          await f.pool.query(
            'SELECT "roleId","createdByEmployeeId","endedAt" FROM employee_role_history WHERE "employeeId"=$1',
            [id]
          )
        ).rows
      ).toEqual([{ roleId: 20, createdByEmployeeId: 6, endedAt: null }]);
    }
    expect((await snapshot()).employee_competency_awards).toEqual(
      before.employee_competency_awards
    );
    const afterCreate = await snapshot();
    await manager
      .post("/api/employees")
      .send({ ...input, roleId: 999999, namecode: "missing-role" })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("role_not_found"));
    expect(await snapshot()).toEqual(afterCreate);
    const approval = await approveException();
    const withApproval = { ...input, roleId: null, assignmentExceptionId: approval.id };
    await manager.post("/api/employees").send(withApproval).expect(400);
    await manager
      .post(`/api/applicant-profiles/${profile.id}/employee`)
      .send({ employee: withApproval })
      .expect(400);
    const converted = (
      await manager
        .post(`/api/applicant-profiles/${profile.id}/employee`)
        .send({ employee: { ...input, namecode: "converted-staff", roleId: null } })
        .expect(200)
    ).body;
    const { rows: staff } = await f.pool.query<RowDataPacket>(
      'SELECT "roleId","competencyId","roleAssignmentRevision","securityRole" FROM employees WHERE id=$1',
      [converted.employeeId]
    );
    expect(staff[0]).toEqual({
      roleId: null,
      competencyId: null,
      roleAssignmentRevision: 1,
      securityRole: null,
    });
    expect(
      (
        await f.pool.query('SELECT id FROM employee_role_history WHERE "employeeId"=$1', [
          converted.employeeId,
        ])
      ).rows
    ).toEqual([]);
    const another = await profiles.create(
      { firstName: "Existing", lastName: "Applicant" },
      "manager"
    );
    const existing = (await f.pool.query("SELECT * FROM employees WHERE id=1")).rows;
    await manager
      .post(`/api/applicant-profiles/${another.id}/employee`)
      .send({ employeeId: 1 })
      .expect(200);
    expect((await f.pool.query("SELECT * FROM employees WHERE id=1")).rows).toEqual(existing);
  });
  it("invalidates exception bindings after change away and back", async () => {
    const approved = await approveException();
    const pending = await requestException();
    const manager = await f.agent("manager"),
      admin = await f.agent("admin");
    await manager.patch("/api/employees/1").send(employeeInput(10)).expect(200);
    await manager.patch("/api/employees/1").send(employeeInput(null)).expect(200);
    const { rows: invalidated } = await f.pool.query<RowDataPacket>(
      'SELECT state,version,"approvedAt","decidedByEmployeeId","decisionReason" FROM capability_assignment_exceptions ORDER BY id'
    );
    expect(invalidated).toMatchObject([
      {
        state: "invalidated",
        version: 3,
        approvedAt: expect.any(Date),
        decidedByEmployeeId: 3,
        decisionReason: approved.decisionReason,
      },
      { state: "invalidated", version: 2, approvedAt: null },
    ]);
    const returnRequest = (
      await manager
        .post("/api/capability/assignment-exceptions")
        .send({ employeeId: 1, targetRoleId: 10, reason: "Return explicitly" })
        .expect(201)
    ).body;
    await (
      await f.agent("lead")
    )
      .post(`/api/capability/assignment-exceptions/${returnRequest.id}/decision`)
      .send({ decision: "approve", reason: "Return rationale", version: 1 })
      .expect(200);
    await manager
      .patch("/api/employees/1")
      .send(employeeInput(10))
      .expect(200)
      .expect(({ body }) => expect(body.roleAssignmentRevision).toBe(3));
    await manager.patch("/api/employees/1").send(employeeInput(10)).expect(200);
    await (
      await f.agent("lead")
    )
      .post(`/api/capability/assignment-exceptions/${pending.id}/decision`)
      .send({ decision: "approve", reason: "Stale binding", version: 2 })
      .expect(409);
    const fresh = await approveException();
    const framework = await f.target();
    const {
      rows: [original],
    } = await f.pool.query(
      'SELECT id,snapshot FROM competency_framework_versions WHERE "competencyId"=$1',
      [competencyId]
    );
    const archive = {
      analyticsBenchmarkFrameworkVersionId: original.id,
      analyticsBenchmarkRevision: 9,
      analyticsBenchmarkSettings: [
        { criterionId: original.snapshot.criteria[0].criterionId, critical: true, desiredDepth: 3 },
      ],
    };
    await f.pool.query(
      'UPDATE role_capability_settings SET "analyticsBenchmarkFrameworkVersionId"=$1,"analyticsBenchmarkRevision"=$2,"analyticsBenchmarkSettings"=$3 WHERE "roleId"=20',
      [
        archive.analyticsBenchmarkFrameworkVersionId,
        archive.analyticsBenchmarkRevision,
        JSON.stringify(archive.analyticsBenchmarkSettings),
      ]
    );
    const retiredRoute = "/api/admin/roles/20/analytics-benchmark";
    await admin.get(retiredRoute).expect(404);
    await admin
      .put(retiredRoute)
      .send({ frameworkVersionId: null, settings: [], version: 9 })
      .expect(404);
    const listed = (await admin.get("/api/admin").expect(200)).body.roles.find(
      (row: { id: number }) => row.id === 20
    );
    expect(listed).toMatchObject({ competencyId, competencyRequirementRevision: 1 });
    for (const key of Object.keys(archive)) expect(listed).not.toHaveProperty(key);
    await f.pool.query("INSERT INTO pay_bands (id,name) VALUES (11,'Changed synthetic band')");
    const definition = { name: "Renamed", title: "Changed title", competencyId, payBandId: 11 };
    await admin
      .patch("/api/admin/roles/20")
      .send(definition)
      .expect(200)
      .expect(({ body }) => expect(body.competencyRequirementRevision).toBe(1));
    expect(
      (
        await f.pool.query<RowDataPacket>(
          "SELECT state,version FROM capability_assignment_exceptions WHERE id=$1",
          [fresh.id]
        )
      ).rows[0]
    ).toMatchObject({ state: "approved", version: 2 });
    for (const required of [framework.competencyId, competencyId])
      await admin
        .patch("/api/admin/roles/20")
        .send({ ...definition, competencyId: required })
        .expect(200);
    const { rows: role } = await f.pool.query<RowDataPacket>(
      'SELECT * FROM role_capability_settings WHERE "roleId"=20'
    );
    expect(role[0]).toMatchObject({ competencyRequirementRevision: 3, ...archive });
    const { rows: bound } = await f.pool.query<RowDataPacket>(
      'SELECT state,version,"decidedByEmployeeId" FROM capability_assignment_exceptions WHERE id=$1',
      [fresh.id]
    );
    expect(bound[0]).toMatchObject({ state: "invalidated", version: 3, decidedByEmployeeId: 3 });
    await manager.patch("/api/employees/1").send(employeeInput(20)).expect(200);
  });
  it("invalidates rather than consumes approvals atomically with role history and audits", async () => {
    const approved = await approveException();
    const manager = await f.agent("manager");
    const payload = employeeInput(20);
    for (const { table, condition } of [
      { table: "employee_role_history", condition: "true" },
      { table: "audit_events", condition: "NEW.\"entityType\"='employee'" },
    ]) {
      const before = await snapshot();
      await f.pool.query(
        `CREATE OR REPLACE FUNCTION fixture_consumption_failure_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF ${condition} THEN RAISE EXCEPTION 'fixture failure'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_consumption_failure BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION fixture_consumption_failure_function()`
      );
      try {
        await manager.patch("/api/employees/1").send(payload).expect(500);
        expect(await snapshot()).toEqual(before);
        await expect(
          createEmployeeStore(f.database).update(1, payload, "manager")
        ).rejects.toMatchObject({ cause: { code: "P0001", message: "fixture failure" } });
        expect(await snapshot()).toEqual(before);
      } finally {
        await f.pool.query(`DROP TRIGGER fixture_consumption_failure ON ${table}`);
      }
    }
    const otherManager = await f.agent("manager");
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    let pending: Promise<Array<{ status: number }>> | undefined;
    try {
      pending = Promise.all([
        manager
          .patch("/api/employees/1")
          .send(payload)
          .then((r) => r),
        otherManager
          .patch("/api/employees/1")
          .send(payload)
          .then((r) => r),
      ]);
      const waiters = await waitForAuthorityWaiters(2);
      await blocker.query("COMMIT");
      expect(waiters).toBe(2);
      expect((await pending).map((r) => r.status)).toEqual([200, 200]);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await pending;
    }
    await manager.patch("/api/employees/1").send(payload).expect(200);
    const { rows: rows } = await f.pool.query<RowDataPacket>(
      'SELECT state,version,"consumedAt" FROM capability_assignment_exceptions WHERE id=$1',
      [approved.id]
    );
    expect(rows[0]).toMatchObject({ state: "invalidated", version: 3, consumedAt: null });
    expect(
      (
        await f.pool.query(
          'SELECT id FROM employee_role_history WHERE "employeeId"=1 AND "roleId"=20'
        )
      ).rows
    ).toHaveLength(1);
    const { rows: history } = await f.pool.query<RowDataPacket>(
      'SELECT "roleId","endedAt" FROM employee_role_history WHERE "employeeId"=1 ORDER BY id'
    );
    expect(history).toEqual([
      { roleId: 10, endedAt: expect.any(Date) },
      { roleId: 20, endedAt: null },
    ]);
    expect(
      (
        await f.pool.query(
          "SELECT id FROM audit_events WHERE \"entityType\"='assignment_exception' AND action='consumed' AND \"entityId\"=$1",
          [approved.id]
        )
      ).rows
    ).toHaveLength(0);
    expect(
      (
        await f.pool.query(
          "SELECT id FROM audit_events WHERE \"entityType\"='assignment_exception' AND action='invalidated' AND \"entityId\"=$1",
          [approved.id]
        )
      ).rows
    ).toHaveLength(1);
    await manager.patch("/api/employees/1").send(employeeInput(null)).expect(200);
    await manager.patch("/api/employees/1").send(payload).expect(200);
    expect(
      (
        await f.pool.query<RowDataPacket>(
          'SELECT "roleAssignmentRevision" FROM employees WHERE id=1'
        )
      ).rows[0]
    ).toEqual({ roleAssignmentRevision: 4 });
  }, 30000);
  it.each(["manager", "admin"])(
    "allows %s to assign with absent, wrong and revoked recognition without changing awards or primary",
    async (username) => {
      const editor = await f.agent(username),
        lead = await f.agent("lead");
      async function assignWithoutRecognition() {
        const awards = (await f.pool.query("SELECT * FROM employee_competency_awards ORDER BY id"))
          .rows;
        const { rows: person } = await f.pool.query<RowDataPacket>(
          'SELECT "competencyId" FROM employees WHERE id=1'
        );
        const assigned = (
          await editor.patch("/api/employees/1").send(employeeInput(20)).expect(200)
        ).body;
        expect(assigned).toMatchObject({ roleId: 20, competencyId: person[0]!.competencyId });
        expect(
          (await f.pool.query("SELECT * FROM employee_competency_awards ORDER BY id")).rows
        ).toEqual(awards);
        await editor.patch("/api/employees/1").send(employeeInput(10)).expect(200);
      }
      await assignWithoutRecognition();
      const wrong = await f.reviewerSubmitted(2);
      await lead
        .post(`/api/capability/reviews/${wrong.id}/decision`)
        .send({ decision: "approve", reason: "", version: wrong.version, makePrimary: true })
        .expect(200);
      await assignWithoutRecognition();
      const exact = await f.reviewerSubmitted(2, competencyId);
      const award = (
        await lead
          .post(`/api/capability/reviews/${exact.id}/decision`)
          .send({ decision: "approve", reason: "", version: exact.version, makePrimary: false })
          .expect(200)
      ).body.award;
      await lead
        .post(`/api/capability/awards/${award.id}/revoke`)
        .send({ version: award.version, reason: "Explicit revoke", replacementAwardId: null })
        .expect(200);
      await assignWithoutRecognition();
      expect(
        (
          await f.pool.query<RowDataPacket>(
            'SELECT "competencyId","roleAssignmentRevision" FROM employees WHERE id=1'
          )
        ).rows[0]
      ).toEqual({ competencyId: wrong.competencyId, roleAssignmentRevision: 7 });
      const { rows: events } = await f.pool.query<RowDataPacket>(
        'SELECT "changedBy","changedByEmployeeId",details FROM audit_events WHERE "entityType"=\'employee\' AND action=\'updated\' ORDER BY id'
      );
      expect(events).toHaveLength(6);
      for (const [index, event] of events.entries()) {
        expect(event).toMatchObject({
          changedBy: username,
          changedByEmployeeId: username === "admin" ? 4 : 6,
          details: {
            before: { roleAssignmentRevision: index + 1 },
            after: { roleAssignmentRevision: index + 2 },
          },
        });
      }
      expect((await f.pool.query("SELECT * FROM capability_assignment_exceptions")).rows).toEqual(
        []
      );
    }
  );
  it("rejects retired exception IDs in employee updates without writing", async () => {
    const approval = await approveException();
    const before = await snapshot();
    await (
      await f.agent("manager")
    )
      .patch("/api/employees/1")
      .send({ ...employeeInput(20), assignmentExceptionId: approval.id })
      .expect(400);
    expect(await snapshot()).toEqual(before);
  });
  it("retains scope privilege self-edit placement and valid-role boundaries", async () => {
    const manager = await f.agent("manager"),
      admin = await f.agent("admin");
    await f.pool.query("UPDATE employees SET \"securityRole\"='recruiter' WHERE id=5");
    const before = await snapshot();
    for (const username of ["subject", "replacement", "lead"])
      await (await f.agent(username)).patch("/api/employees/1").send(employeeInput(20)).expect(403);
    for (const id of [4, 5, 6])
      await manager.patch(`/api/employees/${id}`).send(employeeInput(20)).expect(403);
    await admin.patch("/api/employees/4").send(employeeInput(20)).expect(403);
    await manager
      .patch("/api/employees/1")
      .send(employeeInput(999999))
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("role_not_found"));
    await manager
      .patch("/api/employees/1")
      .send({ ...employeeInput(20), locationId: 999999 })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe("invalid_location"));
    await manager
      .patch("/api/employees/1")
      .send({ ...employeeInput(20), orgUnitId: 999999 })
      .expect(403)
      .expect(({ body }) => expect(body.code).toBe("employee_placement_denied"));
    await manager
      .patch("/api/employees/1")
      .send({ ...employeeInput(20), lineManagerId: 1 })
      .expect(409);
    await manager
      .patch("/api/employees/1")
      .send({ ...employeeInput(20), allowUnqualified: true })
      .expect(400);
    expect(await snapshot()).toEqual(before);
    await f.pool.query('DELETE FROM employee_org_scope_grants WHERE "employeeId"=6');
    const unscoped = await snapshot();
    await manager.patch("/api/employees/1").send(employeeInput(20)).expect(404);
    expect(await snapshot()).toEqual(unscoped);
  });
  it("requires the required discipline lead to approve an assignment exception", async () => {
    const row = await requestException();
    const path = `/api/capability/assignment-exceptions/${row.id}`;
    const lead = await f.agent("lead"),
      manager = await f.agent("manager");
    const payload = {
      decision: "approve",
      reason: "Synthetic qualification exception rationale",
      version: 1,
    };
    for (const username of ["admin", "manager", "replacement", "subject"])
      await (await f.agent(username)).post(`${path}/decision`).send(payload).expect(404);
    await lead
      .post(`${path}/decision`)
      .send({ ...payload, reason: " " })
      .expect(400);
    await lead
      .post(`${path}/decision`)
      .send({ ...payload, reason: "x".repeat(4001) })
      .expect(400);
    await lead
      .post(`${path}/decision`)
      .send({ ...payload, version: 9 })
      .expect(409);
    const approved = (await lead.post(`${path}/decision`).send(payload).expect(200)).body;
    expect(approved).toMatchObject({
      state: "approved",
      decidedByEmployeeId: 3,
      decisionReason: payload.reason,
      version: 2,
      approvedAt: expect.any(String),
    });
    await lead.post(`${path}/decision`).send(payload).expect(409);
    await manager.post(`${path}/withdraw`).send({ version: 1 }).expect(409);
    const withdrawn = (await manager.post(`${path}/withdraw`).send({ version: 2 }).expect(200))
      .body;
    expect(withdrawn).toMatchObject({
      state: "withdrawn",
      version: 3,
      approvedAt: approved.approvedAt,
      decidedByEmployeeId: 3,
      decisionReason: payload.reason,
    });
    const declined = await requestException();
    expect(
      (
        await lead
          .post(`/api/capability/assignment-exceptions/${declined.id}/decision`)
          .send({ ...payload, decision: "decline" })
          .expect(200)
      ).body
    ).toMatchObject({ state: "declined", approvedAt: null });
    const self = await requestException(3);
    await lead
      .post(`/api/capability/assignment-exceptions/${self.id}/decision`)
      .send(payload)
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("self_approval"));
    await f.pool.query("UPDATE employees SET \"securityRole\"='manager' WHERE id=3");
    await f.pool.query(
      'INSERT INTO employee_org_scope_grants ("employeeId","orgUnitId","includeDescendants") VALUES (3,1,false)'
    );
    const own = await requestException(1, "lead");
    await lead
      .post(`/api/capability/assignment-exceptions/${own.id}/decision`)
      .send(payload)
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("self_approval"));
    const { rows: history } = await f.pool.query<RowDataPacket>(
      'SELECT action FROM audit_events WHERE "entityType"=\'assignment_exception\' AND "entityId"=$1 ORDER BY id',
      [row.id]
    );
    expect(history.map((event) => event.action)).toEqual(["requested", "approved", "withdrawn"]);
  });
  it("captures a role exception binding server-side", async () => {
    const manager = await f.agent("manager");
    const row = await requestException();
    expect(row).toMatchObject({
      employeeId: 1,
      startingRoleId: 10,
      startingRoleRevision: 1,
      targetRoleId: 20,
      requiredCompetencyId: competencyId,
      requiredCompetencyRevision: 1,
      state: "pending",
      requestedByEmployeeId: 6,
      requestedByName: "Synthetic Manager",
      version: 1,
    });
    const { rows: stored } = await f.pool.query<RowDataPacket>(
      "SELECT * FROM capability_assignment_exceptions WHERE id=$1",
      [row.id]
    );
    expect(stored[0]).toMatchObject({
      requestReason: "Synthetic business exception",
      startingRoleRevision: 1,
      requiredCompetencyRevision: 1,
      approvedAt: null,
    });
    for (const extra of [
      { approved: true },
      { startingRoleRevision: 99 },
      { allowUnqualified: true },
    ])
      await manager
        .post("/api/capability/assignment-exceptions")
        .send({ employeeId: 1, targetRoleId: 20, reason: "Reason", ...extra })
        .expect(400);
    for (const employeeId of [4, 6])
      await manager
        .post("/api/capability/assignment-exceptions")
        .send({ employeeId, targetRoleId: 20, reason: "Reason" })
        .expect(403);
    await f.pool.query("UPDATE employees SET \"securityRole\"='recruiter' WHERE id=2");
    await manager
      .post("/api/capability/assignment-exceptions")
      .send({ employeeId: 2, targetRoleId: 20, reason: "Recruiter target" })
      .expect(403);
    await f.pool.query("UPDATE employees SET \"securityRole\"='user' WHERE id=2");
    await (
      await f.agent("subject")
    )
      .post("/api/capability/assignment-exceptions")
      .send({ employeeId: 1, targetRoleId: 20, reason: "Reason" })
      .expect(403);
    await manager
      .post("/api/capability/assignment-exceptions")
      .send({ employeeId: 1, targetRoleId: 10, reason: "No change" })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("exception_not_required"));
    for (const username of ["subject", "manager", "lead", "admin"])
      expect(
        (
          await (
            await f.agent(username)
          )
            .get("/api/capability/assignment-exceptions?employeeId=999&all=true")
            .expect(200)
        ).body
      ).toHaveLength(1);
    for (const username of ["reviewer", "replacement"])
      expect(
        (
          await (
            await f.agent(username)
          )
            .get("/api/capability/assignment-exceptions?employeeId=1&all=true")
            .expect(200)
        ).body
      ).toEqual([]);
    const audit = (
      await f.pool.query<RowDataPacket>(
        'SELECT details FROM audit_events WHERE "entityType"=\'assignment_exception\' AND "entityId"=$1',
        [row.id]
      )
    ).rows;
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toMatch(/answers|narrative|Synthetic private evidence/);
  });
});
