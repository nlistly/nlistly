import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../http/app.js";
import { createInstallationDirectory } from "../../__tests__/fixtures/installationDirectory.js";
import { createInstallationStore } from "../store.js";
import { createPostgresqlFixture } from "../../__tests__/fixtures/postgresqlFixture.js";

vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
vi.mock("../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
afterEach(() => vi.unstubAllEnvs());
const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!explicit)(
  "HTTP installation with actual owned PostgreSQL and LDAP listeners",
  () => {
    it("requires deployment token, same-origin CSRF and a fresh normal-policy LDAP bind before durable first-admin completion", async () => {
      const fixture = await createPostgresqlFixture(explicit!);
      const directory = await createInstallationDirectory();
      try {
        for (const [key, value] of Object.entries(directory.environment)) vi.stubEnv(key, value);
        const token = "synthetic-postgresql-directory-installation-token-32";
        vi.stubEnv("INSTALLATION_TOKEN", token);
        const store = createInstallationStore(fixture.pool);
        const app = createApp({ installation: store });
        const agent = request.agent(app);
        const post = (path: string) =>
          agent
            .post(`/api/installation/${path}`)
            .set("Host", "nlistly.test")
            .set("Origin", "http://nlistly.test");
        expect((await request(app).get("/api/rars")).status).toBe(503);
        expect((await post("database").send({})).status).toBe(401);
        expect(
          (await post("unlock").set("Authorization", "Bearer untrusted").send({ token })).status
        ).toBe(403);
        const unlocked = await post("unlock").send({ token });
        expect(unlocked.status).toBe(200);
        const csrf = unlocked.body.csrfToken as string;
        expect((await post("database").send({})).status).toBe(403);
        expect(
          (
            await post("database")
              .set("X-Installation-CSRF", csrf)
              .set("Origin", "https://attacker.invalid")
              .send({})
          ).status
        ).toBe(403);
        expect(
          (await post("database").set("X-Installation-CSRF", csrf).send({})).body
        ).toMatchObject({ schema: fixture.database, privileges: "verified" });
        expect(
          (
            await post("initialize").set("X-Installation-CSRF", csrf).send({
              organisationName: "HTTP Synthetic",
              timeZone: "UTC",
              confirmSchema: fixture.database,
            })
          ).status
        ).toBe(200);
        const administrator = {
          username: directory.username,
          password: directory.password,
          firstName: "Network",
          lastName: "Administrator",
        };
        expect(
          (await post("complete").set("X-Installation-CSRF", csrf).send(administrator)).status
        ).toBe(409);
        const checked = await post("ldap").set("X-Installation-CSRF", csrf).send(administrator);
        expect(checked.status).toBe(200);
        expect(checked.body.username).toBe("networkadmin");
        expect((await fixture.pool.query("SELECT * FROM public.employees")).rows).toEqual([]);
        expect(
          (
            await post("complete")
              .set("X-Installation-CSRF", csrf)
              .send({ ...administrator, password: "incorrect-synthetic-password" })
          ).status
        ).toBe(401);
        expect((await fixture.pool.query("SELECT * FROM public.employees")).rows).toEqual([]);
        const complete = await post("complete")
          .set("X-Installation-CSRF", csrf)
          .send(administrator);
        expect(complete.status).toBe(200);
        expect(complete.body).toEqual({ complete: true });
        expect(directory.observations.userBinds).toBeGreaterThanOrEqual(2);
        expect(
          (await fixture.pool.query('SELECT namecode,"securityRole" FROM public.employees')).rows
        ).toEqual([{ namecode: "networkadmin", securityRole: "admin" }]);
        expect(
          (await fixture.pool.query('SELECT action,"changedBy",details FROM public.audit_events'))
            .rows
        ).toEqual([
          { action: "complete", changedBy: "networkadmin", details: { firstAdminEmployeeId: 1 } },
        ]);
        expect(await createInstallationStore(fixture.pool).status()).toEqual({ state: "ready" });
        expect((await post("unlock").send({ token })).status).toBe(404);
        expect((await agent.get("/api/installation")).body).toEqual({ state: "ready" });
      } finally {
        await directory.close();
        await fixture.close();
      }
    }, 60_000);
  }
);
