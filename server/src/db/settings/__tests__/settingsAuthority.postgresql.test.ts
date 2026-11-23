import { postgresSnapshotRows } from "../../../__tests__/fixtures/postgresFixture.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { connectPostgres } from "../../../__tests__/fixtures/postgresFixture.js";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { readTeamAnalytics } from "../../capability/capabilityAnalytics.js";
import { appendFileSync } from "node:fs";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createApp } from "../../../http/app.js";
import { createAdminStore, createCapabilityBenchmarkStore } from "../admin.js";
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

function evidence(value: unknown) {
  if (process.env.SETTINGS_AUTHORITY_EVIDENCE_PATH)
    appendFileSync(process.env.SETTINGS_AUTHORITY_EVIDENCE_PATH, `${JSON.stringify(value)}\n`);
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

describe.skipIf(!url)("global settings fresh authority on owned PostgreSQL", () => {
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
          namecode: "settings-race-admin",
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
          namecode: "settings-race-custodian",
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
  async function location() {
    return insert(
      f.database
        .insert(s.locations)
        .values({ name: `Synthetic settings location ${++sequence}` })
        .returning()
    );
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

  it("HTTP update waits behind a normal HTTP revoker's control lock, then denies stale guard authority without any persisted changes", async () => {
    await resetActor();
    const target = await location();
    const a = await login("settings-race-admin"),
      b = await login("settings-race-custodian");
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
      .send({ securityRole: "user" })
      .then((response) => response);
    let update: Promise<request.Response> | undefined;
    try {
      await ready.promise;
      // Guard reads the still-committed admin. Only fresh store authority can deny.
      let finished = false;
      const pending = a
        .patch(`/api/admin/locations/${target}`)
        .send({ name: "Synthetic legitimate rename" })
        .then((response) => response)
        .finally(() => {
          finished = true;
        });
      update = pending;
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
        updateStatus: 403,
        completePersistedSnapshotUnchanged: true,
      });
    } finally {
      release.release();
      writerPause = undefined;
      await Promise.allSettled([revoke, ...(update ? [update] : [])]);
    }
  }, 20000);

  it("an authorised HTTP update holds authority during its location wait, so a later HTTP revoker waits legally and only the next update is denied", async () => {
    await resetActor();
    const target = await location();
    const a = await login("settings-race-admin"),
      b = await login("settings-race-custodian");
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM locations WHERE id=$1 FOR UPDATE", [target]);
    const before = await snapshot();
    const update = a
      .patch(`/api/admin/locations/${target}`)
      .send({ name: "Synthetic legitimate rename" })
      .then((response) => response);
    let revoke: Promise<request.Response> | undefined;
    try {
      const resourceWait = await waiter("locations");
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
        .send({ securityRole: "user" })
        .then((response) => response)
        .finally(() => {
          revocationFinished = true;
        });
      await waiter("organisation_control", () => revocationFinished);
      // Do not expect B to commit through A's correctly held authority locks.
      await blocker.query("COMMIT");
      expect((await update).status).toBe(200);
      expect((await revoke).status).toBe(200);
      const after = await snapshot();
      const expected = structuredClone(before);
      expected.locations!.find((row) => row.id === target)!.name = "Synthetic legitimate rename";
      expected.employees!.find((row) => row.id === actor)!.securityRole = "user";
      const added = after.audit_events!.filter(
        (row) => !before.audit_events!.some((old) => old.id === row.id)
      );
      expect(added).toHaveLength(2);
      expect(added).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            entityType: "location",
            entityId: target,
            action: "updated",
            changedBy: "settings-race-admin",
            details: {
              before: before.locations!.find((row) => row.id === target),
              after: { name: "Synthetic legitimate rename" },
            },
          }),
          expect.objectContaining({
            entityType: "employee",
            entityId: actor,
            action: "security_role_changed",
            changedBy: "settings-race-custodian",
            details: { before: "admin", after: "user" },
          }),
        ])
      );
      expected.audit_events = [...before.audit_events!, ...added].sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b))
      );
      expect(after).toEqual(expected);
      await a
        .patch(`/api/admin/locations/${target}`)
        .send({ name: "Synthetic denied rename" })
        .expect(403);
      expect(await snapshot()).toEqual(after);
      evidence({
        kind: "domain-wait-serialisation",
        updateStatus: 200,
        laterRevokeStatus: 200,
        nextUpdateStatus: 403,
        fullPersistedDeltaVerified: true,
      });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled([update, ...(revoke ? [revoke] : [])]);
    }
  }, 20000);
  async function operation(name: string, user = "SETTINGS-RACE-ADMIN") {
    const store = createAdminStore(f.database);
    const freshName = `Synthetic settings ${name} ${++sequence}`;
    const roleInput = {
      name: freshName,
      title: "Synthetic",
      competencyId: competency,
      payBandId: band,
    };
    const role = async () => insert(f.database.insert(s.roles).values(roleInput).returning());
    const type = (await f.database.select().from(s.interviewTypes).limit(1))[0]!;
    const loc = await location();
    const room = async () =>
      insert(
        f.database.insert(s.locationRooms).values({ locationId: loc, name: freshName }).returning()
      );
    const requirement = async () =>
      insert(
        f.database
          .insert(s.interviewPanelRequirements)
          .values({ interviewTypeId: type.id, roleId: await role(), minCount: 1 })
          .returning()
      );
    const status = async () =>
      insert(
        f.database.insert(s.rarStatuses).values({ name: freshName, sortOrder: 0 }).returning()
      );
    const discipline = async () =>
      insert(f.database.insert(s.disciplines).values({ name: freshName }).returning());
    const classification = createAdminStore(f.database);
    switch (name) {
      case "createRole":
        return {
          run: () => store.createRole(roleInput, user),
          table: "roles",
          action: "created",
          entity: "role",
        };
      case "updateRole": {
        const id = await role();
        return {
          run: () => store.updateRole(id, { ...roleInput, title: "Synthetic renamed" }, user),
          table: "roles",
          action: "updated",
          entity: "role",
        };
      }
      case "createLocation":
        return {
          run: () => store.createLocation({ name: freshName }, user),
          table: "locations",
          action: "created",
          entity: "location",
        };
      case "updateLocation":
        return {
          run: () => store.updateLocation(loc, { name: freshName }, user),
          table: "locations",
          action: "updated",
          entity: "location",
        };
      case "setLocationHours":
        return {
          run: () =>
            store.setLocationHours(
              loc,
              { timeZone: "UTC", opensAt: "08:00", closesAt: "19:00" },
              user
            ),
          table: "locations",
          action: "hours_changed",
          entity: "location",
        };
      case "setInterviewTypeDuration":
        return {
          run: () => store.setInterviewTypeDuration(type.id, 90, user),
          table: "interview_types",
          action: "duration_changed",
          entity: "interview_type",
        };
      case "createRoom":
        return {
          run: () => store.createRoom(loc, { name: freshName }, user),
          table: "rooms",
          action: "created",
          entity: "location_room",
        };
      case "updateRoom": {
        const id = await room();
        return {
          run: () => store.updateRoom(id, { name: `${freshName} renamed` }, user),
          table: "rooms",
          action: "updated",
          entity: "location_room",
        };
      }
      case "removeRoom": {
        const id = await room();
        return {
          run: () => store.removeRoom(id, user),
          table: "rooms",
          action: "deleted",
          entity: "location_room",
        };
      }
      case "createPanelRequirement": {
        const roleId = await role();
        return {
          run: () => store.createPanelRequirement(type.id, { roleId, minCount: 2 }, user),
          table: "interview_panel_requirements",
          action: "created",
          entity: "interview_panel_requirement",
        };
      }
      case "updatePanelRequirement": {
        const id = await requirement(),
          [existing] = await f.database
            .select()
            .from(s.interviewPanelRequirements)
            .where(eq(s.interviewPanelRequirements.id, id));
        return {
          run: () =>
            store.updatePanelRequirement(id, { roleId: existing!.roleId, minCount: 2 }, user),
          table: "interview_panel_requirements",
          action: "updated",
          entity: "interview_panel_requirement",
        };
      }
      case "removePanelRequirement": {
        const id = await requirement();
        return {
          run: () => store.removePanelRequirement(id, user),
          table: "interview_panel_requirements",
          action: "deleted",
          entity: "interview_panel_requirement",
        };
      }
      case "createStatus":
        return {
          run: () => store.createStatus({ name: freshName, sortOrder: 0, stage: "end" }, user),
          table: "rar_statuses",
          action: "created",
          entity: "rar_status",
        };
      case "updateStatus": {
        const id = await status();
        return {
          run: () =>
            store.updateStatus(
              id,
              { name: `${freshName} renamed`, sortOrder: 1, stage: "end" },
              user
            ),
          table: "rar_statuses",
          action: "updated",
          entity: "rar_status",
        };
      }
      case "benchmark": {
        const id = await role();
        return {
          run: () =>
            createCapabilityBenchmarkStore(f.database).updateBenchmark(
              id,
              { frameworkVersionId: null, settings: [], version: 1 },
              user
            ),
          table: "role_capability_settings",
          action: "analytics_benchmark_updated",
          entity: "role",
        };
      }
      case "createPayBand":
        return {
          run: () => classification.createPayBand({ name: freshName }, user),
          table: "pay_bands",
          action: "created",
          entity: "pay_band",
        };
      case "updatePayBand": {
        const id = await insert(
          f.database.insert(s.payBands).values({ name: freshName }).returning()
        );
        return {
          run: () => classification.updatePayBand(id, { name: `${freshName} renamed` }, user),
          table: "pay_bands",
          action: "updated",
          entity: "pay_band",
        };
      }
      case "removePayBand": {
        const id = await insert(
          f.database.insert(s.payBands).values({ name: freshName }).returning()
        );
        return {
          run: () => classification.removePayBand(id, user),
          table: "pay_bands",
          action: "deleted",
          entity: "pay_band",
        };
      }
      case "createDiscipline":
        return {
          run: () => classification.createDiscipline({ name: freshName }, user),
          table: "disciplines",
          action: "created",
          entity: "discipline",
        };
      case "updateDiscipline": {
        const id = await discipline();
        return {
          run: () => classification.updateDiscipline(id, { name: `${freshName} renamed` }, user),
          table: "disciplines",
          action: "updated",
          entity: "discipline",
        };
      }
      case "removeDiscipline": {
        const id = await discipline();
        return {
          run: () => classification.removeDiscipline(id, user),
          table: "disciplines",
          action: "deleted",
          entity: "discipline",
        };
      }
      case "createCompetency": {
        const disciplineId = await discipline();
        return {
          run: () => classification.createCompetency({ name: freshName, disciplineId }, user),
          table: "competencies",
          action: "created",
          entity: "competency",
        };
      }
      case "updateCompetency": {
        const disciplineId = await discipline(),
          id = await insert(
            f.database.insert(s.competencies).values({ name: freshName, disciplineId }).returning()
          );
        return {
          run: () =>
            classification.updateCompetency(
              id,
              { name: `${freshName} renamed`, disciplineId },
              user
            ),
          table: "competencies",
          action: "updated",
          entity: "competency",
        };
      }
      case "removeCompetency": {
        const disciplineId = await discipline(),
          id = await insert(
            f.database.insert(s.competencies).values({ name: freshName, disciplineId }).returning()
          );
        return {
          run: () => classification.removeCompetency(id, user),
          table: "competencies",
          action: "deleted",
          entity: "competency",
        };
      }
      default:
        throw new Error(`Unknown settings operation ${name}`);
    }
  }

  const operations = [
    "createRole",
    "updateRole",
    "createLocation",
    "updateLocation",
    "setLocationHours",
    "setInterviewTypeDuration",
    "createRoom",
    "updateRoom",
    "removeRoom",
    "createPanelRequirement",
    "updatePanelRequirement",
    "removePanelRequirement",
    "createStatus",
    "updateStatus",
    "benchmark",
    "createPayBand",
    "updatePayBand",
    "removePayBand",
    "createDiscipline",
    "updateDiscipline",
    "removeDiscipline",
    "createCompetency",
    "updateCompetency",
    "removeCompetency",
  ];
  it.each(operations)(
    "%s exact engine audit failure fully rolls back, then case-only active actor commits business change and one audit",
    async (name) => {
      await resetActor();
      const op = await operation(name),
        before = await snapshot();
      await f.pool.query(
        "CREATE OR REPLACE FUNCTION settings_authority_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic settings authority audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER settings_authority_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION settings_authority_audit_fail_function()"
      );
      try {
        await expect(op.run()).rejects.toMatchObject({
          cause: { message: "Synthetic settings authority audit failure" },
        });
        expect(await snapshot()).toEqual(before);
      } finally {
        await f.pool.query("DROP TRIGGER settings_authority_audit_fail ON audit_events");
      }
      const result = await op.run();
      if (result && typeof result === "object" && "status" in result)
        expect(result.status).toBe("ok");
      const after = await snapshot(),
        added = after.audit_events!.filter(
          (row) => !before.audit_events!.some((old) => old.id === row.id)
        );
      expect(added).toHaveLength(1);
      expect(added[0]).toMatchObject({
        entityType: op.entity,
        action: op.action,
        changedBy: "SETTINGS-RACE-ADMIN",
      });
      expect(after[op.table]).not.toEqual(before[op.table]);
      const expected = structuredClone(before);
      expected[op.table] = after[op.table]!;
      if (["createRole", "updateRole", "benchmark"].includes(name))
        expected.role_capability_settings = after.role_capability_settings!;
      expected.audit_events = [...before.audit_events!, ...added].sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b))
      );
      expect(after).toEqual(expected);
      evidence({
        kind: "settings-audit-rollback-and-case-only-success",
        name,
        completeRollback: true,
        exactlyOneAudit: true,
      });
    },
    20000
  );
  it.each([
    "createLocation",
    "updateLocation",
    "removeRoom",
    "setInterviewTypeDuration",
    "updateRole",
    "benchmark",
    "createPayBand",
  ])(
    "%s direct engine consumer rejects invalid current identities/tiers despite old administrator scope",
    async (name) => {
      const identities = [
        { username: "unknown-settings-actor", role: "admin" as const, disabled: false },
        { username: "", role: "admin" as const, disabled: false },
        { username: "settings-race-admin ", role: "admin" as const, disabled: false },
        { username: "séttings-race-admin", role: "admin" as const, disabled: false },
        { username: "settings-race-admin", role: "admin" as const, disabled: true },
        ...([null, "user", "recruiter", "manager"] as const).map((role) => ({
          username: "settings-race-admin",
          role,
          disabled: false,
        })),
      ];
      for (const identity of identities) {
        await resetActor();
        const op = await operation(name, identity.username);
        await f.database
          .update(s.employees)
          .set({ securityRole: identity.role, disabled: identity.disabled })
          .where(eq(s.employees.id, actor));
        const before = await snapshot();
        await expect(withOperationalScope(stale(), op.run)).rejects.toMatchObject({ status: 403 });
        expect(await snapshot()).toEqual(before);
      }
      await resetActor();
      evidence({
        kind: "direct-engine-invalid-authority",
        name,
        rejectedIdentities: identities.length,
        fullStateUnchanged: true,
      });
    },
    30000
  );

  it("an exact real audit failure returns safe HTTP500, not a successful partial location update", async () => {
    await resetActor();
    const id = await location(),
      a = await login("settings-race-admin"),
      before = await snapshot();
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION settings_http_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic HTTP settings audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER settings_http_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION settings_http_audit_fail_function()"
    );
    try {
      await expect(
        createAdminStore(f.database).updateLocation(
          id,
          { name: "Synthetic rollback" },
          "settings-race-admin"
        )
      ).rejects.toMatchObject({ cause: { message: "Synthetic HTTP settings audit failure" } });
      const response = await a
        .patch(`/api/admin/locations/${id}`)
        .send({ name: "Synthetic rollback" });
      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        error: "Unable to complete the request. Please try again later.",
      });
      expect(await snapshot()).toEqual(before);
    } finally {
      await f.pool.query("DROP TRIGGER settings_http_audit_fail ON audit_events");
    }
  });

  it("retains missing-row, duplicate, in-use, and exact FK failure semantics without extra audit", async () => {
    await resetActor();
    const store = createAdminStore(f.database),
      user = "settings-race-admin",
      loc = await location();
    const room = await insert(
      f.database
        .insert(s.locationRooms)
        .values({ locationId: loc, name: "Synthetic duplicate room" })
        .returning()
    );
    const type = (await f.database.select().from(s.interviewTypes).limit(1))[0]!;
    const role = await insert(
      f.database
        .insert(s.roles)
        .values({
          name: `Synthetic semantic role ${++sequence}`,
          title: "Synthetic",
          competencyId: competency,
          payBandId: band,
        })
        .returning()
    );
    const line = await insert(
      f.database
        .insert(s.interviewPanelRequirements)
        .values({ interviewTypeId: type.id, roleId: role, minCount: 1 })
        .returning()
    );
    const before = await snapshot(),
      missing = 4000000000;
    expect(
      await store.updateLocation(missing, { name: "Synthetic missing" }, user)
    ).toBeUndefined();
    expect(
      await store.setLocationHours(
        missing,
        { timeZone: "UTC", opensAt: "09:00", closesAt: "17:00" },
        user
      )
    ).toBeUndefined();
    expect(await store.setInterviewTypeDuration(missing, 30, user)).toBeUndefined();
    expect(
      await store.updateStatus(
        missing,
        { name: "Synthetic missing", sortOrder: 0, stage: "start" },
        user
      )
    ).toBeUndefined();
    expect(await store.createRoom(missing, { name: "Synthetic missing" }, user)).toEqual({
      status: "no_location",
    });
    expect(await store.updateRoom(missing, { name: "Synthetic missing" }, user)).toEqual({
      status: "not_found",
    });
    expect(await store.removeRoom(missing, user)).toEqual({ status: "not_found" });
    expect(await store.createRoom(loc, { name: "Synthetic duplicate room" }, user)).toEqual({
      status: "duplicate",
    });
    expect(
      await store.createPanelRequirement(missing, { roleId: role, minCount: 1 }, user)
    ).toEqual({ status: "no_type" });
    expect(
      await store.createPanelRequirement(type.id, { roleId: role, minCount: 1 }, user)
    ).toEqual({ status: "duplicate" });
    expect(
      await store.updatePanelRequirement(missing, { roleId: role, minCount: 1 }, user)
    ).toEqual({ status: "not_found" });
    expect(await store.removePanelRequirement(missing, user)).toBe(false);
    expect(await store.removePayBand(band, user)).toMatchObject({ status: "in_use" });
    expect(
      await store.createPayBand(
        {
          name: (await f.database.select().from(s.payBands).where(eq(s.payBands.id, band)))[0]!
            .name,
        },
        user
      )
    ).toEqual({ status: "duplicate" });
    await expect(
      store.createRole(
        {
          name: "Synthetic invalid FK",
          title: "Synthetic",
          competencyId: missing,
          payBandId: band,
        },
        user
      )
    ).rejects.toMatchObject({ cause: { code: "23503" } });
    expect(await snapshot()).toEqual(before);
    expect((await store.updateRoom(room, { name: "Synthetic duplicate room" }, user)).status).toBe(
      "ok"
    );
    await expect(
      store.updatePanelRequirement(line, { roleId: missing, minCount: 1 }, user)
    ).rejects.toMatchObject({ status: 400, code: "invalid_role" });
  });
  it("real audit-column truncation cannot produce HTTP success or any partial business mutation", async () => {
    await resetActor();
    const id = await location(),
      a = await login("settings-race-admin"),
      before = await snapshot();
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION settings_audit_truncation_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN NEW.\"changedBy\" := REPEAT('x',256); RETURN NEW; END $fixture$; CREATE TRIGGER settings_audit_truncation BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION settings_audit_truncation_function()"
    );
    try {
      await expect(
        createAdminStore(f.database).updateLocation(
          id,
          { name: "Synthetic audit truncation" },
          "settings-race-admin"
        )
      ).rejects.toMatchObject({
        cause: { code: "22001", message: "value too long for type character varying(255)" },
      });
      await a
        .patch(`/api/admin/locations/${id}`)
        .send({ name: "Synthetic audit truncation" })
        .expect(500, { error: "Unable to complete the request. Please try again later." });
      expect(await snapshot()).toEqual(before);
    } finally {
      await f.pool.query("DROP TRIGGER settings_audit_truncation ON audit_events");
    }
  });

  it("retains exact benchmark qualification/version guards and requirement-change invalidation atomically", async () => {
    await resetActor();
    const user = "settings-race-admin",
      store = createAdminStore(f.database),
      benchmarks = createCapabilityBenchmarkStore(f.database);
    const role = await insert(
      f.database
        .insert(s.roles)
        .values({
          name: `Synthetic guarded role ${++sequence}`,
          title: "Synthetic",
          competencyId: competency,
          payBandId: band,
        })
        .returning()
    );
    const [original] = await f.database.select().from(s.roles).where(eq(s.roles.id, role));
    const discipline = await insert(
      f.database
        .insert(s.disciplines)
        .values({ name: `Synthetic guarded discipline ${++sequence}` })
        .returning()
    );
    const nextCompetency = await insert(
      f.database
        .insert(s.competencies)
        .values({ name: `Synthetic guarded qualification ${++sequence}`, disciplineId: discipline })
        .returning()
    );
    const {
      rows: [made],
    } = await f.pool.query<import("pg").QueryResultRow>(
      "INSERT INTO competency_framework_versions (\"competencyId\",revision,state,snapshot,\"createdByEmployeeId\") VALUES ($1,1,'published',jsonb_build_object('criteria',jsonb_build_array()),$2) RETURNING id",
      [competency, actor]
    );
    const {
      rows: [other],
    } = await f.pool.query<import("pg").QueryResultRow>(
      "INSERT INTO competency_framework_versions (\"competencyId\",revision,state,snapshot,\"createdByEmployeeId\") VALUES ($1,1,'published',jsonb_build_object('criteria',jsonb_build_array()),$2) RETURNING id",
      [nextCompetency, actor]
    );
    const before = await snapshot();
    await expect(
      benchmarks.updateBenchmark(
        role,
        { frameworkVersionId: made.id, settings: [], version: 2 },
        user
      )
    ).rejects.toMatchObject({ status: 409, code: "stale_version" });
    await expect(
      benchmarks.updateBenchmark(
        role,
        { frameworkVersionId: other.id, settings: [], version: 1 },
        user
      )
    ).rejects.toMatchObject({ status: 409, code: "benchmark_unavailable" });
    expect(await snapshot()).toEqual(before);
    const configured = await benchmarks.updateBenchmark(
      role,
      { frameworkVersionId: made.id, settings: [], version: 1 },
      user
    );
    expect(configured).toMatchObject({ state: "configured", version: 2 });
    const exception = await insert(
      f.database
        .insert(s.capabilityAssignmentExceptions)
        .values({
          employeeId: actor,
          startingRoleRevision: 1,
          targetRoleId: role,
          requiredCompetencyId: competency,
          requiredCompetencyRevision: 1,
          requestedBySnapshot: user,
          requestedByEmployeeId: actor,
          requestReason: "Synthetic retained guard",
          createdByEmployeeId: actor,
        })
        .returning()
    );
    const input = {
      name: original!.name,
      title: original!.title,
      payBandId: band,
      competencyId: nextCompetency,
    };
    const existing = await snapshot();
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION settings_requirement_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic requirement audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER settings_requirement_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION settings_requirement_audit_fail_function()"
    );
    try {
      await expect(store.updateRole(role, input, user)).rejects.toMatchObject({
        cause: { message: "Synthetic requirement audit failure" },
      });
      expect(await snapshot()).toEqual(existing);
    } finally {
      await f.pool.query("DROP TRIGGER settings_requirement_audit_fail ON audit_events");
    }
    const updated = await store.updateRole(role, input, user);
    expect(updated).toMatchObject({
      competencyId: nextCompetency,
      competencyRequirementRevision: 2,
      analyticsBenchmarkFrameworkVersionId: null,
      analyticsBenchmarkSettings: [],
      analyticsBenchmarkRevision: 3,
    });
    expect(
      (
        await f.database
          .select()
          .from(s.capabilityAssignmentExceptions)
          .where(eq(s.capabilityAssignmentExceptions.id, exception))
      )[0]
    ).toMatchObject({ state: "invalidated", version: 2 });
    const after = await snapshot();
    const added = after.audit_events!.filter(
      (row) => !existing.audit_events!.some((old) => old.id === row.id)
    );
    expect(added).toHaveLength(2);
    expect(added).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entityType: "assignment_exception",
          entityId: exception,
          action: "invalidated",
          details: {
            cause: "requirement_changed",
            employeeId: actor,
            targetRoleId: role,
            beforeState: "pending",
            version: 2,
          },
        }),
        expect.objectContaining({ entityType: "role", entityId: role, action: "updated" }),
      ])
    );
    const expected = structuredClone(existing);
    for (const table of [
      "roles",
      "role_capability_settings",
      "capability_assignment_exceptions",
      "audit_events",
    ])
      expected[table] = after[table]!;
    expect(after).toEqual(expected);
  });
  it("concurrent HTTP benchmarks retain real employee/control waits, one version winner and one stale loser", async () => {
    await resetActor();
    const id = await insert(
      f.database
        .insert(s.roles)
        .values({
          name: `Synthetic concurrent benchmark ${++sequence}`,
          title: "Synthetic",
          competencyId: competency,
          payBandId: band,
        })
        .returning()
    );
    const a = await login("settings-race-admin"),
      path = `/api/admin/roles/${id}/analytics-benchmark`,
      before = await snapshot();
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=$1 FOR UPDATE", [actor]);
    const pending = [1, 2].map(() =>
      a
        .put(path)
        .send({ frameworkVersionId: null, settings: [], version: 1 })
        .then((response) => response)
    );
    try {
      await waiter("employees");
      await waiter("organisation_control");
      const { rows: edges } = await f.pool.query<import("pg").QueryResultRow>(
        "SELECT COUNT(DISTINCT waiting.pid) n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name IN ('employees','organisation_control')",
        [f.schemaName]
      );
      expect(Number(edges[0]!.n)).toBe(2);
      await blocker.query("COMMIT");
      const responses = await Promise.all(pending);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(responses.find((r) => r.status === 409)!.body.code).toBe("stale_version");
      const after = await snapshot(),
        expected = structuredClone(before);
      expected.role_capability_settings!.push({
        roleId: id,
        competencyRequirementRevision: 1,
        analyticsBenchmarkFrameworkVersionId: null,
        analyticsBenchmarkRevision: 2,
        analyticsBenchmarkSettings: [],
      });
      expected.role_capability_settings!.sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b))
      );
      const added = after.audit_events!.filter(
        (row) => !before.audit_events!.some((old) => old.id === row.id)
      );
      expect(added).toMatchObject([
        {
          entityType: "role",
          entityId: id,
          action: "analytics_benchmark_updated",
          details: {
            before: { frameworkVersionId: null, settings: [], version: 1 },
            after: { frameworkVersionId: null, settings: [], version: 2 },
          },
        },
      ]);
      expected.audit_events = [...before.audit_events!, ...added].sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b))
      );
      expect(after).toEqual(expected);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled(pending);
    }
  }, 20000);

  it("reads raw-role analytics with a left settings join, scoped privacy and exactly four bounded SQL queries including historical evidence", async () => {
    await resetActor();
    const teamId = await insert(
      f.database
        .insert(s.teams)
        .values({ name: `Synthetic analytics team ${++sequence}` })
        .returning()
    );
    const roleId = await insert(
      f.database
        .insert(s.roles)
        .values({
          name: `Synthetic analytics role ${++sequence}`,
          title: "Synthetic",
          competencyId: competency,
          payBandId: band,
        })
        .returning()
    );
    const outsideRoleId = await insert(
      f.database
        .insert(s.roles)
        .values({
          name: `Synthetic outside role ${++sequence}`,
          title: "Synthetic",
          competencyId: competency,
          payBandId: band,
        })
        .returning()
    );
    await f.database.update(s.employees).set({ roleId, teamId }).where(eq(s.employees.id, actor));
    await f.database
      .insert(s.employees)
      .values({
        namecode: `settings-analytics-outside-${++sequence}`,
        firstName: "Outside",
        lastName: "Private",
        roleId: outsideRoleId,
        teamId: null,
      })
      .returning();
    const queries: string[] = [];
    const database = drizzle(f.pool, {
      schema: s,
      logger: {
        logQuery(query) {
          if (/^select/i.test(query)) queries.push(query);
        },
      },
    });
    const result = await database.transaction(
      (tx) => readTeamAnalytics(tx, teamId, "2026-01-01", [{ id: actor, roleId }]),
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
    expect(queries).toHaveLength(4);
    expect(queries[0]).toContain('left join "role_capability_settings"');
    expect(result.roleCohorts).toMatchObject([
      { role: { id: roleId }, state: "not_configured", benchmarkRevision: 1, headcount: 1 },
    ]);
    expect(result.roleCohorts).toHaveLength(1);
    expect(JSON.stringify(result)).not.toMatch(
      /Outside|Private|"(?:employeeId|reviewId|assessmentId|answers|narrative)"\s*:/
    );
    expect(
      await f.database
        .select()
        .from(s.roleCapabilitySettings)
        .where(eq(s.roleCapabilitySettings.roleId, roleId))
    ).toEqual([]);
    await f.database
      .update(s.employees)
      .set({ roleId: null, teamId: null })
      .where(eq(s.employees.id, actor));
  });

  it("rechecks a settings-only requirement revision change after waiting on the parent role", async () => {
    await resetActor();
    const id = await insert(
      f.database
        .insert(s.roles)
        .values({
          name: `Synthetic settings-only race ${++sequence}`,
          title: "Synthetic",
          competencyId: competency,
          payBandId: band,
        })
        .returning()
    );
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM roles WHERE id=$1 FOR UPDATE", [id]);
    const pending = createCapabilityBenchmarkStore(f.database)
      .updateBenchmark(
        id,
        { frameworkVersionId: null, settings: [], version: 1 },
        "settings-race-admin"
      )
      .then(
        (value) => ({ value, error: undefined }),
        (error) => ({ value: undefined, error })
      );
    try {
      await waiter("roles");
      await blocker.query(
        'INSERT INTO role_capability_settings("roleId","competencyRequirementRevision","analyticsBenchmarkRevision") VALUES ($1,4,9)',
        [id]
      );
      await blocker.query("COMMIT");
      const before = await snapshot();
      expect(await pending).toMatchObject({ error: { status: 409, code: "routing_changed" } });
      expect(await snapshot()).toEqual(before);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await pending;
    }
  }, 20000);

  it("removes owned settings only after real role child guards and rolls both deletions back with audit", async () => {
    await resetActor();
    const store = createAdminStore(f.database),
      username = "settings-race-admin";
    const created = (await store.createRole(
      {
        name: `Synthetic owned settings ${++sequence}`,
        title: "Synthetic",
        competencyId: competency,
        payBandId: band,
      },
      username
    )) as { id: number };
    expect(
      (
        await f.database
          .select()
          .from(s.roleCapabilitySettings)
          .where(eq(s.roleCapabilitySettings.roleId, created.id))
      )[0]
    ).toMatchObject({
      competencyRequirementRevision: 1,
      analyticsBenchmarkRevision: 1,
      analyticsBenchmarkSettings: [],
    });
    await f.database
      .update(s.employees)
      .set({ roleId: created.id })
      .where(eq(s.employees.id, actor));
    const used = await snapshot();
    await expect(store.removeRole(created.id, username)).rejects.toMatchObject({
      code: "lookup_in_use",
    });
    expect(await snapshot()).toEqual(used);
    await f.database.update(s.employees).set({ roleId: null }).where(eq(s.employees.id, actor));
    const before = await snapshot();
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION settings_role_delete_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic role delete failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER settings_role_delete_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION settings_role_delete_audit_fail_function()"
    );
    try {
      await expect(store.removeRole(created.id, username)).rejects.toMatchObject({
        cause: { message: "Synthetic role delete failure" },
      });
      expect(await snapshot()).toEqual(before);
    } finally {
      await f.pool.query("DROP TRIGGER settings_role_delete_audit_fail ON audit_events");
    }
    expect(await store.removeRole(created.id, username)).toBe(true);
    expect(
      await f.database
        .select()
        .from(s.roleCapabilitySettings)
        .where(eq(s.roleCapabilitySettings.roleId, created.id))
    ).toEqual([]);
    expect(await f.database.select().from(s.roles).where(eq(s.roles.id, created.id))).toEqual([]);
  });

  it("prefetched benchmark routing drift still rejects after a real discipline wait with no late mutation", async () => {
    await resetActor();
    const name = `Synthetic routing guard ${++sequence}`;
    const id = await insert(
      f.database
        .insert(s.roles)
        .values({ name, title: name, competencyId: competency, payBandId: band })
        .returning()
    );
    const [current] = await f.database
      .select()
      .from(s.competencies)
      .where(eq(s.competencies.id, competency));
    const otherDiscipline = await insert(
      f.database.insert(s.disciplines).values({ name }).returning()
    );
    const other = await insert(
      f.database.insert(s.competencies).values({ name, disciplineId: otherDiscipline }).returning()
    );
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM disciplines WHERE id=$1 FOR UPDATE", [
      current!.disciplineId,
    ]);
    const before = await snapshot();
    const pending = createCapabilityBenchmarkStore(f.database)
      .updateBenchmark(
        id,
        { frameworkVersionId: null, settings: [], version: 1 },
        "settings-race-admin"
      )
      .then(
        (value) => ({ value, error: undefined }),
        (error) => ({ value: undefined, error })
      );
    try {
      await waiter("disciplines");
      await blocker.query('UPDATE roles SET "competencyId"=$1 WHERE id=$2', [other, id]);
      await blocker.query(
        'INSERT INTO role_capability_settings("roleId","competencyRequirementRevision","analyticsBenchmarkRevision") VALUES($1,2,2)',
        [id]
      );
      await blocker.query("COMMIT");
      expect(await pending).toMatchObject({ error: { status: 409, code: "routing_changed" } });
      const expected = structuredClone(before),
        row = expected.roles!.find((row) => row.id === id)!;
      Object.assign(row, { competencyId: other });
      expected.role_capability_settings!.push({
        roleId: id,
        competencyRequirementRevision: 2,
        analyticsBenchmarkFrameworkVersionId: null,
        analyticsBenchmarkRevision: 2,
        analyticsBenchmarkSettings: [],
      });
      expected.role_capability_settings!.sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b))
      );
      expect(await snapshot()).toEqual(expected);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await pending;
    }
  }, 20000);
});
