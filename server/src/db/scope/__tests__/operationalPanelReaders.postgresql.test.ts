import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { connectPostgres } from "../../../__tests__/fixtures/postgresFixture.js";
import { eq } from "drizzle-orm";
import { createApp } from "../../../http/app.js";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createPostgresSnapshotDatabase } from "../../readSnapshot.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
import * as s from "../../schema.js";

const state = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
  checkDatabase: async () => true,
}));
const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
const evidenceDirectory = process.env.OPERATIONAL_PANEL_READERS_EVIDENCE_DIR;
const evidence: Record<string, unknown> = {};
function save(name: string, value: unknown) {
  evidence[name] = value;
  if (evidenceDirectory) {
    mkdirSync(evidenceDirectory, { recursive: true });
    writeFileSync(join(evidenceDirectory, `${name}.json`), JSON.stringify(value, null, 2));
  }
}

type InterviewRow = { id: number; rarReq: string };
describe.skipIf(!explicit)("operational panel readers through mounted HTTP and PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  const id: Record<string, number> = {};
  let app: ReturnType<typeof createApp>;
  let recruiter: ReturnType<typeof request.agent>;
  const insert = async (query: PromiseLike<unknown>) =>
    Number(((await query) as Array<{ id: number }>)[0].id);
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(explicit!);
    const url = new URL(explicit!);
    url.pathname = `/${f.schemaName}`;
    state.database = createPostgresSnapshotDatabase(f.pool, () =>
      connectPostgres({ connectionString: url.href, connectionTimeoutMillis: 5000 })
    );
    save("fixture", {
      schema: f.schemaName,
      engine: (await f.pool.query("SELECT VERSION() version")).rows,
    });
    const db = f.database;
    id.team = await insert(
      db.insert(s.teams).values({ name: "Reader synthetic team", orgUnitId: 1 }).returning()
    );
    id.band = await insert(db.insert(s.payBands).values({ name: "Reader band" }).returning());
    id.discipline = await insert(
      db.insert(s.disciplines).values({ name: "Reader discipline" }).returning()
    );
    id.competency = await insert(
      db
        .insert(s.competencies)
        .values({ name: "Reader competency", disciplineId: id.discipline! })
        .returning()
    );
    id.role = await insert(
      db
        .insert(s.roles)
        .values({
          name: "Reader role",
          title: "Reader role",
          payBandId: id.band!,
          competencyId: id.competency!,
        })
        .returning()
    );
    id.recruiter = await staff("reader-recruiter", { securityRole: "recruiter" });
    await db
      .insert(s.employeeOrgScopeGrants)
      .values({ employeeId: id.recruiter!, orgUnitId: 1, includeDescendants: false })
      .returning();
    id.location = await insert(
      db
        .insert(s.locations)
        .values({
          name: "Reader office",
          timeZone: "Australia/Adelaide",
          opensAt: "09:00:00",
          closesAt: "17:00:00",
        })
        .returning()
    );
    id.room = await insert(
      db
        .insert(s.locationRooms)
        .values({ name: "Reader room", locationId: id.location! })
        .returning()
    );
    id.status = await insert(
      db
        .insert(s.rarStatuses)
        .values({ name: "Reader planned", stage: "start", sortOrder: 0 })
        .returning()
    );
    id.type = (
      await db.select().from(s.interviewTypes).where(eq(s.interviewTypes.name, "technical"))
    )[0]!.id;
    id.workflow = (
      await db.select().from(s.workflowStates).where(eq(s.workflowStates.name, "New"))
    )[0]!.id;
    id.rar = await rar(1, "VISIBLE");
    id.question = await insert(
      db
        .insert(s.interviewQuestions)
        .values({
          question: "Reader question",
          expectedAnswer: "READER_PRIVATE_ANSWER",
          appliesToAllRoles: true,
          interviewTypeId: id.type!,
          orgUnitId: 1,
          employeeId: id.recruiter!,
        })
        .returning()
    );
    app = createApp({
      authenticate: (req, _res, next) =>
        req.logIn({ uid: String(req.body.username), authorizedByGroupSearch: true }, next),
    });
    recruiter = await login("reader-recruiter");
  }, 120000);
  afterAll(async () => {
    try {
      await f?.cleanup();
      save("cleanup", { complete: true, schema: f?.schemaName });
    } finally {
      save("observations", { ...evidence });
    }
  });
  async function staff(name: string, overrides: Partial<typeof s.employees.$inferInsert> = {}) {
    return insert(
      f.database
        .insert(s.employees)
        .values({
          namecode: name,
          firstName: "Fictional",
          lastName: name,
          securityRole: "user",
          orgUnitId: 1,
          teamId: id.team!,
          roleId: id.role!,
          email: `${name}@example.test`,
          ...overrides,
        })
        .returning()
    );
  }
  async function login(username: string) {
    const agent = request.agent(app);
    await agent.post("/api/auth/login").send({ username, password: "synthetic" }).expect(200);
    return agent;
  }
  async function rar(unit: number, req: string, manager: number | null = null) {
    return insert(
      f.database
        .insert(s.rars)
        .values({
          link: req,
          req: req.toLowerCase(),
          quantity: 1,
          roleId: id.role!,
          locationId: id.location!,
          statusId: id.status!,
          createdByEmployeeId: id.recruiter!,
          orgUnitId: unit,
          hiringManagerEmployeeId: manager,
        })
        .returning()
    );
  }
  async function hiddenRar(req = "HIDDEN_READER_RAR") {
    const unit = await insert(
      f.database
        .insert(s.orgUnits)
        .values({ name: `Reader hidden ${req}` })
        .returning()
    );
    return { unit, rar: await rar(unit, req) };
  }
  async function candidate(
    rarId = id.rar!,
    employeeId: number | null = null,
    overrides: Partial<typeof s.applicantProfiles.$inferInsert> = {}
  ) {
    const profile = await insert(
      f.database
        .insert(s.applicantProfiles)
        .values({ firstName: "Fictional", lastName: "Reader applicant", employeeId, ...overrides })
        .returning()
    );
    const application = await insert(
      f.database
        .insert(s.rarApplicants)
        .values({ rarId, applicantProfileId: profile, workflowStateId: id.workflow! })
        .returning()
    );
    return { profile, application };
  }
  async function legacyInterview(application: number, panel: number[], day = "29") {
    const interview = await insert(
      f.database
        .insert(s.interviews)
        .values({
          rarApplicantId: application,
          interviewTypeId: id.type!,
          roomId: id.room!,
          scheduledAt: new Date(`2026-12-${day}T02:00:00Z`),
          durationMinutes: 60,
        })
        .returning()
    );
    await f.database
      .insert(s.interviewPanelMembers)
      .values(panel.map((employeeId) => ({ interviewId: interview, employeeId })))
      .returning();
    await f.database
      .insert(s.interviewQuestionSnapshot)
      .values({ interviewId: interview, questionId: id.question! })
      .returning();
    return interview;
  }
  async function snapshot() {
    const result: Record<string, unknown> = {};
    for (const table of [
      "rars",
      "rar_recruiters",
      "applicants",
      "rar_applicants",
      "employees",
      "employee_org_scope_grants",
      "employee_team_history",
      "employee_role_history",
      "employee_availability",
      "interviews",
      "interview_panel_members",
      "interview_question_snapshot",
      "interview_question_answers",
      "interview_review_decisions",
      "audit_events",
      "email_outbox",
    ]) {
      const order =
        table === "rar_recruiters"
          ? '"rarId", "employeeId"'
          : table === "employee_org_scope_grants"
            ? '"employeeId", "orgUnitId"'
            : "id";
      result[table] = (await f.pool.query(`SELECT * FROM "${table}" ORDER BY ${order}`)).rows;
    }
    return result;
  }

  it("denies hidden own-candidate list/calendar authority for user, recruiter and manager while retaining another candidate's panel", async () => {
    const actor = await staff("reader-self-panel");
    const badRar = await hiddenRar("HIDDEN_READER_RAR_SENTINEL");
    const goodRar = await hiddenRar("VALID_OTHER_CANDIDATE");
    const own = await candidate(badRar.rar, actor);
    const other = await candidate(goodRar.rar);
    const contact = await staff("reader-hidden-contact", {
      orgUnitId: badRar.unit,
      teamId: null,
      email: "HIDDEN_READER_CONTACT@example.test",
    });
    const bad = await legacyInterview(own.application, [actor, contact]);
    const good = await legacyInterview(other.application, [actor], "30");
    const client = await login("reader-self-panel");
    const results = [];
    try {
      for (const role of ["user", "recruiter", "manager"] as const) {
        await f.database
          .update(s.employees)
          .set({ securityRole: role })
          .where(eq(s.employees.id, actor));
        const scope = await createOrganisationStore(f.database).scope("reader-self-panel");
        expect(scope.orgUnitIds).toEqual([]);
        expect(scope.employeeIds).toEqual([actor]);
        const before = await snapshot();
        if (role !== "user") await client.get(`/api/applicants/${own.application}`).expect(404);
        const list = await client.get("/api/interviews").expect(200);
        const rows = list.body as InterviewRow[];
        const calendar = await client.get(`/api/interviews/${bad}/calendar`);
        await client.get(`/api/interviews/${good}/calendar`).expect(200);
        await client.get(`/api/interviews/${good}`).expect(200);
        await client.get(`/api/interviews/${bad}`).expect(404);
        const after = await snapshot();
        save(`hidden-${role}-snapshots`, { before, after });
        expect(after).toEqual(before);
        results.push({
          role,
          invalidIncluded: rows.some((row) => row.id === bad),
          validOtherIncluded: rows.some((row) => row.id === good),
          hiddenMetadata: list.text.includes("HIDDEN_READER_RAR_SENTINEL"),
          calendarStatus: calendar.status,
          privateContact: calendar.text.includes("HIDDEN_READER_CONTACT@example.test"),
        });
      }
      save("hidden-roles", results);
      expect(results).toEqual(
        ["user", "recruiter", "manager"].map((role) => ({
          role,
          invalidIncluded: false,
          validOtherIncluded: true,
          hiddenMetadata: false,
          calendarStatus: 404,
          privateContact: false,
        }))
      );
    } finally {
      await f.database
        .update(s.employees)
        .set({ securityRole: "user" })
        .where(eq(s.employees.id, actor));
    }
  });

  it("preserves independently authorized RAR management without granting private self-panel evidence, including admin", async () => {
    const results = [];
    for (const authority of [
      "assigned-recruiter",
      "hiring-manager",
      "unit-grant",
      "reporting-owner",
      "administrator",
    ] as const) {
      const role =
        authority === "assigned-recruiter"
          ? "recruiter"
          : authority === "administrator"
            ? "admin"
            : "manager";
      const actor = await staff(`reader-${authority}`, { securityRole: role });
      const hidden = await hiddenRar(`MANAGED_${authority}`);
      if (authority === "assigned-recruiter")
        await f.database
          .insert(s.rarRecruiters)
          .values({ rarId: hidden.rar, employeeId: actor })
          .returning();
      if (authority === "hiring-manager")
        await f.database
          .update(s.rars)
          .set({ hiringManagerEmployeeId: actor })
          .where(eq(s.rars.id, hidden.rar));
      if (authority === "unit-grant")
        await f.database
          .insert(s.employeeOrgScopeGrants)
          .values({ employeeId: actor, orgUnitId: hidden.unit, includeDescendants: false })
          .returning();
      if (authority === "reporting-owner") {
        const report = await staff("reader-owner-report", { lineManagerId: actor });
        await f.database
          .update(s.rars)
          .set({ hiringManagerEmployeeId: report })
          .where(eq(s.rars.id, hidden.rar));
      }
      const own = await candidate(hidden.rar, actor);
      const interview = await legacyInterview(own.application, [actor]);
      const client = await login(`reader-${authority}`);
      const before = await snapshot();
      await client.get(`/api/applicants/${own.application}`).expect(200);
      const list = await client.get("/api/interviews").expect(200);
      expect((list.body as InterviewRow[]).some((row) => row.id === interview)).toBe(true);
      await client.get(`/api/interviews/${interview}/calendar`).expect(200);
      await client.get(`/api/interviews/${interview}`).expect(404);
      const questions = await client.get(`/api/interviews/${interview}/questions`).expect(404);
      expect(questions.text).not.toContain("READER_PRIVATE_ANSWER");
      await client
        .post(`/api/interviews/${interview}/final-summary`)
        .send({ summary: "DENIED_SELF_DRAFT" })
        .expect(404);
      const after = await snapshot();
      save(`managed-${authority}-snapshots`, { before, after });
      expect(after).toEqual(before);
      results.push({
        authority,
        parent: 200,
        listed: true,
        calendar: 200,
        privateDetail: 404,
        privateQuestions: 404,
        privateWrite: 404,
      });
    }
    save("managed-authorities", results);
  });

  it("never infers own-candidate identity from equal numeric IDs or matching names", async () => {
    const actor = await staff("reader-coincidence", {
      id: 900001,
      securityRole: "manager",
      firstName: "Identical",
      lastName: "Name",
    });
    const hidden = await hiddenRar("COINCIDENT_IDS_NOT_IDENTITY");
    const unlinked = await candidate(hidden.rar, null, {
      id: actor,
      firstName: "Identical",
      lastName: "Name",
    });
    const retained = await candidate(id.rar!, actor);
    expect(retained.profile).not.toBe(actor);
    const interview = await legacyInterview(unlinked.application, [actor]);
    const client = await login("reader-coincidence");
    const before = await snapshot();
    await client.get(`/api/applicants/${unlinked.application}`).expect(404);
    const list = await client.get("/api/interviews").expect(200);
    expect((list.body as InterviewRow[]).some((row) => row.id === interview)).toBe(true);
    await client.get(`/api/interviews/${interview}/calendar`).expect(200);
    await client.get(`/api/interviews/${interview}`).expect(200);
    const questions = await client.get(`/api/interviews/${interview}/questions`).expect(200);
    expect(questions.text).toContain("READER_PRIVATE_ANSWER");
    const after = await snapshot();
    save("identity-snapshots", { before, after });
    expect(after).toEqual(before);
  });

  it("offers only active exact canonical app roles consistently in calendar, suggestions, picker and fresh booking", async () => {
    const job = await insert(
      f.database
        .insert(s.roles)
        .values({
          name: "Eligibility-only job",
          title: "Eligibility-only job",
          payBandId: id.band!,
          competencyId: id.competency!,
        })
        .returning()
    );
    const requirement = await insert(
      f.database
        .insert(s.interviewPanelRequirements)
        .values({ interviewTypeId: id.type!, roleId: job, minCount: 1 })
        .returning()
    );
    const employee = await staff("reader-eligibility", { securityRole: null, roleId: job });
    await f.database
      .insert(s.employeeAvailability)
      .values({ employeeId: employee, weekday: 1, startTime: "09:00", endTime: "17:00" })
      .returning();
    const c = await candidate();
    const results = [];
    const cases = [
      { role: null, disabled: false, eligible: false },
      { role: "unknown", disabled: false, eligible: false },
      { role: "User", disabled: false, eligible: false },
      { role: "USER", disabled: false, eligible: false },
      { role: "user ", disabled: false, eligible: false },
      { role: "user", disabled: true, eligible: false },
      ...["user", "recruiter", "manager", "admin"].map((role) => ({
        role,
        disabled: false,
        eligible: true,
      })),
    ];
    const base = `/api/applicants/${c.application}/interviews/technical`;
    try {
      for (const entry of cases) {
        await f.database
          .update(s.employees)
          .set({ securityRole: entry.role, disabled: entry.disabled })
          .where(eq(s.employees.id, employee));
        const before = await snapshot();
        const calendar = await recruiter
          .get(`${base}/availability-calendar?locationId=${id.location}&weekOf=2026-12-28`)
          .expect(200);
        const blocks = calendar.body.days.flatMap(
          (day: {
            blocks: Array<{
              start: string;
              count: number;
              panelists: Array<{ employeeId: number }>;
            }>;
          }) => day.blocks
        ) as Array<{ start: string; count: number; panelists: Array<{ employeeId: number }> }>;
        for (const block of blocks) expect(block.count).toBe(block.panelists.length);
        const advertised = blocks.filter((block) =>
          block.panelists.some((panelist) => panelist.employeeId === employee)
        );
        const suggestions = await recruiter
          .get(`${base}/suggestions?locationId=${id.location}&pinnedStart=2026-12-28T02:00:00Z`)
          .expect(200);
        const picker = await recruiter
          .get("/api/employee-search?query=reader-eligibility")
          .expect(200);
        let bookingStatus: number | null = null;
        if (!entry.eligible) {
          const denied = await recruiter.post(base).send({
            scheduledAt: "2026-12-28T02:00:00Z",
            locationId: id.location!,
            roomId: id.room!,
            panelMemberIds: [employee],
            acknowledgeWarnings: true,
          });
          bookingStatus = denied.status;
          expect(bookingStatus).toBe(400);
          expect(denied.body.error).toBe("Select existing employees for every panel member.");
        }
        const after = await snapshot();
        save(`eligibility-${entry.role ?? "null"}-${entry.disabled}-snapshots`, { before, after });
        expect(after).toEqual(before);
        results.push({
          ...entry,
          advertisedBlocks: advertised.length,
          suggested: (suggestions.body.panel as Array<{ employeeId: number }>).some(
            (row) => row.employeeId === employee
          ),
          picker: (picker.body as Array<{ id: number }>).some((row) => row.id === employee),
          bookingStatus,
        });
      }
      save("role-eligibility", results);
      expect(results).toEqual(
        cases.map((entry) => ({
          ...entry,
          advertisedBlocks: entry.eligible ? 8 : 0,
          suggested: entry.eligible,
          picker: entry.eligible,
          bookingStatus: entry.eligible ? null : 400,
        }))
      );
    } finally {
      await f.database
        .delete(s.interviewPanelRequirements)
        .where(eq(s.interviewPanelRequirements.id, requirement));
    }
  });

  it("fresh booking accepts each active exact canonical role without inventing a qualification requirement", async () => {
    const panelist = await staff("reader-positive-booking", { competencyId: null });
    const results = [];
    for (const [index, role] of ["user", "recruiter", "manager", "admin"].entries()) {
      await f.database
        .update(s.employees)
        .set({ securityRole: role })
        .where(eq(s.employees.id, panelist));
      const c = await candidate();
      const scheduledAt = `2026-12-28T0${index}:30:00Z`;
      const booked = await recruiter
        .post(`/api/applicants/${c.application}/interviews/technical`)
        .send({
          scheduledAt,
          locationId: id.location!,
          roomId: id.room!,
          panelMemberIds: [panelist],
          acknowledgeWarnings: true,
        })
        .expect(201);
      expect(booked.body.panelMembers.map((member: { id: number }) => member.id)).toEqual([
        panelist,
      ]);
      results.push({ role, status: booked.status, interview: booked.body.id });
    }
    save("canonical-booking", results);
  });

  it("retains valid record-bound membership IDs, adopted questions and drafts when team/job fields are cleared", async () => {
    const panelist = await staff("reader-retained-panel");
    const other = await staff("reader-retained-other");
    const client = await login("reader-retained-panel");
    const c = await candidate();
    const base = `/api/applicants/${c.application}/interviews/technical`;
    const booking = {
      scheduledAt: "2026-12-24T02:00:00Z",
      locationId: id.location!,
      roomId: id.room!,
      panelMemberIds: [panelist, other],
      acknowledgeWarnings: true,
    };
    const booked = await recruiter.post(base).send(booking).expect(201);
    const interview = booked.body.id as number;
    await client
      .post(`/api/interviews/${interview}/questions`)
      .send({ questionId: id.question!, notes: "READER_RETAINED_DRAFT", rating: 4, skipped: false })
      .expect(200);
    await client
      .post(`/api/interviews/${interview}/final-summary`)
      .send({ summary: "READER_RETAINED_SUMMARY" })
      .expect(200);
    await f.database
      .update(s.employees)
      .set({ teamId: null, roleId: null })
      .where(eq(s.employees.id, panelist));
    const before = await snapshot();
    const patched = await recruiter
      .patch(base)
      .send({ ...booking, scheduledAt: "2026-12-24T03:00:00Z" })
      .expect(200);
    const after = await snapshot();
    save("retained-panel-snapshots", { before, after });
    expect(patched.body.id).toBe(interview);
    for (const table of [
      "interview_panel_members",
      "interview_question_snapshot",
      "interview_question_answers",
      "email_outbox",
    ])
      expect(after[table], table).toEqual(before[table]);
    const questions = await client.get(`/api/interviews/${interview}/questions`).expect(200);
    expect(questions.text).toContain("READER_RETAINED_DRAFT");
    expect(questions.text).toContain("READER_PRIVATE_ANSWER");
    const detail = await client.get(`/api/interviews/${interview}`).expect(200);
    expect(detail.text).toContain("READER_RETAINED_SUMMARY");
    save("retained-panel", {
      interview,
      sameMembers: true,
      sameQuestions: true,
      sameDrafts: true,
      sameOutbox: true,
      questionRead: 200,
      detailRead: 200,
    });
  });
});
