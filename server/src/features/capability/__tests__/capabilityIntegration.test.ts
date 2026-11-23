import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
import { createOrganisationStore } from "../../../db/organisation/organisation.js";
import { createEmployeeStore } from "../../../db/people/employees.js";
import type { QueryResultRow as RowDataPacket } from "pg";
import { createEmailAdminStore } from "../../../notifications/settingsStore.js";
import { createEmailStore, createPostgresEmailDatabase } from "../../../notifications/store.js";
import request from "supertest";

vi.mock("../../../db/index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("Capability integration contracts with ordinary organisational scope", () => {
  let f: Awaited<ReturnType<typeof createReviewFixture>>;
  beforeEach(async () => {
    f = await createReviewFixture(url!);
  }, 30000);
  afterEach(async () => f?.cleanup());

  it.each([
    { username: "admin", disabled: true, allowed: false },
    { username: "ádmin", disabled: false, allowed: false },
    { username: "admin ", disabled: false, allowed: false },
    { username: "ADMIN", disabled: false, allowed: true },
  ])(
    "uses active case-only SQL identity for auth and pre-scope email reads: $username disabled=$disabled",
    async ({ username, disabled, allowed }) => {
      await f.pool.query("UPDATE employees SET disabled=$1 WHERE id=4", [disabled]);
      const mailDatabase = createPostgresEmailDatabase(f.pool);
      const app = f.app(username, undefined, {
        notifications: {
          store: createEmailAdminStore(mailDatabase),
          deliveries: createEmailStore(mailDatabase),
          services: {
            mode: "disabled",
            appUrl: "https://example.test",
            getTimeZone: async () => {
              const { rows: control } = await f.pool.query<RowDataPacket>(
                'SELECT "timeZone" FROM organisation_control WHERE id=1'
              );
              return String(control[0]!.timeZone);
            },
          },
        },
      });
      const client = request.agent(app);
      await client.post("/api/auth/login").send({ username, password: "fixture" }).expect(200);
      const me = (await client.get("/api/auth/me").expect(200)).body;
      const settings = await client.get("/api/admin/email/settings");
      const deliveries = await client.get("/api/admin/email/deliveries");
      expect({ role: me.role, settings: settings.status, deliveries: deliveries.status }).toEqual({
        role: allowed ? "admin" : null,
        settings: allowed ? 200 : 403,
        deliveries: allowed ? 200 : 403,
      });
      expect(me.username).toBe(username);
      const person = await createEmployeeStore(f.database).findByNamecode(username);
      if (!allowed) expect(person).toBeUndefined();
      else {
        expect(person).toMatchObject({ id: 4, securityRole: "admin" });
        expect(Object.keys(person!).sort()).toEqual(
          ["id", "firstName", "lastName", "securityRole", "themeScheme", "themeMode"].sort()
        );
        const saved = (
          await client.put("/api/admin/email/template").send(settings.body.template).expect(200)
        ).body;
        expect((await client.get("/api/admin/email/settings").expect(200)).body.template).toEqual(
          saved
        );
        expect(
          (
            await f.pool.query<RowDataPacket>(
              'SELECT actor_employee_id AS "actorEmployeeId" FROM email_setting_audit'
            )
          ).rows
        ).toEqual([{ actorEmployeeId: 4 }]);
        await f.pool.query("UPDATE employees SET disabled=true WHERE id=4");
        expect((await client.get("/api/auth/me").expect(200)).body.role).toBeNull();
        await client.get("/api/admin/email/settings").expect(403);
        await client.put("/api/admin/email/template").send(saved).expect(403);
        expect(
          (
            await f.pool.query<RowDataPacket>(
              'SELECT actor_employee_id AS "actorEmployeeId" FROM email_setting_audit'
            )
          ).rows
        ).toEqual([{ actorEmployeeId: 4 }]);
      }
      expect(await createEmployeeStore(f.database).findByNamecode("roleless")).toMatchObject({
        id: 8,
        securityRole: null,
      });
    }
  );

  it("projects the scoped employee department label without exposing another unit's employees", async () => {
    await f.pool.query("INSERT INTO org_units (id,name) VALUES (2,'PRIVATE_OTHER_UNIT')");
    await f.pool.query('UPDATE employees SET "orgUnitId"=2 WHERE id=5');
    const result = await (await f.agent("reviewer")).get("/api/employees").expect(403);
    expect(result.body).not.toHaveProperty("employees");
    const managed = (await (await f.agent("manager")).get("/api/employees").expect(200)).body;
    expect(managed).toMatchObject([{ id: 6, orgUnitId: 1, orgUnitName: "SDG" }]);
    expect(JSON.stringify(managed)).not.toContain("PRIVATE_OTHER_UNIT");
    const organisation = createOrganisationStore(f.database);
    await organisation.readSnapshot("subject", async () => {
      const own = await createEmployeeStore(f.database).list();
      expect(own).toMatchObject([{ id: 1, orgUnitId: 1, orgUnitName: "SDG" }]);
      expect(JSON.stringify(own)).not.toContain("PRIVATE_OTHER_UNIT");
    });
  });

  it("binds every injected SQL store to the production repeatable read callback", async () => {
    const organisation = createOrganisationStore(f.database),
      people = createEmployeeStore(f.database);
    await organisation.readSnapshot("subject", async () => {
      const before = await people.list();
      await f.pool.query("UPDATE employees SET \"lastName\"='INDEPENDENT_COMMIT' WHERE id=1");
      expect(await people.list()).toEqual(before);
    });
    await organisation.readSnapshot("subject", async () => {
      expect(await people.list()).toMatchObject([{ id: 1, lastName: "INDEPENDENT_COMMIT" }]);
    });
  });

  it("preserves pinned private participants across departments without granting ordinary people access", async () => {
    const review = await f.selfSubmitted(),
      path = `/api/capability/reviews/${review.id}`;
    await f.pool.query("INSERT INTO org_units (id,name) VALUES (2,'Separate department')");
    await f.pool.query('UPDATE employees SET "orgUnitId"=2,"lineManagerId"=5 WHERE id=1');
    const manager = await f.agent("manager"),
      lead = await f.agent("lead"),
      reviewer = await f.agent("reviewer");
    const people = createEmployeeStore(f.database);
    const input = {
      firstName: "Synthetic",
      lastName: "Subject",
      namecode: "subject",
      teamId: null,
      roleId: null,
      locationId: null,
    };
    expect(await people.update(1, input, "manager")).toBeUndefined();
    await manager.patch("/api/employees/1").send(input).expect(404);
    await manager.get("/api/employees/1/history").expect(404);
    await (await f.agent("admin")).get(path).expect(404);
    await lead.get(path).expect(200);
    const saved = (
      await reviewer
        .put(`${path}/reviewer`)
        .send({ version: review.version, answers: f.answers(2, "PINNED_PRIVATE") })
        .expect(200)
    ).body;
    expect(
      JSON.stringify((await (await f.agent("subject")).get(path).expect(200)).body)
    ).not.toContain("PINNED_PRIVATE");
    const submitted = (
      await reviewer.post(`${path}/reviewer/submit`).send({ version: saved.version }).expect(200)
    ).body;
    const assessed = (
      await lead
        .put(`${path}/approver`)
        .send({ version: submitted.version, answers: f.answers(2, "Lead's final assessment") })
        .expect(200)
    ).body;
    const approved = (
      await lead
        .post(`${path}/decision`)
        .send({ version: assessed.version, decision: "approve", reason: "", makePrimary: true })
        .expect(200)
    ).body;
    expect(approved.award).toMatchObject({ employeeId: 1, competencyId: review.competencyId });
    expect(
      (await lead.get("/api/capability/directory").expect(200)).body.map(
        (p: { id: number }) => p.id
      )
    ).toEqual([3]);
    expect(
      (await lead.get("/api/capability/disciplines/10/awards").expect(200)).body
    ).toContainEqual(expect.objectContaining({ id: 1 }));
  });

  it("decides a bound private exception without locking unrelated organisational employees", async () => {
    await f.pool.query(
      'INSERT INTO employee_org_scope_grants ("employeeId","orgUnitId","includeDescendants") VALUES (6,1,false)'
    );
    const framework = await f.target();
    await f.pool.query("INSERT INTO pay_bands (id,name) VALUES (1,'Band')");
    await f.pool.query(
      "INSERT INTO roles (id,name,title,\"payBandId\",\"competencyId\") VALUES (1,'Target','Target',1,$1)",
      [framework.competencyId]
    );
    const row = (
      await (
        await f.agent("manager")
      )
        .post("/api/capability/assignment-exceptions")
        .send({ employeeId: 1, targetRoleId: 1, reason: "Explicit binding" })
        .expect(201)
    ).body;
    const lead = await f.agent("lead"),
      blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=4 FOR UPDATE");
    let pending: Promise<{ status: number; body: unknown }> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      pending = lead
        .post(`/api/capability/assignment-exceptions/${row.id}/decision`)
        .send({
          decision: "approve",
          reason: "Current discipline appointment",
          version: row.version,
        })
        .then((r) => r);
      const result = await Promise.race([
        pending,
        new Promise<"blocked">((resolve) => {
          timer = setTimeout(() => resolve("blocked"), 1000);
        }),
      ]);
      if (result === "blocked") {
        const { rows: waiters } = await f.pool.query<RowDataPacket>(
          "SELECT COUNT(*) n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name ='employees'",
          [f.schemaName]
        );
        expect(Number(waiters[0]!.n), "private decision acquired unrelated graph locks").toBe(0);
      }
      expect(result).toMatchObject({
        status: 200,
        body: { state: "approved", decidedByEmployeeId: 3 },
      });
    } finally {
      clearTimeout(timer);
      await blocker.query("ROLLBACK");
      blocker.release();
      await pending;
    }
    const { rows: stored } = await f.pool.query<RowDataPacket>(
      'SELECT state,version,"decidedByEmployeeId" FROM capability_assignment_exceptions WHERE id=$1',
      [row.id]
    );
    expect(stored).toEqual([{ state: "approved", version: 2, decidedByEmployeeId: 3 }]);
  });
});
