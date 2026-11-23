import request from "supertest";
import { expect, it, vi } from "vitest";
import { defaultMenuSettings, menuSettingsError } from "@nlistly/shared";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createMenuSettingsStore } from "../menuSettings.js";
import { createEmployeeStore } from "../../people/employees.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
import { createApp } from "../../../http/app.js";
vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
it.skipIf(!url)(
  "reads a customized menu through mounted HTTP without writing settings or audit events",
  async () => {
    const f = await createRecruitmentPostgresFixture(url!);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await f.pool.query(
        "INSERT INTO employees(id,\"firstName\",\"lastName\",namecode,\"securityRole\") VALUES (1,'User','Fixture','reader','user')"
      );
      const menu = defaultMenuSettings();
      menu.nodes.reverse();
      menu.nodes.find((node) => node.id === "home")!.enabled = false;
      const persisted = { value: { nodes: menu.nodes, fixtureNote: "retain" }, version: 7 };
      await f.pool.query(
        "INSERT INTO general_settings(key,value,version) VALUES ('main_menu',$1,7)",
        [JSON.stringify(persisted.value)]
      );
      const app = createApp({
        authenticate: (req, _res, next) =>
          req.logIn({ uid: "reader", authorizedByGroupSearch: true }, (error) =>
            next(error ?? undefined)
          ),
        employeeStore: createEmployeeStore(f.database),
        organisationStore: createOrganisationStore(f.database),
        menuSettingsStore: createMenuSettingsStore(f.database),
        databaseCheck: async () => true,
      });
      const client = request.agent(app);
      await client
        .post("/api/auth/login")
        .send({ username: "reader", password: "synthetic-only" })
        .expect(200);
      const response = await client.get("/api/navigation").expect(200);
      expect(menuSettingsError(response.body)).toBeNull();
      expect(response.body).toEqual({ nodes: menu.nodes, version: 7 });
      const after = (
        await f.pool.query("SELECT value,version FROM general_settings WHERE key='main_menu'")
      ).rows[0];
      expect(after).toEqual(persisted);
      await client.get("/api/navigation").expect(200, response.body);
      await client.get("/API/NAVIGATION/").expect(200, response.body);
      await client.head("/api/navigation").expect(200);
      expect(
        (await f.pool.query("SELECT value,version FROM general_settings WHERE key='main_menu'"))
          .rows[0]
      ).toEqual(after);
      expect((await f.pool.query("SELECT id FROM audit_events")).rowCount).toBe(0);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      await f.cleanup();
    }
  },
  60000
);
