import request from "supertest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rolePermissions } from "@nlistly/shared";
import type { RequestHandler } from "express";
import { createApp } from "../../../http/app.js";
import type { DataTransferStore } from "../../../db/transfer/dataTransfer.js";
import type { EmployeeStore } from "../../../db/people/employees.js";
import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const originalRecruiter = [...rolePermissions.recruiter];
const originalAdmin = [...rolePermissions.admin];
beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development");
});
afterEach(() => {
  rolePermissions.recruiter = [...originalRecruiter];
  rolePermissions.admin = [...originalAdmin];
  vi.unstubAllEnvs();
});
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "fixture", authorizedByGroupSearch: true }, (error) => next(error ?? undefined));
async function client(role: "recruiter" | "admin", store: DataTransferStore) {
  const agent = request.agent(
    createApp({
      authenticate,
      roleLookup: async () => role,
      dataTransferStore: store,
      employeeStore: {
        findByNamecode: async () => ({
          id: 4,
          firstName: "Fixture",
          lastName: "Actor",
          securityRole: role,
        }),
      } as unknown as EmployeeStore,
      organisationStore: delegatedSdgScopeFixture(4),
    })
  );
  await agent
    .post("/api/auth/login")
    .send({ username: "fixture", password: "synthetic-only" })
    .expect(200);
  return agent;
}
it("uses the independent Workday permission, not requisition management, on import tools", async () => {
  rolePermissions.recruiter = originalRecruiter.filter((permission) => permission !== "manage:rar");
  const agent = await client("recruiter", {} as DataTransferStore);
  await agent.get("/api/data-transfer/workday/template").expect(200);
  await agent.get("/api/rars").expect(403);
  rolePermissions.recruiter = originalRecruiter.filter(
    (permission) => permission !== "import:workday"
  );
  await agent.get("/api/data-transfer/workday/template").expect(403);
});
it("uses the independent backup permission, not settings management, on the sensitive export route", async () => {
  rolePermissions.admin = originalAdmin.filter((permission) => permission !== "manage:settings");
  const exportSensitive = vi.fn<DataTransferStore["exportSensitive"]>(async (actor) => ({
    datasets: [],
    manifest: [],
    actor,
    generatedAt: "2026-11-18T00:00:00.000Z",
    auditId: 42,
  }));
  const agent = await client("admin", { exportSensitive } as unknown as DataTransferStore);
  await agent.get("/api/data-transfer/export").expect(200);
  expect(exportSensitive).toHaveBeenCalledWith("fixture");
  rolePermissions.admin = originalAdmin.filter((permission) => permission !== "export:data");
  await agent.get("/api/data-transfer/export").expect(403);
  expect(exportSensitive).toHaveBeenCalledTimes(1);
});
