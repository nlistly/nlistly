import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";

import request from "supertest";
import type { RequestHandler } from "express";
import { describe, expect, it, vi } from "vitest";
import type { Employee, SecurityRole, SpecialistAssignment } from "@nlistly/shared";
import { createApp } from "../../../http/app.js";
import type { EmployeeStore } from "../../../db/people/employees.js";

vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: req.body.username, authorizedByGroupSearch: true }, (error) =>
    next(error ?? undefined)
  );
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
    specialistAssignments: [],
    disabled: false,
    teamName: null,
    roleName: null,
    locationName: null,
    competencyId: null,
    competencyName: null,
  };
  const leadOptions = [
    { disciplineId: 5, name: "Software", leadEmployeeId: 9, leadName: "Current Lead" },
  ];
  const listDisciplineLeadOptions = vi.fn<EmployeeStore["listDisciplineLeadOptions"]>(async () =>
    structuredClone(leadOptions)
  );
  const writes = {
    update: vi.fn<EmployeeStore["update"]>(async (_id, input) => Object.assign(target, input)),
    create: vi.fn<EmployeeStore["create"]>(async (input) => ({
      ...target,
      ...input,
      securityRole: null,
    })),
    setSecurityRole: vi.fn<EmployeeStore["setSecurityRole"]>(
      async (_id, securityRole, _actor, update) => {
        target.securityRole = securityRole;
        target.specialistAssignments = securityRole
          ? (update?.specialistAssignments ?? target.specialistAssignments)
          : [];
        return { ...target };
      }
    ),
  };
  const store = {
    ...writes,
    listDisciplineLeadOptions,
    list: async () => [{ ...target }],
    findByNamecode: async (username: string) => ({
      id: username === "actor" ? 42 : 43,
      firstName: "Current",
      lastName: "Actor",
      securityRole: role,
    }),
    findById: async () => target,
  } as unknown as EmployeeStore;
  const scopeStore = {
    ...delegatedSdgScopeFixture(42),
    scopeReview: vi.fn(async (employeeId: number, username: string) => ({
      employeeId,
      grants: [],
      units: [],
      authority: { revision: 1, actorEmployeeId: username === "actor" ? 42 : 43 },
    })),
    replaceGrants: vi.fn(async () => ({ employeeId: 7, grants: [] })),
  };
  const app = createApp({
    organisationStore: scopeStore,
    authenticate,
    roleLookup: async () => role,
    employeeStore: store,
  });
  const agent = request.agent(app);
  await agent.post("/api/auth/login").send({ username: "actor", password: "fixture" }).expect(200);
  return { app, agent, writes, target, listDisciplineLeadOptions, scopeStore };
}

describe("employee email/access reorganisation preserves HTTP authority", () => {
  it("rejects unknown access keys and noncanonical employee IDs before the writer", async () => {
    const { agent, writes } = await setup("admin");
    const expected = { securityRole: "user", specialistAssignments: [] };
    const valid = { securityRole: "user", expected };
    for (const update of [
      { ...valid, departmentScope: { expected: [], selected: [] } },
      { ...valid, expected: { ...expected, securityRoles: [] } },
      {
        ...valid,
        specialistAssignments: [
          { role: "recruiter", scope: "organisation", departmentIds: [], typo: true },
        ],
      },
      { ...valid, disciplineLead: { expected: [], selected: [], typo: true } },
      {
        ...valid,
        disciplineLead: {
          expected: [{ disciplineId: 5, leadEmployeeId: 7, typo: true }],
          selected: [5],
        },
      },
    ])
      await agent.patch("/api/employees/7/security-role").send(update).expect(400);
    for (const id of ["07", "7e0", "7.0", "%2B7", "4294967296"])
      await agent.patch(`/api/employees/${id}/security-role`).send(valid).expect(400);
    expect(writes.setSecurityRole).not.toHaveBeenCalled();
  });

  it("forwards one canonical department CAS with base access and appointments", async () => {
    const { agent, writes } = await setup("admin");
    const {
      body: { review },
    } = await agent
      .get("/api/employees/7/org-scopes")
      .expect("Cache-Control", "no-store")
      .expect(200);
    const first = { orgUnitId: 1, includeDescendants: true };
    const second = { orgUnitId: 2, includeDescendants: false };
    const update = {
      securityRole: "manager",
      expected: { securityRole: "user", specialistAssignments: [] },
      specialistAssignments: [],
      disciplineLead: { expected: [{ disciplineId: 5, leadEmployeeId: 9 }], selected: [5] },
      departmentScopes: { expected: [second, first], selected: [], review },
    };
    await agent.patch("/api/employees/7/security-role").send(update).expect(200);
    expect(writes.setSecurityRole).toHaveBeenCalledExactlyOnceWith(7, "manager", "actor", {
      ...update,
      departmentScopes: { expected: [first, second], selected: [], review },
    });
  });

  it("rejects partial, unanchored and noncanonical grant commands without calling the writer", async () => {
    const { agent, writes } = await setup("admin");
    const {
      body: { review },
    } = await agent.get("/api/employees/7/org-scopes").expect(200);
    const grant = { orgUnitId: 1, includeDescendants: false };
    for (const departmentScopes of [
      null,
      [],
      { selected: [] },
      { expected: [] },
      { expected: [], selected: [] },
      { expected: [], selected: [], review: { ...review, typo: true } },
      { expected: [], selected: [], review: { ...review, revision: 0 } },
      { expected: [], selected: [], review: { ...review, binding: "bad" } },
      { expected: [], selected: [], grants: [], review },
      { expected: [grant, grant], selected: [], review },
      { expected: [], selected: [grant, grant], review },
      { expected: [{ ...grant, orgUnitId: "1junk" }], selected: [], review },
      { expected: [], selected: [{ ...grant, orgUnitId: 4294967296 }], review },
      { expected: [], selected: [{ ...grant, includeDescendants: "false" }], review },
      { expected: [], selected: [{ ...grant, employeeId: 7 }], review },
      { expected: [], selected: [{ orgUnitId: 1 }], review },
    ]) {
      await agent
        .patch("/api/employees/7/security-role")
        .send({
          securityRole: "user",
          expected: { securityRole: "user", specialistAssignments: [] },
          departmentScopes,
        })
        .expect(400);
    }
    expect(writes.setSecurityRole).not.toHaveBeenCalled();
  });

  it.each(["other-admin", "actor"])(
    "rejects a review on both write surfaces after a cookie replacement by %s",
    async (username) => {
      const { app, agent: originalDocument, writes, scopeStore } = await setup("admin");
      const path = "/api/employees/7/org-scopes";
      const {
        body: { review },
      } = await originalDocument.get(path).expect(200);
      const replacementDocument = request.agent(app);
      const login = await replacementDocument
        .post("/api/auth/login")
        .send({ username, password: "fixture" })
        .expect(200);
      expect((await replacementDocument.get(path).expect(200)).body.review.binding).not.toBe(
        review.binding
      );
      const cookie = (login.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
      const patch = {
        securityRole: "manager",
        expected: { securityRole: "user", specialistAssignments: [] },
        departmentScopes: { expected: [], selected: [], review },
      };
      // The old document still holds its review, but the browser now sends the new document's cookie.
      await request(app)
        .patch("/api/employees/7/security-role")
        .set("Cookie", cookie)
        .send(patch)
        .expect(409)
        .expect(({ body }) => {
          expect(body.code).toBe("org_scope_review_identity_conflict");
        });
      await request(app)
        .put(path)
        .set("Cookie", cookie)
        .send({ expected: [], grants: [], review })
        .expect(409);
      await originalDocument.patch("/api/employees/8/security-role").send(patch).expect(409);
      await originalDocument
        .put("/api/employees/8/org-scopes")
        .send({ expected: [], grants: [], review })
        .expect(409);
      expect(writes.setSecurityRole).not.toHaveBeenCalled();
      expect(scopeStore.replaceGrants).not.toHaveBeenCalled();
      await originalDocument.put(path).send({ expected: [], grants: [], review }).expect(200);
      await originalDocument.patch("/api/employees/7/security-role").send(patch).expect(200);
    }
  );

  it("passes a transfer bound to the displayed incumbent to the access writer", async () => {
    const { agent, writes } = await setup("admin");
    const update = {
      securityRole: "user",
      expected: { securityRole: "user", specialistAssignments: [] },
      disciplineLead: { expected: [{ disciplineId: 5, leadEmployeeId: 9 }], selected: [5] },
    };
    await agent.patch("/api/employees/7/security-role").send(update).expect(200);
    expect(writes.setSecurityRole).toHaveBeenCalledWith(
      7,
      "user",
      "actor",
      expect.objectContaining(update)
    );
  });
  it("passes a single employee's Mobility appointment CAS to the access writer", async () => {
    const { agent, writes } = await setup("admin");
    const update = {
      securityRole: "user",
      expected: { securityRole: "user", specialistAssignments: [] },
      mobilityCoordinator: { expected: [1], selected: [1, 2] },
    };
    await agent.patch("/api/employees/7/security-role").send(update).expect(200);
    expect(writes.setSecurityRole).toHaveBeenCalledWith(
      7,
      "user",
      "actor",
      expect.objectContaining(update)
    );
  });

  it.each([
    null,
    [],
    {},
    { expected: "false", selected: true },
    { expected: false, selected: true },
    { expected: [], selected: [1], employeeIds: [7] },
    { expected: [], selected: [0] },
    { expected: [1, 1], selected: [1] },
    { expected: [1], selected: ["2"] },
    { expected: [], selected: [2, 2] },
  ])("rejects malformed Mobility appointment commands", async (mobilityCoordinator) => {
    const { agent, writes } = await setup("admin");
    await agent
      .patch("/api/employees/7/security-role")
      .send({
        securityRole: "user",
        expected: { securityRole: "user", specialistAssignments: [] },
        mobilityCoordinator,
      })
      .expect(400);
    expect(writes.setSecurityRole).not.toHaveBeenCalled();
  });
  it("exposes discipline metadata only to security administrators", async () => {
    const admin = await setup("admin");
    const response = await admin.agent.get("/api/employees/discipline-lead-options").expect(200);
    expect(response.body).toEqual([
      { disciplineId: 5, name: "Software", leadEmployeeId: 9, leadName: "Current Lead" },
    ]);
    const manager = await setup("manager");
    await manager.agent.get("/api/employees/discipline-lead-options").expect(403);
    expect(manager.listDisciplineLeadOptions).not.toHaveBeenCalled();
  });
  it.each([
    { expected: [], selected: [5] },
    { expected: [{ disciplineId: 5 }], selected: [5] },
    {
      expected: [
        { disciplineId: 5, leadEmployeeId: 8 },
        { disciplineId: 5, leadEmployeeId: 9 },
      ],
      selected: [5],
    },
    { expected: [{ disciplineId: 5, leadEmployeeId: "9" }], selected: [5] },
    { expected: [{ disciplineId: 5, leadEmployeeId: null }], selected: [5, 5] },
  ])("rejects malformed discipline CAS before the access writer", async (disciplineLead) => {
    const { agent, writes } = await setup("admin");
    await agent
      .patch("/api/employees/7/security-role")
      .send({
        securityRole: "user",
        expected: { securityRole: "user", specialistAssignments: [] },
        disciplineLead,
      })
      .expect(400);
    expect(writes.setSecurityRole).not.toHaveBeenCalled();
  });

  it.each(["user", "recruiter", "manager", null] as const)(
    "refuses security-role assignment by %s before reaching the dedicated writer",
    async (role) => {
      const { agent, writes, target } = await setup(role);
      await agent
        .patch("/api/employees/7/security-role")
        .send({
          securityRole: "admin",
          expected: { securityRole: "user", specialistAssignments: [] },
        })
        .expect(403);
      expect(writes.setSecurityRole).not.toHaveBeenCalled();
      expect(target.securityRole).toBe("user");
    }
  );

  it.each(["user", "recruiter", "manager", "admin", null] as const)(
    "keeps admin-only assignment to %s on the existing endpoint",
    async (securityRole) => {
      const { agent, writes } = await setup("admin");
      const expected = { securityRole: "user", specialistAssignments: [] };
      const baseRole = securityRole === "recruiter" ? "user" : securityRole;
      const specialistAssignments: SpecialistAssignment[] | undefined =
        securityRole === "recruiter"
          ? [{ role: "recruiter", scope: "departments", departmentIds: [1] }]
          : undefined;
      const update = { securityRole: baseRole, expected, specialistAssignments };
      await agent.patch("/api/employees/7/security-role").send(update).expect(200);
      expect(writes.setSecurityRole).toHaveBeenCalledWith(7, baseRole, "actor", update);
      const refreshed = await agent.get("/api/employees").expect(200);
      expect(refreshed.body[0]).toMatchObject({
        securityRole: baseRole,
        specialistAssignments: specialistAssignments ?? [],
      });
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
      .send({
        securityRole: "admin",
        expected: { securityRole: "user", specialistAssignments: [] },
      })
      .expect(401);
    await request(app).patch("/api/employees/7").send(profile).expect(401);
    expect(writes.setSecurityRole).not.toHaveBeenCalled();
    expect(writes.update).not.toHaveBeenCalled();
  });
});
