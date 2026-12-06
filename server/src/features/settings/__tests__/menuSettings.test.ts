import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
import request from "supertest";
import type { RequestHandler } from "express";
import { describe, expect, it, vi } from "vitest";
import {
  defaultMenuSettings,
  hasPermission,
  visibleMenu,
  type SecurityRole,
} from "@nlistly/shared";
import { createApp } from "../../../http/app.js";
import type { EmployeeStore } from "../../../db/people/employees.js";
vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "menu-author", authorizedByGroupSearch: true }, (error) =>
    next(error ?? undefined)
  );
async function client(role: SecurityRole | null) {
  let current = defaultMenuSettings();
  const store = {
    get: vi.fn(async () => structuredClone(current)),
    resetContext: vi.fn(async () => ({ version: current.version })),
    reset: vi.fn(async (version: number) => {
      if (version !== current.version) return { status: "stale" as const };
      current = { ...defaultMenuSettings(), version: version + 1 };
      return { status: "updated" as const, settings: structuredClone(current) };
    }),
    update: vi.fn(async (input: typeof current) => {
      if (input.version !== current.version) return { status: "stale" as const };
      current = { ...structuredClone(input), version: input.version + 1 };
      return { status: "updated" as const, settings: current };
    }),
  };
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate,
    roleLookup: async () => role,
    menuSettingsStore: store,
    employeeStore: { findByNamecode: async () => undefined } as unknown as EmployeeStore,
  });
  const agent = request.agent(app);
  await agent
    .post("/api/auth/login")
    .send({ username: "menu-author", password: "fixture" })
    .expect(200);
  return { app, agent, store };
}
describe("menu configuration HTTP boundary", () => {
  it.each([
    ["user", false, false],
    ["recruiter", false, false],
    ["induction", true, false],
    ["manager", true, false],
    ["admin", true, true],
  ] as const)("gates both induction destinations for %s", (role, manage, settings) => {
    const pages = visibleMenu(
      defaultMenuSettings(),
      ({ permission }) => !permission || hasPermission(role, permission)
    );
    expect(pages.find(({ id }) => id === "induction")?.to).toBe(manage ? "/induction" : undefined);
    expect(
      pages
        .find(({ id }) => id === "group-settings")
        ?.children.find(({ id }) => id === "induction-settings")?.to
    ).toBe(settings ? "/admin/induction" : undefined);
  });
  it("saves and reads the shared layout with stale-save protection", async () => {
    const { agent } = await client("admin");
    const input = defaultMenuSettings();
    input.nodes.find((n) => n.id === "home")!.enabled = false;
    Object.assign(
      input.nodes.find((n) => n.kind === "group")!,
      { icon: "mdi-star-outline", expanded: true }
    );
    await agent
      .put("/api/admin/menu")
      .send(input)
      .expect(200, { ...input, version: 2 });
    await agent.get("/api/navigation").expect(200, { ...input, version: 2 });
    await agent.put("/api/admin/menu").send(input).expect(409);
  });
  it.each([{ icon: "mdi-not-an-installed-icon" }, { expanded: "yes" }])(
    "rejects invalid group presentation before persistence: %j",
    async (invalid) => {
      const { agent, store } = await client("admin");
      const input = defaultMenuSettings();
      Object.assign(
        input.nodes.find((n) => n.kind === "group")!,
        invalid
      );
      await agent.put("/api/admin/menu").send(input).expect(400);
      expect(store.update).not.toHaveBeenCalled();
    }
  );
  it.each(["user", "recruiter", "induction", "manager", null] as const)(
    "denies writes by %s without touching persistence",
    async (role) => {
      const { agent, store } = await client(role);
      await agent.put("/api/admin/menu").send(defaultMenuSettings()).expect(403);
      expect(store.update).not.toHaveBeenCalled();
      await agent.get("/api/navigation").expect(role === null ? 403 : 200);
    }
  );
  it("requires a session and rejects unknown destinations before writing", async () => {
    const { app, agent, store } = await client("admin");
    await request(app).get("/api/navigation").expect(401);
    await request(app).put("/api/admin/menu").send(defaultMenuSettings()).expect(401);
    const input = defaultMenuSettings();
    input.nodes.push({ id: "logout", kind: "page", parentId: null, enabled: false });
    await agent.put("/api/admin/menu").send(input).expect(400);
    expect(store.update).not.toHaveBeenCalled();
  });
});
