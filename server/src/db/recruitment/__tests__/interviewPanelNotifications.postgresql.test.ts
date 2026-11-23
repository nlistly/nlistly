import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createInterviewStore } from "../interviews.js";
import { defaultEvent } from "../../../notifications/settings.js";
import * as s from "../../schema.js";
const state = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
}));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("atomic interview panel-assignment production on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  const ids: Record<string, number> = {};
  let sequence = 0;
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    state.database = f.database;
    const db = f.database;
    const insertId = async (result: PromiseLike<Array<{ id: number }>>) =>
      Number((await result)[0].id);
    ids.actor = await insertId(
      db
        .insert(s.employees)
        .values({
          firstName: "Synthetic",
          lastName: "Admin",
          namecode: "panel-admin",
          securityRole: "admin",
        })
        .returning()
    );
    for (const key of ["a", "b"])
      ids[key] = await insertId(
        db
          .insert(s.employees)
          .values({
            firstName: "Synthetic",
            lastName: key,
            namecode: `panel-${key}`,
            securityRole: "user",
            email: `${key}@example.test`,
          })
          .returning()
      );
    const band = await insertId(db.insert(s.payBands).values({ name: "Panel band" }).returning());
    const discipline = await insertId(
      db.insert(s.disciplines).values({ name: "Panel discipline" }).returning()
    );
    const competency = await insertId(
      db
        .insert(s.competencies)
        .values({ name: "Panel competency", disciplineId: discipline })
        .returning()
    );
    ids.role = await insertId(
      db
        .insert(s.roles)
        .values({
          name: "Panel role",
          title: "Panel role",
          payBandId: band,
          competencyId: competency,
        })
        .returning()
    );
    ids.location = await insertId(
      db
        .insert(s.locations)
        .values({
          name: "Panel office",
          timeZone: "Australia/Adelaide",
          opensAt: "09:00:00",
          closesAt: "17:00:00",
        })
        .returning()
    );
    ids.room = await insertId(
      db
        .insert(s.locationRooms)
        .values({ locationId: ids.location!, name: "Panel room" })
        .returning()
    );
    ids.status = await insertId(
      db
        .insert(s.rarStatuses)
        .values({ name: "Panel planned", sortOrder: 0, stage: "start" })
        .returning()
    );
    await db
      .insert(s.workflowStates)
      .values({ name: "New", sortOrder: 0, section: "entry" })
      .onConflictDoNothing({ target: s.workflowStates.name });
    ids.workflow = (
      await db.select().from(s.workflowStates).where(eq(s.workflowStates.name, "New"))
    )[0]!.id;
    if (
      !(await db.select().from(s.interviewTypes).where(eq(s.interviewTypes.name, "technical")))
        .length
    )
      await db.insert(s.interviewTypes).values({ name: "technical" }).returning();
    ids.type = (
      await db.select().from(s.interviewTypes).where(eq(s.interviewTypes.name, "technical"))
    )[0]!.id;
    ids.question = await insertId(
      db
        .insert(s.interviewQuestions)
        .values({
          question: "Synthetic panel question",
          interviewTypeId: ids.type!,
          orgUnitId: 1,
          appliesToAllRoles: true,
          employeeId: ids.actor!,
        })
        .returning()
    );
  }, 120000);
  afterAll(async () => f?.cleanup());
  beforeEach(async () => {
    await f.database.delete(s.emailOutbox);
    await f.database.delete(s.emailSettings);
  });
  async function enable() {
    await f.database
      .insert(s.emailSettings)
      .values({
        settingKey: "panel_assigned",
        value: { ...defaultEvent("panel_assigned"), enabled: true, cadence: "immediate" },
        version: 1,
        updatedByEmployeeId: ids.actor!,
        updatedAt: new Date(),
      })
      .returning();
  }
  async function application() {
    sequence++;
    const rar = await f.database
      .insert(s.rars)
      .values({
        link: `PANEL-${sequence}`,
        req: `panel-${sequence}`,
        roleId: ids.role!,
        locationId: ids.location!,
        quantity: 1,
        statusId: ids.status!,
        createdByEmployeeId: ids.actor!,
        orgUnitId: 1,
        hiringManagerEmployeeId: ids.actor!,
      })
      .returning();
    const profile = await f.database
      .insert(s.applicantProfiles)
      .values({ firstName: "Synthetic", lastName: `Candidate ${sequence}` })
      .returning();
    const app = await f.database
      .insert(s.rarApplicants)
      .values({
        rarId: Number(rar[0].id),
        applicantProfileId: Number(profile[0].id),
        workflowStateId: ids.workflow!,
        currentOrganisation: "Synthetic",
        currentRole: "Synthetic",
        education: "Synthetic",
      })
      .returning();
    return Number(app[0].id);
  }
  function input(panelMemberIds = [ids.a!]) {
    return {
      scheduledAt: new Date(Date.UTC(2051, 0, sequence + 1)).toISOString(),
      locationId: ids.location!,
      roomId: ids.room!,
      panelMemberIds,
    };
  }
  const members = (interviewId: number) =>
    f.database
      .select()
      .from(s.interviewPanelMembers)
      .where(eq(s.interviewPanelMembers.interviewId, interviewId));
  const outbox = () => f.database.select().from(s.emailOutbox);
  it("honours factory-disabled settings, then queues real membership identities in the business transaction", async () => {
    const store = createInterviewStore(f.database);
    const first = await store.create(await application(), "technical", input(), "panel-admin");
    expect(first).toBeDefined();
    expect(await outbox()).toEqual([]);
    await enable();
    const interview = await store.create(
      await application(),
      "technical",
      input([ids.a!, ids.b!]),
      "panel-admin"
    );
    const associations = await members(interview!.id);
    const emails = await outbox();
    expect(emails).toHaveLength(2);
    expect(emails.map((row) => row.recipientId).sort()).toEqual([ids.a, ids.b]);
    for (const row of associations) {
      const email = emails.find((value) => value.recipientId === row.employeeId)!;
      expect(email.eventKey).toBe(`panel-assignment:${row.id}`);
      expect(email.tasks).toHaveLength(1);
      expect(email.tasks[0]!.key).toBe(`${interview!.id}:${row.id}`);
    }
  });
  it("preserves unchanged association identities, draft answers and summaries; queues only new members", async () => {
    await enable();
    const store = createInterviewStore(f.database);
    const app = await application();
    const proposed = input();
    const interview = await store.create(app, "technical", proposed, "panel-admin");
    const [original] = await members(interview!.id);
    await f.database
      .insert(s.interviewQuestionAnswers)
      .values({
        panelMemberId: original!.id,
        questionId: ids.question!,
        rating: 4,
        notes: "PRIVATE_DRAFT",
      })
      .returning();
    await f.database
      .update(s.interviewPanelMembers)
      .set({ finalSummary: "PRIVATE_SUMMARY" })
      .where(eq(s.interviewPanelMembers.id, original!.id));
    const rescheduled = {
      ...proposed,
      scheduledAt: new Date(Date.parse(proposed.scheduledAt) + 3600000).toISOString(),
    };
    expect(await store.update(app, "technical", rescheduled, "panel-admin")).toBeDefined();
    expect(await members(interview!.id)).toMatchObject([
      { id: original!.id, finalSummary: "PRIVATE_SUMMARY" },
    ]);
    expect(
      await f.database
        .select()
        .from(s.interviewQuestionAnswers)
        .where(eq(s.interviewQuestionAnswers.panelMemberId, original!.id))
    ).toMatchObject([{ notes: "PRIVATE_DRAFT" }]);
    expect(await outbox()).toHaveLength(1);
    await store.update(
      app,
      "technical",
      { ...rescheduled, panelMemberIds: [ids.a!, ids.b!] },
      "panel-admin"
    );
    expect(await outbox()).toHaveLength(2);
    expect((await members(interview!.id)).find((row) => row.employeeId === ids.a)!.id).toBe(
      original!.id
    );
    await store.update(
      app,
      "technical",
      { ...rescheduled, panelMemberIds: [ids.b!] },
      "panel-admin"
    );
    expect(await outbox()).toHaveLength(2);
    expect((await members(interview!.id)).map((row) => row.employeeId)).toEqual([ids.b]);
    expect(
      await f.database
        .select()
        .from(s.interviewQuestionAnswers)
        .where(eq(s.interviewQuestionAnswers.panelMemberId, original!.id))
    ).toEqual([]);
  });
  it.each(["email_outbox", "audit_events"])(
    "rolls back membership, booking, answers and outbox when %s fails",
    async (table) => {
      await enable();
      const store = createInterviewStore(f.database);
      const app = await application();
      const proposed = input();
      const interview = await store.create(app, "technical", proposed, "panel-admin");
      const beforeMembers = await members(interview!.id),
        beforeMail = await outbox();
      await f.database
        .insert(s.interviewQuestionAnswers)
        .values({
          panelMemberId: beforeMembers[0]!.id,
          questionId: ids.question!,
          rating: 3,
          notes: "ROLLBACK_DRAFT",
        })
        .returning();
      const trigger = `panel_${table}_failure`;
      await f.pool.query(
        `CREATE OR REPLACE FUNCTION ${trigger}_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic transactional failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER ${trigger} BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION ${trigger}_function()`
      );
      try {
        await expect(
          store.update(
            app,
            "technical",
            {
              ...proposed,
              panelMemberIds: [ids.b!],
              scheduledAt: new Date(Date.parse(proposed.scheduledAt) + 3600000).toISOString(),
            },
            "panel-admin"
          )
        ).rejects.toThrow();
        expect(await members(interview!.id)).toEqual(beforeMembers);
        expect(await outbox()).toEqual(beforeMail);
        expect(
          (
            await f.database.select().from(s.interviews).where(eq(s.interviews.id, interview!.id))
          )[0]!.scheduledAt.toISOString()
        ).toBe(proposed.scheduledAt);
        expect(
          await f.database
            .select()
            .from(s.interviewQuestionAnswers)
            .where(eq(s.interviewQuestionAnswers.panelMemberId, beforeMembers[0]!.id))
        ).toMatchObject([{ notes: "ROLLBACK_DRAFT" }]);
        const newApp = await application();
        await expect(store.create(newApp, "technical", input(), "panel-admin")).rejects.toThrow();
        expect(
          await f.database
            .select()
            .from(s.interviews)
            .where(eq(s.interviews.rarApplicantId, newApp))
        ).toEqual([]);
        expect(await outbox()).toEqual(beforeMail);
      } finally {
        await f.pool.query(`DROP TRIGGER IF EXISTS ${trigger} ON ${table}`);
      }
    }
  );
});
