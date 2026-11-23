import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";

import request from "supertest";
import type { RequestHandler } from "express";
import { describe, expect, it, vi } from "vitest";
import type { Employee, SecurityRole } from "@nlistly/shared";
import { createApp } from "../../../http/app.js";
import type { EmployeeStore } from "../../../db/people/employees.js";

vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "actor", authorizedByGroupSearch: true }, (error) => next(error ?? undefined));
const profile = {
  firstName: "Ada",
  lastName: "Employee",
  namecode: "ada",
  email: "updated@example.test",
  teamId: null,
  roleId: null,
  locationId: null,
};

async function setup(role: SecurityRole | null, targetRole: SecurityRole | null = "user") {
  const target: Employee = {
    id: 7,
    ...profile,
    securityRole: targetRole,
    disabled: false,
    teamName: null,
    roleName: null,
    locationName: null,
    competencyId: null,
    competencyName: null,
  };
  const writes = {
    update: vi.fn<EmployeeStore["update"]>(async (_id, input) => Object.assign(target, input)),
    create: vi.fn<EmployeeStore["create"]>(async (input) => ({
      ...target,
      ...input,
      securityRole: null,
    })),
    setSecurityRole: vi.fn<EmployeeStore["setSecurityRole"]>(async (_id, securityRole) => {
      target.securityRole = securityRole;
      return { ...target };
    }),
  };
  const store = {
    ...writes,
    list: async () => [{ ...target }],
    findByNamecode: async () => ({
      id: 42,
      firstName: "Current",
      lastName: "Actor",
      securityRole: role,
    }),
    findById: async () => target,
  } as unknown as EmployeeStore;
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(42),
    authenticate,
    roleLookup: async () => role,
    employeeStore: store,
  });
  const agent = request.agent(app);
  await agent.post("/api/auth/login").send({ username: "actor", password: "fixture" }).expect(200);
  return { app, agent, writes, target };
}

describe("employee email/access reorganisation preserves HTTP authority", () => {
  it.each(["user", "recruiter", "manager", null] as const)(
    "refuses security-role assignment by %s before reaching the dedicated writer",
    async (role) => {
      const { agent, writes, target } = await setup(role);
      await agent
        .patch("/api/employees/7/security-role")
        .send({ securityRole: "admin" })
        .expect(403);
      expect(writes.setSecurityRole).not.toHaveBeenCalled();
      expect(target.securityRole).toBe("user");
    }
  );

  it.each(["user", "recruiter", "manager", "admin", null] as const)(
    "keeps admin-only assignment to %s on the existing endpoint",
    async (securityRole) => {
      const { agent, writes } = await setup("admin");
      await agent.patch("/api/employees/7/security-role").send({ securityRole }).expect(200);
      expect(writes.setSecurityRole).toHaveBeenCalledWith(7, securityRole, "actor");
      const refreshed = await agent.get("/api/employees").expect(200);
      expect(refreshed.body[0].securityRole).toBe(securityRole);
      expect(writes.update).not.toHaveBeenCalled();
    }
  );

  it.each(["admin", "manager"] as const)(
    "keeps employee-managed email edits available to %s",
    async (role) => {
      const { agent, writes } = await setup(role);
      await agent.patch("/api/employees/7").send(profile).expect(200);
      expect(writes.update).toHaveBeenCalledWith(7, profile, "actor");
      expect(writes.setSecurityRole).not.toHaveBeenCalled();
    }
  );

  it.each(["user", "recruiter", null] as const)(
    "never replaces retired self-service writes with employee email authority for %s",
    async (role) => {
      const { agent, writes } = await setup(role);
      await agent.patch("/api/employees/7").send(profile).expect(403);
      expect(writes.update).not.toHaveBeenCalled();
    }
  );

  it.each(["recruiter", "manager", "admin"] as const)(
    "preserves a manager's email-edit privilege ceiling for a %s target",
    async (targetRole) => {
      const { agent, writes } = await setup("manager", targetRole);
      await agent.patch("/api/employees/7").send(profile).expect(403);
      expect(writes.update).not.toHaveBeenCalled();
    }
  );

  it.each(["admin", "manager"] as const)(
    "preserves the own-employee email edit prohibition for %s",
    async (role) => {
      const { agent, writes } = await setup(role);
      await agent.patch("/api/employees/42").send(profile).expect(403);
      expect(writes.update).not.toHaveBeenCalled();
    }
  );

  it("does not accept access assignment in employee create/edit payloads", async () => {
    const { agent, writes } = await setup("admin");
    await agent
      .post("/api/employees")
      .send({ ...profile, securityRole: "admin" })
      .expect(400);
    await agent
      .patch("/api/employees/7")
      .send({ ...profile, securityRole: "admin" })
      .expect(400);
    expect(writes.create).not.toHaveBeenCalled();
    expect(writes.update).not.toHaveBeenCalled();
    expect(writes.setSecurityRole).not.toHaveBeenCalled();
  });

  it("keeps signed-out callers outside both employee mutation endpoints", async () => {
    const { app, writes } = await setup("admin");
    await request(app)
      .patch("/api/employees/7/security-role")
      .send({ securityRole: "admin" })
      .expect(401);
    await request(app).patch("/api/employees/7").send(profile).expect(401);
    expect(writes.setSecurityRole).not.toHaveBeenCalled();
    expect(writes.update).not.toHaveBeenCalled();
  });
});
