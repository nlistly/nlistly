import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { createApp } from "../../../http/app.js";
import { recordInductionCreation } from "../creationNotifications.js";
import { listInductionWork } from "../notificationTasks.js";
import { pushDeliveries, pushSubscriptions } from "../../pushSchema.js";
import { inductionPushActivations, inductionPushReceipts } from "../../inductionPushSchema.js";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import * as s from "../../schema.js";

const state = vi.hoisted(() => ({ database: undefined as unknown }));
// Run the real producer except for the deliberate rollback injection.
vi.mock("../creationNotifications.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../creationNotifications.js")>();
  return { recordInductionCreation: vi.fn(original.recordInductionCreation) };
});
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
  checkDatabase: async () => true,
}));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("induction HTTP/store on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let employeeId: number;
  let cohortId: number;
  let actorId: number;
  beforeEach(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    state.database = f.database;
    const [actor, employee] = await f.database
      .insert(s.employees)
      .values([
        { namecode: "ind-admin", firstName: "Induction", lastName: "Admin", securityRole: "admin" },
        { firstName: "Existing", lastName: "Employee" },
      ])
      .returning();
    actorId = actor.id;
    employeeId = employee.id;
    const [cohort] = await f.database
      .insert(s.inductionCohorts)
      .values({
        name: "December",
        plannedInductionStartDate: "2026-12-09",
        createdByEmployeeId: actor.id,
        updatedByEmployeeId: actor.id,
      })
      .returning();
    cohortId = cohort.id;
  }, 120000);
  afterEach(async () => f?.cleanup());
  async function agent(username = "ind-admin") {
    const http = request.agent(
      createApp({
        authenticate: (req, _res, next) =>
          req.logIn({ uid: username, authorizedByGroupSearch: true }, next),
      })
    );
    await http.post("/api/auth/login").send({ username, password: "fictional" }).expect(200);
    return http;
  }
  async function enrol(http: Awaited<ReturnType<typeof agent>>) {
    return (await http.post("/api/induction/manual").send({ employeeId, cohortId }).expect(200))
      .body;
  }
  it("counts members separately for an empty cohort alongside a populated cohort", async () => {
    const http = await agent();
    await enrol(http);
    const empty = (
      await http
        .post("/api/admin/induction/cohorts")
        .send({ name: "Empty", plannedInductionStartDate: null })
        .expect(200)
    ).body;
    const list = (await http.get("/api/induction/cohorts").expect(200)).body;
    expect(list.items).toContainEqual(
      expect.objectContaining({ id: empty.id, scopedMemberCount: 0 })
    );
    expect(list.items).toContainEqual(
      expect.objectContaining({ id: cohortId, scopedMemberCount: 1 })
    );
  });
  it("deletes only an empty cohort at its current revision", async () => {
    const http = await agent();
    const path = `/api/admin/induction/cohorts/${cohortId}`;
    const run = await enrol(http);
    const remove = (expectedRevision: number) => http.delete(path).send({ expectedRevision });
    await remove(1).expect(409);
    await http
      .put(`/api/induction/${run.id}/cohort`)
      .send({ expectedRevision: run.revision, cohortId: null })
      .expect(200);
    await remove(2).expect(409);
    await remove(1).expect(200, { id: cohortId });
    expect(await f.database.select().from(s.inductionCohorts)).toHaveLength(0);
    expect(await f.database.select().from(s.inductions)).toHaveLength(1);
  });
  async function addUniversalTask(http: Awaited<ReturnType<typeof agent>>) {
    const category = (
      await http
        .post("/api/admin/induction/categories")
        .send({ name: "Day one", enabled: true, sortOrder: 10 })
        .expect(200)
    ).body;
    const input = {
      title: "Read briefing",
      description: null,
      phase: "pre-induction",
      categoryId: category.id,
      enabled: true,
      targets: { roleIds: [], disciplineIds: [], teamIds: [] },
    };
    const template = (await http.post("/api/admin/induction/templates").send(input).expect(200))
      .body;
    return { input, template };
  }
  it("selects an existing roleless employee and rejects duplicate open enrolment", async () => {
    const http = await agent();
    const picker = await http.get("/api/induction/manual/employee-options?q=Existing").expect(200);
    expect(picker.body).toMatchObject({ total: 1, items: [{ id: employeeId, role: null }] });
    const body = { employeeId, cohortId };
    const created = await http.post("/api/induction/manual").send(body).expect(200);
    expect(created.body).toMatchObject({
      source: { kind: "manual", employeeId },
      activePhase: "pre-induction",
      dates: { plannedInductionStartDate: "2026-12-09", plannedEmploymentStartDate: null },
    });
    await http.post("/api/induction/manual").send(body).expect(409);
    const [destination] = await f.database
      .insert(s.orgUnits)
      .values({ name: "Employee transfer" })
      .returning();
    await f.database
      .update(s.employees)
      .set({ lastName: "Renamed", orgUnitId: destination.id })
      .where(eq(s.employees.id, employeeId));
    const list = await http
      .get(`/api/induction?cohortId=${cohortId}&q=Renamed&source=manual`)
      .expect(200);
    expect(list.body).toMatchObject({
      total: 1,
      items: [{ id: created.body.id, starterName: "Existing Renamed", orgUnit: { id: 1 } }],
    });
    await http.get(`/api/induction/${created.body.id}`).expect(200);
    expect(await f.database.select().from(s.inductions)).toHaveLength(1);
    expect(await f.database.select().from(s.rarApplicants)).toHaveLength(0);
    expect(actorId).toBeGreaterThan(0);
  });
  it("adds versioned checklist snapshots to existing open runs without rewriting an assigned task", async () => {
    const http = await agent();
    const run = await enrol(http);
    const { input, template } = await addUniversalTask(http);
    await http
      .patch(`/api/admin/induction/templates/${template.id}`)
      .send({
        ...input,
        title: "New wording",
        phase: "post-induction",
        expectedVersion: template.version,
      })
      .expect(200);
    const detail = (await http.get(`/api/induction/${run.id}`).expect(200)).body;
    expect(detail.tasksByPhase["pre-induction"]).toMatchObject([
      { title: "Read briefing", templateVersion: 1, state: "pending" },
    ]);
    expect(detail.tasksByPhase["post-induction"]).toEqual([]);
    const settings = (await http.get("/api/admin/induction/settings").expect(200)).body;
    expect(settings.templates).toMatchObject([{ title: "New wording", version: 2 }]);
  });
  it("reconciles reviewed placement, freezes closure dates and invalidates old work episodes", async () => {
    const http = await agent();
    const run = await enrol(http);
    await addUniversalTask(http);
    const path = `/api/induction/${run.id}`;
    let d = (await http.get(path).expect(200)).body;
    const [team] = await f.database
      .insert(s.teams)
      .values({ name: "Induction crew", orgUnitId: 1 })
      .returning();
    const placement = {
      orgUnitId: 1,
      roleId: null,
      teamId: team.id,
      plannedEmploymentStartDate: "2027-01-03",
    };
    const preview = (await http.post(`${path}/placement/preview`).send({ placement }).expect(200))
      .body;
    d = (
      await http
        .patch(`${path}/dates`)
        .send({ expectedRevision: d.revision, plannedEmploymentStartDate: "2026-12-31" })
        .expect(200)
    ).body;
    await http
      .post(`${path}/placement/confirm`)
      .send({ placement, previewToken: preview.previewToken })
      .expect(409);
    const fresh = (await http.post(`${path}/placement/preview`).send({ placement }).expect(200))
      .body;
    d = (
      await http
        .post(`${path}/placement/confirm`)
        .send({ placement, previewToken: fresh.previewToken })
        .expect(200)
    ).body;
    expect(d.team.id).toBe(team.id);
    expect(d.dates.plannedEmploymentStartDate).toBe(placement.plannedEmploymentStartDate);
    await http.post(`${path}/complete`).send({ expectedRevision: d.revision }).expect(409);
    d = (
      await http
        .post(`${path}/phase`)
        .send({ expectedRevision: d.revision, to: "in-induction" })
        .expect(200)
    ).body;
    d = (
      await http
        .post(`${path}/phase`)
        .send({ expectedRevision: d.revision, to: "post-induction" })
        .expect(200)
    ).body;
    await http
      .post(`${path}/complete`)
      .send({ expectedRevision: d.revision, emptyChecklistReason: "not a waiver" })
      .expect(409);
    await http
      .post(`${path}/phase`)
      .send({ expectedRevision: d.revision, to: "pre-induction" })
      .expect(400);
    const task = d.tasksByPhase["pre-induction"][0];
    await http
      .put(`${path}/tasks/${task.id}/state`)
      .send({ expectedRevision: d.revision, state: "not_applicable" })
      .expect(400);
    d = (
      await http
        .put(`${path}/tasks/${task.id}/state`)
        .send({ expectedRevision: d.revision, state: "done" })
        .expect(200)
    ).body;
    expect((await f.database.select().from(s.inductions))[0].workRevision).toBe(2);
    d = (
      await http
        .put(`${path}/tasks/${task.id}/state`)
        .send({ expectedRevision: d.revision, state: "pending" })
        .expect(200)
    ).body;
    expect((await f.database.select().from(s.inductions))[0].workRevision).toBe(2);
    d = (
      await http
        .put(`${path}/tasks/${task.id}/state`)
        .send({ expectedRevision: d.revision, state: "done" })
        .expect(200)
    ).body;
    d = (await http.post(`${path}/complete`).send({ expectedRevision: d.revision }).expect(200))
      .body;
    expect(d.dates).toMatchObject({
      plannedInductionStartDate: "2026-12-09",
    });
    expect((await f.database.select().from(s.inductions))[0].workRevision).toBe(4);
    await http
      .patch(`/api/admin/induction/cohorts/${cohortId}`)
      .send({ name: "December", plannedInductionStartDate: "2026-12-12", expectedRevision: 1 })
      .expect(200);
    expect((await http.get(path).expect(200)).body.dates.plannedInductionStartDate).toBe(
      "2026-12-12"
    );
    const reopen = (await http.post(`${path}/reopen/preview`).send({}).expect(200)).body;
    expect(reopen.dates.plannedInductionStartDate).toBe("2026-12-12");
    d = (
      await http
        .post(`${path}/reopen/confirm`)
        .send({ previewToken: reopen.previewToken, reason: "Updated plan" })
        .expect(200)
    ).body;
    expect(d).toMatchObject({
      lifecycle: "open",
      activePhase: "post-induction",
      dates: { plannedInductionStartDate: "2026-12-12" },
    });
    expect(d.tasksByPhase["pre-induction"][0].state).toBe("done");
    expect(
      d.history.find((event: { action: string }) => event.action === "reopened").summary
    ).toContain("Updated plan");
  });
  it("keeps note ownership and timestamp CAS even after cancellation", async () => {
    const http = await agent();
    const run = await enrol(http);
    const path = `/api/induction/${run.id}`;
    await f.database.insert(s.employees).values({
      namecode: "ind-admin-2",
      firstName: "Second",
      lastName: "Admin",
      securityRole: "admin",
    });
    const other = await agent("ind-admin-2");
    const d = (await http.get(path).expect(200)).body;
    await http
      .post(`${path}/cancel`)
      .send({ expectedRevision: d.revision, reason: "Deferred" })
      .expect(200);
    const note = (await http.post(`${path}/notes`).send({ body: "Initial note" }).expect(200)).body
      .notes[0];
    const notePath = `${path}/notes/${note.id}`;
    await other
      .patch(notePath)
      .send({ body: "Cannot override", expectedEditedAt: null })
      .expect(403);
    const changed = (
      await http.patch(notePath).send({ body: "Updated note", expectedEditedAt: null }).expect(200)
    ).body.notes[0];
    await http.delete(notePath).send({ expectedEditedAt: null }).expect(409);
    const deleted = (
      await http.delete(notePath).send({ expectedEditedAt: changed.editedAt }).expect(200)
    ).body;
    expect(deleted.notes).toEqual([]);
    expect(JSON.stringify(deleted.history)).not.toContain("Updated note");
    expect((await f.database.select().from(s.inductionNotes))[0]).toMatchObject({
      body: null,
      employeeId: actorId,
    });
    expect(
      (await f.database.select().from(s.auditEvents)).find((e) => e.action === "note_deleted")
        ?.details
    ).toMatchObject({ previousBody: "Updated note" });
  });
  it("persists email opt-out only for the authenticated employee", async () => {
    const http = await agent();
    const path = "/api/induction/preferences/email";
    expect((await http.get(path).expect(200)).body).toEqual({ enabled: true });
    await http.put(path).set("Sec-Fetch-Site", "cross-site").send({ enabled: false }).expect(403);
    await http.put(path).send({ enabled: false, employeeId }).expect(400);
    expect((await http.put(path).send({ enabled: false }).expect(200)).body).toEqual({
      enabled: false,
    });
    expect((await http.get(path).expect(200)).body).toEqual({ enabled: false });
    expect((await f.database.select().from(s.inductionEmailPreferences))[0]).toMatchObject({
      employeeId: actorId,
      enabled: false,
    });
  });
  it("scopes mixed cohorts, direct reads and the employee picker before pagination", async () => {
    const db = f.database;
    const [otherUnit] = await db
      .insert(s.orgUnits)
      .values({ name: "Separate department" })
      .returning();
    const [coordinator, otherEmployee] = await db
      .insert(s.employees)
      .values([
        {
          namecode: "ind-coordinator",
          firstName: "Scoped",
          lastName: "Coordinator",
          orgUnitId: otherUnit.id,
          securityRole: "induction",
        },
        { firstName: "Hidden", lastName: "Starter", orgUnitId: otherUnit.id },
      ])
      .returning();
    await db
      .insert(s.employeeOrgScopeGrants)
      .values({ employeeId: coordinator.id, orgUnitId: 1, includeDescendants: false });
    const admin = await agent();
    const visible = await enrol(admin);
    const hidden = (
      await admin
        .post("/api/induction/manual")
        .send({ employeeId: otherEmployee.id, cohortId })
        .expect(200)
    ).body;
    const http = await agent("ind-coordinator");
    expect(
      (await http.get("/api/induction/cohorts?q=DECEM&limit=1").expect(200)).body
    ).toMatchObject({
      total: 1,
      items: [{ id: cohortId, scopedMemberCount: 1 }],
    });
    expect(
      (await http.get(`/api/induction/cohorts/${cohortId}/members?limit=1`).expect(200)).body
    ).toMatchObject({ total: 1, items: [{ id: visible.id }] });
    expect(
      (await http.get("/api/induction/manual/employee-options?q=Hidden").expect(200)).body
    ).toEqual({ total: 0, items: [] });
    await http.get(`/api/induction/${hidden.id}`).expect(404);
    await http
      .post("/api/induction/manual")
      .send({ employeeId: otherEmployee.id, cohortId })
      .expect(404);
    await http.get("/api/admin/induction/settings").expect(403);
    await http
      .post(`/api/induction/${visible.id}/placement/preview`)
      .send({ placement: { orgUnitId: otherUnit.id, roleId: null, teamId: null } })
      .expect(403);
    await http.post(`/api/induction/${visible.id}/reopen/preview`).send({}).expect(403);
  });
  it("serializes concurrent manual enrolment and allows a new enrolment after closure", async () => {
    const http = await agent();
    const path = "/api/induction/manual";
    const a = { employeeId, cohortId };

    const [r1, r2] = await Promise.all([http.post(path).send(a), http.post(path).send(a)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const run = (r1.status === 200 ? r1 : r2).body;
    await http
      .post(`/api/induction/${run.id}/cancel`)
      .send({ expectedRevision: run.revision, reason: "Later cohort" })
      .expect(200);
    const next = await enrol(http);
    expect(next.id).not.toBe(run.id);
    await http.post(`/api/induction/${run.id}/reopen/preview`).send({}).expect(409);
  });
  it("rechecks a coordinator's grant after waiting on the organisation lock", async () => {
    const [coordinator] = await f.database
      .insert(s.employees)
      .values({
        namecode: "ind-lock-coordinator",
        firstName: "Scoped",
        lastName: "Operator",
        securityRole: "induction",
      })
      .returning();
    await f.database
      .insert(s.employeeOrgScopeGrants)
      .values({ employeeId: coordinator.id, orgUnitId: 1, includeDescendants: false });
    const http = await agent("ind-lock-coordinator");
    const lock = await f.pool.connect();
    const pending = { request: undefined as Promise<request.Response> | undefined };
    try {
      await lock.query("BEGIN");
      await lock.query("SELECT id FROM organisation_control WHERE id=1 FOR UPDATE");
      pending.request = http
        .post("/api/induction/manual")
        .send({ employeeId, cohortId })
        .then((response) => response);
      let observed = false;
      for (let n = 0; n < 100; n++) {
        const { rows } = await f.pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%organisation_control%' LIMIT 1"
        );
        if (rows.length) {
          observed = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(observed).toBe(true);
      await lock.query('DELETE FROM employee_org_scope_grants WHERE "employeeId"=$1', [
        coordinator.id,
      ]);
      await lock.query("COMMIT");
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
    expect((await pending.request)?.status).toBe(404);
    expect(await f.database.select().from(s.inductions)).toEqual([]);
  });
  it("supersedes and restores a targeted task without creating a new assignment or work episode reference", async () => {
    const http = await agent();
    const db = f.database;
    const [alpha, beta] = await db
      .insert(s.teams)
      .values([
        { name: "Alpha", orgUnitId: 1 },
        { name: "Beta", orgUnitId: 1 },
      ])
      .returning();
    const run = await enrol(http);
    const path = `/api/induction/${run.id}`;
    const category = (
      await http
        .post("/api/admin/induction/categories")
        .send({ name: "Targeted work", sortOrder: 0, enabled: true })
        .expect(200)
    ).body;
    await http
      .post("/api/admin/induction/templates")
      .send({
        title: "Alpha-only work",
        description: null,
        phase: "post-induction",
        categoryId: category.id,
        enabled: true,
        targets: { roleIds: [], disciplineIds: [], teamIds: [alpha.id] },
      })
      .expect(200);
    async function move(teamId: number) {
      const placement = { orgUnitId: 1, roleId: null, teamId };
      const preview = (await http.post(`${path}/placement/preview`).send({ placement }).expect(200))
        .body;
      const detail = (
        await http
          .post(`${path}/placement/confirm`)
          .send({ placement, previewToken: preview.previewToken })
          .expect(200)
      ).body;
      return { preview, detail };
    }
    expect((await http.get(path).expect(200)).body.progress.pending).toBe(0);
    const initial = await move(alpha.id);
    expect(initial.preview.add).toHaveLength(1);
    const taskId = initial.detail.tasksByPhase["post-induction"][0].id;
    const moved = await move(beta.id);
    expect(moved.preview.supersede).toMatchObject([{ id: taskId }]);
    expect(moved.detail.progress.pending).toBe(0);
    const returned = await move(alpha.id);
    expect(returned.preview.restore).toMatchObject([{ id: taskId }]);
    expect(returned.preview.add).toEqual([]);
    expect(returned.detail.tasksByPhase["post-induction"]).toMatchObject([
      { id: taskId, state: "pending", superseded: false },
    ]);
    expect((await db.select().from(s.inductions))[0].workRevision).toBe(2);
  });
  it("requires explicit sign-off on an empty checklist and clears a detached cohort date", async () => {
    const http = await agent();
    const db = f.database;
    const [team] = await db
      .insert(s.teams)
      .values({ name: "Empty sign-off", orgUnitId: 1 })
      .returning();
    await db.update(s.employees).set({ teamId: team.id }).where(eq(s.employees.id, employeeId));
    let run = await enrol(http);
    const path = `/api/induction/${run.id}`;
    run = (
      await http
        .put(`${path}/cohort`)
        .send({ expectedRevision: run.revision, cohortId: null })
        .expect(200)
    ).body;
    expect(run.dates).toMatchObject({
      plannedEmploymentStartDate: null,
      plannedInductionStartDate: null,
      inductionDateSource: "unset",
    });
    run = (
      await http
        .put(`${path}/cohort`)
        .send({ expectedRevision: run.revision, cohortId })
        .expect(200)
    ).body;
    for (const to of ["in-induction", "post-induction"]) {
      run = (
        await http.post(`${path}/phase`).send({ expectedRevision: run.revision, to }).expect(200)
      ).body;
    }
    expect(run.capabilities.requiresEmptyChecklistReason).toBe(true);
    await http.post(`${path}/complete`).send({ expectedRevision: run.revision }).expect(400);
    expect(
      (
        await http
          .post(`${path}/complete`)
          .send({ expectedRevision: run.revision, emptyChecklistReason: "No applicable work" })
          .expect(200)
      ).body.lifecycle
    ).toBe("completed");
    expect((await db.select().from(s.inductions))[0].closeReason).toBe("No applicable work");
  });
  it("captures one durable creation reference and never emits another when resolved work returns", async () => {
    const db = f.database;
    const http = await agent();
    await addUniversalTask(http);
    const [subscription] = await db
      .insert(pushSubscriptions)
      .values({
        employeeId: actorId,
        endpoint: "https://example.test/synthetic",
        endpointHash: "a".repeat(64),
        sessionHash: "b".repeat(64),
        p256dh: "synthetic",
        auth: "synthetic",
        events: ["induction_work"],
        expiresAt: new Date("2099-01-01T00:00:00Z"),
      })
      .returning();
    const [activation] = await db
      .insert(inductionPushActivations)
      .values({ subscriptionId: subscription.id, revision: subscription.revision })
      .returning();
    const input = { employeeId, cohortId };
    let run = (await http.post("/api/induction/manual").send(input).expect(200)).body;
    await http.post("/api/induction/manual").send(input).expect(409);
    const path = `/api/induction/${run.id}/tasks/${run.tasksByPhase["pre-induction"][0].id}/state`;
    const homeItems = "/api/home-actions/induction-work/items";
    expect((await http.get(homeItems).expect(200)).body).toEqual({
      kind: "induction",
      items: [
        {
          id: run.id,
          starterName: "Existing Employee",
          plannedEmploymentStartDate: null,
          plannedInductionStartDate: "2026-12-09",
          pendingCount: 1,
          taskTitles: ["Read briefing"],
        },
      ],
    });
    const original = `${run.id}:1:${activation.activationId}`;
    expect(await db.select().from(inductionPushReceipts)).toMatchObject([
      { inductionId: run.id, subscriptionId: subscription.id },
    ]);
    expect(await db.select().from(pushDeliveries)).toMatchObject([
      { eventType: "induction_work", taskKey: original },
    ]);
    run = (await http.put(path).send({ expectedRevision: run.revision, state: "done" }).expect(200))
      .body;
    expect((await http.get(homeItems).expect(200)).body.items).toEqual([]);
    expect(await listInductionWork(db, actorId, run.id)).toEqual([]);
    await http.put(path).send({ expectedRevision: run.revision, state: "pending" }).expect(200);
    expect(await listInductionWork(db, actorId, run.id)).toEqual([{ id: run.id, workRevision: 2 }]);
    expect(await db.select().from(pushDeliveries)).toMatchObject([
      { eventType: "induction_work", taskKey: original },
    ]);
  });
  it("creates one run per accepted application and rolls back the entire outcome when creation intent fails", async () => {
    const db = f.database;
    const [recruiter] = await db
      .insert(s.employees)
      .values({
        namecode: "ind-recruiter",
        firstName: "Recruitment",
        lastName: "Operator",
        securityRole: "recruiter",
      })
      .returning();
    const [band] = await db.insert(s.payBands).values({ name: "Intake band" }).returning();
    const [discipline] = await db
      .insert(s.disciplines)
      .values({ name: "Intake discipline" })
      .returning();
    const [competency] = await db
      .insert(s.competencies)
      .values({ name: "Intake competency", disciplineId: discipline.id })
      .returning();
    const [role] = await db
      .insert(s.roles)
      .values({
        name: "Intake role",
        title: "Intake role",
        payBandId: band.id,
        competencyId: competency.id,
      })
      .returning();
    const [location] = await db.insert(s.locations).values({ name: "Intake site" }).returning();
    const [status] = await db
      .insert(s.rarStatuses)
      .values({ name: "Intake status", stage: "in_progress", sortOrder: 1 })
      .returning();
    const [profile] = await db
      .insert(s.applicantProfiles)
      .values({ firstName: "Explicit", lastName: "Profile", employeeId })
      .returning();
    const [offer] = await db
      .select()
      .from(s.workflowStates)
      .where(eq(s.workflowStates.name, "Offer"));
    async function application(applicationId: number) {
      const [rar] = await db
        .insert(s.rars)
        .values({
          link: "Intake",
          roleId: role.id,
          locationId: location.id,
          statusId: status.id,
          quantity: 1,
          orgUnitId: 1,
          createdByEmployeeId: actorId,
          hiringManagerEmployeeId: actorId,
        })
        .returning();
      await db.insert(s.rarRecruiters).values({ rarId: rar.id, employeeId: recruiter.id });
      const [app] = await db
        .insert(s.rarApplicants)
        .values({
          id: applicationId,
          rarId: rar.id,
          applicantProfileId: profile.id,
          workflowStateId: offer.id,
        })
        .returning();
      return app;
    }
    const first = await application(101),
      second = await application(102);
    const http = await agent("ind-recruiter");
    const startDate = "2024-02-29";
    const accept = (id: number, requestId = randomUUID(), date: string | null = startDate) =>
      http.post(`/api/applicants/${id}/offer/events`).send({
        kind: "accepted",
        body: "",
        requestId,
        ...(date === null ? {} : { plannedEmploymentStartDate: date }),
      });
    const rows = (id: number) =>
      db.select().from(s.inductions).where(eq(s.inductions.sourceApplicationId, id));
    await http.get("/api/induction").expect(403);
    const req = randomUUID();
    await accept(first.id, req, null).expect(400);
    await accept(first.id, req, "2025-02-29").expect(400);
    await accept(first.id, req).expect(201);
    await accept(first.id, req).expect(201);
    expect(await rows(first.id)).toMatchObject([
      {
        sourceApplicationId: first.id,
        roleId: role.id,
        sourceEmployeeId: null,
        plannedEmploymentStartDate: startDate,
        cohortId: null,
      },
    ]);
    vi.mocked(recordInductionCreation).mockRejectedValueOnce(new Error("synthetic intent failure"));
    const secondRequest = randomUUID();
    await accept(second.id, secondRequest).expect(500);
    expect(await rows(second.id)).toEqual([]);
    expect(
      (await db.select().from(s.rarApplicants).where(eq(s.rarApplicants.id, second.id)))[0]
        .workflowStateId
    ).toBe(offer.id);
    expect(
      await db.select().from(s.offerEvents).where(eq(s.offerEvents.rarApplicantId, second.id))
    ).toEqual([]);
    await accept(second.id, secondRequest).expect(201);
    expect(await rows(second.id)).toHaveLength(1);
    const admin = await agent();
    const [{ id: runId, orgUnitId: intakeDepartment }] = await rows(first.id);
    const linked = await admin.get(`/api/induction/${runId}`).expect(200);
    expect(linked.body).toMatchObject({
      starterName: "Explicit Profile",
      discipline: { id: discipline.id },
      dates: { plannedEmploymentStartDate: startDate, plannedInductionStartDate: null },
    });
    const revisedDate = "2024-03-01";
    await admin
      .patch(`/api/induction/${runId}/dates`)
      .send({ expectedRevision: linked.body.revision, plannedEmploymentStartDate: revisedDate })
      .expect(200);
    await accept(first.id, req).expect(201);
    const conflict = await accept(first.id, req, revisedDate).expect(409);
    expect(conflict.body).toMatchObject({ code: "offer_retry_conflict" });
    expect(await rows(first.id)).toMatchObject([
      { id: runId, plannedEmploymentStartDate: revisedDate },
    ]);
    const events = await db
      .select()
      .from(s.offerEvents)
      .where(eq(s.offerEvents.rarApplicantId, first.id));
    expect(events).toHaveLength(1);
    const audits = await db
      .select()
      .from(s.auditEvents)
      .where(eq(s.auditEvents.entityType, "rar_applicant"));
    expect(audits.filter((event) => event.entityId === first.id)).toMatchObject([
      {
        details: {
          kind: "accepted",
          offerEventId: events[0].id,
          plannedEmploymentStartDate: startDate,
        },
      },
    ]);
    const [updatedDiscipline] = await db
      .insert(s.disciplines)
      .values({ name: "New discipline" })
      .returning();
    await db
      .update(s.competencies)
      .set({ disciplineId: updatedDiscipline.id })
      .where(eq(s.competencies.id, competency.id));
    await db
      .update(s.applicantProfiles)
      .set({ lastName: "Corrected" })
      .where(eq(s.applicantProfiles.id, profile.id));
    expect((await admin.get(`/api/induction/${runId}`).expect(200)).body).toMatchObject({
      starterName: "Explicit Corrected",
      discipline: { id: updatedDiscipline.id },
    });
    const startersPath = "/api/induction?q=Corrected&source=recruitment";
    const starters = (await admin.get(startersPath).expect(200)).body;
    expect(starters.total).toBe(2);
    expect(starters.items).toMatchObject([
      { source: { applicationId: first.id, rarId: first.rarId, rarLink: "Intake" } },
      { source: { applicationId: second.id, rarId: second.rarId, rarLink: "Intake" } },
    ]);
    const [manager] = await db
      .insert(s.employees)
      .values({
        namecode: "ind-reassigned",
        firstName: "Hiring",
        lastName: "Manager",
        securityRole: "manager",
      })
      .returning();
    const managerHttp = await agent("ind-reassigned");
    const detailPath = `/api/induction/${runId}`;
    await managerHttp.get(detailPath).expect(404);
    await db
      .update(s.rars)
      .set({ hiringManagerEmployeeId: manager.id })
      .where(eq(s.rars.id, first.rarId));
    await managerHttp.get(detailPath).expect(200);
    await db
      .update(s.rars)
      .set({ hiringManagerEmployeeId: actorId })
      .where(eq(s.rars.id, first.rarId));
    await managerHttp.get(detailPath).expect(404);
    expect(linked.body.source).toMatchObject({
      applicationId: first.id,
      rarLink: "Intake",
      recruitmentHref: `/hiring-decisions/${first.rarId}?applicantId=${first.id}`,
    });
    expect(linked.body.source).not.toHaveProperty("applicantProfileId");
    const [coordinator] = await db
      .insert(s.employees)
      .values({
        namecode: "ind-stack-reader",
        firstName: "Induction",
        lastName: "Coordinator",
        securityRole: "user",
        specialistAssignments: [
          { role: "induction", scope: "departments", departmentIds: [intakeDepartment] },
        ],
      })
      .returning();
    const coordinatorHttp = await agent("ind-stack-reader");
    const inductionOnly = await coordinatorHttp.get(detailPath).expect(200);
    expect(inductionOnly.body.source).toMatchObject({
      kind: "recruitment",
      rarLink: null,
      recruitmentHref: null,
    });
    expect(inductionOnly.body.source).not.toHaveProperty("applicantProfileId");
    const restricted = (await coordinatorHttp.get(startersPath).expect(200)).body;
    expect(restricted.items).toHaveLength(2);
    for (const { source } of restricted.items) {
      expect(source.rarLink).toBeNull();
      expect(source).not.toHaveProperty("rarId");
    }
    await db
      .update(s.employees)
      .set({
        specialistAssignments: [
          ...coordinator.specialistAssignments,
          { role: "recruiter", scope: "departments", departmentIds: [intakeDepartment] },
        ],
      })
      .where(eq(s.employees.id, coordinator.id));
    const both = await coordinatorHttp.get(detailPath).expect(200);
    expect(both.body.source).toMatchObject({
      rarId: first.rarId,
      rarLink: "Intake",
      recruitmentHref: `/hiring-decisions/${first.rarId}?applicantId=${first.id}`,
    });
    expect(both.body.source).not.toHaveProperty("applicantProfileId");
    await admin.post("/api/induction/manual").send({ employeeId, cohortId }).expect(409);
  });
});
