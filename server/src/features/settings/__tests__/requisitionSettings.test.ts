import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
import request from "supertest";
import type { RequestHandler } from "express";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../../http/app.js";
import type { EmployeeStore } from "../../../db/people/employees.js";
import type { RequisitionLinkSettingsStore } from "../../../db/settings/requisitionSettings.js";
import type { SecurityRole } from "@nlistly/shared";
vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));

const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "settings-author", authorizedByGroupSearch: true }, (error) =>
    next(error ?? undefined)
  );
const initial = { rar: null, req: null, version: 1 };
function fixture() {
  let current = { ...initial } as { rar: string | null; req: string | null; version: number };
  const store: RequisitionLinkSettingsStore = {
    get: vi.fn(async () => ({ ...current })),
    update: vi.fn(async (input) => {
      if (input.version !== current.version) return { status: "stale" as const };
      current = { rar: input.rar, req: input.req, version: current.version + 1 };
      return { status: "updated" as const, settings: { ...current } };
    }),
  };
  return store;
}
async function client(role: SecurityRole | null, store = fixture()) {
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate,
    roleLookup: async () => role,
    requisitionSettingsStore: store,
    employeeStore: { findByNamecode: async () => undefined } as unknown as EmployeeStore,
  });
  const agent = request.agent(app);
  await agent
    .post("/api/auth/login")
    .send({ username: "settings-author", password: "fixture" })
    .expect(200);
  return { app, agent, store };
}

describe("administrator-owned requisition link configuration", () => {
  it("persists validated templates and reads back a versioned configuration", async () => {
    const { agent, store } = await client("admin");
    await agent.get("/api/admin/requisition-links").expect(200, initial);
    const input = {
      rar: "https://rar.example.test/details/{#RAR}",
      req: "https://req.example.test/search?id={#REQ}",
      version: 1,
    };
    await agent
      .put("/api/admin/requisition-links")
      .send(input)
      .expect(200, { ...input, version: 2 });
    expect(store.update).toHaveBeenCalledWith(input, "settings-author");
    await agent.get("/api/admin/requisition-links").expect(200, { ...input, version: 2 });
    await agent.put("/api/admin/requisition-links").send(input).expect(409);
  });
  it.each(["user", "recruiter", "manager", null] as const)(
    "refuses settings reads and writes for %s",
    async (role) => {
      const { agent, store } = await client(role);
      await agent.get("/api/admin/requisition-links").expect(403);
      await agent
        .put("/api/admin/requisition-links")
        .send({ ...initial })
        .expect(403);
      expect(store.get).not.toHaveBeenCalled();
      expect(store.update).not.toHaveBeenCalled();
    }
  );
  it("requires authentication before touching the settings", async () => {
    const { app, store } = await client("admin");
    await request(app).get("/api/admin/requisition-links").expect(401);
    await request(app).put("/api/admin/requisition-links").send(initial).expect(401);
    expect(store.get).not.toHaveBeenCalled();
  });
  it.each([
    { rar: "javascript:{#RAR}" },
    { req: "https://user:secret@example.test/{#REQ}" },
    { rar: "https://{#RAR}.example.test" },
    { version: 0 },
    { version: "1" },
    { req: 42 },
    { unexpected: true },
  ])("rejects invalid or unknown configuration fields: %j", async (invalid) => {
    const { agent, store } = await client("admin");
    await agent
      .put("/api/admin/requisition-links")
      .send({ ...initial, ...invalid })
      .expect(400);
    expect(store.update).not.toHaveBeenCalled();
  });
  it("clears a format explicitly and preserves plain-text fallback", async () => {
    const { agent } = await client("admin");
    await agent
      .put("/api/admin/requisition-links")
      .send({ rar: "  ", req: null, version: 1 })
      .expect(200, { ...initial, version: 2 });
  });
});
