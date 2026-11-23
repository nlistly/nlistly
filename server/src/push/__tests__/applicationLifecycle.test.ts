import type { RequestHandler } from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../http/app.js";
import { BoundedSessionStore } from "../../auth/sessionStore.js";
import type { EmployeeStore } from "../../db/people/employees.js";
import type { EmailDatabase } from "../../notifications/store.js";
import { delegatedSdgScopeFixture } from "../../__tests__/fixtures/organisationScope.js";
import { createPushApplication } from "../application.js";
import { createPushSessions } from "../sessions.js";

vi.mock("dotenv", () => ({ default: { config: () => ({}) }, config: () => ({}) }));
vi.mock("../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const stores: BoundedSessionStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  vi.restoreAllMocks();
});
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "user", authorizedByGroupSearch: true }, (error) => next(error ?? undefined));
const employeeStore = {
  findByNamecode: async () => ({
    id: 1,
    namecode: "user",
    firstName: "Synthetic",
    lastName: "User",
    securityRole: null,
  }),
} as unknown as EmployeeStore;

async function setup(database?: EmailDatabase) {
  const sessionStore = new BoundedSessionStore();
  stores.push(sessionStore);
  const get = vi.spyOn(sessionStore, "get");
  const sessions = createPushSessions(sessionStore);
  const forget = vi.spyOn(sessions, "forget");
  const push = database
    ? createPushApplication({
        config: { enabled: false },
        database,
        sessions,
        domain: { readTasks: async () => [], revalidate: async () => null },
      })
    : undefined;
  const app = createApp({
    sessionStore,
    authenticate,
    employeeStore,
    roleLookup: async () => null,
    organisationStore: delegatedSdgScopeFixture(),
    push,
  });
  const login = await request(app)
    .post("/api/auth/login")
    .send({ username: "user", password: "fixture" })
    .expect(200);
  const cookie = (login.headers["set-cookie"] as unknown as string[])
    .map((part) => part.split(";")[0])
    .join("; ");
  await request(app).get("/api/auth/me").set("Cookie", cookie).expect(200);
  const originalSessionId = get.mock.calls.at(-1)![0];
  const binding = await sessions.binding(originalSessionId);
  expect(await sessions.isActive(binding.hash)).toBe(true);
  return { app, push, cookie, originalSessionId, sessions, forget, binding };
}

describe("local logout custody independent of best-effort push SQL", () => {
  it("destroys a roleless login even while cleanup never settles, without making stop await that cleanup", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let began!: () => void;
    const entered = new Promise<void>((resolve) => {
      began = resolve;
    });
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const database: EmailDatabase = {
      query,
      async transaction(work) {
        began();
        await gate;
        return work({ query });
      },
    };
    const { app, push, cookie, originalSessionId, sessions, forget, binding } =
      await setup(database);
    const logout = request(app)
      .post("/api/auth/logout")
      .set("Cookie", cookie)
      .timeout(1000)
      .then((response) => response);
    try {
      await entered;
      expect(forget).toHaveBeenCalledExactlyOnceWith(originalSessionId);
      expect(await sessions.isActive(binding.hash)).toBe(false);
      expect((await logout).status).toBe(204);
      await request(app).get("/api/auth/me").set("Cookie", cookie).expect(401);
      expect(query).not.toHaveBeenCalled();
      await push!.stop();
    } finally {
      release();
      await logout;
      await vi.waitFor(() =>
        expect(query).toHaveBeenCalledWith("DELETE FROM push_subscriptions WHERE session_hash=$1", [
          binding.hash,
        ])
      );
    }
    expect(await sessions.isActive(binding.hash)).toBe(false);
  });

  it.each([false, true])(
    "handles a rejected cleanup without secrets or unhandled rejections (throwing logger=$0)",
    async (throwingLogger) => {
      const warning = vi.spyOn(console, "warn").mockImplementation(() => {
        if (throwingLogger) throw new Error("Fixture diagnostic failure");
      });
      const database: EmailDatabase = {
        query: async () => {
          throw new Error("Unexpected query outside cleanup");
        },
        transaction: async () => {
          throw new Error("SYNTHETIC_PRIVATE_SQL_ENDPOINT_DETAILS");
        },
      };
      const { app, push, cookie, originalSessionId, sessions, forget, binding } =
        await setup(database);
      await request(app).post("/api/auth/logout").set("Cookie", cookie).expect(204);
      await request(app).get("/api/auth/me").set("Cookie", cookie).expect(401);
      expect(forget).toHaveBeenCalledExactlyOnceWith(originalSessionId);
      expect(await sessions.isActive(binding.hash)).toBe(false);
      expect(warning.mock.calls).toEqual([
        [
          "Desktop notification cleanup failed; the signed-out session cannot receive notifications.",
        ],
      ]);
      await push!.stop();
    }
  );

  it("keeps ordinary logout usable with no push application or cleanup database", async () => {
    const { app, cookie } = await setup();
    await request(app).post("/api/auth/logout").set("Cookie", cookie).expect(204);
    await request(app).get("/api/auth/me").set("Cookie", cookie).expect(401);
  });
});
