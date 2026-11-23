import request from "supertest";
import { expect, it, vi } from "vitest";
import { defaultMenuSettings } from "@nlistly/shared";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createMenuSettingsStore } from "../menuSettings.js";
import { createEmployeeStore } from "../../people/employees.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
import { createApp } from "../../../http/app.js";
vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
it.skipIf(!url)(
  "recovers an unreadable saved menu through confirmed admin HTTP reset without bypassing versions or audit",
  async () => {
    const f = await createRecruitmentPostgresFixture(url!);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await f.pool.query(
        "INSERT INTO employees(id,\"firstName\",\"lastName\",namecode,\"securityRole\") VALUES (1,'Admin','Fixture','admin','admin')"
      );
      const corrupt = {
        nodes: [{ id: "retired-fixture-page", kind: "page", parentId: null, enabled: true }],
        fixtureNote: "retain original in audit",
      };
      await f.pool.query(
        "INSERT INTO general_settings(key,value,version) VALUES ('main_menu',$1,42)",
        [JSON.stringify(corrupt)]
      );
      const store = createMenuSettingsStore(f.database);
      const app = createApp({
        authenticate: (req, _res, next) =>
          req.logIn({ uid: "admin", authorizedByGroupSearch: true }, (error) =>
            next(error ?? undefined)
          ),
        employeeStore: createEmployeeStore(f.database),
        organisationStore: createOrganisationStore(f.database),
        menuSettingsStore: store,
        databaseCheck: async () => true,
      });
      const client = request.agent(app);
      await client
        .post("/api/auth/login")
        .send({ username: "admin", password: "synthetic-only" })
        .expect(200);
      await client.get("/api/navigation").expect(500);
      const before = (await f.pool.query("SELECT * FROM general_settings WHERE key='main_menu'"))
        .rows[0];
      await client.get("/api/admin/menu/reset-context").expect(200, { version: 42 });
      expect(
        (await f.pool.query("SELECT * FROM general_settings WHERE key='main_menu'")).rows[0]
      ).toEqual(before);
      for (const role of ["user", "recruiter", "manager", null]) {
        await f.pool.query('UPDATE employees SET "securityRole"=$1 WHERE id=1', [role]);
        await client.get("/api/admin/menu/reset-context").expect(403);
        await client.post("/api/admin/menu/reset").send({ version: 42 }).expect(403);
        expect(await store.resetContext("admin")).toBeUndefined();
        expect(await store.reset(42, "admin")).toEqual({ status: "forbidden" });
      }
      await f.pool.query("UPDATE employees SET \"securityRole\"='admin' WHERE id=1");
      for (const input of [{}, { version: 0 }, { version: "42" }, { version: 42, nodes: [] }])
        await client.post("/api/admin/menu/reset").send(input).expect(400);
      await request(app).get("/api/admin/menu/reset-context").expect(401);
      await request(app).post("/api/admin/menu/reset").send({ version: 42 }).expect(401);
      await f.pool.query("UPDATE general_settings SET version=43 WHERE key='main_menu'");
      await client.post("/api/admin/menu/reset").send({ version: 42 }).expect(409);
      expect((await f.pool.query("SELECT id FROM audit_events")).rowCount).toBe(0);
      await f.pool.query(
        "CREATE FUNCTION reject_menu_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture audit failure'; END $$"
      );
      await f.pool.query(
        "CREATE TRIGGER reject_menu_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_menu_audit()"
      );
      await expect(store.reset(43, "admin")).rejects.toMatchObject({
        cause: { code: "P0001", message: "fixture audit failure" },
      });
      expect(
        (await f.pool.query("SELECT value,version FROM general_settings WHERE key='main_menu'"))
          .rows[0]
      ).toEqual({ value: corrupt, version: 43 });
      await f.pool.query("DROP TRIGGER reject_menu_audit ON audit_events");
      const settings = { ...defaultMenuSettings(), version: 44 };
      await client.post("/api/admin/menu/reset").send({ version: 43 }).expect(200, settings);
      await client.get("/api/navigation").expect(200, settings);
      expect(
        (await f.pool.query("SELECT * FROM audit_events WHERE \"entityType\"='main_menu'")).rows
      ).toEqual([
        expect.objectContaining({
          action: "reset",
          changedByEmployeeId: 1,
          details: { before: { value: corrupt, version: 43 }, after: settings },
        }),
      ]);
      expect(
        (await f.pool.query("SELECT value,version FROM general_settings WHERE key='main_menu'"))
          .rows[0]
      ).toEqual({ value: { nodes: settings.nodes }, version: 44 });
    } finally {
      errors.mockRestore();
      await f.cleanup();
    }
  },
  60000
);
