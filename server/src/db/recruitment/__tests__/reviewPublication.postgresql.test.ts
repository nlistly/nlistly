import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { withOperationalScope } from "../../scope/operationalScope.js";
import { loadOrganisationScope } from "../../organisation/organisation.js";
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createReviewStore } from "../review.js";
import { createInterviewStore } from "../interviews.js";
import { createInterviewChatStore } from "../interviewChat.js";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { createApp } from "../../../http/app.js";
import { createConnectionAwareDatabase } from "../../readSnapshot.js";
import { publishNotesPredicate, reviewResultsPredicate } from "../notificationTasks.js";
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

describe.skipIf(!url)("review publication/lifecycle on owned PostgreSQL", () => {
  let fixture: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let ids: { application: number; interview: number; member: number; question: number };
  let store: ReturnType<typeof createReviewStore>;
  let reviewActorId: number;
  const read = async <T>(action: () => T) =>
    withOperationalScope(await loadOrganisationScope(fixture.database, "fixture-manager"), action);
  const insert = async (query: PromiseLike<Array<{ id: number }>>) => Number((await query)[0].id);
  beforeAll(async () => {
    fixture = await createRecruitmentPostgresFixture(url!);
    state.database = createConnectionAwareDatabase(fixture.database, (action) =>
      fixture.database.transaction(action, {
        isolationLevel: "repeatable read",
        accessMode: "read only",
      })
    );
    store = createReviewStore(fixture.database);
    for (const [namecode, securityRole] of [
      ["fixture-manager", "manager"],
      ["first-manager", "manager"],
      ["second-manager", "manager"],
      ["fixture-recruiter", "recruiter"],
      ["fixture-admin", "admin"],
    ] as const) {
      const employeeId = await insert(
        fixture.database
          .insert(schema.employees)
          .values({
            firstName: "Fixture",
            lastName: namecode,
            namecode,
            securityRole,
            disabled: false,
            orgUnitId: 1,
          })
          .returning()
      );
      if (namecode === "fixture-manager") reviewActorId = employeeId;
      await fixture.database
        .insert(schema.employeeOrgScopeGrants)
        .values({ employeeId, orgUnitId: 1, includeDescendants: false })
        .returning();
    }
  }, 120000);
  afterAll(async () => fixture?.cleanup());
  beforeEach(async () => {
    const db = fixture.database;
    const suffix = `${Date.now()}-${Math.random()}`;
    const band = await insert(
      db
        .insert(schema.payBands)
        .values({ name: `Review band ${suffix}` })
        .returning()
    );
    const discipline = await insert(
      db
        .insert(schema.disciplines)
        .values({ name: `Review discipline ${suffix}` })
        .returning()
    );
    const competency = await insert(
      db
        .insert(schema.competencies)
        .values({ name: `Review competency ${suffix}`, disciplineId: discipline })
        .returning()
    );
    const role = await insert(
      db
        .insert(schema.roles)
        .values({
          name: `Review role ${suffix}`,
          title: "Synthetic",
          payBandId: band,
          competencyId: competency,
        })
        .returning()
    );
    const location = await insert(
      db
        .insert(schema.locations)
        .values({ name: `Review office ${suffix}` })
        .returning()
    );
    const status = await insert(
      db
        .insert(schema.rarStatuses)
        .values({ name: `Review status ${suffix}`, stage: "start", sortOrder: 0 })
        .returning()
    );
    const rar = await insert(
      db
        .insert(schema.rars)
        .values({
          link: "https://example.test/review",
          quantity: 1,
          roleId: role,
          locationId: location,
          statusId: status,
          createdByEmployeeId: reviewActorId,
          orgUnitId: 1,
          hiringManagerEmployeeId: null,
        })
        .returning()
    );
    const profile = await insert(
      db
        .insert(schema.applicantProfiles)
        .values({ firstName: "Synthetic", lastName: `Review ${suffix}` })
        .returning()
    );
    const [workflow] = await db
      .select()
      .from(schema.workflowStates)
      .where(eq(schema.workflowStates.name, "Technical interview"));
    const application = await insert(
      db
        .insert(schema.rarApplicants)
        .values({ rarId: rar, applicantProfileId: profile, workflowStateId: workflow!.id })
        .returning()
    );
    const [type] = await db
      .select()
      .from(schema.interviewTypes)
      .where(eq(schema.interviewTypes.name, "technical"));
    const room = await insert(
      db
        .insert(schema.locationRooms)
        .values({ locationId: location, name: "Synthetic review room" })
        .returning()
    );
    const interview = await insert(
      db
        .insert(schema.interviews)
        .values({
          rarApplicantId: application,
          interviewTypeId: type!.id,
          roomId: room,
          scheduledAt: new Date("2026-12-10T02:00:00Z"),
        })
        .returning()
    );
    const employee = await insert(
      db
        .insert(schema.employees)
        .values({
          firstName: "Synthetic",
          lastName: "Review panel",
          namecode: `review-panel-${suffix}`,
          securityRole: "user",
          disabled: false,
          orgUnitId: 1,
        })
        .returning()
    );
    const member = await insert(
      db
        .insert(schema.interviewPanelMembers)
        .values({
          interviewId: interview,
          employeeId: employee,
          published: false,
          finalSummary: "PRIVATE_DRAFT_SUMMARY",
        })
        .returning()
    );
    const question = await insert(
      db
        .insert(schema.interviewQuestions)
        .values({
          interviewTypeId: type!.id,
          question: "Adopted review question",
          appliesToAllRoles: true,
          employeeId: reviewActorId,
        })
        .returning()
    );
    await db
      .insert(schema.interviewQuestionSnapshot)
      .values({ interviewId: interview, questionId: question })
      .returning();
    await db
      .insert(schema.interviewQuestionAnswers)
      .values({
        panelMemberId: member,
        questionId: question,
        rating: 4,
        notes: "PRIVATE_DRAFT_ANSWER",
      })
      .returning();
    ids = { application, interview, member, question };
  });
  async function snapshot() {
    const db = fixture.database;
    return {
      applications: await db.select().from(schema.rarApplicants).orderBy(schema.rarApplicants.id),
      interviews: await db.select().from(schema.interviews).orderBy(schema.interviews.id),
      members: await db
        .select()
        .from(schema.interviewPanelMembers)
        .orderBy(schema.interviewPanelMembers.id),
      answers: await db
        .select()
        .from(schema.interviewQuestionAnswers)
        .orderBy(schema.interviewQuestionAnswers.id),
      questions: await db
        .select()
        .from(schema.interviewQuestionSnapshot)
        .orderBy(schema.interviewQuestionSnapshot.id),
      decisions: await db
        .select()
        .from(schema.interviewReviewDecisions)
        .orderBy(schema.interviewReviewDecisions.id),
      overrides: await db
        .select()
        .from(schema.interviewReviewOverrides)
        .orderBy(schema.interviewReviewOverrides.id),
      messages: await db
        .select()
        .from(schema.interviewChatMessages)
        .orderBy(schema.interviewChatMessages.id),
      audits: await db.select().from(schema.auditEvents).orderBy(schema.auditEvents.id),
    };
  }

  it("opens review with all notes outstanding without publishing or exposing private drafts", async () => {
    const before = await snapshot();
    const review = await store.forceReview(
      ids.application,
      "technical",
      "Panelists are unavailable.",
      "fixture-manager"
    );
    expect(review).toMatchObject({
      allSubmitted: false,
      submittedCount: 0,
      panelSize: 1,
      decision: null,
      reviewOverride: {
        employeeId: reviewActorId,
        reason: "Panelists are unavailable.",
        bypassedPanelMemberIds: [ids.member],
      },
    });
    expect(JSON.stringify(review)).not.toMatch(/PRIVATE_DRAFT_/);
    expect(review?.questions[0]?.answers).toEqual([]);
    expect(review?.panelMembers[0]).toMatchObject({ submitted: false, finalSummary: null });
    const after = await snapshot();
    expect(after.members).toEqual(before.members);
    expect(after.answers).toEqual(before.answers);
    expect(after.applications).toEqual(before.applications);
    expect(after.decisions).toEqual(before.decisions);
    expect(after.audits.slice(before.audits.length)).toMatchObject([
      {
        entityType: "interview_review_override",
        entityId: ids.interview,
        action: "review_opened",
        changedByEmployeeId: reviewActorId,
        details: { reason: "Panelists are unavailable.", bypassedPanelMemberIds: [ids.member] },
      },
    ]);
    const reread = await read(() => store.get(ids.application, "technical"));
    expect(reread?.reviewOverride).toEqual(review?.reviewOverride);
  });

  it("permits a decision after an explicit override while late notes and chat remain available beforehand", async () => {
    await store.forceReview(
      ids.application,
      "technical",
      "Review must proceed without the panel.",
      "fixture-manager"
    );
    const [member] = await fixture.database
      .select()
      .from(schema.interviewPanelMembers)
      .where(eq(schema.interviewPanelMembers.id, ids.member));
    const [employee] = await fixture.database
      .select()
      .from(schema.employees)
      .where(eq(schema.employees.id, member!.employeeId));
    const panel = createInterviewStore(fixture.database);
    const chat = createInterviewChatStore(fixture.database);
    expect(
      await panel.upsertQuestionAnswer(
        ids.member,
        ids.question,
        { notes: "LATE_PRIVATE_DRAFT", rating: 2, skipped: false },
        employee!.namecode!
      )
    ).toBe("saved");
    expect(
      await panel.updateFinalSummary(
        ids.interview,
        member!.employeeId,
        "LATE_PRIVATE_SUMMARY",
        employee!.namecode!
      )
    ).toBe(true);
    expect(
      await chat.send(ids.interview, employee!.namecode!, {
        body: "Still available before the decision.",
        clientMessageId: randomUUID(),
      })
    ).toMatchObject({ employeeId: member!.employeeId });
    const review = await store.recordDecision(
      ids.application,
      "technical",
      { decision: "proceed", note: "Proceeding with incomplete evidence." },
      "fixture-manager"
    );
    expect(review).toMatchObject({
      allSubmitted: false,
      submittedCount: 0,
      decision: { decision: "proceed" },
      workflowStateName: "Soft-skills interview",
    });
    expect(JSON.stringify(review)).not.toMatch(/LATE_PRIVATE_/);
    expect(review?.panelMembers[0]?.submitted).toBe(false);
  });

  it.each(["answer", "summary", "publish", "chat"] as const)(
    "closes an unfinished panelist's %s after a terminal decision without publishing drafts",
    async (action) => {
      await store.forceReview(
        ids.application,
        "technical",
        "Proceed with incomplete evidence.",
        "fixture-manager"
      );
      await store.recordDecision(
        ids.application,
        "technical",
        { decision: "proceed", note: null },
        "fixture-manager"
      );
      const [member] = await fixture.database
        .select()
        .from(schema.interviewPanelMembers)
        .where(eq(schema.interviewPanelMembers.id, ids.member));
      const [employee] = await fixture.database
        .select()
        .from(schema.employees)
        .where(eq(schema.employees.id, member!.employeeId));
      const panel = createInterviewStore(fixture.database);
      const chat = createInterviewChatStore(fixture.database);
      const before = await snapshot();
      const writes = {
        answer: () =>
          panel.upsertQuestionAnswer(
            ids.member,
            ids.question,
            { notes: "TOO_LATE", rating: 5, skipped: false },
            employee!.namecode!
          ),
        summary: () =>
          panel.updateFinalSummary(
            ids.interview,
            member!.employeeId,
            "TOO_LATE",
            employee!.namecode!
          ),
        publish: () =>
          panel.publishNotes(ids.interview, member!.employeeId, "TOO_LATE", employee!.namecode!),
        chat: () =>
          chat.send(ids.interview, employee!.namecode!, {
            body: "TOO_LATE",
            clientMessageId: randomUUID(),
          }),
      };
      await expect(writes[action]()).rejects.toMatchObject({
        status: 409,
        code: "interview_review_decided",
      });
      expect(await snapshot()).toEqual(before);
      expect((await chat.list(ids.interview, employee!.namecode!, 0))?.canSend).toBe(false);
    }
  );

  it("projects review lifecycle flags to the author's interview without faking publication", async () => {
    const [member] = await fixture.database
      .select()
      .from(schema.interviewPanelMembers)
      .where(eq(schema.interviewPanelMembers.id, ids.member));
    const [employee] = await fixture.database
      .select()
      .from(schema.employees)
      .where(eq(schema.employees.id, member!.employeeId));
    const panel = createInterviewStore(fixture.database);
    const own = async () =>
      withOperationalScope(await loadOrganisationScope(fixture.database, employee!.namecode!), () =>
        panel.listByPanelMember(member!.employeeId)
      );
    expect((await own()).find((interview) => interview.id === ids.interview)).toMatchObject({
      reviewOpened: false,
      reviewDecided: false,
      isComplete: false,
    });
    await store.forceReview(
      ids.application,
      "technical",
      "Proceed with incomplete evidence.",
      "fixture-manager"
    );
    expect((await own()).find((interview) => interview.id === ids.interview)).toMatchObject({
      reviewOpened: true,
      reviewDecided: false,
      publishedCount: 0,
      isComplete: false,
    });
    await store.recordDecision(
      ids.application,
      "technical",
      { decision: "proceed", note: null },
      "fixture-manager"
    );
    const interview = (await own()).find((interview) => interview.id === ids.interview);
    expect(interview).toMatchObject({
      reviewOpened: true,
      reviewDecided: true,
      publishedCount: 0,
      isComplete: false,
    });
    expect(interview?.panelMembers.find((m) => m.id === member!.employeeId)).toMatchObject({
      published: false,
      finalSummary: "PRIVATE_DRAFT_SUMMARY",
    });
  });

  it.each(["reschedule", "cancel"] as const)(
    "refuses to %s an opened review even when nobody has published",
    async (action) => {
      await store.forceReview(
        ids.application,
        "technical",
        "Review has started.",
        "fixture-manager"
      );
      const [interview] = await fixture.database
        .select()
        .from(schema.interviews)
        .where(eq(schema.interviews.id, ids.interview));
      const [room] = await fixture.database
        .select()
        .from(schema.locationRooms)
        .where(eq(schema.locationRooms.id, interview!.roomId));
      const [member] = await fixture.database
        .select()
        .from(schema.interviewPanelMembers)
        .where(eq(schema.interviewPanelMembers.id, ids.member));
      const panel = createInterviewStore(fixture.database);
      const before = await snapshot();
      const operation =
        action === "cancel"
          ? panel.cancel(ids.application, "technical", "fixture-manager")
          : panel.update(
              ids.application,
              "technical",
              {
                scheduledAt: interview!.scheduledAt.toISOString(),
                locationId: room!.locationId,
                roomId: room!.id,
                panelMemberIds: [member!.employeeId],
              },
              "fixture-manager"
            );
      await expect(operation).rejects.toMatchObject({
        status: 409,
        code: "interview_review_opened",
      });
      expect(await snapshot()).toEqual(before);
    }
  );

  it("puts forced reviews in the shared review queue while late-note tasks stop only at decision", async () => {
    const [member] = await fixture.database
      .select()
      .from(schema.interviewPanelMembers)
      .where(eq(schema.interviewPanelMembers.id, ids.member));
    const ready = () =>
      fixture.database
        .select({ id: schema.interviews.id })
        .from(schema.interviews)
        .innerJoin(
          schema.interviewTypes,
          eq(schema.interviewTypes.id, schema.interviews.interviewTypeId)
        )
        .where(and(eq(schema.interviews.id, ids.interview), reviewResultsPredicate()));
    const outstanding = () =>
      fixture.database
        .select({ id: schema.interviews.id })
        .from(schema.interviews)
        .innerJoin(
          schema.interviewPanelMembers,
          eq(schema.interviewPanelMembers.interviewId, schema.interviews.id)
        )
        .where(
          and(
            eq(schema.interviews.id, ids.interview),
            publishNotesPredicate(member!.employeeId, new Date("2027-01-01T00:00:00Z"))
          )
        );
    expect(await ready()).toEqual([]);
    expect(await outstanding()).toHaveLength(1);
    await store.forceReview(
      ids.application,
      "technical",
      "Proceed with incomplete evidence.",
      "fixture-manager"
    );
    expect(await ready()).toEqual([{ id: ids.interview }]);
    expect(await outstanding()).toHaveLength(1);
    await store.recordDecision(
      ids.application,
      "technical",
      { decision: "proceed", note: null },
      "fixture-manager"
    );
    expect(await ready()).toEqual([]);
    expect(await outstanding()).toEqual([]);
  });

  it.each(["technical", "soft-skills"] as const)(
    "opens a partially submitted three-person %s review without exposing the other drafts",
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
      const [interviewType] = await fixture.database
        .select()
        .from(schema.interviewTypes)
        .where(eq(schema.interviewTypes.name, type));
      await fixture.database
        .update(schema.rarApplicants)
        .set({ workflowStateId: workflow!.id })
        .where(eq(schema.rarApplicants.id, ids.application));
      await fixture.database
        .update(schema.interviews)
        .set({ interviewTypeId: interviewType!.id })
        .where(eq(schema.interviews.id, ids.interview));
      await fixture.database
        .update(schema.interviewQuestions)
        .set({ interviewTypeId: interviewType!.id })
        .where(eq(schema.interviewQuestions.id, ids.question));
      const completedEmployee = await insert(
        fixture.database
          .insert(schema.employees)
          .values({
            firstName: "Submitted",
            lastName: "Reviewer",
            securityRole: "user",
            disabled: false,
            orgUnitId: 1,
          })
          .returning()
      );
      const completed = await insert(
        fixture.database
          .insert(schema.interviewPanelMembers)
          .values({
            interviewId: ids.interview,
            employeeId: completedEmployee,
            published: true,
            finalSummary: "Published summary.",
          })
          .returning()
      );
      const pendingEmployee = await insert(
        fixture.database
          .insert(schema.employees)
          .values({
            firstName: "Outstanding",
            lastName: "Reviewer",
            securityRole: "user",
            disabled: false,
            orgUnitId: 1,
          })
          .returning()
      );
      const pending = await insert(
        fixture.database
          .insert(schema.interviewPanelMembers)
          .values({
            interviewId: ids.interview,
            employeeId: pendingEmployee,
            published: false,
            finalSummary: "OTHER_PRIVATE_DRAFT",
          })
          .returning()
      );
      await fixture.database
        .insert(schema.interviewQuestionAnswers)
        .values([
          {
            panelMemberId: completed,
            questionId: ids.question,
            rating: 4,
            notes: "Published evidence.",
          },
          {
            panelMemberId: pending,
            questionId: ids.question,
            rating: 0,
            notes: "OTHER_PRIVATE_DRAFT",
          },
        ])
        .returning();
      const review = await store.forceReview(
        ids.application,
        type,
        "  Panelists unavailable.  ",
        "fixture-admin"
      );
      expect(review).toMatchObject({
        allSubmitted: false,
        submittedCount: 1,
        panelSize: 3,
        reviewOverride: {
          reason: "Panelists unavailable.",
          bypassedPanelMemberIds: [ids.member, pending],
        },
      });
      expect(review?.questions[0]?.answers).toEqual([
        { panelMemberId: completed, rating: 4, skipped: false, notes: "Published evidence." },
      ]);
      expect(JSON.stringify(review)).not.toMatch(/PRIVATE_DRAFT/);
      expect(
        await store.recordDecision(
          ids.application,
          type,
          { decision: "proceed", note: null },
          "fixture-admin"
        )
      ).toMatchObject({ decision: { decision: "proceed" }, submittedCount: 1 });
    }
  );

  it("allows a late panelist to explicitly publish after override, retaining the override's original audit", async () => {
    const opened = await store.forceReview(
      ids.application,
      "technical",
      "Proceeding while awaiting a late submission.",
      "fixture-manager"
    );
    const [member] = await fixture.database
      .select()
      .from(schema.interviewPanelMembers)
      .where(eq(schema.interviewPanelMembers.id, ids.member));
    const [employee] = await fixture.database
      .select()
      .from(schema.employees)
      .where(eq(schema.employees.id, member!.employeeId));
    expect(
      await createInterviewStore(fixture.database).publishNotes(
        ids.interview,
        member!.employeeId,
        "Late published summary.",
        employee!.namecode!
      )
    ).toBe(true);
    const review = await read(() => store.get(ids.application, "technical"));
    expect(review).toMatchObject({
      allSubmitted: true,
      submittedCount: 1,
      reviewOverride: opened!.reviewOverride,
    });
    expect(review?.questions[0]?.answers).toMatchObject([{ panelMemberId: ids.member, rating: 4 }]);
    expect(
      (await createInterviewChatStore(fixture.database).list(ids.interview, employee!.namecode!, 0))
        ?.canSend
    ).toBe(false);
  });

  it("refuses unprivileged and out-of-scope override writers without changing any interview data", async () => {
    await insert(
      fixture.database
        .insert(schema.employees)
        .values({
          firstName: "Out of scope",
          lastName: "Manager",
          namecode: "no-review-scope",
          securityRole: "manager",
          disabled: false,
          orgUnitId: 1,
        })
        .returning()
    );
    const [member] = await fixture.database
      .select()
      .from(schema.interviewPanelMembers)
      .where(eq(schema.interviewPanelMembers.id, ids.member));
    const [employee] = await fixture.database
      .select()
      .from(schema.employees)
      .where(eq(schema.employees.id, member!.employeeId));
    const before = await snapshot();
    for (const username of ["fixture-recruiter", employee!.namecode!]) {
      await expect(
        store.forceReview(ids.application, "technical", "Not authorised.", username)
      ).rejects.toMatchObject({ status: 403 });
    }
    expect(
      await store.forceReview(ids.application, "technical", "Not in scope.", "no-review-scope")
    ).toBeUndefined();
    expect(await snapshot()).toEqual(before);
  });

  it("keeps the first override immutable and rejects reopening after a decision", async () => {
    await store.forceReview(
      ids.application,
      "technical",
      "Original audited reason.",
      "fixture-manager"
    );
    const before = await snapshot();
    await expect(
      store.forceReview(ids.application, "technical", "Replacement reason.", "fixture-admin")
    ).rejects.toMatchObject({ status: 409, code: "review_already_opened" });
    expect(await snapshot()).toEqual(before);
    await store.recordDecision(
      ids.application,
      "technical",
      { decision: "proceed", note: null },
      "fixture-manager"
    );
    const decided = await snapshot();
    await expect(
      store.forceReview(ids.application, "technical", "Reopen decided interview.", "fixture-admin")
    ).rejects.toMatchObject({ status: 409, code: "review_already_decided" });
    expect(await snapshot()).toEqual(decided);
  });

  it("rolls back the override itself if its audit fails", async () => {
    const before = await snapshot();
    await fixture.pool.query(
      "CREATE OR REPLACE FUNCTION override_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.action='review_opened' THEN RAISE EXCEPTION USING MESSAGE='Synthetic override audit failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER override_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION override_audit_fail_function()"
    );
    try {
      await expect(
        store.forceReview(ids.application, "technical", "Must be audited.", "fixture-manager")
      ).rejects.toMatchObject({ cause: { message: "Synthetic override audit failure" } });
      expect(await snapshot()).toEqual(before);
    } finally {
      await fixture.pool.query("DROP TRIGGER override_audit_fail ON audit_events");
    }
  });

  it.each(["fixture-manager", "fixture-admin"])(
    "exercises %s through authenticated mounted routes and the real PostgreSQL stores",
    async (username) => {
      const app = createApp({
        databaseCheck: async () => {
          await fixture.pool.query("SELECT 1");
          return true;
        },
        authenticate: (req, _res, next) => {
          req.logIn(
            {
              uid: req.body.username,
              displayName: "Synthetic fixture",
              memberOf: ["cn=nlistly-users"],
              authorizedByGroupSearch: true,
            },
            next
          );
        },
      });
      const agent = request.agent(app);
      await agent
        .post("/api/auth/login")
        .send({ username, password: "synthetic-fixture" })
        .expect(200);
      const path = `/api/applicants/${ids.application}/interview-review/technical`;
      const initial = await agent.get(path).expect(200);
      expect(initial.body).toMatchObject({
        submittedCount: 0,
        allSubmitted: false,
        reviewOverride: null,
      });
      expect(JSON.stringify(initial.body)).not.toMatch(/PRIVATE_DRAFT/);
      const opened = await agent
        .post(`${path}/force-review`)
        .send({ reason: "Mounted-route review override." })
        .expect(200);
      expect(opened.body).toMatchObject({
        submittedCount: 0,
        allSubmitted: false,
        reviewOverride: { reason: "Mounted-route review override." },
      });
      expect((await agent.get(path).expect(200)).body.reviewOverride).toEqual(
        opened.body.reviewOverride
      );
      const [member] = await fixture.database
        .select()
        .from(schema.interviewPanelMembers)
        .where(eq(schema.interviewPanelMembers.id, ids.member));
      const [employee] = await fixture.database
        .select()
        .from(schema.employees)
        .where(eq(schema.employees.id, member!.employeeId));
      const panel = request.agent(app);
      await panel
        .post("/api/auth/login")
        .send({ username: employee!.namecode!, password: "synthetic-fixture" })
        .expect(200);
      await panel.post(`${path}/force-review`).send({ reason: "Not authorised." }).expect(403);
      const details = await panel.get(`/api/interviews/${ids.interview}`).expect(200);
      expect(details.body).toMatchObject({ reviewOpened: true, reviewDecided: false });
      await agent.post(`${path}/decision`).send({ decision: "proceed" }).expect(200);
      expect((await panel.get(`/api/interviews/${ids.interview}`).expect(200)).body).toMatchObject({
        reviewDecided: true,
      });
      expect(
        (await panel.get(`/api/interviews/${ids.interview}/chat`).expect(200)).body.canSend
      ).toBe(false);
      const closed = await panel
        .post(`/api/interviews/${ids.interview}/chat`)
        .send({ body: "Too late.", clientMessageId: randomUUID() })
        .expect(409);
      expect(closed.body.code).toBe("interview_review_decided");
      expect(JSON.stringify((await agent.get(path).expect(200)).body)).not.toMatch(/PRIVATE_DRAFT/);
    }
  );

  it("does not return historical answer rows outside the adopted snapshot or private drafts", async () => {
    await fixture.database
      .update(schema.interviewPanelMembers)
      .set({ published: true, finalSummary: "Completed summary" })
      .where(eq(schema.interviewPanelMembers.id, ids.member));
    const [interview] = await fixture.database
      .select()
      .from(schema.interviews)
      .where(eq(schema.interviews.id, ids.interview));
    const foreign = await insert(
      fixture.database
        .insert(schema.interviewQuestions)
        .values({
          interviewTypeId: interview!.interviewTypeId,
          question: "HISTORICAL_UNADOPTED_QUESTION",
          appliesToAllRoles: true,
          employeeId: reviewActorId,
        })
        .returning()
    );
    await fixture.database
      .insert(schema.interviewQuestionAnswers)
      .values({
        panelMemberId: ids.member,
        questionId: foreign,
        rating: 5,
        notes: "HISTORICAL_UNADOPTED_ANSWER",
      })
      .returning();
    const employee = await insert(
      fixture.database
        .insert(schema.employees)
        .values({ firstName: "Private", lastName: "Synthetic draft panel" })
        .returning()
    );
    const privateMember = await insert(
      fixture.database
        .insert(schema.interviewPanelMembers)
        .values({
          interviewId: ids.interview,
          employeeId: employee,
          published: false,
          finalSummary: "UNPUBLISHED_SUMMARY_SENTINEL",
        })
        .returning()
    );
    await fixture.database
      .insert(schema.interviewQuestionAnswers)
      .values({
        panelMemberId: privateMember,
        questionId: ids.question,
        rating: 0,
        notes: "UNPUBLISHED_ANSWER_SENTINEL",
      })
      .returning();
    const review = await read(() => store.get(ids.application, "technical"));
    expect(review?.questions.map((question) => question.questionId)).toEqual([ids.question]);
    expect(review?.questions[0]?.answers).toMatchObject([{ panelMemberId: ids.member, rating: 4 }]);
    expect(review?.questions[0]?.answers).toHaveLength(1);
    expect(
      review?.panelMembers.find((member) => member.panelMemberId === privateMember)
    ).toMatchObject({ employeeId: employee, submitted: false, finalSummary: null });
    expect(JSON.stringify(review)).not.toMatch(/HISTORICAL_UNADOPTED|UNPUBLISHED_/);
    expect(
      await fixture.database
        .select()
        .from(schema.interviewQuestionAnswers)
        .where(eq(schema.interviewQuestionAnswers.questionId, foreign))
    ).toHaveLength(1);
  });

  it.each([
    ["technical", "proceed", "Soft-skills interview"],
    ["technical", "not_proceed", "Rejected - Technical interview"],
    ["soft-skills", "proceed", "Final assessment"],
    ["soft-skills", "not_proceed", "Rejected - Soft-skills interview"],
  ] as const)(
    "persists %s %s with workflow and both audits atomically",
    async (type, decision, targetName) => {
      const beforeName = type === "technical" ? "Technical interview" : "Soft-skills interview";
      const [workflow] = await fixture.database
        .select()
        .from(schema.workflowStates)
        .where(eq(schema.workflowStates.name, beforeName));
      const [interviewType] = await fixture.database
        .select()
        .from(schema.interviewTypes)
        .where(eq(schema.interviewTypes.name, type));
      await fixture.database
        .update(schema.rarApplicants)
        .set({ workflowStateId: workflow!.id })
        .where(eq(schema.rarApplicants.id, ids.application));
      await fixture.database
        .update(schema.interviews)
        .set({ interviewTypeId: interviewType!.id })
        .where(eq(schema.interviews.id, ids.interview));
      await fixture.database
        .update(schema.interviewPanelMembers)
        .set({ published: true })
        .where(eq(schema.interviewPanelMembers.id, ids.member));
      const before = await snapshot();
      const review = await store.recordDecision(
        ids.application,
        type,
        { decision, note: "Synthetic terminal note" },
        "fixture-manager"
      );
      expect(review).toMatchObject({
        workflowStateName: targetName,
        allSubmitted: true,
        decision: { decision, note: "Synthetic terminal note", employeeId: reviewActorId },
      });
      const after = await snapshot();
      expect(after.decisions.slice(before.decisions.length)).toMatchObject([
        { interviewId: ids.interview, decision, employeeId: reviewActorId },
      ]);
      expect(
        after.audits.slice(before.audits.length).map((row) => ({
          entityType: row.entityType,
          entityId: row.entityId,
          action: row.action,
          changedBy: row.changedBy,
          details: row.details,
        }))
      ).toEqual([
        {
          entityType: "rar_applicant",
          entityId: ids.application,
          action: "workflow_state_changed",
          changedBy: "fixture-manager",
          details: { before: { workflowState: beforeName }, after: { workflowState: targetName } },
        },
        {
          entityType: "interview_review_decision",
          entityId: ids.interview,
          action: "decided",
          changedBy: "fixture-manager",
          details: {
            decision,
            note: "Synthetic terminal note",
            workflowStateBefore: beforeName,
            workflowStateAfter: targetName,
          },
        },
      ]);
      const [application] = await fixture.database
        .select()
        .from(schema.rarApplicants)
        .where(eq(schema.rarApplicants.id, ids.application));
      const [target] = await fixture.database
        .select()
        .from(schema.workflowStates)
        .where(eq(schema.workflowStates.name, targetName));
      expect(application!.workflowStateId).toBe(target!.id);
    }
  );

  it.each(["workflow_state_changed", "decided"])(
    "rolls back all persisted rows when the %s audit fails",
    async (action) => {
      await fixture.database
        .update(schema.interviewPanelMembers)
        .set({ published: true })
        .where(eq(schema.interviewPanelMembers.id, ids.member));
      const before = await snapshot();
      await fixture.pool.query(
        `CREATE OR REPLACE FUNCTION review_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.action='${action}' THEN RAISE EXCEPTION USING MESSAGE='Synthetic review audit failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER review_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION review_audit_fail_function()`
      );
      try {
        await expect(
          store.recordDecision(
            ids.application,
            "technical",
            { decision: "proceed", note: null },
            "fixture-manager"
          )
        ).rejects.toMatchObject({ cause: { message: "Synthetic review audit failure" } });
        expect(await snapshot()).toEqual(before);
      } finally {
        await fixture.pool.query("DROP TRIGGER review_audit_fail ON audit_events");
      }
    }
  );

  async function waitForLock(table: "rar_applicants" | "interviews" | "lifecycle", minimum = 1) {
    const tables = table === "lifecycle" ? ["rar_applicants", "interviews"] : [table];
    for (let attempt = 0; attempt < 100; attempt++) {
      // Later real writers queue at the organisation authority guard; prove
      // the complete chain without pretending all crossed that guard already.
      const { rows: rows } = await fixture.pool.query(
        'SELECT DISTINCT waiting.pid AS "transactionId", relation.name AS "tableName" FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from \'(?i)(?:from|into|update) "?([a-z_]+)\') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type=\'Lock\' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name = ANY($2::text[])',
        [fixture.schemaName, [...tables, "organisation_control"]]
      );
      const waits = rows as Array<{ transactionId: string; tableName: string }>;
      if (
        waits.some((wait) => tables.includes(wait.tableName)) &&
        new Set(waits.map((wait) => String(wait.transactionId))).size >= minimum
      )
        return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Expected ${minimum} actual PostgreSQL ${table} lock waiter(s)`);
  }

  it.each(["answer", "summary", "publish", "chat"] as const)(
    "serializes a terminal decision ahead of a queued late %s writer",
    async (operation) => {
      await store.forceReview(
        ids.application,
        "technical",
        "Awaiting outstanding notes.",
        "fixture-manager"
      );
      const [member] = await fixture.database
        .select()
        .from(schema.interviewPanelMembers)
        .where(eq(schema.interviewPanelMembers.id, ids.member));
      const [employee] = await fixture.database
        .select()
        .from(schema.employees)
        .where(eq(schema.employees.id, member!.employeeId));
      const panel = createInterviewStore(fixture.database);
      const before = await snapshot();
      const blocker = await fixture.pool.connect();
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM interviews WHERE id = $1 FOR UPDATE", [ids.interview]);
      const decision = store
        .recordDecision(
          ids.application,
          "technical",
          { decision: "proceed", note: null },
          "fixture-manager"
        )
        .then(
          (value) => ({ value }),
          (error) => ({ error })
        );
      let lateWriter: Promise<unknown> | undefined;
      try {
        await waitForLock("interviews");
        const write =
          operation === "answer"
            ? panel.upsertQuestionAnswer(
                ids.member,
                ids.question,
                { notes: "Queued late answer.", rating: 1, skipped: false },
                employee!.namecode!
              )
            : operation === "summary"
              ? panel.updateFinalSummary(
                  ids.interview,
                  member!.employeeId,
                  "Queued late summary.",
                  employee!.namecode!
                )
              : operation === "publish"
                ? panel.publishNotes(
                    ids.interview,
                    member!.employeeId,
                    "Queued late submission.",
                    employee!.namecode!
                  )
                : createInterviewChatStore(fixture.database).send(
                    ids.interview,
                    employee!.namecode!,
                    { body: "Queued late message.", clientMessageId: randomUUID() }
                  );
        lateWriter = write.then(
          (value) => ({ value }),
          (error) => ({ error })
        );
        await waitForLock("interviews", 2);
        await blocker.query("COMMIT");
        expect(await decision).toMatchObject({ value: { decision: { decision: "proceed" } } });
        expect(await lateWriter).toMatchObject({
          error: { status: 409, code: "interview_review_decided" },
        });
        const after = await snapshot();
        for (const key of ["members", "answers", "messages", "overrides"] as const)
          expect(after[key]).toEqual(before[key]);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await decision;
        await lateWriter;
      }
    },
    10000
  );

  it.each(["technical", "soft-skills"] as const)(
    "does not overwrite workflow moved concurrently out of the %s stage",
    async (type) => {
      const [interviewType] = await fixture.database
        .select()
        .from(schema.interviewTypes)
        .where(eq(schema.interviewTypes.name, type));
      const [current] = await fixture.database
        .select()
        .from(schema.workflowStates)
        .where(
          eq(
            schema.workflowStates.name,
            type === "technical" ? "Technical interview" : "Soft-skills interview"
          )
        );
      const [target] = await fixture.database
        .select()
        .from(schema.workflowStates)
        .where(eq(schema.workflowStates.name, "Final assessment"));
      await fixture.database
        .update(schema.interviews)
        .set({ interviewTypeId: interviewType!.id })
        .where(eq(schema.interviews.id, ids.interview));
      await fixture.database
        .update(schema.rarApplicants)
        .set({ workflowStateId: current!.id })
        .where(eq(schema.rarApplicants.id, ids.application));
      await fixture.database
        .update(schema.interviewPanelMembers)
        .set({ published: true })
        .where(eq(schema.interviewPanelMembers.id, ids.member));
      const blocker = await fixture.pool.connect();
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM rar_applicants WHERE id = $1 FOR UPDATE", [
        ids.application,
      ]);
      const pending = store
        .recordDecision(
          ids.application,
          type,
          { decision: "not_proceed", note: null },
          "fixture-manager"
        )
        .then(
          (value) => ({ value }),
          (error) => ({ error })
        );
      try {
        await waitForLock("rar_applicants");
        await blocker.query('UPDATE rar_applicants SET "workflowStateId" = $1 WHERE id = $2', [
          target!.id,
          ids.application,
        ]);
        await blocker.query("COMMIT");
        const before = await snapshot();
        expect(await pending).toMatchObject({
          error: {
            status: 409,
            code: "review_stage_changed",
            message: `The applicant is no longer in the ${type === "technical" ? "technical interview" : "soft-skills interview"} stage.`,
          },
        });
        expect(await snapshot()).toEqual(before);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await pending;
      }
    },
    10000
  );

  it("rechecks a queued decision after the real last-member publication commits", async () => {
    const [member] = await fixture.database
      .select()
      .from(schema.interviewPanelMembers)
      .where(eq(schema.interviewPanelMembers.id, ids.member));
    const blocker = await fixture.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM interviews WHERE id = $1 FOR UPDATE", [ids.interview]);
    const publication = createInterviewStore().publishNotes(
      ids.interview,
      member!.employeeId,
      "Completed concurrent summary",
      (
        await fixture.database
          .select()
          .from(schema.employees)
          .where(eq(schema.employees.id, member!.employeeId))
      )[0]!.namecode!
    );
    let decision: ReturnType<typeof store.recordDecision> | undefined;
    try {
      await waitForLock("interviews");
      decision = store.recordDecision(
        ids.application,
        "technical",
        { decision: "proceed", note: null },
        "fixture-manager"
      );
      await waitForLock("interviews", 2);
      await blocker.query("COMMIT");
      expect(await publication).toBe(true);
      expect(await decision).toMatchObject({
        allSubmitted: true,
        workflowStateName: "Soft-skills interview",
        decision: { decision: "proceed" },
        panelMembers: [{ panelMemberId: ids.member, finalSummary: "Completed concurrent summary" }],
      });
      const [saved] = await fixture.database
        .select()
        .from(schema.interviewPanelMembers)
        .where(eq(schema.interviewPanelMembers.id, ids.member));
      expect(saved).toMatchObject({
        published: true,
        finalSummary: "Completed concurrent summary",
      });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled([publication, ...(decision ? [decision] : [])]);
    }
  }, 10000);

  it("lets the real queued cancellation finish without a late orphan decision", async () => {
    const blocker = await fixture.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM interviews WHERE id = $1 FOR UPDATE", [ids.interview]);
    const cancellation = createInterviewStore().cancel(
      ids.application,
      "technical",
      "fixture-recruiter"
    );
    let decision: ReturnType<typeof store.recordDecision> | undefined;
    try {
      await waitForLock("interviews");
      decision = store.recordDecision(
        ids.application,
        "technical",
        { decision: "proceed", note: "Stale manager request" },
        "fixture-manager"
      );
      await waitForLock("lifecycle", 2);
      await blocker.query("COMMIT");
      expect(await cancellation).toBe("cancelled");
      expect(await decision).toBeUndefined();
      const after = await snapshot();
      expect(after.interviews.filter((row) => row.id === ids.interview)).toEqual([]);
      expect(after.members.filter((row) => row.interviewId === ids.interview)).toEqual([]);
      expect(after.answers.filter((row) => row.panelMemberId === ids.member)).toEqual([]);
      expect(after.questions.filter((row) => row.interviewId === ids.interview)).toEqual([]);
      expect(after.decisions.filter((row) => row.interviewId === ids.interview)).toEqual([]);
      expect(
        after.audits.filter(
          (row) =>
            row.entityType === "interview" &&
            row.entityId === ids.interview &&
            row.action === "cancelled"
        )
      ).toHaveLength(1);
      expect(
        after.audits.filter(
          (row) =>
            row.changedBy === "fixture-manager" &&
            ((row.entityType === "rar_applicant" && row.entityId === ids.application) ||
              (row.entityType === "interview_review_decision" && row.entityId === ids.interview))
        )
      ).toEqual([]);
      const [current] = await fixture.database
        .select()
        .from(schema.workflowStates)
        .where(eq(schema.workflowStates.name, "Technical interview"));
      expect(after.applications.find((row) => row.id === ids.application)?.workflowStateId).toBe(
        current!.id
      );
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled([cancellation, ...(decision ? [decision] : [])]);
    }
  }, 10000);

  it("revalidates a changed current panel after actually waiting on the interview guard", async () => {
    await fixture.database
      .update(schema.interviewPanelMembers)
      .set({ published: true })
      .where(eq(schema.interviewPanelMembers.id, ids.member));
    const blocker = await fixture.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM interviews WHERE id = $1 FOR UPDATE", [ids.interview]);
    const decision = store
      .recordDecision(
        ids.application,
        "technical",
        { decision: "proceed", note: null },
        "fixture-manager"
      )
      .then(
        (value) => ({ value }),
        (error) => ({ error })
      );
    try {
      await waitForLock("interviews");
      // Model the current-state change inside a competing lifecycle transaction.
      await blocker.query(
        "UPDATE interview_panel_members SET published = FALSE, \"finalSummary\" = 'Replacement private draft' WHERE id = $1",
        [ids.member]
      );
      await blocker.query("COMMIT");
      expect(await decision).toMatchObject({
        error: { status: 409, code: "review_panel_incomplete" },
      });
      expect(await read(() => store.getDecision(ids.interview))).toBeUndefined();
      const review = await read(() => store.get(ids.application, "technical"));
      expect(review).toMatchObject({
        allSubmitted: false,
        workflowStateName: "Technical interview",
      });
      expect(JSON.stringify(review)).not.toContain("Replacement private draft");
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await decision;
    }
  }, 10000);

  it("allows exactly one queued manager decision with only the winner's workflow and audits", async () => {
    await fixture.database
      .update(schema.interviewPanelMembers)
      .set({ published: true })
      .where(eq(schema.interviewPanelMembers.id, ids.member));
    const before = await snapshot();
    const blocker = await fixture.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM rar_applicants WHERE id = $1 FOR UPDATE", [
      ids.application,
    ]);
    const pending = Promise.allSettled([
      store.recordDecision(
        ids.application,
        "technical",
        { decision: "proceed", note: "First manager" },
        "first-manager"
      ),
      store.recordDecision(
        ids.application,
        "technical",
        { decision: "not_proceed", note: "Second manager" },
        "second-manager"
      ),
    ]);
    try {
      await waitForLock("rar_applicants", 2);
      await blocker.query("COMMIT");
      const results = await pending;
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.find((result) => result.status === "rejected")).toMatchObject({
        reason: { status: 409, code: "review_already_decided" },
      });
      const after = await snapshot();
      const decisions = after.decisions.slice(before.decisions.length);
      expect(decisions).toHaveLength(1);
      const winner = decisions[0]!;
      const targetName =
        winner.decision === "proceed" ? "Soft-skills interview" : "Rejected - Technical interview";
      const [target] = await fixture.database
        .select()
        .from(schema.workflowStates)
        .where(eq(schema.workflowStates.name, targetName));
      expect(after.applications.find((row) => row.id === ids.application)?.workflowStateId).toBe(
        target!.id
      );
      expect(after.audits.slice(before.audits.length)).toMatchObject([
        {
          entityType: "rar_applicant",
          entityId: ids.application,
          changedByEmployeeId: winner.employeeId,
          details: {
            before: { workflowState: "Technical interview" },
            after: { workflowState: targetName },
          },
        },
        {
          entityType: "interview_review_decision",
          entityId: ids.interview,
          changedByEmployeeId: winner.employeeId,
          details: {
            decision: winner.decision,
            note: winner.note,
            workflowStateBefore: "Technical interview",
            workflowStateAfter: targetName,
          },
        },
      ]);
      expect(after.audits.slice(before.audits.length)).toHaveLength(2);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await pending;
    }
  }, 10000);

  it("holds the application before waiting for the interview guard", async () => {
    await fixture.database
      .update(schema.interviewPanelMembers)
      .set({ published: true })
      .where(eq(schema.interviewPanelMembers.id, ids.member));
    const blocker = await fixture.pool.connect();
    const applicationContender = await fixture.pool.connect();
    await blocker.query("BEGIN");
    await applicationContender.query("BEGIN");
    await blocker.query("SELECT id FROM interviews WHERE id = $1 FOR UPDATE", [ids.interview]);
    const decision = store.recordDecision(
      ids.application,
      "technical",
      { decision: "proceed", note: null },
      "fixture-manager"
    );
    let applicationWait: Promise<unknown> | undefined;
    try {
      await waitForLock("interviews");
      applicationWait = applicationContender.query(
        "SELECT id FROM rar_applicants WHERE id = $1 FOR UPDATE",
        [ids.application]
      );
      await waitForLock("rar_applicants");
      await blocker.query("COMMIT");
      expect(await decision).toMatchObject({ decision: { decision: "proceed" } });
      await applicationWait;
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await decision.catch(() => undefined);
      await applicationWait;
      await applicationContender.query("ROLLBACK");
      applicationContender.release();
    }
  }, 10000);

  it.each(["empty", "partial"] as const)(
    "refuses an %s panel without persisting decisions or workflow",
    async (kind) => {
      if (kind === "empty") {
        await fixture.database
          .delete(schema.interviewQuestionAnswers)
          .where(eq(schema.interviewQuestionAnswers.panelMemberId, ids.member));
        await fixture.database
          .delete(schema.interviewPanelMembers)
          .where(eq(schema.interviewPanelMembers.id, ids.member));
      } else {
        const employee = await insert(
          fixture.database
            .insert(schema.employees)
            .values({ firstName: "Completed", lastName: "Synthetic panel" })
            .returning()
        );
        await fixture.database
          .insert(schema.interviewPanelMembers)
          .values({ interviewId: ids.interview, employeeId: employee, published: true })
          .returning();
      }
      const before = await snapshot();
      await expect(
        store.recordDecision(
          ids.application,
          "technical",
          { decision: "proceed", note: null },
          "fixture-manager"
        )
      ).rejects.toMatchObject({ status: 409, code: "review_panel_incomplete" });
      expect(await snapshot()).toEqual(before);
    }
  );

  it("preserves all persisted rows when the target workflow state is missing", async () => {
    await fixture.database
      .update(schema.interviewPanelMembers)
      .set({ published: true })
      .where(eq(schema.interviewPanelMembers.id, ids.member));
    const [target] = await fixture.database
      .select()
      .from(schema.workflowStates)
      .where(eq(schema.workflowStates.name, "Soft-skills interview"));
    await fixture.database
      .update(schema.workflowStates)
      .set({ name: "Synthetic renamed target" })
      .where(eq(schema.workflowStates.id, target!.id));
    try {
      const before = await snapshot();
      expect(
        await store.recordDecision(
          ids.application,
          "technical",
          { decision: "proceed", note: null },
          "fixture-manager"
        )
      ).toBeUndefined();
      expect(await snapshot()).toEqual(before);
    } finally {
      await fixture.database
        .update(schema.workflowStates)
        .set({ name: "Soft-skills interview" })
        .where(eq(schema.workflowStates.id, target!.id));
    }
  });

  it.each(["technical", "soft-skills"] as const)(
    "refuses an existing %s decision before checking publication or stage",
    async (type) => {
      const [interviewType] = await fixture.database
        .select()
        .from(schema.interviewTypes)
        .where(eq(schema.interviewTypes.name, type));
      await fixture.database
        .update(schema.interviews)
        .set({ interviewTypeId: interviewType!.id })
        .where(eq(schema.interviews.id, ids.interview));
      await fixture.database
        .insert(schema.interviewReviewDecisions)
        .values({
          interviewId: ids.interview,
          decision: "not_proceed",
          note: "Original terminal decision",
          employeeId: reviewActorId,
        })
        .returning();
      const before = await snapshot();
      await expect(
        store.recordDecision(
          ids.application,
          type,
          { decision: "proceed", note: "Overwrite attempt" },
          "fixture-manager"
        )
      ).rejects.toMatchObject({
        status: 409,
        code: "review_already_decided",
        message: `This ${type === "technical" ? "technical interview" : "soft-skills interview"} already has a decision and cannot be changed.`,
      });
      expect(await snapshot()).toEqual(before);
    }
  );

  it("refuses an unpublished current panel without changing workflow, decisions or audits", async () => {
    const before = await snapshot();
    await expect(
      store.recordDecision(
        ids.application,
        "technical",
        { decision: "proceed", note: null },
        "fixture-manager"
      )
    ).rejects.toMatchObject({
      status: 409,
      code: "review_panel_incomplete",
      message:
        "A decision can only be made after all panel members have submitted their ratings and notes.",
    });
    expect(await snapshot()).toEqual(before);
  });
});
