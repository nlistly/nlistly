import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import { EMAIL_EVENT_TYPES, type EmailEventType, type EmailTask } from "@nlistly/shared";
import * as s from "../../db/schema.js";
import { loadOrganisationScope, rarScopePredicate } from "../../db/organisation/organisation.js";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { createNotificationDomain, createPushTaskDomain } from "../domain.js";
import { seedEmailPostgresFixture } from "../../__tests__/fixtures/postgresql.fixture.js";

vi.mock("../../db/index.js", () => {
  throw new Error("Push task SQL acceptance must not import the configured DB");
});
vi.mock("dotenv", () => {
  throw new Error("Push task SQL acceptance must not load environment files");
});

const url = process.env.POSTGRES_TEST_DATABASE_URL;
const clock = () => new Date("2026-11-12T00:00:00Z");
// Offer updates have separate real-engine coverage in offers.postgresql.test.ts.
const legacyTypes = EMAIL_EVENT_TYPES.filter(
  (type) => type !== "offer_updates" && type !== "induction_work"
);
const targets: Record<Exclude<EmailEventType, "offer_updates" | "induction_work">, EmailTask> = {
  screen_cvs: { type: "screen_cvs", key: "10", recipientId: 1 },
  panel_assigned: { type: "panel_assigned", key: "20:30", recipientId: 3 },
  publish_notes: { type: "publish_notes", key: "21", recipientId: 3 },
  review_results: { type: "review_results", key: "22", recipientId: 2 },
  final_assessments: { type: "final_assessments", key: "10", recipientId: 2 },
};
const paths: Record<Exclude<EmailEventType, "induction_work">, string> = {
  screen_cvs: "/rar/10",
  panel_assigned: "/interviews/20",
  publish_notes: "/interviews/21",
  review_results: "/interview-review/technical/102",
  final_assessments: "/final-assessments/10",
  offer_updates: "/offers/101",
};

describe.skipIf(!url)("push task authority on explicit owned PostgreSQL 18", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let database: typeof f.database;
  let service: ReturnType<typeof createPushTaskDomain>;
  const queries: { text: string; params: unknown[] }[] = [];

  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    await seedEmailPostgresFixture(f.database);
    database = drizzle(f.pool, {
      schema: s,
      logger: { logQuery: (text, params) => queries.push({ text, params }) },
    });
    service = createPushTaskDomain(database, { clock });
    await f.database.insert(s.orgUnits).values({ id: 2, name: "Synthetic sibling" });
    await f.database.insert(s.payBands).values({ id: 1, name: "Synthetic band" });
    await f.database.insert(s.disciplines).values({ id: 1000, name: "Synthetic discipline" });
    await f.database
      .insert(s.competencies)
      .values({ id: 1000, name: "Synthetic competency", disciplineId: 1000 });
    await f.database.insert(s.roles).values({
      id: 1,
      name: "Synthetic role",
      title: "Synthetic role",
      payBandId: 1,
      competencyId: 1000,
    });
    await f.database
      .insert(s.locations)
      .values({ id: 1, name: "Synthetic office", timeZone: "Australia/Adelaide" });
    await f.database
      .insert(s.locationRooms)
      .values({ id: 1, locationId: 1, name: "Synthetic room" });
    await f.database.insert(s.rarStatuses).values([
      { id: 1, name: "Synthetic open", sortOrder: 0, stage: "in_progress" },
      { id: 2, name: "Synthetic closed", sortOrder: 1, stage: "end" },
    ]);
    await f.database.delete(s.workflowStates);
    await f.database.insert(s.workflowStates).values([
      { id: 1, name: "New", sortOrder: 0, section: "entry" },
      { id: 2, name: "Final assessment", sortOrder: 1 },
      { id: 3, name: "Rejected", sortOrder: 2 },
    ]);
    const types = await f.database.select().from(s.interviewTypes);
    expect(types.find((row) => row.id === 1)?.name).toBe("technical");
    expect(types.find((row) => row.id === 2)?.name).toBe("soft-skills");
    const { rows } = await f.pool.query(
      "SELECT version() AS version, current_database() AS owned_database"
    );
    console.info("Owned push task PostgreSQL fixture", rows[0]);
  }, 120000);

  afterAll(async () => {
    if (!f) return;
    try {
      await f.cleanup();
    } finally {
      const verifier = new Client({ connectionString: url! });
      await verifier.connect();
      try {
        const { rows } = await verifier.query(
          "SELECT (SELECT COUNT(*)::int FROM pg_database WHERE datname=$1) AS databases_remaining, (SELECT COUNT(*)::int FROM pg_stat_activity WHERE datname=$1) AS connections_remaining",
          [f.schemaName]
        );
        expect(rows[0]).toEqual({ databases_remaining: 0, connections_remaining: 0 });
        console.info("Owned push task PostgreSQL cleanup verified", {
          database: f.schemaName,
          ...rows[0],
        });
      } finally {
        await verifier.end();
      }
    }
  }, 30000);

  beforeEach(async () => {
    for (const table of [
      s.interviewReviewDecisions,
      s.interviewReviewOverrides,
      s.interviewPanelMembers,
      s.interviews,
      s.rarApplicants,
      s.rarRecruiters,
      s.rars,
      s.applicantProfiles,
      s.employeeOrgScopeGrants,
    ])
      await f.database.delete(table);
    await f.database.update(s.employees).set({ lineManagerId: null });
    await f.database.delete(s.employees);
    const people = [
      { id: 1, namecode: "recruiter", securityRole: "recruiter", orgUnitId: 1 },
      { id: 2, namecode: "manager", securityRole: "manager", orgUnitId: 1 },
      { id: 3, namecode: "panel", securityRole: "user", orgUnitId: 2 },
      { id: 4, namecode: "sibling", securityRole: "recruiter", orgUnitId: 2 },
      { id: 5, namecode: "ancestor", securityRole: "manager", orgUnitId: 1 },
      { id: 6, namecode: "admin", securityRole: "admin", orgUnitId: 1 },
      { id: 7, namecode: "granted", securityRole: "manager", orgUnitId: 1 },
      { id: 8, namecode: "unrelated", securityRole: "manager", orgUnitId: 2 },
      { id: 9, namecode: "other-panel", securityRole: "user", orgUnitId: 1 },
    ];
    await f.database.insert(s.employees).values(
      people.map((person) => ({
        ...person,
        firstName: "Synthetic",
        lastName: person.namecode,
        email: `${person.namecode}@example.invalid`,
      }))
    );
    await f.database.update(s.employees).set({ lineManagerId: 5 }).where(eq(s.employees.id, 2));
    await f.database
      .insert(s.employeeOrgScopeGrants)
      .values({ employeeId: 7, orgUnitId: 1, includeDescendants: true });
    await f.database.insert(s.rars).values(
      [
        { id: 10, orgUnitId: 1, hiringManagerEmployeeId: 2, createdByEmployeeId: 6 },
        { id: 11, orgUnitId: 1, hiringManagerEmployeeId: null, createdByEmployeeId: 1 },
        { id: 12, orgUnitId: 2, hiringManagerEmployeeId: 8, createdByEmployeeId: 2 },
      ].map((row) => ({
        ...row,
        link: `SYNTHETIC-${row.id}`,
        roleId: 1,
        quantity: 1,
        locationId: 1,
        statusId: 1,
        notes: "PRIVATE_RAR_NOTES",
      }))
    );
    await f.database.insert(s.rarRecruiters).values([
      { rarId: 10, employeeId: 1 },
      { rarId: 12, employeeId: 4 },
    ]);
    await f.database.insert(s.applicantProfiles).values(
      [3, 900, 901, 902, 910, 911, 920].map((id) => ({
        id,
        firstName: "PRIVATE_APPLICANT",
        lastName: String(id),
      }))
    );
    await f.database.insert(s.rarApplicants).values([
      { id: 100, rarId: 10, applicantProfileId: 900, workflowStateId: 1 },
      { id: 101, rarId: 10, applicantProfileId: 901, workflowStateId: 1 },
      { id: 102, rarId: 10, applicantProfileId: 902, workflowStateId: 2 },
      { id: 110, rarId: 11, applicantProfileId: 910, workflowStateId: 1 },
      { id: 111, rarId: 11, applicantProfileId: 911, workflowStateId: 2 },
      { id: 120, rarId: 12, applicantProfileId: 920, workflowStateId: 1 },
    ]);
    await f.database.insert(s.interviews).values(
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
          id: 22,
          rarApplicantId: 102,
          interviewTypeId: 1,
          scheduledAt: new Date("2026-11-11T00:00:00Z"),
        },
        {
          id: 23,
          rarApplicantId: 120,
          interviewTypeId: 1,
          scheduledAt: new Date("2026-11-13T00:00:00Z"),
        },
        {
          id: 24,
          rarApplicantId: 120,
          interviewTypeId: 2,
          scheduledAt: new Date("2026-11-11T00:00:00Z"),
        },
        {
          id: 26,
          rarApplicantId: 111,
          interviewTypeId: 1,
          scheduledAt: new Date("2026-11-11T00:00:00Z"),
        },
      ].map((row) => ({ ...row, roomId: 1 }))
    );
    await f.database.insert(s.interviewPanelMembers).values(
      [
        { id: 30, interviewId: 20, employeeId: 3, published: false },
        { id: 31, interviewId: 21, employeeId: 3, published: false },
        { id: 32, interviewId: 22, employeeId: 9, published: true },
        { id: 33, interviewId: 22, employeeId: 3, published: true },
        { id: 34, interviewId: 23, employeeId: 9, published: false },
        { id: 35, interviewId: 24, employeeId: 9, published: false },
        { id: 36, interviewId: 26, employeeId: 9, published: true },
      ].map((row) => ({ ...row, finalSummary: "PRIVATE_PANEL_SUMMARY" }))
    );
    queries.length = 0;
  });

  it.each(
    legacyTypes.flatMap((type) =>
      [null, "invalid mailbox\r\nheader"].map((email) => ({ type, email }))
    )
  )(
    "keeps $type eligible with stored mailbox $email and no email settings",
    async ({ type, email }) => {
      const task = targets[type];
      await f.database
        .update(s.employees)
        .set({ email })
        .where(eq(s.employees.id, task.recipientId));
      expect(await service.readTasks(task.recipientId, type)).toEqual([task]);
      expect(await service.revalidate(task)).toEqual({ path: paths[type] });
      expect(queries.some((query) => /email_settings|email_outbox/.test(query.text))).toBe(false);
      const emailDomain = createNotificationDomain(database, { clock });
      expect(await emailDomain.readTasks(type)).not.toContainEqual(task);
      expect(await emailDomain.revalidate(task)).toBeNull();
    }
  );

  it("targets the recipient in the first query and uses read-only repeatable-read transactions", async () => {
    const task = targets.screen_cvs;
    for (const read of [() => service.readTasks(1, "screen_cvs"), () => service.revalidate(task)]) {
      queries.length = 0;
      expect(await read()).not.toBeNull();
      expect(queries[0]!.text).toBe("begin isolation level repeatable read read only");
      const recipient = queries.find((query) => /^select /i.test(query.text))!;
      expect(recipient.text).toContain('"employees"."id" =');
      expect(recipient.params.at(-1)).toBe(1);
      expect(queries.filter((query) => /^select .*"firstName"/i.test(query.text))).toHaveLength(1);
    }
  });

  it.each(
    legacyTypes.flatMap((type) =>
      [
        { state: "disabled", change: { disabled: true } },
        { state: "roleless", change: { securityRole: null } },
        { state: "unsupported role", change: { securityRole: "unknown" } },
        { state: "missing app identity", change: { namecode: null } },
      ].map((entry) => ({ type, ...entry }))
    )
  )("refuses $type for a current $state recipient", async ({ type, change }) => {
    const task = targets[type];
    expect(await service.revalidate(task)).toEqual({ path: paths[type] });
    await f.database.update(s.employees).set(change).where(eq(s.employees.id, task.recipientId));
    expect(await service.readTasks(task.recipientId, type)).toEqual([]);
    expect(await service.revalidate(task)).toBeNull();
  });

  it.each([
    ["screen_cvs", "user"],
    ["review_results", "recruiter"],
    ["final_assessments", "recruiter"],
  ] as const)("refuses the lower action tier for %s", async (type, securityRole) => {
    const task = targets[type];
    expect(await service.revalidate(task)).not.toBeNull();
    await f.database
      .update(s.employees)
      .set({ securityRole })
      .where(eq(s.employees.id, task.recipientId));
    expect(await service.readTasks(task.recipientId, type)).toEqual([]);
    expect(await service.revalidate(task)).toBeNull();
  });

  it.each(["screen_cvs", "review_results", "final_assessments"] as const)(
    "requires actual named %s responsibility, not merely real ordinary scope",
    async (type) => {
      const task = targets[type];
      for (const [recipientId, namecode] of [
        [5, "ancestor"],
        [6, "admin"],
        [7, "granted"],
      ] as const) {
        const scope = await loadOrganisationScope(database, namecode);
        expect(
          await database
            .select({ id: s.rars.id })
            .from(s.rars)
            .where(sql`${s.rars.id} = 10 and ${rarScopePredicate(scope)}`)
        ).toEqual([{ id: 10 }]);
        const forged = { ...task, recipientId };
        expect(await service.readTasks(recipientId, type)).not.toContainEqual(forged);
        expect(await service.revalidate(forged)).toBeNull();
      }
      const legacyKey = type === "review_results" ? "26" : "11";
      for (const recipientId of [1, 2, 5, 6, 7])
        expect(await service.revalidate({ type, key: legacyKey, recipientId })).toBeNull();
      expect(await service.readTasks(999, type)).toEqual([]);
      expect(await service.revalidate({ ...task, recipientId: 999 })).toBeNull();
    }
  );

  it("reloads current grants and owners while preserving independent explicit workflow scope", async () => {
    await f.database
      .insert(s.employeeOrgScopeGrants)
      .values({ employeeId: 1, orgUnitId: 2, includeDescendants: false });
    expect(await service.revalidate(targets.screen_cvs)).not.toBeNull();
    const taskQuery = () => queries.filter((query) => /^select distinct/i.test(query.text)).at(-1)!;
    expect(taskQuery().params).toContain(2);
    await f.database
      .delete(s.employeeOrgScopeGrants)
      .where(eq(s.employeeOrgScopeGrants.employeeId, 1));
    expect(await service.revalidate(targets.screen_cvs)).not.toBeNull();
    expect(taskQuery().params).not.toContain(2);
    await f.database.delete(s.rarRecruiters).where(eq(s.rarRecruiters.employeeId, 1));
    expect(await service.readTasks(1, "screen_cvs")).toEqual([]);
    expect(await service.revalidate(targets.screen_cvs)).toBeNull();
    await f.database.update(s.rars).set({ hiringManagerEmployeeId: 7 }).where(eq(s.rars.id, 10));
    await f.database
      .delete(s.employeeOrgScopeGrants)
      .where(eq(s.employeeOrgScopeGrants.employeeId, 7));
    for (const type of ["review_results", "final_assessments"] as const) {
      expect(await service.readTasks(2, type)).toEqual([]);
      expect(await service.revalidate(targets[type])).toBeNull();
      expect(await service.revalidate({ ...targets[type], recipientId: 7 })).toEqual({
        path: paths[type],
      });
    }
  });

  it("keeps assigned panel work for induction coordinators without granting recruitment management tasks", async () => {
    await f.database
      .update(s.employees)
      .set({ securityRole: "induction" })
      .where(eq(s.employees.id, 3));
    await f.database.insert(s.rarRecruiters).values({ rarId: 10, employeeId: 3 });
    const mail = createNotificationDomain(database, { clock });
    for (const type of ["panel_assigned", "publish_notes"] as const) {
      expect(await service.readTasks(3, type)).toContainEqual(targets[type]);
      expect(await mail.readTasks(type)).toContainEqual(targets[type]);
      expect(await mail.revalidate(targets[type])).not.toBeNull();
    }
    expect(await service.readTasks(3, "screen_cvs")).toEqual([]);
    expect((await mail.readTasks("screen_cvs")).some((task) => task.recipientId === 3)).toBe(false);
  });

  it("keeps own cross-department panel tasks separate from RAR scope and another panel", async () => {
    const scope = await loadOrganisationScope(database, "panel");
    expect(scope.orgUnitIds).toEqual([]);
    expect(
      await database
        .select({ id: s.rars.id })
        .from(s.rars)
        .where(sql`${s.rars.id} = 10 and ${rarScopePredicate(scope)}`)
    ).toEqual([]);
    expect(await service.readTasks(3, "panel_assigned")).toEqual([targets.panel_assigned]);
    expect(await service.readTasks(3, "publish_notes")).toEqual([targets.publish_notes]);
    expect(
      await service.revalidate({ type: "panel_assigned", key: "23:34", recipientId: 3 })
    ).toBeNull();
    expect(
      await service.revalidate({ type: "publish_notes", key: "24", recipientId: 3 })
    ).toBeNull();
    expect(await service.revalidate({ ...targets.publish_notes, recipientId: 9 })).toBeNull();
    expect(await service.revalidate(targets.panel_assigned)).toEqual({ path: "/interviews/20" });
    expect(await service.revalidate(targets.publish_notes)).toEqual({ path: "/interviews/21" });
  });

  it.each([
    { type: "panel_assigned", applicationId: 100 },
    { type: "publish_notes", applicationId: 101 },
  ] as const)(
    "excludes explicitly linked self-candidates from $type, not coincident numeric IDs",
    async ({ type, applicationId }) => {
      const task = targets[type];
      await f.database
        .update(s.rarApplicants)
        .set({ applicantProfileId: 3 })
        .where(eq(s.rarApplicants.id, applicationId));
      expect(await service.readTasks(3, type)).toEqual([task]);
      expect(await service.revalidate(task)).not.toBeNull();
      await f.database
        .update(s.applicantProfiles)
        .set({ employeeId: 3 })
        .where(eq(s.applicantProfiles.id, 3));
      expect(await service.readTasks(3, type)).toEqual([]);
      expect(await service.revalidate(task)).toBeNull();
    }
  );

  it("rejects the old panel assignment after actual removal and re-addition (ABA)", async () => {
    const old = targets.panel_assigned;
    expect(await service.revalidate(old)).not.toBeNull();
    await f.database.delete(s.interviewPanelMembers).where(eq(s.interviewPanelMembers.id, 30));
    expect(await service.revalidate(old)).toBeNull();
    const [member] = await f.database
      .insert(s.interviewPanelMembers)
      .values({ interviewId: 20, employeeId: 3, published: false })
      .returning({ id: s.interviewPanelMembers.id });
    expect(member!.id).not.toBe(30);
    const current = { ...old, key: `20:${member!.id}` };
    expect(await service.readTasks(3, "panel_assigned")).toEqual([current]);
    expect(await service.revalidate(old)).toBeNull();
    expect(await service.revalidate(current)).toEqual({ path: "/interviews/20" });
    expect(await service.revalidate({ ...current, key: `21:${member!.id}` })).toBeNull();
    expect(await service.revalidate({ ...current, recipientId: 9 })).toBeNull();
  });

  it.each([
    ["screen_cvs", 'UPDATE rar_applicants SET "workflowStateId"=3 WHERE "rarId"=10'],
    ["screen_cvs", 'UPDATE rars SET "statusId"=2 WHERE id=10'],
    ["panel_assigned", "UPDATE interview_panel_members SET published=true WHERE id=30"],
    [
      "panel_assigned",
      'INSERT INTO interview_review_decisions ("interviewId",decision,"employeeId") VALUES (20,\'proceed\',2)',
    ],
    ["publish_notes", "UPDATE interview_panel_members SET published=true WHERE id=31"],
    [
      "publish_notes",
      'INSERT INTO interview_review_decisions ("interviewId",decision,"employeeId") VALUES (21,\'proceed\',2)',
    ],
    [
      "review_results",
      'INSERT INTO interview_review_decisions ("interviewId",decision,"employeeId") VALUES (22,\'proceed\',2)',
    ],
    ["final_assessments", 'UPDATE rar_applicants SET "workflowStateId"=3 WHERE id=102'],
  ] as const)("suppresses completed %s work after %s", async (type, mutation) => {
    const task = targets[type];
    expect(await service.revalidate(task)).not.toBeNull();
    await f.pool.query(mutation);
    expect(await service.readTasks(task.recipientId, type)).toEqual([]);
    expect(await service.revalidate(task)).toBeNull();
  });

  it("uses canonical review readiness and explicit override without exposing drafts", async () => {
    const review = { type: "review_results" as const, key: "21", recipientId: 2 };
    expect(await service.revalidate(review)).toBeNull();
    await f.database.insert(s.interviewReviewOverrides).values({
      interviewId: 21,
      employeeId: 2,
      reason: "Synthetic reviewed exception",
      bypassedPanelMemberIds: [31],
    });
    expect(await service.readTasks(2, "review_results")).toContainEqual(review);
    expect(await service.revalidate(review)).toEqual({ path: "/interview-review/soft-skills/101" });
    expect(await service.revalidate(targets.publish_notes)).toEqual({ path: "/interviews/21" });
  });

  it("rejects malformed identities before SQL and checks canonical membership/interview pairs exactly", async () => {
    for (const key of [
      "20",
      "020:30",
      "20:030",
      "20:0",
      "20:4294967296",
      "20:3e1",
      "20:30\n",
      "20:30:1",
    ]) {
      const before = queries.length;
      expect(await service.revalidate({ ...targets.panel_assigned, key })).toBeNull();
      expect(queries).toHaveLength(before);
    }
    for (const key of ["20:31", "21:30"])
      expect(await service.revalidate({ ...targets.panel_assigned, key })).toBeNull();
    expect(await service.revalidate(targets.panel_assigned)).not.toBeNull();
  });
});
