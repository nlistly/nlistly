import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import request from "supertest";
import type { InterviewWithPanelMemberInfo, SecurityRole } from "@nlistly/shared";
import { createApp } from "../../../http/app.js";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createInterviewStore } from "../interviews.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
import { createConnectionAwareDatabase, type SnapshotDatabase } from "../../readSnapshot.js";
import * as s from "../../schema.js";

const state = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
  checkDatabase: async () => true,
}));
const explicitUrl = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!explicitUrl)("two-query interview lists on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let database: SnapshotDatabase;
  let app: ReturnType<typeof createApp>;
  const ids: Record<string, number> = {};
  const bookingIds: number[] = [];
  const queries: string[] = [];
  const insert = async (query: PromiseLike<unknown>) =>
    Number(((await query) as Array<{ id: number }>)[0].id);
  const username = (role: SecurityRole) => `batch-${role}`;

  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(explicitUrl!);
    const base = drizzle(f.pool, {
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
    state.database = database;
    for (const role of ["user", "recruiter", "manager", "admin"] as const) {
      ids[role] = await insert(
        database
          .insert(s.employees)
          .values({
            namecode: username(role),
            firstName: role === "user" ? "Ada" : "Pat",
            lastName: role === "user" ? "Alpha" : "Zulu",
            securityRole: role,
            orgUnitId: 1,
          })
          .returning()
      );
      if (role === "recruiter" || role === "manager")
        await database
          .insert(s.employeeOrgScopeGrants)
          .values({ employeeId: ids[role]!, orgUnitId: 1, includeDescendants: false })
          .returning();
    }
    const band = await insert(
      database.insert(s.payBands).values({ name: "Batch band" }).returning()
    );
    const discipline = await insert(
      database.insert(s.disciplines).values({ name: "Batch discipline" }).returning()
    );
    const competency = await insert(
      database
        .insert(s.competencies)
        .values({ name: "Batch competency", disciplineId: discipline })
        .returning()
    );
    ids.role = await insert(
      database
        .insert(s.roles)
        .values({
          name: "Batch engineer",
          title: "Engineer",
          payBandId: band,
          competencyId: competency,
        })
        .returning()
    );
    ids.location = await insert(
      database
        .insert(s.locations)
        .values({
          name: "Batch office",
          timeZone: "Australia/Adelaide",
          opensAt: "09:00:00",
          closesAt: "17:00:00",
        })
        .returning()
    );
    ids.room = await insert(
      database
        .insert(s.locationRooms)
        .values({ name: "Batch room", locationId: ids.location! })
        .returning()
    );
    const status = await insert(
      database
        .insert(s.rarStatuses)
        .values({ name: "Batch planned", stage: "start", sortOrder: 0 })
        .returning()
    );
    ids.rar = await insert(
      database
        .insert(s.rars)
        .values({
          link: "Batch requisition",
          req: "batch-req",
          roleId: ids.role!,
          locationId: ids.location!,
          statusId: status,
          quantity: 1,
          orgUnitId: 1,
          createdByEmployeeId: ids.admin!,
        })
        .returning()
    );
    ids.workflow = (
      await database.select().from(s.workflowStates).where(eq(s.workflowStates.name, "New"))
    )[0]!.id;
    ids.technical = (
      await database.select().from(s.interviewTypes).where(eq(s.interviewTypes.name, "technical"))
    )[0]!.id;
    ids.softSkills = (
      await database.select().from(s.interviewTypes).where(eq(s.interviewTypes.name, "soft-skills"))
    )[0]!.id;
    app = createApp({
      authenticate: (req, _res, next) =>
        req.logIn({ uid: String(req.body.username), authorizedByGroupSearch: true }, next),
    });
  }, 120000);
  afterAll(async () => f?.cleanup());

  async function booking(index: number) {
    const profile = await insert(
      database
        .insert(s.applicantProfiles)
        .values({ firstName: "Fictional", lastName: `Applicant ${index}` })
        .returning()
    );
    const application = await insert(
      database
        .insert(s.rarApplicants)
        .values({ rarId: ids.rar!, applicantProfileId: profile, workflowStateId: ids.workflow! })
        .returning()
    );
    const interview = await insert(
      database
        .insert(s.interviews)
        .values({
          rarApplicantId: application,
          interviewTypeId: index % 2 ? ids.softSkills! : ids.technical!,
          roomId: ids.room!,
          scheduledAt: new Date(Date.UTC(2026, 11, 1, 0, 25 - index)),
          durationMinutes: 60,
        })
        .returning()
    );
    await database
      .insert(s.interviewPanelMembers)
      .values([
        {
          interviewId: interview,
          employeeId: ids.recruiter!,
          finalSummary: "PRIVATE_RECRUITER_DRAFT",
        },
        { interviewId: interview, employeeId: ids.user!, finalSummary: "PRIVATE_USER_DRAFT" },
      ])
      .returning();
    bookingIds.push(interview);
  }

  it("keeps all three readers at two SELECTs as the schedule grows and retains SQL ordering", async () => {
    const organisation = createOrganisationStore(database);
    const store = createInterviewStore(database);
    for (const size of [1, 25]) {
      while (bookingIds.length < size) await booking(bookingIds.length);
      await organisation.readSnapshot(username("recruiter"), async () => {
        for (const [read, enriched] of [
          [() => store.listAll(), true],
          [() => store.listByPanelMember(ids.recruiter!), true],
          [() => store.listByRar(ids.rar!), false],
        ] as const) {
          queries.length = 0;
          const rows = await read();
          expect(queries.filter((query) => /^select\b/i.test(query))).toHaveLength(2);
          if (enriched) expect(rows.map((row) => row.id)).toEqual([...bookingIds].reverse());
          else expect(rows.map((row) => row.id).sort((a, b) => a - b)).toEqual(bookingIds);
          expect(rows[0]!.panelMembers.map((member) => member.id)).toEqual([
            ids.user,
            ids.recruiter,
          ]);
          expect(rows[0]!.panelMembers.map((member) => member.finalSummary)).toEqual([
            null,
            "PRIVATE_RECRUITER_DRAFT",
          ]);
          expect(rows[0]!).toMatchObject({
            ...(enriched
              ? {
                  applicantFirstName: "Fictional",
                  applicantLastName: `Applicant ${size - 1}`,
                  rarId: ids.rar,
                  rarReq: "batch-req",
                  roleName: "Batch engineer",
                }
              : {
                  applicantFirstName: null,
                  applicantLastName: null,
                  rarId: 0,
                  rarReq: null,
                  roleName: null,
                }),
            locationId: ids.location,
            locationName: "Batch office",
            roomName: "Batch room",
            publishedCount: 0,
            isComplete: false,
          });
          expect(new Set(rows.map((row) => row.interviewType))).toEqual(
            new Set(size === 1 ? ["technical"] : ["technical", "soft-skills"])
          );
        }
      });
    }
  });

  it.each(["user", "recruiter", "manager", "admin"] as const)(
    "preserves %s list redaction and panel-only detail access through HTTP",
    async (role) => {
      while (bookingIds.length < 25) await booking(bookingIds.length);
      const agent = request.agent(app);
      await agent
        .post("/api/auth/login")
        .send({ username: username(role), password: "synthetic" })
        .expect(200);
      const list = await agent.get("/api/interviews").expect(200);
      expect((list.body as InterviewWithPanelMemberInfo[]).map((row) => row.id)).toEqual(
        bookingIds
      );
      expect(list.text).not.toContain("PRIVATE_");
      const board = await agent
        .get(`/api/rars/${ids.rar}/interviews`)
        .expect(role === "user" ? 403 : 200);
      if (role !== "user") {
        expect(board.body).toHaveLength(bookingIds.length);
        expect(board.text).not.toContain("PRIVATE_");
        expect(board.body[0]).toMatchObject({
          applicantFirstName: null,
          applicantLastName: null,
          rarId: 0,
          rarReq: null,
          roleName: null,
        });
      }
      if (role === "user" || role === "recruiter") {
        const detail = await agent.get(`/api/interviews/${bookingIds[0]}`).expect(200);
        const own = role === "user" ? "PRIVATE_USER_DRAFT" : "PRIVATE_RECRUITER_DRAFT";
        const other = role === "user" ? "PRIVATE_RECRUITER_DRAFT" : "PRIVATE_USER_DRAFT";
        expect(detail.text).toContain(own);
        expect(detail.text).not.toContain(other);
      } else {
        await agent.get(`/api/interviews/${bookingIds[0]}`).expect(404);
      }
    }
  );

  it("keeps RAR publication counts and empty panels separate in the shared batch", async () => {
    while (bookingIds.length < 3) await booking(bookingIds.length);
    await database
      .update(s.interviewPanelMembers)
      .set({ published: true })
      .where(eq(s.interviewPanelMembers.interviewId, bookingIds[0]!));
    await database
      .delete(s.interviewPanelMembers)
      .where(eq(s.interviewPanelMembers.interviewId, bookingIds[2]!));
    await createOrganisationStore(database).readSnapshot(username("admin"), async () => {
      const rows = (await createInterviewStore(database).listByRar(
        ids.rar!
      )) as InterviewWithPanelMemberInfo[];
      const complete = rows.find((row) => row.id === bookingIds[0])!;
      const inProgress = rows.find((row) => row.id === bookingIds[1])!;
      const empty = rows.find((row) => row.id === bookingIds[2])!;
      expect(complete).toMatchObject({ publishedCount: 2, isComplete: true });
      expect(complete.panelMembers.map((member) => member.finalSummary)).toEqual([
        "PRIVATE_USER_DRAFT",
        "PRIVATE_RECRUITER_DRAFT",
      ]);
      expect(inProgress).toMatchObject({ publishedCount: 0, isComplete: false });
      expect(inProgress.panelMembers.map((member) => member.finalSummary)).toEqual([null, null]);
      expect(empty).toMatchObject({
        panelMembers: [],
        panelMemberNames: "",
        publishedCount: 0,
        isComplete: false,
      });
    });
  });
});
