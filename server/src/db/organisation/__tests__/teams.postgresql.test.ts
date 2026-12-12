import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asc } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { QueryResultRow as RowDataPacket } from "pg";
import express from "express";
import request from "supertest";
import { type SecurityRole } from "@nlistly/shared";
import { teamRoutes } from "../../../features/organisation/teamRoutes.js";
import { CapabilityError } from "../../../features/capability/capabilityError.js";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createTeamStore } from "../teams.js";
import * as s from "../../schema.js";
vi.mock("../../index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!url)("dedicated team store on an explicitly owned PostgreSQL schema", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    await f.database
      .insert(s.orgUnits)
      .values([
        { id: 10, name: "Team engineering", parentId: null },
        { id: 11, name: "Team child", parentId: 10 },
        { id: 99, name: "Team unrelated", parentId: null },
      ])
      .returning();
    await f.database
      .insert(s.employees)
      .values(
        [
          { id: 1, namecode: "manager", securityRole: "manager", orgUnitId: 99 },
          { id: 2, namecode: "report", securityRole: "user", orgUnitId: 99, lineManagerId: 1 },
          { id: 3, namecode: "admin", securityRole: "admin", orgUnitId: 99 },
          { id: 4, namecode: "recruiter", securityRole: "recruiter", orgUnitId: 10 },
          { id: 5, namecode: "user", securityRole: "user", orgUnitId: 10 },
        ].map((row) => ({
          firstName: "Synthetic",
          lastName: row.namecode,
          disabled: false,
          ...row,
        }))
      )
      .returning();
  }, 120000);
  afterAll(async () => f?.cleanup());
  beforeEach(async () => {
    await f.pool.query("DELETE FROM audit_events");
    await f.pool.query("DELETE FROM employee_team_history");
    await f.pool.query('UPDATE employees SET "teamId"=NULL,disabled=false');
    await f.pool.query("UPDATE employees SET \"securityRole\"='manager' WHERE id=1");
    await f.pool.query("DELETE FROM employee_org_scope_grants");
    await f.pool.query("DELETE FROM teams");
    await f.pool.query(
      "INSERT INTO teams (id,name,\"orgUnitId\") VALUES (10,'Granted team',10),(11,'Child team',11),(30,'Reporting team',99),(40,'PRIVATE_TEAM',99)"
    );
    await f.pool.query('UPDATE employees SET "teamId"=30 WHERE id=2');
    await f.pool.query(
      'INSERT INTO employee_org_scope_grants ("employeeId","orgUnitId","includeDescendants") VALUES (1,10,true)'
    );
  });
  const snapshot = async () => ({
    teams: await f.database.select().from(s.teams).orderBy(asc(s.teams.id)),
    audits: await f.database.select().from(s.auditEvents).orderBy(asc(s.auditEvents.id)),
  });
  function httpActor(username: string, role: SecurityRole) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.isAuthenticated = (() => true) as typeof req.isAuthenticated;
      next();
    });
    app.use(
      "/api/teams",
      teamRoutes({
        store: createTeamStore(f.database),
        username: () => username,
        role: () => role,
      })
    );
    app.use(
      (
        error: unknown,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction
      ) => {
        res
          .status(error instanceof CapabilityError ? error.status : 500)
          .json({ code: error instanceof CapabilityError ? error.code : "internal_error" });
      }
    );
    return request(app);
  }
  const waitFor = async (check: () => Promise<boolean>) => {
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("Owned PostgreSQL waiter was not observed");
  };
  /** Observes actual pg results; never replaces SQL, rows, transactions or locks. */
  function observedDatabase(afterQuery: (sql: string) => Promise<void>) {
    const observedPool = new Proxy(f.pool, {
      get(target, key) {
        if (key === "connect")
          return async () => {
            const connection = await target.connect();
            return new Proxy(connection, {
              get(client, property) {
                const method = Reflect.get(client, property);
                if (property === "query")
                  return async (...args: unknown[]) => {
                    const result = await Reflect.apply(method, client, args);
                    const config = args[0] as string | { text: string };
                    await afterQuery(typeof config === "string" ? config : config.text);
                    return result;
                  };
                return typeof method === "function" ? method.bind(client) : method;
              },
            });
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return drizzle(observedPool, { schema: s });
  }

  it("reads every team with row-specific write authority and minimal delegated department choices", async () => {
    const result = await createTeamStore(f.database).list("MaNaGeR");
    expect(result.teams.map((row) => [row.id, row.canManage])).toEqual([
      [10, true],
      [11, true],
      [30, false],
      [40, false],
    ]);
    expect(result.departments).toEqual([
      { id: 10, name: "Team engineering" },
      { id: 11, name: "Team child" },
    ]);
    expect(Object.keys(result.teams[0]!).sort()).toEqual([
      "canManage",
      "id",
      "name",
      "orgUnitId",
      "orgUnitName",
    ]);
    expect(result.teams.find((row) => row.id === 40)?.name).toBe("PRIVATE_TEAM");
  });
  it.each(["user", "recruiter"])(
    "lets %s read all teams without writable choices despite retained grants",
    async (username) => {
      const id = username === "user" ? 5 : 4;
      await f.pool.query(
        'INSERT INTO employee_org_scope_grants ("employeeId","orgUnitId","includeDescendants") VALUES ($1,99,true)',
        [id]
      );
      const store = createTeamStore(f.database),
        before = await snapshot();
      const result = await store.list(username);
      expect(result.teams.map((row) => [row.id, row.canManage])).toEqual([
        [10, false],
        [11, false],
        [30, false],
        [40, false],
      ]);
      expect(result.departments).toEqual([]);
      for (const row of result.teams)
        expect(Object.keys(row).sort()).toEqual([
          "canManage",
          "id",
          "name",
          "orgUnitId",
          "orgUnitName",
        ]);
      await expect(store.create({ name: "Denied", orgUnitId: 99 }, username)).rejects.toMatchObject(
        { status: 403 }
      );
      await expect(
        store.update(40, { name: "Denied", orgUnitId: 99 }, username)
      ).rejects.toMatchObject({ status: 403 });
      await expect(store.remove(40, username)).rejects.toMatchObject({ status: 403 });
      expect(await snapshot()).toEqual(before);
    }
  );
  it.each(["user", "recruiter", "manager", "admin"] as const)(
    "serves global minimal metadata over real HTTP/PostgreSQL for %s",
    async (role) => {
      const client = httpActor(role, role),
        before = await snapshot();
      const response = await client.get("/api/teams").expect(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body.teams.map((row: { id: number }) => row.id)).toEqual([10, 11, 30, 40]);
      for (const row of response.body.teams)
        expect(Object.keys(row).sort()).toEqual([
          "canManage",
          "id",
          "name",
          "orgUnitId",
          "orgUnitName",
        ]);
      if (role === "user" || role === "recruiter") {
        expect(response.body.departments).toEqual([]);
        expect(response.body.teams.every((row: { canManage: boolean }) => !row.canManage)).toBe(
          true
        );
        await client.post("/api/teams").send({ name: "Denied", orgUnitId: 10 }).expect(403);
        await client.patch("/api/teams/10").send({ name: "Denied", orgUnitId: 10 }).expect(403);
        await client.delete("/api/teams/10").expect(403);
      }
      expect(await snapshot()).toEqual(before);
    }
  );
  it("lists the selected team's active workforce, including employees without app access", async () => {
    const client = httpActor("UsEr", "user");
    await f.database.insert(s.disciplines).values({ id: 70, name: "Roster engineering" });
    await f.database.insert(s.competencies).values({ id: 70, name: "Systems", disciplineId: 70 });
    await f.database.insert(s.payBands).values({ id: 70, name: "Roster band" });
    await f.database.insert(s.roles).values({
      id: 70,
      name: "Roster systems role",
      title: "Systems Engineer",
      competencyId: 70,
      payBandId: 70,
    });
    await f.pool.query('UPDATE employees SET "roleId"=70 WHERE id=2');
    await f.pool.query('UPDATE employees SET "teamId"=30, "securityRole"=NULL WHERE id=1');
    await f.pool.query('UPDATE employees SET "teamId"=30, disabled=true WHERE id=3');
    await f.pool.query(
      'INSERT INTO employee_team_history ("employeeId","teamId","startedAt","endedAt","createdByEmployeeId") VALUES (4,30,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,1)'
    );
    const roster = await client.get("/api/teams/30/members").expect(200);
    expect(roster.headers["cache-control"]).toBe("no-store");
    expect(roster.body).toEqual([
      { id: 1, firstName: "Synthetic", lastName: "manager", title: null },
      { id: 2, firstName: "Synthetic", lastName: "report", title: "Systems Engineer" },
    ]);
    await f.pool.query('UPDATE employees SET "teamId"=40 WHERE id=2');
    expect((await client.get("/api/teams/30/members").expect(200)).body).toEqual([roster.body[0]]);
    await client.get("/api/teams/11/members").expect(200, []);
    await client.get("/api/teams/404/members").expect(404);
    await f.pool.query("UPDATE employees SET disabled=true WHERE id=5");
    await client.get("/api/teams/30/members").expect(403);
  });
  it("persists scoped manager create/edit/delete and administrator all-department writes", async () => {
    const store = createTeamStore(f.database);
    const row = await store.create({ name: " New child ", orgUnitId: 11 }, "MaNaGeR");
    expect((await store.list("manager")).teams).toContainEqual(row);
    expect(await store.update(row.id, { name: "Moved", orgUnitId: 10 }, "manager")).toMatchObject({
      name: "Moved",
      orgUnitId: 10,
    });
    expect(await store.remove(row.id, "manager")).toBe(true);
    const adminRow = await store.create({ name: "Admin unrelated", orgUnitId: 99 }, "admin");
    expect(await store.remove(adminRow.id, "admin")).toBe(true);
    expect((await snapshot()).audits.map((row) => [row.action, row.changedByEmployeeId])).toEqual([
      ["created", 1],
      ["updated", 1],
      ["deleted", 1],
      ["created", 3],
      ["deleted", 3],
    ]);
  });
  it("refuses roles, aliases and outside/reporting-only writes without row or audit changes", async () => {
    const store = createTeamStore(f.database),
      before = await snapshot();
    for (const username of ["user", "recruiter", "manager ", "mánager", "missing"]) {
      if (username !== "user" && username !== "recruiter")
        await expect(store.list(username)).rejects.toMatchObject({ status: 403 });
      await expect(store.create({ name: "Denied", orgUnitId: 10 }, username)).rejects.toMatchObject(
        { status: 403 }
      );
    }
    for (const id of [30, 40, 999]) {
      expect(await store.update(id, { name: "Denied", orgUnitId: 10 }, "manager")).toBeUndefined();
      expect(await store.remove(id, "manager")).toBe(false);
    }
    await expect(store.create({ name: "Denied", orgUnitId: 99 }, "manager")).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      store.update(10, { name: "Denied", orgUnitId: 99 }, "manager")
    ).rejects.toMatchObject({ status: 403 });
    expect(await snapshot()).toEqual(before);
  });
  it("returns safe name conflicts for actual unique-index create and edit failures", async () => {
    const store = createTeamStore(f.database),
      before = await snapshot();
    await expect(
      store.create({ name: "Granted team", orgUnitId: 10 }, "manager")
    ).rejects.toMatchObject({ status: 409, code: "team_name_conflict" });
    await expect(
      store.update(11, { name: "Granted team", orgUnitId: 11 }, "manager")
    ).rejects.toMatchObject({ status: 409, code: "team_name_conflict" });
    expect(await snapshot()).toEqual(before);
  });
  it.each([false, true])(
    "protects current members (disabled=%s) for move/delete while permitting rename",
    async (disabled) => {
      await f.pool.query('UPDATE employees SET "teamId"=10,disabled=$1 WHERE id=4', [disabled]);
      const store = createTeamStore(f.database),
        before = await snapshot();
      await expect(
        store.update(10, { name: "Moved", orgUnitId: 11 }, "manager")
      ).rejects.toMatchObject({ status: 409, code: "team_department_mismatch" });
      await expect(store.remove(10, "manager")).rejects.toMatchObject({
        status: 409,
        code: "team_in_use",
      });
      expect(await snapshot()).toEqual(before);
      expect(await store.update(10, { name: "Renamed", orgUnitId: 10 }, "manager")).toMatchObject({
        name: "Renamed",
      });
    }
  );
  it("protects historical team references", async () => {
    await f.pool.query(
      'INSERT INTO employee_team_history ("employeeId","teamId","startedAt","endedAt","createdByEmployeeId") VALUES (4,10,\'2026-01-01\',\'2026-02-01\',3)'
    );
    const before = await snapshot();
    await expect(createTeamStore(f.database).remove(10, "manager")).rejects.toMatchObject({
      status: 409,
      code: "team_in_use",
    });
    expect(await snapshot()).toEqual(before);
  });
  it.each(["create", "update", "remove"])(
    "rolls back actual %s when its transactional audit trigger fails",
    async (command) => {
      const before = await snapshot();
      await f.pool.query(
        "CREATE OR REPLACE FUNCTION team_audit_failure_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic team audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER team_audit_failure BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION team_audit_failure_function()"
      );
      try {
        const store = createTeamStore(f.database);
        const action =
          command === "create"
            ? () => store.create({ name: "Rollback", orgUnitId: 10 }, "manager")
            : command === "update"
              ? () => store.update(10, { name: "Rollback", orgUnitId: 10 }, "manager")
              : () => store.remove(10, "manager");
        await expect(action()).rejects.toMatchObject({
          cause: { message: "Synthetic team audit failure" },
        });
        expect(await snapshot()).toEqual(before);
      } finally {
        await f.pool.query("DROP TRIGGER team_audit_failure ON audit_events");
      }
    }
  );
  it("keeps scope and content in one actual repeatable-read snapshot across committed grant/content changes", async () => {
    let changed = false;
    const database = observedDatabase(async (sql) => {
      if (changed || !/from "employee_org_scope_grants"/.test(sql)) return;
      changed = true;
      await f.pool.query('DELETE FROM employee_org_scope_grants WHERE "employeeId"=1');
      await f.pool.query("UPDATE teams SET name='Committed newer name' WHERE id=10");
    });
    const response = await createTeamStore(database).list("manager");
    expect(changed).toBe(true);
    expect(response.teams).toContainEqual(
      expect.objectContaining({ id: 10, name: "Granted team", canManage: true })
    );
    expect(response.departments.map((row) => row.id)).toEqual([10, 11]);
    const next = await createTeamStore(f.database).list("manager");
    expect(next.teams.map((row) => row.id)).toEqual([10, 11, 30, 40]);
    expect(next.teams.every((row) => !row.canManage)).toBe(true);
    expect(next.departments).toEqual([]);
    expect(
      (await createTeamStore(f.database).list("admin")).teams.find((row) => row.id === 10)?.name
    ).toBe("Committed newer name");
  });
  it("rechecks authority after an observed organisation-control lock wait", async () => {
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM organisation_control WHERE id=1 FOR UPDATE");
    await blocker.query("UPDATE employees SET \"securityRole\"='recruiter' WHERE id=1");
    const before = await snapshot();
    const outcome = createTeamStore(f.database)
      .create({ name: "Denied after wait", orgUnitId: 10 }, "manager")
      .then(
        (value) => ({ value, error: undefined }),
        (error) => ({ value: undefined, error })
      );
    try {
      await waitFor(async () => {
        const { rows: rows } = await f.pool.query<RowDataPacket>(
          "SELECT 1 FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name ='organisation_control' LIMIT 1",
          [f.schemaName]
        );
        return rows.length > 0;
      });
      await blocker.query("COMMIT");
      expect((await outcome).error).toMatchObject({ status: 403 });
      expect(await snapshot()).toEqual(before);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await outcome;
    }
  }, 15000);
  it("protects an empty history reference set with real parent/FK locks under an RC session default", async () => {
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const connection = await f.pool.connect();
    const removerPid = Number(
      (await connection.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid
    );
    await connection.query("SET default_transaction_isolation TO 'READ COMMITTED'");
    const driver = new Proxy(connection, {
      get(target, key) {
        const method = Reflect.get(target, key);
        if (key === "query")
          return async (...args: unknown[]) => {
            const result = await Reflect.apply(method, target, args);
            const config = args[0] as string | { text: string };
            const sql = typeof config === "string" ? config : config.text;
            if (/from "employee_team_history".*for update$/.test(sql)) {
              entered();
              await gate;
            }
            return result;
          };
        return typeof method === "function" ? method.bind(target) : method;
      },
    });
    const database = drizzle(driver, { schema: s });
    const outcome = createTeamStore(database)
      .remove(10, "manager")
      .then(
        (value) => ({ value, error: undefined }),
        (error) => ({ value: undefined, error })
      );
    const writer = await f.pool.connect();
    let inserting: Promise<{ error?: { code?: string } }> | undefined;
    try {
      await Promise.race([
        ready,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("History range latch not reached")), 10000)
        ),
      ]);
      const writerPid = Number((await writer.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid);
      inserting = writer
        .query(
          'INSERT INTO employee_team_history ("employeeId","teamId","startedAt","createdByEmployeeId") VALUES (4,10,CURRENT_TIMESTAMP,3)'
        )
        .then(
          () => ({}),
          (error) => ({ error })
        );
      await waitFor(async () => {
        const wait = await f.pool.query("SELECT pg_blocking_pids($1) AS blockers", [writerPid]);
        return (wait.rows[0]!.blockers as number[]).includes(removerPid);
      });
      release();
      expect(await outcome).toEqual({ value: true, error: undefined });
      expect(await inserting).toMatchObject({ error: { code: "23503" } });
      expect(
        (await f.pool.query('SELECT id FROM employee_team_history WHERE "teamId"=10')).rows
      ).toEqual([]);
      expect((await snapshot()).teams.some((row) => row.id === 10)).toBe(false);
      expect((await snapshot()).audits).toContainEqual(
        expect.objectContaining({ entityType: "team", entityId: 10, action: "deleted" })
      );
    } finally {
      release();
      await outcome;
      await inserting;
      writer.release();
      connection.release();
    }
  }, 15000);
});
