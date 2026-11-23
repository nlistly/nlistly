import { createECDH, randomBytes } from "node:crypto";
import type { RequestHandler } from "express";
import request from "supertest";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../http/app.js";
import { BoundedSessionStore } from "../../auth/sessionStore.js";
import { createEmployeeStore } from "../../db/people/employees.js";
import { createOrganisationStore } from "../../db/organisation/organisation.js";
import { createPostgresEmailDatabase } from "../../notifications/store.js";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { createPushApplication } from "../application.js";
import { createPushSessions } from "../sessions.js";

vi.mock("dotenv", () => ({ default: { config: () => ({}) }, config: () => ({}) }));
vi.mock("../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
const pair = createECDH("prime256v1");
pair.generateKeys();
const config = {
  enabled: true as const,
  appUrl: "https://nlistly.example",
  vapid: {
    subject: "mailto:ops@example.invalid",
    publicKey: pair.getPublicKey().toString("base64url"),
    privateKey: pair.getPrivateKey().toString("base64url"),
  },
};
const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/owned-logout",
  keys: {
    p256dh: pair.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  },
};
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "user", authorizedByGroupSearch: true }, (error) => next(error ?? undefined));
const sessionStores: BoundedSessionStore[] = [];
afterEach(() => {
  for (const store of sessionStores.splice(0)) store.close();
  vi.restoreAllMocks();
});

async function within<T>(promise: Promise<T>, milliseconds: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<"pending">((resolve) => {
        timer = setTimeout(() => resolve("pending"), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

describe.skipIf(!explicit)("logout while owned PostgreSQL push cleanup is blocked", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(explicit!);
  }, 60_000);
  afterAll(async () => {
    if (!f) return;
    const name = f.schemaName;
    await f.cleanup();
    const observer = new Client({ connectionString: explicit, connectionTimeoutMillis: 5000 });
    try {
      await observer.connect();
      expect(
        (await observer.query("SELECT datname FROM pg_database WHERE datname=$1", [name])).rows
      ).toHaveLength(0);
      expect(
        (await observer.query("SELECT pid FROM pg_stat_activity WHERE datname=$1", [name])).rows
      ).toHaveLength(0);
    } finally {
      await observer.end();
    }
  });
  beforeEach(async () => {
    await f.pool.query(
      "DELETE FROM push_deliveries; DELETE FROM push_subscriptions; DELETE FROM employees"
    );
    await f.pool.query(
      `INSERT INTO employees (id,namecode,"firstName","lastName","securityRole",disabled)
       VALUES (1,'user','Synthetic','User','user',false)`
    );
  });

  async function setup() {
    const sessionStore = new BoundedSessionStore();
    sessionStores.push(sessionStore);
    const get = vi.spyOn(sessionStore, "get");
    const sessions = createPushSessions(sessionStore);
    const forget = vi.spyOn(sessions, "forget");
    const push = createPushApplication({
      config,
      database: createPostgresEmailDatabase(f.pool),
      sessions,
      domain: { readTasks: async () => [], revalidate: async () => null },
      transport: {
        send: async () => {
          throw new Error("No provider in logout acceptance");
        },
      },
    });
    const app = createApp({
      sessionStore,
      authenticate,
      employeeStore: createEmployeeStore(f.database),
      organisationStore: createOrganisationStore(f.database),
      push,
    });
    const login = await request(app)
      .post("/api/auth/login")
      .send({ username: "user", password: "fixture" })
      .expect(200);
    const cookie = (login.headers["set-cookie"] as unknown as string[])
      .map((part) => part.split(";")[0])
      .join("; ");
    const configuration = await request(app).get("/api/me/push").set("Cookie", cookie).expect(200);
    expect(typeof configuration.body.sessionEpoch).toBe("string");
    await request(app)
      .put("/api/me/push/subscription")
      .set("Cookie", cookie)
      .set("X-Nlistly-Push", "1")
      .set("X-Nlistly-Push-Session", configuration.body.sessionEpoch as string)
      .send({ subscription, events: ["panel_assigned"] })
      .expect(200);
    const [device] = await push.routes.store.activeSubscriptions(new Date());
    expect(device).toBeDefined();
    expect(await sessions.isActive(device!.sessionHash)).toBe(true);
    await request(app).get("/api/auth/me").set("Cookie", cookie).expect(200);
    const originalSessionId = get.mock.calls.at(-1)![0];
    return { app, push, cookie, sessions, forget, device: device!, originalSessionId };
  }

  it("destroys the original roleless login before releasing its observed subscription row lock", async () => {
    const { app, push, cookie, sessions, forget, device, originalSessionId } = await setup();
    await f.pool.query('UPDATE employees SET "securityRole"=NULL WHERE id=1');
    const holder = await f.pool.connect();
    const holderPid = Number((await holder.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid);
    await holder.query("BEGIN");
    await holder.query("SELECT id FROM push_subscriptions WHERE id=$1 FOR UPDATE", [device.id]);
    const logout = request(app)
      .post("/api/auth/logout")
      .set("Cookie", cookie)
      .then((response) => response.status);
    try {
      await vi.waitFor(
        async () => {
          const { rows } = await f.pool.query(
            `SELECT waiting.pid, pg_blocking_pids(waiting.pid) AS blockers, lock.mode
           FROM pg_stat_activity waiting JOIN pg_locks lock ON lock.pid=waiting.pid
           WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND NOT lock.granted
           AND $2=ANY(pg_blocking_pids(waiting.pid))
           AND waiting.query LIKE 'SELECT id FROM push_subscriptions WHERE session_hash=%'`,
            [f.schemaName, holderPid]
          );
          expect(rows.length).toBeGreaterThan(0);
        },
        { timeout: 2000, interval: 10 }
      );
      expect(forget).toHaveBeenCalledExactlyOnceWith(originalSessionId);
      expect(await sessions.isActive(device.sessionHash)).toBe(false);
      const logoutStatus = await within(logout, 200);
      const originalCookieStatus = (await request(app).get("/api/auth/me").set("Cookie", cookie))
        .status;
      expect({ logoutStatus, originalCookieStatus }).toEqual({
        logoutStatus: 204,
        originalCookieStatus: 401,
      });
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
      await logout;
      await vi.waitFor(async () => {
        expect(
          (await f.pool.query("SELECT id FROM push_subscriptions WHERE id=$1", [device.id])).rows
        ).toHaveLength(0);
      });
      await push.stop();
    }
  });

  it("bounds best-effort row-lock cleanup and releases its SQL connection without restoring the session", async () => {
    const { push, sessions, device, originalSessionId } = await setup();
    const holder = await f.pool.connect();
    const holderPid = Number((await holder.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid);
    await holder.query("BEGIN");
    await holder.query("SELECT id FROM push_subscriptions WHERE id=$1 FOR UPDATE", [device.id]);
    const revocation = push.revokeSession(originalSessionId).then(
      () => ({ kind: "resolved" as const }),
      (error: unknown) => ({ kind: "rejected" as const, error })
    );
    try {
      await vi.waitFor(
        async () => {
          expect(
            (
              await f.pool.query(
                `SELECT waiting.pid FROM pg_stat_activity waiting
           WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock'
           AND $2=ANY(pg_blocking_pids(waiting.pid))
           AND waiting.query LIKE 'SELECT id FROM push_subscriptions WHERE session_hash=%'`,
                [f.schemaName, holderPid]
              )
            ).rows.length
          ).toBeGreaterThan(0);
        },
        { timeout: 500, interval: 10 }
      );
      const outcome = await within(revocation, 1500);
      expect(outcome).toMatchObject({ kind: "rejected", error: { code: "55P03" } });
      expect(await sessions.isActive(device.sessionHash)).toBe(false);
      expect(
        (await f.pool.query("SELECT id FROM push_subscriptions WHERE id=$1", [device.id])).rows
      ).toHaveLength(1);
      expect(
        (
          await f.pool.query(
            "SELECT pid FROM pg_stat_activity WHERE datname=$1 AND $2=ANY(pg_blocking_pids(pid))",
            [f.schemaName, holderPid]
          )
        ).rows
      ).toHaveLength(0);
      expect(f.pool.waitingCount).toBe(0);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
      await revocation;
      await push.stop();
    }
  });

  it("bounds a non-locking cleanup statement and rolls back the partial deletion", async () => {
    const { push, sessions, device, originalSessionId } = await setup();
    await push.routes.store.reconcile(
      device,
      "panel_assigned",
      [{ type: "panel_assigned", key: "10:20", recipientId: 1 }],
      new Date()
    );
    const before = (await f.pool.query("SELECT id,state FROM push_deliveries ORDER BY id")).rows;
    expect(before).toHaveLength(1);
    await f.pool.query(`
      CREATE FUNCTION owned_logout_cleanup_pause() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_sleep(4); RETURN OLD; END $$;
      CREATE TRIGGER owned_logout_cleanup_pause BEFORE DELETE ON push_subscriptions
      FOR EACH ROW EXECUTE FUNCTION owned_logout_cleanup_pause()`);
    const revocation = push.revokeSession(originalSessionId).then(
      () => ({ kind: "resolved" as const }),
      (error: unknown) => ({ kind: "rejected" as const, error })
    );
    try {
      await vi.waitFor(
        async () => {
          expect(
            (
              await f.pool.query(
                `SELECT pid FROM pg_stat_activity WHERE datname=$1 AND wait_event='PgSleep'
           AND query='DELETE FROM push_subscriptions WHERE session_hash=$1'`,
                [f.schemaName]
              )
            ).rows
          ).toHaveLength(1);
        },
        { timeout: 500, interval: 10 }
      );
      expect(await within(revocation, 2500)).toMatchObject({
        kind: "rejected",
        error: { code: "57014" },
      });
      expect(await sessions.isActive(device.sessionHash)).toBe(false);
      expect((await f.pool.query("SELECT id,state FROM push_deliveries ORDER BY id")).rows).toEqual(
        before
      );
      expect(
        (await f.pool.query("SELECT id FROM push_subscriptions WHERE id=$1", [device.id])).rows
      ).toHaveLength(1);
    } finally {
      await revocation;
      await f.pool.query(
        "DROP TRIGGER owned_logout_cleanup_pause ON push_subscriptions; DROP FUNCTION owned_logout_cleanup_pause()"
      );
      expect(
        (
          await f.pool.query(
            "SELECT proname FROM pg_proc WHERE proname='owned_logout_cleanup_pause'"
          )
        ).rows
      ).toHaveLength(0);
      await push.stop();
    }
  });
});
