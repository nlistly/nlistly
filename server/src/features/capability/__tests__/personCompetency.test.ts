import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
import request from "supertest";
import type { RequestHandler } from "express";
import { describe, expect, it, vi } from "vitest";
import type { EmployeeInput, SecurityRole } from "@nlistly/shared";
import { createApp } from "../../../http/app.js";
import type { EmployeeStore } from "../../../db/people/employees.js";

const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "employees-manager", authorizedByGroupSearch: true }, (error) =>
    next(error ?? undefined)
  );
const base = {
  firstName: "Ada",
  lastName: "Lovelace",
  namecode: null,
  teamId: null,
  roleId: null,
  locationId: null,
};
async function setup(role: SecurityRole = "manager", targetRole: SecurityRole | null = null) {
  const records: Array<
    EmployeeInput & { id: number; securityRole: SecurityRole | null; competencyId: number | null }
  > = [];
  const create = vi.fn(async (input: EmployeeInput) => {
    const record = {
      ...input,
      id: records.length + 1,
      securityRole: targetRole,
      competencyId: null,
    };
    records.push(record);
    return record;
  });
  const update = vi.fn(async (id: number, input: EmployeeInput) => {
    const record = records.find((r) => r.id === id);
    if (!record) return undefined;
    Object.assign(record, input);
    return record;
  });
  const client = request.agent(
    createApp({
      organisationStore: delegatedSdgScopeFixture(),
      authenticate,
      roleLookup: async () => role,
      employeeStore: {
        create,
        update,
        list: async () => records,
        findByNamecode: async () => undefined,
        findById: async (id: number) => records.find((r) => r.id === id),
      } as unknown as EmployeeStore,
    })
  );
  await client
    .post("/api/auth/login")
    .send({ username: "employees-manager", password: "test" })
    .expect(200);
  return { client, records, create, update };
}
describe("award-managed employee primary", () => {
  it("rejects direct primary writes through employee CRUD", async () => {
    for (const role of ["manager", "admin"] as const) {
      const { client, create, update } = await setup(role);
      for (const competencyId of [null, 7, 0, -1, 1.5, "7", "", false, {}, []]) {
        for (const method of ["post", "patch"] as const) {
          const path = method === "post" ? "/api/employees" : "/api/employees/1";
          await client[method](path)
            .send({ ...base, competencyId })
            .expect(400)
            .expect(({ body }) => expect(body.code).toBe("primary_managed_by_awards"));
        }
      }
      expect(create).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    }
  });
  it("preserves the read-only primary during ordinary name and team edits", async () => {
    const { client, records } = await setup();
    await client
      .post("/api/employees")
      .send(base)
      .expect(201)
      .expect(({ body }) => expect(body.competencyId).toBeNull());
    records[0]!.competencyId = 7;
    await client
      .patch("/api/employees/1")
      .send({ ...base, firstName: "Augusta" })
      .expect(200)
      .expect(({ body }) => expect(body.competencyId).toBe(7));
  });
  it.each(["user", "recruiter"] as const)(
    "does not give %s employees-management authority",
    async (role) => {
      const { client, create, update } = await setup(role);
      await client.post("/api/employees").send(base).expect(403);
      await client.patch("/api/employees/1").send(base).expect(403);
      expect(create).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    }
  );
  it("keeps the existing manager bound on privileged employee records", async () => {
    const { client, update } = await setup("manager", "admin");
    await client.post("/api/employees").send(base).expect(201);
    await client.patch("/api/employees/1").send(base).expect(403);
    expect(update).not.toHaveBeenCalled();
  });
});
