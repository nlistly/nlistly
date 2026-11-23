import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { QueryResultRow as RowDataPacket } from "pg";
import { connectPostgres } from "../../../__tests__/fixtures/postgresFixture.js";
import { eq } from "drizzle-orm";
import { createApp } from "../../../http/app.js";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createPostgresSnapshotDatabase } from "../../../db/readSnapshot.js";
import {
  createNotificationDomain,
  enqueuePanelAssignmentEmails,
} from "../../../notifications/domain.js";
import { defaultEvent } from "../../../notifications/settings.js";
import * as s from "../../../db/schema.js";

const state = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../../../db/index.js", () => ({
  get db() {
    return state.database;
  },
  checkDatabase: async () => true,
}));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
const now = new Date("2030-01-01T00:00:00Z");

describe.skipIf(!url)(
  "legacy own-candidate panel tasks on mounted HTTP and owned PostgreSQL",
  () => {
    let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
    let agent: ReturnType<typeof request.agent>;
    let domain: ReturnType<typeof createNotificationDomain>;
    let history: unknown;
    async function retainedHistory() {
      return Promise.all(
        [
          s.applicantProfiles,
          s.rarApplicants,
          s.interviews,
          s.interviewPanelMembers,
          s.interviewQuestionSnapshot,
          s.interviewQuestionAnswers,
        ].map((table) => f.database.select().from(table).orderBy(table.id))
      );
    }
    beforeAll(async () => {
      f = await createRecruitmentPostgresFixture(url!);
      const control = new URL(url!);
      control.pathname = `/${f.schemaName}`;
      state.database = createPostgresSnapshotDatabase(f.pool, () =>
        connectPostgres({ connectionString: control.href, connectionTimeoutMillis: 5000 })
      );
      const db = f.database;
      domain = createNotificationDomain(db, { clock: () => now });
      await db.insert(s.orgUnits).values({ id: 2, name: "Legacy panel sibling" }).returning();
      await db
        .insert(s.employees)
        .values([
          {
            id: 1,
            namecode: "legacy-admin",
            firstName: "Synthetic",
            lastName: "Admin",
            securityRole: "admin",
            email: "admin@example.test",
          },
          {
            id: 5,
            namecode: "legacy-panel",
            firstName: "Synthetic",
            lastName: "Panel",
            securityRole: "user",
            email: "panel@example.test",
            orgUnitId: 2,
          },
        ])
        .returning();
      await db.insert(s.payBands).values({ id: 1, name: "Legacy band" }).returning();
      await db.insert(s.disciplines).values({ id: 1000, name: "Legacy discipline" }).returning();
      await db
        .insert(s.competencies)
        .values({ id: 1000, name: "Legacy competency", disciplineId: 1000 })
        .returning();
      await db
        .insert(s.roles)
        .values({
          id: 1,
          name: "Legacy role",
          title: "Legacy role",
          payBandId: 1,
          competencyId: 1000,
        })
        .returning();
      await db.insert(s.locations).values({ id: 1, name: "Legacy office" }).returning();
      await db
        .insert(s.locationRooms)
        .values({ id: 1, locationId: 1, name: "Legacy room" })
        .returning();
      await db
        .insert(s.rarStatuses)
        .values({ id: 1, name: "Legacy open", stage: "in_progress", sortOrder: 0 })
        .returning();
      await db
        .insert(s.rars)
        .values(
          [10, 11].map((id) => ({
            id,
            req: `legacy-${id}`,
            link: `LEGACY-${id}`,
            orgUnitId: 1,
            hiringManagerEmployeeId: 1,
            roleId: 1,
            quantity: 1,
            locationId: 1,
            statusId: 1,
            createdByEmployeeId: 1,
          }))
        )
        .returning();
      await db
        .insert(s.applicantProfiles)
        .values([
          { id: 10, employeeId: 5, firstName: "Synthetic", lastName: "Own candidate" },
          { id: 11, employeeId: 1, firstName: "Synthetic", lastName: "Other linked candidate" },
          { id: 5, employeeId: null, firstName: "Synthetic", lastName: "Panel" },
        ])
        .returning();
      const workflowStateId = (await db.select().from(s.workflowStates)).find(
        (row) => row.name === "New"
      )!.id;
      await db
        .insert(s.rarApplicants)
        .values(
          [
            { id: 10, rarId: 10, applicantProfileId: 10 },
            { id: 410, rarId: 11, applicantProfileId: 10 },
            { id: 11, rarId: 10, applicantProfileId: 11 },
            { id: 411, rarId: 11, applicantProfileId: 11 },
            { id: 405, rarId: 10, applicantProfileId: 5 },
          ].map((row) => ({ ...row, workflowStateId }))
        )
        .returning();
      const interviewTypeId = (await db.select().from(s.interviewTypes)).find(
        (row) => row.name === "technical"
      )!.id;
      await db
        .insert(s.interviews)
        .values(
          [
            { id: 40, rarApplicantId: 10, future: true },
            { id: 41, rarApplicantId: 410, future: false },
            { id: 42, rarApplicantId: 11, future: true },
            { id: 43, rarApplicantId: 411, future: false },
            { id: 44, rarApplicantId: 405, future: true },
          ].map(({ future, ...row }) => ({
            ...row,
            interviewTypeId,
            scheduledAt: new Date(future ? "2050-01-01T00:00:00Z" : "2000-01-01T00:00:00Z"),
            roomId: 1,
          }))
        )
        .returning();
      await db
        .insert(s.interviewPanelMembers)
        .values(
          [40, 41, 42, 43, 44].map((interviewId) => ({
            id: interviewId + 1000,
            interviewId,
            employeeId: 5,
            published: false,
            finalSummary: "RETAINED_PRIVATE_HISTORY",
          }))
        )
        .returning();
      await db
        .insert(s.interviewQuestions)
        .values({
          id: 1000,
          question: "Synthetic retained question",
          interviewTypeId,
          appliesToAllRoles: true,
          employeeId: 1,
        })
        .returning();
      await db
        .insert(s.interviewQuestionSnapshot)
        .values([40, 41, 42, 43, 44].map((interviewId) => ({ interviewId, questionId: 1000 })))
        .returning();
      await db
        .insert(s.interviewQuestionAnswers)
        .values({ panelMemberId: 1040, questionId: 1000, notes: "RETAINED_SELF_HISTORY" })
        .returning();
      await db
        .insert(s.emailSettings)
        .values({
          settingKey: "panel_assigned",
          value: { ...defaultEvent("panel_assigned"), enabled: true, cadence: "immediate" },
          version: 1,
          updatedByEmployeeId: 1,
          updatedAt: now,
        })
        .returning();
      const app = createApp({
        authenticate: (req, _res, next) =>
          req.logIn({ uid: String(req.body.username), authorizedByGroupSearch: true }, next),
      });
      agent = request.agent(app);
      await agent
        .post("/api/auth/login")
        .send({ username: "legacy-panel", password: "synthetic" })
        .expect(200);
      history = await retainedHistory();
      const { rows: metadata } = await f.pool.query<RowDataPacket>(
        "SELECT VERSION() version, (SELECT COUNT(*) FROM drizzle.__drizzle_migrations) migrations"
      );
      console.info("Owned legacy panel engine", metadata[0]);
    }, 120000);
    beforeEach(async () => {
      await f.database.delete(s.emailOutbox);
    });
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
          "SELECT (SELECT COUNT(*)::integer FROM pg_database WHERE datname=$1) schemas_remaining, (SELECT COUNT(*)::integer FROM pg_stat_activity WHERE datname=$2) connections_remaining",
          [f.schemaName, f.schemaName]
        );
        expect(rows[0]).toMatchObject({ schemas_remaining: 0, connections_remaining: 0 });
        console.info("Owned legacy panel cleanup", rows[0]);
      } finally {
        await verifier.end();
      }
    });
    it.each(["visible", "mine"])(
      "suppresses both self-linked applications from Home counts/details in %s without denying valid retained-history staff",
      async (context) => {
        for (const id of [40, 41]) await agent.get(`/api/interviews/${id}/questions`).expect(404);
        for (const id of [42, 43, 44])
          await agent.get(`/api/interviews/${id}/questions`).expect(200);
        const counts = await agent.get(`/api/home-actions?context=${context}`).expect(200);
        for (const [actionId, ids] of [
          ["upcoming-interviews", [42, 44]],
          ["publish-notes", [43]],
        ] as const) {
          const details = await agent
            .get(`/api/home-actions/${actionId}/items?context=${context}`)
            .expect(200);
          const actual = details.body.items
            .map((row: { id: number }) => row.id)
            .sort((a: number, b: number) => a - b);
          console.info("LEGACY_PANEL_HOME", { context, actionId, actual, expected: ids });
          expect.soft(actual).toEqual(ids);
          expect
            .soft(counts.body.actions.find((row: { id: string }) => row.id === actionId).count)
            .toBe(ids.length);
          expect(JSON.stringify(details.body)).not.toMatch(/RETAINED_|finalSummary|notes|rating/);
        }
        expect(await retainedHistory()).toEqual(history);
      }
    );
    it.each(["panel_assigned", "publish_notes"] as const)(
      "suppresses legacy self-membership in %s scans and fresh revalidation",
      async (type) => {
        const own = { type, recipientId: 5, key: type === "panel_assigned" ? "40:1040" : "41" };
        const tasks = await domain.readTasks(type);
        const current = await domain.revalidate(own);
        console.info("LEGACY_PANEL_DOMAIN", { type, tasks, selfRevalidated: current !== null });
        expect.soft(tasks).toEqual(
          type === "panel_assigned"
            ? [
                { type, recipientId: 5, key: "42:1042" },
                { type, recipientId: 5, key: "44:1044" },
              ]
            : [{ type, recipientId: 5, key: "43" }]
        );
        expect.soft(current).toBeNull();
        for (const key of type === "panel_assigned" ? ["42:1042", "44:1044"] : ["43"])
          expect(await domain.revalidate({ type, recipientId: 5, key })).not.toBeNull();
        expect(await retainedHistory()).toEqual(history);
      }
    );
    it("suppresses only invalid self-assignment production and retains persisted history", async () => {
      const produce = (interviewId: number) =>
        f.database.transaction((tx) =>
          enqueuePanelAssignmentEmails(tx, {
            interviewId,
            assignments: [{ employeeId: 5, assignmentId: interviewId + 1000 }],
            now,
          })
        );
      const self = await produce(40);
      console.info("LEGACY_PANEL_PRODUCER", { selfEnqueued: self });
      expect.soft(self).toBe(0);
      expect(await produce(42)).toBe(1);
      expect(await produce(44)).toBe(1);
      const outbox = await f.database.select().from(s.emailOutbox).orderBy(s.emailOutbox.id);
      expect.soft(outbox.map((row) => row.tasks[0]!.key)).toEqual(["42:1042", "44:1044"]);
      expect(await retainedHistory()).toEqual(history);
    });
    it("does not invent a candidate conflict-of-interest rule for named hiring-manager reviews or final assessments", async () => {
      const finalState = (await f.database.select().from(s.workflowStates)).find(
        (row) => row.name === "Final assessment"
      )!.id;
      const originalState = (
        await f.database.select().from(s.rarApplicants).where(eq(s.rarApplicants.id, 11))
      )[0]!.workflowStateId;
      await f.database
        .update(s.interviewPanelMembers)
        .set({ published: true })
        .where(eq(s.interviewPanelMembers.id, 1042));
      await f.database
        .update(s.rarApplicants)
        .set({ workflowStateId: finalState })
        .where(eq(s.rarApplicants.id, 11));
      try {
        expect(await domain.readTasks("review_results")).toEqual([
          { type: "review_results", key: "42", recipientId: 1 },
        ]);
        expect(await domain.readTasks("final_assessments")).toEqual([
          { type: "final_assessments", key: "10", recipientId: 1 },
        ]);
        const manager = request.agent(
          createApp({
            authenticate: (req, _res, next) =>
              req.logIn({ uid: String(req.body.username), authorizedByGroupSearch: true }, next),
          })
        );
        await manager
          .post("/api/auth/login")
          .send({ username: "legacy-admin", password: "synthetic" })
          .expect(200);
        for (const context of ["visible", "mine"]) {
          const counts = await manager.get(`/api/home-actions?context=${context}`).expect(200);
          for (const [actionId, expectedIds] of [
            ["review-results", [42]],
            ["final-assessments", [10]],
          ] as const) {
            expect(
              counts.body.actions.find((row: { id: string }) => row.id === actionId).count
            ).toBe(1);
            const details = await manager
              .get(`/api/home-actions/${actionId}/items?context=${context}`)
              .expect(200);
            expect(details.body.items.map((row: { id: number }) => row.id)).toEqual(expectedIds);
          }
        }
      } finally {
        await f.database
          .update(s.interviewPanelMembers)
          .set({ published: false })
          .where(eq(s.interviewPanelMembers.id, 1042));
        await f.database
          .update(s.rarApplicants)
          .set({ workflowStateId: originalState })
          .where(eq(s.rarApplicants.id, 11));
      }
      expect(await retainedHistory()).toEqual(history);
    });
    it("preserves membership ABA identity for a valid coincident-ID candidate", async () => {
      const old = { type: "panel_assigned" as const, recipientId: 5, key: "44:1044" };
      expect(await domain.revalidate(old)).not.toBeNull();
      await f.database.delete(s.interviewPanelMembers).where(eq(s.interviewPanelMembers.id, 1044));
      expect(await domain.revalidate(old)).toBeNull();
      const replacement = Number(
        (
          await f.database
            .insert(s.interviewPanelMembers)
            .values({ interviewId: 44, employeeId: 5, published: false })
            .returning()
        )[0].id
      );
      try {
        expect(replacement).not.toBe(1044);
        expect(await domain.revalidate(old)).toBeNull();
        expect(await domain.revalidate({ ...old, key: `44:${replacement}` })).not.toBeNull();
        expect(
          await f.database.transaction((tx) =>
            enqueuePanelAssignmentEmails(tx, {
              interviewId: 44,
              assignments: [{ employeeId: 5, assignmentId: 1044 }],
              now,
            })
          )
        ).toBe(0);
        expect(
          await f.database.transaction((tx) =>
            enqueuePanelAssignmentEmails(tx, {
              interviewId: 44,
              assignments: [{ employeeId: 5, assignmentId: replacement }],
              now,
            })
          )
        ).toBe(1);
      } finally {
        await f.database
          .delete(s.interviewPanelMembers)
          .where(eq(s.interviewPanelMembers.id, replacement));
        await f.database
          .insert(s.interviewPanelMembers)
          .values({
            id: 1044,
            interviewId: 44,
            employeeId: 5,
            published: false,
            finalSummary: "RETAINED_PRIVATE_HISTORY",
          })
          .returning();
      }
      expect(await retainedHistory()).toEqual(history);
    });
  }
);
