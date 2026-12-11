import { postgresSnapshotRows } from "../../../__tests__/fixtures/postgresFixture.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { connectPostgres } from "../../../__tests__/fixtures/postgresFixture.js";
import { eq, sql } from "drizzle-orm";
import { appendFileSync } from "node:fs";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createApp } from "../../../http/app.js";
import { createAdminStore } from "../admin.js";
import { createEmployeeStore } from "../../people/employees.js";
import { createPostgresSnapshotDatabase } from "../../readSnapshot.js";
import { withOperationalScope } from "../../scope/operationalScope.js";
import * as s from "../../schema.js";
import type { db as productionDb } from "../../index.js";
const state = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
  checkDatabase: async () => true,
}));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
const groups = ["role", "team", "location", "status"] as const;
function evidence(value: unknown) {
  if (process.env.LOOKUP_AUTHORITY_EVIDENCE_PATH)
    appendFileSync(process.env.LOOKUP_AUTHORITY_EVIDENCE_PATH, `${JSON.stringify(value)}\n`);
}
type Database = typeof productionDb;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
const gate = () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

/** Real transactions/SQL; this gate delays commit, never substitutes authority. */
function beforeCommit(database: Database, pause: (tx: Transaction) => Promise<void>): Database {
  return new Proxy(database, {
    get(target, key, receiver) {
      if (key === "transaction")
        return (
          action: (tx: Transaction) => Promise<unknown>,
          options: Parameters<Database["transaction"]>[1]
        ) =>
          target.transaction(async (tx) => {
            const result = await action(tx);
            await pause(tx);
            return result;
          }, options);
      return Reflect.get(target, key, receiver);
    },
  });
}

describe.skipIf(!url)("lookup delete fresh authority on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let actor: number,
    band: number,
    competency: number,
    sequence = 0;
  let app: ReturnType<typeof createApp>;
  let writerPause: ((tx: Transaction) => Promise<void>) | undefined;
  const insert = async (query: PromiseLike<Array<{ id: number }>>) => Number((await query)[0].id);
  const stale = () => ({
    actorEmployeeId: actor,
    isAdministrator: true,
    employeeIds: [actor],
    orgUnitIds: [1],
  });
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    const controlUrl = new URL(url!);
    controlUrl.pathname = `/${f.schemaName}`;
    state.database = createPostgresSnapshotDatabase(f.pool, () =>
      connectPostgres({ connectionString: controlUrl.href, connectionTimeoutMillis: 5000 })
    );
    actor = await insert(
      f.database
        .insert(s.employees)
        .values({
          namecode: "lookup-race-admin",
          firstName: "Synthetic",
          lastName: "Actor",
          securityRole: "admin",
          orgUnitId: 1,
        })
        .returning()
    );
    await insert(
      f.database
        .insert(s.employees)
        .values({
          namecode: "lookup-race-custodian",
          firstName: "Synthetic",
          lastName: "Custodian",
          securityRole: "admin",
          orgUnitId: 1,
        })
        .returning()
    );
    band = await insert(
      f.database.insert(s.payBands).values({ name: "Synthetic authority band" }).returning()
    );
    const discipline = await insert(
      f.database
        .insert(s.disciplines)
        .values({ name: "Synthetic authority discipline" })
        .returning()
    );
    competency = await insert(
      f.database
        .insert(s.competencies)
        .values({ name: "Synthetic authority competency", disciplineId: discipline })
        .returning()
    );
    app = createApp({
      authenticate: (req, _res, next) =>
        req.logIn({ uid: String(req.body.username), authorizedByGroupSearch: true }, next),
      employeeStore: createEmployeeStore(
        beforeCommit(f.database, async (tx) => {
          await writerPause?.(tx);
        })
      ),
    });
    evidence({
      kind: "fixture",
      schema: f.schemaName,
      engine: (await f.pool.query("SELECT VERSION() version")).rows,
    });
  }, 120000);
  afterAll(async () => {
    await f?.cleanup();
    evidence({ kind: "cleanup", schema: f?.schemaName, dropped: true });
  });
  async function login(username: string) {
    const agent = request.agent(app);
    await agent.post("/api/auth/login").send({ username, password: "synthetic-only" }).expect(200);
    return agent;
  }
  async function team() {
    return insert(
      f.database
        .insert(s.teams)
        .values({ name: `Synthetic authority team ${++sequence}`, orgUnitId: 1 })
        .returning()
    );
  }
  async function lookup(group: (typeof groups)[number]) {
    const name = `Synthetic authority ${group} ${++sequence}`;
    const store = createAdminStore(f.database);
    const target =
      group === "role"
        ? await insert(
            f.database
              .insert(s.roles)
              .values({ name, title: name, competencyId: competency, payBandId: band })
              .returning()
          )
        : group === "team"
          ? await team()
          : group === "location"
            ? await insert(f.database.insert(s.locations).values({ name }).returning())
            : await insert(
                f.database.insert(s.rarStatuses).values({ name, sortOrder: 0 }).returning()
              );
    return {
      target,
      remove:
        group === "role"
          ? store.removeRole
          : group === "team"
            ? store.removeTeam
            : group === "location"
              ? store.removeLocation
              : store.removeStatus,
      table:
        group === "role"
          ? s.roles
          : group === "team"
            ? s.teams
            : group === "location"
              ? s.locations
              : s.rarStatuses,
    };
  }
  async function resetActor() {
    await f.database
      .update(s.employees)
      .set({ securityRole: "admin", disabled: false })
      .where(eq(s.employees.id, actor));
  }
  /** Complete all-table row snapshots, including all references and audit. */
  async function snapshot(connection: Pick<Database, "execute"> = f.database) {
    const { rows: tables } = await connection.execute(
      sql`SELECT table_name name FROM information_schema.tables WHERE current_database()=${f.schemaName} AND table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`
    );
    const result: Record<string, Array<Record<string, unknown>>> = {};
    for (const { name } of tables as unknown as Array<{ name: string }>) {
      if (!/^[a-zA-Z0-9_]+$/.test(name)) throw new Error("Unexpected owned table name");
      const rows = postgresSnapshotRows(
        await connection.execute(sql.raw(`SELECT * FROM "${name}"`))
      );
      result[name] = (JSON.parse(JSON.stringify(rows)) as Array<Record<string, unknown>>).sort(
        (a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))
      );
    }
    return result;
  }
  async function waiter(table: string, finished: () => boolean = () => false) {
    for (let i = 0; i < 200; i++) {
      const { rows: rows } = await f.pool.query(
        'SELECT waiting.pid "transactionId", relation.name "tableName", pg_blocking_pids(waiting.pid) AS "blockerPids" FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from \'(?i)(?:from|into|update) "?([a-z_]+)\') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type=\'Lock\' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name =$2',
        [f.schemaName, table]
      );
      if ((rows as unknown[]).length) {
        evidence({ kind: "waiter", schema: f.schemaName, table, rows });
        return rows;
      }
      if (finished()) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`No actual owned engine waiter on ${table}`);
  }

  it.each(groups)(
    "direct %s consumer waits for current employee authority and rejects committed revocation with complete persisted state unchanged",
    async (group) => {
      await resetActor();
      const { target, remove, table } = await lookup(group),
        blocker = await f.pool.connect();
      const expected = await snapshot();
      expected.employees!.find((row) => row.id === actor)!.securityRole = "user";
      await blocker.query("BEGIN");
      await blocker.query("UPDATE employees SET \"securityRole\"='user' WHERE id=$1", [actor]);
      let finished = false;
      const deletion = withOperationalScope(stale(), () => remove(target, "lookup-race-admin"))
        .then(
          (value) => ({ value, error: undefined }),
          (error) => ({ value: undefined, error: error as { status: number; code: string } })
        )
        .finally(() => {
          finished = true;
        });
      try {
        await waiter("employees", () => finished);
        // A holds control, so a normal B writer cannot pass it. This earlier
        // employee-row owner commits before A obtains its current locking read.
        await blocker.query("COMMIT");
        expect(await deletion).toMatchObject({
          error: { status: 403, code: "operational_action_denied" },
        });
        expect(await snapshot()).toEqual(expected);
        expect(await f.database.select().from(table).where(eq(table.id, target))).toHaveLength(1);
        evidence({
          kind: "employee-wait-revocation",
          group,
          status: 403,
          completePersistedSnapshotUnchanged: true,
        });
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await deletion;
      }
    },
    15000
  );

  it("HTTP deletion waits behind a normal HTTP revoker's control lock, then denies stale guard authority without any persisted changes", async () => {
    await resetActor();
    const target = await team();
    const a = await login("lookup-race-admin"),
      b = await login("lookup-race-custodian");
    const ready = gate(),
      release = gate();
    let expected: Awaited<ReturnType<typeof snapshot>> | undefined;
    writerPause = async (tx) => {
      expected = await snapshot(tx);
      ready.release();
      await release.promise;
    };
    const revoke = b
      .patch(`/api/employees/${actor}/security-role`)
      .send({
        securityRole: "user",
        expected: { securityRole: "admin", specialistAssignments: [] },
      })
      .then((response) => response);
    let deletion: Promise<request.Response> | undefined;
    try {
      await ready.promise;
      // Guard reads the still-committed admin. Only fresh store authority can deny.
      let finished = false;
      const pending = a
        .delete(`/api/admin/teams/${target}`)
        .then((response) => response)
        .finally(() => {
          finished = true;
        });
      deletion = pending;
      await waiter("organisation_control", () => finished);
      release.release();
      expect((await revoke).status).toBe(200);
      const response = await pending;
      expect(response.status).toBe(403);
      expect(response.body).toEqual({
        error: "Current action authority is required",
        code: "operational_action_denied",
      });
      expect(await snapshot()).toEqual(expected);
      evidence({
        kind: "http-control-wait-revocation",
        revokeStatus: 200,
        deleteStatus: 403,
        completePersistedSnapshotUnchanged: true,
      });
    } finally {
      release.release();
      writerPause = undefined;
      await Promise.allSettled([revoke, ...(deletion ? [deletion] : [])]);
    }
  }, 20000);

  it("an authorised HTTP deletion holds authority during its team wait, so a later HTTP revoker waits legally and only the next deletion is denied", async () => {
    await resetActor();
    const target = await team(),
      untouched = await team();
    const a = await login("lookup-race-admin"),
      b = await login("lookup-race-custodian");
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM teams WHERE id=$1 FOR UPDATE", [target]);
    const before = await snapshot();
    const deletion = a.delete(`/api/admin/teams/${target}`).then((response) => response);
    let revoke: Promise<request.Response> | undefined;
    try {
      const resourceWait = await waiter("teams");
      const { rows: locks } = await f.pool.query(
        "SELECT c.relname AS \"tableName\",l.mode FROM pg_locks l JOIN pg_class c ON c.oid=l.relation JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.datname=$1 AND l.pid=$2 AND l.granted AND c.relname IN ('organisation_control','employees')",
        [f.schemaName, resourceWait[0]!.transactionId]
      );
      expect(locks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tableName: "organisation_control", mode: "RowShareLock" }),
          expect.objectContaining({ tableName: "employees", mode: "RowShareLock" }),
        ])
      );
      evidence({ kind: "authority-held-during-domain-wait", locks });
      let revocationFinished = false;
      revoke = b
        .patch(`/api/employees/${actor}/security-role`)
        .send({
          securityRole: "user",
          expected: { securityRole: "admin", specialistAssignments: [] },
        })
        .then((response) => response)
        .finally(() => {
          revocationFinished = true;
        });
      await waiter("organisation_control", () => revocationFinished);
      // Do not expect B to commit through A's correctly held authority locks.
      await blocker.query("COMMIT");
      expect((await deletion).status).toBe(204);
      expect((await revoke).status).toBe(200);
      const after = await snapshot();
      const expected = structuredClone(before);
      expected.teams = expected.teams!.filter((row) => row.id !== target);
      expected.employees!.find((row) => row.id === actor)!.securityRole = "user";
      const added = after.audit_events!.filter(
        (row) => !before.audit_events!.some((old) => old.id === row.id)
      );
      expect(added).toHaveLength(2);
      expect(added).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            entityType: "team",
            entityId: target,
            action: "deleted",
            changedBy: "lookup-race-admin",
            details: before.teams!.find((row) => row.id === target),
          }),
          expect.objectContaining({
            entityType: "employee",
            entityId: actor,
            action: "security_role_changed",
            changedBy: "lookup-race-custodian",
            details: {
              before: "admin",
              after: "user",
              assignmentsBefore: [],
              assignmentsAfter: [],
            },
          }),
        ])
      );
      expected.audit_events = [...before.audit_events!, ...added].sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b))
      );
      expect(after).toEqual(expected);
      await a.delete(`/api/admin/teams/${untouched}`).expect(403);
      expect(await snapshot()).toEqual(after);
      evidence({
        kind: "domain-wait-serialisation",
        deleteStatus: 204,
        laterRevokeStatus: 200,
        nextDeleteStatus: 403,
        fullPersistedDeltaVerified: true,
      });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled([deletion, ...(revoke ? [revoke] : [])]);
    }
  }, 20000);

  it.each(groups)(
    "%s delete audit failure rolls back every persisted row, safe HTTP error, then authorised deletion succeeds",
    async (group) => {
      await resetActor();
      const { target, remove } = await lookup(group);
      const before = await snapshot();
      await f.pool.query(
        "CREATE OR REPLACE FUNCTION lookup_authority_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic lookup authority audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER lookup_authority_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION lookup_authority_fail_function()"
      );
      try {
        await expect(remove(target, "lookup-race-admin")).rejects.toMatchObject({
          cause: { message: "Synthetic lookup authority audit failure" },
        });
        expect(await snapshot()).toEqual(before);
        const a = await login("lookup-race-admin");
        const path = group === "status" ? "statuses" : `${group}s`;
        const response = await a.delete(`/api/admin/${path}/${target}`);
        expect(response.status).toBe(500);
        expect(response.body).toEqual({
          error: "Unable to complete the request. Please try again later.",
        });
        expect(await snapshot()).toEqual(before);
      } finally {
        await f.pool.query("DROP TRIGGER lookup_authority_fail ON audit_events");
      }
      expect(await remove(target, "LOOKUP-RACE-ADMIN")).toBe(true);
      const after = await snapshot(),
        expected = structuredClone(before);
      const name = group === "status" ? "rar_statuses" : `${group}s`;
      expected[name] = expected[name]!.filter((row) => row.id !== target);
      const added = after.audit_events!.filter(
        (row) => !before.audit_events!.some((old) => old.id === row.id)
      );
      expect(added).toMatchObject([
        {
          entityType: group === "status" ? "rar_status" : group,
          entityId: target,
          action: "deleted",
          changedBy: "LOOKUP-RACE-ADMIN",
          details: before[name]!.find((row) => row.id === target),
        },
      ]);
      expected.audit_events = [...before.audit_events!, ...added].sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b))
      );
      expect(after).toEqual(expected);
      expect(await remove(target, "lookup-race-admin")).toBe(false);
      expect(await snapshot()).toEqual(after);
      evidence({
        kind: "audit-rollback-and-success",
        group,
        failureStatus: 500,
        completeRollbackVerified: true,
        authorisedSuccess: true,
        missingRowNoChanges: true,
      });
    },
    20000
  );

  it("retains real parent/FK history-reference protection with RC session defaults, and audit failure rolls everything back", async () => {
    await resetActor();
    const { target } = await lookup("role"),
      before = await snapshot();
    // Parent locks and restrictive FKs must protect even an empty reference set.
    const connections = await Promise.all(Array.from({ length: 6 }, () => f.pool.connect()));
    for (const connection of connections) {
      await connection.query("SET default_transaction_isolation TO 'READ COMMITTED'");
      connection.release();
    }
    const ready = gate(),
      release = gate();
    const database = new Proxy(f.database, {
      get(database, key, receiver) {
        if (key === "transaction")
          return (
            action: (tx: Transaction) => Promise<unknown>,
            options: Parameters<Database["transaction"]>[1]
          ) => {
            expect(options).toEqual({ isolationLevel: "read committed" });
            return database.transaction(
              (tx) =>
                action(
                  new Proxy(tx, {
                    get(transaction, property, targetReceiver) {
                      if (property === "delete")
                        return (table: Parameters<Transaction["delete"]>[0]) => ({
                          where: async (
                            predicate: Parameters<ReturnType<Transaction["delete"]>["where"]>[0]
                          ) => {
                            // All lookup/reference locking SELECTs have executed on the engine.
                            ready.release();
                            await release.promise;
                            return transaction.delete(table).where(predicate);
                          },
                        });
                      return Reflect.get(transaction, property, targetReceiver);
                    },
                  })
                ),
              options
            );
          };
        return Reflect.get(database, key, receiver);
      },
    });
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION lookup_rr_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic RR lookup audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER lookup_rr_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION lookup_rr_audit_fail_function()"
    );
    const deletion = createAdminStore(database)
      .removeRole(target, "lookup-race-admin")
      .then(
        (value) => ({ value, error: undefined }),
        (error) => ({ value: undefined, error })
      );
    const writer = await f.pool.connect();
    await writer.query("BEGIN");
    let inserting: Promise<unknown> | undefined;
    try {
      await ready.promise;
      let finished = false;
      inserting = writer
        .query(
          'INSERT INTO employee_role_history ("employeeId","roleId","startedAt","createdByEmployeeId") VALUES($1,$2,CURRENT_TIMESTAMP,$1)',
          [actor, target]
        )
        .finally(() => {
          finished = true;
        });
      await waiter("employee_role_history", () => finished);
      release.release();
      expect(await deletion).toMatchObject({
        error: { cause: { message: "Synthetic RR lookup audit failure" } },
      });
      await inserting;
      await writer.query("ROLLBACK");
      expect(await snapshot()).toEqual(before);
      evidence({
        kind: "parent-fk-history-reference",
        sessionDefault: "READ COMMITTED",
        explicitTransaction: "READ COMMITTED",
        realHistoryInsertWaited: true,
        completeAuditRollbackVerified: true,
      });
    } finally {
      release.release();
      await deletion;
      if (inserting) await inserting;
      await writer.query("ROLLBACK");
      writer.release();
      await f.pool.query("DROP TRIGGER lookup_rr_audit_fail ON audit_events");
    }
  }, 20000);
});
