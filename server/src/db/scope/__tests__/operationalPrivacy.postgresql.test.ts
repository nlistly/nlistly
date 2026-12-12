import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { connectPostgres } from "../../../__tests__/fixtures/postgresFixture.js";
import { eq } from "drizzle-orm";
import { createApp } from "../../../http/app.js";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createPostgresSnapshotDatabase } from "../../readSnapshot.js";
import { createGraduateStore } from "../../graduates/store.js";
import { createApplicantProfileStore } from "../../recruitment/applicantProfiles.js";
import { createApplicantStore } from "../../recruitment/applicants.js";
import { createInterviewStore } from "../../recruitment/interviews.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
import { withOperationalScope } from "../operationalScope.js";
import * as s from "../../schema.js";
const state = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
  checkDatabase: async () => true,
}));
const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!explicit)("operational privacy corrections on actual HTTP/PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  const id: Record<string, number> = {};
  let app: ReturnType<typeof createApp>;
  const agents: Record<string, ReturnType<typeof request.agent>> = {};
  const insert = async (q: PromiseLike<unknown>) =>
    Number(((await q) as Array<{ id: number }>)[0].id);
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(explicit!);
    const controlUrl = new URL(explicit!);
    controlUrl.pathname = `/${f.schemaName}`;
    state.database = createPostgresSnapshotDatabase(f.pool, () =>
      connectPostgres({ connectionString: controlUrl.href, connectionTimeoutMillis: 5000 })
    );
    const db = f.database;
    id.team = await insert(
      db.insert(s.teams).values({ name: "Privacy synthetic team", orgUnitId: 1 }).returning()
    );
    id.band = await insert(db.insert(s.payBands).values({ name: "Privacy band" }).returning());
    id.discipline = await insert(
      db.insert(s.disciplines).values({ name: "Privacy discipline" }).returning()
    );
    id.competency = await insert(
      db
        .insert(s.competencies)
        .values({ name: "Privacy competency", disciplineId: id.discipline! })
        .returning()
    );
    id.role = await insert(
      db
        .insert(s.roles)
        .values({
          name: "Privacy role",
          title: "Privacy role",
          payBandId: id.band!,
          competencyId: id.competency!,
        })
        .returning()
    );
    for (const [name, role] of [
      ["privacy-admin", "admin"],
      ["privacy-manager", "manager"],
      ["privacy-recruiter", "recruiter"],
      ["privacy-global-recruiter", "recruiter"],
      ["privacy-candidate", "user"],
      ["privacy-panel", "user"],
    ] as const) {
      id[name] = await insert(
        db
          .insert(s.employees)
          .values({
            namecode: name,
            firstName: "Fictional",
            lastName: name,
            securityRole: role,
            orgUnitId: 1,
            teamId: id.team!,
            roleId: id.role!,
          })
          .returning()
      );
    }
    for (const name of ["privacy-recruiter", "privacy-manager"])
      await db
        .insert(s.employeeOrgScopeGrants)
        .values({ employeeId: id[name]!, orgUnitId: 1, includeDescendants: false })
        .returning();
    id.location = await insert(
      db
        .insert(s.locations)
        .values({
          name: "Privacy office",
          timeZone: "Australia/Adelaide",
          opensAt: "09:00:00",
          closesAt: "17:00:00",
        })
        .returning()
    );
    id.room = await insert(
      db
        .insert(s.locationRooms)
        .values({ name: "Privacy room", locationId: id.location! })
        .returning()
    );
    id.status = await insert(
      db
        .insert(s.rarStatuses)
        .values({ name: "Privacy planned", stage: "start", sortOrder: 0 })
        .returning()
    );
    id.type = (
      await db.select().from(s.interviewTypes).where(eq(s.interviewTypes.name, "technical"))
    )[0]!.id;
    id.workflow = (
      await db.select().from(s.workflowStates).where(eq(s.workflowStates.name, "New"))
    )[0]!.id;
    id.rar = await insert(
      db
        .insert(s.rars)
        .values({
          link: "PRIVACY",
          req: "privacy",
          quantity: 1,
          roleId: id.role!,
          locationId: id.location!,
          statusId: id.status!,
          createdByEmployeeId: id["privacy-admin"]!,
          orgUnitId: 1,
          hiringManagerEmployeeId: id["privacy-admin"]!,
        })
        .returning()
    );
    id.question = await insert(
      db
        .insert(s.interviewQuestions)
        .values({
          question: "Synthetic private question",
          expectedAnswer: "OWN_INTERVIEW_EXPECTED_ANSWER_SENTINEL",
          appliesToAllRoles: true,
          interviewTypeId: id.type!,
          orgUnitId: 1,
          employeeId: id["privacy-admin"]!,
        })
        .returning()
    );
    app = createApp({
      authenticate: (req, _res, next) =>
        req.logIn({ uid: String(req.body.username), authorizedByGroupSearch: true }, next),
    });
    for (const name of [
      "privacy-admin",
      "privacy-manager",
      "privacy-recruiter",
      "privacy-global-recruiter",
      "privacy-candidate",
      "privacy-panel",
    ]) {
      const agent = request.agent(app);
      await agent
        .post("/api/auth/login")
        .send({ username: name, password: "synthetic" })
        .expect(200);
      agents[name] = agent;
    }
  }, 120000);
  afterAll(async () => {
    await f?.cleanup();
  });
  const booking = (
    panelMemberIds = [id["privacy-candidate"]!, id["privacy-panel"]!],
    day = "10"
  ) => ({
    scheduledAt: `2026-12-${day}T02:00:00.000Z`,
    locationId: id.location!,
    roomId: id.room!,
    panelMemberIds,
    acknowledgeWarnings: true,
  });
  async function candidate(rarId = id.rar!, employeeId: number | null = null) {
    const profile = await insert(
      f.database
        .insert(s.applicantProfiles)
        .values({ firstName: "Before", lastName: "Synthetic candidate", employeeId })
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
  async function hiddenRar() {
    const unit = await insert(
      f.database
        .insert(s.orgUnits)
        .values({ name: `Hidden synthetic ${Math.random()}` })
        .returning()
    );
    return insert(
      f.database
        .insert(s.rars)
        .values({
          link: "HIDDEN",
          req: `hidden-${unit}`,
          quantity: 1,
          roleId: id.role!,
          locationId: id.location!,
          statusId: id.status!,
          createdByEmployeeId: id["privacy-admin"]!,
          orgUnitId: unit,
          hiringManagerEmployeeId: null,
        })
        .returning()
    );
  }
  async function snapshot() {
    const tables = [
      "applicants",
      "rar_applicants",
      "employees",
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
    ];
    const result: Record<string, unknown> = {};
    for (const table of tables)
      result[table] = (await f.pool.query(`SELECT * FROM "${table}" ORDER BY id`)).rows;
    return result;
  }
  async function staff(label: string, overrides: Partial<typeof s.employees.$inferInsert> = {}) {
    return insert(
      f.database
        .insert(s.employees)
        .values({
          namecode: `privacy-${label}-${Math.random()}`,
          firstName: "Fictional",
          lastName: label,
          orgUnitId: 1,
          securityRole: "user",
          teamId: id.team!,
          roleId: id.role!,
          ...overrides,
        })
        .returning()
    );
  }
  async function waitFor(table: string) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const { rows: rows } = await f.pool.query(
        "SELECT DISTINCT waiting.pid \"transactionId\" FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name =$2",
        [f.schemaName, table]
      );
      if ((rows as unknown[]).length) return rows;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`No actual owned-schema engine waiter on ${table}`);
  }
  it("shares department-free identities while preserving application and employee boundaries", async () => {
    const actor = agents["privacy-global-recruiter"]!;
    const scope = await createOrganisationStore(f.database).scope("privacy-global-recruiter");
    expect(scope.orgUnitIds).toEqual([]);
    const created = await actor
      .post("/api/applicant-profiles")
      .send({ firstName: "Global", lastName: "Applicant" })
      .expect(201);
    const profileId = created.body.id as number;
    expect(created.body).not.toHaveProperty("orgUnitId");
    expect(created.body).not.toHaveProperty("orgUnitName");
    await actor
      .patch(`/api/applicant-profiles/${profileId}`)
      .send({ firstName: "Global", lastName: "Renamed" })
      .expect(200);
    const input = {
      applicantProfileId: profileId,
      firstName: "Must not",
      lastName: "Overwrite",
      currentOrganisation: "Synthetic",
      currentRole: "Synthetic",
      education: "Synthetic",
      defenceClearance: "No/None Stated",
      clearanceHeld: null,
      itarEligible: false,
      defenceExperience: "None",
      suitability: "no",
    };
    const store = createApplicantStore(f.database);
    const hiddenRarId = await hiddenRar();
    await store.create(hiddenRarId, input, "privacy-admin");
    await store.create(id.rar!, input, "privacy-recruiter");
    const applications = await f.database
      .select()
      .from(s.rarApplicants)
      .where(eq(s.rarApplicants.applicantProfileId, profileId));
    const hidden = applications.find((application) => application.rarId === hiddenRarId)!;
    const visible = applications.find((application) => application.rarId === id.rar)!;
    const globalView = await actor.get(`/api/applicant-profiles/${profileId}`).expect(200);
    expect(globalView.body).toMatchObject({
      firstName: "Global",
      lastName: "Renamed",
      applicationCount: 0,
      applications: [],
    });
    const scoped = await agents["privacy-recruiter"]!.get(
      `/api/applicant-profiles/${profileId}`
    ).expect(200);
    expect(scoped.body.applicationCount).toBe(1);
    expect(scoped.body.applications.map((application: { id: number }) => application.id)).toEqual([
      visible.id,
    ]);
    await actor.get(`/api/applicants/${hidden.id}`).expect(404);
    await agents["privacy-candidate"]!.get(`/api/applicant-profiles/${profileId}`).expect(403);
    expect(
      (await actor.get("/api/applicant-profiles").expect(200)).body.some(
        (profile: { id: number }) => profile.id === profileId
      )
    ).toBe(true);
    const orphan = await actor
      .post("/api/applicant-profiles")
      .send({ firstName: "Independent", lastName: "Orphan" })
      .expect(201);
    await actor.delete(`/api/applicant-profiles/${orphan.body.id}`).expect(204);
    expect(
      await f.database
        .select()
        .from(s.applicantProfiles)
        .where(eq(s.applicantProfiles.id, orphan.body.id))
    ).toEqual([]);
  });
  it.each(["post", "patch"] as const)(
    "AUTH003 %s revalidates candidate link after a real authority/profile wait",
    async (method) => {
      const c = await candidate();
      const employee = await staff(`link-first-${method}`);
      const input = booking([employee, id["privacy-panel"]!], method === "post" ? "10" : "11");
      if (method === "patch")
        await agents["privacy-recruiter"]!.post(
          `/api/applicants/${c.application}/interviews/technical`
        )
          .send(booking([id["privacy-admin"]!, id["privacy-panel"]!], "11"))
          .expect(201);
      const before = await snapshot();
      const blocker = await f.pool.connect();
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM applicants WHERE id=$1 FOR UPDATE", [c.profile]);
      const linking = agents["privacy-admin"]!.post(`/api/applicant-profiles/${c.profile}/employee`)
        .send({ employeeId: employee })
        .then((r) => r);
      let saving: Promise<request.Response> | undefined;
      try {
        await waitFor("applicants");
        saving = agents["privacy-recruiter"]![method](
          `/api/applicants/${c.application}/interviews/technical`
        )
          .send(input)
          .then((r) => r);
        await waitFor("organisation_control");
        await blocker.query("COMMIT");
        expect((await linking).status).toBe(200);
        expect((await saving).status).toBe(409);
        const after = await snapshot();
        for (const table of Object.keys(before).filter(
          (t) => !["applicants", "audit_events"].includes(t)
        ))
          expect(after[table], table).toEqual(before[table]);
        const audits = after.audit_events as Array<{ entityType: string; action: string }>;
        expect(
          audits
            .slice((before.audit_events as unknown[]).length)
            .map((a) => [a.entityType, a.action])
        ).toEqual([["applicant", "employee_linked"]]);
        expect(
          (
            await f.database
              .select()
              .from(s.applicantProfiles)
              .where(eq(s.applicantProfiles.id, c.profile))
          )[0]!.employeeId
        ).toBe(employee);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await Promise.allSettled([linking, ...(saving ? [saving] : [])]);
      }
    },
    20000
  );
  it.each(["post", "patch"] as const)(
    "AUTH003 %s-first then queued link cannot turn an existing panel member into their own candidate",
    async (method) => {
      const c = await candidate();
      const employee = await staff("booking-first");
      const day = method === "post" ? "14" : "23";
      if (method === "patch")
        await agents["privacy-recruiter"]!.post(
          `/api/applicants/${c.application}/interviews/technical`
        )
          .send(booking([id["privacy-admin"]!, id["privacy-panel"]!], day))
          .expect(201);
      const blocker = await f.pool.connect();
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM applicants WHERE id=$1 FOR UPDATE", [c.profile]);
      const saving = agents["privacy-recruiter"]![method](
        `/api/applicants/${c.application}/interviews/technical`
      )
        .send(booking([employee, id["privacy-panel"]!], day))
        .then((r) => r);
      let linking: Promise<request.Response> | undefined;
      try {
        await waitFor("applicants");
        linking = agents["privacy-admin"]!.post(`/api/applicant-profiles/${c.profile}/employee`)
          .send({ employeeId: employee })
          .then((r) => r);
        await waitFor("organisation_control");
        await blocker.query("COMMIT");
        expect((await saving).status).toBe(method === "post" ? 201 : 200);
        expect((await linking).status).toBe(409);
        expect(
          (
            await f.database
              .select()
              .from(s.applicantProfiles)
              .where(eq(s.applicantProfiles.id, c.profile))
          )[0]!.employeeId
        ).toBeNull();
        const before = await snapshot();
        expect(
          await createApplicantProfileStore(f.database).createOrLinkEmployee(
            c.profile,
            { employeeId: employee },
            "privacy-admin"
          )
        ).toEqual({ status: "conflict" });
        expect(await snapshot()).toEqual(before);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await Promise.allSettled([saving, ...(linking ? [linking] : [])]);
      }
    },
    20000
  );
  it("AUTH003 coincident applicant/employee numeric IDs alone never identify the candidate", async () => {
    const sameId = 800000;
    await f.database
      .insert(s.employees)
      .values({
        id: sameId,
        namecode: "privacy-coincident",
        firstName: "Same",
        lastName: "Name",
        orgUnitId: 1,
        securityRole: "user",
        teamId: id.team!,
        roleId: id.role!,
      })
      .returning();
    await f.database
      .insert(s.applicantProfiles)
      .values({ id: sameId, firstName: "Same", lastName: "Name", employeeId: null })
      .returning();
    const application = await insert(
      f.database
        .insert(s.rarApplicants)
        .values({ rarId: id.rar!, applicantProfileId: sameId, workflowStateId: id.workflow! })
        .returning()
    );
    await agents["privacy-recruiter"]!.post(`/api/applicants/${application}/interviews/technical`)
      .send(booking([sameId], "21"))
      .expect(201);
    expect(
      (
        await f.database
          .select()
          .from(s.applicantProfiles)
          .where(eq(s.applicantProfiles.id, sameId))
      )[0]!.employeeId
    ).toBeNull();
  });
  it("AUTH003 link and booking audit failures roll back identity, dependent rows and outbox", async () => {
    const c = await candidate();
    const employee = await staff("audit-rollback");
    const before = await snapshot();
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION privacy_audit_failure_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic privacy audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER privacy_audit_failure BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION privacy_audit_failure_function()"
    );
    try {
      const profileStore = createApplicantProfileStore(f.database);
      await expect(
        profileStore.createOrLinkEmployee(c.profile, { employeeId: employee }, "privacy-admin")
      ).rejects.toMatchObject({ cause: { message: "Synthetic privacy audit failure" } });
      expect(await snapshot()).toEqual(before);
      await expect(
        profileStore.createOrLinkEmployee(
          c.profile,
          {
            employee: {
              namecode: "privacy-created-rollback",
              firstName: "Fictional",
              lastName: "Rollback",
              orgUnitId: 1,
              teamId: id.team!,
              roleId: null,
              locationId: id.location!,
            },
          },
          "privacy-admin"
        )
      ).rejects.toMatchObject({ cause: { message: "Synthetic privacy audit failure" } });
      expect(await snapshot()).toEqual(before);
      await expect(
        createInterviewStore(f.database).create(
          c.application,
          "technical",
          booking([employee], "22"),
          "privacy-recruiter"
        )
      ).rejects.toMatchObject({ cause: { message: "Synthetic privacy audit failure" } });
      expect(await snapshot()).toEqual(before);
    } finally {
      await f.pool.query("DROP TRIGGER privacy_audit_failure ON audit_events");
    }
  });
  it("AUTH003 eligibility and direct stores reject disabled or no-app-access new panellists", async () => {
    const c = await candidate();
    const scope = await createOrganisationStore(f.database).scope("privacy-recruiter");
    for (const [label, attributes] of [
      ["disabled", { disabled: true }],
      ["roleless", { securityRole: null }],
      ["invalid-role", { securityRole: "not-an-app-role" }],
      ["role-case-alias", { securityRole: "USER" }],
      ["role-padded-alias", { securityRole: "user " }],
    ] as const) {
      const employee = await staff(label, attributes);
      const before = await snapshot();
      const eligible = await withOperationalScope(scope, () =>
        createInterviewStore(f.database).panelEligibility({
          applicantId: c.application,
          panelMemberIds: [employee],
        })
      );
      expect(eligible).toEqual({ missing: [employee], candidate: [], applicants: [] });
      await agents["privacy-recruiter"]!.post(
        `/api/applicants/${c.application}/interviews/technical`
      )
        .send(booking([employee], "17"))
        .expect(400);
      await expect(
        createInterviewStore(f.database).create(
          c.application,
          "technical",
          booking([employee], "17"),
          "privacy-recruiter"
        )
      ).rejects.toMatchObject({ status: 403 });
      expect(await snapshot()).toEqual(before);
    }
  });
  it.each(["post", "patch"] as const)(
    "AUTH003 %s repeats current app-enabled eligibility after an actual employee lock wait",
    async (method) => {
      const c = await candidate();
      const employee = await staff("eligibility-wait");
      const day = method === "post" ? "18" : "24";
      if (method === "patch")
        await agents["privacy-recruiter"]!.post(
          `/api/applicants/${c.application}/interviews/technical`
        )
          .send(booking([id["privacy-admin"]!, id["privacy-panel"]!], day))
          .expect(201);
      const before = await snapshot();
      const blocker = await f.pool.connect();
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM employees WHERE id=$1 FOR UPDATE", [employee]);
      const saving = agents["privacy-recruiter"]![method](
        `/api/applicants/${c.application}/interviews/technical`
      )
        .send(booking([employee], day))
        .then((r) => r);
      try {
        await waitFor("employees");
        await blocker.query('UPDATE employees SET "securityRole"=NULL WHERE id=$1', [employee]);
        await blocker.query("COMMIT");
        expect((await saving).status).toBe(403);
        const after = await snapshot();
        for (const table of Object.keys(before).filter((t) => t !== "employees"))
          expect(after[table], table).toEqual(before[table]);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await saving;
      }
    },
    20000
  );
  it("preserves retained contact and personnel history for authorised ordinary reads without mutation", async () => {
    const employeeId = await staff("history-owner", {
      namecode: "privacy-history-owner",
      securityRole: "manager",
      teamId: null,
      roleId: null,
    });
    const original = (
      await f.database.select().from(s.employees).where(eq(s.employees.id, employeeId))
    )[0]!;
    const baseline = {
      namecode: original.namecode,
      firstName: original.firstName,
      lastName: original.lastName,
      orgUnitId: 1,
      teamId: null,
      roleId: null,
      locationId: null,
    };
    await agents["privacy-admin"]!.patch(`/api/employees/${employeeId}`)
      .send({ ...baseline, email: "PRIVATE_PREVIOUS_CONTACT@example.test" })
      .expect(200);
    await agents["privacy-admin"]!.patch(`/api/employees/${employeeId}`)
      .send({ ...baseline, email: null })
      .expect(200);
    expect(
      (await f.database.select().from(s.employees).where(eq(s.employees.id, employeeId)))[0]
    ).toEqual(original);
    const historicalActor = await staff("PRIVATE_HISTORICAL_ACTOR");
    await f.database
      .insert(s.employeeTeamHistory)
      .values({
        employeeId,
        teamId: id.team!,
        startedAt: new Date("2020-01-01Z"),
        endedAt: new Date("2021-01-01Z"),
        createdByEmployeeId: historicalActor,
      })
      .returning();
    await f.database
      .insert(s.employeeRoleHistory)
      .values({
        employeeId,
        roleId: id.role!,
        startedAt: new Date("2020-01-01Z"),
        endedAt: new Date("2021-01-01Z"),
        createdByEmployeeId: historicalActor,
      })
      .returning();
    await f.database
      .insert(s.employeeAvailability)
      .values({ employeeId, weekday: 3, startTime: "10:00", endTime: "11:00" })
      .returning();
    const before = await snapshot();
    const privateRead = await agents["privacy-admin"]!.get(
      `/api/employees/${employeeId}/history`
    ).expect(200);
    expect(privateRead.text).toContain("PRIVATE_PREVIOUS_CONTACT@example.test");
    expect(privateRead.text).toContain("PRIVATE_HISTORICAL_ACTOR");
    const ordinary = request.agent(app);
    await ordinary
      .post("/api/auth/login")
      .send({ username: "privacy-history-owner", password: "synthetic" })
      .expect(200);
    await ordinary.get(`/api/employees/${employeeId}/history`).expect(200);
    const availability = await ordinary.get("/api/me/availability").expect(200);
    expect(availability.body.slots).toHaveLength(1);
    expect(await snapshot()).toEqual(before);
  });
  it("AUTH003 legacy invalid self-membership cannot read questions or perform evidence actions; other candidate panels remain valid", async () => {
    const own = await candidate(id.rar!, id["privacy-panel"]!);
    const interview = await insert(
      f.database
        .insert(s.interviews)
        .values({
          rarApplicantId: own.application,
          interviewTypeId: id.type!,
          roomId: id.room!,
          scheduledAt: new Date("2026-12-15T02:00:00Z"),
          durationMinutes: 60,
        })
        .returning()
    );
    const member = await insert(
      f.database
        .insert(s.interviewPanelMembers)
        .values({
          interviewId: interview,
          employeeId: id["privacy-panel"]!,
          finalSummary: "RETAIN_INVALID_HISTORY",
        })
        .returning()
    );
    await f.database
      .insert(s.interviewQuestionSnapshot)
      .values({ interviewId: interview, questionId: id.question! })
      .returning();
    const before = await snapshot();
    const actor = agents["privacy-panel"]!;
    const questions = await actor.get(`/api/interviews/${interview}/questions`);
    expect(questions.status).toBe(404);
    expect(questions.text).not.toContain("OWN_INTERVIEW_EXPECTED_ANSWER_SENTINEL");
    await actor.get(`/api/interviews/${interview}`).expect(404);
    expect(
      (await actor.get("/api/interviews").expect(200)).body.some(
        (i: { id: number }) => i.id === interview
      )
    ).toBe(false);
    await actor
      .post(`/api/interviews/${interview}/questions`)
      .send({ questionId: id.question, notes: "Forbidden", rating: 4, skipped: false })
      .expect(404);
    for (const action of ["final-summary", "publish-notes"])
      await actor
        .post(`/api/interviews/${interview}/${action}`)
        .send({ summary: "Forbidden" })
        .expect(404);
    const scope = await createOrganisationStore(f.database).scope("privacy-panel");
    const store = createInterviewStore(f.database);
    await withOperationalScope(scope, async () => {
      expect(await store.listQuestionsForInterview(interview, member)).toEqual([]);
      expect(await store.panelMemberIdFor(interview, id["privacy-panel"]!)).toBeUndefined();
    });
    expect(
      await store.upsertQuestionAnswer(
        member,
        id.question!,
        { notes: "Forbidden", rating: 4, skipped: false },
        "privacy-panel"
      )
    ).toBe("not_found");
    expect(
      await store.updateFinalSummary(interview, id["privacy-panel"]!, "Forbidden", "privacy-panel")
    ).toBe(false);
    expect(
      await store.publishNotes(interview, id["privacy-panel"]!, "Forbidden", "privacy-panel")
    ).toBe(false);
    expect(await snapshot()).toEqual(before);
    const other = await candidate();
    const allowed = await agents["privacy-recruiter"]!.post(
      `/api/applicants/${other.application}/interviews/technical`
    )
      .send(booking([id["privacy-panel"]!, id["privacy-admin"]!], "16"))
      .expect(201);
    await actor.get(`/api/interviews/${allowed.body.id}/questions`).expect(200);
  });
  it("AUTH002 hidden parent matching and nonmatching panel guesses are indistinguishable and SQL store refuses eligibility", async () => {
    const rar = await hiddenRar();
    const unit = (await f.database.select().from(s.rars).where(eq(s.rars.id, rar)))[0]!.orgUnitId;
    const employee = await staff("hidden-oracle", { orgUnitId: unit, teamId: null });
    const c = await candidate(rar, employee);
    const profile = await agents["privacy-recruiter"]!.get(
      `/api/applicant-profiles/${c.profile}`
    ).expect(200);
    expect(profile.body).toMatchObject({
      id: c.profile,
      employeeId: null,
      employeeName: null,
      applicationCount: 0,
      applications: [],
    });
    expect(profile.body).not.toHaveProperty("orgUnitId");
    const before = await snapshot();
    for (const method of ["post", "patch"] as const) {
      const matching = await agents["privacy-recruiter"]![method](
        `/api/applicants/${c.application}/interviews/technical`
      ).send(booking([employee, id["privacy-panel"]!]));
      const other = await agents["privacy-recruiter"]![method](
        `/api/applicants/${c.application}/interviews/technical`
      ).send(booking([id["privacy-admin"]!, id["privacy-panel"]!]));
      expect(matching.status).toBe(404);
      expect(other.status).toBe(404);
      expect(matching.body).toEqual(other.body);
    }
    const scope = await createOrganisationStore(f.database).scope("privacy-recruiter");
    await expect(
      withOperationalScope(scope, () =>
        createInterviewStore(f.database).panelEligibility({
          applicantId: c.application,
          panelMemberIds: [employee],
        })
      )
    ).rejects.toMatchObject({ status: 404 });
    expect(await snapshot()).toEqual(before);
  });
  it("AUTH001 denies every shared identity mutation with a hidden NULL-manager application while retaining visible projections", async () => {
    const c = await candidate();
    const hidden = await insert(
      f.database
        .insert(s.rarApplicants)
        .values({
          rarId: await hiddenRar(),
          applicantProfileId: c.profile,
          workflowStateId: id.workflow!,
        })
        .returning()
    );
    const view = await agents["privacy-recruiter"]!.get(
      `/api/applicant-profiles/${c.profile}`
    ).expect(200);
    expect(view.body.applicationCount).toBe(1);
    expect(view.body.applications.map((a: { id: number }) => a.id)).toEqual([c.application]);
    await agents["privacy-recruiter"]!.get(`/api/applicants/${hidden}`).expect(404);
    const before = await snapshot();
    const rename = await agents["privacy-recruiter"]!.patch(
      `/api/applicant-profiles/${c.profile}`
    ).send({ firstName: "Forbidden", lastName: "Rename", orgUnitId: 1 });
    const applicationRename = {
      firstName: "Forbidden",
      lastName: "Legacy application rename",
      currentOrganisation: "Fictional",
      currentRole: "Fictional",
      education: "Fictional",
      defenceClearance: "No/None Stated",
      clearanceHeld: null,
      itarEligible: false,
      defenceExperience: "None",
      suitability: "no",
    };
    await agents["privacy-recruiter"]!.patch(`/api/applicants/${c.application}`)
      .send(applicationRename)
      .expect(403);
    await expect(
      createApplicantStore(f.database).update(c.application, applicationRename, "privacy-recruiter")
    ).rejects.toMatchObject({ status: 403, code: "shared_profile_write_denied" });
    const link = await agents["privacy-manager"]!.post(
      `/api/applicant-profiles/${c.profile}/employee`
    ).send({ employeeId: id["privacy-candidate"] });
    const createEmployee = await agents["privacy-manager"]!.post(
      `/api/applicant-profiles/${c.profile}/employee`
    ).send({
      employee: {
        namecode: "privacy-hidden-must-not-create",
        firstName: "Fictional",
        lastName: "Forbidden",
        orgUnitId: 1,
        teamId: id.team!,
        roleId: null,
        locationId: id.location!,
      },
    });
    const remove = await agents["privacy-recruiter"]!.delete(
      `/api/applicant-profiles/${c.profile}`
    );
    expect([rename.status, link.status, createEmployee.status, remove.status]).toEqual([
      404, 404, 404, 404,
    ]);
    expect(await snapshot()).toEqual(before);
    const store = createApplicantProfileStore(f.database);
    expect(
      await store.update(
        c.profile,
        { firstName: "Forbidden", lastName: "Direct" },
        "privacy-recruiter"
      )
    ).toBeUndefined();
    expect(
      await store.createOrLinkEmployee(
        c.profile,
        { employeeId: id["privacy-candidate"]! },
        "privacy-manager"
      )
    ).toEqual({ status: "not_found" });
    expect(await store.remove(c.profile, "privacy-recruiter")).toBe("not_found");
    expect(await snapshot()).toEqual(before);
  });

  it("offers the graduate employee link only for an unlinked identity within people-management scope", async () => {
    const db = f.database;
    const manager = await staff("graduate-manager", {
      namecode: "link-manager",
      securityRole: "manager",
      specialistAssignments: [{ role: "recruiter", scope: "organisation", departmentIds: [] }],
    });
    await db.insert(s.employeeOrgScopeGrants).values({ employeeId: manager, orgUnitId: 1 });
    await staff("graduate-coordinator", { namecode: "link-coordinator", securityRole: "graduate" });
    const source = await candidate();
    const [graduate] = await db
      .insert(s.graduates)
      .values({
        programmeOrgUnitId: 1,
        createdByEmployeeId: manager,
        sourceApplicationId: source.application,
      })
      .returning();
    const store = createGraduateStore(db);
    const summary = async (username: string) =>
      (await store.workspace(username)).graduates.find((row) => row.id === graduate.id);

    expect(await summary("link-manager")).toHaveProperty(
      "linkableApplicantProfileId",
      source.profile
    );
    expect(await summary("link-coordinator")).not.toHaveProperty("linkableApplicantProfileId");

    await db.insert(s.rarApplicants).values({
      rarId: await hiddenRar(),
      applicantProfileId: source.profile,
      workflowStateId: id.workflow!,
    });
    expect(await summary("link-manager")).not.toHaveProperty("linkableApplicantProfileId");
    expect(await summary("privacy-admin")).toHaveProperty(
      "linkableApplicantProfileId",
      source.profile
    );

    const employee = await staff("graduate-target");
    const link = () =>
      agents["privacy-admin"]!.post(`/api/applicant-profiles/${source.profile}/employee`).send({
        employeeId: employee,
        requireActiveEmployee: true,
      });
    await db.update(s.employees).set({ disabled: true }).where(eq(s.employees.id, employee));
    await link().expect(404);
    expect(await summary("privacy-admin")).toMatchObject({
      employeeId: null,
      linkableApplicantProfileId: source.profile,
    });
    await db.update(s.employees).set({ disabled: false }).where(eq(s.employees.id, employee));
    await link().expect(200);
    expect(await summary("privacy-admin")).toMatchObject({ employeeId: employee });
    expect(await summary("privacy-admin")).not.toHaveProperty("linkableApplicantProfileId");
    await db.update(s.employees).set({ disabled: true }).where(eq(s.employees.id, employee));
    await link().expect(404);
    const inactive = await summary("privacy-admin");
    expect(inactive?.employeeId).toBeNull();
    expect(inactive).not.toHaveProperty("linkableApplicantProfileId");
  });
});
