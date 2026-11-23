import { createHmac } from "node:crypto";
import request from "supertest";
import session from "express-session";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../http/app.js";

vi.mock("../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
afterEach(() => vi.unstubAllEnvs());

describe("directory-only authentication", () => {
  it("does not expose credentialless role selection even with obsolete deployment configuration", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    const app = createApp();
    for (const path of [
      "/api/auth/demo",
      "/api/auth/demo?role=admin",
      "/api/auth/demo?persona=software-lead",
    ]) {
      await request(app).get(path).expect(404);
      await request(app).post(path).send({ role: "admin" }).expect(404);
    }
    await request(app).get("/api/auth/me").expect(401);
  });

  it("never authenticates a retired signed bearer credential", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    vi.stubEnv("SESSION_SECRET", "retirement-fixture-session-secret");
    const account = {
      id: 1,
      namecode: "appadmin",
      firstName: "App",
      lastName: "Admin",
      securityRole: "admin",
    };
    const findByNamecode = vi.fn(async () => account);
    const app = createApp({
      employeeStore: {
        findByNamecode,
      } as unknown as import("../../db/people/employees.js").EmployeeStore,
    });
    const payload = `admin.${Date.now() + 60_000}`;
    const token = `${payload}.${createHmac("sha256", process.env.SESSION_SECRET!).update(payload).digest("hex")}`;
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`).expect(401);
    await request(app)
      .post("/api/employees")
      .set("Authorization", `Bearer ${token}`)
      .send({})
      .expect(401);
    expect(findByNamecode).not.toHaveBeenCalled();
  });

  it("rejects an old privileged cookie rather than adopting it as an ordinary writable session", async () => {
    const store = new session.MemoryStore();
    const profile = { uid: "appadmin", authorizedByGroupSearch: true, demoRole: "admin" };
    try {
      const app = createApp({
        sessionStore: store,
        authenticate: (req, _res, next) =>
          req.logIn({ uid: "appadmin", authorizedByGroupSearch: true }, next),
        employeeStore: {
          findByNamecode: async () => undefined,
        } as unknown as import("../../db/people/employees.js").EmployeeStore,
        roleLookup: async () => "admin",
      });
      const agent = request.agent(app);
      await agent
        .post("/api/auth/login")
        .send({ username: "appadmin", password: "fixture" })
        .expect(200);
      const sessions = await new Promise<Record<string, import("express-session").SessionData>>(
        (resolve, reject) =>
          store.all((error, values) =>
            error
              ? reject(error)
              : resolve(values as Record<string, import("express-session").SessionData>)
          )
      );
      const [id, session] = Object.entries(sessions)[0]!;
      await new Promise<void>((resolve, reject) =>
        store.set(
          id,
          { ...session, passport: { user: profile } } as import("express-session").SessionData,
          (error) => (error ? reject(error) : resolve())
        )
      );
      await agent.get("/api/auth/me").expect(401);
    } finally {
      store.clear();
    }
  });
});
