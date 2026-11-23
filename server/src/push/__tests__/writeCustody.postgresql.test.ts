import { createECDH, randomBytes } from "node:crypto";
import type { RequestHandler } from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../http/app.js";
import { BoundedSessionStore } from "../../auth/sessionStore.js";
import { createEmployeeStore } from "../../db/people/employees.js";
import { createOrganisationStore } from "../../db/organisation/organisation.js";
import { createPostgresEmailDatabase } from "../../notifications/store.js";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { createPushApplication } from "../application.js";
import { createPushSessions } from "../sessions.js";
import { createPushStore } from "../store.js";

vi.mock("dotenv", () => ({ default: { config: () => ({}) }, config: () => ({}) }));
vi.mock("../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
const pair = createECDH("prime256v1");
pair.generateKeys();
const config = {
  enabled: true as const,
  appUrl: "https://nlistly.example",
  vapid: {
    subject: "mailto:fixture@example.invalid",
    publicKey: pair.getPublicKey().toString("base64url"),
    privateKey: pair.getPrivateKey().toString("base64url"),
  },
};
const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/owned-write-custody",
  keys: {
    p256dh: pair.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  },
};
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: req.body.username as string, authorizedByGroupSearch: true }, (error) =>
    next(error ?? undefined)
  );
const sessionStores: BoundedSessionStore[] = [];
const cleanupJobs: Promise<void>[] = [];
afterEach(async () => {
  try {
    await Promise.all(cleanupJobs.splice(0));
  } finally {
    for (const store of sessionStores.splice(0)) store.close();
    vi.restoreAllMocks();
  }
});

describe.skipIf(!explicit)(
  "write-point custody of shared push endpoints on owned PostgreSQL",
  () => {
    let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
    beforeAll(async () => {
      f = await createRecruitmentPostgresFixture(explicit!);
    }, 60_000);
    afterAll(async () => {
      if (f) await f.cleanup();
    });
    beforeEach(async () => {
      await f.pool.query(
        "DELETE FROM push_deliveries; DELETE FROM push_subscriptions; DELETE FROM employees"
      );
      await f.pool
        .query(`INSERT INTO employees (id,namecode,"firstName","lastName","securityRole") VALUES
      (1,'first','Synthetic','First','user'),(2,'replacement','Synthetic','Replacement','user')`);
    });

    it("checks live write authority only after an existing endpoint row wait completes", async () => {
      const store = createPushStore(createPostgresEmailDatabase(f.pool));
      let active = true;
      const isCurrent = vi.fn(async () => active);
      const binding = {
        hash: "a".repeat(64),
        expiresAt: new Date(Date.now() + 3_600_000),
        expectedEmployeeId: 1,
        isCurrent,
      };
      await store.subscribe("first", binding, subscription, ["panel_assigned"], new Date());
      isCurrent.mockClear();
      const holder = await f.pool.connect();
      await holder.query("BEGIN");
      const pid = Number((await holder.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid);
      await holder.query("SELECT id FROM push_subscriptions FOR UPDATE");
      const pending = store
        .subscribe("first", binding, subscription, ["publish_notes"], new Date())
        .then(
          () => ({ accepted: true }),
          (error: unknown) => ({ error })
        );
      let released = false;
      try {
        await vi.waitFor(
          async () => {
            const waiters = await f.pool.query(
              `SELECT pid FROM pg_stat_activity WHERE datname=$1 AND wait_event_type='Lock'
          AND $2=ANY(pg_blocking_pids(pid)) AND query LIKE 'SELECT id FROM push_subscriptions WHERE endpoint_hash=%'`,
              [f.schemaName, pid]
            );
            expect(waiters.rows.length).toBeGreaterThan(0);
          },
          { timeout: 2500, interval: 10 }
        );
        expect(isCurrent).not.toHaveBeenCalled();
        active = false;
        await holder.query("COMMIT");
        released = true;
        expect(await pending).toMatchObject({ error: { status: 409 } });
        expect(isCurrent).toHaveBeenCalledOnce();
        expect((await f.pool.query("SELECT events FROM push_subscriptions")).rows).toEqual([
          { events: ["panel_assigned"] },
        ]);
      } finally {
        if (!released) await holder.query("ROLLBACK");
        holder.release();
        await pending;
      }
    });

    it.each(["logout", "disconnect"] as const)(
      "does not overwrite a confirmed replacement after old %s and an actor-row wait",
      async (retirement) => {
        const sessionStore = new BoundedSessionStore();
        sessionStores.push(sessionStore);
        const sessions = createPushSessions(sessionStore);
        const push = createPushApplication({
          config,
          database: createPostgresEmailDatabase(f.pool),
          sessions,
          domain: { readTasks: async () => [], revalidate: async () => null },
          transport: {
            send: async () => {
              throw new Error("No provider in write custody acceptance");
            },
          },
        });
        const revoke = push.revokeSession.bind(push);
        vi.spyOn(push, "revokeSession").mockImplementation((sid) => {
          const job = revoke(sid);
          cleanupJobs.push(job);
          return job;
        });
        type Outcome = { ok: true } | { ok: false; error: unknown };
        const oldWrites: Promise<Outcome>[] = [];
        const subscribe = push.routes.store.subscribe.bind(push.routes.store);
        vi.spyOn(push.routes.store, "subscribe").mockImplementation((...args) => {
          const job = subscribe(...args);
          if (args[0] === "first")
            oldWrites.push(
              job.then(
                () => ({ ok: true as const }),
                (error: unknown) => ({ ok: false as const, error })
              )
            );
          return job;
        });
        const app = createApp({
          sessionStore,
          authenticate,
          employeeStore: createEmployeeStore(f.database),
          organisationStore: createOrganisationStore(f.database),
          push,
        });
        const first = request.agent(app);
        const replacement = request.agent(app);
        const loginA = await first
          .post("/api/auth/login")
          .send({ username: "first", password: "fixture" })
          .expect(200);
        const cookieA = (loginA.headers["set-cookie"] as unknown as string[])
          .map((part) => part.split(";")[0])
          .join("; ");
        const epochA = (await first.get("/api/me/push").expect(200)).body.sessionEpoch as string;
        const holder = await f.pool.connect();
        await holder.query("BEGIN");
        const holderPid = Number(
          (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid
        );
        await holder.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
        const listener = app.listen(0, "127.0.0.1");
        await new Promise<void>((resolve) => listener.once("listening", resolve));
        const port = (listener.address() as { port: number }).port;
        const abort = new AbortController();
        const oldResponse = fetch(`http://127.0.0.1:${port}/api/me/push/subscription`, {
          method: "PUT",
          signal: abort.signal,
          headers: {
            Cookie: cookieA,
            "Content-Type": "application/json",
            "X-Nlistly-Push": "1",
            "X-Nlistly-Push-Session": epochA,
          },
          body: JSON.stringify({ subscription, events: ["panel_assigned"] }),
        }).then(
          async (response) => {
            await response.arrayBuffer();
            return { status: response.status };
          },
          (error: unknown) => ({ error })
        );
        let released = false;
        try {
          await vi.waitFor(
            async () => {
              const waiters = await f.pool.query(
                `SELECT pid FROM pg_stat_activity WHERE datname=$1 AND wait_event_type='Lock'
          AND $2=ANY(pg_blocking_pids(pid)) AND query LIKE 'SELECT id,namecode%'`,
                [f.schemaName, holderPid]
              );
              expect(waiters.rows.length).toBeGreaterThan(0);
            },
            { timeout: 2500, interval: 10 }
          );
          if (retirement === "logout") {
            await first.post("/api/auth/logout").expect(204);
            await first.get("/api/auth/me").expect(401);
          } else {
            abort.abort();
            await oldResponse;
            await first.get("/api/auth/me").expect(200);
          }
          await replacement
            .post("/api/auth/login")
            .send({ username: "replacement", password: "fixture" })
            .expect(200);
          const epochB = (await replacement.get("/api/me/push").expect(200)).body
            .sessionEpoch as string;
          await replacement
            .put("/api/me/push/subscription")
            .set("X-Nlistly-Push", "1")
            .set("X-Nlistly-Push-Session", epochB)
            .send({ subscription, events: ["publish_notes"] })
            .expect(200);
          const readB = () =>
            replacement
              .post("/api/me/push/subscription/status")
              .set("X-Nlistly-Push", "1")
              .set("X-Nlistly-Push-Session", epochB)
              .send({ endpoint: subscription.endpoint });
          expect((await readB().expect(200)).body).toEqual({
            subscribed: true,
            events: ["publish_notes"],
          });
          await holder.query("COMMIT");
          released = true;
          await oldResponse;
          expect(oldWrites).toHaveLength(1);
          const outcome = await oldWrites[0]!;
          // The replacement was confirmed BEFORE the retired transaction resumed.
          expect((await readB().expect(200)).body).toEqual({
            subscribed: true,
            events: ["publish_notes"],
          });
          expect(
            (
              await f.pool.query(
                "SELECT employee_id::int AS employee_id,events FROM push_subscriptions"
              )
            ).rows
          ).toEqual([{ employee_id: 2, events: ["publish_notes"] }]);
          expect(outcome).toMatchObject({ ok: false, error: { status: 409 } });
        } finally {
          if (!released) await holder.query("ROLLBACK");
          holder.release();
          await oldResponse;
          await Promise.all(oldWrites);
          await new Promise<void>((resolve, reject) =>
            listener.close((error) => (error ? reject(error) : resolve()))
          );
        }
      },
      12_000
    );
  }
);
