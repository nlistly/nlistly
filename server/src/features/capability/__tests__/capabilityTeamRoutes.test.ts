import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
import {
  capabilityDevelopmentActions,
  competencyReviews,
  employeeCompetencyAwards,
  employees,
} from "../../../db/schema.js";
import {
  protectCountPartition,
  type DevelopmentActionState,
  type ReviewState,
} from "@nlistly/shared";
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
    expect(Object.keys(result).sort()).toEqual(["asAt", "coverage", "matrix", "team", "workflow"]);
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
    ).toHaveLength(18);
    expect(queries.join(" ")).not.toMatch(
      /for update|for share|decisionReason|belowTargetCriterionIds/
    );
    expect(queries.join(" ")).not.toMatch(
      /competency_assessments|historical_capability|role_capability_settings|capability_criteria/
    );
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

describe("protected workflow counts", () => {
  it("suppresses private cells and complementary totals after fixed cohort selection", () => {
    const hidden = (reason: string) => ({ state: "suppressed", reason });
    for (const cohort of [0, 4])
      expect(
        protectCountPartition(cohort, { a: { count: 0, contributors: 0 } }, "reviews")
      ).toEqual({
        a: hidden("small_cohort"),
      });
    for (const cohort of [5, 9, 10, 15])
      for (const contributors of [0, 1, 4]) {
        const result = protectCountPartition(
          cohort,
          { a: { count: 50, contributors }, b: { count: 7, contributors: 5 } },
          "actions"
        );
        expect(result).toEqual({ a: hidden("small_cell"), b: hidden("small_cell") });
        expect(JSON.stringify(result)).not.toMatch(/count|lower|upper|ratio|contributors/);
      }
    for (const cohort of [5, 9, 10])
      expect(
        protectCountPartition(
          cohort,
          { a: { count: 50, contributors: cohort }, b: { count: 5, contributors: 5 } },
          "reviews"
        )
      ).toEqual({ a: hidden("complementary"), b: hidden("complementary") });
    expect(
      protectCountPartition(
        10,
        { a: { count: 9, contributors: 5 }, b: { count: 10, contributors: 5 } },
        "actions"
      )
    ).toEqual({
      a: { state: "band", lower: 5, upper: 9, unit: "actions" },
      b: { state: "band", lower: 10, upper: 14, unit: "actions" },
    });
    expect(
      protectCountPartition(
        100,
        { a: { count: 5, contributors: 1 }, b: { count: 30, contributors: 6 } },
        "actions"
      )
    ).toEqual({ a: hidden("small_cell"), b: hidden("small_cell") });
  });
});
