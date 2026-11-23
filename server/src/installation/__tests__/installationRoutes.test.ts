import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RequestHandler } from "express";
import { createApp, type AppOptions } from "../../http/app.js";
import { BoundedSessionStore } from "../../auth/sessionStore.js";
import { InstallationError } from "../store.js";

vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
vi.mock("../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));

const token = "synthetic-installation-token-at-least-32-characters";
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function fixture(state = "setup", stage = "database") {
  vi.stubEnv("INSTALLATION_TOKEN", token);
  const installation = {
    status: vi.fn(async () => ({ state, stage })),
    diagnose: vi.fn(async () => ({
      schema: "owned_installation_test",
      account: "installer",
      version: "18.7",
      privileges: "verified",
    })),
    initialize: vi.fn(async () => {}),
    complete: vi.fn(async () => ({ id: 1 })),
    upgradeExisting: vi.fn(async () => {}),
  };
  const authenticate = vi.fn<RequestHandler>((_req, res) => {
    res.status(418).end();
  });
  const installationAuthenticate = vi.fn<RequestHandler>((req, _res, next) => {
    req.user = {
      uid: "directory-admin",
      givenName: "Directory",
      sn: "Admin",
      mail: "admin@example.invalid",
      authorizedByGroupSearch: true,
    };
    next();
  });
  const sessions = new BoundedSessionStore();
  const sessionWrites = vi.spyOn(sessions, "set");
  const app = createApp({
    installation,
    authenticate,
    installationAuthenticate,
    sessionStore: sessions,
  } as AppOptions);
  return { app, installation, authenticate, installationAuthenticate, sessionWrites, sessions };
}

type Agent = ReturnType<typeof request.agent>;
const post = (agent: Agent, path: string) =>
  agent
    .post(`/api/installation/${path}`)
    .set("Host", "nlistly.test")
    .set("Origin", "http://nlistly.test");
async function unlock(agent: Agent): Promise<string> {
  const response = await post(agent, "unlock").send({ token });
  expect(response.status).toBe(200);
  expect(response.body.csrfToken).toEqual(expect.any(String));
  return response.body.csrfToken as string;
}

describe("protected first-run installation", () => {
  it("reports only the missing token variable name before unlock, without disguising it as a bad token", async () => {
    const { app, installation } = fixture();
    vi.stubEnv("INSTALLATION_TOKEN", "");
    expect((await request(app).get("/api/installation")).body).toEqual({
      state: "setup",
      configuration: {
        issues: [{ key: "INSTALLATION_TOKEN", reason: "missing" }],
        canUnlock: false,
      },
    });
    const result = await post(request.agent(app), "unlock").send({ token: "invented-token" });
    expect(result.status).toBe(503);
    expect(result.body.code).toBe("installation_token_missing");
    expect(installation.initialize).not.toHaveBeenCalled();
    installation.status.mockResolvedValue({ state: "ready", stage: "database" });
    expect((await request(app).get("/api/installation")).body).toEqual({ state: "ready" });
  });
  it("separates process liveness from unfinished application readiness", async () => {
    const { app, installation } = fixture();
    expect((await request(app).get("/api/live")).status).toBe(200);
    expect(installation.status).not.toHaveBeenCalled();
    const health = await request(app).get("/api/health");
    expect(health.status).toBe(503);
    expect(health.body).toMatchObject({
      status: "degraded",
      api: "connected",
      database: "connected",
      installation: "setup",
    });
  });
  it("presents only public setup status before any employee lookup or normal sign-in", async () => {
    const { app, authenticate } = fixture();
    expect((await request(app).get("/api/installation")).body).toEqual({ state: "setup" });
    for (const path of ["/api/auth/me", "/api/rars"]) {
      expect((await request(app).get(path)).status, path).toBe(503);
    }
    expect(
      (
        await request(app)
          .post("/api/auth/login")
          .send({ username: "networkadmin", password: "synthetic-only" })
      ).status
    ).toBe(503);
    expect(authenticate).not.toHaveBeenCalled();
  });

  it("requires a deployment token, then a separate expiring setup session and same-origin CSRF proof", async () => {
    const { app, installation, installationAuthenticate } = fixture();
    const agent = request.agent(app);
    expect((await post(agent, "database").send({})).status).toBe(401);
    expect((await post(agent, "unlock").send({ token: "wrong" })).status).toBe(403);
    const csrfToken = await unlock(agent);
    expect((await agent.get("/api/installation/session").set("Host", "nlistly.test")).body).toEqual(
      { csrfToken, stage: "database" }
    );
    expect((await post(agent, "database").send({})).status).toBe(403);
    expect(
      (
        await post(agent, "database")
          .set("X-Installation-CSRF", csrfToken)
          .set("Origin", "https://attacker.invalid")
          .send({})
      ).status
    ).toBe(403);
    const report = await post(agent, "database").set("X-Installation-CSRF", csrfToken).send({});
    expect(report.status).toBe(200);
    expect(report.body).toEqual({
      schema: "owned_installation_test",
      account: "installer",
      version: "18.7",
      privileges: "verified",
    });
    expect(installation.diagnose).toHaveBeenCalledTimes(1);
    expect(installationAuthenticate).not.toHaveBeenCalled();
    expect(JSON.stringify(report.headers) + JSON.stringify(report.body)).not.toContain(token);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 15 * 60 * 1000 + 1);
    expect(
      (await post(agent, "database").set("X-Installation-CSRF", csrfToken).send({})).status
    ).toBe(401);
  });

  it("permanently refuses installer access once complete even when the token remains configured", async () => {
    const { app, installation } = fixture("ready");
    const agent = request.agent(app);
    expect((await agent.get("/api/installation")).body).toEqual({ state: "ready" });
    expect((await post(agent, "unlock").send({ token })).status).toBe(404);
    expect((await agent.get("/api/installation/session")).status).toBe(404);
    expect((await post(agent, "complete").send({})).status).toBe(404);
    expect(installation.complete).not.toHaveBeenCalled();
  });

  it("validates the initial organisation and explicit target before schema initialisation", async () => {
    const { app, installation } = fixture();
    const agent = request.agent(app);
    const csrfToken = await unlock(agent);
    const input = {
      organisationName: "Example organisation",
      timeZone: "UTC",
      confirmSchema: "owned_installation_test",
    };
    for (const invalid of [
      { ...input, organisationName: " " },
      { ...input, timeZone: "not/a-zone" },
      { ...input, confirmSchema: "" },
      { ...input, databaseUrl: "postgres://attacker.invalid/target" },
    ]) {
      expect(
        (await post(agent, "initialize").set("X-Installation-CSRF", csrfToken).send(invalid)).status
      ).toBe(400);
    }
    expect(installation.initialize).not.toHaveBeenCalled();
    const result = await post(agent, "initialize")
      .set("X-Installation-CSRF", csrfToken)
      .send(input);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ stage: "administrator" });
    expect(installation.initialize).toHaveBeenCalledWith(input);
  });

  it("tests the canonical directory identity without creating an employee or ordinary session", async () => {
    const { app, installation, installationAuthenticate, sessionWrites } = fixture(
      "setup",
      "administrator"
    );
    const agent = request.agent(app);
    const csrfToken = await unlock(agent);
    const result = await post(agent, "ldap")
      .set("X-Installation-CSRF", csrfToken)
      .send({ username: "login-alias", password: "synthetic-only" });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      username: "directory-admin",
      firstName: "Directory",
      lastName: "Admin",
      email: "admin@example.invalid",
    });
    expect(installationAuthenticate).toHaveBeenCalledTimes(1);
    expect(installation.complete).not.toHaveBeenCalled();
    expect(sessionWrites.mock.calls.at(-1)![1]).toHaveProperty(
      "installation.verifiedUsername",
      "directory-admin"
    );
    for (const [, session] of sessionWrites.mock.calls)
      expect(session).not.toHaveProperty("passport");
    expect(JSON.stringify(result.body)).not.toContain("synthetic-only");
  });

  it("requires a fresh eligible login matching the tested identity before completing setup", async () => {
    const { app, installation, installationAuthenticate } = fixture("setup", "administrator");
    const agent = request.agent(app);
    const csrfToken = await unlock(agent);
    const input = {
      username: "directory-admin",
      password: "synthetic-only",
      firstName: "Confirmed",
      lastName: "Administrator",
    };
    expect(
      (await post(agent, "complete").set("X-Installation-CSRF", csrfToken).send(input)).status
    ).toBe(409);
    await post(agent, "ldap").set("X-Installation-CSRF", csrfToken).send(input);
    installationAuthenticate.mockImplementationOnce((req, _res, next) => {
      req.user = { uid: "different-user", authorizedByGroupSearch: true };
      next();
    });
    expect(
      (await post(agent, "complete").set("X-Installation-CSRF", csrfToken).send(input)).status
    ).toBe(409);
    expect(installation.complete).not.toHaveBeenCalled();
    const result = await post(agent, "complete").set("X-Installation-CSRF", csrfToken).send(input);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ complete: true });
    expect(installation.complete).toHaveBeenCalledWith({
      username: "directory-admin",
      firstName: "Confirmed",
      lastName: "Administrator",
      email: "admin@example.invalid",
    });
    expect(installationAuthenticate).toHaveBeenCalledTimes(3);
    expect((await agent.get("/api/installation/session").set("Host", "nlistly.test")).status).toBe(
      401
    );
  });

  it("denies ineligible directory profiles without creating an employee", async () => {
    const { app, installation, installationAuthenticate } = fixture("setup", "administrator");
    const agent = request.agent(app);
    const csrfToken = await unlock(agent);
    installationAuthenticate.mockImplementationOnce((req, _res, next) => {
      req.user = { uid: "outsider" };
      next();
    });
    expect(
      (
        await post(agent, "ldap")
          .set("X-Installation-CSRF", csrfToken)
          .send({ username: "submitted", password: "synthetic-only" })
      ).status
    ).toBe(403);
    expect(installation.complete).not.toHaveBeenCalled();
  });

  it("never accepts a bearer session as installation authority, even alongside the deployment token", async () => {
    const { app } = fixture();
    expect(
      (
        await post(request.agent(app), "unlock")
          .set("Authorization", "Bearer untrusted-token")
          .send({ token })
      ).status
    ).toBe(403);
  });

  it("reports durable completion honestly if storing the new login cookie fails", async () => {
    const { app, installation, sessions, sessionWrites } = fixture("setup", "administrator");
    const agent = request.agent(app);
    const csrfToken = await unlock(agent);
    await post(agent, "ldap")
      .set("X-Installation-CSRF", csrfToken)
      .send({ username: "directory-admin", password: "synthetic-only" });
    sessionWrites.mockImplementation((id, value, callback) => {
      if ("passport" in value) callback?.(new Error("Synthetic session write failed"));
      else BoundedSessionStore.prototype.set.call(sessions, id, value, callback);
    });
    const completed = await post(agent, "complete").set("X-Installation-CSRF", csrfToken).send({
      username: "directory-admin",
      password: "synthetic-only",
      firstName: "Network",
      lastName: "Administrator",
    });
    expect(installation.complete).toHaveBeenCalledTimes(1);
    expect(completed.status).toBe(200);
    expect(completed.body).toEqual({ complete: true, signInRequired: true });
  });

  it("does not initialise an unknown or unavailable database, or leak raw service errors", async () => {
    const { app, installation } = fixture("blocked");
    const agent = request.agent(app);
    const csrfToken = await unlock(agent);
    expect(
      (
        await post(agent, "initialize").set("X-Installation-CSRF", csrfToken).send({
          organisationName: "Example",
          timeZone: "UTC",
          confirmSchema: "owned_installation_test",
        })
      ).status
    ).toBe(409);
    expect(installation.initialize).not.toHaveBeenCalled();
    installation.diagnose.mockRejectedValueOnce(new Error("PRIVATE_DATABASE_URL_AND_PASSWORD"));
    const failed = await post(agent, "database").set("X-Installation-CSRF", csrfToken).send({});
    expect(failed.status).toBe(503);
    expect(JSON.stringify(failed.body)).not.toContain("PRIVATE_");
    expect(
      (await post(agent, "database").set("X-Installation-CSRF", csrfToken).send({})).status
    ).toBe(200);
  });

  it("preserves explicitly safe diagnostic categories instead of disguising privilege failures as outages", async () => {
    const { app, installation } = fixture();
    const agent = request.agent(app);
    const csrfToken = await unlock(agent);
    installation.diagnose.mockRejectedValueOnce(
      new InstallationError(
        409,
        "database_privileges",
        "Required schema-scoped database capabilities could not be verified."
      )
    );
    const result = await post(agent, "database").set("X-Installation-CSRF", csrfToken).send({});
    expect(result.status).toBe(409);
    expect(result.body).toEqual({
      code: "database_privileges",
      error: "Required schema-scoped database capabilities could not be verified.",
    });
  });

  it("expires installer authority during directory work before an administrator can be persisted", async () => {
    const { app, installation, installationAuthenticate } = fixture("setup", "administrator");
    const agent = request.agent(app);
    const csrfToken = await unlock(agent);
    await post(agent, "ldap")
      .set("X-Installation-CSRF", csrfToken)
      .send({ username: "directory-admin", password: "synthetic-only" });
    installationAuthenticate.mockImplementationOnce((req, _res, next) => {
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now + 15 * 60 * 1000 + 1);
      req.user = { uid: "directory-admin", authorizedByGroupSearch: true };
      next();
    });
    expect(
      (
        await post(agent, "complete").set("X-Installation-CSRF", csrfToken).send({
          username: "directory-admin",
          password: "synthetic-only",
          firstName: "First",
          lastName: "Admin",
        })
      ).status
    ).toBe(401);
    expect(installation.complete).not.toHaveBeenCalled();
  });

  it("refuses unconfigured tokens, malformed input and cross-site unlock attempts", async () => {
    const { app } = fixture();
    const agent = request.agent(app);
    expect(
      (await post(agent, "unlock").set("Origin", "https://attacker.invalid").send({ token })).status
    ).toBe(403);
    expect(
      (await post(agent, "unlock").set("Content-Type", "application/json").send('{"token":')).status
    ).toBe(400);
    expect((await post(agent, "unlock").send({ token: "x".repeat(6000) })).status).toBe(413);
    vi.stubEnv("INSTALLATION_TOKEN", "");
    expect((await post(agent, "unlock").send({ token })).body).toMatchObject({
      code: "installation_token_missing",
    });
  });
});
