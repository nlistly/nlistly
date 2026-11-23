import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { RequestHandler } from "express";
import type { InterviewWithPanelMemberInfo, SecurityRole } from "@nlistly/shared";
import { createApp } from "../../../http/app.js";
import type { EmployeeStore } from "../../../db/people/employees.js";
import type { InterviewStore } from "../../../db/recruitment/interviews.js";
vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const booking: InterviewWithPanelMemberInfo = {
  id: 12,
  rarApplicantId: 3,
  interviewType: "technical",
  scheduledAt: "2026-12-02T00:00:00Z",
  durationMinutes: 60,
  locationId: 1,
  locationName: "Office",
  roomId: 1,
  roomName: "Room",
  applicantFirstName: "Taylor",
  applicantLastName: "Applicant",
  rarReq: "REQ-1",
  rarId: 1,
  roleName: "Engineer",
  panelMemberNames: "Alex, Sam",
  publishedCount: 0,
  isComplete: false,
  panelMembers: [
    {
      id: 4,
      firstName: "Alex",
      lastName: "Panel",
      namecode: "alex",
      finalSummary: "PRIVATE_ALEX_DRAFT",
      published: false,
    },
    {
      id: 5,
      firstName: "Sam",
      lastName: "Panel",
      namecode: "sam",
      finalSummary: "PRIVATE_SAM_DRAFT",
      published: false,
    },
  ],
};
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "alex", authorizedByGroupSearch: true }, (err) => next(err ?? undefined));
async function setup(role: SecurityRole, onPanel = false) {
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate,
    roleLookup: async () => role,
    interviewStore: {
      listAll: async () => [booking],
      listByPanelMember: async () => (onPanel ? [booking] : []),
      listByRar: async () => [booking],
      find: async () => booking,
    } as unknown as InterviewStore,
    employeeStore: {
      findByNamecode: async () => ({
        id: 4,
        firstName: "Alex",
        lastName: "Panel",
        securityRole: role,
      }),
    } as unknown as EmployeeStore,
  });
  const agent = request.agent(app);
  await agent.post("/api/auth/login").send({ username: "alex", password: "fixture" }).expect(200);
  return agent;
}
describe("private interview summaries", () => {
  it.each(["recruiter", "manager", "admin"] as const)(
    "does not expose summaries to %s scheduling reads",
    async (role) => {
      const agent = await setup(role);
      for (const path of [
        "/api/interviews",
        "/api/rars/1/interviews",
        "/api/applicants/3/interviews/technical",
      ]) {
        const result = await agent.get(path).expect(200);
        expect(JSON.stringify(result.body)).not.toContain("PRIVATE_");
      }
      await agent.get("/api/interviews/12").expect(404);
    }
  );
  it("shows only the caller's draft in their scoped details, never a peer's summary", async () => {
    const agent = await setup("user", true);
    const own = await agent.get("/api/interviews/12").expect(200);
    expect(JSON.stringify(own.body)).toContain("PRIVATE_ALEX_DRAFT");
    expect(JSON.stringify(own.body)).not.toContain("PRIVATE_SAM_DRAFT");
    expect(JSON.stringify((await agent.get("/api/interviews").expect(200)).body)).not.toContain(
      "PRIVATE_"
    );
  });
});
