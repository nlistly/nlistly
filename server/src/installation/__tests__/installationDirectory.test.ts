import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, type AppOptions } from "../../http/app.js";
import { createInstallationDirectory } from "../../__tests__/fixtures/installationDirectory.js";

vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
vi.mock("../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
afterEach(() => vi.unstubAllEnvs());

describe("installation with an actual owned LDAP listener", () => {
  it("verifies service search and regular-group user bind without requiring LDAP administrator membership", async () => {
    const directory = await createInstallationDirectory();
    try {
      for (const [key, value] of Object.entries(directory.environment)) vi.stubEnv(key, value);
      const token = "fictional-installation-token-with-at-least-32-characters";
      vi.stubEnv("INSTALLATION_TOKEN", token);
      const installation = {
        status: async () => ({ state: "setup", stage: "administrator" }),
        complete: vi.fn(),
      };
      const app = createApp({ installation } as unknown as AppOptions);
      const agent = request.agent(app);
      const post = (path: string) =>
        agent
          .post(`/api/installation/${path}`)
          .set("Host", "nlistly.test")
          .set("Origin", "http://nlistly.test");
      const unlocked = await post("unlock").send({ token });
      expect(unlocked.status).toBe(200);
      const csrfToken = unlocked.body.csrfToken as string;
      const checked = await post("ldap")
        .set("X-Installation-CSRF", csrfToken)
        .send({ username: directory.username, password: directory.password });
      expect(checked.status).toBe(200);
      expect(checked.body).toEqual({
        username: "networkadmin",
        firstName: "Network",
        lastName: "Administrator",
        email: "networkadmin@example.invalid",
      });
      expect(directory.observations).toEqual({ serviceBinds: 2, userBinds: 1, searches: 2 });
      expect(installation.complete).not.toHaveBeenCalled();
      const invalid = await post("ldap")
        .set("X-Installation-CSRF", csrfToken)
        .send({ username: directory.username, password: "incorrect-synthetic-password" });
      expect(invalid.status).toBe(401);
      expect(
        (
          await post("complete").set("X-Installation-CSRF", csrfToken).send({
            username: directory.username,
            password: directory.password,
            firstName: "Network",
            lastName: "Administrator",
          })
        ).status
      ).toBe(409);
    } finally {
      await directory.close();
    }
  });
});
