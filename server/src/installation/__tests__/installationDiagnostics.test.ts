import express from "express";
import session from "express-session";
import request from "supertest";
import type { Pool } from "pg";
import { afterEach, expect, it, vi } from "vitest";
import { createInstallationStore } from "../store.js";
import { installationRoutes } from "../routes.js";

afterEach(() => vi.unstubAllEnvs());
it("carries the actual store's safe permission explanation through the protected HTTP diagnostic endpoint", async () => {
  const token = "synthetic-diagnostics-token-32-characters";
  vi.stubEnv("INSTALLATION_TOKEN", token);
  const privateError = "private password, host and query";
  const pool = {
    connect: vi.fn().mockRejectedValue(Object.assign(new Error(privateError), { code: "42501" })),
  } as unknown as Pool;
  const app = express();
  app.use(
    session({ secret: "synthetic-diagnostics-session", resave: false, saveUninitialized: false })
  );
  app.use("/api", installationRoutes(createInstallationStore(pool)));
  const agent = request.agent(app);
  const post = (path: string) =>
    agent
      .post(`/api/installation/${path}`)
      .set("Host", "fixture.test")
      .set("Origin", "http://fixture.test");
  const publicStatus = await agent.get("/api/installation");
  expect(publicStatus.body).toEqual({ state: "blocked" });
  expect((await post("database").send({})).status).toBe(401);
  const unlock = await post("unlock").send({ token });
  expect(unlock.status).toBe(200);
  const diagnostic = await post("database")
    .set("X-Installation-CSRF", unlock.body.csrfToken as string)
    .send({});
  expect(diagnostic.status).toBe(409);
  expect(diagnostic.body).toMatchObject({
    code: "database_privileges",
    error: expect.stringContaining("PostgreSQL denied access"),
  });
  expect(diagnostic.body.error).toContain("grant");
  expect(diagnostic.body.error).toContain("DATABASE_URL");
  expect(diagnostic.body.error).toContain("DATABASE_USERNAME");
  expect(JSON.stringify(diagnostic.body)).not.toContain(privateError);
});
