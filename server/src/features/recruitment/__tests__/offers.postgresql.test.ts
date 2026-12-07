import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { createApp } from "../../../http/app.js";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import * as s from "../../../db/schema.js";
import { createNotificationDomain, createPushTaskDomain } from "../../../notifications/domain.js";
import type { EmailEventType } from "@nlistly/shared";
import { createOfferStore } from "../../../db/recruitment/offers.js";
import { createDataTransferStore } from "../../../db/transfer/dataTransfer.js";
const state = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../../../db/index.js", () => ({
  get db() {
    return state.database;
  },
  checkDatabase: async () => true,
}));
const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!explicit)("offer management through HTTP and PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let app: ReturnType<typeof createApp>;
  let application: number;
  let rar: number;
  let recruiter: number;
  let manager: number;
  let offer: number;
  const insert = async (query: PromiseLike<Array<{ id: number }>>) => Number((await query)[0].id);
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(explicit!);
    state.database = f.database;
    const db = f.database;
    for (const securityRole of ["recruiter", "manager", "admin", "user"] as const) {
      const id = await insert(
        db
          .insert(s.employees)
          .values({
            namecode: `offer-${securityRole}`,
            firstName: "Fixture",
            lastName: securityRole,
            email: `${securityRole}@example.test`,
            securityRole,
            orgUnitId: 1,
          })
          .returning()
      );
      if (securityRole === "recruiter") recruiter = id;
      if (securityRole === "manager") manager = id;
      await db
        .insert(s.employeeOrgScopeGrants)
        .values({ employeeId: id, orgUnitId: 1, includeDescendants: false });
    }
    const band = await insert(db.insert(s.payBands).values({ name: "Offer band" }).returning());
    const discipline = await insert(
      db.insert(s.disciplines).values({ name: "Offer discipline" }).returning()
    );
    const competency = await insert(
      db
        .insert(s.competencies)
        .values({ name: "Offer qualification", disciplineId: discipline })
        .returning()
    );
    const role = await insert(
      db
        .insert(s.roles)
        .values({
          name: "Offer role",
          title: "Offer role",
          payBandId: band,
          competencyId: competency,
        })
        .returning()
    );
    const location = await insert(
      db.insert(s.locations).values({ name: "Offer office" }).returning()
    );
    const status = await insert(
      db
        .insert(s.rarStatuses)
        .values({ name: "Offer open", stage: "in_progress", sortOrder: 1 })
        .returning()
    );
    rar = await insert(
      db
        .insert(s.rars)
        .values({
          link: "FIXTURE-OFFER",
          roleId: role,
          locationId: location,
          statusId: status,
          quantity: 1,
          orgUnitId: 1,
          createdByEmployeeId: manager,
          hiringManagerEmployeeId: manager,
        })
        .returning()
    );
    await db.insert(s.rarRecruiters).values({ rarId: rar, employeeId: recruiter });
    const profile = await insert(
      db.insert(s.applicantProfiles).values({ firstName: "Alex", lastName: "Example" }).returning()
    );
    const [workflow] = await db
      .select()
      .from(s.workflowStates)
      .where(eq(s.workflowStates.name, "Offer"));
    offer = workflow!.id;
    application = await insert(
      db
        .insert(s.rarApplicants)
        .values({ rarId: rar, applicantProfileId: profile, workflowStateId: offer })
        .returning()
    );
    app = createApp({
      authenticate: (req, _res, next) =>
        req.logIn({ uid: String(req.body.username), authorizedByGroupSearch: true }, next),
    });
  }, 120000);
  afterAll(async () => f?.cleanup());
  beforeEach(async () => {
    await f.database.delete(s.offerReads);
    await f.database.delete(s.offerEvents);
    await f.database
      .update(s.rarApplicants)
      .set({ workflowStateId: offer })
      .where(eq(s.rarApplicants.id, application));
  });
  async function login(role: string) {
    const agent = request.agent(app);
    await agent
      .post("/api/auth/login")
      .send({ username: `offer-${role}`, password: "synthetic" })
      .expect(200);
    return agent;
  }
  it("lets recruiters read the same published comparison as managers", async () => {
    const recruiterClient = await login("recruiter");
    const managerClient = await login("manager");
    const comparison = await recruiterClient.get(`/api/rars/${rar}/final-assessment`).expect(200);
    expect(comparison.body.applicants).toHaveLength(1);
    expect(comparison.body).toEqual(
      (await managerClient.get(`/api/rars/${rar}/final-assessment`).expect(200)).body
    );
  });
  it.each(["accepted", "declined", "negotiating"])(
    "prevents managers from recording recruiter-owned %s outcomes",
    async (kind) => {
      const client = await login("manager");
      await client
        .post(`/api/applicants/${application}/offer/events`)
        .send({
          kind,
          body: "Candidate response",
          requestId: "00000000-0000-4000-8000-000000000021",
          ...(kind === "accepted" ? { plannedEmploymentStartDate: "2024-02-29" } : {}),
        })
        .expect(403);
      expect(await f.database.select().from(s.offerEvents)).toEqual([]);
    }
  );
  it("reserves offer selection for managers in both single and bulk workflow paths", async () => {
    const [final] = await f.database
      .select()
      .from(s.workflowStates)
      .where(eq(s.workflowStates.name, "Final assessment"));
    await f.database
      .update(s.rarApplicants)
      .set({ workflowStateId: final.id })
      .where(eq(s.rarApplicants.id, application));
    const client = await login("recruiter");
    await client
      .patch(`/api/applicants/${application}/workflow-state`)
      .send({ workflowStateId: offer })
      .expect(403);
    await client
      .post(`/api/rars/${rar}/applicants/workflow-state`)
      .send({ applicantIds: [application], workflowStateId: offer })
      .expect(403);
    const managerClient = await login("manager");
    await managerClient
      .post(`/api/rars/${rar}/applicants/workflow-state`)
      .send({ applicantIds: [application], workflowStateId: offer })
      .expect(200);
  });
  it("rejects an extra offer in both single and bulk paths when headcount is occupied", async () => {
    const [final] = await f.database
      .select()
      .from(s.workflowStates)
      .where(eq(s.workflowStates.name, "Final assessment"));
    const profile = await insert(
      f.database
        .insert(s.applicantProfiles)
        .values({ firstName: "Capacity", lastName: "Fixture" })
        .returning()
    );
    const candidate = await insert(
      f.database
        .insert(s.rarApplicants)
        .values({ rarId: rar, applicantProfileId: profile, workflowStateId: final.id })
        .returning()
    );
    try {
      const client = await login("manager");
      await client
        .patch(`/api/applicants/${candidate}/workflow-state`)
        .send({ workflowStateId: offer })
        .expect(409);
      await client
        .post(`/api/rars/${rar}/applicants/workflow-state`)
        .send({ applicantIds: [candidate], workflowStateId: offer })
        .expect(409);
      expect(
        (
          await f.database.select().from(s.rarApplicants).where(eq(s.rarApplicants.id, candidate))
        )[0].workflowStateId
      ).toBe(final.id);
    } finally {
      await f.database.delete(s.rarApplicants).where(eq(s.rarApplicants.id, candidate));
      await f.database.delete(s.applicantProfiles).where(eq(s.applicantProfiles.id, profile));
    }
  });
  it("requires the audited offer endpoint for generic terminal transitions", async () => {
    const [hired] = await f.database
      .select()
      .from(s.workflowStates)
      .where(eq(s.workflowStates.name, "Hired"));
    const client = await login("manager");
    await client
      .patch(`/api/applicants/${application}/workflow-state`)
      .send({ workflowStateId: hired.id })
      .expect(409);
    await client
      .post(`/api/rars/${rar}/applicants/workflow-state`)
      .send({ applicantIds: [application], workflowStateId: hired.id })
      .expect(409);
    expect(await f.database.select().from(s.offerEvents)).toEqual([]);
  });
  it("lets the recruiter confirm acceptance and retains the occupied slot as Hired", async () => {
    const client = await login("recruiter");
    await client.get(`/api/applicants/${application}/offer`).expect(200);
    await client
      .post(`/api/applicants/${application}/offer/events`)
      .send({
        kind: "accepted",
        plannedEmploymentStartDate: "2024-02-29",
        body: "Confirmed by candidate",
        requestId: "00000000-0000-4000-8000-000000000001",
      })
      .expect(201);
    const saved = (await client.get(`/api/applicants/${application}/offer`).expect(200)).body;
    expect(saved).toMatchObject({
      applicantId: application,
      rarId: rar,
      workflowStateName: "Hired",
      canManage: false,
    });
    expect(saved.events).toEqual([
      expect.objectContaining({
        kind: "accepted",
        employeeId: recruiter,
        body: "Confirmed by candidate",
      }),
    ]);
    expect(saved.events[0]).not.toHaveProperty("plannedEmploymentStartDate");
    const hiringManager = await login("manager");
    expect(
      (await hiringManager.get(`/api/rars/${rar}/final-assessment`).expect(200)).body.applicants
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: application, workflowStateName: "Hired" }),
      ])
    );
    expect(
      await f.database.select().from(s.auditEvents).where(eq(s.auditEvents.entityId, application))
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ action: "workflow_state_changed" })])
    );
  });
  it("keeps negotiations at Offer and alerts the manager until the displayed update is read", async () => {
    const client = await login("recruiter");
    const hiringManager = await login("manager");
    await client
      .post(`/api/applicants/${application}/offer/events`)
      .send({
        kind: "negotiating",
        body: "Candidate requests a higher salary",
        requestId: "00000000-0000-4000-8000-000000000002",
      })
      .expect(201);
    const details = (await hiringManager.get(`/api/applicants/${application}/offer`).expect(200))
      .body;
    expect(details.workflowStateName).toBe("Offer");
    const board = (await hiringManager.get(`/api/rars/${rar}/final-assessment`).expect(200)).body;
    expect(board.applicants[0]).toMatchObject({
      offerStatus: "negotiating",
      unreadOfferUpdates: true,
      hasOfferHistory: true,
    });
    const actions = (await hiringManager.get("/api/home-actions").expect(200)).body.actions;
    expect(actions).toContainEqual(expect.objectContaining({ id: "offer-updates", count: 1 }));
    const items = (await hiringManager.get("/api/home-actions/offer-updates/items").expect(200))
      .body;
    expect(items).toMatchObject({
      kind: "schedule",
      items: [expect.objectContaining({ applicantId: application, rarId: rar })],
    });
    await hiringManager
      .post(`/api/applicants/${application}/offer/read`)
      .send({ eventId: details.events[0].id })
      .expect(200);
    expect((await hiringManager.get("/api/home-actions").expect(200)).body.actions).toContainEqual(
      expect.objectContaining({ id: "offer-updates", count: 0 })
    );
    await hiringManager
      .post(`/api/applicants/${application}/offer/events`)
      .send({
        kind: "message",
        body: "Approved to discuss revised terms",
        requestId: "00000000-0000-4000-8000-000000000003",
      })
      .expect(201);
    expect((await client.get("/api/home-actions").expect(200)).body.actions).toContainEqual(
      expect.objectContaining({ id: "offer-updates", count: 1 })
    );
  });
  it("records a declined offer, releases its slot and alerts the manager", async () => {
    const client = await login("recruiter");
    await client
      .post(`/api/applicants/${application}/offer/events`)
      .send({
        kind: "declined",
        body: "Accepted another offer",
        requestId: "00000000-0000-4000-8000-000000000004",
      })
      .expect(201);
    const hiringManager = await login("manager");
    expect(
      (await hiringManager.get(`/api/applicants/${application}/offer`).expect(200)).body
        .workflowStateName
    ).toBe("Rejected - Offer");
    expect((await hiringManager.get("/api/home-actions").expect(200)).body.actions).toContainEqual(
      expect.objectContaining({ id: "offer-updates", count: 1 })
    );
    expect(
      (await client.get("/api/home-actions/offer-applicants/items").expect(200)).body.items
    ).toEqual([]);
    expect(
      (
        await hiringManager.get(`/api/rars/${rar}/final-assessment`).expect(200)
      ).body.applicants.filter((a: { workflowStateName: string }) =>
        ["Offer", "Hired"].includes(a.workflowStateName)
      )
    ).toEqual([]);
  });
  it("rejects user access and does not subscribe an unrelated administrator to offer updates", async () => {
    const user = await login("user");
    await user.get(`/api/applicants/${application}/offer`).expect(403);
    await user
      .post(`/api/applicants/${application}/offer/events`)
      .send({
        kind: "accepted",
        body: "",
        plannedEmploymentStartDate: "2024-02-29",
        requestId: "00000000-0000-4000-8000-000000000006",
      })
      .expect(403);
    await user.get("/api/home-actions/offer-updates/items").expect(403);
    const client = await login("recruiter");
    await client
      .post(`/api/applicants/${application}/offer/events`)
      .send({
        kind: "negotiating",
        body: "Private terms",
        requestId: "00000000-0000-4000-8000-000000000007",
      })
      .expect(201);
    const admin = await login("admin");
    expect(
      (await admin.get("/api/home-actions/offer-updates/items").expect(200)).body.items
    ).toEqual([]);
  });
  it("deduplicates retries and rejects conflicting or competing terminal outcomes", async () => {
    const client = await login("recruiter");
    const command = {
      body: "Confirmed",
      requestId: "00000000-0000-4000-8000-000000000008",
    };
    const input = { ...command, kind: "accepted", plannedEmploymentStartDate: "2024-02-29" };
    await client.post(`/api/applicants/${application}/offer/events`).send(input).expect(201);
    await client.post(`/api/applicants/${application}/offer/events`).send(input).expect(201);
    await client
      .post(`/api/applicants/${application}/offer/events`)
      .send({ ...command, kind: "declined" })
      .expect(409);
    await client
      .post(`/api/applicants/${application}/offer/events`)
      .send({ ...command, kind: "declined", requestId: "00000000-0000-4000-8000-000000000009" })
      .expect(409);
    expect(await f.database.select().from(s.offerEvents)).toHaveLength(1);
  });
  it("refuses deletion of retained offer history even if an application is reset to New", async () => {
    const client = await login("recruiter");
    await client
      .post(`/api/applicants/${application}/offer/events`)
      .send({
        kind: "message",
        body: "Retain this discussion",
        requestId: "00000000-0000-4000-8000-000000000012",
      })
      .expect(201);
    const [entry] = await f.database
      .select()
      .from(s.workflowStates)
      .where(eq(s.workflowStates.name, "New"));
    await f.database
      .update(s.rarApplicants)
      .set({ workflowStateId: entry.id })
      .where(eq(s.rarApplicants.id, application));
    expect(
      (await client.get(`/api/applicants/${application}/offer`).expect(200)).body.canManage
    ).toBe(false);
    await client.delete(`/api/applicants/${application}`).expect(409);
    expect(await f.database.select().from(s.offerEvents)).toHaveLength(1);
  });
  it("rejects invalid date-bearing commands at the store boundary without writing", async () => {
    const store = createOfferStore(f.database);
    const before = await f.database.select().from(s.rarApplicants);
    const audits = await f.database.select().from(s.auditEvents).orderBy(s.auditEvents.id);
    const base = { body: "", requestId: "00000000-0000-4000-8000-000000000010" };
    const invalid = [
      { ...base, kind: "accepted" },
      { ...base, kind: "accepted", plannedEmploymentStartDate: "2025-02-29" },
      { ...base, kind: "declined", plannedEmploymentStartDate: "2024-02-29" },
    ];
    for (const input of invalid) {
      await expect(
        store.record(application, input as Parameters<typeof store.record>[1], "offer-recruiter")
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(await f.database.select().from(s.rarApplicants)).toEqual(before);
    expect(await f.database.select().from(s.auditEvents).orderBy(s.auditEvents.id)).toEqual(audits);
    expect(await f.database.select().from(s.offerEvents)).toEqual([]);
    expect(await f.database.select().from(s.inductions)).toEqual([]);
  });
  it.each(["accepted", "declined"] as const)(
    "rolls back %s and any induction when the offer workflow audit fails",
    async (kind) => {
      const before = await f.database.select().from(s.rarApplicants);
      const audits = await f.database.select().from(s.auditEvents).orderBy(s.auditEvents.id);
      await f.pool.query(
        "CREATE FUNCTION reject_offer_audit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''fixture audit failure''; END'"
      );
      await f.pool.query(
        "CREATE TRIGGER reject_offer_audit BEFORE INSERT ON audit_events FOR EACH ROW WHEN (NEW.\"entityType\" = 'rar_applicant' AND NEW.details->>'source' = 'offer') EXECUTE FUNCTION reject_offer_audit()"
      );
      try {
        await expect(
          createOfferStore(f.database).record(
            application,
            kind === "accepted"
              ? {
                  kind,
                  body: "Accepted",
                  requestId: "00000000-0000-4000-8000-000000000010",
                  plannedEmploymentStartDate: "2024-02-29",
                }
              : { kind, body: "Declined", requestId: "00000000-0000-4000-8000-000000000010" },
            "offer-recruiter"
          )
        ).rejects.toMatchObject({
          cause: expect.objectContaining({ code: "P0001", message: "fixture audit failure" }),
        });
        expect(await f.database.select().from(s.rarApplicants)).toEqual(before);
        expect(await f.database.select().from(s.offerEvents)).toEqual([]);
        expect(await f.database.select().from(s.inductions)).toEqual([]);
        expect(await f.database.select().from(s.auditEvents).orderBy(s.auditEvents.id)).toEqual(
          audits
        );
      } finally {
        await f.pool.query("DROP TRIGGER reject_offer_audit ON audit_events");
        await f.pool.query("DROP FUNCTION reject_offer_audit()");
      }
    }
  );
  it("includes retained offer events and read cursors in full exports", async () => {
    const client = await login("recruiter");
    await client
      .post(`/api/applicants/${application}/offer/events`)
      .send({
        kind: "message",
        body: "Exported discussion",
        requestId: "00000000-0000-4000-8000-000000000011",
      })
      .expect(201);
    const events = await f.database.select().from(s.offerEvents);
    const managerClient = await login("manager");
    await managerClient
      .post(`/api/applicants/${application}/offer/read`)
      .send({ eventId: events[0].id })
      .expect(200);
    const datasets = await createDataTransferStore(f.database).exportAll();
    expect(datasets.find((dataset) => dataset.filename === "offer_events.csv")?.rows).toEqual(
      expect.arrayContaining([expect.objectContaining({ body: "Exported discussion" })])
    );
    expect(datasets.find((dataset) => dataset.filename === "offer_reads.csv")?.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ employeeId: manager, lastReadEventId: events[0].id }),
      ])
    );
  });
  it("exposes unread offer references to optional email/push without leaking the conversation", async () => {
    const client = await login("recruiter");
    await client
      .post(`/api/applicants/${application}/offer/events`)
      .send({
        kind: "negotiating",
        body: "Private salary discussion",
        requestId: "00000000-0000-4000-8000-000000000005",
      })
      .expect(201);
    const domain = createNotificationDomain(f.database);
    const type = "offer_updates" as EmailEventType;
    const tasks = await domain.readTasks(type);
    expect(tasks).toEqual([{ type, key: String(application), recipientId: manager }]);
    const current = await domain.revalidate(tasks[0]);
    expect(current?.item).toEqual({
      title: `Offer update - Application #${application}`,
      path: `/offers/${application}`,
    });
    expect(JSON.stringify(current)).not.toContain("Private salary discussion");
    const push = createPushTaskDomain(f.database);
    expect(await push.readTasks(manager, type)).toEqual(tasks);
    const hiringManager = await login("manager");
    const details = (await hiringManager.get(`/api/applicants/${application}/offer`).expect(200))
      .body;
    await hiringManager
      .post(`/api/applicants/${application}/offer/read`)
      .send({ eventId: details.events[0].id })
      .expect(200);
    expect(await domain.revalidate(tasks[0])).toBeNull();
    expect(await push.revalidate(tasks[0])).toBeNull();
  });
});
