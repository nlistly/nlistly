import { delegatedSdgScopeFixture } from "../../__tests__/fixtures/organisationScope.js";
import request from "supertest";
import { inspect } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import type { RequestHandler } from "express";
import { createApp } from "../../http/app.js";
import type { EmployeeStore } from "../../db/people/employees.js";
import type { HomeActionStore } from "../../db/recruitment/homeActions.js";
import { BoundedSessionStore } from "../sessionStore.js";
vi.mock("../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
afterEach(() => vi.restoreAllMocks());
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "alex", authorizedByGroupSearch: true }, (error) => next(error ?? undefined));
const employeeStore = {
  findByNamecode: async () => ({
    id: 4,
    namecode: "alex",
    firstName: "Alex",
    lastName: "Staff",
    securityRole: null,
  }),
} as unknown as EmployeeStore;
it("rejects malformed sensitive JSON without logging request data", async () => {
  const logger = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate,
    employeeStore,
  });
  const body = '{"username":"synthetic","password":"SYNTHETIC_PASSWORD_DO_NOT_LOG",}';
  for (const path of ["/api/auth/login", "/api/me/theme"]) {
    const result = await request(app).post(path).type("json").send(body);
    expect(result.status).toBe(400);
    expect(inspect(result.body)).not.toContain("SYNTHETIC_PASSWORD_DO_NOT_LOG");
  }
  expect(inspect(logger.mock.calls)).not.toContain("SYNTHETIC_PASSWORD_DO_NOT_LOG");
});
it("preserves Capability transport error codes without logging private parser bodies", async () => {
  const logger = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate,
    employeeStore,
  });
  for (const path of ["/api/capability/scales", "/api/admin/roles/7/analytics-benchmark"]) {
    const result = await request(app)
      .post(path)
      .type("json")
      .send('{"private":"SYNTHETIC_PRIVATE_BODY",}');
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "Invalid capability input", code: "invalid_input" });
  }
  expect(inspect(logger.mock.calls)).not.toContain("SYNTHETIC_PRIVATE_BODY");
});
it("does not restore user-level home-action access to an account whose role was revoked", async () => {
  const items = vi.fn(async () => ({ items: [] }));
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate,
    employeeStore,
    roleLookup: async () => null,
    homeActionStore: { items } as unknown as HomeActionStore,
  });
  const client = request.agent(app);
  await client.post("/api/auth/login").send({ username: "alex", password: "fixture" }).expect(200);
  for (const action of ["upcoming-interviews", "publish-notes"])
    await client.get(`/api/home-actions/${action}/items`).expect(403);
  expect(items).not.toHaveBeenCalled();
});

it("denies linked users without an app role before reading recruitment data", async () => {
  const listByPanelMember = vi.fn();
  const workflowOptions = vi.fn();
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate,
    employeeStore,
    interviewStore: { listByPanelMember } as unknown as NonNullable<
      Parameters<typeof createApp>[0]
    >["interviewStore"],
    applicantStore: { workflowOptions } as unknown as NonNullable<
      Parameters<typeof createApp>[0]
    >["applicantStore"],
  });
  const client = request.agent(app);
  await client.post("/api/auth/login").send({ username: "alex", password: "fixture" }).expect(200);
  const identity = await client.get("/api/auth/me").expect(200);
  expect(identity.headers["cache-control"]).toBe("no-store");
  expect(identity.body.role).toBeNull();
  await client.get("/api/interviews").expect(403);
  await client.get("/api/workflow-options").expect(403);
  expect(listByPanelMember).not.toHaveBeenCalled();
  expect(workflowOptions).not.toHaveBeenCalled();
  await client.post("/api/auth/logout").expect(204);
  await client.get("/api/auth/me").expect(401);
});

it("checks the browser origin before handling LDAP API mutations", async () => {
  const attempt = vi.fn(authenticate);
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate: attempt,
    employeeStore,
  });
  const credentials = { username: "alex", password: "fixture" };
  for (const [header, value] of [
    ["Origin", "http://other.nlistly.test"],
    ["Origin", "null"],
    ["Sec-Fetch-Site", "cross-site"],
  ]) {
    const response = await request(app)
      .post("/API/auth/login")
      .set("Host", "nlistly.test")
      .set(header, value)
      .send(credentials)
      .expect(403);
    expect(response.headers["cache-control"]).toBe("no-store");
  }
  expect(attempt).not.toHaveBeenCalled();
  await request(app)
    .post("/api/auth/login")
    .set("Host", "nlistly.test")
    .set("Origin", "http://nlistly.test")
    .send(credentials)
    .expect(200);
  expect(attempt).toHaveBeenCalledOnce();
});

it("issues finite cookies and expires a replayed authenticated session server-side", async () => {
  let now = Date.now();
  const store = new BoundedSessionStore({ ttlMs: 100, now: () => now });
  try {
    const client = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate,
        employeeStore,
        sessionStore: store,
      })
    );
    const login = await client
      .post("/api/auth/login")
      .send({ username: "alex", password: "fixture" })
      .expect(200);
    expect(String(login.headers["set-cookie"])).toContain("Expires=");
    await client.get("/api/auth/me").expect(200);
    now += 101;
    await client.get("/api/auth/me").expect(401);
  } finally {
    store.close();
  }
});
it("bounds repeat account attempts before reaching the directory and recovers after its window", async () => {
  let now = Date.now();
  const directory = vi.fn<RequestHandler>((_req, res) => {
    res.status(401).json({ error: "Incorrect credentials" });
  });
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate: directory,
    employeeStore,
    authenticationLimits: { accountAttempts: 2, windowMs: 100, now: () => now },
  });
  for (const username of ["Alex", "alex"])
    await request(app).post("/api/auth/login").send({ username, password: "fixture" }).expect(401);
  const blocked = await request(app)
    .post("/api/auth/login")
    .send({ username: "ALEX", password: "fixture" })
    .expect(429);
  expect(blocked.headers["retry-after"]).toBeDefined();
  expect(directory).toHaveBeenCalledTimes(2);
  now += 101;
  await request(app)
    .post("/api/auth/login")
    .send({ username: "alex", password: "fixture" })
    .expect(401);
  expect(directory).toHaveBeenCalledTimes(3);
});
it("bounds username spraying by source address", async () => {
  const directory = vi.fn<RequestHandler>((_req, res) => {
    res.sendStatus(401);
  });
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate: directory,
    employeeStore,
    authenticationLimits: { ipAttempts: 2 },
  });
  for (const username of ["one", "two"])
    await request(app).post("/api/auth/login").send({ username, password: "fixture" }).expect(401);
  await request(app)
    .post("/api/auth/login")
    .send({ username: "three", password: "fixture" })
    .expect(429);
  expect(directory).toHaveBeenCalledTimes(2);
});
it("caps concurrent directory work and releases capacity after the response", async () => {
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const directory = vi.fn<RequestHandler>(async (_req, res) => {
    started();
    await gate;
    res.sendStatus(401);
  });
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate: directory,
    employeeStore,
    authenticationLimits: { maxConcurrent: 1 },
  });
  const pending = request(app)
    .post("/api/auth/login")
    .send({ username: "one", password: "fixture" })
    .then((result) => result);
  await entered;
  try {
    await request(app)
      .post("/api/auth/login")
      .send({ username: "two", password: "fixture" })
      .timeout(1000)
      .expect(429);
    expect(directory).toHaveBeenCalledTimes(1);
  } finally {
    release();
    await pending;
  }
  await request(app)
    .post("/api/auth/login")
    .send({ username: "three", password: "fixture" })
    .expect(401);
});
