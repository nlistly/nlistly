import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import type { EmailEventType, EmailTask } from "@nlistly/shared";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import * as s from "../../db/schema.js";
import { loadOrganisationScope, rarScopePredicate } from "../../db/organisation/organisation.js";
import { createNotificationDomain, enqueuePanelAssignmentEmails } from "../domain.js";
import { defaultEvent, EVENT_TYPES } from "../settings.js";
import { createEmailAdminStore } from "../settingsStore.js";
import { createPostgresEmailDatabase } from "../store.js";
import {
  seedEmailPostgresFixture,
  installEmailFailureTrigger,
  removeEmailFailureTrigger,
} from "../../__tests__/fixtures/postgresql.fixture.js";

vi.mock("../../db/index.js", () => {
  throw new Error("Notification SQL acceptance must not import the configured DB");
});
const url = process.env.POSTGRES_TEST_DATABASE_URL;
const now = new Date("2026-11-12T00:00:00Z");
const clock = () => now;
// Offer updates have separate real-engine coverage in offers.postgresql.test.ts.
const legacyTypes = EVENT_TYPES.filter(
  (type) => type !== "offer_updates" && type !== "induction_work"
);
const target: Record<Exclude<EmailEventType, "offer_updates" | "induction_work">, EmailTask> = {
  screen_cvs: { type: "screen_cvs", key: "10", recipientId: 1 },
  panel_assigned: { type: "panel_assigned", key: "20:30", recipientId: 3 },
  publish_notes: { type: "publish_notes", key: "21", recipientId: 3 },
  review_results: { type: "review_results", key: "22", recipientId: 2 },
  final_assessments: { type: "final_assessments", key: "10", recipientId: 2 },
};

describe.skipIf(!url)(
  "concrete notification domain on owned PostgreSQL 18 through the fresh journal",
  () => {
    let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
    let database: typeof f.database;
    let service: ReturnType<typeof createNotificationDomain>;
    const queries: { text: string; params: unknown[] }[] = [];
    beforeAll(async () => {
      f = await createRecruitmentPostgresFixture(url!);
      await seedEmailPostgresFixture(f.database);
      database = drizzle(f.pool, {
        schema: s,
        logger: {
          logQuery(text, params) {
            queries.push({ text, params });
          },
        },
      });
      service = createNotificationDomain(database, { clock });
      await f.database.insert(s.orgUnits).values([
        { id: 2, name: "Synthetic sibling", parentId: null },
        { id: 3, name: "Synthetic child", parentId: 1 },
      ]);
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
      await f.database.insert(s.locations).values({
        id: 1,
        name: "Synthetic office",
        timeZone: "Australia/Adelaide",
        opensAt: "09:00:00",
        closesAt: "17:00:00",
      });
      await f.database
        .insert(s.locationRooms)
        .values({ id: 1, locationId: 1, name: "Synthetic room" });
      await f.database.insert(s.rarStatuses).values([
        { id: 1, name: "Synthetic open", sortOrder: 0, stage: "in_progress" },
        { id: 2, name: "Synthetic closed", sortOrder: 1, stage: "end" },
      ]);
      await f.database.delete(s.workflowStates);
      await f.database.insert(s.workflowStates).values([
        { id: 1, name: "New", sortOrder: 0 },
        { id: 2, name: "Final assessment", sortOrder: 1 },
        { id: 3, name: "Rejected", sortOrder: 2 },
      ]);
      const types = await f.database.select().from(s.interviewTypes);
      expect(types.find((row) => row.id === 1)?.name).toBe("technical");
      expect(types.find((row) => row.id === 2)?.name).toBe("soft-skills");
      const { rows: metadata } = await f.pool.query(
        "SELECT VERSION() AS version, current_database() AS owned_schema, (SELECT COUNT(*) FROM drizzle.__drizzle_migrations) AS applied_migrations"
      );
      console.info("Owned notification domain PostgreSQL fixture", metadata[0]);
    }, 120000);
    afterAll(async () => {
      if (!f) return;
      try {
        await f.cleanup();
      } finally {
        const verifier = new Client({ connectionString: url! });
        await verifier.connect();
        try {
          const { rows: rows } = await verifier.query(
            "SELECT (SELECT COUNT(*)::int FROM pg_database WHERE datname=$1) AS schemas_remaining, (SELECT COUNT(*)::int FROM pg_stat_activity WHERE datname=$1) AS connections_remaining",
            [f.schemaName]
          );
          expect(rows[0]).toMatchObject({ schemas_remaining: 0, connections_remaining: 0 });
          console.info("Owned notification domain PostgreSQL cleanup verified", {
            schema: f.schemaName,
            ...rows[0],
          });
        } finally {
          await verifier.end();
        }
      }
    }, 30000);
    beforeEach(async () => {
      for (const table of [
        s.emailOutbox,
        s.emailSettingAudit,
        s.emailSettings,
        s.interviewQuestionAnswers,
        s.interviewQuestions,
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
      await f.database.insert(s.rars).values([
        {
          id: 10,
          orgUnitId: 1,
          hiringManagerEmployeeId: 2,
          link: "SYNTHETIC-10",
          roleId: 1,
          quantity: 1,
          locationId: 1,
          statusId: 1,
          createdByEmployeeId: 6,
          notes: "PRIVATE_RAR_NOTES",
          why: "PRIVATE_RAR_WHY",
        },
        {
          id: 11,
          orgUnitId: 1,
          hiringManagerEmployeeId: null,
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
          link: "SYNTHETIC-SIBLING",
          roleId: 1,
          quantity: 1,
          locationId: 1,
          statusId: 1,
          createdByEmployeeId: 2,
        },
      ]);
      await f.database.insert(s.rarRecruiters).values([
        { rarId: 10, employeeId: 1 },
        { rarId: 12, employeeId: 4 },
      ]);
      await f.database.insert(s.applicantProfiles).values(
        [900, 901, 902, 910, 911, 920].map((id) => ({
          id,
          firstName: "PRIVATE_APPLICANT",
          lastName: String(id),
        }))
      );
      await f.database.insert(s.rarApplicants).values(
        [
          { id: 100, rarId: 10, applicantProfileId: 900, workflowStateId: 1 },
          { id: 101, rarId: 10, applicantProfileId: 901, workflowStateId: 1 },
          { id: 102, rarId: 10, applicantProfileId: 902, workflowStateId: 2 },
          { id: 110, rarId: 11, applicantProfileId: 910, workflowStateId: 1 },
          { id: 111, rarId: 11, applicantProfileId: 911, workflowStateId: 2 },
          { id: 120, rarId: 12, applicantProfileId: 920, workflowStateId: 1 },
        ].map((row) => ({
          ...row,
          currentOrganisation: "PRIVATE_EMPLOYMENT",
          education: "PRIVATE_EDUCATION",
        }))
      );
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
        ].map((row) => ({ ...row, finalSummary: `PRIVATE_SUMMARY_${row.id}` }))
      );
      await f.database.insert(s.interviewQuestions).values([
        {
          id: 1,
          question: "Synthetic technical question",
          expectedAnswer: "PRIVATE_EXPECTED_ANSWER",
          interviewTypeId: 1,
          employeeId: 6,
        },
        {
          id: 2,
          question: "Synthetic soft-skills question",
          expectedAnswer: "PRIVATE_EXPECTED_ANSWER",
          interviewTypeId: 2,
          employeeId: 6,
        },
      ]);
      await f.database.insert(s.interviewQuestionAnswers).values([
        { panelMemberId: 31, questionId: 2, notes: "PRIVATE_OWN_DRAFT" },
        { panelMemberId: 32, questionId: 1, notes: "PRIVATE_OTHER_EVIDENCE", rating: 5 },
      ]);
      await f.database
        .insert(s.applicantNotes)
        .values({ rarApplicantId: 100, employeeId: 6, body: "PRIVATE_APPLICATION_NOTE" });
      await f.pool.query(
        "SELECT setval(pg_get_serial_sequence('interview_panel_members','id'), (SELECT max(id) FROM interview_panel_members))"
      );
      queries.length = 0;
    });

    it.each(legacyTypes)(
      "selects only named responsibility for %s, not broader scope or a sibling's work",
      async (type) => {
        const expected: Record<
          Exclude<EmailEventType, "offer_updates" | "induction_work">,
          EmailTask[]
        > = {
          screen_cvs: [target.screen_cvs, { type: "screen_cvs", key: "12", recipientId: 4 }],
          panel_assigned: [
            target.panel_assigned,
            { type: "panel_assigned", key: "23:34", recipientId: 9 },
          ],
          publish_notes: [
            target.publish_notes,
            { type: "publish_notes", key: "24", recipientId: 9 },
          ],
          review_results: [target.review_results],
          final_assessments: [target.final_assessments],
        };
        expect(await service.readTasks(type)).toEqual(expected[type]);
        expect(await service.revalidate(target[type])).not.toBeNull();
        for (const recipientId of [4, 5, 6, 7, 8])
          expect(
            await service.revalidate({ ...target[type], recipientId }),
            `${type} is not assigned to ${recipientId}`
          ).toBeNull();
        for (const namecode of ["ancestor", "admin", "granted"]) {
          const scope = await loadOrganisationScope(database, namecode);
          expect(
            await database
              .select({ id: s.rars.id })
              .from(s.rars)
              .where(sql`${s.rars.id} = 10 and ${rarScopePredicate(scope)}`)
          ).toEqual([{ id: 10 }]);
        }
      }
    );

    it("limits cross-department panellists to their own assignments and never projects private fields", async () => {
      const scope = await loadOrganisationScope(database, "panel");
      expect(scope.orgUnitIds).toEqual([]);
      expect(
        await database
          .select({ id: s.rars.id })
          .from(s.rars)
          .where(sql`${s.rars.id} = 10 and ${rarScopePredicate(scope)}`)
      ).toEqual([]);
      queries.length = 0;
      const returned: unknown[] = [];
      for (const type of legacyTypes) {
        returned.push(await service.readTasks(type));
        returned.push(await service.revalidate(target[type]));
      }
      expect(
        await service.revalidate({ type: "panel_assigned", key: "23:34", recipientId: 3 })
      ).toBeNull();
      expect(
        await service.revalidate({ type: "publish_notes", key: "24", recipientId: 3 })
      ).toBeNull();
      expect(await service.revalidate({ ...target.publish_notes, recipientId: 9 })).toBeNull();
      expect(await service.revalidate(target.panel_assigned)).toEqual({
        recipient: { id: 3, name: "Synthetic panel", email: "panel@example.invalid", active: true },
        item: { title: "Interview assignment - Interview #20", path: "/interviews/20" },
      });
      expect(await service.revalidate(target.publish_notes)).toEqual({
        recipient: { id: 3, name: "Synthetic panel", email: "panel@example.invalid", active: true },
        item: { title: "Notes to complete - Interview #21", path: "/interviews/21" },
      });
      expect((await service.revalidate(target.review_results))?.item.path).toBe(
        "/interview-review/technical/102"
      );
      expect((await service.revalidate(target.final_assessments))?.item.path).toBe(
        "/final-assessments/10"
      );
      expect(JSON.stringify(returned)).not.toMatch(
        /PRIVATE_|"(?:finalSummary|notes|education|applicantProfileId|rating|body)":/
      );
      const projections = queries
        .filter((query) => /^select /i.test(query.text))
        .map((query) => query.text.split(/ from /i)[0]!);
      expect(projections.length).toBeGreaterThan(0);
      for (const projection of projections)
        expect(projection).not.toMatch(
          /finalSummary|notes|why|education|applicantProfileId|body|rating|expectedAnswer|decidedBy/i
        );
      expect(
        await f.database
          .select({ notes: s.interviewQuestionAnswers.notes })
          .from(s.interviewQuestionAnswers)
      ).toHaveLength(2);
    });

    it("suppresses legacy unassigned responsibilities without creator, ancestor, department or administrator fallback", async () => {
      expect(
        await f.database
          .select({ id: s.rarApplicants.id })
          .from(s.rarApplicants)
          .where(eq(s.rarApplicants.rarId, 11))
      ).toHaveLength(2);
      for (const type of ["screen_cvs", "final_assessments", "review_results"] as const) {
        const key = type === "review_results" ? "26" : "11";
        expect((await service.readTasks(type)).some((task) => task.key === key)).toBe(false);
        for (const recipientId of [1, 2, 5, 6, 7, 8])
          expect(await service.revalidate({ type, key, recipientId })).toBeNull();
      }
    });

    it.each([
      [
        "screening resolved",
        "screen_cvs",
        'UPDATE rar_applicants SET "workflowStateId"=3 WHERE "rarId"=10',
      ],
      ["RAR closed", "screen_cvs", 'UPDATE rars SET "statusId"=2 WHERE id=10'],
      [
        "recruiter removed",
        "screen_cvs",
        'DELETE FROM rar_recruiters WHERE "rarId"=10 AND "employeeId"=1',
      ],
      [
        "assignment published",
        "panel_assigned",
        "UPDATE interview_panel_members SET published=true WHERE id=30",
      ],
      [
        "assignment no longer upcoming",
        "panel_assigned",
        "UPDATE interviews SET \"scheduledAt\"='2026-11-11 00:00:00' WHERE id=20",
      ],
      ["panel removed", "panel_assigned", "DELETE FROM interview_panel_members WHERE id=30"],
      [
        "own notes completed",
        "publish_notes",
        "UPDATE interview_panel_members SET published=true WHERE id=31",
      ],
      [
        "own notes rescheduled",
        "publish_notes",
        "UPDATE interviews SET \"scheduledAt\"='2026-11-13 00:00:00' WHERE id=21",
      ],
      [
        "review draft reopened",
        "review_results",
        "UPDATE interview_panel_members SET published=false WHERE id=32",
      ],
      [
        "review panel empty",
        "review_results",
        [
          'DELETE FROM interview_question_answers WHERE "panelMemberId" IN (SELECT id FROM interview_panel_members WHERE "interviewId"=22)',
          'DELETE FROM interview_panel_members WHERE "interviewId"=22',
        ],
      ],
      [
        "review decided",
        "review_results",
        "INSERT INTO interview_review_decisions (\"interviewId\",decision,note,\"employeeId\") VALUES (22,'proceed','PRIVATE_DECISION',2)",
      ],
      [
        "manager reassigned",
        "review_results",
        'UPDATE rars SET "hiringManagerEmployeeId"=7 WHERE id=10',
      ],
      [
        "final work resolved",
        "final_assessments",
        'UPDATE rar_applicants SET "workflowStateId"=3 WHERE id=102',
      ],
      [
        "final owner removed",
        "final_assessments",
        'UPDATE rars SET "hiringManagerEmployeeId"=NULL WHERE id=10',
      ],
    ] as const)("freshly suppresses %s through actual SQL", async (_name, type, mutation) => {
      const task = target[type];
      expect(await service.revalidate(task)).not.toBeNull();
      for (const statement of typeof mutation === "string" ? [mutation] : mutation)
        await f.pool.query(statement);
      expect(await service.revalidate(task)).toBeNull();
      expect(await service.readTasks(type)).not.toContainEqual(task);
    });

    it.each([
      [
        "recruiter role revoked",
        "screen_cvs",
        "UPDATE employees SET \"securityRole\"='user' WHERE id=1",
      ],
      [
        "manager role revoked",
        "review_results",
        "UPDATE employees SET \"securityRole\"='recruiter' WHERE id=2",
      ],
      [
        "final manager role revoked",
        "final_assessments",
        "UPDATE employees SET \"securityRole\"='recruiter' WHERE id=2",
      ],
      [
        "panellist role revoked",
        "panel_assigned",
        'UPDATE employees SET "securityRole"=NULL WHERE id=3',
      ],
      [
        "notes app access revoked",
        "publish_notes",
        'UPDATE employees SET "securityRole"=NULL WHERE id=3',
      ],
      ["disabled panellist", "panel_assigned", "UPDATE employees SET disabled=true WHERE id=3"],
      ["disabled recruiter", "screen_cvs", "UPDATE employees SET disabled=true WHERE id=1"],
      ["missing app identity", "publish_notes", "UPDATE employees SET namecode=NULL WHERE id=3"],
      ["missing stored mail", "screen_cvs", "UPDATE employees SET email=NULL WHERE id=1"],
      [
        "malformed stored mail",
        "final_assessments",
        "UPDATE employees SET email='bad header' WHERE id=2",
      ],
    ] as const)("rechecks current recipient after %s", async (_name, type, mutation) => {
      expect(await service.revalidate(target[type])).not.toBeNull();
      await f.pool.query(mutation);
      expect(await service.revalidate(target[type])).toBeNull();
      expect(await service.readTasks(type)).not.toContainEqual(target[type]);
    });

    it("reloads revoked grants while retaining only independent named-workflow access and fresh stored email", async () => {
      await f.database
        .insert(s.employeeOrgScopeGrants)
        .values({ employeeId: 1, orgUnitId: 2, includeDescendants: false });
      expect(await service.revalidate(target.screen_cvs)).not.toBeNull();
      const taskQuery = () =>
        queries.filter((query) => /^select distinct/i.test(query.text)).at(-1)!;
      expect(taskQuery().params).toContain(2);
      await f.database
        .delete(s.employeeOrgScopeGrants)
        .where(eq(s.employeeOrgScopeGrants.employeeId, 1));
      await f.database
        .update(s.employees)
        .set({ email: "changed@example.invalid" })
        .where(eq(s.employees.id, 1));
      expect((await service.revalidate(target.screen_cvs))?.recipient.email).toBe(
        "changed@example.invalid"
      );
      expect(taskQuery().params).not.toContain(2);
      await f.database.delete(s.rarRecruiters).where(eq(s.rarRecruiters.employeeId, 1));
      expect(await service.revalidate(target.screen_cvs)).toBeNull();
      expect(
        await service.revalidate({ type: "screen_cvs", key: "12", recipientId: 1 })
      ).toBeNull();
      await f.database.update(s.rars).set({ hiringManagerEmployeeId: 7 }).where(eq(s.rars.id, 10));
      expect(await service.revalidate(target.review_results)).toBeNull();
      expect(await service.revalidate({ ...target.review_results, recipientId: 7 })).not.toBeNull();
      await f.database
        .delete(s.employeeOrgScopeGrants)
        .where(eq(s.employeeOrgScopeGrants.employeeId, 7));
      expect(await service.revalidate({ ...target.review_results, recipientId: 7 })).not.toBeNull();
    });

    async function enable() {
      await createEmailAdminStore(createPostgresEmailDatabase(f.pool)).saveEvent(
        "panel_assigned",
        { ...defaultEvent("panel_assigned"), enabled: true },
        "admin"
      );
    }
    const outbox = () => f.database.select().from(s.emailOutbox).orderBy(s.emailOutbox.id);
    it("binds queued assignment ABA to the actual membership revision and deduplicates only that event", async () => {
      await enable();
      const original = { interviewId: 20, assignments: [{ employeeId: 3, assignmentId: 30 }], now };
      await database.transaction(async (tx) => {
        expect(await enqueuePanelAssignmentEmails(tx, original)).toBe(1);
        expect(await enqueuePanelAssignmentEmails(tx, original)).toBe(0);
      });
      const oldTask = (await outbox())[0]!.tasks[0]!;
      expect(oldTask).toEqual(target.panel_assigned);
      expect(await service.revalidate(oldTask)).not.toBeNull();
      await database.transaction(async (tx) => {
        await tx.delete(s.interviewPanelMembers).where(eq(s.interviewPanelMembers.id, 30));
      });
      expect(await service.revalidate(oldTask)).toBeNull();
      const assignmentId = await database.transaction(async (tx) => {
        const id = Number(
          (
            await tx
              .insert(s.interviewPanelMembers)
              .values({ interviewId: 20, employeeId: 3, published: false })
              .returning({ id: s.interviewPanelMembers.id })
          )[0]!.id
        );
        expect(
          await enqueuePanelAssignmentEmails(tx, {
            ...original,
            assignments: [{ employeeId: 3, assignmentId: id }],
          })
        ).toBe(1);
        return id;
      });
      expect(assignmentId).not.toBe(30);
      const rows = await outbox();
      expect(rows).toHaveLength(2);
      expect(rows.map((row) => row.eventKey)).toEqual([
        "panel-assignment:30",
        `panel-assignment:${assignmentId}`,
      ]);
      expect(rows.map((row) => row.tasks[0]!.key)).toEqual(["20:30", `20:${assignmentId}`]);
      expect(await service.revalidate(oldTask)).toBeNull();
      expect(await service.revalidate(rows[1]!.tasks[0]!)).not.toBeNull();
      expect(await service.readTasks("panel_assigned")).toContainEqual(rows[1]!.tasks[0]!);
      expect(await service.readTasks("panel_assigned")).not.toContainEqual(oldTask);
      await database.transaction(async (tx) => {
        expect(await enqueuePanelAssignmentEmails(tx, original)).toBe(0);
        expect(
          await enqueuePanelAssignmentEmails(tx, {
            ...original,
            assignments: [{ employeeId: 3, assignmentId }],
          })
        ).toBe(0);
        expect(await enqueuePanelAssignmentEmails(tx, { ...original, assignments: [] })).toBe(0);
        expect(
          await enqueuePanelAssignmentEmails(tx, {
            ...original,
            assignments: [{ employeeId: 1, assignmentId }],
          })
        ).toBe(0);
        expect(
          await enqueuePanelAssignmentEmails(tx, {
            ...original,
            interviewId: 23,
            assignments: [{ employeeId: 3, assignmentId }],
          })
        ).toBe(0);
      });
      expect(await outbox()).toEqual(rows);
    });

    it.each(["email_outbox", "audit_events"])(
      "rolls the same business transaction back when actual %s INSERT fails",
      async (table) => {
        await enable();
        await database.transaction((tx) =>
          enqueuePanelAssignmentEmails(tx, {
            interviewId: 20,
            assignments: [{ employeeId: 3, assignmentId: 30 }],
            now,
          })
        );
        const beforeMembers = await f.database
          .select()
          .from(s.interviewPanelMembers)
          .orderBy(s.interviewPanelMembers.id);
        const beforeOutbox = await outbox();
        const beforeAudits = await f.database
          .select()
          .from(s.auditEvents)
          .orderBy(s.auditEvents.id);
        const trigger = `domain_${table}_failure`;
        await installEmailFailureTrigger(
          f.pool,
          trigger,
          table,
          "INSERT",
          "Synthetic domain transaction failure"
        );
        try {
          await expect(
            database.transaction(async (tx) => {
              const assignmentId = Number(
                (
                  await tx
                    .insert(s.interviewPanelMembers)
                    .values({ interviewId: 20, employeeId: 1, published: false })
                    .returning({ id: s.interviewPanelMembers.id })
                )[0]!.id
              );
              expect(
                await enqueuePanelAssignmentEmails(tx, {
                  interviewId: 20,
                  assignments: [{ employeeId: 1, assignmentId }],
                  now,
                })
              ).toBe(1);
              await tx.insert(s.auditEvents).values({
                entityType: "interview",
                entityId: 20,
                action: "synthetic_assignment",
                changedBy: "synthetic-admin",
              });
            })
          ).rejects.toMatchObject({
            cause: { code: "P0001", message: "Synthetic domain transaction failure" },
          });
          expect(
            await f.database
              .select()
              .from(s.interviewPanelMembers)
              .orderBy(s.interviewPanelMembers.id)
          ).toEqual(beforeMembers);
          expect(await outbox()).toEqual(beforeOutbox);
          expect(await f.database.select().from(s.auditEvents).orderBy(s.auditEvents.id)).toEqual(
            beforeAudits
          );
        } finally {
          await removeEmailFailureTrigger(f.pool, trigger, table);
        }
      }
    );

    it.each(["absent", "disabled", "scheduled"])(
      "keeps actual %s immediate settings out of the outbox",
      async (kind) => {
        if (kind !== "absent")
          await createEmailAdminStore(createPostgresEmailDatabase(f.pool)).saveEvent(
            "panel_assigned",
            {
              ...defaultEvent("panel_assigned"),
              enabled: kind !== "disabled",
              cadence: kind === "scheduled" ? "daily" : "immediate",
            },
            "admin"
          );
        expect(
          await database.transaction((tx) =>
            enqueuePanelAssignmentEmails(tx, {
              interviewId: 20,
              assignments: [{ employeeId: 3, assignmentId: 30 }],
              now,
            })
          )
        ).toBe(0);
        expect(await outbox()).toEqual([]);
      }
    );

    it("rejects malformed/legacy panel task tokens before querying and rejects mismatched canonical identities", async () => {
      for (const key of [
        "20",
        "020:30",
        "20:030",
        "20:0",
        "20:4294967296",
        "4294967296:30",
        "20:3e1",
        "20:30\n",
        "20:30:1",
        "20:",
        ":30",
      ]) {
        const before = queries.length;
        expect(await service.revalidate({ ...target.panel_assigned, key })).toBeNull();
        expect(queries).toHaveLength(before);
      }
      expect(await service.revalidate({ ...target.panel_assigned, key: "21:30" })).toBeNull();
      expect(await service.revalidate({ ...target.panel_assigned, key: "20:31" })).toBeNull();
      expect(await service.revalidate({ ...target.panel_assigned, recipientId: 9 })).toBeNull();
    });
  }
);
