import request from "supertest";
import type { RequestHandler } from "express";
import { describe, expect, it, vi } from "vitest";
import type { SecurityRole } from "@nlistly/shared";
import { createApp } from "../../../http/app.js";
import { createEmployeeStore } from "../../../db/people/employees.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";

vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const profile = {
  firstName: "Ada",
  lastName: "Employee",
  namecode: "ada",
  email: "ada@example.test",
  orgUnitId: 1,
  teamId: null,
  roleId: null,
  locationId: null,
};
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "actor", authorizedByGroupSearch: true }, (error) => next(error ?? undefined));
async function setup(role: SecurityRole = "manager") {
  const f = memoryDatabase({
    organisation_control: [{ id: 1, revision: 1 }],
    org_units: [{ id: 1, name: "Department", parentId: null }],
    employee_org_scope_grants: [{ employeeId: 41, orgUnitId: 1, includeDescendants: true }],
    employees: [
      {
        ...profile,
        id: 7,
        securityRole: "user",
        disabled: false,
        lineManagerId: null,
        competencyId: null,
        roleAssignmentRevision: 1,
      },
      {
        id: 41,
        namecode: "actor",
        firstName: "Current",
        lastName: "Actor",
        securityRole: role,
        orgUnitId: 1,
        disabled: false,
        lineManagerId: null,
      },
    ],
  });
  const store = createEmployeeStore(
    f.database as unknown as Parameters<typeof createEmployeeStore>[0]
  );
  const app = createApp({
    authenticate,
    employeeStore: store,
    roleLookup: async () => role,
    organisationStore: delegatedSdgScopeFixture(41),
    databaseCheck: async () => false,
  });
  const agent = request.agent(app);
  await agent
    .post("/api/auth/login")
    .send({ username: "actor", password: "fictional" })
    .expect(200);
  return { f, agent };
}
describe("employee identity HTTP boundary using actual employee store", () => {
  it.each([
    { namecode: "other" },
    { namecode: null },
    { email: "other@example.test" },
    { email: null },
    { namecode: "  " },
  ])("returns 403 for manager identity delta %j", async (change) => {
    const { f, agent } = await setup();
    const before = structuredClone(f.rows);
    await agent
      .patch("/api/employees/7")
      .send({ ...profile, ...change })
      .expect(403);
    expect(f.rows).toEqual(before);
    expect(f.operations.filter((op) => ["insert", "update", "delete"].includes(op.kind))).toEqual(
      []
    );
  });
  it("retains validation rejection of malformed blank email rather than widening the input contract", async () => {
    const { f, agent } = await setup();
    const before = structuredClone(f.rows);
    await agent
      .patch("/api/employees/7")
      .send({ ...profile, email: "  " })
      .expect(400);
    expect(f.rows).toEqual(before);
  });
  it.each(["manager", "admin"] as const)(
    "keeps %s ordinary edits and email omission working",
    async (role) => {
      const { f, agent } = await setup(role);
      const { email: _email, ...withoutEmail } = profile;
      await agent
        .patch("/api/employees/7")
        .send({ ...withoutEmail, firstName: "Edited" })
        .expect(200);
      expect(f.rows.employees![0]).toMatchObject({ firstName: "Edited", email: profile.email });
    }
  );
  it("allows administrator changes and clearing", async () => {
    const { f, agent } = await setup("admin");
    await agent
      .patch("/api/employees/7")
      .send({ ...profile, namecode: "new", email: "new@example.test" })
      .expect(200);
    await agent
      .patch("/api/employees/7")
      .send({ ...profile, namecode: null, email: null })
      .expect(200);
    expect(f.rows.employees![0]).toMatchObject({ namecode: null, email: null });
  });
  it.each(["manager", "admin"] as const)(
    "retains %s creation with namecode and email",
    async (role) => {
      const { agent } = await setup(role);
      const response = await agent
        .post("/api/employees")
        .send({ ...profile, namecode: "new", email: "new@example.test" })
        .expect(201);
      expect(response.body).toMatchObject({ namecode: "new", email: "new@example.test" });
    }
  );
  it.each(["manager", "admin"] as const)(
    "allows %s to create an employee with a job role and no qualification or access grant",
    async (role) => {
      const { f, agent } = await setup(role);
      f.rows.roles = [{ id: 12, name: "Engineer", competencyId: 99 }];
      const created = await agent
        .post("/api/employees")
        .send({ ...profile, namecode: "new-role", roleId: 12 })
        .expect(201);
      expect(created.body).toMatchObject({ roleId: 12, namecode: "new-role" });
      expect(f.rows.employee_role_history).toMatchObject([
        { employeeId: created.body.id, roleId: 12, createdByEmployeeId: 41 },
      ]);
      expect(f.rows.audit_events).toMatchObject([
        {
          entityType: "employee",
          entityId: created.body.id,
          action: "created",
          details: { roleId: 12 },
        },
      ]);
      expect(f.rows.employee_competency_awards ?? []).toEqual([]);
      expect(f.rows.capability_assignment_exceptions ?? []).toEqual([]);
    }
  );
  it("rejects a missing initial role without any writes", async () => {
    const { f, agent } = await setup();
    const before = structuredClone(f.rows);
    await agent
      .post("/api/employees")
      .send({ ...profile, namecode: "new-role", roleId: 999 })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("role_not_found"));
    expect(f.rows).toEqual(before);
  });
  it("does not accept assignment approvals, app-access roles or primary qualifications during creation", async () => {
    const { f, agent } = await setup("admin");
    const before = structuredClone(f.rows);
    await agent
      .post("/api/employees")
      .send({ ...profile, assignmentExceptionId: 12 })
      .expect(400);
    await agent
      .post("/api/employees")
      .send({ ...profile, securityRole: "admin" })
      .expect(400);
    await agent
      .post("/api/employees")
      .send({ ...profile, competencyId: 99 })
      .expect(400);
    expect(f.rows).toEqual(before);
  });
  it.each(["user", "recruiter"] as const)(
    "does not grant %s employee-creation access through a job role",
    async (role) => {
      const { f, agent } = await setup(role);
      const before = structuredClone(f.rows);
      await agent
        .post("/api/employees")
        .send({ ...profile, namecode: "new-role", roleId: 12 })
        .expect(403);
      expect(f.rows).toEqual(before);
    }
  );
  it("keeps securityRole and competencyId outside ordinary employee payloads", async () => {
    const { agent } = await setup("admin");
    await agent
      .patch("/api/employees/7")
      .send({ ...profile, securityRole: "admin" })
      .expect(400);
    await agent
      .patch("/api/employees/7")
      .send({ ...profile, competencyId: null })
      .expect(400);
  });
});
