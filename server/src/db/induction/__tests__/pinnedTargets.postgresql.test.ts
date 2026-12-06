import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import * as s from "../../schema.js";

const state = vi.hoisted(() => ({
  database: undefined as
    Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>["database"] | undefined,
}));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
  checkDatabase: async () => true,
}));

const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("induction pinned targets on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>> | undefined;
  afterEach(async () => {
    await f?.cleanup();
    state.database = undefined;
  });

  it("supersedes and restores the pinned Alpha assignment after the catalogue retargets it to Charlie", async () => {
    f = await createRecruitmentPostgresFixture(url!);
    const db = (state.database = f.database);
    const { createApp } = await import("../../../http/app.js");
    const [actor, employee] = await db
      .insert(s.employees)
      .values([
        { namecode: "pin-admin", firstName: "Fixture", lastName: "Admin", securityRole: "admin" },
        { firstName: "Existing", lastName: "Employee" },
      ])
      .returning();
    const [alpha, bravo, charlie] = await db
      .insert(s.teams)
      .values(["Alpha", "Bravo", "Charlie"].map((name) => ({ name, orgUnitId: 1 })))
      .returning();
    const http = request.agent(
      createApp({
        authenticate: (req, _res, next) =>
          req.logIn({ uid: "pin-admin", authorizedByGroupSearch: true }, next),
      })
    );
    await http
      .post("/api/auth/login")
      .send({ username: "pin-admin", password: "fictional" })
      .expect(200);
    const [cohort] = await db
      .insert(s.inductionCohorts)
      .values({
        name: "Fixture cohort",
        createdByEmployeeId: actor.id,
        updatedByEmployeeId: actor.id,
      })
      .returning();
    const { body: run } = await http
      .post("/api/induction/manual")
      .send({ employeeId: employee.id, cohortId: cohort.id })
      .expect(200);
    const path = `/api/induction/${run.id}`;
    async function preview(teamId: number) {
      const placement = { orgUnitId: 1, roleId: null, teamId };
      const { body } = await http.post(`${path}/placement/preview`).send({ placement }).expect(200);
      return { placement, body };
    }
    async function confirm({ placement, body }: Awaited<ReturnType<typeof preview>>) {
      return (
        await http
          .post(`${path}/placement/confirm`)
          .send({ placement, previewToken: body.previewToken })
          .expect(200)
      ).body;
    }
    await confirm(await preview(alpha.id));
    const { body: category } = await http
      .post("/api/admin/induction/categories")
      .send({ name: "Original category", enabled: true, sortOrder: 10 })
      .expect(200);
    const input = {
      title: "Original Alpha briefing",
      description: "Original instructions",
      phase: "pre-induction",
      categoryId: category.id,
      enabled: true,
      targets: { roleIds: [], disciplineIds: [], teamIds: [alpha.id] },
    };
    const { body: template } = await http
      .post("/api/admin/induction/templates")
      .send(input)
      .expect(200);
    const [assigned] = await db
      .select()
      .from(s.inductionTasks)
      .where(eq(s.inductionTasks.inductionId, run.id));
    const snapshot = {
      id: assigned.id,
      templateId: template.id,
      templateVersion: 1,
      categoryVersion: 1,
      categoryName: category.name,
      title: input.title,
      description: input.description,
      phase: input.phase,
      state: "pending",
    };
    await http
      .patch(`/api/admin/induction/templates/${template.id}`)
      .send({
        ...input,
        title: "Charlie briefing",
        phase: "post-induction",
        expectedVersion: 1,
        targets: { ...input.targets, teamIds: [charlie.id] },
      })
      .expect(200);

    const leaving = await preview(bravo.id);
    expect(leaving.body).toMatchObject({ add: [], restore: [], supersede: [snapshot] });
    await confirm(leaving);
    expect(
      await db.select().from(s.inductionTasks).where(eq(s.inductionTasks.inductionId, run.id))
    ).toMatchObject([{ id: assigned.id, state: "pending", superseded: true }]);
    expect((await preview(charlie.id)).body).toMatchObject({ add: [], restore: [], supersede: [] });
    await http
      .patch(`/api/admin/induction/templates/${template.id}`)
      .send({
        ...input,
        enabled: false,
        expectedVersion: 2,
        targets: { ...input.targets, teamIds: [charlie.id] },
      })
      .expect(200);
    await http
      .patch(`/api/admin/induction/categories/${category.id}`)
      .send({ name: "Renamed category", enabled: false, sortOrder: 20, expectedVersion: 1 })
      .expect(200);

    const returning = await preview(alpha.id);
    expect(returning.body).toMatchObject({ add: [], restore: [snapshot], supersede: [] });
    const restored = await confirm(returning);
    expect(restored.tasksByPhase["pre-induction"]).toMatchObject([
      { ...snapshot, superseded: false },
    ]);
    expect(restored.history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: "planning_changed", summary: expect.any(String) }),
      ])
    );
    expect(
      await db.select().from(s.inductionTasks).where(eq(s.inductionTasks.inductionId, run.id))
    ).toMatchObject([
      { id: assigned.id, templateVersion: 1, categoryVersion: 1, superseded: false },
    ]);

    await http
      .put(`${path}/tasks/${assigned.id}/state`)
      .send({ expectedRevision: restored.revision, state: "done" })
      .expect(200);
    const leavingAfterDone = await preview(bravo.id);
    expect(leavingAfterDone.body).toMatchObject({ add: [], restore: [], supersede: [] });
    const completedTask = await confirm(leavingAfterDone);
    expect(completedTask.tasksByPhase["pre-induction"]).toMatchObject([
      { ...snapshot, state: "done", superseded: false },
    ]);
  }, 120000);
});
