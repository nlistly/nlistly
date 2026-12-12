import request from "supertest";
import type { RequestHandler } from "express";
import type { SecurityRole } from "@nlistly/shared";
import { afterEach, expect, it, vi } from "vitest";
import { createApp } from "../../../http/app.js";
import type { EmployeeStore } from "../../../db/people/employees.js";
import type { TeamStore } from "../../../db/organisation/teams.js";
import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
afterEach(() => vi.unstubAllEnvs());
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "fixture", authorizedByGroupSearch: true }, (error) => next(error ?? undefined));
it.each(["user", "recruiter", "manager", "admin"] as SecurityRole[])(
  "integrates the dedicated Teams API with ordinary authenticated %s sessions",
  async (role) => {
    vi.stubEnv("NODE_ENV", "development");
    const row = {
      id: 2,
      name: "Other department team",
      orgUnitId: 9,
      orgUnitName: "Other department",
      canManage: false,
    };
    const list = vi.fn<TeamStore["list"]>(async () => ({ teams: [row], departments: [] }));
    const members = vi.fn<TeamStore["members"]>(async () => [
      { id: 5, firstName: "Maya", lastName: "Ellis", title: "Engineer" },
    ]);
    const create = vi.fn<TeamStore["create"]>(async () => ({ ...row, canManage: true }));
    const update = vi.fn<TeamStore["update"]>(async () => ({ ...row, canManage: true }));
    const remove = vi.fn<TeamStore["remove"]>(async () => true);
    const app = createApp({
      authenticate,
      roleLookup: async () => role,
      employeeStore: {
        findByNamecode: async () => ({
          id: 4,
          firstName: "Fixture",
          lastName: "Actor",
          securityRole: role,
        }),
      } as unknown as EmployeeStore,
      organisationStore: delegatedSdgScopeFixture(4),
      teamStore: { list, members, create, update, remove },
    });
    await request(app).get("/api/teams").expect(401);
    await request(app).get("/api/teams/2/members").expect(401);
    const agent = request.agent(app);
    await agent
      .post("/api/auth/login")
      .send({ username: "fixture", password: "synthetic-only" })
      .expect(200);
    const response = await agent.get("/api/teams").expect(200);
    expect(response.body).toEqual({ teams: [row], departments: [] });
    expect(list).toHaveBeenCalledWith("fixture");
    await agent
      .get("/api/teams/2/members")
      .expect(200, [{ id: 5, firstName: "Maya", lastName: "Ellis", title: "Engineer" }]);
    expect(members).toHaveBeenCalledExactlyOnceWith(2, "fixture");
    const canWrite = role === "manager" || role === "admin";
    await agent
      .post("/api/teams")
      .send({ name: "Scoped write", orgUnitId: 1 })
      .expect(canWrite ? 201 : 403);
    await agent
      .patch("/api/teams/2")
      .send({ name: "Scoped write", orgUnitId: 1 })
      .expect(canWrite ? 200 : 403);
    await agent.delete("/api/teams/2").expect(canWrite ? 204 : 403);
    expect(create).toHaveBeenCalledTimes(canWrite ? 1 : 0);
    expect(update).toHaveBeenCalledTimes(canWrite ? 1 : 0);
    expect(remove).toHaveBeenCalledTimes(canWrite ? 1 : 0);
  }
);
