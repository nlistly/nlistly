import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createAdminHomeReader } from "../adminHomeActions.js";
import { createHomeActionStore, type HomeActionCounters } from "../../recruitment/homeActions.js";
import { createEmployeeStore } from "../../people/employees.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
import { createApp } from "../../../http/app.js";
import {
  employees,
  userFeedback,
  capabilitySkillCategories,
  capabilitySkillItems,
  capabilitySkillRequests,
} from "../../schema.js";

vi.mock("../../index.js", () => ({ db: undefined }));
const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
const zero = async () => 0;
const counters: HomeActionCounters = {
  screenCvs: zero,
  upcoming: zero,
  publishNotes: zero,
  scheduleInterviews: zero,
  reviewResults: zero,
  finalAssessments: zero,
  offerApplicants: zero,
  offerUpdates: zero,
};

describe.skipIf(!explicit)("Administrator Home counts on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  beforeEach(async () => {
    f = await createRecruitmentPostgresFixture(explicit!);
    await f.database.insert(employees).values([
      {
        id: 1,
        firstName: "Fictional",
        lastName: "Administrator",
        namecode: "admin",
        securityRole: "admin",
        orgUnitId: 1,
      },
      {
        id: 2,
        firstName: "Fictional",
        lastName: "Employee",
        namecode: "user",
        securityRole: "user",
        orgUnitId: 1,
      },
      {
        id: 3,
        firstName: "Fictional",
        lastName: "Manager",
        namecode: "manager",
        securityRole: "manager",
        orgUnitId: 1,
      },
      {
        id: 4,
        firstName: "Fictional",
        lastName: "Recruiter",
        namecode: "recruiter",
        securityRole: "recruiter",
        orgUnitId: 1,
      },
      { id: 5, firstName: "Fictional", lastName: "Roleless", namecode: "roleless", orgUnitId: 1 },
      {
        id: 6,
        firstName: "Fictional",
        lastName: "Disabled",
        namecode: "disabled",
        securityRole: "admin",
        disabled: true,
        orgUnitId: 1,
      },
      {
        id: 7,
        firstName: "Fictional",
        lastName: "Unlinked",
        namecode: "",
        securityRole: "admin",
        orgUnitId: 1,
      },
    ]);
    await f.database.insert(userFeedback).values(
      [1, 2].map((id) => ({
        id,
        submissionId: randomUUID(),
        employeeId: 2,
        submitterName: "Private author",
        notes: "Private feedback text",
        pagePath: "/employees",
        themeName: "light",
        themeMode: "system",
        capturedAt: new Date(),
      }))
    );
    await f.database
      .insert(capabilitySkillCategories)
      .values({ id: 10, name: "Fictional category", createdByEmployeeId: 1 });
    await f.database.insert(capabilitySkillItems).values({
      id: 20,
      categoryId: 10,
      name: "Existing item",
      description: "",
      createdByEmployeeId: 1,
    });
    await f.database.insert(capabilitySkillRequests).values([
      {
        id: 100,
        employeeId: 2,
        name: "Private pending one",
        reason: "Private request text",
        state: "pending",
      },
      { id: 101, employeeId: 2, name: "Private pending two", reason: "", state: "pending" },
      {
        id: 102,
        employeeId: 2,
        name: "Already approved",
        reason: "",
        state: "approved",
        itemId: 20,
        decidedByEmployeeId: 1,
        decidedAt: new Date(),
        decisionReason: "Approved",
      },
      {
        id: 103,
        employeeId: 2,
        name: "Already rejected",
        reason: "",
        state: "rejected",
        decidedByEmployeeId: 1,
        decidedAt: new Date(),
        decisionReason: "Not needed",
      },
      {
        id: 104,
        employeeId: 2,
        name: "Merged history",
        reason: "",
        state: "superseded",
        supersededByRequestId: 101,
      },
    ]);
  }, 120000);
  afterEach(async () => {
    await f?.cleanup();
  }, 30000);

  it("counts retained feedback and pending-only requests, reflecting deletions and decisions", async () => {
    const read = createAdminHomeReader(f.database);
    expect(await read(1)).toEqual({ feedback: 2, skillRequests: 2 });
    await f.database.delete(userFeedback).where(eq(userFeedback.id, 1));
    await f.database
      .update(capabilitySkillRequests)
      .set({
        state: "approved",
        itemId: 20,
        decidedByEmployeeId: 1,
        decidedAt: new Date(),
        decisionReason: "Approved",
      })
      .where(eq(capabilitySkillRequests.id, 100));
    expect(await read(1)).toEqual({ feedback: 1, skillRequests: 1 });
    for (const id of [2, 3, 4, 5, 6, 7, 999]) expect(await read(id)).toBeNull();
    await f.database.update(employees).set({ securityRole: "manager" }).where(eq(employees.id, 1));
    expect(await read(1)).toBeNull();
  });

  it("returns only administrator count metadata through HTTP and keeps raw inbox detail endpoints separate", async () => {
    const store = createHomeActionStore(
      counters,
      () => counters,
      undefined,
      createAdminHomeReader(f.database)
    );
    const app = createApp({
      databaseCheck: async () => true,
      employeeStore: createEmployeeStore(f.database),
      organisationStore: createOrganisationStore(f.database),
      homeActionStore: store,
      authenticate: (req, _res, next) =>
        req.logIn({ uid: String(req.body.username), authorizedByGroupSearch: true }, next),
    });
    for (const role of ["admin", "user", "manager", "recruiter"]) {
      const agent = request.agent(app);
      await agent
        .post("/api/auth/login")
        .send({ username: role, password: "owned-fixture" })
        .expect(200);
      const result = await agent.get("/api/home-actions").expect(200);
      const actions = result.body.actions.filter((a: { id: string }) => a.id.startsWith("admin-"));
      expect(actions).toHaveLength(role === "admin" ? 2 : 0);
      if (role === "admin") expect(actions.map((a: { count: number }) => a.count)).toEqual([2, 2]);
      expect(JSON.stringify(result.body)).not.toMatch(
        /Private author|Private feedback|Private pending|Private request/
      );
      for (const id of ["admin-feedback", "admin-skill-requests"])
        await agent.get(`/api/home-actions/${id}/items`).expect(403);
    }
    await request(app).get("/api/home-actions").expect(401);
  });
});
