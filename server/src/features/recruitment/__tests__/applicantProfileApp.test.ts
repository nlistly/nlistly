import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
import request from "supertest";
import type { RequestHandler } from "express";
import { describe, expect, it, vi } from "vitest";
import type { ApplicantProfile, SecurityRole } from "@nlistly/shared";
import { createApp } from "../../../http/app.js";
import type { ApplicantProfileStore } from "../../../db/recruitment/applicantProfiles.js";
import type { EmployeeStore } from "../../../db/people/employees.js";
const candidate: ApplicantProfile = {
  id: 11,
  firstName: "Ada",
  lastName: "Applicant",
  employeeId: null,
  employeeName: null,
  applicationCount: 0,
};
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "actor", authorizedByGroupSearch: true }, (error) => next(error ?? undefined));
function setup(role: SecurityRole | null) {
  const store = {
    list: vi.fn(async () => [candidate]),
    get: vi.fn(async () => ({ ...candidate, applications: [] })),
    create: vi.fn(async () => candidate),
    update: vi.fn(async () => candidate),
    remove: vi.fn<ApplicantProfileStore["remove"]>(async () => "removed"),
    createOrLinkEmployee: vi.fn<ApplicantProfileStore["createOrLinkEmployee"]>(async () => ({
      status: "linked",
      candidate: { ...candidate, employeeId: 42, employeeName: "Employee Name", applications: [] },
    })),
  } satisfies ApplicantProfileStore;
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate,
    roleLookup: async () => role,
    applicantProfileStore: store,
    employeeStore: { findByNamecode: async () => undefined } as unknown as EmployeeStore,
  });
  return { agent: request.agent(app), store };
}
describe("applicant API real application authorization", () => {
  it("requires a real session before every applicant endpoint", async () => {
    const { agent, store } = setup("admin");
    await agent.get("/api/applicant-profiles").expect(401);
    await agent.post("/api/applicant-profiles/11/employee").send({ employeeId: 42 }).expect(401);
    expect(store.list).not.toHaveBeenCalled();
    expect(store.createOrLinkEmployee).not.toHaveBeenCalled();
  });
  it.each([null, "user", "recruiter", "manager", "admin"] as const)(
    "gates applicant CRUD for role %s with manage:applicants",
    async (role) => {
      const { agent, store } = setup(role);
      await agent.post("/api/auth/login").send({ username: "actor", password: "test" }).expect(200);
      const allowed = role !== null && role !== "user";
      await agent.get("/api/applicant-profiles").expect(allowed ? 200 : 403);
      await agent
        .post("/api/applicant-profiles")
        .send({ firstName: "A", lastName: "B" })
        .expect(allowed ? 201 : 403);
      expect(store.create).toHaveBeenCalledTimes(allowed ? 1 : 0);
    }
  );
  it.each(["user", "recruiter", "manager", "admin"] as const)(
    "gates explicit employee linking for %s with manage:people",
    async (role) => {
      const { agent, store } = setup(role);
      await agent.post("/api/auth/login").send({ username: "actor", password: "test" }).expect(200);
      const allowed = role === "manager" || role === "admin";
      const response = await agent
        .post("/api/applicant-profiles/11/employee")
        .send({ employeeId: 42 })
        .expect(allowed ? 200 : 403);
      expect(store.createOrLinkEmployee).toHaveBeenCalledTimes(allowed ? 1 : 0);
      if (allowed)
        expect(response.body).toMatchObject({
          id: 11,
          employeeId: 42,
          employeeName: "Employee Name",
        });
    }
  );
});
