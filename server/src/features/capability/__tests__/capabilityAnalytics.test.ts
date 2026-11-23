import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
import type { QueryResultRow as RowDataPacket } from "pg";
vi.mock("../../../db/index.js", () => ({ db: undefined }));
import * as shared from "@nlistly/shared";
import type { FrameworkSnapshot } from "@nlistly/shared";
const benchmark: FrameworkSnapshot = {
  competencyId: 10,
  competencyName: "Qualification",
  disciplineId: 1,
  disciplineName: "Discipline",
  scaleVersionId: 1,
  levels: [1, 2, 3].map((rank) => ({ rank, label: `Level ${rank}` })),
  criteria: [
    {
      criterionId: 7,
      criterionRevision: 1,
      name: "Criterion",
      description: "Definition",
      targetRank: 2,
      anchors: [1, 2, 3].map((rank) => ({ rank, text: `Anchor ${rank}` })),
    },
  ],
};
function candidate(
  overrides: Partial<shared.AnalyticsObservationCandidate> = {}
): shared.AnalyticsObservationCandidate {
  return {
    employeeId: 1,
    reviewId: 21,
    assessmentId: 31,
    reviewState: "approved",
    phase: "reviewer",
    authorEmployeeId: 2,
    reviewerEmployeeId: 2,
    submittedAt: "2024-02-01T00:00:00Z",
    approvedAt: "2024-03-01T00:00:00Z",
    supersededAt: null,
    award: { id: 41, employeeId: 1, competencyId: 10, reviewId: 21, revokedAt: null },
    snapshot: benchmark,
    answers: [{ criterionId: 7, rank: 1 }],
    ...overrides,
  };
}
describe("actual validated analytics observations", () => {
  it("uses the submitted lead rating instead of the manager rating from the same approved review", () => {
    const manager = candidate({ assessmentId: 99 });
    const lead = candidate({
      phase: "approver",
      authorEmployeeId: 3,
      approverEmployeeId: 3,
      answers: [{ criterionId: 7, rank: 2 }],
    });
    expect(
      shared.selectAnalyticsObservation(benchmark, benchmark.criteria[0]!, [manager, lead])
    ).toMatchObject({
      state: "validated",
      rank: 2,
      assessmentId: lead.assessmentId,
    });
    expect(
      shared.selectAnalyticsObservation(benchmark, benchmark.criteria[0]!, [
        manager,
        {
          ...lead,
          answers: [{ criterionId: 7, rank: null }],
        },
      ])
    ).toEqual({ state: "incompatible" });
    expect(
      shared.selectAnalyticsObservation(benchmark, benchmark.criteria[0]!, [manager])
    ).toMatchObject({
      state: "validated",
      rank: 1,
    });
    for (const invalid of [
      { ...lead, submittedAt: null },
      { ...lead, supersededAt: "2024-03-01T00:00:00Z" },
      { ...lead, authorEmployeeId: 9 },
      { ...lead, approverEmployeeId: null },
      { ...lead, reviewState: "rejected" as const },
    ])
      expect(
        shared.selectAnalyticsObservation(benchmark, benchmark.criteria[0]!, [invalid])
      ).toEqual({ state: "not_assessed" });
    expect(
      shared.selectAnalyticsObservation(benchmark, benchmark.criteria[0]!, [
        {
          ...lead,
          award: { ...lead.award!, revokedAt: "2024-04-01T00:00:00Z" },
        },
      ])
    ).toEqual({ state: "revoked_source" });
  });

  it("does not manufacture target ratings from below-target awards", () => {
    expect(shared.selectAnalyticsObservation).toBeTypeOf("function");
    const result = shared.selectAnalyticsObservation(benchmark, benchmark.criteria[0]!, [
      {
        employeeId: 1,
        reviewId: 21,
        assessmentId: 31,
        reviewState: "approved",
        phase: "reviewer",
        authorEmployeeId: 2,
        reviewerEmployeeId: 2,
        submittedAt: "2024-02-01T00:00:00Z",
        approvedAt: "2024-03-01T00:00:00Z",
        supersededAt: null,
        award: { id: 41, employeeId: 1, competencyId: 10, reviewId: 21, revokedAt: null },
        snapshot: benchmark,
        answers: [{ criterionId: 7, rank: 1 }],
      },
    ]);
    expect(result).toMatchObject({
      state: "validated",
      rank: 1,
      anchorStepsBelow: 1,
      reviewId: 21,
    });
  });
  it("selects one latest comparable validated observation per employee criterion", () => {
    const select = (...rows: shared.AnalyticsObservationCandidate[]) =>
      shared.selectAnalyticsObservation(benchmark, benchmark.criteria[0]!, rows);
    const newer = candidate({
      reviewId: 22,
      assessmentId: 32,
      approvedAt: "2025-01-01T00:00:00Z",
      award: { id: 42, employeeId: 1, competencyId: 11, reviewId: 22, revokedAt: null },
      snapshot: { ...benchmark, competencyId: 11 },
      answers: [{ criterionId: 7, rank: 3 }],
    });
    expect(select(candidate(), newer, candidate())).toMatchObject({
      state: "validated",
      rank: 3,
      reviewId: 22,
    });
    expect(
      select(newer, { ...newer, assessmentId: 33, answers: [{ criterionId: 7, rank: 2 }] })
    ).toMatchObject({ assessmentId: 33, rank: 2 });
    expect(
      select(newer, {
        ...newer,
        reviewId: 23,
        award: { ...newer.award!, reviewId: 23 },
        answers: [{ criterionId: 7, rank: 2 }],
      })
    ).toMatchObject({ reviewId: 23, rank: 2 });
    expect(
      select(candidate(), {
        ...newer,
        award: { ...newer.award!, revokedAt: "2025-02-01T00:00:00Z" },
      })
    ).toEqual({ state: "revoked_source" });
    const incompatible = [
      candidate({ snapshot: { ...benchmark, scaleVersionId: 2 } }),
      candidate({
        snapshot: { ...benchmark, criteria: [{ ...benchmark.criteria[0]!, criterionRevision: 2 }] },
      }),
      candidate({ answers: [{ criterionId: 7, rank: 4 }] }),
      candidate({
        snapshot: {
          ...benchmark,
          criteria: [{ ...benchmark.criteria[0]!, anchors: [{ rank: 1, text: "Changed" }] }],
        },
      }),
    ];
    for (const row of incompatible) expect(select(row)).toEqual({ state: "incompatible" });
    for (const row of [
      candidate({ submittedAt: null }),
      candidate({ supersededAt: "2024-03-01T00:00:00Z" }),
      candidate({ reviewState: "rejected" }),
      candidate({ reviewState: "withdrawn" }),
      candidate({ award: null }),
      candidate({ authorEmployeeId: 9 }),
    ])
      expect(select(row)).toEqual({ state: "not_assessed" });
    expect(
      select(candidate({ reviewState: "reviewer_submitted", award: null, approvedAt: null }))
    ).toEqual({ state: "awaiting_approval" });
    expect(
      select(
        candidate({
          reviewState: "self_submitted",
          phase: "self",
          authorEmployeeId: 1,
          award: null,
          approvedAt: null,
        })
      )
    ).toEqual({ state: "self_submitted" });
    expect(
      select(candidate(), candidate({ reviewState: "reviewer_submitted", award: null }))
    ).toMatchObject({ state: "validated", rank: 1 });
    expect(select()).toEqual({ state: "not_assessed" });
  });
  it("keeps headcount recognition observations and shared needs denominators separate", () => {
    expect(shared.projectAnalyticsCriterion).toBeTypeOf("function");
    const ids = Array.from({ length: 40 }, (_, i) => i + 1);
    const rows: shared.AnalyticsObservationCandidate[] = [];
    for (const employeeId of ids.slice(0, 35)) {
      const base = candidate({
        employeeId,
        award: { id: 41, employeeId, competencyId: 10, reviewId: 21, revokedAt: null },
      });
      if (employeeId <= 15)
        rows.push(
          { ...base, answers: [{ criterionId: 7, rank: Math.ceil(employeeId / 5) }] },
          base.employeeId <= 5
            ? base
            : { ...base, answers: [{ criterionId: 7, rank: Math.ceil(employeeId / 5) }] }
        );
      else if (employeeId <= 20)
        rows.push({ ...base, reviewState: "reviewer_submitted", award: null });
      else if (employeeId <= 25)
        rows.push({
          ...base,
          phase: "self",
          authorEmployeeId: employeeId,
          reviewState: "self_submitted",
          award: null,
        });
      else if (employeeId <= 30)
        rows.push({ ...base, snapshot: { ...benchmark, scaleVersionId: 2 } });
      else rows.push({ ...base, award: { ...base.award!, revokedAt: "2025-01-01T00:00:00Z" } });
    }
    const result = shared.projectAnalyticsCriterion(
      benchmark,
      benchmark.criteria[0]!,
      ids,
      rows,
      "CODE",
      { criterionId: 7, critical: null, desiredDepth: null }
    );
    const band = (lower: number) => ({ state: "band", lower, upper: lower + 4, unit: "employees" });
    expect(result.metrics).toMatchObject({
      validated: band(15),
      depth: band(10),
      observedGap: band(5),
      aboveBenchmark: band(5),
      sharedNeeds: band(5),
      anchorSteps: [{ stepsBelow: 1, count: band(5) }],
    });
    expect(result.quality.stages).toMatchObject({
      validated: band(15),
      awaiting_approval: band(5),
      self_submitted: band(5),
      incompatible: band(5),
      revoked_source: band(5),
      not_assessed: band(5),
      availableEvidenceTotal: band(35),
    });
    expect(result.quality.applicable).toEqual({ state: "suppressed", reason: "complementary" });
    expect(result.quality.validationYears).toEqual({ state: "calendar_years", years: [2024] });
    expect(result).toMatchObject({ code: "CODE", critical: null, desiredDepth: null });
    expect(JSON.stringify(result)).not.toMatch(
      /employeeId|reviewId|assessmentId|awardId|submittedAt|approvedAt|rank":1|narrative|contributors|sortKey/
    );
    const small = shared.projectAnalyticsCriterion(
      benchmark,
      benchmark.criteria[0]!,
      ids.slice(0, 4),
      rows,
      "CODE",
      null
    );
    expect(small.metrics.depth).toEqual({ state: "suppressed", reason: "small_cohort" });
    expect(small.quality.validationYears).toEqual({ state: "suppressed", reason: "small_cohort" });
    const one = shared.projectAnalyticsCriterion(
      benchmark,
      benchmark.criteria[0]!,
      ids,
      rows.filter((r) => r.employeeId !== 5),
      "CODE",
      null
    );
    for (const cell of Object.values(one.quality.stages))
      expect(cell).toEqual({ state: "suppressed", reason: "small_cell" });
    expect(one.metrics.depth).toEqual({ state: "suppressed", reason: "small_cell" });
    expect(
      shared.projectAnalyticsCriterion(
        benchmark,
        benchmark.criteria[0]!,
        [1, 2, 3, 4],
        [candidate()],
        "CODE",
        null
      )
    ).toEqual(
      shared.projectAnalyticsCriterion(
        benchmark,
        benchmark.criteria[0]!,
        [1, 2, 3, 4],
        [candidate({ answers: [{ criterionId: 7, rank: 3 }] })],
        "CODE",
        null
      )
    );
    const uniqueYear = rows.map((r) =>
      r.employeeId === 1 ? { ...r, approvedAt: "2025-01-01T00:00:00Z" } : r
    );
    expect(
      shared.projectAnalyticsCriterion(
        benchmark,
        benchmark.criteria[0]!,
        ids,
        uniqueYear,
        "CODE",
        null
      ).quality.validationYears
    ).toEqual({ state: "suppressed", reason: "small_cell" });
  });
});
const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("role benchmark configuration on real PostgreSQL and HTTP", () => {
  let f: Awaited<ReturnType<typeof createReviewFixture>>;
  let framework: Awaited<ReturnType<typeof f.target>>;
  beforeEach(async () => {
    f = await createReviewFixture(url!, { peopleEditorScope: true, prepareLeadDraft: true });
    framework = await f.target();
    await f.pool.query("INSERT INTO pay_bands (id,name) VALUES (10,'Band')");
    await f.pool.query(
      "INSERT INTO roles (id,name,title,\"payBandId\",\"competencyId\") VALUES (20,'Role','Title',10,$1)",
      [framework.competencyId]
    );
    await f.pool.query('INSERT INTO role_capability_settings("roleId") VALUES (20)');
  }, 120000);
  afterEach(async () => f?.cleanup());
  it("versions the benchmark independently of qualification requirements", async () => {
    const admin = await f.agent("admin"),
      lead = await f.agent("lead"),
      manager = await f.agent("manager");
    const actual = await f.reviewerSubmitted(1);
    await lead
      .post(`/api/capability/reviews/${actual.id}/decision`)
      .send({
        decision: "approve",
        reason: "Actual below-target evidence retained",
        makePrimary: true,
        version: actual.version,
      })
      .expect(200);
    const pending = (
      await manager
        .post("/api/capability/assignment-exceptions")
        .send({ employeeId: 1, targetRoleId: 20, reason: "Exception" })
        .expect(201)
    ).body;
    const approved = (
      await lead
        .post(`/api/capability/assignment-exceptions/${pending.id}/decision`)
        .send({ decision: "approve", reason: "Authorised", version: pending.version })
        .expect(200)
    ).body;
    const before = await evidenceSnapshot();
    const path = "/api/admin/roles/20/analytics-benchmark";
    const settings = [{ criterionId: f.criterion.id, critical: true, desiredDepth: 8 }];
    const configured = (
      await admin
        .put(path)
        .send({ frameworkVersionId: framework.id, settings, version: 1 })
        .expect(200)
    ).body;
    expect(configured).toMatchObject({
      roleId: 20,
      state: "configured",
      version: 2,
      settings,
      framework: { id: framework.id, revision: framework.revision },
    });
    expect((await admin.get(path).expect(200)).body).toEqual(configured);
    expect(
      (
        await f.pool.query(
          'SELECT "competencyRequirementRevision" FROM role_capability_settings WHERE "roleId"=20'
        )
      ).rows
    ).toEqual([{ competencyRequirementRevision: 1 }]);
    expect(await evidenceSnapshot()).toEqual(before);
    await manager
      .patch("/api/employees/1")
      .send({
        firstName: "Synthetic",
        lastName: "Subject",
        namecode: "subject",
        teamId: null,
        roleId: 20,
        locationId: null,
      })
      .expect(200);
    expect(
      (
        await f.pool.query("SELECT state FROM capability_assignment_exceptions WHERE id=$1", [
          approved.id,
        ])
      ).rows
    ).toEqual([{ state: "invalidated" }]);
    await admin
      .put(path)
      .send({ frameworkVersionId: framework.id, settings: [], version: 1 })
      .expect(409);
    const draft = await f.frameworks.createFramework(
      framework.competencyId,
      { scaleVersionId: f.scale.id, criteria: [{ criterionId: f.criterion.id, targetRank: 1 }] },
      "lead"
    );
    const next = await f.frameworks.publishFramework(draft.id, { version: draft.version }, "lead");
    expect((await admin.get(path)).body.framework.id).toBe(framework.id);
    expect(
      (
        await admin
          .put(path)
          .send({ frameworkVersionId: next.id, settings: [], version: 2 })
          .expect(200)
      ).body
    ).toMatchObject({ version: 3, framework: { id: next.id } });
    await f.frameworks.retireFramework(next.id, { version: next.version }, "lead");
    expect((await admin.get(path)).body).toMatchObject({
      state: "configured",
      framework: { id: next.id, state: "retired" },
    });
    await admin.put(path).send({ frameworkVersionId: null, settings: [], version: 3 }).expect(200);
    expect((await admin.get(path)).body).toMatchObject({
      state: "not_configured",
      framework: null,
      version: 4,
    });
    await admin
      .put(path)
      .send({ frameworkVersionId: next.id, settings: [], version: 4 })
      .expect(409);
  });
  async function evidenceSnapshot() {
    const result: Record<string, unknown> = {};
    for (const table of [
      "competency_reviews",
      "competency_assessments",
      "employee_competency_awards",
    ])
      result[table] = (await f.pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows;
    return result;
  }
  async function snapshot() {
    return {
      ...(await evidenceSnapshot()),
      role_capability_settings: (
        await f.pool.query('SELECT * FROM role_capability_settings ORDER BY "roleId"')
      ).rows,
      roles: (await f.pool.query("SELECT * FROM roles ORDER BY id")).rows,
      employees: (await f.pool.query("SELECT * FROM employees ORDER BY id")).rows,
      audits: (await f.pool.query("SELECT * FROM audit_events ORDER BY id")).rows,
      exceptions: (await f.pool.query("SELECT * FROM capability_assignment_exceptions ORDER BY id"))
        .rows,
    };
  }
  async function waiters(table = "employees", required = 1) {
    let count = 0;
    for (let i = 0; i < 150 && count < required; i++) {
      const { rows: rows } = await f.pool.query<RowDataPacket>(
        "SELECT COUNT(DISTINCT waiting.pid) n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name =$2",
        [f.schemaName, table]
      );
      count = Number(rows[0]!.n);
      if (count < required) await new Promise((r) => setTimeout(r, 20));
    }
    return count;
  }
  it("validates exact published bindings and strict settings without disclosing private evidence", async () => {
    const admin = await f.agent("admin"),
      path = "/api/admin/roles/20/analytics-benchmark";
    const base = { frameworkVersionId: framework.id, settings: [], version: 1 };
    expect((await admin.get(path).expect(200)).body).toMatchObject({
      state: "not_configured",
      framework: null,
      version: 1,
      settings: [],
      availablePublished: [{ id: framework.id }],
    });
    for (const username of ["lead", "manager", "subject", "roleless", "disabled"]) {
      const client = await f.agent(username);
      await client.get(path).expect(403);
      await client.put(path).send(base).expect(403);
    }
    const before = await snapshot();
    for (const body of [
      { ...base, version: undefined },
      { ...base, version: "1" },
      { ...base, roleId: 21 },
      { ...base, frameworkVersionId: "1" },
      {
        ...base,
        frameworkVersionId: null,
        settings: [{ criterionId: f.criterion.id, critical: null, desiredDepth: null }],
      },
    ])
      await admin.put(path).send(body).expect(400);
    const valid = { criterionId: f.criterion.id, critical: null, desiredDepth: null };
    for (const settings of [
      [valid, valid],
      [{ ...valid, criterionId: 99999 }],
      [{ ...valid, critical: "yes" }],
      [{ ...valid, critical: undefined }],
      [{ ...valid, desiredDepth: 0 }],
      [{ ...valid, desiredDepth: 1.5 }],
      [{ ...valid, desiredDepth: Number.MAX_SAFE_INTEGER + 1 }],
      [{ ...valid, targetRank: 1 }],
    ])
      await admin
        .put(path)
        .send({ ...base, settings })
        .expect(400);
    const other = await f.target();
    await admin
      .put(path)
      .send({ ...base, frameworkVersionId: other.id })
      .expect(409);
    const draft = await f.frameworks.createFramework(
      framework.competencyId,
      { scaleVersionId: f.scale.id, criteria: [{ criterionId: f.criterion.id, targetRank: 1 }] },
      "lead"
    );
    await admin
      .put(path)
      .send({ ...base, frameworkVersionId: draft.id })
      .expect(409);
    await admin
      .put(path)
      .send({ ...base, frameworkVersionId: 99999 })
      .expect(409);
    await admin.get(`${path}?employeeId=1`).expect(400);
    await admin.put(`${path}?roleId=1`).send(base).expect(400);
    await admin.get("/api/admin/roles/020/analytics-benchmark").expect(400);
    expect((await snapshot()).roles).toEqual(before.roles);
    expect(JSON.stringify((await admin.get(path)).body)).not.toMatch(
      /reviewId|assessmentId|narrative|decisionReason/
    );
  });
  it("rolls back benchmark binding settings revision and audit together", async () => {
    const admin = await f.agent("admin"),
      before = await snapshot();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION fixture_benchmark_audit_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.action='analytics_benchmark_updated' THEN RAISE EXCEPTION USING MESSAGE='synthetic failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_benchmark_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fixture_benchmark_audit_function()"
    );
    try {
      const response = await admin
        .put("/api/admin/roles/20/analytics-benchmark")
        .send({
          frameworkVersionId: framework.id,
          settings: [{ criterionId: f.criterion.id, critical: false, desiredDepth: 6 }],
          version: 1,
        })
        .expect(500);
      expect(await snapshot()).toEqual(before);
      expect(response.body.code).toBe("capability_unavailable");
      expect(errors.mock.calls).toEqual([["Capability request failed"]]);
    } finally {
      errors.mockRestore();
      await f.pool.query("DROP TRIGGER fixture_benchmark_audit ON audit_events");
    }
  });
  it("allows one concurrent benchmark writer and rechecks current database authority after a real lock wait", async () => {
    const admin = await f.agent("admin"),
      path = "/api/admin/roles/20/analytics-benchmark";
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=4 FOR UPDATE");
    const pending = [true, false].map((critical) =>
      admin
        .put(path)
        .send({
          frameworkVersionId: framework.id,
          settings: [{ criterionId: f.criterion.id, critical, desiredDepth: null }],
          version: 1,
        })
        .then((r) => r)
    );
    try {
      // One writer holds control while waiting for the earlier employee owner;
      // the other must wait on control, not cross that serial authority prefix.
      expect(await waiters("employees")).toBe(1);
      expect(await waiters("organisation_control")).toBe(1);
      const { rows: edges } = await f.pool.query<RowDataPacket>(
        "SELECT COUNT(DISTINCT waiting.pid) n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name IN ('employees','organisation_control')",
        [f.schemaName]
      );
      expect(Number(edges[0]!.n)).toBe(2);
      await blocker.query("COMMIT");
      expect((await Promise.all(pending)).map((r) => r.status).sort()).toEqual([200, 409]);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.all(pending);
    }
    expect((await admin.get(path)).body.version).toBe(2);
    expect(
      (
        await f.pool.query(
          "SELECT COUNT(*) n FROM audit_events WHERE action='analytics_benchmark_updated'"
        )
      ).rows
    ).toEqual([{ n: 1 }]);
    const lock = await f.pool.connect();
    await lock.query("BEGIN");
    await lock.query("SELECT id FROM employees WHERE id=4 FOR UPDATE");
    const denied = admin
      .put(path)
      .send({ frameworkVersionId: null, settings: [], version: 2 })
      .then((r) => r);
    try {
      const n = await waiters();
      await lock.query("UPDATE employees SET \"securityRole\"='user' WHERE id=4");
      await lock.query("COMMIT");
      expect(n).toBe(1);
      expect((await denied).status).toBe(403);
      expect(
        (
          await f.pool.query(
            'SELECT "analyticsBenchmarkRevision" FROM role_capability_settings WHERE "roleId"=20'
          )
        ).rows
      ).toEqual([{ analyticsBenchmarkRevision: 2 }]);
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
      await denied;
    }
  }, 30000);
  it("aborts prefetched benchmark scope drift without late employee locks", async () => {
    const admin = await f.agent("admin"),
      other = await f.target();
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM disciplines WHERE id=10 FOR UPDATE");
    const pending = admin
      .put("/api/admin/roles/20/analytics-benchmark")
      .send({ frameworkVersionId: framework.id, settings: [], version: 1 })
      .then((r) => r);
    try {
      const n = await waiters("disciplines");
      await blocker.query('UPDATE roles SET "competencyId"=$1 WHERE id=20', [other.competencyId]);
      await blocker.query(
        'UPDATE role_capability_settings SET "competencyRequirementRevision"=2,"analyticsBenchmarkRevision"=2 WHERE "roleId"=20'
      );
      await blocker.query("COMMIT");
      expect(n).toBe(1);
      expect(await pending).toMatchObject({ status: 409, body: { code: "routing_changed" } });
      expect(
        (
          await f.pool.query(
            'SELECT "analyticsBenchmarkFrameworkVersionId","analyticsBenchmarkRevision" FROM role_capability_settings WHERE "roleId"=20'
          )
        ).rows
      ).toEqual([{ analyticsBenchmarkFrameworkVersionId: null, analyticsBenchmarkRevision: 2 }]);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await pending;
    }
  }, 30000);
});
describe("band-only explainable analytics priorities", () => {
  it("ranks priorities only by disclosed bands and explicit configuration", () => {
    expect(shared.buildAnalyticsInsights).toBeTypeOf("function");
    const suppressed = shared.projectAnalyticsCriterion(
      benchmark,
      benchmark.criteria[0]!,
      [1],
      [],
      "B",
      null
    );
    const band = (lower: number): shared.ProtectedCount => ({
      state: "band",
      lower,
      upper: lower + 4,
      unit: "employees",
    });
    const disclosed = {
      ...suppressed,
      criterionId: 8,
      code: "A",
      critical: false,
      desiredDepth: 8,
      metrics: { ...suppressed.metrics, depth: band(5), observedGap: band(5) },
      quality: {
        ...suppressed.quality,
        stages: { ...suppressed.quality.stages, validated: band(10) },
      },
    };
    const shortfall = { ...disclosed, criterionId: 9, code: "C", desiredDepth: 10 };
    const critical = {
      ...suppressed,
      criterionId: 10,
      code: "D",
      critical: true,
      desiredDepth: 100,
    };
    const result = shared.buildAnalyticsInsights([suppressed, disclosed, shortfall, critical], {
      teamId: 1,
      roleId: 20,
      benchmarkRevision: 4,
    });
    expect(result.map((r) => r.criterionId)).toEqual([10, 9, 8, 7]);
    expect(result[0]).toMatchObject({
      explanation: "disclosure_protected",
      permittedNextAction: "review_disclosure_guidance",
      criticality: "critical",
      scope: { teamId: 1, roleId: 20 },
      benchmarkRevision: 4,
    });
    expect(result[1]).toMatchObject({
      explanation: "guaranteed_recorded_depth_shortfall",
      permittedNextAction: "cohort_learning_planning",
    });
    expect(result[2]).toMatchObject({ explanation: "depth_shortfall_not_established" });
    expect(result[3]).toMatchObject({ criticality: "unconfigured" });
    expect(JSON.stringify(result)).not.toMatch(
      /single.expert|limited.depth|riskScore|reviewId|rank|employeeId|sortKey/
    );
    const unset = { ...disclosed, desiredDepth: null };
    expect(
      shared.buildAnalyticsInsights([unset], { teamId: 1, roleId: 20, benchmarkRevision: 4 })[0]
    ).toMatchObject({ explanation: "desired_depth_unconfigured" });
    expect(
      shared
        .buildAnalyticsInsights(
          [
            { ...suppressed, code: "Z" },
            { ...suppressed, criterionId: 8, code: "A" },
          ],
          { teamId: 1, roleId: 20, benchmarkRevision: 4 }
        )
        .map((r) => r.code)
    ).toEqual(["A", "Z"]);
  });
});
describe("shared disclosure projection (baseline workflow dependency, not criterion analytics)", () => {
  it("suppresses private cells and complementary totals after fixed cohort selection", () => {
    const project = shared.protectCountPartition;
    expect(project).toBeTypeOf("function");
    const hidden = (reason: string) => ({ state: "suppressed", reason });
    for (const cohort of [0, 4])
      expect(project!(cohort, { a: { count: 0, contributors: 0 } }, "reviews")).toEqual({
        a: hidden("small_cohort"),
      });
    for (const cohort of [5, 9, 10, 15])
      for (const contributors of [0, 1, 4]) {
        const result = project!(
          cohort,
          { a: { count: 50, contributors }, b: { count: 7, contributors: 5 } },
          "actions"
        );
        expect(result).toEqual({ a: hidden("small_cell"), b: hidden("small_cell") });
        expect(JSON.stringify(result)).not.toMatch(/count|lower|upper|ratio|contributors/);
      }
    for (const cohort of [5, 9, 10])
      expect(
        project!(
          cohort,
          { a: { count: 50, contributors: cohort }, b: { count: 5, contributors: 5 } },
          "reviews"
        )
      ).toEqual({ a: hidden("complementary"), b: hidden("complementary") });
    expect(
      project!(
        10,
        { a: { count: 9, contributors: 5 }, b: { count: 10, contributors: 5 } },
        "actions"
      )
    ).toEqual({
      a: { state: "band", lower: 5, upper: 9, unit: "actions" },
      b: { state: "band", lower: 10, upper: 14, unit: "actions" },
    });
    expect(
      project!(
        100,
        { a: { count: 5, contributors: 1 }, b: { count: 30, contributors: 6 } },
        "actions"
      )
    ).toEqual({ a: hidden("small_cell"), b: hidden("small_cell") });
  });
});
