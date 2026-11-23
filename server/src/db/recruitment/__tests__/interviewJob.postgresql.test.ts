import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createConnectionAwareDatabase, type SnapshotDatabase } from "../../readSnapshot.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
import { createInterviewJobStore } from "../interviewJob.js";
import { createInterviewJobRoutes } from "../../../features/recruitment/interviewJobRoutes.js";
import * as s from "../../schema.js";

vi.mock("../../index.js", () => ({ db: undefined }));
const explicitUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const roles = ["user", "recruiter", "manager", "admin"] as const;

describe.skipIf(!explicitUrl)(
  "panel job summary on explicitly owned PostgreSQL (actual router/store/snapshot)",
  () => {
    let fixture: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
    let database: SnapshotDatabase;
    let app: express.Express;
    const ids: Record<string, number> = {};
    const queries: string[] = [];
    const insert = async (query: PromiseLike<unknown>) =>
      Number(((await query) as Array<{ id: number }>)[0].id);
    const expected = () => ({
      interviewId: ids.interview,
      rarId: ids.rar,
      req: "job-summary-req",
      roleName: "Summary engineer",
      roleTitle: "Software Engineer",
      departmentName: "Summary target department",
      locationName: "Advertised office",
      statusName: "Summary open",
      quantity: 3,
    });

    beforeAll(async () => {
      fixture = await createRecruitmentPostgresFixture(explicitUrl!);
      const base = drizzle(fixture.pool, {
        schema: s,
        logger: {
          logQuery(query) {
            queries.push(query);
          },
        },
      });
      database = createConnectionAwareDatabase(base, (action) =>
        base.transaction(action, { isolationLevel: "repeatable read", accessMode: "read only" })
      );
      ids.department = await insert(
        database
          .insert(s.orgUnits)
          .values({ name: "Summary target department", parentId: null })
          .returning()
      );
      for (const role of roles) {
        for (const prefix of ["panel", "other"]) {
          ids[`${prefix}-${role}`] = await insert(
            database
              .insert(s.employees)
              .values({
                namecode: `${prefix}-${role}`,
                firstName: "Synthetic",
                lastName: `${prefix} ${role}`,
                securityRole: role,
                orgUnitId: 1,
                disabled: false,
              })
              .returning()
          );
        }
      }
      const band = await insert(
        database.insert(s.payBands).values({ name: "Summary band" }).returning()
      );
      const discipline = await insert(
        database.insert(s.disciplines).values({ name: "Summary discipline" }).returning()
      );
      const competency = await insert(
        database
          .insert(s.competencies)
          .values({ name: "Summary competency", disciplineId: discipline })
          .returning()
      );
      const role = await insert(
        database
          .insert(s.roles)
          .values({
            name: "Summary engineer",
            title: "Software Engineer",
            payBandId: band,
            competencyId: competency,
          })
          .returning()
      );
      const location = await insert(
        database.insert(s.locations).values({ name: "Advertised office" }).returning()
      );
      const bookedLocation = await insert(
        database.insert(s.locations).values({ name: "PRIVATE_BOOKED_OFFICE" }).returning()
      );
      const room = await insert(
        database
          .insert(s.locationRooms)
          .values({ name: "PRIVATE_ROOM", locationId: bookedLocation })
          .returning()
      );
      const status = await insert(
        database
          .insert(s.rarStatuses)
          .values({ name: "Summary open", stage: "start", sortOrder: 0 })
          .returning()
      );
      for (const other of [false, true]) {
        const rar = await insert(
          database
            .insert(s.rars)
            .values({
              orgUnitId: ids.department!,
              roleId: role,
              locationId: location,
              statusId: status,
              quantity: 3,
              req: other ? "private-other-req" : "job-summary-req",
              link: "https://private.example.test",
              why: "PRIVATE_WHY",
              notes: "PRIVATE_NOTES",
              hiringManagerEmployeeId: ids["other-manager"]!,
              createdByEmployeeId: ids["other-admin"]!,
            })
            .returning()
        );
        const profile = await insert(
          database
            .insert(s.applicantProfiles)
            .values({ firstName: "PRIVATE_APPLICANT", lastName: "PRIVATE_NAME" })
            .returning()
        );
        const workflow = (
          await database.select().from(s.workflowStates).where(eq(s.workflowStates.name, "New"))
        )[0]!.id;
        const type = (
          await database
            .select()
            .from(s.interviewTypes)
            .where(eq(s.interviewTypes.name, "technical"))
        )[0]!.id;
        const application = await insert(
          database
            .insert(s.rarApplicants)
            .values({ rarId: rar, applicantProfileId: profile, workflowStateId: workflow })
            .returning()
        );
        const interview = await insert(
          database
            .insert(s.interviews)
            .values({
              rarApplicantId: application,
              interviewTypeId: type,
              roomId: room,
              scheduledAt: new Date("2026-12-01T00:00:00Z"),
              durationMinutes: 60,
            })
            .returning()
        );
        if (other) {
          ids.otherInterview = interview;
          continue;
        }
        ids.rar = rar;
        ids.profile = profile;
        ids.interview = interview;
        await database
          .insert(s.rarRecruiters)
          .values({ rarId: rar, employeeId: ids["other-recruiter"]! })
          .returning();
        for (const securityRole of roles) {
          await database
            .insert(s.interviewPanelMembers)
            .values({
              interviewId: interview,
              employeeId: ids[`panel-${securityRole}`]!,
              finalSummary: "PRIVATE_PANEL_SUMMARY",
            })
            .returning();
        }
      }
      const organisation = createOrganisationStore(database);
      app = express();
      app.use(
        "/api/interviews",
        createInterviewJobRoutes({
          store: createInterviewJobStore(database),
          username: (req) => req.get("x-user") ?? "",

          readSnapshot: (username, action) => organisation.readSnapshot(username, action),
          requireAuthentication: (req, res, next) => {
            if (!req.get("x-user")) {
              res.sendStatus(401);
              return;
            }
            next();
          },
        })
      );
      app.use(
        (
          error: Error & { status?: number },
          _req: express.Request,
          res: express.Response,
          _next: express.NextFunction
        ) => {
          res.status(error.status ?? 500).json({ error: error.message });
        }
      );
    }, 120000);
    afterAll(async () => {
      await fixture?.cleanup();
    });

    it.each(roles)(
      "returns only allowed SQL/HTTP fields for %s own-panel access, and refuses unassigned authority",
      async (role) => {
        queries.length = 0;
        const response = await request(app)
          .get(`/api/interviews/${ids.interview}/job-summary`)
          .set("x-user", `panel-${role}`)
          .expect(200);
        expect(response.body).toEqual(expected());
        expect(response.text).not.toContain("PRIVATE_");
        const projection = queries
          .find((query) => /^select "interviews"\."id"/i.test(query))
          ?.split(" from ")[0];
        expect(projection).toBeDefined();
        for (const field of [
          "why",
          "notes",
          "link",
          "hiringManagerEmployeeId",
          "createdByEmployeeId",
          "createdAt",
          "updatedAt",
          "finalSummary",
          "published",
          "count(",
        ])
          expect(projection).not.toContain(field);
        await request(app)
          .get(`/api/interviews/${ids.interview}/job-summary`)
          .set("x-user", `other-${role}`)
          .expect(404);
        await request(app)
          .get(`/api/interviews/${ids.otherInterview}/job-summary`)
          .set("x-user", `panel-${role}`)
          .expect(404);
      }
    );

    it("keeps explicit self-candidate exclusion and current role/disable revocation on real engine reads", async () => {
      for (const role of roles) {
        await database
          .update(s.applicantProfiles)
          .set({ employeeId: ids[`panel-${role}`]! })
          .where(eq(s.applicantProfiles.id, ids.profile!));
        await request(app)
          .get(`/api/interviews/${ids.interview}/job-summary`)
          .set("x-user", `panel-${role}`)
          .expect(404);
      }
      await database
        .update(s.applicantProfiles)
        .set({ employeeId: null })
        .where(eq(s.applicantProfiles.id, ids.profile!));
      await database
        .update(s.employees)
        .set({ disabled: true })
        .where(eq(s.employees.id, ids["panel-user"]!));
      // The real organisation snapshot rejects inactive/app-disabled actors
      // before invoking the store; valid actors with no panel remain masked 404.
      await request(app)
        .get(`/api/interviews/${ids.interview}/job-summary`)
        .set("x-user", "panel-user")
        .expect(403);
      await database
        .update(s.employees)
        .set({ disabled: false, securityRole: null })
        .where(eq(s.employees.id, ids["panel-user"]!));
      await request(app)
        .get(`/api/interviews/${ids.interview}/job-summary`)
        .set("x-user", "panel-user")
        .expect(403);
      await database
        .update(s.employees)
        .set({ securityRole: "user" })
        .where(eq(s.employees.id, ids["panel-user"]!));
      await request(app)
        .get(`/api/interviews/${ids.interview}/job-summary`)
        .set("x-user", "panel-user")
        .expect(200);
      await database
        .delete(s.interviewPanelMembers)
        .where(
          and(
            eq(s.interviewPanelMembers.interviewId, ids.interview!),
            eq(s.interviewPanelMembers.employeeId, ids["panel-user"]!)
          )
        );
      await request(app)
        .get(`/api/interviews/${ids.interview}/job-summary`)
        .set("x-user", "panel-user")
        .expect(404);
    });

    it("rejects caller-selected cross-RAR IDs before touching real SQL", async () => {
      queries.length = 0;

      await request(app)
        .get(`/api/interviews/${ids.interview}/job-summary?rarId=${ids.rar}`)
        .set("x-user", "panel-admin")
        .expect(400);
      expect(queries).toEqual([]);
    });
  }
);
