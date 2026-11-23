import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
import {
  capabilityDevelopmentActions,
  competencyAssessments,
  competencyReviews,
  employeeCompetencyAwards,
  employees,
} from "../../../db/schema.js";
import type { DevelopmentActionState, ReviewState } from "@nlistly/shared";
import { execFileSync } from "node:child_process";
import { Pool, type QueryResultRow as RowDataPacket } from "pg";
vi.mock("../../../db/index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("line-managed full-team coverage on real PostgreSQL and HTTP", () => {
  let f: Awaited<ReturnType<typeof createReviewFixture>>;
  beforeAll(async () => {
    f = await createReviewFixture(url!);
  }, 30000);
  afterAll(async () => f?.cleanup());
  async function award(
    employeeId: number,
    framework: Awaited<ReturnType<typeof f.target>>,
    revoked = false
  ) {
    const [{ id: reviewId }] = await f.database
      .insert(competencyReviews)
      .values({
        employeeId,
        competencyId: framework.competencyId,
        frameworkVersionId: framework.id,
        reviewerEmployeeId: 2,
        approverEmployeeId: 3,
        state: "approved",
        createdByEmployeeId: 1,
      })
      .returning();
    await f.database
      .insert(employeeCompetencyAwards)
      .values({
        employeeId,
        competencyId: framework.competencyId,
        reviewId,
        awardedByEmployeeId: 3,
        createdByEmployeeId: 1,
        awardedAt: new Date(),
        revokedAt: revoked ? new Date() : null,
      })
      .returning();
  }
  it("limits dashboards to current line-managed teams", async () => {
    await f.pool.query(
      "INSERT INTO teams (id,name) VALUES (10,'Line-managed team'),(20,'Other team')"
    );
    const lead = await f.agent("lead");
    const admin = await f.agent("admin");
    for (const username of ["lead", "manager", "subject"]) {
      const client = await f.agent(username);
      expect((await client.get("/api/capability/teams").expect(200)).body).toEqual([]);
      await client.get("/api/capability/teams/10").expect(404);
    }
    await f.pool.query('UPDATE employees SET "teamId"=10,"lineManagerId"=3 WHERE id=8');
    await f.pool.query(
      'INSERT INTO employees (id,"firstName","lastName","teamId","lineManagerId") VALUES (9,\'Other\',\'Direct report\',20,5)'
    );
    expect((await lead.get("/api/capability/teams").expect(200)).body).toEqual([
      { id: 10, name: "Line-managed team" },
    ]);
    expect((await lead.get("/api/capability/teams/10").expect(200)).body.team).toEqual({
      id: 10,
      name: "Line-managed team",
    });
    await lead.get("/api/capability/teams/20").expect(404);
    expect((await admin.get("/api/capability/teams").expect(200)).body).toEqual([
      { id: 10, name: "Line-managed team" },
      { id: 20, name: "Other team" },
    ]);
    await admin.get("/api/capability/teams/10").expect(200);
    for (const query of [
      "employeeId=1",
      "roleId=10",
      "from=2026-01-01",
      "teamIds=10,20",
      "search=x",
    ]) {
      await lead.get(`/api/capability/teams/10?${query}`).expect(400);
      await lead.get(`/api/capability/teams?${query}`).expect(400);
    }
    for (const id of ["01", "1e1", "-1"]) await lead.get(`/api/capability/teams/${id}`).expect(400);
    await request(f.app("lead")).get("/api/capability/teams").expect(401);
    await f.pool.query('UPDATE employees SET "lineManagerId"=NULL WHERE id=8');
    await lead.get("/api/capability/teams/10").expect(404);
    expect((await lead.get("/api/capability/teams")).body).toEqual([]);
  });
  it("reconciles exact requirement coverage with the current active cohort", async () => {
    const required = await f.target();
    const other = await f.target();
    await f.pool.query("INSERT INTO teams (id,name) VALUES (30,'Coverage team')");
    await f.pool.query("INSERT INTO pay_bands (id,name) VALUES (10,'Synthetic band')");
    await f.pool.query(
      "INSERT INTO roles (id,name,title,\"payBandId\",\"competencyId\") VALUES (30,'Role','Role title',10,$1)",
      [required.competencyId]
    );
    await f.pool.query('UPDATE employees SET "teamId"=30,"roleId"=30 WHERE id IN (1,2,7)');
    await f.pool.query('UPDATE employees SET "teamId"=30 WHERE id=8');
    await award(1, required);
    await award(1, other);
    await award(2, required, true);
    await award(7, required);
    await award(8, other);
    await award(5, required);
    await f.pool.query('UPDATE employees SET "competencyId"=$1 WHERE id=1', [other.competencyId]);
    await f.pool.query('UPDATE employees SET "lineManagerId"=3 WHERE id=8');
    const result = (await (await f.agent("lead")).get("/api/capability/teams/30").expect(200)).body;
    expect(result.coverage).toEqual({
      activeEmployees: 3,
      withRole: 2,
      requiredQualificationRecognised: 1,
      requiredQualificationNotRecorded: 1,
      roleless: 1,
    });
    expect(result.matrix.employees.map((p: { id: number }) => p.id)).toEqual([1, 2, 8]);
    expect(result.matrix.qualifications.map((q: { id: number }) => q.id)).toEqual([
      required.competencyId,
      other.competencyId,
    ]);
    expect(result.matrix.employees[0]).toMatchObject({
      id: 1,
      role: { id: 30, name: "Role", title: "Role title", competencyId: required.competencyId },
      activeCompetencyIds: [required.competencyId, other.competencyId],
    });
    expect(result.matrix.employees[1].activeCompetencyIds).toEqual([]);
    expect(result.matrix.employees[2]).toMatchObject({
      id: 8,
      role: null,
      activeCompetencyIds: [other.competencyId],
    });
    expect(JSON.stringify(result)).not.toMatch(
      /"(?:reviewId|assessmentId|narrative|answers|securityRole|decisionReason|awardedBy(?:EmployeeId)?|revokedAt|score)"\s*:/
    );
    await f.pool.query('UPDATE employees SET "teamId"=NULL WHERE id=2');
    const changed = (await (await f.agent("lead")).get("/api/capability/teams/30")).body;
    expect(changed.coverage).toMatchObject({
      activeEmployees: 2,
      withRole: 1,
      requiredQualificationNotRecorded: 0,
    });
  });
  it("suppresses private aggregates below five active employees", async () => {
    await f.pool.query("INSERT INTO teams (id,name) VALUES (40,'Small team')");
    const lead = await f.agent("lead");
    const read = async () => (await lead.get("/api/capability/teams/40").expect(200)).body;
    for (let id = 100; id < 104; id++)
      await f.pool.query(
        'INSERT INTO employees (id,namecode,"firstName","lastName","teamId") VALUES ($1, $2, \'Small\',\'Employee\',40)',
        [id, `small${id}`]
      );
    await f.pool.query('UPDATE employees SET "lineManagerId"=3 WHERE id=100');
    expect((await read()).workflow).toMatchObject({
      period: "all_time",
      cohort: "current_active_team",
      reviews: { total: { state: "suppressed", reason: "small_cohort" } },
    });
    await f.pool.query(
      'INSERT INTO employees (id,"firstName","lastName","teamId",disabled) VALUES (104,\'Disabled\',\'Excluded\',40,true)'
    );
    const result = await read();
    expect(result.coverage).toMatchObject({ activeEmployees: 4, roleless: 4 });
    expect(result.matrix.employees).toHaveLength(4);
    for (const partition of [result.workflow.reviews, result.workflow.actions]) {
      for (const value of Object.values(partition))
        expect(value).toEqual({ state: "suppressed", reason: "small_cohort" });
      expect(JSON.stringify(partition)).not.toMatch(
        /count|lower|upper|ratio|employeeId|reviewId|actionId/
      );
    }
    expect(Number.isFinite(Date.parse(result.asAt))).toBe(true);
    await f.pool.query("UPDATE employees SET disabled=false WHERE id=104");
    const larger = await read();
    expect(larger.coverage.activeEmployees).toBe(5);
    for (const value of Object.values(larger.workflow.reviews))
      expect(value).toEqual({ state: "suppressed", reason: "small_cell" });
  });
  it("counts accepted action completion and structural review states consistently", async () => {
    await f.pool.query("INSERT INTO teams (id,name) VALUES (50,'Release safe team')");
    const framework = await f.target();
    const reviewStates: ReviewState[] = [
      "draft",
      "self_submitted",
      "reviewer_submitted",
      "approved",
      "rejected",
      "withdrawn",
    ];
    const actionStates: DevelopmentActionState[] = [
      "proposed",
      "planned",
      "in_progress",
      "completed",
      "declined",
      "cancelled",
    ];
    await f.database
      .insert(employees)
      .values(
        Array.from({ length: 37 }, (_, i) => ({
          id: 200 + i,
          firstName: "Cohort",
          lastName: `Employee ${i}`,
          teamId: i === 36 ? null : 50,
          disabled: i === 35,
        }))
      )
      .returning();
    await f.pool.query('UPDATE employees SET "lineManagerId"=3 WHERE id=200');
    for (let i = 0; i < 30; i++) {
      await f.database
        .insert(competencyReviews)
        .values({
          employeeId: 200 + i,
          competencyId: framework.competencyId,
          frameworkVersionId: framework.id,
          state: reviewStates[Math.floor(i / 5)]!,
          createdByEmployeeId: 1,
          createdAt: new Date("2020-01-01T00:00:00Z"),
        })
        .returning();
      await f.database
        .insert(capabilityDevelopmentActions)
        .values({
          employeeId: 200 + i,
          proposedByEmployeeId: 200 + i,
          title: "Private action sentinel",
          description: "Never disclose",
          state: actionStates[Math.floor(i / 5)]!,
          createdByEmployeeId: 1,
        })
        .returning();
    }
    for (const id of [215, 215, 235, 236])
      await f.database
        .insert(capabilityDevelopmentActions)
        .values({
          employeeId: id,
          proposedByEmployeeId: id,
          title: "Excluded or repeated",
          description: "Private",
          state: "completed",
          createdByEmployeeId: 1,
        })
        .returning();
    const lead = await f.agent("lead");
    const read = async () => (await lead.get("/api/capability/teams/50").expect(200)).body;
    const result = await read();
    const band = (lower: number, unit: string) => ({
      state: "band",
      lower,
      upper: lower + 4,
      unit,
    });
    expect(result.coverage).toMatchObject({ activeEmployees: 35, roleless: 35 });
    expect(result.workflow.actions.acceptedTotal).toEqual(band(15, "actions"));
    expect(result.workflow.actions.total).toEqual(band(30, "actions"));
    for (const state of actionStates)
      expect(result.workflow.actions[state]).toEqual(band(5, "actions"));
    for (const state of reviewStates)
      expect(result.workflow.reviews[state]).toEqual(band(5, "reviews"));
    expect(result.workflow.reviews.total).toEqual(band(30, "reviews"));
    const owned = new URL(url!);
    const stringPool = new Pool({
      host: owned.hostname,
      port: Number(owned.port),
      user: decodeURIComponent(owned.username),
      password: decodeURIComponent(owned.password),
      database: f.schemaName,
    });
    try {
      const { rows: numeric } = await stringPool.query<RowDataPacket>(
        'SELECT count(*) AS n FROM employees WHERE "teamId"=50 AND disabled=false'
      );
      expect(numeric[0]!.n).toBe("35");
      const client = request.agent(
        f.app("lead", undefined, { database: f.snapshotDatabase(stringPool) })
      );
      await client
        .post("/api/auth/login")
        .send({ username: "lead", password: "fixture" })
        .expect(200);
      expect((await client.get("/api/capability/teams/50").expect(200)).body.workflow).toEqual(
        result.workflow
      );
    } finally {
      await stringPool.end();
    }
    expect(JSON.stringify(result)).not.toMatch(/Private action|Never disclose/);
    expect(JSON.stringify(result)).not.toMatch(
      /"(?:description|reviewId|actionId|answers|ratio|percentage|contributors|sortKey)"\s*:/
    );
    await f.pool.query(
      'UPDATE capability_development_actions SET "employeeId"=215 WHERE "employeeId" BETWEEN 215 AND 219'
    );
    const singleContributor = await read();
    for (const value of Object.values(singleContributor.workflow.actions))
      expect(value).toEqual({ state: "suppressed", reason: "small_cell" });
    expect(singleContributor.workflow.reviews).toEqual(result.workflow.reviews);
    for (let id = 230; id < 235; id++)
      await f.database
        .insert(competencyReviews)
        .values({
          employeeId: id,
          competencyId: framework.competencyId,
          frameworkVersionId: framework.id,
          state: "draft",
          createdByEmployeeId: 1,
        })
        .returning();
    for (const value of Object.values((await read()).workflow.reviews))
      expect(value).toEqual({ state: "suppressed", reason: "complementary" });
  });
  it("returns only the line-managed whole-team fixed cohort disclosure payload with unchanged floors and bands", async () => {
    const scale = await f.frameworks.createScale(
      { levels: [1, 2, 3].map((rank) => ({ rank, label: `Level ${rank}` })) },
      "admin"
    );
    await f.frameworks.publishScale(scale.id, { version: scale.version }, "admin");
    const criterion = await f.frameworks.createCriterion(
      10,
      {
        code: "REAL",
        name: "Real measured criterion",
        description: "Definition",
        scaleVersionId: scale.id,
        anchors: [1, 2, 3].map((rank) => ({ rank, text: `Anchor ${rank}` })),
      },
      "lead"
    );
    await f.pool.query(
      "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (900,'Analytics qualification',10)"
    );
    const draft = await f.frameworks.createFramework(
      900,
      { scaleVersionId: scale.id, criteria: [{ criterionId: criterion.id, targetRank: 2 }] },
      "lead"
    );
    const framework = await f.frameworks.publishFramework(
      draft.id,
      { version: draft.version },
      "lead"
    );
    await f.pool.query(
      "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (901,'Other compatible qualification',10)"
    );
    const otherDraft = await f.frameworks.createFramework(
      901,
      { scaleVersionId: scale.id, criteria: [{ criterionId: criterion.id, targetRank: 3 }] },
      "lead"
    );
    const other = await f.frameworks.publishFramework(
      otherDraft.id,
      { version: otherDraft.version },
      "lead"
    );
    const changed = await f.frameworks.updateCriterion(
      criterion.id,
      {
        code: criterion.code,
        name: criterion.name,
        description: "Changed anchors",
        scaleVersionId: scale.id,
        anchors: [1, 2, 3].map((rank) => ({ rank, text: `Changed ${rank}` })),
        version: criterion.version,
      },
      "lead"
    );
    expect(changed.revision).toBe(2);
    const newer = await f.frameworks.createFramework(
      900,
      { scaleVersionId: scale.id, criteria: [{ criterionId: criterion.id, targetRank: 2 }] },
      "lead"
    );
    const incompatible = await f.frameworks.publishFramework(
      newer.id,
      { version: newer.version },
      "lead"
    );
    await f.pool.query("INSERT INTO teams (id,name) VALUES (70,'Criterion analytics')");
    await f.pool.query("INSERT INTO pay_bands (id,name) VALUES (70,'Analytics band')");
    await f.pool.query(
      "INSERT INTO roles (id,name,title,\"payBandId\",\"competencyId\") VALUES (70,'Large role','Large',70,900),(71,'Small role','Small',70,900),(72,'Unset role','Unset',70,900)"
    );
    const admin = await f.agent("admin");
    for (const id of [70, 71])
      await admin
        .put(`/api/admin/roles/${id}/analytics-benchmark`)
        .send({
          frameworkVersionId: framework.id,
          settings: [{ criterionId: criterion.id, critical: true, desiredDepth: 15 }],
          version: 1,
        })
        .expect(200);
    await f.database
      .insert(employees)
      .values(
        Array.from({ length: 47 }, (_, i) => ({
          id: 700 + i,
          firstName: "Public",
          lastName: "Holder",
          securityRole: i < 39 ? "user" : null,
          teamId: 70,
          roleId: i < 40 ? 70 : i < 44 ? 71 : i < 46 ? 72 : null,
        }))
      )
      .returning();
    const submittedAt = new Date("2024-01-01T00:00:00Z"),
      approvedAt = new Date("2024-02-01T00:00:00Z");
    for (let i = 0; i < 35; i++) {
      const employeeId = 700 + i,
        source = i >= 25 && i < 30 ? incompatible : framework;
      const state: ReviewState =
        i >= 15 && i < 20
          ? "reviewer_submitted"
          : i >= 20 && i < 25
            ? "self_submitted"
            : "approved";
      const [{ id: reviewId }] = await f.database
        .insert(competencyReviews)
        .values({
          employeeId,
          competencyId: 900,
          frameworkVersionId: source.id,
          reviewerEmployeeId: 2,
          approverEmployeeId: 3,
          state,
          decidedAt: state === "approved" ? approvedAt : null,
          reviewerSubmittedAt: state === "self_submitted" ? null : submittedAt,
          selfSubmittedAt: submittedAt,
          createdByEmployeeId: 1,
        })
        .returning();
      await f.database
        .insert(competencyAssessments)
        .values({
          reviewId,
          phase: state === "self_submitted" ? "self" : "reviewer",
          authorEmployeeId: state === "self_submitted" ? employeeId : 2,
          submittedAt,
          answers: [
            {
              criterionId: criterion.id,
              rank: i < 15 ? Math.floor(i / 5) + 1 : 1,
              narrative: "PRIVATE SENTINEL",
              links: [],
            },
          ],
          createdByEmployeeId: 1,
        })
        .returning();
      if (state === "approved")
        await f.database
          .insert(employeeCompetencyAwards)
          .values({
            employeeId,
            competencyId: 900,
            reviewId,
            awardedAt: approvedAt,
            awardedByEmployeeId: 3,
            createdByEmployeeId: 1,
            revokedAt: i >= 30 ? new Date("2025-01-01T00:00:00Z") : null,
          })
          .returning();
    }
    // Reused criteria in older active qualifications must neither duplicate
    // employees nor override newer below-target/revoked-source observations.
    for (const employeeId of [701, 730]) {
      const date = new Date("2023-01-01T00:00:00Z");
      const [{ id: reviewId }] = await f.database
        .insert(competencyReviews)
        .values({
          employeeId,
          competencyId: 901,
          frameworkVersionId: other.id,
          state: "approved",
          reviewerEmployeeId: 2,
          approverEmployeeId: 3,
          decidedAt: date,
          createdByEmployeeId: 1,
        })
        .returning();
      await f.database
        .insert(competencyAssessments)
        .values({
          reviewId,
          phase: "reviewer",
          authorEmployeeId: 2,
          submittedAt: date,
          answers: [{ criterionId: criterion.id, rank: 3, narrative: "OLDER PRIVATE", links: [] }],
          createdByEmployeeId: 1,
        })
        .returning();
      await f.database
        .insert(employeeCompetencyAwards)
        .values({
          employeeId,
          competencyId: 901,
          reviewId,
          awardedAt: date,
          awardedByEmployeeId: 3,
          createdByEmployeeId: 1,
        })
        .returning();
    }
    for (const [i, state] of (
      ["draft", "rejected", "withdrawn", "approved", "draft"] as const
    ).entries()) {
      const [{ id: reviewId }] = await f.database
        .insert(competencyReviews)
        .values({
          employeeId: 735 + i,
          competencyId: 900,
          frameworkVersionId: framework.id,
          state,
          reviewerEmployeeId: 2,
          approverEmployeeId: 3,
          decidedAt: approvedAt,
          createdByEmployeeId: 1,
        })
        .returning();
      await f.database
        .insert(competencyAssessments)
        .values({
          reviewId,
          phase: "reviewer",
          authorEmployeeId: 2,
          submittedAt: i === 4 ? null : submittedAt,
          supersededAt: i === 3 ? approvedAt : null,
          answers: [
            { criterionId: criterion.id, rank: 3, narrative: "EXCLUDED PRIVATE", links: [] },
          ],
          createdByEmployeeId: 1,
        })
        .returning();
    }
    await f.pool.query('UPDATE employees SET "lineManagerId"=3 WHERE id=700');
    const lead = await f.agent("lead"),
      read = async () => (await lead.get("/api/capability/teams/70").expect(200)).body;
    const result = await read();
    expect(result.analytics).toMatchObject({
      scope: "fixed_current_role_benchmarks",
      roleless: { state: "not_configured", headcount: 1 },
    });
    expect(result.analytics.asAt).toBe(result.asAt);
    expect(
      result.analytics.roleCohorts.map((r: { role: { id: number }; headcount: number }) => [
        r.role.id,
        r.headcount,
      ])
    ).toEqual([
      [70, 40],
      [71, 4],
      [72, 2],
    ]);
    const [large, small, unset] = result.analytics.roleCohorts;
    const band = (lower: number) => ({ state: "band", lower, upper: lower + 4, unit: "employees" });
    expect(large).toMatchObject({
      state: "configured",
      benchmarkRevision: 2,
      framework: { id: framework.id, revision: framework.revision },
      criteria: [
        {
          code: "REAL",
          metrics: {
            validated: band(15),
            depth: band(10),
            observedGap: band(5),
            aboveBenchmark: band(5),
            sharedNeeds: band(5),
          },
        },
      ],
    });
    expect(large.quality).toMatchObject({
      denominator: "applicable_person_criterion_pairs",
      includedCriteria: 1,
      applicable: { state: "suppressed", reason: "complementary" },
    });
    expect(large.insights[0]).toMatchObject({
      explanation: "guaranteed_recorded_depth_shortfall",
      scope: { teamId: 70, roleId: 70 },
      benchmarkRevision: 2,
    });
    expect(large.criteria[0].quality.validationYears).toEqual({
      state: "calendar_years",
      years: [2024],
    });
    expect(small.criteria[0].metrics.depth).toEqual({
      state: "suppressed",
      reason: "small_cohort",
    });
    expect(small.insights[0].explanation).toBe("disclosure_protected");
    expect(unset).toMatchObject({
      state: "not_configured",
      framework: null,
      criteria: [],
      insights: [],
    });
    expect(result.coverage).toMatchObject({
      activeEmployees: 47,
      withRole: 46,
      requiredQualificationRecognised: 20,
      roleless: 1,
    });
    expect(JSON.stringify(result.analytics)).not.toMatch(
      /PRIVATE SENTINEL|OLDER PRIVATE|EXCLUDED PRIVATE|reviewId|assessmentId|awardId|employeeId|approvedAt|submittedAt|sortKey|contributors|ratio|percentage/
    );
    let release: () => void = () => {};
    let reached: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let gated = false;
    const queries: string[] = [];
    const timedPool = new Proxy(f.pool, {
      get(pool, key) {
        if (key === "connect")
          return async () => {
            const connection = await pool.connect();
            return new Proxy(connection, {
              get(target, method) {
                if (method === "query")
                  return async (...args: unknown[]) => {
                    const first = args[0],
                      query =
                        typeof first === "string"
                          ? first
                          : first && typeof first === "object" && "text" in first
                            ? String(first.text)
                            : "";
                    if (!gated && query.includes('from "competency_assessments"')) {
                      gated = true;
                      reached();
                      await gate;
                    }
                    return Reflect.apply(target.query, target, args);
                  };
                const value: unknown = Reflect.get(target, method, target);
                return typeof value === "function" ? value.bind(target) : value;
              },
            });
          };
        const value: unknown = Reflect.get(pool, key, pool);
        return typeof value === "function" ? value.bind(pool) : value;
      },
    });
    const timed = request.agent(
      f.app("lead", undefined, {
        database: f.snapshotDatabase(timedPool, (query) => queries.push(query)),
      })
    );
    await timed.post("/api/auth/login").send({ username: "lead", password: "fixture" }).expect(200);
    const pendingRead = timed.get("/api/capability/teams/70").then((r) => r);
    try {
      await Promise.race([
        ready,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Evidence timing gate not reached")), 5000)
        ),
      ]);
      const { rows: awards } = await f.pool.query<RowDataPacket>(
        'SELECT id,version FROM employee_competency_awards WHERE "employeeId"=700'
      );
      await lead
        .post(`/api/capability/awards/${awards[0]!.id}/revoke`)
        .send({
          reason: "Actual concurrent revocation",
          replacementAwardId: null,
          version: awards[0]!.version,
        })
        .expect(200);
      const { rows: reviews } = await f.pool.query<RowDataPacket>(
        'SELECT id,version FROM competency_reviews WHERE "employeeId"=715'
      );
      const finalDraft = (
        await lead
          .put(`/api/capability/reviews/${reviews[0]!.id}/approver`)
          .send({
            version: reviews[0]!.version,
            answers: [
              {
                criterionId: criterion.id,
                rank: 1,
                narrative: "Actual concurrent final lead rating",
                links: [],
              },
            ],
          })
          .expect(200)
      ).body;
      await lead
        .post(`/api/capability/reviews/${reviews[0]!.id}/decision`)
        .send({
          decision: "approve",
          reason: "Actual concurrent below-target approval",
          makePrimary: true,
          version: finalDraft.version,
        })
        .expect(200);
      await admin
        .put("/api/admin/roles/70/analytics-benchmark")
        .send({ frameworkVersionId: incompatible.id, settings: [], version: 2 })
        .expect(200);
    } finally {
      release();
    }
    const frozen = await pendingRead;
    expect(frozen.status).toBe(200);
    expect({ ...frozen.body.analytics, asAt: result.analytics.asAt }).toEqual(result.analytics);
    expect(
      queries.filter((q) => q.startsWith("select ")),
      queries.join("\n")
    ).toHaveLength(22);
    expect(
      frozen.body.matrix.employees.find((p: { id: number }) => p.id === 700).activeCompetencyIds
    ).toEqual([900]);
    expect(
      frozen.body.matrix.employees.find((p: { id: number }) => p.id === 715).activeCompetencyIds
    ).toEqual([]);
    const refreshed = await read();
    expect(refreshed.analytics.roleCohorts[0]).toMatchObject({
      benchmarkRevision: 3,
      framework: { id: incompatible.id },
    });
    expect(
      refreshed.matrix.employees.find((p: { id: number }) => p.id === 700).activeCompetencyIds
    ).toEqual([]);
    expect(
      refreshed.matrix.employees.find((p: { id: number }) => p.id === 715).activeCompetencyIds
    ).toEqual([900]);
    await admin
      .put("/api/admin/roles/70/analytics-benchmark")
      .send({ frameworkVersionId: framework.id, settings: [], version: 3 })
      .expect(200);
    await f.frameworks.retireFramework(framework.id, { version: framework.version }, "lead");
    expect((await read()).analytics.roleCohorts[0]).toMatchObject({
      framework: { id: framework.id, state: "retired" },
      caveats: expect.arrayContaining([
        "Pinned framework is retired; the frozen benchmark has not been automatically advanced.",
      ]),
    });
    await (await f.agent("admin")).get("/api/capability/teams/70").expect(200);
    for (const query of [
      "roleId=70",
      "criterionId=1",
      "employees=700,701",
      "from=2020",
      "teamIds=70,71",
    ])
      await lead.get(`/api/capability/teams/70?${query}`).expect(400);
  }, 30000);
  it("reads current line-manager scope public coverage and workflow in one bounded repeatable snapshot", async () => {
    await f.pool.query("INSERT INTO teams (id,name) VALUES (60,'Snapshot team')");
    const framework = await f.target();
    await f.pool.query(
      'INSERT INTO employees (id,"firstName","lastName","teamId","lineManagerId") VALUES (600,\'Snapshot\',\'Employee\',60,3)'
    );
    await award(600, framework);
    const owned = new URL(url!);
    owned.pathname = `/${f.schemaName}`;
    let committed = false;
    const queries: string[] = [];
    const database = f.snapshotDatabase(f.pool, (query) => {
      queries.push(query);
      if (committed || !query.includes('from "employee_competency_awards"')) return;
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
          await c.query("UPDATE employees SET \\"teamId\\"=NULL WHERE id=600");
          await c.query("UPDATE employee_competency_awards SET \\"revokedAt\\"=CURRENT_TIMESTAMP WHERE \\"employeeId\\"=600");
          await c.query("COMMIT");
        } finally { await c.end(); }
      `,
          owned.toString(),
        ],
        { cwd: process.cwd(), stdio: "pipe", timeout: 10000 }
      );
    });
    const client = request.agent(f.app("lead", undefined, { database }));
    await client
      .post("/api/auth/login")
      .send({ username: "lead", password: "fixture" })
      .expect(200);
    const result = (await client.get("/api/capability/teams/60").expect(200)).body;
    expect(committed).toBe(true);
    expect(result.coverage).toMatchObject({ activeEmployees: 1, roleless: 1 });
    expect(result.matrix.employees).toEqual([
      {
        id: 600,
        firstName: "Snapshot",
        lastName: "Employee",
        role: null,
        activeCompetencyIds: [framework.competencyId],
      },
    ]);
    expect(
      queries.filter((q) => q.startsWith("select ")),
      queries.join("\n")
    ).toHaveLength(22);
    expect(queries.join(" ")).not.toMatch(
      /for update|for share|decisionReason|belowTargetCriterionIds/
    );
    expect(queries.filter((q) => q.includes('from "competency_assessments"'))).toHaveLength(1);
    await client.get("/api/capability/teams/60").expect(404);
    queries.length = 0;
    await client.get("/api/capability/teams/60").expect(404);
    expect(
      queries.filter((q) => q.startsWith("select ")),
      queries.join("\n")
    ).toHaveLength(11);
    for (const username of ["roleless", "disabled"])
      await (await f.agent(username)).get("/api/capability/teams/60").expect(403);
    await f.pool.query("UPDATE employees SET disabled=true WHERE id=3");
    await client.get("/api/capability/teams/60").expect(403);
    await f.pool.query("UPDATE employees SET disabled=false WHERE id=3");
  });
});
