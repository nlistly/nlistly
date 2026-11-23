import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { withOperationalScope } from "../../scope/operationalScope.js";
import { loadOrganisationScope } from "../../organisation/organisation.js";
import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import request from "supertest";
import { createApp } from "../../../http/app.js";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createInterviewStore } from "../interviews.js";
import { createApplicantStore } from "../applicants.js";
import { createEmployeeStore } from "../../people/employees.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
import * as schema from "../../schema.js";

const state = vi.hoisted(() => ({
  database: undefined as unknown as NodePgDatabase<typeof schema>,
}));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
}));
const url = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!url)("interview persistence on owned PostgreSQL", () => {
  let fixture: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let ids: {
    application: number;
    profile: number;
    role: number;
    location: number;
    room: number;
    panel: number[];
    question: number;
    type: number;
  };
  let store: ReturnType<typeof createInterviewStore>;
  let recruiter: number;
  const read = async <T>(action: () => T) =>
    withOperationalScope(
      await loadOrganisationScope(fixture.database, "fixture-recruiter"),
      action
    );
  const asPanel = async <T>(action: () => T) => {
    const [employee] = await fixture.database
      .select()
      .from(schema.employees)
      .where(eq(schema.employees.id, ids.panel[0]!));
    return withOperationalScope(
      await loadOrganisationScope(fixture.database, employee!.namecode!),
      action
    );
  };
  const panelUsername = () => `fixture-panel-${ids.panel[0]!}`;
  const insert = async (query: PromiseLike<Array<{ id: number }>>) => Number((await query)[0].id);
  const input = () => ({
    scheduledAt: "2026-12-10T02:00:00.000Z",
    locationId: ids.location,
    roomId: ids.room,
    panelMemberIds: ids.panel,
  });
  beforeAll(async () => {
    fixture = await createRecruitmentPostgresFixture(url!);
    state.database = fixture.database;
    store = createInterviewStore(fixture.database);
    recruiter = await insert(
      fixture.database
        .insert(schema.employees)
        .values({
          firstName: "Fixture",
          lastName: "Recruiter",
          namecode: "fixture-recruiter",
          securityRole: "recruiter",
          disabled: false,
          orgUnitId: 1,
        })
        .returning()
    );
    await fixture.database
      .insert(schema.employeeOrgScopeGrants)
      .values({ employeeId: recruiter, orgUnitId: 1, includeDescendants: false })
      .returning();
  }, 120000);
  afterAll(async () => fixture?.cleanup());
  beforeEach(async () => {
    const db = fixture.database;
    const suffix = `${Date.now()}-${Math.random()}`;
    const band = await insert(
      db
        .insert(schema.payBands)
        .values({ name: `Band ${suffix}` })
        .returning()
    );
    const discipline = await insert(
      db
        .insert(schema.disciplines)
        .values({ name: `Discipline ${suffix}` })
        .returning()
    );
    const competency = await insert(
      db
        .insert(schema.competencies)
        .values({ name: `Competency ${suffix}`, disciplineId: discipline })
        .returning()
    );
    const role = await insert(
      db
        .insert(schema.roles)
        .values({
          name: `Role ${suffix}`,
          title: "Synthetic role",
          payBandId: band,
          competencyId: competency,
        })
        .returning()
    );
    const location = await insert(
      db
        .insert(schema.locations)
        .values({ name: `Office ${suffix}`, timeZone: "Australia/Adelaide" })
        .returning()
    );
    const room = await insert(
      db
        .insert(schema.locationRooms)
        .values({ name: "Synthetic room", locationId: location })
        .returning()
    );
    if (!(await db.select().from(schema.rarStatuses).limit(1)).length)
      await db
        .insert(schema.rarStatuses)
        .values({ name: "Synthetic planned", stage: "start", sortOrder: 0 })
        .returning();
    if (!(await db.select().from(schema.workflowStates).limit(1)).length)
      await db
        .insert(schema.workflowStates)
        .values({ name: "New", section: "entry", sortOrder: 0 })
        .returning();
    const [status] = await db.select().from(schema.rarStatuses).limit(1);
    const [workflow] = await db.select().from(schema.workflowStates).limit(1);
    const rar = await insert(
      db
        .insert(schema.rars)
        .values({
          link: "https://example.test/synthetic",
          quantity: 1,
          roleId: role,
          locationId: location,
          statusId: status!.id,
          createdByEmployeeId: recruiter,
          orgUnitId: 1,
          hiringManagerEmployeeId: null,
        })
        .returning()
    );
    const profile = await insert(
      db
        .insert(schema.applicantProfiles)
        .values({ firstName: "Synthetic", lastName: `Applicant ${suffix}` })
        .returning()
    );
    const application = await insert(
      db
        .insert(schema.rarApplicants)
        .values({ rarId: rar, applicantProfileId: profile, workflowStateId: workflow!.id })
        .returning()
    );
    const panel: number[] = [];
    for (const firstName of ["Alex", "Sam"])
      panel.push(
        await insert(
          db
            .insert(schema.employees)
            .values({
              firstName,
              lastName: "Synthetic panel",
              disabled: false,
              securityRole: "user",
              orgUnitId: 1,
            })
            .returning()
        )
      );
    for (const id of panel)
      await db
        .update(schema.employees)
        .set({ namecode: `fixture-panel-${id}` })
        .where(eq(schema.employees.id, id));
    const [type] = await db
      .select()
      .from(schema.interviewTypes)
      .where(eq(schema.interviewTypes.name, "technical"));
    const question = await insert(
      db
        .insert(schema.interviewQuestions)
        .values({
          interviewTypeId: type!.id,
          question: "Synthetic question",
          appliesToAllRoles: true,
          employeeId: recruiter,
        })
        .returning()
    );
    ids = { application, profile, role, location, room, panel, question, type: type!.id };
  });
  async function persistedState() {
    const db = fixture.database;
    return {
      interviews: await db.select().from(schema.interviews).orderBy(schema.interviews.id),
      members: await db
        .select()
        .from(schema.interviewPanelMembers)
        .orderBy(schema.interviewPanelMembers.id),
      snapshots: await db
        .select()
        .from(schema.interviewQuestionSnapshot)
        .orderBy(schema.interviewQuestionSnapshot.id),
      answers: await db
        .select()
        .from(schema.interviewQuestionAnswers)
        .orderBy(schema.interviewQuestionAnswers.id),
      decisions: await db
        .select()
        .from(schema.interviewReviewDecisions)
        .orderBy(schema.interviewReviewDecisions.id),
      audits: await db.select().from(schema.auditEvents).orderBy(schema.auditEvents.id),
    };
  }
  async function failAudit(action: () => Promise<void>) {
    await fixture.pool.query(
      "CREATE OR REPLACE FUNCTION interview_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER interview_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION interview_audit_fail_function()"
    );
    try {
      await action();
    } finally {
      await fixture.pool.query("DROP TRIGGER interview_audit_fail ON audit_events");
    }
  }
  async function cancellationAgent() {
    const agent = request.agent(
      createApp({
        databaseCheck: async () => {
          await fixture.pool.query("SELECT 1");
          return true;
        },
        authenticate: (req, _res, next) =>
          req.logIn(
            {
              uid: "fixture-recruiter",
              memberOf: ["cn=nlistly-users"],
              authorizedByGroupSearch: true,
            },
            next
          ),
        employeeStore: createEmployeeStore(fixture.database),
        organisationStore: createOrganisationStore(fixture.database),
        applicantStore: createApplicantStore(fixture.database),
        interviewStore: store,
      })
    );
    await agent
      .post("/api/auth/login")
      .send({ username: "synthetic", password: "synthetic" })
      .expect(200);
    return agent;
  }
  it.each(["technical", "soft-skills"] as const)(
    "HTTP cancellation of %s keeps the actual application stage and permits rebooking",
    async (type) => {
      const [workflow] = await fixture.database
        .select()
        .from(schema.workflowStates)
        .where(
          eq(
            schema.workflowStates.name,
            type === "technical" ? "Technical interview" : "Soft-skills interview"
          )
        );
      await fixture.database
        .update(schema.rarApplicants)
        .set({ workflowStateId: workflow!.id })
        .where(eq(schema.rarApplicants.id, ids.application));
      const booking = (await store.create(ids.application, type, input(), "fixture-recruiter"))!;
      const application = await fixture.database
        .select()
        .from(schema.rarApplicants)
        .where(eq(schema.rarApplicants.id, ids.application));
      const beforeAudits = await fixture.database
        .select()
        .from(schema.auditEvents)
        .orderBy(schema.auditEvents.id);
      const agent = await cancellationAgent();
      const response = await agent.delete(`/api/applicants/${ids.application}/interviews/${type}`);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ cancelled: true });
      expect(
        await fixture.database
          .select()
          .from(schema.rarApplicants)
          .where(eq(schema.rarApplicants.id, ids.application))
      ).toEqual(application);
      expect(
        await fixture.database
          .select()
          .from(schema.interviews)
          .where(eq(schema.interviews.id, booking.id))
      ).toEqual([]);
      const afterAudits = await fixture.database
        .select()
        .from(schema.auditEvents)
        .orderBy(schema.auditEvents.id);
      expect(afterAudits.slice(beforeAudits.length)).toEqual([
        expect.objectContaining({
          entityType: "interview",
          entityId: booking.id,
          action: "cancelled",
        }),
      ]);
      expect(await store.create(ids.application, type, input(), "fixture-recruiter")).toMatchObject(
        { rarApplicantId: ids.application }
      );
    }
  );
  it("HTTP cancellation preserves actual child rows and application stage when its audit fails", async () => {
    await store.create(ids.application, "technical", input(), "fixture-recruiter");
    const agent = await cancellationAgent(),
      before = await persistedState();
    const application = await fixture.database
      .select()
      .from(schema.rarApplicants)
      .where(eq(schema.rarApplicants.id, ids.application));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await failAudit(async () => {
        expect(
          (await agent.delete(`/api/applicants/${ids.application}/interviews/technical`)).status
        ).toBe(500);
        expect(await persistedState()).toEqual(before);
        expect(
          await fixture.database
            .select()
            .from(schema.rarApplicants)
            .where(eq(schema.rarApplicants.id, ids.application))
        ).toEqual(application);
      });
    } finally {
      error.mockRestore();
    }
  });

  async function anotherApplication(profileId = ids.profile) {
    const [status] = await fixture.database.select().from(schema.rarStatuses).limit(1);
    const [workflow] = await fixture.database.select().from(schema.workflowStates).limit(1);
    const rarId = await insert(
      fixture.database
        .insert(schema.rars)
        .values({
          link: "https://example.test/synthetic-other",
          quantity: 1,
          roleId: ids.role,
          locationId: ids.location,
          statusId: status!.id,
          createdByEmployeeId: recruiter,
          orgUnitId: 1,
          hiringManagerEmployeeId: null,
        })
        .returning()
    );
    return insert(
      fixture.database
        .insert(schema.rarApplicants)
        .values({ rarId, applicantProfileId: profileId, workflowStateId: workflow!.id })
        .returning()
    );
  }
  it("recognizes candidate occupancy across different RAR applications without matching names or employee IDs", async () => {
    await read(() => store.create(ids.application, "technical", input(), "fixture-recruiter"));
    const otherApplication = await anotherApplication();
    const room = await insert(
      fixture.database
        .insert(schema.locationRooms)
        .values({ name: "Other synthetic room", locationId: ids.location })
        .returning()
    );
    const window = {
      start: new Date(input().scheduledAt),
      durationMinutes: 60,
      panelMemberIds: [],
      roomId: room,
    };
    expect(
      await read(() => store.findConflicts({ ...window, applicantId: otherApplication }))
    ).toMatchObject({ applicantBooked: true, panel: [], room: null });
    const unrelatedProfile = await insert(
      fixture.database
        .insert(schema.applicantProfiles)
        .values({ firstName: "Synthetic", lastName: "Same name is not identity" })
        .returning()
    );
    const unrelatedApplication = await anotherApplication(unrelatedProfile);
    expect(
      await read(() => store.findConflicts({ ...window, applicantId: unrelatedApplication }))
    ).toEqual({ applicantBooked: false, panel: [], room: null });
    expect(
      await read(() =>
        store.findConflicts({
          ...window,
          applicantId: otherApplication,
          start: new Date("2026-12-10T03:00:00.000Z"),
        })
      )
    ).toEqual({ applicantBooked: false, panel: [], room: null });
  });
  async function waitForInterviewLock(table = "interviews", minimum = 1) {
    for (let attempt = 0; attempt < 100; attempt++) {
      // Authority now serializes before resource locks: one transaction waits
      // on the resource and later writers wait on organisation_control. Require
      // real distinct engine transactions AND at least one exact resource wait.
      const { rows: rows } = await fixture.pool.query(
        "SELECT DISTINCT waiting.pid AS \"transactionId\", relation.name AS \"tableName\" FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name IN ($2, 'organisation_control')",
        [fixture.schemaName, table]
      );
      const waits = rows as Array<{ transactionId: string; tableName: string }>;
      if (
        waits.some((wait) => wait.tableName === table) &&
        new Set(waits.map((wait) => String(wait.transactionId))).size >= minimum
      )
        return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Expected ${minimum} actual PostgreSQL ${table} row lock waiter(s)`);
  }
  it.each(["room", "panel", "candidate", "duplicate"] as const)(
    "serializes simultaneous bookings on the shared %s and rechecks conflicts after waiting",
    async (resource) => {
      const otherProfile =
        resource === "candidate" || resource === "duplicate"
          ? ids.profile
          : await insert(
              fixture.database
                .insert(schema.applicantProfiles)
                .values({ firstName: "Other", lastName: "Synthetic candidate" })
                .returning()
            );
      const otherApplication =
        resource === "duplicate" ? ids.application : await anotherApplication(otherProfile);
      const otherRoom =
        resource === "room"
          ? ids.room
          : await insert(
              fixture.database
                .insert(schema.locationRooms)
                .values({ name: "Second room", locationId: ids.location })
                .returning()
            );
      const otherPanel =
        resource === "panel"
          ? ids.panel
          : [
              await insert(
                fixture.database
                  .insert(schema.employees)
                  .values({
                    firstName: "Other",
                    lastName: "Synthetic panel",
                    orgUnitId: 1,
                    disabled: false,
                    securityRole: "user",
                  })
                  .returning()
              ),
            ];
      const second = { ...input(), roomId: otherRoom, panelMemberIds: otherPanel };
      const blocker = await fixture.pool.connect();
      await blocker.query("BEGIN");
      const table =
        resource === "room" ? "rooms" : resource === "panel" ? "employees" : "applicants";
      const rowId =
        resource === "room" ? ids.room : resource === "panel" ? ids.panel[0]! : ids.profile;
      await blocker.query(`SELECT id FROM ${table} WHERE id = $1 FOR UPDATE`, [rowId]);
      const pending = Promise.allSettled([
        read(() => store.create(ids.application, "technical", input(), "fixture-recruiter")),
        read(() => store.create(otherApplication, "technical", second, "fixture-recruiter")),
      ]);
      try {
        await waitForInterviewLock(table, 2);
        await blocker.query("COMMIT");
        const results = await pending;
        expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
        const rejection = results.find((result) => result.status === "rejected");
        expect(rejection).toMatchObject({
          status: "rejected",
          reason: {
            status: 409,
            code: resource === "duplicate" ? "interview_exists" : "booking_conflict",
          },
        });
        const rows = (await fixture.database.select().from(schema.interviews)).filter(
          (row) => row.rarApplicantId === ids.application || row.rarApplicantId === otherApplication
        );
        expect(rows).toHaveLength(1);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await pending;
      }
    },
    10000
  );
  it.each(["room", "panel", "candidate"] as const)(
    "serializes rescheduling against a concurrent new booking sharing %s",
    async (resource) => {
      const booking = (await read(() =>
        store.create(
          ids.application,
          "technical",
          { ...input(), scheduledAt: "2026-12-12T02:00:00.000Z" },
          "fixture-recruiter"
        )
      ))!;
      const otherProfile =
        resource === "candidate"
          ? ids.profile
          : await insert(
              fixture.database
                .insert(schema.applicantProfiles)
                .values({ firstName: "Other", lastName: "Synthetic candidate" })
                .returning()
            );
      const application = await anotherApplication(otherProfile);
      const otherRoom =
        resource === "room"
          ? ids.room
          : await insert(
              fixture.database
                .insert(schema.locationRooms)
                .values({ name: "Reschedule race room", locationId: ids.location })
                .returning()
            );
      const otherPanel =
        resource === "panel"
          ? ids.panel
          : [
              await insert(
                fixture.database
                  .insert(schema.employees)
                  .values({
                    firstName: "Other",
                    lastName: "Synthetic panel",
                    orgUnitId: 1,
                    disabled: false,
                    securityRole: "user",
                  })
                  .returning()
              ),
            ];
      const blocker = await fixture.pool.connect();
      await blocker.query("BEGIN");
      const table =
        resource === "room" ? "rooms" : resource === "panel" ? "employees" : "applicants";
      const rowId =
        resource === "room" ? ids.room : resource === "panel" ? ids.panel[0]! : ids.profile;
      await blocker.query(`SELECT id FROM ${table} WHERE id = $1 FOR UPDATE`, [rowId]);
      const pending = Promise.allSettled([
        read(() => store.update(ids.application, "technical", input(), "fixture-recruiter")),
        read(() =>
          store.create(
            application,
            "technical",
            { ...input(), roomId: otherRoom, panelMemberIds: otherPanel },
            "fixture-recruiter"
          )
        ),
      ]);
      try {
        await waitForInterviewLock(table, 2);
        await blocker.query("COMMIT");
        const results = await pending;
        expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
        expect(results.find((result) => result.status === "rejected")).toMatchObject({
          reason: { status: 409, code: "booking_conflict" },
        });
        const rows = (await fixture.database.select().from(schema.interviews)).filter(
          (row) =>
            (row.id === booking.id || row.rarApplicantId === application) &&
            row.scheduledAt.toISOString() === input().scheduledAt
        );
        expect(rows).toHaveLength(1);
        const [persisted] = await fixture.database
          .select()
          .from(schema.interviews)
          .where(eq(schema.interviews.id, booking.id));
        expect(persisted!.calendarRevision).toBe(results[0]!.status === "fulfilled" ? 1 : 0);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await pending;
      }
    },
    10000
  );
  it("rejects a sequential duplicate round even at a non-overlapping time", async () => {
    await read(() => store.create(ids.application, "technical", input(), "fixture-recruiter"));
    const before = await persistedState();
    await expect(
      read(() =>
        store.create(
          ids.application,
          "technical",
          { ...input(), scheduledAt: "2026-12-12T02:00:00.000Z" },
          "fixture-recruiter"
        )
      )
    ).rejects.toMatchObject({ status: 409, code: "interview_exists" });
    expect(await persistedState()).toEqual(before);
  });

  it.each(["answer", "summary", "publish", "update", "cancel"] as const)(
    "revalidates %s after waiting for a concurrent completion",
    async (operation) => {
      const booking = (await read(() =>
        store.create(ids.application, "technical", input(), "fixture-recruiter")
      ))!;
      const memberId = (await asPanel(() => store.panelMemberIdFor(booking.id, ids.panel[0]!)))!;
      await store.upsertQuestionAnswer(
        memberId,
        ids.question,
        { notes: "Before completion", rating: 4, skipped: false },
        panelUsername()
      );
      const blocker = await fixture.pool.connect();
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM interviews WHERE id = $1 FOR UPDATE", [booking.id]);
      const mutation =
        operation === "answer"
          ? store.upsertQuestionAnswer(
              memberId,
              ids.question,
              { notes: "Late edit", rating: 0, skipped: false },
              panelUsername()
            )
          : operation === "summary"
            ? store.updateFinalSummary(booking.id, ids.panel[0]!, "Late summary", panelUsername())
            : operation === "publish"
              ? store.publishNotes(booking.id, ids.panel[0]!, "Second completion", panelUsername())
              : operation === "update"
                ? read(() =>
                    store.update(
                      ids.application,
                      "technical",
                      { ...input(), scheduledAt: "2026-12-11T02:00:00.000Z" },
                      "fixture-recruiter"
                    )
                  )
                : store.cancel(ids.application, "technical", "fixture-recruiter");
      const settled = mutation.then(
        (value) => ({ value }),
        (error) => ({ error })
      );
      try {
        await waitForInterviewLock();
        await blocker.query(
          "UPDATE interview_panel_members SET published = TRUE, \"finalSummary\" = 'Completed summary' WHERE id = $1",
          [memberId]
        );
        await blocker.query("COMMIT");
        const result = await settled;
        expect(result).toEqual({
          value:
            operation === "answer"
              ? "published"
              : operation === "cancel"
                ? "published"
                : operation === "update"
                  ? undefined
                  : false,
        });
        const [persisted] = await fixture.database
          .select()
          .from(schema.interviewPanelMembers)
          .where(eq(schema.interviewPanelMembers.id, memberId));
        expect(persisted).toMatchObject({ published: true, finalSummary: "Completed summary" });
        const [answer] = await fixture.database
          .select()
          .from(schema.interviewQuestionAnswers)
          .where(eq(schema.interviewQuestionAnswers.panelMemberId, memberId));
        expect(answer).toMatchObject({ notes: "Before completion", rating: 4 });
        expect(await read(() => store.find(ids.application, "technical"))).toMatchObject({
          id: booking.id,
          scheduledAt: input().scheduledAt,
        });
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await settled;
      }
    },
    10000
  );
  it("commits a queued answer before completion and rejects subsequent edits", async () => {
    const booking = (await read(() =>
      store.create(ids.application, "technical", input(), "fixture-recruiter")
    ))!;
    const memberId = (await asPanel(() => store.panelMemberIdFor(booking.id, ids.panel[0]!)))!;
    const blocker = await fixture.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM interviews WHERE id = $1 FOR UPDATE", [booking.id]);
    const answer = store.upsertQuestionAnswer(
      memberId,
      ids.question,
      { notes: "Last draft before completion", rating: 5, skipped: false },
      panelUsername()
    );
    let publication: Promise<boolean> | undefined;
    try {
      await waitForInterviewLock();
      publication = store.publishNotes(
        booking.id,
        ids.panel[0]!,
        "Completed summary",
        panelUsername()
      );
      await waitForInterviewLock("interviews", 2);
      await blocker.query("COMMIT");
      expect(await answer).toBe("saved");
      expect(await publication).toBe(true);
      const before = await persistedState();
      expect(
        await store.upsertQuestionAnswer(
          memberId,
          ids.question,
          { notes: "Too late", rating: 0, skipped: false },
          panelUsername()
        )
      ).toBe("published");
      expect(
        await store.updateFinalSummary(booking.id, ids.panel[0]!, "Too late", panelUsername())
      ).toBe(false);
      expect(await persistedState()).toEqual(before);
      const [saved] = await fixture.database
        .select()
        .from(schema.interviewQuestionAnswers)
        .where(eq(schema.interviewQuestionAnswers.panelMemberId, memberId));
      expect(saved).toMatchObject({ notes: "Last draft before completion", rating: 5 });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled([answer, ...(publication ? [publication] : [])]);
    }
  });
  it("cancels atomically before a queued save without recreating orphan answers", async () => {
    const booking = (await read(() =>
      store.create(ids.application, "technical", input(), "fixture-recruiter")
    ))!;
    const memberId = (await asPanel(() => store.panelMemberIdFor(booking.id, ids.panel[0]!)))!;
    await store.upsertQuestionAnswer(
      memberId,
      ids.question,
      { notes: "Draft to cancel", rating: 4, skipped: false },
      panelUsername()
    );
    const blocker = await fixture.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM interviews WHERE id = $1 FOR UPDATE", [booking.id]);
    const cancellation = store.cancel(ids.application, "technical", "fixture-recruiter");
    let answer: ReturnType<typeof store.upsertQuestionAnswer> | undefined;
    try {
      await waitForInterviewLock();
      answer = store.upsertQuestionAnswer(
        memberId,
        ids.question,
        { notes: "Delayed autosave", rating: 0, skipped: false },
        panelUsername()
      );
      await waitForInterviewLock("interviews", 2);
      await blocker.query("COMMIT");
      expect(await cancellation).toBe("cancelled");
      expect(await answer).toBe("not_found");
      expect(await read(() => store.find(ids.application, "technical"))).toBeUndefined();
      for (const [table, column] of [
        [schema.interviewPanelMembers, schema.interviewPanelMembers.interviewId],
        [schema.interviewQuestionSnapshot, schema.interviewQuestionSnapshot.interviewId],
      ] as const) {
        expect(await fixture.database.select().from(table).where(eq(column, booking.id))).toEqual(
          []
        );
      }
      expect(
        await fixture.database
          .select()
          .from(schema.interviewQuestionAnswers)
          .where(eq(schema.interviewQuestionAnswers.panelMemberId, memberId))
      ).toEqual([]);
      const events = await fixture.database
        .select()
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.entityId, booking.id));
      expect(
        events.filter((row) => row.entityType === "interview" && row.action === "cancelled")
      ).toHaveLength(1);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled([cancellation, ...(answer ? [answer] : [])]);
    }
  });
  it("retains unchanged panel identities and drafts on reschedule, but retires removed memberships", async () => {
    const booking = (await read(() =>
      store.create(ids.application, "technical", input(), "fixture-recruiter")
    ))!;
    const memberId = (await asPanel(() => store.panelMemberIdFor(booking.id, ids.panel[0]!)))!;
    await store.updateFinalSummary(booking.id, ids.panel[0]!, "Existing draft", panelUsername());
    const beforeSnapshot = await fixture.database
      .select()
      .from(schema.interviewQuestionSnapshot)
      .where(eq(schema.interviewQuestionSnapshot.interviewId, booking.id));
    const updated = await read(() =>
      store.update(
        ids.application,
        "technical",
        { ...input(), scheduledAt: "2026-12-11T02:00:00.000Z" },
        "fixture-recruiter"
      )
    );
    expect(updated).toMatchObject({ id: booking.id, scheduledAt: "2026-12-11T02:00:00.000Z" });
    const [persisted] = await fixture.database
      .select()
      .from(schema.interviews)
      .where(eq(schema.interviews.id, booking.id));
    expect(persisted!.calendarRevision).toBe(1);
    expect(
      await fixture.database
        .select()
        .from(schema.interviewQuestionSnapshot)
        .where(eq(schema.interviewQuestionSnapshot.interviewId, booking.id))
    ).toEqual(beforeSnapshot);
    expect(await asPanel(() => store.panelMemberIdFor(booking.id, ids.panel[0]!))).toBe(memberId);
    const members = await fixture.database
      .select()
      .from(schema.interviewPanelMembers)
      .where(eq(schema.interviewPanelMembers.interviewId, booking.id));
    expect(members.find((member) => member.id === memberId)).toMatchObject({
      finalSummary: "Existing draft",
      published: false,
    });
    expect(
      await store.upsertQuestionAnswer(
        memberId,
        ids.question,
        { notes: "Retained member save", rating: 4, skipped: false },
        panelUsername()
      )
    ).toBe("saved");
    await read(() =>
      store.update(
        ids.application,
        "technical",
        { ...input(), scheduledAt: "2026-12-11T02:00:00.000Z", panelMemberIds: [ids.panel[1]!] },
        "fixture-recruiter"
      )
    );
    expect(
      await store.upsertQuestionAnswer(
        memberId,
        ids.question,
        { notes: "Removed member save", rating: 4, skipped: false },
        panelUsername()
      )
    ).toBe("not_found");
    await read(() =>
      store.update(
        ids.application,
        "technical",
        { ...input(), scheduledAt: "2026-12-11T02:00:00.000Z" },
        "fixture-recruiter"
      )
    );
    expect(await asPanel(() => store.panelMemberIdFor(booking.id, ids.panel[0]!))).not.toBe(
      memberId
    );
    expect(
      await store.upsertQuestionAnswer(
        memberId,
        ids.question,
        { notes: "ABA retired member save", rating: 4, skipped: false },
        panelUsername()
      )
    ).toBe("not_found");
  });
  it("allows exactly one of two simultaneous publications and never overwrites the winner", async () => {
    const booking = (await read(() =>
      store.create(ids.application, "technical", input(), "fixture-recruiter")
    ))!;
    const results = await Promise.all([
      store.publishNotes(booking.id, ids.panel[0]!, "First", panelUsername()),
      store.publishNotes(booking.id, ids.panel[0]!, "Second", panelUsername()),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const [member] = await fixture.database
      .select()
      .from(schema.interviewPanelMembers)
      .where(
        eq(
          schema.interviewPanelMembers.id,
          (await asPanel(() => store.panelMemberIdFor(booking.id, ids.panel[0]!)))!
        )
      );
    expect(member!.finalSummary).toBe(results[0] ? "First" : "Second");
  });
  it("rejects answers outside the interview snapshot without persisting hidden rows", async () => {
    const booking = await read(() =>
      store.create(ids.application, "technical", input(), "fixture-recruiter")
    );
    const memberId = (await asPanel(() => store.panelMemberIdFor(booking!.id, ids.panel[0]!)))!;
    const foreign = await insert(
      fixture.database
        .insert(schema.interviewQuestions)
        .values({
          interviewTypeId: ids.type,
          question: "Not adopted",
          appliesToAllRoles: true,
          employeeId: recruiter,
        })
        .returning()
    );
    const answer = { notes: "Synthetic notes", rating: 5, skipped: false };
    for (const questionId of [foreign, 4294967290]) {
      expect(await store.upsertQuestionAnswer(memberId, questionId, answer, panelUsername())).toBe(
        "question_not_in_interview"
      );
    }
    expect(
      await fixture.database
        .select()
        .from(schema.interviewQuestionAnswers)
        .where(eq(schema.interviewQuestionAnswers.panelMemberId, memberId))
    ).toEqual([]);
    expect(await store.upsertQuestionAnswer(memberId, ids.question, answer, panelUsername())).toBe(
      "saved"
    );
    expect(
      await store.upsertQuestionAnswer(
        memberId,
        ids.question,
        { ...answer, skipped: true },
        panelUsername()
      )
    ).toBe("saved");
    expect(
      await fixture.database
        .select()
        .from(schema.interviewQuestionAnswers)
        .where(eq(schema.interviewQuestionAnswers.panelMemberId, memberId))
    ).toMatchObject([{ questionId: ids.question, rating: null, skipped: true }]);
  });
  it.each(["update", "cancel"] as const)(
    "rolls back %s and its dependent rows when audit persistence fails",
    async (operation) => {
      const booking = await read(() =>
        store.create(ids.application, "technical", input(), "fixture-recruiter")
      );
      const member = (
        await fixture.database
          .select()
          .from(schema.interviewPanelMembers)
          .where(eq(schema.interviewPanelMembers.interviewId, booking!.id))
      )[0]!;
      await fixture.database
        .update(schema.interviewPanelMembers)
        .set({ finalSummary: "Synthetic draft" })
        .where(eq(schema.interviewPanelMembers.id, member.id));
      await fixture.database
        .insert(schema.interviewQuestionAnswers)
        .values({
          panelMemberId: member.id,
          questionId: ids.question,
          notes: "Synthetic answer",
          rating: 4,
        })
        .returning();
      const before = await persistedState();
      await failAudit(async () => {
        const mutation =
          operation === "update"
            ? read(() =>
                store.update(
                  ids.application,
                  "technical",
                  { ...input(), scheduledAt: "2026-12-11T02:00:00.000Z" },
                  "fixture-recruiter"
                )
              )
            : store.cancel(ids.application, "technical", "fixture-recruiter");
        await expect(mutation).rejects.toMatchObject({
          cause: { message: "Synthetic audit failure" },
        });
        expect(await persistedState()).toEqual(before);
      });
    }
  );
  it("rolls back the entire new booking when audit persistence fails", async () => {
    const before = await persistedState();
    await failAudit(async () => {
      await expect(
        read(() => store.create(ids.application, "technical", input(), "fixture-recruiter"))
      ).rejects.toMatchObject({ cause: { message: "Synthetic audit failure" } });
      expect(await persistedState()).toEqual(before);
    });
  });
});
