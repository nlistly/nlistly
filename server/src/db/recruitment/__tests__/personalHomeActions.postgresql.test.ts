import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { connectPostgres } from "../../../__tests__/fixtures/postgresFixture.js";
import type { QueryResultRow as RowDataPacket } from "pg";
import type {
  EmailEventType,
  HomeActionContext,
  HomeActionItemsResponse,
  SecurityRole,
} from "@nlistly/shared";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
import { createPostgresSnapshotDatabase, type SnapshotDatabase } from "../../readSnapshot.js";
import { createHomeActionStore, homeActionTargetUrl } from "../homeActions.js";
import { operationalRarPredicate, withOperationalScope } from "../../scope/operationalScope.js";
import { createNotificationDomain } from "../../../notifications/domain.js";
import * as s from "../../schema.js";

const state = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
}));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
const NOW = new Date("2026-11-12T00:00:00Z");
const people = [
  { id: 1, namecode: "named-recruiter", securityRole: "recruiter", orgUnitId: 1 },
  { id: 2, namecode: "named-manager", securityRole: "manager", orgUnitId: 1 },
  { id: 3, namecode: "own-panel", securityRole: "user", orgUnitId: 2 },
  { id: 4, namecode: "sibling-recruiter", securityRole: "recruiter", orgUnitId: 2 },
  { id: 5, namecode: "reporting-manager", securityRole: "manager", orgUnitId: 1 },
  { id: 6, namecode: "unassigned-admin", securityRole: "admin", orgUnitId: 1 },
  { id: 7, namecode: "delegated-manager", securityRole: "manager", orgUnitId: 2 },
  { id: 8, namecode: "sibling-manager", securityRole: "manager", orgUnitId: 2 },
  { id: 9, namecode: "other-panel", securityRole: "user", orgUnitId: 1 },
] as const;

describe.skipIf(!url)("personal vs visible Home Actions on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let database: SnapshotDatabase;
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    const ownedUrl = new URL(url!);
    ownedUrl.pathname = `/${f.schemaName}`;
    database = createPostgresSnapshotDatabase(f.pool, () =>
      connectPostgres({ connectionString: ownedUrl.href, connectionTimeoutMillis: 5000 })
    );
    state.database = database;
    await database.insert(s.orgUnits).values({ id: 2, name: "Synthetic sibling" }).returning();
    await database.insert(s.payBands).values({ id: 1, name: "Synthetic band" }).returning();
    await database
      .insert(s.disciplines)
      .values({ id: 1000, name: "Synthetic discipline" })
      .returning();
    await database
      .insert(s.competencies)
      .values({ id: 1000, name: "Synthetic competency", disciplineId: 1000 })
      .returning();
    await database
      .insert(s.roles)
      .values({
        id: 1,
        name: "Synthetic role",
        title: "Synthetic role",
        payBandId: 1,
        competencyId: 1000,
      })
      .returning();
    await database
      .insert(s.locations)
      .values({
        id: 1,
        name: "Synthetic office",
        timeZone: "Australia/Adelaide",
        opensAt: "09:00:00",
        closesAt: "17:00:00",
      })
      .returning();
    await database
      .insert(s.locationRooms)
      .values({ id: 1, locationId: 1, name: "Synthetic room" })
      .returning();
    await database
      .insert(s.rarStatuses)
      .values([
        { id: 1, name: "Synthetic open", sortOrder: 0, stage: "in_progress" },
        { id: 2, name: "Synthetic closed", sortOrder: 1, stage: "end" },
      ])
      .returning();
    await database.delete(s.workflowStates);
    await database
      .insert(s.workflowStates)
      .values([
        { id: 1, name: "New", sortOrder: 0 },
        { id: 2, name: "Final assessment", sortOrder: 1 },
        { id: 3, name: "Technical interview", sortOrder: 2 },
        { id: 4, name: "Offer", sortOrder: 3 },
        { id: 5, name: "Rejected", sortOrder: 4 },
        { id: 6, name: "Soft-skills interview", sortOrder: 5 },
      ])
      .returning();
    const { rows: metadata } = await f.pool.query<RowDataPacket>(
      "SELECT VERSION() AS version, current_database() AS owned_schema, (SELECT COUNT(*) FROM drizzle.__drizzle_migrations) AS applied_migrations"
    );
    console.info("Owned personal Home fixture", metadata[0]);
  }, 120000);
  afterAll(async () => {
    if (!f) return;
    await f.cleanup();
    const config = new URL(url!);
    const verifier = await connectPostgres({
      database: config.pathname.slice(1),
      host: config.hostname,
      port: Number(config.port),
      user: decodeURIComponent(config.username),
      password: decodeURIComponent(config.password),
    });
    try {
      const { rows: rows } = await verifier.query<RowDataPacket>(
        "SELECT (SELECT COUNT(*)::integer FROM pg_database WHERE datname=$1) AS schemas_remaining, (SELECT COUNT(*)::integer FROM pg_stat_activity WHERE datname=$2) AS connections_remaining",
        [f.schemaName, f.schemaName]
      );
      expect(rows[0]).toMatchObject({ schemas_remaining: 0, connections_remaining: 0 });
      console.info("Owned personal Home cleanup verified", { schema: f.schemaName, ...rows[0] });
    } finally {
      await verifier.end();
    }
  }, 30000);
  beforeEach(async () => {
    for (const table of [
      s.interviewQuestionAnswers,
      s.applicantNotes,
      s.interviewReviewDecisions,
      s.interviewPanelMembers,
      s.interviews,
      s.rarApplicants,
      s.rarRecruiters,
      s.rars,
      s.applicantProfiles,
      s.employeeOrgScopeGrants,
    ])
      await database.delete(table);
    await database.update(s.employees).set({ lineManagerId: null });
    await database.delete(s.employees);
    await database
      .insert(s.employees)
      .values(
        people.map((person) => ({
          ...person,
          firstName: "Synthetic",
          lastName: person.namecode,
          email: `${person.namecode}@example.invalid`,
        }))
      )
      .returning();
    await database.update(s.employees).set({ lineManagerId: 5 }).where(eq(s.employees.id, 2));
    await database
      .insert(s.employeeOrgScopeGrants)
      .values({ employeeId: 7, orgUnitId: 1, includeDescendants: true })
      .returning();
    await database
      .insert(s.rars)
      .values([
        {
          id: 10,
          orgUnitId: 1,
          hiringManagerEmployeeId: 2,
          req: "synthetic-10",
          link: "SYNTHETIC-10",
          roleId: 1,
          quantity: 1,
          locationId: 1,
          statusId: 1,
          createdByEmployeeId: 6,
          notes: "PRIVATE_RAR_NOTES",
        },
        {
          id: 11,
          orgUnitId: 1,
          hiringManagerEmployeeId: null,
          req: "synthetic-legacy",
          link: "SYNTHETIC-LEGACY",
          roleId: 1,
          quantity: 1,
          locationId: 1,
          statusId: 1,
          createdByEmployeeId: 1,
        },
        {
          id: 12,
          orgUnitId: 2,
          hiringManagerEmployeeId: 8,
          req: "synthetic-sibling",
          link: "SYNTHETIC-SIBLING",
          roleId: 1,
          quantity: 1,
          locationId: 1,
          statusId: 1,
          createdByEmployeeId: 2,
        },
      ])
      .returning();
    await database
      .insert(s.rarRecruiters)
      .values([
        { rarId: 10, employeeId: 1 },
        { rarId: 12, employeeId: 4 },
      ])
      .returning();
    await applications([
      { id: 100, rarId: 10, workflowStateId: 1 },
      { id: 101, rarId: 10, workflowStateId: 1 },
      { id: 110, rarId: 11, workflowStateId: 1 },
      { id: 120, rarId: 12, workflowStateId: 1 },
    ]);
  });
  async function applications(rows: { id: number; rarId: number; workflowStateId: number }[]) {
    await database
      .insert(s.applicantProfiles)
      .values(
        rows.map((row) => ({
          id: row.id + 1000,
          firstName: "Synthetic",
          lastName: `Applicant-${row.id}`,
        }))
      )
      .returning();
    await database
      .insert(s.rarApplicants)
      .values(
        rows.map((row) => ({
          ...row,
          applicantProfileId: row.id + 1000,
          currentOrganisation: "PRIVATE_EMPLOYMENT",
          education: "PRIVATE_EDUCATION",
        }))
      )
      .returning();
  }
  function scoped<T>(personId: number, action: () => Promise<T>) {
    return createOrganisationStore(database).readSnapshot(
      people.find((person) => person.id === personId)!.namecode,
      action
    );
  }
  function count(
    personId: number,
    id: string,
    context?: HomeActionContext,
    suppliedRole?: SecurityRole | null
  ) {
    const role =
      suppliedRole === undefined
        ? people.find((person) => person.id === personId)!.securityRole
        : suppliedRole;
    return scoped(
      personId,
      async () =>
        (await createHomeActionStore().compute(personId, role, NOW, context)).actions.find(
          (action) => action.id === id
        )?.count
    );
  }
  function items(
    personId: number,
    id: string,
    context?: HomeActionContext
  ): Promise<HomeActionItemsResponse> {
    return scoped(personId, () => createHomeActionStore().items(id, personId, NOW, context));
  }

  async function reviewWork() {
    await applications([
      { id: 102, rarId: 10, workflowStateId: 2 },
      { id: 103, rarId: 10, workflowStateId: 2 },
      { id: 111, rarId: 11, workflowStateId: 2 },
      { id: 121, rarId: 12, workflowStateId: 2 },
    ]);
    await database
      .insert(s.interviews)
      .values(
        [
          { id: 22, rarApplicantId: 102, interviewTypeId: 1 },
          { id: 23, rarApplicantId: 103, interviewTypeId: 2 },
          { id: 26, rarApplicantId: 111, interviewTypeId: 1 },
          { id: 28, rarApplicantId: 121, interviewTypeId: 2 },
        ].map((row) => ({ ...row, scheduledAt: new Date("2026-11-11T00:00:00Z"), roomId: 1 }))
      )
      .returning();
    await database
      .insert(s.interviewPanelMembers)
      .values(
        [22, 23, 26, 28].map((interviewId) => ({
          interviewId,
          employeeId: 9,
          published: true,
          finalSummary: "PRIVATE_COMPLETED_EVIDENCE",
        }))
      )
      .returning();
  }

  it("keeps visible broad but mine screening counts applicants only for currently assigned recruiters, never legacy or broader-scope subscribers", async () => {
    for (const [personId, visible, mine] of [
      [1, 2, 2],
      [2, 2, 0],
      [5, 2, 0],
      [6, 4, 0],
      [7, 3, 0],
      [4, 1, 1],
    ] as const) {
      expect(await count(personId, "screen-cvs"), `default count ${personId}`).toBe(visible);
      expect(await count(personId, "screen-cvs", "visible")).toBe(visible);
      expect(await count(personId, "screen-cvs", "mine"), `personal count ${personId}`).toBe(mine);
      const broad = await items(personId, "screen-cvs");
      const own = await items(personId, "screen-cvs", "mine");
      expect(broad.kind).toBe("applicant");
      expect(own.kind).toBe("applicant");
      if (broad.kind !== "applicant" || own.kind !== "applicant")
        throw new Error("Wrong screening row unit");
      expect(broad.items.reduce((sum, row) => sum + row.applicantCount, 0)).toBe(visible);
      expect(own.items.reduce((sum, row) => sum + row.applicantCount, 0)).toBe(mine);
      expect(own.items.map((row) => row.id)).toEqual(mine ? [personId === 4 ? 12 : 10] : []);
    }
  });

  it("limits mine review/final to the named manager, preserving per-interview and grouped applicant units even on closed RARs", async () => {
    await reviewWork();
    await database.update(s.rars).set({ statusId: 2 }).where(eq(s.rars.id, 10));
    for (const [personId, visible, mine] of [
      [2, 2, 2],
      [5, 2, 0],
      [6, 4, 0],
      [7, 3, 0],
      [8, 1, 1],
    ] as const) {
      for (const actionId of ["review-results", "final-assessments"]) {
        expect(await count(personId, actionId)).toBe(visible);
        expect(await count(personId, actionId, "mine"), `${actionId} personal ${personId}`).toBe(
          mine
        );
        const broad = await items(personId, actionId);
        const own = await items(personId, actionId, "mine");
        if (actionId === "review-results") {
          expect(broad.kind).toBe("interview");
          expect(own.kind).toBe("interview");
          expect(broad.items).toHaveLength(visible);
          expect(own.items).toHaveLength(mine);
          if (own.kind !== "interview") throw new Error("Wrong review unit");
          expect(own.items.map((row) => row.id).sort((a, b) => a - b)).toEqual(
            personId === 2 ? [22, 23] : personId === 8 ? [28] : []
          );
        } else {
          if (broad.kind !== "applicant" || own.kind !== "applicant")
            throw new Error("Wrong final unit");
          expect(broad.items.reduce((sum, row) => sum + row.applicantCount, 0)).toBe(visible);
          expect(own.items.reduce((sum, row) => sum + row.applicantCount, 0)).toBe(mine);
          expect(own.items.map((row) => row.id)).toEqual(mine ? [personId === 8 ? 12 : 10] : []);
        }
      }
    }
    // Assigned recruiter != named manager, even with a stale elevated role parameter.
    expect(await count(1, "review-results", "mine", "admin")).toBe(0);
    expect((await items(1, "final-assessments", "mine")).items).toEqual([]);
  });

  async function panelWork() {
    await database
      .insert(s.interviews)
      .values(
        [
          {
            id: 20,
            rarApplicantId: 100,
            interviewTypeId: 1,
            scheduledAt: new Date("2026-11-13T00:00:00Z"),
          },
          {
            id: 21,
            rarApplicantId: 101,
            interviewTypeId: 2,
            scheduledAt: new Date("2026-11-11T00:00:00Z"),
          },
          {
            id: 24,
            rarApplicantId: 120,
            interviewTypeId: 1,
            scheduledAt: new Date("2026-11-13T00:00:00Z"),
          },
          {
            id: 27,
            rarApplicantId: 120,
            interviewTypeId: 2,
            scheduledAt: new Date("2026-11-11T00:00:00Z"),
          },
        ].map((row) => ({ ...row, roomId: 1 }))
      )
      .returning();
    await database
      .insert(s.interviewPanelMembers)
      .values(
        [
          { id: 30, interviewId: 20, employeeId: 3 },
          { id: 31, interviewId: 21, employeeId: 3 },
          { id: 34, interviewId: 24, employeeId: 9 },
          { id: 37, interviewId: 27, employeeId: 9 },
        ].map((row) => ({ ...row, published: false, finalSummary: "PRIVATE_DRAFT_SUMMARY" }))
      )
      .returning();
  }

  it("uses explicit assigned recruiters for personal schedule/offer queues without altering stage-specific or closed-RAR policies", async () => {
    await applications([
      { id: 104, rarId: 10, workflowStateId: 3 },
      { id: 105, rarId: 10, workflowStateId: 6 },
      { id: 106, rarId: 10, workflowStateId: 4 },
      { id: 107, rarId: 10, workflowStateId: 4 },
      { id: 114, rarId: 11, workflowStateId: 3 },
      { id: 116, rarId: 11, workflowStateId: 4 },
      { id: 124, rarId: 12, workflowStateId: 3 },
      { id: 126, rarId: 12, workflowStateId: 4 },
    ]);
    await database
      .insert(s.interviews)
      .values({ id: 25, rarApplicantId: 105, interviewTypeId: 1, scheduledAt: NOW, roomId: 1 })
      .returning();
    await database.update(s.rars).set({ statusId: 2 }).where(eq(s.rars.id, 10));
    for (const [personId, visible, mine] of [
      [1, 2, 2],
      [2, 2, 0],
      [5, 2, 0],
      [6, 4, 0],
      [7, 3, 0],
      [4, 1, 1],
    ] as const) {
      for (const actionId of ["schedule-interviews", "offer-applicants"]) {
        expect(await count(personId, actionId)).toBe(visible);
        expect(await count(personId, actionId, "mine"), `${actionId} personal ${personId}`).toBe(
          mine
        );
        expect((await items(personId, actionId)).items).toHaveLength(visible);
        const own = await items(personId, actionId, "mine");
        expect(own.kind).toBe("schedule");
        expect(own.items).toHaveLength(mine);
        if (own.kind !== "schedule") throw new Error("Wrong schedule/offer row unit");
        const ids = actionId === "schedule-interviews" ? [104, 105] : [106, 107];
        expect(own.items.map((row) => row.applicantId).sort((a, b) => a - b)).toEqual(
          personId === 1
            ? ids
            : personId === 4
              ? [actionId === "schedule-interviews" ? 124 : 126]
              : []
        );
      }
    }
  });

  it("retains narrow own-panel queues in both contexts without department or private evidence access, and mine denies impersonation/revoked actors", async () => {
    await panelWork();
    expect(
      await scoped(3, () =>
        database.select({ id: s.rars.id }).from(s.rars).where(operationalRarPredicate())
      )
    ).toEqual([]);
    for (const [actionId, interviewId] of [
      ["upcoming-interviews", 20],
      ["publish-notes", 21],
    ] as const) {
      expect(await count(3, actionId)).toBe(1);
      expect(await count(3, actionId, "mine")).toBe(1);
      const visible = await items(3, actionId);
      const own = await items(3, actionId, "mine");
      expect(own).toEqual(visible);
      expect(own.kind).toBe("interview");
      if (own.kind !== "interview") throw new Error("Wrong panel unit");
      expect(own.items.map((row) => row.id)).toEqual([interviewId]);
      expect(own.items[0]?.mineUnpublished).toBe(true);
      expect(JSON.stringify(own)).not.toMatch(
        /PRIVATE_|finalSummary|notes|rating|education|currentOrganisation/
      );
      expect(
        (await scoped(3, () => createHomeActionStore().items(actionId, 9, NOW, "mine"))).items,
        "scope actor must match requested employee"
      ).toEqual([]);
    }
    const oldScope = await createOrganisationStore(database).scope("own-panel");
    await database.update(s.employees).set({ securityRole: null }).where(eq(s.employees.id, 3));
    await expect(items(3, "upcoming-interviews", "mine")).rejects.toMatchObject({ status: 403 });
    for (const actionId of ["upcoming-interviews", "publish-notes"]) {
      const stale = await withOperationalScope(oldScope, () =>
        createHomeActionStore().compute(3, "admin", NOW, "mine")
      );
      expect(stale.actions.find((action) => action.id === actionId)?.count).toBe(0);
      expect(
        (
          await withOperationalScope(oldScope, () =>
            createHomeActionStore().items(actionId, 3, NOW, "mine")
          )
        ).items
      ).toEqual([]);
    }
  });

  it("matches notification task IDs and authenticated destinations to mine rows, distinguishing grouped RAR tasks from applicant counts", async () => {
    await reviewWork();
    await panelWork();
    const domain = createNotificationDomain(database, { clock: () => NOW });
    const cases: [EmailEventType, string, number, number][] = [
      ["screen_cvs", "screen-cvs", 1, 2],
      ["final_assessments", "final-assessments", 2, 2],
      ["review_results", "review-results", 2, 2],
      ["panel_assigned", "upcoming-interviews", 3, 1],
      ["publish_notes", "publish-notes", 3, 1],
    ];
    const proof: unknown[] = [];
    for (const [type, actionId, recipientId, expectedApplicantsOrInterviews] of cases) {
      const tasks = (await domain.readTasks(type)).filter(
        (task) => task.recipientId === recipientId
      );
      const own = await items(recipientId, actionId, "mine");
      expect(own.kind).not.toBe("schedule");
      if (own.kind === "schedule") throw new Error("Unexpected notification row unit");
      expect(tasks.map((task) => Number(task.key.split(":")[0])).sort((a, b) => a - b)).toEqual(
        own.items.map((row) => row.id).sort((a, b) => a - b)
      );
      const homeCount = await count(recipientId, actionId, "mine");
      expect(homeCount).toBe(expectedApplicantsOrInterviews);
      if (own.kind === "applicant") {
        expect(tasks).toHaveLength(1);
        expect(homeCount).toBe(2);
        expect(own.items[0]?.applicantCount).toBe(2);
      } else expect(tasks).toHaveLength(homeCount!);
      for (const task of tasks) {
        const checked = await domain.revalidate(task);
        expect(checked).not.toBeNull();
        const id = Number(task.key.split(":")[0]);
        let homePath: string;
        if (own.kind === "applicant")
          homePath = actionId === "screen-cvs" ? `/rar/${id}` : `/final-assessments/${id}`;
        else {
          if (own.kind !== "interview") throw new Error("Expected recruitment interview queue");
          const row = own.items.find((item) => item.id === id)!;
          homePath =
            actionId === "review-results"
              ? `/interview-review/${encodeURIComponent(row.interviewType!)}/${row.applicantId}`
              : `/interviews/${row.id}`;
        }
        expect(checked!.item.path).toBe(homePath);
        expect(homeActionTargetUrl(checked!.item.path, "mine")).toBe(
          homeActionTargetUrl(homePath, "mine")
        );
        expect(
          new URL(
            homeActionTargetUrl(homePath, "mine"),
            "https://synthetic.invalid"
          ).searchParams.get("context")
        ).toBe("mine");
      }
      proof.push({
        type,
        homeActionId: actionId,
        recipientId,
        taskKeys: tasks.map((task) => task.key),
        homeItemIds: own.items.map((row) => row.id),
        homeCount,
        homeCountUnit: own.kind === "applicant" ? "applicants" : "interviews",
        taskUnit: own.kind === "applicant" ? "RAR" : "interview",
        destinations: (await Promise.all(tasks.map((task) => domain.revalidate(task)))).map(
          (value) => value!.item.path
        ),
      });
    }
    console.info("Personal Home/notification correspondence", JSON.stringify(proof));
  });

  it("reloads revoked grants/reporting visibility while named administrative and delegated assignments remain record-specific", async () => {
    await reviewWork();
    expect(await count(7, "screen-cvs")).toBe(3);
    expect(await count(5, "screen-cvs")).toBe(2);
    await database
      .delete(s.employeeOrgScopeGrants)
      .where(eq(s.employeeOrgScopeGrants.employeeId, 7));
    await database.update(s.employees).set({ lineManagerId: null }).where(eq(s.employees.id, 2));
    for (const personId of [5, 7]) {
      expect(await count(personId, "screen-cvs")).toBe(0);
      expect(await count(personId, "screen-cvs", "mine")).toBe(0);
      expect((await items(personId, "review-results", "mine")).items).toEqual([]);
    }
    await database
      .insert(s.rarRecruiters)
      .values([
        { rarId: 10, employeeId: 6 },
        { rarId: 10, employeeId: 7 },
      ])
      .returning();
    for (const personId of [6, 7]) {
      expect(await count(personId, "screen-cvs", "mine")).toBe(2);
      const rows = await items(personId, "screen-cvs", "mine");
      expect(rows.items).toMatchObject([{ id: 10, applicantCount: 2 }]);
      expect((await items(personId, "review-results", "mine")).items).toEqual([]);
    }
    const domain = createNotificationDomain(database, { clock: () => NOW });
    await database.update(s.rars).set({ hiringManagerEmployeeId: 6 }).where(eq(s.rars.id, 10));
    expect(await count(6, "review-results", "mine")).toBe(2);
    expect(await count(6, "final-assessments", "mine")).toBe(2);
    expect(
      await domain.revalidate({ type: "review_results", key: "22", recipientId: 6 })
    ).not.toBeNull();
    expect(await count(2, "review-results", "mine")).toBe(0);
    await database.update(s.rars).set({ hiringManagerEmployeeId: 7 }).where(eq(s.rars.id, 10));
    expect(await count(7, "review-results", "mine")).toBe(2);
    expect(
      await domain.revalidate({ type: "final_assessments", key: "10", recipientId: 7 })
    ).not.toBeNull();
    expect(await count(6, "review-results", "mine")).toBe(0);
    expect((await createOrganisationStore(database).scope("delegated-manager")).orgUnitIds).toEqual(
      []
    );
    expect((await items(7, "screen-cvs")).items).toMatchObject([{ id: 10 }]);
  });

  it.each([
    ["schedule-interviews", 3],
    ["offer-applicants", 4],
  ] as const)(
    "keeps %s personal count/detail consistent after resolution, booking and role loss",
    async (actionId, workflowStateId) => {
      await applications([
        { id: 104, rarId: 10, workflowStateId },
        { id: 114, rarId: 11, workflowStateId },
        { id: 124, rarId: 12, workflowStateId },
      ]);
      expect(await count(1, actionId, "mine")).toBe(1);
      const oldScope = await createOrganisationStore(database).scope("named-recruiter");
      await database.update(s.employees).set({ securityRole: "user" }).where(eq(s.employees.id, 1));
      expect(await count(1, actionId, "mine", "admin")).toBe(0);
      expect((await items(1, actionId, "mine")).items).toEqual([]);
      await database
        .update(s.employees)
        .set({ securityRole: "recruiter" })
        .where(eq(s.employees.id, 1));
      expect(await count(1, actionId, "mine")).toBe(1);
      await database.delete(s.rarRecruiters).where(eq(s.rarRecruiters.employeeId, 1));
      expect(
        (
          await withOperationalScope(oldScope, () =>
            createHomeActionStore().items(actionId, 1, NOW, "mine")
          )
        ).items
      ).toEqual([]);
      await database.insert(s.rarRecruiters).values({ rarId: 10, employeeId: 1 }).returning();
      if (actionId === "schedule-interviews")
        await database
          .insert(s.interviews)
          .values({ rarApplicantId: 104, interviewTypeId: 1, scheduledAt: NOW, roomId: 1 })
          .returning();
      else
        await database
          .update(s.rarApplicants)
          .set({ workflowStateId: 5 })
          .where(eq(s.rarApplicants.id, 104));
      expect(await count(1, actionId, "mine")).toBe(0);
      expect((await items(1, actionId, "mine")).items).toEqual([]);
      expect(await count(6, actionId)).toBe(2);
      expect((await items(6, actionId)).items).toHaveLength(2);
      expect(await count(6, actionId, "mine")).toBe(0);
    }
  );

  it.each([
    [
      "screening resolved",
      "screen_cvs",
      "screen-cvs",
      1,
      "10",
      'UPDATE rar_applicants SET "workflowStateId"=5 WHERE "rarId"=10 AND "workflowStateId"=1',
    ],
    [
      "screening RAR closed",
      "screen_cvs",
      "screen-cvs",
      1,
      "10",
      'UPDATE rars SET "statusId"=2 WHERE id=10',
    ],
    [
      "recruiter removed",
      "screen_cvs",
      "screen-cvs",
      1,
      "10",
      'DELETE FROM rar_recruiters WHERE "rarId"=10 AND "employeeId"=1',
    ],
    [
      "recruiter reassigned",
      "screen_cvs",
      "screen-cvs",
      1,
      "10",
      'UPDATE rar_recruiters SET "employeeId"=7 WHERE "rarId"=10 AND "employeeId"=1',
    ],
    [
      "review panel incomplete",
      "review_results",
      "review-results",
      2,
      "22",
      'UPDATE interview_panel_members SET published=false WHERE "interviewId"=22',
    ],
    [
      "review panel empty",
      "review_results",
      "review-results",
      2,
      "22",
      'DELETE FROM interview_panel_members WHERE "interviewId"=22',
    ],
    [
      "review decided",
      "review_results",
      "review-results",
      2,
      "22",
      'INSERT INTO interview_review_decisions ("interviewId",decision,"employeeId") VALUES (22,\'proceed\',2)',
    ],
    [
      "hiring manager reassigned",
      "review_results",
      "review-results",
      2,
      "22",
      'UPDATE rars SET "hiringManagerEmployeeId"=7 WHERE id=10',
    ],
    [
      "final work resolved",
      "final_assessments",
      "final-assessments",
      2,
      "10",
      'UPDATE rar_applicants SET "workflowStateId"=5 WHERE "rarId"=10 AND "workflowStateId"=2',
    ],
    [
      "final owner removed",
      "final_assessments",
      "final-assessments",
      2,
      "10",
      'UPDATE rars SET "hiringManagerEmployeeId"=NULL WHERE id=10',
    ],
    [
      "upcoming completed",
      "panel_assigned",
      "upcoming-interviews",
      3,
      "20:30",
      "UPDATE interview_panel_members SET published=true WHERE id=30",
    ],
    [
      "panel removed",
      "panel_assigned",
      "upcoming-interviews",
      3,
      "20:30",
      "DELETE FROM interview_panel_members WHERE id=30",
    ],
    [
      "upcoming now past",
      "panel_assigned",
      "upcoming-interviews",
      3,
      "20:30",
      "UPDATE interviews SET \"scheduledAt\"='2026-11-11 00:00:00' WHERE id=20",
    ],
    [
      "own notes completed",
      "publish_notes",
      "publish-notes",
      3,
      "21",
      "UPDATE interview_panel_members SET published=true WHERE id=31",
    ],
    [
      "notes rescheduled",
      "publish_notes",
      "publish-notes",
      3,
      "21",
      "UPDATE interviews SET \"scheduledAt\"='2026-11-13 00:00:00' WHERE id=21",
    ],
  ] as const)(
    "fresh Home and notification SQL suppress %s",
    async (_name, type, actionId, recipientId, key, mutation) => {
      await reviewWork();
      await panelWork();
      const domain = createNotificationDomain(database, { clock: () => NOW });
      const task = { type, key, recipientId };
      expect(await domain.revalidate(task)).not.toBeNull();
      const id = Number(key.split(":")[0]);
      const before = await items(recipientId, actionId, "mine");
      expect(before.kind).not.toBe("schedule");
      expect(before.items.some((row) => "id" in row && row.id === id)).toBe(true);
      await f.pool.query(mutation);
      expect(await domain.revalidate(task)).toBeNull();
      expect(await domain.readTasks(type)).not.toContainEqual(task);
      const after = await items(recipientId, actionId, "mine");
      expect(after.items.some((row) => "id" in row && row.id === id)).toBe(false);
      const total =
        after.kind === "applicant"
          ? after.items.reduce((sum, row) => sum + row.applicantCount, 0)
          : after.items.length;
      expect(await count(recipientId, actionId, "mine")).toBe(total);
    }
  );

  it.each([
    [
      1,
      "screen_cvs",
      "screen-cvs",
      "10",
      "UPDATE employees SET \"securityRole\"='user' WHERE id=1",
    ],
    [1, "screen_cvs", "screen-cvs", "10", "UPDATE employees SET disabled=true WHERE id=1"],
    [1, "screen_cvs", "screen-cvs", "10", "UPDATE employees SET namecode=NULL WHERE id=1"],
    [
      2,
      "review_results",
      "review-results",
      "22",
      "UPDATE employees SET \"securityRole\"='recruiter' WHERE id=2",
    ],
    [
      2,
      "final_assessments",
      "final-assessments",
      "10",
      "UPDATE employees SET disabled=true WHERE id=2",
    ],
    [
      3,
      "panel_assigned",
      "upcoming-interviews",
      "20:30",
      "UPDATE employees SET disabled=true WHERE id=3",
    ],
    [
      3,
      "publish_notes",
      "publish-notes",
      "21",
      'UPDATE employees SET "securityRole"=NULL WHERE id=3',
    ],
  ] as const)(
    "rechecks fresh personal SQL authority for employee %s / %s after %s",
    async (recipientId, type, actionId, key, mutation) => {
      await reviewWork();
      await panelWork();
      const domain = createNotificationDomain(database, { clock: () => NOW });
      const task = { type, key, recipientId };
      expect(await domain.revalidate(task)).not.toBeNull();
      expect(await count(recipientId, actionId, "mine")).toBeGreaterThan(0);
      const oldScope = await createOrganisationStore(database).scope(
        people.find((person) => person.id === recipientId)!.namecode
      );
      await f.pool.query(mutation);
      expect(await domain.revalidate(task)).toBeNull();
      expect(await domain.readTasks(type)).not.toContainEqual(task);
      const stale = await withOperationalScope(oldScope, () =>
        createHomeActionStore().compute(recipientId, "admin", NOW, "mine")
      );
      expect(stale.actions.find((action) => action.id === actionId)?.count).toBe(0);
      expect(
        (
          await withOperationalScope(oldScope, () =>
            createHomeActionStore().items(actionId, recipientId, NOW, "mine")
          )
        ).items
      ).toEqual([]);
    }
  );
});
