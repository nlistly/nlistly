import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq, sql } from "drizzle-orm";
import { get as httpGet } from "node:http";
import { once } from "node:events";
import { Pool, type PoolClient, type QueryResultRow as RowDataPacket } from "pg";
import { connectPostgres } from "../../../__tests__/fixtures/postgresFixture.js";
import { createApp } from "../../../http/app.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import {
  createPostgresSnapshotDatabase,
  readDatabaseSnapshot,
  type SnapshotDatabase,
} from "../../readSnapshot.js";
import { currentOperationalScope } from "../operationalScope.js";
import { createApplicantStore } from "../../recruitment/applicants.js";
import * as s from "../../schema.js";

const state = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
  checkDatabase: async () => true,
}));
const url = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!url)("operational HTTP read snapshot on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  const id: Record<string, number> = {};
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    const ownedUrl = new URL(url!);
    ownedUrl.pathname = `/${f.schemaName}`;
    state.database = createPostgresSnapshotDatabase(f.pool, () =>
      connectPostgres({ connectionString: ownedUrl.href, connectionTimeoutMillis: 5000 })
    );
    const insert = async (result: PromiseLike<Array<{ id: number }>>) =>
      Number((await result)[0].id);
    id.actor = await insert(
      f.database
        .insert(s.employees)
        .values({
          namecode: "snapshot-manager",
          firstName: "Snapshot",
          lastName: "Manager",
          securityRole: "manager",
        })
        .returning()
    );
    id.other = await insert(
      f.database
        .insert(s.employees)
        .values({
          namecode: "snapshot-other",
          firstName: "Snapshot",
          lastName: "Other",
          securityRole: "manager",
        })
        .returning()
    );
    id.owner = await insert(
      f.database
        .insert(s.employees)
        .values({
          namecode: "snapshot-owner",
          firstName: "Snapshot",
          lastName: "Owner",
          securityRole: "manager",
          lineManagerId: id.actor!,
        })
        .returning()
    );
    const band = await insert(
      f.database.insert(s.payBands).values({ name: "Snapshot band" }).returning()
    );
    const discipline = await insert(
      f.database.insert(s.disciplines).values({ name: "Snapshot discipline" }).returning()
    );
    const competency = await insert(
      f.database
        .insert(s.competencies)
        .values({ name: "Snapshot competency", disciplineId: discipline })
        .returning()
    );
    id.role = await insert(
      f.database
        .insert(s.roles)
        .values({
          name: "Snapshot role",
          title: "Snapshot role",
          payBandId: band,
          competencyId: competency,
        })
        .returning()
    );
    id.location = await insert(
      f.database.insert(s.locations).values({ name: "Snapshot office" }).returning()
    );
    id.status = await insert(
      f.database
        .insert(s.rarStatuses)
        .values({ name: "Snapshot planned", stage: "start", sortOrder: 0 })
        .returning()
    );
    id.rar = await insert(
      f.database
        .insert(s.rars)
        .values({
          link: "SNAPSHOT",
          req: "snapshot",
          roleId: id.role!,
          locationId: id.location!,
          quantity: 1,
          statusId: id.status!,
          hiringManagerEmployeeId: id.owner!,
          notes: "BEFORE_REORG",
          createdByEmployeeId: id.actor!,
        })
        .returning()
    );
    id.unit = await insert(
      f.database.insert(s.orgUnits).values({ name: "Snapshot other unit" }).returning()
    );
    id.profile = await insert(
      f.database
        .insert(s.applicantProfiles)
        .values({ firstName: "Before", lastName: "Snapshot" })
        .returning()
    );
    id.workflow = (
      await f.database.select().from(s.workflowStates).where(eq(s.workflowStates.name, "New"))
    )[0]!.id;
    id.application = await insert(
      f.database
        .insert(s.rarApplicants)
        .values({
          rarId: id.rar!,
          applicantProfileId: id.profile!,
          workflowStateId: id.workflow!,
          currentOrganisation: "Synthetic",
          currentRole: "Synthetic",
          education: "Synthetic",
        })
        .returning()
    );
    id.type = (
      await f.database.select().from(s.interviewTypes).where(eq(s.interviewTypes.name, "technical"))
    )[0]!.id;
    id.room = await insert(
      f.database
        .insert(s.locationRooms)
        .values({ locationId: id.location!, name: "Snapshot room" })
        .returning()
    );
    id.interview = await insert(
      f.database
        .insert(s.interviews)
        .values({
          rarApplicantId: id.application!,
          interviewTypeId: id.type!,
          roomId: id.room!,
          scheduledAt: new Date("2050-01-01T00:00:00Z"),
        })
        .returning()
    );
    await f.database
      .insert(s.interviewPanelMembers)
      .values({
        interviewId: id.interview!,
        employeeId: id.other!,
        finalSummary: "OTHER_PRIVATE_DRAFT",
      })
      .returning();
    id.action = await insert(
      f.database
        .insert(s.capabilityDevelopmentActions)
        .values({
          employeeId: id.actor!,
          proposedByEmployeeId: id.actor!,
          title: "BEFORE_PRIVATE_ACTION",
          description: "Own evidence",
          state: "planned",
          createdByEmployeeId: id.actor!,
        })
        .returning()
    );
    await f.database
      .insert(s.capabilityDevelopmentActions)
      .values({
        employeeId: id.other!,
        proposedByEmployeeId: id.other!,
        title: "OTHER_PRIVATE_ACTION",
        description: "Other private evidence",
        state: "planned",
        createdByEmployeeId: id.other!,
      })
      .returning();
  }, 120000);
  afterAll(async () => f?.cleanup());
  beforeEach(async () => {
    await f.database
      .update(s.employees)
      .set({ securityRole: "manager", disabled: false })
      .where(eq(s.employees.id, id.actor!));
    await f.database
      .update(s.employees)
      .set({ lineManagerId: id.actor! })
      .where(eq(s.employees.id, id.owner!));
    await f.database
      .update(s.rars)
      .set({ notes: "BEFORE_REORG", orgUnitId: 1, hiringManagerEmployeeId: id.owner! })
      .where(eq(s.rars.id, id.rar!));
    await f.database
      .delete(s.employeeOrgScopeGrants)
      .where(eq(s.employeeOrgScopeGrants.employeeId, id.actor!));
    await f.database
      .update(s.applicantProfiles)
      .set({ firstName: "Before" })
      .where(eq(s.applicantProfiles.id, id.profile!));
  });
  const database = () => state.database as SnapshotDatabase;
  function application(change?: () => Promise<void>, username = "snapshot-manager") {
    const organisation = createOrganisationStore(database());
    return createApp({
      authenticate: (req, _res, next) =>
        req.logIn({ uid: username, authorizedByGroupSearch: true }, next),
      organisationStore: change
        ? {
            ...organisation,
            readSnapshot: (name, action, options) =>
              organisation.readSnapshot(
                name,
                async () => {
                  await change();
                  return action();
                },
                options
              ),
          }
        : organisation,
    });
  }
  async function login(app: ReturnType<typeof createApp>, username = "snapshot-manager") {
    const agent = request.agent(app);
    await agent.post("/api/auth/login").send({ username, password: "fictional" }).expect(200);
    return agent;
  }
  async function eventually(check: () => Promise<boolean>) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("Bounded SQL condition was not observed");
  }
  async function noTransactions() {
    await eventually(async () => {
      const { rows } = await f.pool.query(
        "SELECT pid FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid() AND backend_type='client backend' AND xact_start IS NOT NULL AND state<>'idle'",
        [f.schemaName]
      );
      return rows.length === 0;
    });
  }

  async function within<T>(promise: Promise<T>, milliseconds = 1500): Promise<T> {
    let timer!: ReturnType<typeof setTimeout>;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error("Snapshot lifecycle deadline exceeded")),
            milliseconds
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function backendIds(connections: PoolClient[]): Promise<number[]> {
    return Promise.all(
      connections.map(async (connection) =>
        Number((await connection.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid)
      )
    );
  }

  it("never combines pre-reorg scope with post-reorg sensitive resource data", async () => {
    const organisation = createOrganisationStore(state.database as typeof f.database);
    let changed = false;
    const reorganise = async () => {
      if (changed) return;
      changed = true;
      // Actual independent connection/transaction, not a mocked data return.
      await f.database.transaction(async (tx) => {
        await tx
          .update(s.employees)
          .set({ lineManagerId: id.other! })
          .where(eq(s.employees.id, id.owner!));
        await tx.update(s.rars).set({ notes: "AFTER_REORG_PRIVATE" }).where(eq(s.rars.id, id.rar!));
      });
    };
    const app = createApp({
      authenticate: (req, _res, next) =>
        req.logIn({ uid: "snapshot-manager", authorizedByGroupSearch: true }, next),
      organisationStore: {
        ...organisation,
        scope: async (username) => {
          const scope = await organisation.scope(username);
          await reorganise();
          return scope;
        },
        // New callback dependency must keep the real scope SELECT transaction
        // alive through the default stores, rather than passing just ALS IDs.
        readSnapshot: (username, action, options) =>
          organisation.readSnapshot(
            username,
            async () => {
              await reorganise();
              return action();
            },
            options
          ),
      },
    });
    const agent = request.agent(app);
    await agent
      .post("/api/auth/login")
      .send({ username: "snapshot-manager", password: "fictional" })
      .expect(200);
    const first = await agent.get("/api/rars").expect(200);
    expect(first.body.map((row: { notes: string }) => row.notes)).toEqual(["BEFORE_REORG"]);
    expect(changed).toBe(true);
    await agent.get("/api/rars").expect(200, []);
  });
  it("linearises grant revocation and role changes with the default permission lookup", async () => {
    await f.database
      .update(s.employees)
      .set({ lineManagerId: id.other! })
      .where(eq(s.employees.id, id.owner!));
    await f.database
      .insert(s.employeeOrgScopeGrants)
      .values({ employeeId: id.actor!, orgUnitId: 1, includeDescendants: false })
      .returning();
    let changed = false;
    const agent = await login(
      application(async () => {
        if (changed) return;
        changed = true;
        await f.database.transaction(async (tx) => {
          await tx
            .delete(s.employeeOrgScopeGrants)
            .where(eq(s.employeeOrgScopeGrants.employeeId, id.actor!));
          await tx
            .update(s.employees)
            .set({ securityRole: "user" })
            .where(eq(s.employees.id, id.actor!));
          await tx
            .update(s.rars)
            .set({ notes: "AFTER_REVOKE_PRIVATE" })
            .where(eq(s.rars.id, id.rar!));
        });
      })
    );
    const first = await agent.get("/api/rars").expect(200);
    expect(first.body.map((row: { notes: string }) => row.notes)).toEqual(["BEFORE_REORG"]);
    await agent.get("/api/rars").expect(403);
    await noTransactions();
  });
  it("shares the read view across default counts/direct IDs/options/reports and private projections", async () => {
    const organisation = createOrganisationStore(database());
    await organisation.readSnapshot("snapshot-manager", async () => {
      const store = createApplicantStore(database());
      expect(await store.countByRar(id.rar!)).toBe(1);
      await f.database.transaction(async (tx) => {
        await tx
          .update(s.employees)
          .set({ lineManagerId: id.other! })
          .where(eq(s.employees.id, id.owner!));
        await tx
          .update(s.applicantProfiles)
          .set({ firstName: "AFTER_PRIVATE" })
          .where(eq(s.applicantProfiles.id, id.profile!));
      });
      expect(await store.get(id.application!)).toMatchObject({ firstName: "Before" });
      expect(await store.countByRar(id.rar!)).toBe(1);
    });
    const agent = await login(application());
    await agent.get(`/api/applicants/${id.application}`).expect(404);
    const pipeline = await agent.get("/api/reports/pipeline").expect(200);
    expect(pipeline.body.totals).toMatchObject({ rars: 0, applicants: 0 });
    await agent.get(`/api/organisation/options?rarId=${id.rar}`).expect(404);
    await agent.get("/api/capability/me").expect(200);
    await agent.get("/api/capability/reviews").expect(200);
    await agent.get("/api/capability/catalogue").expect(200);
    expect(currentOperationalScope()).toBeUndefined();
  });
  it("keeps concurrent HTTP readers on distinct connections and isolated scopes", async () => {
    const connections: number[] = [];
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const organisation = createOrganisationStore(database());
    const app = createApp({
      authenticate: (req, _res, next) =>
        req.logIn({ uid: String(req.body.username), authorizedByGroupSearch: true }, next),
      organisationStore: {
        ...organisation,
        readSnapshot: (name, action, options) =>
          organisation.readSnapshot(
            name,
            async () => {
              const { rows: rows } = await database().execute(sql`select pg_backend_pid() as id`);
              connections.push(Number((rows as unknown as RowDataPacket[])[0]!.id));
              if (connections.length === 2) {
                await f.database.transaction(async (tx) => {
                  await tx
                    .update(s.employees)
                    .set({ lineManagerId: id.other! })
                    .where(eq(s.employees.id, id.owner!));
                  await tx
                    .update(s.rars)
                    .set({ notes: "AFTER_PARALLEL_PRIVATE" })
                    .where(eq(s.rars.id, id.rar!));
                });
                release();
              }
              await barrier;
              return action();
            },
            options
          ),
      },
    });
    const first = await login(app),
      second = await login(app, "snapshot-other");
    const [a, b] = await Promise.all([
      first.get("/api/rars").expect(200),
      second.get("/api/rars").expect(200),
    ]);
    expect(new Set(connections).size).toBe(2);
    expect(a.body.map((row: { notes: string }) => row.notes)).toEqual(["BEFORE_REORG"]);
    expect(b.body).toEqual([]);
    await noTransactions();
  });
  it("reuses the outer connection for an actual private multi-query Capability projection", async () => {
    let changed = false;
    const agent = await login(
      application(async () => {
        if (changed) return;
        changed = true;
        await f.database.transaction(async (tx) => {
          await tx
            .update(s.capabilityDevelopmentActions)
            .set({ title: "AFTER_PRIVATE_ACTION" })
            .where(eq(s.capabilityDevelopmentActions.id, id.action!));
        });
      })
    );
    const first = await agent.get("/api/capability/me").expect(200);
    expect(first.body.actions.map((action: { title: string }) => action.title)).toEqual([
      "BEFORE_PRIVATE_ACTION",
    ]);
    const second = await agent.get("/api/capability/me").expect(200);
    expect(second.body.actions.map((action: { title: string }) => action.title)).toEqual([
      "AFTER_PRIVATE_ACTION",
    ]);
    expect(JSON.stringify(first.body)).not.toContain("OTHER_PRIVATE_ACTION");
    await noTransactions();
  });
  it("does not wrap mutation or audited backup GET in an HTTP read-only transaction", async () => {
    const organisation = createOrganisationStore(database());
    let reads = 0;
    const app = createApp({
      authenticate: (req, _res, next) =>
        req.logIn({ uid: "snapshot-manager", authorizedByGroupSearch: true }, next),
      organisationStore: {
        ...organisation,
        readSnapshot: async (name, action, options) => {
          reads++;
          return organisation.readSnapshot(name, action, options);
        },
        scope: async (name) => {
          const stale = await organisation.scope(name);
          await f.database
            .update(s.employees)
            .set({ securityRole: "user" })
            .where(eq(s.employees.id, id.actor!));
          return stale;
        },
      },
      roleLookup: async () => "manager", // stale HTTP role is not write authority
    });
    const agent = await login(app);
    await agent
      .patch(`/api/applicants/${id.application}/workflow-state`)
      .send({ workflowStateId: id.workflow })
      .expect(403);
    expect(reads).toBe(0);
    await f.database
      .update(s.employees)
      .set({ securityRole: "admin" })
      .where(eq(s.employees.id, id.actor!));
    const backupAgent = await login(application());
    await backupAgent.get("/api/data-transfer/export").expect(200);
    await backupAgent.get("/api/Data-Transfer/Export/").expect(200);
    const audit = await f.database
      .select()
      .from(s.auditEvents)
      .where(eq(s.auditEvents.action, "sensitive_full_export"));
    expect(audit).toHaveLength(2);
    await noTransactions();
  });
  it("keeps the calendar resource inside the same organisational read view", async () => {
    let changed = false;
    const agent = await login(
      application(async () => {
        if (changed) return;
        changed = true;
        await f.database.transaction(async (tx) => {
          await tx
            .update(s.employees)
            .set({ lineManagerId: id.other! })
            .where(eq(s.employees.id, id.owner!));
          await tx
            .update(s.applicantProfiles)
            .set({ firstName: "AFTER_CALENDAR_PRIVATE" })
            .where(eq(s.applicantProfiles.id, id.profile!));
        });
      })
    );
    const first = await agent.get(`/api/interviews/${id.interview}/calendar`).expect(200);
    expect(first.text).not.toContain("AFTER_CALENDAR_PRIVATE");
    await agent.get(`/api/interviews/${id.interview}/calendar`).expect(404);
  });
  it("releases failed SQL reads and scope failures before admitting another request", async () => {
    const organisation = createOrganisationStore(database());
    const app = createApp({
      authenticate: (req, _res, next) =>
        req.logIn({ uid: "snapshot-manager", authorizedByGroupSearch: true }, next),
      organisationStore: organisation,
      rarStore: {
        list: async () => {
          await database().execute(sql`select * from deliberately_missing_snapshot_table`);
          return [];
        },
      } as never,
    });
    const agent = await login(app);
    await agent.get("/api/rars").expect(500);
    await noTransactions();
    await f.database
      .update(s.employees)
      .set({ disabled: true })
      .where(eq(s.employees.id, id.actor!));
    await agent.get("/api/rars").expect(403);
    await noTransactions();
    await f.database
      .update(s.employees)
      .set({ disabled: false })
      .where(eq(s.employees.id, id.actor!));
    await (await login(application())).get("/api/rars").expect(200);
  });
  it("rejects an enqueued snapshot before any saturated-pool holder releases", async () => {
    const holders = await Promise.all(Array.from({ length: 8 }, () => f.pool.connect()));
    expect(new Set(await backendIds(holders)).size).toBe(8);
    const connectControl = vi.fn();
    const snapshot = createPostgresSnapshotDatabase(f.pool, connectControl);
    const controller = new AbortController();
    const reason = new Error("client disconnected while queued");
    const action = vi.fn();
    const connect = f.pool.connect.bind(f.pool);
    let delivered!: () => void;
    const lateLease = new Promise<void>((resolve) => {
      delivered = resolve;
    });
    const disposal: { release: ReturnType<typeof vi.spyOn>; query: ReturnType<typeof vi.spyOn> }[] =
      [];
    const acquire = vi.spyOn(f.pool, "connect").mockImplementation(async () => {
      const connection = await connect();
      disposal.push({
        release: vi.spyOn(connection, "release"),
        query: vi.spyOn(connection, "query"),
      });
      delivered();
      return connection;
    });
    const outcome = readDatabaseSnapshot(snapshot, action, { signal: controller.signal }).then(
      () => "unexpected success",
      (error: unknown) => error
    );
    try {
      await eventually(async () => f.pool.waitingCount === 1);
      controller.abort(reason);
      expect(
        await Promise.race([
          outcome,
          new Promise((resolve) => setTimeout(() => resolve("still queued"), 150)),
        ])
      ).toBe(reason);
      for (const holder of holders) await holder.query("SELECT 1");
      expect(action).not.toHaveBeenCalled();
      expect(connectControl).not.toHaveBeenCalled();
    } finally {
      for (const holder of holders) holder.release();
      await within(outcome);
      await within(lateLease);
      await new Promise((resolve) => setImmediate(resolve));
      acquire.mockRestore();
    }
    expect(disposal).toHaveLength(1);
    expect(disposal[0]!.release).toHaveBeenCalledTimes(1);
    expect(disposal[0]!.query).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
    expect(connectControl).not.toHaveBeenCalled();
    const recovered = await within(Promise.all(Array.from({ length: 8 }, () => f.pool.connect())));
    try {
      expect(new Set(await backendIds(recovered)).size).toBe(8);
    } finally {
      for (const connection of recovered) connection.release();
    }
    await noTransactions();
    await (await login(application())).get("/api/rars").expect(200);
  }, 8000);
  it.each([false, true])(
    "handles a real queued pool-close rejection (abort first: %s)",
    async (abortFirst) => {
      const ownedUrl = new URL(url!);
      ownedUrl.pathname = `/${f.schemaName}`;
      const pool = new Pool({
        connectionString: ownedUrl.href,
        max: 1,
        connectionTimeoutMillis: 250,
      });
      const holder = await pool.connect();
      const control = vi.fn();
      const snapshot = createPostgresSnapshotDatabase(pool, control);
      const controller = new AbortController();
      const reason = new Error("queued client left before pool close");
      const action = vi.fn();
      const outcome = readDatabaseSnapshot(snapshot, action, { signal: controller.signal }).then(
        () => "unexpected success",
        (error: unknown) => error
      );
      let ended = false;
      let released = false;
      try {
        await eventually(async () => pool.waitingCount === 1);
        if (abortFirst) {
          controller.abort(reason);
          expect(await within(outcome)).toBe(reason);
        }
        const closing = pool.end();
        holder.release();
        released = true;
        await closing;
        ended = true;
        if (!abortFirst)
          expect(await within(outcome)).toMatchObject({
            message: "timeout exceeded when trying to connect",
          });
        await new Promise((resolve) => setImmediate(resolve));
        expect(action).not.toHaveBeenCalled();
        expect(control).not.toHaveBeenCalled();
      } finally {
        if (!released) holder.release();
        if (!ended) await pool.end();
        await within(outcome);
      }
      await noTransactions();
    },
    5000
  );
  it("handles abort at the real lease handoff without starting snapshot SQL", async () => {
    const controller = new AbortController();
    const reason = new Error("abort at real acquisition boundary");
    const connectControl = vi.fn();
    const snapshot = createPostgresSnapshotDatabase(f.pool, connectControl);
    const connect = f.pool.connect.bind(f.pool);
    const disposal: { release: ReturnType<typeof vi.spyOn>; query: ReturnType<typeof vi.spyOn> }[] =
      [];
    const acquire = vi.spyOn(f.pool, "connect").mockImplementation(async () => {
      const connection = await connect();
      disposal.push({
        release: vi.spyOn(connection, "release"),
        query: vi.spyOn(connection, "query"),
      });
      // The first microtask lets the adapter receive the resolved lease; the
      // second aborts before its async transaction continuation can run.
      queueMicrotask(() => queueMicrotask(() => controller.abort(reason)));
      return connection;
    });
    const action = vi.fn();
    try {
      await expect(
        within(readDatabaseSnapshot(snapshot, action, { signal: controller.signal }))
      ).rejects.toBe(reason);
    } finally {
      acquire.mockRestore();
    }
    expect(disposal).toHaveLength(1);
    expect(disposal[0]!.release).toHaveBeenCalledTimes(1);
    expect(disposal[0]!.query).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
    expect(connectControl).not.toHaveBeenCalled();
    await noTransactions();
  });
  it("cancels only its active SQL session with an independent control while the application pool stays saturated", async () => {
    const ownedUrl = new URL(url!);
    ownedUrl.pathname = `/${f.schemaName}`;
    const observer = await connectPostgres({
      connectionString: ownedUrl.href,
      connectionTimeoutMillis: 5000,
    });
    const holders = await Promise.all(Array.from({ length: 7 }, () => f.pool.connect()));
    const holderIds = await backendIds(holders);
    const controls: { query: ReturnType<typeof vi.spyOn>; end: ReturnType<typeof vi.spyOn> }[] = [];
    const snapshot = createPostgresSnapshotDatabase(f.pool, async () => {
      const control = await connectPostgres({
        connectionString: ownedUrl.href,
        connectionTimeoutMillis: 5000,
      });
      controls.push({ query: vi.spyOn(control, "query"), end: vi.spyOn(control, "end") });
      return control;
    });
    const controller = new AbortController();
    let ownedThread: number | undefined;
    let resume!: () => void;
    let detached!: Promise<unknown>;
    const pending = readDatabaseSnapshot(
      snapshot,
      async () => {
        const { rows: rows } = await snapshot.execute(sql`select pg_backend_pid() as id`);
        ownedThread = Number((rows as unknown as RowDataPacket[])[0]!.id);
        detached = new Promise<void>((resolve) => {
          resume = resolve;
        }).then(() => snapshot.execute(sql`select 1`));
        await snapshot.execute(sql`select pg_sleep(10) /* saturated_snapshot_abort */`);
      },
      { signal: controller.signal }
    );
    const outcome = pending.then(
      () => "unexpected success",
      (error: unknown) => error
    );
    try {
      await eventually(async () => {
        const { rows: rows } = await observer.query<RowDataPacket>(
          "SELECT pid AS id FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid() AND wait_event='PgSleep' AND query LIKE '%saturated_snapshot_abort%'",
          [f.schemaName]
        );
        return rows.some((row) => Number(row.id) === ownedThread);
      });
      expect(holderIds).not.toContain(ownedThread);
      controller.abort(new Error("saturated active client left"));
      expect(await within(outcome)).toBeInstanceOf(Error);
      await eventually(async () => {
        const { rows: rows } = await observer.query<RowDataPacket>(
          "SELECT pid FROM pg_stat_activity WHERE pid=$1",
          [ownedThread]
        );
        return rows.length === 0;
      });
      for (const holder of holders) await holder.query("SELECT 1");
      expect(controls).toHaveLength(1);
      expect(controls[0]!.query).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("pg_terminate_backend"),
        [ownedThread, expect.any(String)]
      );
      expect(controls[0]!.end).toHaveBeenCalledTimes(1);
      resume();
      await expect(detached).rejects.toThrow("Read snapshot has ended");
    } finally {
      controller.abort();
      for (const holder of holders) holder.release();
      if (ownedThread) {
        await observer.query(
          "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid=$1 AND datname=$2",
          [ownedThread, f.schemaName]
        );
      }
      await observer.end();
      await within(outcome);
      if (resume) {
        resume();
        await detached.catch(() => undefined);
      }
    }
    await noTransactions();
    await (await login(application())).get("/api/rars").expect(200);
  }, 8000);
  it("surfaces a real control connection failure without retaining an active reader binding or leaking the pool", async () => {
    const ownedUrl = new URL(url!);
    ownedUrl.pathname = `/${f.schemaName}`;
    const observer = await connectPostgres({
      connectionString: ownedUrl.href,
      connectionTimeoutMillis: 5000,
    });
    const unavailable = new URL(ownedUrl);
    unavailable.pathname = `/${f.schemaName}_missing`;
    const connectControl = vi.fn(() =>
      connectPostgres({ connectionString: unavailable.href, connectionTimeoutMillis: 5000 })
    );
    const snapshot = createPostgresSnapshotDatabase(f.pool, connectControl);
    const controller = new AbortController();
    let ownedThread: number | undefined;
    let resume!: () => void;
    let detached!: Promise<unknown>;
    const outcome = readDatabaseSnapshot(
      snapshot,
      async () => {
        const { rows: rows } = await snapshot.execute(sql`select pg_backend_pid() as id`);
        ownedThread = Number((rows as unknown as RowDataPacket[])[0]!.id);
        detached = new Promise<void>((resolve) => {
          resume = resolve;
        }).then(() => snapshot.execute(sql`select 1`));
        await snapshot.execute(sql`select pg_sleep(0.2) /* failed_control_snapshot_abort */`);
      },
      { signal: controller.signal }
    ).then(
      () => "unexpected success",
      (error: unknown) => error
    );
    try {
      await eventually(async () => {
        const { rows: rows } = await observer.query<RowDataPacket>(
          "SELECT pid AS id FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid() AND wait_event='PgSleep' AND query LIKE '%failed_control_snapshot_abort%'",
          [f.schemaName]
        );
        return rows.some((row) => Number(row.id) === ownedThread);
      });
      controller.abort(new Error("client left with failed control"));
      expect(await within(outcome)).toMatchObject({ code: "3D000" });
      expect(connectControl).toHaveBeenCalledTimes(1);
      resume();
      await expect(detached).rejects.toThrow("Read snapshot has ended");
      await eventually(async () => {
        const { rows: rows } = await observer.query<RowDataPacket>(
          "SELECT pid FROM pg_stat_activity WHERE pid=$1",
          [ownedThread]
        );
        return rows.length === 0;
      });
    } finally {
      controller.abort();
      if (ownedThread) {
        await observer.query(
          "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid=$1 AND datname=$2",
          [ownedThread, f.schemaName]
        );
      }
      await observer.end();
      await within(outcome);
      if (resume) {
        resume();
        await detached.catch(() => undefined);
      }
    }
    const recovered = await within(Promise.all(Array.from({ length: 8 }, () => f.pool.connect())));
    try {
      expect(new Set(await backendIds(recovered)).size).toBe(8);
    } finally {
      for (const connection of recovered) connection.release();
    }
    await noTransactions();
  }, 5000);
  it("destroys an aborted HTTP read connection even with SQL in flight", async () => {
    let cleaned!: () => void;
    const completed = new Promise<void>((resolve) => {
      cleaned = resolve;
    });
    const organisation = createOrganisationStore(database());
    const app = createApp({
      authenticate: (req, _res, next) =>
        req.logIn({ uid: "snapshot-manager", authorizedByGroupSearch: true }, next),
      organisationStore: {
        ...organisation,
        readSnapshot: async (name, action, options) => {
          try {
            return await organisation.readSnapshot(name, action, options);
          } finally {
            cleaned();
          }
        },
      },
      rarStore: {
        list: async () => {
          await database().execute(sql`select pg_sleep(10) /* snapshot_abort_probe */`);
          return [];
        },
      } as never,
    });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    let connectionId: number | undefined;
    let client: ReturnType<typeof httpGet> | undefined;
    try {
      const signedIn = await request(server)
        .post("/api/auth/login")
        .send({ username: "snapshot-manager", password: "fictional" })
        .expect(200);
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing test listener");
      client = httpGet(`http://127.0.0.1:${address.port}/api/rars`, {
        headers: { Cookie: (signedIn.headers["set-cookie"] as unknown as string[]).join("; ") },
      });
      client.on("error", () => undefined);
      await eventually(async () => {
        const { rows: rows } = await f.pool.query<RowDataPacket>(
          "SELECT pid AS id FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid() AND wait_event='PgSleep' AND query LIKE '%snapshot_abort_probe%'",
          [f.schemaName]
        );
        connectionId = rows[0] ? Number(rows[0].id) : undefined;
        return connectionId !== undefined;
      });
      client.destroy();
      await Promise.race([
        completed,
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error("Aborted snapshot did not close")), 1500).unref()
        ),
      ]);
      await eventually(async () => {
        const { rows: rows } = await f.pool.query<RowDataPacket>(
          "SELECT pid FROM pg_stat_activity WHERE pid=$1",
          [connectionId]
        );
        return rows.length === 0;
      });
      await noTransactions();
      await (await login(application())).get("/api/rars").expect(200);
    } finally {
      client?.destroy();
      if (connectionId) {
        await f.pool.query(
          "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid=$1 AND datname=$2",
          [connectionId, f.schemaName]
        );
      }
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  }, 8000);
});
