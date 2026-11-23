import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { connectPostgres } from "../../../__tests__/fixtures/postgresFixture.js";
import { eq } from "drizzle-orm";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
import { createPostgresSnapshotDatabase, type SnapshotDatabase } from "../../readSnapshot.js";
import { createRarStore } from "../../recruitment/rars.js";
import { createApplicantStore } from "../../recruitment/applicants.js";
import { createApplicantProfileStore } from "../../recruitment/applicantProfiles.js";
import { createEmployeeStore } from "../../people/employees.js";
import { createInterviewStore } from "../../recruitment/interviews.js";
import { createInterviewCalendarStore } from "../../recruitment/interviewCalendar.js";
import { createHomeActionStore } from "../../recruitment/homeActions.js";
import { createReviewStore } from "../../recruitment/review.js";
import { createReportStore } from "../../recruitment/reports.js";
import { createCapabilityExceptionStore } from "../../capability/capabilityExceptions.js";
import { createCapabilityTeamStore } from "../../capability/capabilityTeams.js";
import { createAdminStore } from "../../settings/admin.js";
import * as s from "../../schema.js";
const state = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
}));
const url = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!url)("enterprise operational scoping on owned PostgreSQL", () => {
  let f: Omit<Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>, "database"> & {
    database: SnapshotDatabase;
  };
  const id: Record<string, number> = {};
  beforeAll(async () => {
    const fixture = await createRecruitmentPostgresFixture(url!);
    const ownedUrl = new URL(url!);
    ownedUrl.pathname = `/${fixture.schemaName}`;
    f = {
      ...fixture,
      database: createPostgresSnapshotDatabase(fixture.pool, () =>
        connectPostgres({ connectionString: ownedUrl.href, connectionTimeoutMillis: 5000 })
      ),
    };
    state.database = f.database;
    const db = f.database;
    const inserted = async (result: PromiseLike<Array<{ id: number }>>) =>
      Number((await result)[0].id);
    id.unitA = await inserted(db.insert(s.orgUnits).values({ name: "Synthetic A" }).returning());
    id.unitB = await inserted(db.insert(s.orgUnits).values({ name: "Synthetic B" }).returning());
    id.childUnit = await inserted(
      db.insert(s.orgUnits).values({ name: "Synthetic A child", parentId: id.unitA }).returning()
    );
    id.teamA = await inserted(
      db.insert(s.teams).values({ name: "Synthetic A team", orgUnitId: id.unitA }).returning()
    );
    id.teamB = await inserted(
      db.insert(s.teams).values({ name: "Synthetic B team", orgUnitId: id.unitB }).returning()
    );
    const employee = async (
      namecode: string,
      securityRole: "admin" | "manager" | "recruiter" | "user" | null,
      unit: number,
      manager: number | null = null,
      teamId: number | null = null
    ) =>
      inserted(
        db
          .insert(s.employees)
          .values({
            firstName: "Synthetic",
            lastName: namecode,
            namecode,
            securityRole,
            orgUnitId: unit,
            lineManagerId: manager,
            teamId,
          })
          .returning()
      );
    id.admin = await employee("scope-admin", "admin", id.unitB!);
    id.root = await employee("scope-root", "manager", id.unitA!);
    let parent = id.root!;
    for (let level = 0; level < 12; level++)
      parent = await employee(`roleless-link-${level}`, null, id.unitA!, parent);
    id.ownerA = await employee("scope-owner-a", "manager", id.unitA!, parent, id.teamA);
    id.ownerB = await employee("scope-owner-b", "manager", id.unitB!, null, id.teamB);
    id.recruiter = await employee("scope-recruiter", "recruiter", id.unitA!, null, id.teamA);
    id.delegated = await employee("scope-delegated", "recruiter", id.unitB!);
    id.panel = await employee("scope-panel", "user", id.unitB!);
    id.unrelated = await employee("scope-unrelated", "manager", id.unitB!);
    await db
      .insert(s.employeeOrgScopeGrants)
      .values({ employeeId: id.delegated!, orgUnitId: id.unitA!, includeDescendants: true })
      .returning();
    const band = await inserted(db.insert(s.payBands).values({ name: "Scope band" }).returning());
    const discipline = await inserted(
      db.insert(s.disciplines).values({ name: "Scope discipline" }).returning()
    );
    const competency = await inserted(
      db
        .insert(s.competencies)
        .values({ name: "Scope competency", disciplineId: discipline })
        .returning()
    );
    id.role = await inserted(
      db
        .insert(s.roles)
        .values({
          name: "Scope role",
          title: "Scope role",
          payBandId: band,
          competencyId: competency,
        })
        .returning()
    );
    id.location = await inserted(
      db
        .insert(s.locations)
        .values({
          name: "Scope office",
          timeZone: "Australia/Adelaide",
          opensAt: "09:00:00",
          closesAt: "17:00:00",
        })
        .returning()
    );
    id.room = await inserted(
      db
        .insert(s.locationRooms)
        .values({ locationId: id.location!, name: "Scope room" })
        .returning()
    );
    id.status = await inserted(
      db
        .insert(s.rarStatuses)
        .values({ name: "Scope planned", sortOrder: 0, stage: "start" })
        .returning()
    );
    if (!(await db.select().from(s.workflowStates)).length)
      await db
        .insert(s.workflowStates)
        .values({ name: "New", sortOrder: 0, section: "entry" })
        .returning();
    id.workflow = (await db.select().from(s.workflowStates))[0]!.id;
    const rar = async (name: string, unit: number, manager: number) =>
      inserted(
        db
          .insert(s.rars)
          .values({
            link: name,
            req: name.toLowerCase(),
            roleId: id.role!,
            locationId: id.location!,
            quantity: 1,
            statusId: id.status!,
            orgUnitId: unit,
            hiringManagerEmployeeId: manager,
            createdByEmployeeId: id.admin!,
          })
          .returning()
      );
    id.rarA = await rar("SCOPE-A", id.unitA!, id.ownerA!);
    id.rarB = await rar("SCOPE-B", id.unitB!, id.ownerB!);
    await db
      .insert(s.rarRecruiters)
      .values({ rarId: id.rarA!, employeeId: id.recruiter! })
      .returning();
    id.profile = await inserted(
      db
        .insert(s.applicantProfiles)
        .values({ firstName: "Shared", lastName: "Synthetic", employeeId: id.ownerB })
        .returning()
    );
    const app = async (rarId: number) =>
      inserted(
        db
          .insert(s.rarApplicants)
          .values({
            rarId,
            applicantProfileId: id.profile!,
            workflowStateId: id.workflow!,
            currentOrganisation: "Synthetic",
            currentRole: "Synthetic",
            education: "Synthetic",
          })
          .returning()
      );
    id.appA = await app(id.rarA!);
    id.appB = await app(id.rarB!);
    if (
      !(await db.select().from(s.interviewTypes).where(eq(s.interviewTypes.name, "technical")))
        .length
    )
      await db.insert(s.interviewTypes).values({ name: "technical" }).returning();
    id.type = (
      await db.select().from(s.interviewTypes).where(eq(s.interviewTypes.name, "technical"))
    )[0]!.id;
    id.interviewA = await inserted(
      db
        .insert(s.interviews)
        .values({
          rarApplicantId: id.appA!,
          interviewTypeId: id.type!,
          roomId: id.room!,
          scheduledAt: new Date("2050-12-01T00:00:00Z"),
        })
        .returning()
    );
    await db
      .insert(s.interviewPanelMembers)
      .values({
        interviewId: id.interviewA!,
        employeeId: id.panel!,
        finalSummary: "PRIVATE_UNPUBLISHED_EVIDENCE",
      })
      .returning();
    await db
      .insert(s.interviewQuestions)
      .values([
        {
          question: "Question A",
          interviewTypeId: id.type!,
          orgUnitId: id.unitA!,
          employeeId: id.admin!,
        },
        {
          question: "Question B",
          interviewTypeId: id.type!,
          orgUnitId: id.unitB!,
          employeeId: id.admin!,
        },
      ])
      .returning();
  }, 120000);
  afterAll(async () => f?.cleanup());
  const scoped = <T>(username: string, action: () => Promise<T>) =>
    createOrganisationStore(f.database).readSnapshot(username, action);
  it("uses twelve roleless connecting levels, explicit delegates and named recruiters without automatic department grants", async () => {
    const organisation = createOrganisationStore(f.database);
    const root = await organisation.scope("scope-root");
    expect(root.employeeIds).toContain(id.ownerA);
    expect(root.orgUnitIds).toEqual([]);
    expect((await organisation.scope("scope-delegated")).orgUnitIds).toEqual([
      id.unitA,
      id.childUnit,
    ]);
    expect((await organisation.scope("scope-recruiter")).orgUnitIds).toEqual([]);
    for (const username of ["scope-root", "scope-delegated", "scope-recruiter"]) {
      const rows = await scoped(username, () => createRarStore(f.database).list());
      expect(rows.map((row) => (row as { id: number }).id)).toEqual([id.rarA]);
    }
    expect(await scoped("scope-unrelated", () => createRarStore(f.database).list())).toEqual([]);
    expect((await scoped("scope-admin", () => createRarStore(f.database).list())).length).toBe(2);
  });
  it("scopes shared profile application counts/history and hides an unrelated linked employee", async () => {
    const detail = await scoped("scope-root", () =>
      createApplicantProfileStore(f.database).get(id.profile!)
    );
    expect(detail).toMatchObject({ applicationCount: 1, employeeId: null, employeeName: null });
    expect(detail?.applications.map((row) => row.id)).toEqual([id.appA]);
    expect(
      await scoped("scope-root", () => createApplicantStore(f.database).get(id.appB!))
    ).toBeUndefined();
    expect(
      await scoped("scope-root", () => createApplicantStore(f.database).countByRar(id.rarB!))
    ).toBe(0);
    expect(
      await createApplicantProfileStore(f.database).update(
        id.profile!,
        { firstName: "Forbidden", lastName: "Change" },
        "scope-root"
      )
    ).toBeUndefined();
    expect(
      (
        await f.database
          .select()
          .from(s.applicantProfiles)
          .where(eq(s.applicantProfiles.id, id.profile!))
      )[0]!.firstName
    ).toBe("Shared");
  });
  it("restricts bulk-workflow membership reads in SQL before validating requested IDs", async () => {
    const queries: string[] = [];
    const database = drizzle(f.pool, {
      schema: s,
      logger: {
        logQuery(query) {
          queries.push(query);
        },
      },
    });
    expect(
      await createApplicantStore(database).changeWorkflowStateBulk(
        id.rarA!,
        [id.appA!, id.appB!],
        id.workflow!,
        "scope-root"
      )
    ).toEqual({ changed: [], notOnRar: [id.appB] });
    const membership = queries.find(
      (query) => query.includes('from "rar_applicants"') && query.includes("order by")
    )!;
    expect(membership).toMatch(/"rar_applicants"\."rarId" = \$\d+/);
    expect(membership).toContain("from rars osr");
  });
  it("allows own panellist context and calendar without granting RAR, application or draft access elsewhere", async () => {
    const interviews = await scoped("scope-panel", () =>
      createInterviewStore().listByPanelMember(id.panel!)
    );
    expect(interviews.map((row) => row.id)).toEqual([id.interviewA]);
    expect(await scoped("scope-panel", () => createRarStore(f.database).list())).toEqual([]);
    expect(
      await scoped("scope-panel", () => createApplicantStore(f.database).get(id.appA!))
    ).toBeUndefined();
    expect(
      await createInterviewCalendarStore(f.database).get(id.interviewA!, "scope-panel")
    ).toMatchObject({ id: id.interviewA });
    expect(
      await createInterviewCalendarStore(f.database).get(id.interviewA!, "scope-unrelated")
    ).toBeUndefined();
    const visible = await scoped("scope-root", () => createInterviewStore().listAll());
    expect(JSON.stringify(visible)).not.toContain("PRIVATE_UNPUBLISHED_EVIDENCE");
  });
  it("filters report totals, questions and queues before aggregation", async () => {
    const pipeline = await scoped("scope-root", () => createReportStore().pipeline(new Date()));
    expect(pipeline.totals).toMatchObject({ rars: 1, applicants: 1 });
    const questions = (await scoped("scope-delegated", () =>
      createAdminStore(f.database).list()
    )) as { questions: Array<{ question: string }> };
    expect(questions.questions.map((row) => row.question)).toEqual(["Question A"]);
    const actions = await scoped("scope-root", () =>
      createHomeActionStore().compute(id.root!, "manager")
    );
    expect(actions.actions.find((action) => action.id === "screen-cvs")?.count).toBe(1);
    const unrelated = await scoped("scope-unrelated", () =>
      createHomeActionStore().compute(id.unrelated!, "manager")
    );
    expect(unrelated.actions.find((action) => action.id === "screen-cvs")?.count).toBe(0);
  });
  it("keeps whole-team cohorts for ancestors and delegates and administrator-wide insights", async () => {
    const store = createCapabilityTeamStore(f.database);
    expect((await store.listTeams("scope-root")).map((team) => team.id)).toEqual([id.teamA]);
    expect((await store.listTeams("scope-delegated")).map((team) => team.id)).toEqual([id.teamA]);
    expect((await store.listTeams("scope-admin")).map((team) => team.id)).toEqual([
      id.teamA,
      id.teamB,
    ]);
    const full = await store.getTeam(id.teamA!, "scope-root");
    expect(full.matrix.employees.map((person) => person.id).sort()).toEqual(
      [id.ownerA, id.recruiter].sort()
    );
    expect(full.workflow.reviews.total.state).toBe("suppressed");
  });
  it("adopts questions only from the RAR's explicit department even for a global administrator", async () => {
    const db = f.database;
    await db
      .update(s.interviewQuestions)
      .set({ appliesToAllRoles: true })
      .where(eq(s.interviewQuestions.interviewTypeId, id.type!));
    await db
      .update(s.employees)
      .set({ teamId: id.teamB!, roleId: id.role! })
      .where(eq(s.employees.id, id.panel!));
    const applicant = (await createApplicantStore(db).create(
      id.rarA!,
      {
        firstName: "Question",
        lastName: "Adoption",
        currentOrganisation: "Synthetic",
        currentRole: "Synthetic",
        education: "Synthetic",
        defenceClearance: "No/None Stated",
        clearanceHeld: null,
        itarEligible: false,
        defenceExperience: "None",
        suitability: "no",
      },
      "scope-admin"
    )) as { id: number };
    const interview = await createInterviewStore().create(
      applicant.id,
      "technical",
      {
        scheduledAt: "2051-01-01T00:00:00Z",
        locationId: id.location!,
        roomId: id.room!,
        panelMemberIds: [id.panel!],
      },
      "scope-admin"
    );
    expect(interview).toBeDefined();
    const adopted = await db
      .select({ question: s.interviewQuestions.question })
      .from(s.interviewQuestionSnapshot)
      .innerJoin(
        s.interviewQuestions,
        eq(s.interviewQuestionSnapshot.questionId, s.interviewQuestions.id)
      )
      .where(eq(s.interviewQuestionSnapshot.interviewId, interview!.id));
    expect(adopted.map((row) => row.question)).toEqual(["Question A"]);
  });
  it("lets named recruiters edit unchanged ownership and accepts active roleless reporting managers", async () => {
    const input = {
      link: "SCOPE-A",
      req: "SCOPE-A",
      roleId: id.role!,
      locationId: id.location!,
      quantity: 2,
      statusId: id.status!,
      why: null,
      notes: null,
      orgUnitId: id.unitA!,
      hiringManagerEmployeeId: id.ownerA!,
      recruiterEmployeeIds: [id.recruiter!],
    };
    expect(
      await createRarStore(f.database).update(id.rarA!, input, "scope-recruiter")
    ).toMatchObject({ quantity: 2, orgUnitId: id.unitA });
    const [manager] = await f.database
      .select()
      .from(s.employees)
      .where(eq(s.employees.namecode, "roleless-link-0"));
    const created = await createEmployeeStore(f.database).create(
      {
        firstName: "Synthetic",
        lastName: "Roleless reporting",
        namecode: "scope-roleless-child",
        orgUnitId: id.unitA!,
        teamId: null,
        roleId: null,
        locationId: null,
        lineManagerId: manager!.id,
      },
      "scope-root"
    );
    expect(created).toMatchObject({ lineManagerId: manager!.id, securityRole: null });
  });
  it("does not let an unrelated manager request a private assignment exception", async () => {
    const result = await f.database
      .insert(s.employees)
      .values({
        firstName: "Synthetic",
        lastName: "Sibling employee",
        namecode: "scope-sibling-roleless",
        orgUnitId: id.unitB!,
        securityRole: null,
        lineManagerId: id.ownerB!,
      })
      .returning();
    const employeeId = Number(result[0].id);
    await expect(
      createCapabilityExceptionStore(f.database).createException(
        { employeeId, targetRoleId: id.role!, reason: "Out-of-scope request" },
        "scope-root"
      )
    ).rejects.toMatchObject({ status: 404 });
  });
  it("retains email-recipient custody references with a safe employee-deletion conflict", async () => {
    const result = await f.database
      .insert(s.employees)
      .values({
        firstName: "Synthetic",
        lastName: "Notification recipient",
        namecode: "scope-recipient",
        orgUnitId: id.unitA!,
        securityRole: "user",
      })
      .returning();
    const employeeId = Number(result[0].id),
      now = new Date();
    await f.database
      .insert(s.emailOutbox)
      .values({
        eventType: "panel-assigned",
        recipientId: employeeId,
        eventKey: "scope-custody",
        windowKey: "once",
        tasks: [],
        state: "cancelled",
        attempts: 0,
        availableAt: now,
        messageId: "scope-custody@example.test",
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await expect(createEmployeeStore(f.database).remove(employeeId, "scope-admin")).resolves.toBe(
      "organisation_reference"
    );
    expect(
      (await f.database.select().from(s.employees).where(eq(s.employees.id, employeeId))).length
    ).toBe(1);
  });
  it("rechecks revoked delegated scope after an actual organisation-control lock wait", async () => {
    const connection = await f.pool.connect();
    await connection.query("BEGIN");
    await connection.query("SELECT id FROM organisation_control WHERE id=1 FOR UPDATE");
    await connection.query('DELETE FROM employee_org_scope_grants WHERE "employeeId"=$1', [
      id.delegated,
    ]);
    const writing = createApplicantStore(f.database).changeWorkflowState(
      id.appA!,
      id.workflow!,
      "scope-delegated"
    );
    let observed = false;
    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        const { rows: rows } = await f.pool.query(
          "SELECT 1 FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name ='organisation_control' LIMIT 1",
          [f.schemaName]
        );
        if ((rows as unknown[]).length) {
          observed = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await connection.query("COMMIT");
      expect(observed).toBe(true);
      expect(await writing).toBeUndefined();
    } finally {
      await connection.query("ROLLBACK");
      connection.release();
      await f.database
        .insert(s.employeeOrgScopeGrants)
        .values({ employeeId: id.delegated!, orgUnitId: id.unitA!, includeDescendants: true })
        .returning();
    }
  });
  it("returns a scoped review mutation projection inside its authority transaction", async () => {
    for (const name of ["Technical interview", "Soft-skills interview"])
      if (
        !(await f.database.select().from(s.workflowStates).where(eq(s.workflowStates.name, name)))
          .length
      )
        await f.database
          .insert(s.workflowStates)
          .values({ name, sortOrder: 1, section: "interview" })
          .returning();
    const technical = (
      await f.database
        .select()
        .from(s.workflowStates)
        .where(eq(s.workflowStates.name, "Technical interview"))
    )[0]!;
    await f.database
      .update(s.rarApplicants)
      .set({ workflowStateId: technical.id })
      .where(eq(s.rarApplicants.id, id.appA!));
    await f.database
      .update(s.interviewPanelMembers)
      .set({ published: true, finalSummary: "Synthetic published evidence" })
      .where(eq(s.interviewPanelMembers.interviewId, id.interviewA!));
    const result = await createReviewStore().recordDecision(
      id.appA!,
      "technical",
      { decision: "proceed", note: null },
      "scope-root"
    );
    expect(result).toMatchObject({ decision: { decision: "proceed" } });
  });
  it("checks old and new ownership and team containment inside mutation transactions", async () => {
    const input = {
      link: "SCOPE-NEW",
      req: "SCOPE-NEW",
      roleId: id.role!,
      locationId: id.location!,
      quantity: 1,
      statusId: id.status!,
      why: null,
      notes: null,
      orgUnitId: id.unitA!,
      hiringManagerEmployeeId: id.ownerA!,
      recruiterEmployeeIds: [id.recruiter!],
    };
    await expect(createRarStore(f.database).create(input, "scope-recruiter")).rejects.toMatchObject(
      { status: 403 }
    );
    const created = (await createRarStore(f.database).create(input, "scope-root")) as {
      id: number;
    };
    expect(created.id).toBeGreaterThan(0);
    expect(await createRarStore(f.database).update(id.rarB!, input, "scope-root")).toBeUndefined();
    await expect(
      createEmployeeStore(f.database).create(
        {
          firstName: "Synthetic",
          lastName: "Mismatch",
          namecode: null,
          orgUnitId: id.unitA!,
          teamId: id.teamB!,
          roleId: null,
          locationId: null,
          lineManagerId: id.root!,
        },
        "scope-root"
      )
    ).rejects.toMatchObject({ code: "team_department_mismatch" });
    expect(
      await createApplicantStore(f.database).changeWorkflowState(
        id.appB!,
        id.workflow!,
        "scope-root"
      )
    ).toBeUndefined();
    expect(
      await createApplicantStore(f.database).changeWorkflowState(
        id.appA!,
        id.workflow!,
        "scope-root"
      )
    ).toMatchObject({ id: id.appA });
  });
});
