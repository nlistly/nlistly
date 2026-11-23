import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { RequestHandler } from "express";
import { createApp } from "../../../http/app.js";
import type { DataTransferStore } from "../../../db/transfer/dataTransfer.js";
import type { EmployeeStore } from "../../../db/people/employees.js";
import type { SecurityRole } from "@nlistly/shared";
vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "recruiter", authorizedByGroupSearch: true }, (err) => next(err ?? undefined));
const preview = {
  requisitions: 1,
  applicants: 0,
  newRequisitions: 1,
  existingRequisitions: 0,
  newApplicants: 0,
  existingApplicants: 0,
  issues: [],
};
async function setup(role: SecurityRole = "recruiter") {
  const scope = delegatedSdgScopeFixture();
  const readSnapshot = vi.fn();
  const roleLookup = vi.fn(async (): Promise<SecurityRole | null> => role);
  const store = {
    previewWorkday: vi.fn(async () => preview),
    importWorkday: vi.fn(async () => ({ status: "imported", summary: preview })),
    exportAll: vi.fn(),
    exportSensitive: vi.fn(),
  } as unknown as DataTransferStore;
  const app = createApp({
    organisationStore: {
      ...scope,
      readSnapshot: (username, action, options) => {
        readSnapshot(username);
        return scope.readSnapshot(username, action, options);
      },
    },
    authenticate,
    roleLookup,
    dataTransferStore: store,
    employeeStore: { findByNamecode: async () => undefined } as unknown as EmployeeStore,
  });
  const agent = request.agent(app);
  await agent
    .post("/api/auth/login")
    .send({ username: "recruiter", password: "fixture" })
    .expect(200);
  return { app, agent, store, readSnapshot, roleLookup };
}
describe("guided Workday HTTP contract", () => {
  it("inspects custom columns and passes validated explicit mapping through preview and import", async () => {
    const { agent, store } = await setup();
    const csv = "Ref,Given,Family\nREQ-1,Alex,Morgan";
    const inspection = await agent
      .post("/api/data-transfer/workday/inspect")
      .type("text/csv")
      .send(csv)
      .expect(200);
    expect(inspection.body.rowCount).toBe(1);
    const options = {
      mapping: { req: 0, firstName: 1, lastName: 2 },
      defaults: { role: "Engineer", location: "Adelaide" },
      excludedRows: [],
    };
    await agent.post("/api/data-transfer/workday/preview").send({ csv, options }).expect(200);
    expect(store.previewWorkday).toHaveBeenCalledWith(csv, options);
    await agent.post("/api/data-transfer/workday/import").send({ csv, options }).expect(201);
    expect(store.importWorkday).toHaveBeenCalledWith(csv, "recruiter", options);
  });
  it("supports a mapped JSON CSV above the ordinary 100 KB JSON limit", async () => {
    const { agent } = await setup();
    await agent
      .post("/api/data-transfer/workday/preview")
      .send({ csv: `Ref,Job,Office\nREQ-1,Engineer,Adelaide\n${" ".repeat(110000)}`, options: {} })
      .expect(200);
  });
  it("rejects unknown controls and unsafe mapping types before touching persistence", async () => {
    const { agent, store } = await setup();
    for (const body of [
      { csv: "x", options: { mapping: { req: "0" } } },
      { csv: "x", options: { defaults: { firstName: "Invented" } } },
      { csv: "x", force: true },
      { csv: 3 },
    ])
      await agent.post("/api/data-transfer/workday/import").send(body).expect(400);
    expect(store.importWorkday).not.toHaveBeenCalled();
  });
  it("requires authentication and recruitment authority for inspection too", async () => {
    const { app, agent } = await setup("user");
    await request(app)
      .post("/api/data-transfer/workday/inspect")
      .type("text/csv")
      .send("x")
      .expect(401);
    await agent.post("/api/data-transfer/workday/inspect").type("text/csv").send("x").expect(403);
  });

  it("rechecks Workday preview authority in the snapshot used for planning", async () => {
    const { agent, store, readSnapshot, roleLookup } = await setup();
    const csv = "Ref,Job,Office\nREQ-1,Engineer,Adelaide";
    roleLookup.mockResolvedValueOnce("recruiter").mockResolvedValueOnce("user");
    await agent.post("/api/data-transfer/workday/preview").send({ csv }).expect(403);
    expect(readSnapshot).toHaveBeenCalledWith("recruiter");
    expect(store.previewWorkday).not.toHaveBeenCalled();
    await agent.post("/api/data-transfer/workday/preview").send({ csv }).expect(200);
    expect(store.previewWorkday).toHaveBeenCalledWith(csv, {});
  });
});
