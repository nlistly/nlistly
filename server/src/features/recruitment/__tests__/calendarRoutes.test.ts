import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { RequestHandler } from "express";
import type { SecurityRole } from "@nlistly/shared";
import { createApp } from "../../../http/app.js";
import type { EmployeeStore } from "../../../db/people/employees.js";
import type { InterviewStore } from "../../../db/recruitment/interviews.js";
import type { InterviewCalendarStore } from "../../../db/recruitment/interviewCalendar.js";
vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "alex", authorizedByGroupSearch: true }, (err) => next(err ?? undefined));
async function setup(role: SecurityRole | null, onPanel = false) {
  // Inject a legacy writer to prove a stale caller cannot reach it through HTTP.
  const calendar: InterviewCalendarStore & {
    setWorkEmail: (username: string, email: string | null) => Promise<{ email: string | null }>;
  } = {
    get: vi.fn<InterviewCalendarStore["get"]>(async () => ({
      id: 12,
      scheduledAt: "2026-12-02T00:00:00Z",
      durationMinutes: 60,
      revision: 0,
      applicantName: "Taylor Applicant",
      roleName: "Engineer",
      interviewType: "technical",
      roomName: "A",
      locationName: "Adelaide",
      req: "REQ-1",
      rarId: 1,
      panel: [{ employeeId: 4, name: "Alex Staff", email: "alex@example.test" }],
    })),
    workEmail: vi.fn(async () => ({ email: null })),
    setWorkEmail: vi.fn(async (_username, email) => ({ email })),
  };
  const interview = {
    panelMemberIdFor: vi.fn(async () => (onPanel ? 7 : undefined)),
  } as unknown as InterviewStore;
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate,
    roleLookup: async () => role,
    interviewCalendarStore: calendar,
    interviewStore: interview,
    employeeStore: {
      findByNamecode: async () => ({
        id: 4,
        firstName: "Alex",
        lastName: "Staff",
        securityRole: role,
      }),
    } as unknown as EmployeeStore,
  });
  const agent = request.agent(app);
  await agent.post("/api/auth/login").send({ username: "alex", password: "fixture" }).expect(200);
  return { app, agent, calendar };
}
describe("calendar-only metadata and contact endpoints", () => {
  it.each(["recruiter", "manager", "admin"] as const)(
    "allows a %s to export scheduling metadata, not private interview details",
    async (role) => {
      const { agent, calendar } = await setup(role);
      const result = await agent.get("/api/interviews/12/calendar").expect(200);
      expect(result.headers["cache-control"]).toBe("no-store");
      expect(result.body.panel[0].email).toBe("alex@example.test");
      expect(calendar.get).toHaveBeenCalledWith(12, "alex");
    }
  );
  it("allows the assigned ordinary panel member and hides another interview", async () => {
    const own = await setup("user", true);
    await own.agent.get("/api/interviews/12/calendar").expect(200);
    const other = await setup("user", false);
    await other.agent.get("/api/interviews/12/calendar").expect(404);
    expect(other.calendar.get).not.toHaveBeenCalled();
  });
  it("denies signed-out and roleless reads before accessing metadata", async () => {
    const { app, agent, calendar } = await setup(null, true);
    await request(app).get("/api/interviews/12/calendar").expect(401);
    await agent.get("/api/interviews/12/calendar").expect(403);
    expect(calendar.get).not.toHaveBeenCalled();
  });
  it("validates IDs and handles a missing saved booking", async () => {
    const { agent, calendar } = await setup("recruiter");
    for (const id of ["12garbage", "012", "1e1", "0x0c", "12.0", "+12"])
      await agent.get(`/api/interviews/${id}/calendar`).expect(400);
    vi.mocked(calendar.get).mockResolvedValue(undefined);
    await agent.get("/api/interviews/999/calendar").expect(404);
  });

  it.each(["user", "recruiter", "manager", "admin", null] as const)(
    "retires self-service email writes for %s without reaching the legacy writer",
    async (role) => {
      const { agent, calendar } = await setup(role);
      for (const email of ["alex@example.test", null]) {
        await agent.put("/api/me/work-email").send({ email }).expect(404);
      }
      expect(calendar.setWorkEmail).not.toHaveBeenCalled();
      expect(calendar.workEmail).not.toHaveBeenCalled();
    }
  );
  it("retains the existing self-only read without granting email write access", async () => {
    const { agent, calendar } = await setup("user");
    await agent.get("/api/me/work-email").expect(200, { email: null });
    expect(calendar.workEmail).toHaveBeenCalledWith("alex");
  });
});
