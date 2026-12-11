import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";

vi.mock("../../../db/index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("live line-manager full-team authority on PostgreSQL and HTTP", () => {
  let f: Awaited<ReturnType<typeof createReviewFixture>>;
  beforeAll(async () => {
    f = await createReviewFixture(url!);
    await f.pool.query(
      "INSERT INTO teams (id,name) VALUES (80,'Line-managed team'),(81,'Disabled report'),(82,'Indirect report'),(83,'Own membership')"
    );
    await f.pool.query(
      "INSERT INTO employees (id,\"firstName\",\"lastName\",namecode,\"teamId\",\"lineManagerId\",disabled) VALUES (100,'Active','Roleless report','direct',80,2,false),(101,'Disabled','Report','disabled-report',81,2,true),(102,'Indirect','Report','indirect',82,100,false),(103,'Other','Managers report','other-report',80,5,false)"
    );
    await f.pool.query('UPDATE employees SET "teamId"=83 WHERE id=2');
  }, 30000);
  afterAll(async () => f?.cleanup());

  it("retires stale manual roster PUTs with 404 and no audit writes", async () => {
    const admin = await f.agent("admin");
    const snapshot = async () => [
      (await f.pool.query("SELECT * FROM audit_events ORDER BY id")).rows,
    ];
    const before = await snapshot();
    for (const [id, employeeIds] of [
      [80, [2]],
      [80, []],
      ["invalid", [3]],
    ] as const) {
      await admin.put(`/api/capability/appointments/teams/${id}`).send({ employeeIds }).expect(404);
      expect(await snapshot()).toEqual(before);
    }
    expect(f.appointments).not.toHaveProperty("replaceTeamLeads");
    await (
      await f.agent("reviewer")
    )
      .put("/api/capability/appointments/teams/80")
      .send({ employeeIds: [2] })
      .expect(404);
    expect(await snapshot()).toEqual(before);
  });

  it("grants full direct and indirect teams through roleless connectors without shrinking the other-manager cohort", async () => {
    const manager = await f.agent("reviewer");
    expect((await manager.get("/api/capability/context").expect(200)).body.teamIds).toEqual([
      80, 82,
    ]);
    expect((await manager.get("/api/capability/teams").expect(200)).body).toEqual([
      { id: 80, name: "Line-managed team" },
      { id: 82, name: "Indirect report" },
    ]);
    const team = (await manager.get("/api/capability/teams/80").expect(200)).body;
    expect(team.matrix.employees.map((p: { id: number }) => p.id)).toEqual([100, 103]);
    expect(team.coverage).toEqual({
      activeEmployees: 2,
      withRole: 0,
      roleless: 2,
      requiredQualificationRecognised: 0,
      requiredQualificationNotRecorded: 0,
    });
    expect(team.workflow.reviews.total).toEqual({ state: "suppressed", reason: "small_cohort" });
    for (const id of [81, 83]) await manager.get(`/api/capability/teams/${id}`).expect(404);
    expect(
      (await manager.get("/api/capability/teams/82").expect(200)).body.matrix.employees.map(
        (p: { id: number }) => p.id
      )
    ).toEqual([102]);
    for (const username of ["lead", "manager"]) {
      const client = await f.agent(username);
      expect((await client.get("/api/capability/context").expect(200)).body.teamIds).toEqual([]);
      expect((await client.get("/api/capability/teams").expect(200)).body).toEqual([]);
      await client.get("/api/capability/teams/80").expect(404);
    }
    const administrator = await f.agent("admin");
    expect((await administrator.get("/api/capability/context").expect(200)).body.teamIds).toEqual([
      80, 81, 82, 83,
    ]);
    expect(
      (await administrator.get("/api/capability/teams/80").expect(200)).body.matrix.employees.map(
        (p: { id: number }) => p.id
      )
    ).toEqual([100, 103]);
    const config = (await (await f.agent("admin")).get("/api/capability/appointments").expect(200))
      .body;
    expect(config.teamLeads).toEqual([
      { teamId: 80, employeeId: 2 },
      { teamId: 80, employeeId: 5 },
    ]);
    const { rows: legacy } = await f.pool.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'capability_team_leads'"
    );
    expect(legacy).toEqual([]);
  });

  it("revokes live context team lists and reads after the last direct report is disabled moved reassigned or unteamed", async () => {
    const manager = await f.agent("reviewer"),
      editor = await f.agent("admin");
    const edit = async (teamId: number | null, lineManagerId = 2) =>
      editor
        .patch("/api/employees/100")
        .send({
          firstName: "Active",
          lastName: "Roleless report",
          namecode: "direct",
          teamId,
          roleId: null,
          locationId: null,
          lineManagerId,
        })
        .expect(200);
    const scope = async (ids: number[]) => {
      expect((await manager.get("/api/capability/context").expect(200)).body.teamIds).toEqual(ids);
      expect(
        (await manager.get("/api/capability/teams").expect(200)).body.map(
          (team: { id: number }) => team.id
        )
      ).toEqual(ids);
      await manager.get("/api/capability/teams/80").expect(ids.includes(80) ? 200 : 404);
    };
    await scope([80, 82]);
    await editor.patch("/api/employees/100/disabled").send({ disabled: true }).expect(200);
    await scope([82]);
    await editor.patch("/api/employees/100/disabled").send({ disabled: false }).expect(200);
    await scope([80, 82]);
    await edit(81);
    await scope([81, 82]);
    await edit(80);
    await scope([80, 82]);
    await edit(80, 5);
    await scope([]);
    await edit(80);
    await scope([80, 82]);
    await edit(null);
    await scope([82]);
    await edit(80);
    await scope([80, 82]);
  });

  it("rechecks a disabled or app-disabled actual manager rather than trusting their authenticated session", async () => {
    const manager = await f.agent("reviewer"),
      editor = await f.agent("admin");
    for (const [path, denied, restored] of [
      ["disabled", { disabled: true }, { disabled: false }],
      [
        "security-role",
        { securityRole: null, expected: { securityRole: "user", specialistAssignments: [] } },
        { securityRole: "user", expected: { securityRole: null, specialistAssignments: [] } },
      ],
    ] as const) {
      await editor.patch(`/api/employees/2/${path}`).send(denied).expect(200);
      for (const suffix of ["context", "teams", "teams/80"])
        await manager.get(`/api/capability/${suffix}`).expect(403);
      const config = (await editor.get("/api/capability/appointments").expect(200)).body;
      expect(config.teamLeads).not.toContainEqual({ teamId: 80, employeeId: 2 });
      await editor.patch(`/api/employees/2/${path}`).send(restored).expect(200);
      await manager.get("/api/capability/teams/80").expect(200);
    }
  });

  it("keeps private review drafts and pinned reviewers independent of current line-managed team access", async () => {
    const review = await f.selfSubmitted();
    const reviewer = await f.agent("reviewer"),
      editor = await f.agent("admin"),
      current = await f.agent("manager");
    const path = `/api/capability/reviews/${review.id}`;
    await reviewer
      .put(`${path}/reviewer`)
      .send({ version: review.version, answers: f.answers(1, "PINNED_REVIEWER_PRIVATE_DRAFT") })
      .expect(200);
    const before = (await f.pool.query("SELECT * FROM competency_reviews WHERE id=$1", [review.id]))
      .rows;
    await editor
      .patch("/api/employees/1")
      .send({
        firstName: "Synthetic",
        lastName: "Subject",
        namecode: "subject",
        teamId: 80,
        roleId: null,
        locationId: null,
        lineManagerId: 6,
      })
      .expect(200);
    expect(
      (await f.pool.query("SELECT * FROM competency_reviews WHERE id=$1", [review.id])).rows
    ).toEqual(before);
    const team = (await current.get("/api/capability/teams/80").expect(200)).body;
    expect(team.matrix.employees.map((p: { id: number }) => p.id)).toEqual([1, 100, 103]);
    expect(JSON.stringify(team)).not.toMatch(
      /PINNED_REVIEWER_PRIVATE_DRAFT|"(?:answers|narrative|assessmentId|reviewId)"\s*:/
    );
    await current.get(path).expect(404);
    await current.get(`${path}/actions`).expect(404);
    const pinned = (await reviewer.get(path).expect(200)).body;
    expect(pinned.reviewerEmployeeId).toBe(2);
    expect(JSON.stringify(pinned)).toContain("PINNED_REVIEWER_PRIVATE_DRAFT");
    expect(
      JSON.stringify((await (await f.agent("subject")).get(path).expect(200)).body)
    ).not.toContain("PINNED_REVIEWER_PRIVATE_DRAFT");
  });
});
