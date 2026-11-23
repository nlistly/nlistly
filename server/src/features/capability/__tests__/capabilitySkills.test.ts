import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import {
  capabilitySkillInputs,
  type CapabilitySkillsStore,
} from "../../../db/capability/capabilitySkills.js";
import { capabilitySkillsRoutes } from "../capabilitySkillsRoutes.js";
import { CapabilityError } from "../capabilityError.js";
import { createApp } from "../../../http/app.js";
import { createEmployeeStore } from "../../../db/people/employees.js";
import { createCapabilityAppointmentStore } from "../../../db/capability/capabilityAppointments.js";

function fixture() {
  const profile = { employeeId: 7, name: "Synthetic Person", canEdit: true, entries: [] };
  const store: CapabilitySkillsStore = {
    catalogue: vi.fn(async () => ({ categories: [], items: [] })),
    people: vi.fn(async () => [{ id: 7, name: "Synthetic Person", entries: [] }]),
    profile: vi.fn(async () => profile),
    addItem: vi.fn(async () => profile),

    removeEntry: vi.fn(async () => profile),
    requests: vi.fn(async () => []),
    requestItem: vi.fn(),
    administration: vi.fn(async () => ({ categories: [], items: [], requests: [] })),
    createCategory: vi.fn(),
    updateCategory: vi.fn(),
    createItem: vi.fn(),
    updateItem: vi.fn(),
    decideRequest: vi.fn(),
  };
  const app = express();
  app.use(express.json());
  app.use(
    "/api/capability",
    capabilitySkillsRoutes(store, () => "Session.Account")
  );
  app.use(
    (error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      if (error instanceof CapabilityError)
        res.status(error.status).json({ code: error.code, error: error.message });
      else res.status(500).json({ error: "Internal server error" });
    }
  );
  return { app, store, profile };
}

describe("skills strict inputs", () => {
  it("validates complete item commands without allowing a create to be archived or versioned", () => {
    const item = {
      categoryId: 4,
      name: " TypeScript ",
      description: " Plain text ",
      active: true,
    };
    expect(capabilitySkillInputs.item(item)).toEqual({
      ...item,
      name: "TypeScript",
      description: "Plain text",
    });
    expect(capabilitySkillInputs.item({ ...item, active: false, version: 3 }, true)).toMatchObject({
      active: false,
      version: 3,
    });
    for (const body of [
      { ...item, kind: "programming language" },
      { ...item, kind: "language" },
      { ...item, kind: "skill" },
      { ...item, kind: "interest" },
      { ...item, relationship: "skill" },
      { ...item, categoryId: null },
      { ...item, active: false },
      { ...item, version: 1 },
      { ...item, employeeId: 7 },
      { ...item, description: undefined },
      { ...item, name: "x".repeat(151) },
      { ...item, description: "x".repeat(4001) },
    ])
      expect(() => capabilitySkillInputs.item(body)).toThrow(CapabilityError);
    expect(() => capabilitySkillInputs.item(item, true)).toThrow(CapabilityError);
  });

  it("accepts only the selected decision variant for the shared catalogue", () => {
    expect(capabilitySkillInputs.decision({ version: 1, decision: "approve", itemId: 5 })).toEqual({
      version: 1,
      decision: "approve",
      decisionReason: "",
      itemId: 5,
    });
    const create = {
      version: 1,
      decision: "approve",
      itemId: null,
      categoryId: 2,
      name: "Coaching",
      description: "",
    };
    expect(capabilitySkillInputs.decision(create)).toEqual({ ...create, decisionReason: "" });
    expect(
      capabilitySkillInputs.decision({
        version: 1,
        decision: "reject",
        decisionReason: " Declined ",
      })
    ).toEqual({ version: 1, decision: "reject", decisionReason: "Declined" });
    for (const body of [
      { version: 1, decision: "reject", decisionReason: " " },
      { version: 1, decision: "reject", decisionReason: "No", itemId: 4 },
      { version: 1, decision: "approve" },
      { version: 1, decision: "superseded", decisionReason: "No" },
      { version: 1, decision: "approve", itemId: 4, categoryId: 2 },
      { ...create, kind: "skill" },
      { ...create, active: true },
      { ...create, employeeId: 7 },
      { ...create, name: "" },
      { ...create, decisionReason: "x".repeat(4001) },
    ])
      expect(() => capabilitySkillInputs.decision(body)).toThrow(CapabilityError);
  });

  it("requires complete category commands with literal booleans and optimistic versions", () => {
    expect(capabilitySkillInputs.category({ name: " Technical ", active: true })).toEqual({
      name: "Technical",
      active: true,
    });
    expect(
      capabilitySkillInputs.category({ name: "Archived", active: false, version: 3 }, true)
    ).toEqual({ name: "Archived", active: false, version: 3 });
    for (const body of [
      {},
      { name: "x" },
      { name: "x", active: false },
      { name: "x", active: "true" },
      { name: " ", active: true },
      { name: "x".repeat(151), active: true },
      { name: "x", active: true, employeeId: 99 },
      { name: "Programming languages", active: true, kind: "language" },
    ])
      expect(() => capabilitySkillInputs.category(body)).toThrow(CapabilityError);
    for (const version of [0, null, "1", 1.5])
      expect(() =>
        capabilitySkillInputs.category({ name: "x", active: true, version }, true)
      ).toThrow(CapabilityError);
  });
});

describe("mounted Capability skills routes", () => {
  it("accepts a reasonless catalogue request while retaining optional legacy reason input", async () => {
    const f = fixture();
    await request(f.app)
      .post("/api/capability/skills/requests")
      .send({ categoryId: null, name: "Rust" })
      .expect(201);
    expect(f.store.requestItem).toHaveBeenCalledWith(
      { categoryId: null, name: "Rust", reason: "" },
      "Session.Account"
    );
  });

  it("does not expose the retired employee move endpoint", async () => {
    const f = fixture();
    await request(f.app)
      .put("/api/capability/skills/me/entries/19")
      .send({ relationship: "interest" })
      .expect(404);
    expect(f.store.addItem).not.toHaveBeenCalled();
    expect(f.store.removeEntry).not.toHaveBeenCalled();
  });
  it("reaches the injected skills store through the actual authenticated app mount", async () => {
    const f = fixture();
    const scope = { actorEmployeeId: 7, isAdministrator: false, employeeIds: [7], orgUnitIds: [] };
    const app = createApp({
      capabilitySkillsStore: f.store,
      employeeStore: { ...createEmployeeStore(), findByNamecode: async () => undefined },
      roleLookup: async () => "user",
      databaseCheck: async () => true,
      organisationStore: {
        scope: async () => scope,
        readSnapshot: async (_username, run) => run(),
      },
      capabilityAppointmentStore: {
        ...createCapabilityAppointmentStore(),
        resolveActor: async () => ({
          employeeId: 7,
          username: "Session.Account",
          securityRole: "user",
        }),
      },
      authenticate: (req, _res, next) =>
        req.logIn({ uid: "Session.Account", authorizedByGroupSearch: true }, (error) =>
          next(error ?? undefined)
        ),
    });
    const agent = request.agent(app);
    await agent
      .post("/api/auth/login")
      .send({ username: "Session.Account", password: "fixture" })
      .expect(200);
    await agent
      .get("/api/capability/skills/catalogue")
      .expect("Cache-Control", "no-store")
      .expect(200, { categories: [], items: [] });
    await agent
      .put("/api/capability/skills/me/items/13")
      .set("Content-Type", "application/json")
      .send("{")
      .expect("Cache-Control", "no-store")
      .expect(400);
    expect(f.store.catalogue).toHaveBeenCalledWith("Session.Account");
    await request(app)
      .get("/api/capability/skills/catalogue")
      .expect("Cache-Control", "no-store")
      .expect(401);
  });

  it("dispatches catalogue and own profile commands with session identity and no-store", async () => {
    const f = fixture();
    await request(f.app)
      .get("/api/capability/skills/catalogue")
      .expect("Cache-Control", "no-store")
      .expect(200, { categories: [], items: [] });
    await request(f.app)
      .get("/api/capability/skills/people")
      .expect(200, [{ id: 7, name: "Synthetic Person", entries: [] }]);
    await request(f.app).get("/api/capability/skills/profiles/7").expect(200, f.profile);
    for (const relationship of ["skill", "interest"]) {
      await request(f.app)
        .put("/api/capability/skills/me/items/13")
        .send({ relationship })
        .expect("Cache-Control", "no-store")
        .expect(200, f.profile);
      expect(f.store.addItem).toHaveBeenLastCalledWith(13, { relationship }, "Session.Account");
    }
    await request(f.app).delete("/api/capability/skills/me/entries/19").expect(200, f.profile);
    expect(f.store.catalogue).toHaveBeenCalledWith("Session.Account");
    expect(f.store.profile).toHaveBeenCalledWith(7, "Session.Account");
    expect(f.store.removeEntry).toHaveBeenCalledWith(19, "Session.Account");
  });

  it("denies all retired move payloads and malformed IDs without dispatching another mutation", async () => {
    const f = fixture();
    for (const relationship of ["skill", "interest"]) {
      await request(f.app)
        .put("/api/capability/skills/me/entries/19")
        .send({ relationship })
        .expect("Cache-Control", "no-store")
        .expect(404);
    }
    for (const body of [
      {},
      { relationship: "language" },
      { relationship: "skill", itemId: 13 },
      { relationship: "interest", employeeId: 99 },
      { relationship: "skill", kind: "skill" },
    ])
      await request(f.app)
        .put("/api/capability/skills/me/entries/19")
        .send(body)
        .expect("Cache-Control", "no-store")
        .expect(404);
    for (const id of ["01", "0", "1e2", "9007199254740992"])
      await request(f.app)
        .put(`/api/capability/skills/me/entries/${id}`)
        .send({ relationship: "skill" })
        .expect(404);
    await request(f.app)
      .put("/api/capability/skills/me/entries/19?employeeId=7")
      .send({ relationship: "skill" })
      .expect(404);
    expect(f.store.addItem).not.toHaveBeenCalled();
    expect(f.store.removeEntry).not.toHaveBeenCalled();
  });

  it("dispatches request and versioned administration routes without replacing identity", async () => {
    const f = fixture();
    const submitted = { categoryId: null, name: "Synthetic", reason: "Missing" };
    const item = { categoryId: 4, name: "C++", description: "", active: true };
    const decision = { version: 1, decision: "reject", decisionReason: "Already represented" };
    await request(f.app).get("/api/capability/skills/requests").expect(200, []);
    await request(f.app).post("/api/capability/skills/requests").send(submitted).expect(201);
    await request(f.app)
      .get("/api/capability/skills/admin")
      .expect(200, { categories: [], items: [], requests: [] });
    await request(f.app)
      .post("/api/capability/skills/admin/categories")
      .send({ name: "Technical", active: true })
      .expect(201);
    await request(f.app)
      .put("/api/capability/skills/admin/categories/4")
      .send({ name: "Technical", active: false, version: 2 })
      .expect(200);
    await request(f.app).post("/api/capability/skills/admin/items").send(item).expect(201);
    await request(f.app)
      .put("/api/capability/skills/admin/items/8")
      .send({ ...item, version: 3 })
      .expect(200);
    await request(f.app)
      .post("/api/capability/skills/admin/requests/9/decision")
      .send(decision)
      .expect(200);
    expect(f.store.requestItem).toHaveBeenCalledWith(submitted, "Session.Account");
    expect(f.store.createItem).toHaveBeenCalledWith(item, "Session.Account");
    expect(f.store.updateItem).toHaveBeenCalledWith(8, { ...item, version: 3 }, "Session.Account");
    expect(f.store.decideRequest).toHaveBeenCalledWith(9, decision, "Session.Account");
  });

  it("rejects retired request kinds and private ownership fields before dispatch", async () => {
    const f = fixture();
    const body = { categoryId: null, name: "Missing skill", reason: "" };
    for (const value of [
      { ...body, kind: "skill" },
      { ...body, kind: "interest" },
      { ...body, kind: "language" },
      { ...body, relationship: "interest" },
      { ...body, employeeId: 99 },
      { ...body, supersededByRequestId: 8 },
      { ...body, state: "superseded" },
      { ...body, categoryId: undefined },
      { ...body, reason: null },
      { ...body, name: " " },
    ])
      await request(f.app)
        .post("/api/capability/skills/requests")
        .send(value)
        .expect("Cache-Control", "no-store")
        .expect(400, { code: "invalid_input", error: "Invalid capability input" });
    expect(f.store.requestItem).not.toHaveBeenCalled();
  });

  it("rejects retired catalogue kinds and caller-selected request states before administration dispatch", async () => {
    const f = fixture();
    const category = { name: "Programming languages", active: true };
    const item = { categoryId: 4, name: "C++", description: "", active: true };
    for (const kind of ["skill", "language", "interest"]) {
      await request(f.app)
        .post("/api/capability/skills/admin/categories")
        .send({ ...category, kind })
        .expect(400);
      await request(f.app)
        .put("/api/capability/skills/admin/categories/4")
        .send({ ...category, version: 1, kind })
        .expect(400);
      await request(f.app)
        .post("/api/capability/skills/admin/items")
        .send({ ...item, kind })
        .expect(400);
      await request(f.app)
        .put("/api/capability/skills/admin/items/8")
        .send({ ...item, version: 1, kind })
        .expect(400);
    }
    for (const body of [
      { version: 1, decision: "superseded", supersededByRequestId: 8 },
      { version: 1, decision: "approve", itemId: 8, kind: "skill" },
    ])
      await request(f.app)
        .post("/api/capability/skills/admin/requests/9/decision")
        .send(body)
        .expect("Cache-Control", "no-store")
        .expect(400);
    for (const method of [
      f.store.createCategory,
      f.store.updateCategory,
      f.store.createItem,
      f.store.updateItem,
      f.store.decideRequest,
    ])
      expect(method).not.toHaveBeenCalled();
  });

  it("rejects malformed literal IDs, queries and ownership spoofing before dispatch", async () => {
    const f = fixture();
    for (const id of ["01", "0", "-1", "1e2", "1.0", "9007199254740992"])
      await request(f.app)
        .get(`/api/capability/skills/profiles/${id}`)
        .expect("Cache-Control", "no-store")
        .expect(400);
    await request(f.app).get("/api/capability/skills/people?employeeId=7").expect(400);
    for (const body of [
      {},
      { employeeId: 99 },
      { relationship: "skill", employeeId: 99 },
      { relationship: "interest", kind: "interest" },
      { relationship: "language" },
      { relationship: "Skill" },
      { relationship: " skill " },
      { relationship: null },
      { relationship: true },
      { relationship: ["skill", "interest"] },
    ])
      await request(f.app)
        .put("/api/capability/skills/me/items/13")
        .send(body)
        .expect("Cache-Control", "no-store")
        .expect(400, { code: "invalid_input", error: "Invalid capability input" });
    await request(f.app)
      .delete("/api/capability/skills/me/entries/19")
      .send({ employeeId: 99 })
      .expect(400);
    expect(f.store.profile).not.toHaveBeenCalled();
    expect(f.store.addItem).not.toHaveBeenCalled();
    expect(f.store.removeEntry).not.toHaveBeenCalled();
  });

  it("preserves the safe domain envelope and no-store on private denials", async () => {
    const f = fixture();
    vi.mocked(f.store.profile).mockRejectedValue(
      new CapabilityError(404, "not_found", "Record not found")
    );
    await request(f.app)
      .get("/api/capability/skills/profiles/55")
      .expect("Cache-Control", "no-store")
      .expect(404, { code: "not_found", error: "Record not found" });
  });
});
