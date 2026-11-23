import { createECDH, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { RequestHandler } from "express";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { createPostgresEmailDatabase } from "../../notifications/store.js";
import { createEmployeeStore } from "../../db/people/employees.js";
import { createOrganisationStore } from "../../db/organisation/organisation.js";
import { BoundedSessionStore } from "../../auth/sessionStore.js";
import { createPushSessions } from "../sessions.js";
import { createApp } from "../../http/app.js";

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
  endpoint: "https://fcm.googleapis.com/fcm/send/owned-http",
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
const logoutCleanups: Promise<void>[] = [];
async function drainLogoutCleanup() {
  await Promise.all(logoutCleanups.splice(0));
}
afterEach(async () => {
  try {
    await drainLogoutCleanup();
  } finally {
    for (const store of sessionStores.splice(0)) store.close();
    vi.restoreAllMocks();
  }
});

describe.skipIf(!explicit)("mounted push HTTP and session boundary on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(explicit!);
  }, 60000);
  afterAll(async () => {
    if (f) await f.cleanup();
  });
  beforeEach(async () => {
    await f.pool.query(
      "DELETE FROM push_deliveries; DELETE FROM push_subscriptions; DELETE FROM employees"
    );
    await f.pool
      .query(`INSERT INTO employees (id,namecode,"firstName","lastName","securityRole",disabled) VALUES
      (1,'user','Synthetic','User','user',false),(2,'recruiter','Synthetic','Recruiter','recruiter',false),
      (3,'manager','Synthetic','Manager','manager',false),(4,'admin','Synthetic','Admin','admin',false),
      (5,'roleless','Synthetic','Roleless',NULL,false),(6,'disabled','Synthetic','Disabled','admin',true)`);
  });
  async function setup(enabled = true) {
    const { createPushApplication } = await import("../application.js");
    const sessions = new BoundedSessionStore();
    sessionStores.push(sessions);
    const domain = {
      readTasks: vi.fn(async () => []),
      revalidate: vi.fn(async (): Promise<{ path: string } | null> => ({ path: "/interviews/10" })),
    };
    const push = createPushApplication({
      config: enabled ? config : { enabled: false },
      database: createPostgresEmailDatabase(f.pool),
      sessions: createPushSessions(sessions),
      domain,
      transport: {
        send: async () => {
          throw new Error("Real providers are forbidden in HTTP acceptance");
        },
      },
    });
    const app = createApp({
      sessionStore: sessions,
      authenticate,
      employeeStore: createEmployeeStore(f.database),
      organisationStore: createOrganisationStore(f.database),
      push,
    });
    // Logout ends SID authority immediately and intentionally does not await SQL.
    // Observe the real cleanup promise so fixture teardown never races that SQL.
    const revokeSession = push.revokeSession.bind(push);
    vi.spyOn(push, "revokeSession").mockImplementation((sessionId) => {
      const cleanup = revokeSession(sessionId);
      logoutCleanups.push(cleanup);
      return cleanup;
    });
    return { app, push, domain };
  }

  it("returns a read-only opaque epoch for the actual session and canonical self employee", async () => {
    const { app, push } = await setup();
    const binding = vi.spyOn(push.routes.sessions, "binding");
    const client = request.agent(app);
    const login = await client
      .post("/api/auth/login")
      .send({ username: "USER", password: "fixture" })
      .expect(200);
    const first = await client.get("/api/me/push?employeeId=4").expect(200);
    expect(first.body.sessionEpoch).not.toBe((await binding.mock.results[0]!.value).hash);
    expect(first.text).not.toContain(binding.mock.calls[0]![0]);
    expect(first.body).toEqual({
      enabled: true,
      publicKey: config.vapid.publicKey,
      employeeId: 1,
      sessionEpoch: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(first.headers["cache-control"]).toBe("no-store");
    expect(first.headers["x-content-type-options"]).toBe("nosniff");
    expect((await client.get("/api/me/push").expect(200)).body).toEqual(first.body);
    expect(JSON.stringify(login.headers["set-cookie"])).not.toContain(first.body.sessionEpoch);
    expect((await f.pool.query("SELECT * FROM push_subscriptions")).rows).toEqual([]);
    expect((await f.pool.query("SELECT * FROM push_deliveries")).rows).toEqual([]);
    await client.post("/api/auth/logout").expect(204);
    await client
      .post("/api/auth/login")
      .send({ username: "user", password: "fixture" })
      .expect(200);
    const replacement = await client.get("/api/me/push").expect(200);
    expect(replacement.body.employeeId).toBe(1);
    expect(replacement.body.sessionEpoch).toMatch(/^[a-f0-9]{64}$/);
    expect(replacement.body.sessionEpoch).not.toBe(first.body.sessionEpoch);
  });

  it("changes the epoch when the same SID resolves a reassigned canonical employee", async () => {
    const { app, push } = await setup();
    const client = request.agent(app);
    await client
      .post("/api/auth/login")
      .send({ username: "user", password: "fixture" })
      .expect(200);
    const before = (await client.get("/api/me/push").expect(200)).body;
    const bindings = vi.spyOn(push.routes.sessions, "binding");
    await client.get("/api/me/push").expect(200);
    const sidHash = (await bindings.mock.results[0]!.value).hash;
    await f.pool.query(
      "UPDATE employees SET namecode='former-user' WHERE id=1; UPDATE employees SET namecode='user' WHERE id=2"
    );
    const replacement = (await client.get("/api/me/push").expect(200)).body;
    expect(replacement.employeeId).toBe(2);
    expect((await bindings.mock.results.at(-1)!.value).hash).toBe(sidHash);
    expect(replacement.sessionEpoch).not.toBe(before.sessionEpoch);
    await client
      .put("/api/me/push/subscription")
      .set("X-Nlistly-Push", "1")
      .set("X-Nlistly-Push-Session", before.sessionEpoch)
      .send({ subscription, events: ["panel_assigned"] })
      .expect(409);
    expect((await f.pool.query("SELECT * FROM push_subscriptions")).rows).toEqual([]);
    await client
      .put("/api/me/push/subscription")
      .set("X-Nlistly-Push", "1")
      .set("X-Nlistly-Push-Session", replacement.sessionEpoch)
      .send({ subscription, events: ["panel_assigned"], employeeId: 1 })
      .expect(200);
    expect((await f.pool.query("SELECT employee_id FROM push_subscriptions")).rows).toEqual([
      { employee_id: 2 },
    ]);
  });

  it.each(["subscribe", "status", "unsubscribe"] as const)(
    "rejects actor reassignment after epoch preflight inside fresh %s authority",
    async (operation) => {
      const { app, push } = await setup();
      const client = request.agent(app);
      await client
        .post("/api/auth/login")
        .send({ username: "user", password: "fixture" })
        .expect(200);
      const epoch = (await client.get("/api/me/push").expect(200)).body.sessionEpoch as string;
      await client
        .put("/api/me/push/subscription")
        .set("X-Nlistly-Push", "1")
        .set("X-Nlistly-Push-Session", epoch)
        .send({ subscription, events: ["panel_assigned"] })
        .expect(200);
      const before = (await f.pool.query("SELECT * FROM push_subscriptions ORDER BY id")).rows;
      const reassign = async () => {
        await f.pool.query(
          "UPDATE employees SET namecode='former-user' WHERE id=1; UPDATE employees SET namecode='user' WHERE id=2"
        );
      };
      let attempt;
      if (operation === "subscribe") {
        const actual = push.routes.store.subscribe.bind(push.routes.store);
        vi.spyOn(push.routes.store, "subscribe").mockImplementationOnce(async (...args) => {
          await reassign();
          return actual(...args);
        });
        attempt = client
          .put("/api/me/push/subscription")
          .send({ subscription, events: ["publish_notes"], employeeId: 2 });
      } else if (operation === "status") {
        const actual = push.routes.store.status.bind(push.routes.store);
        vi.spyOn(push.routes.store, "status").mockImplementationOnce(async (...args) => {
          await reassign();
          return actual(...args);
        });
        attempt = client
          .post("/api/me/push/subscription/status")
          .send({ endpoint: subscription.endpoint });
      } else {
        const actual = push.routes.store.unsubscribe.bind(push.routes.store);
        vi.spyOn(push.routes.store, "unsubscribe").mockImplementationOnce(async (...args) => {
          await reassign();
          return actual(...args);
        });
        attempt = client
          .delete("/api/me/push/subscription")
          .send({ endpoint: subscription.endpoint });
      }
      await attempt.set("X-Nlistly-Push", "1").set("X-Nlistly-Push-Session", epoch).expect(409);
      expect((await f.pool.query("SELECT * FROM push_subscriptions ORDER BY id")).rows).toEqual(
        before
      );
    }
  );

  it.each(["user", "admin"])(
    "rejects an old epoch after replacement login as %s without reading or mutating bindings",
    async (username) => {
      const { app, push } = await setup();
      const client = request.agent(app);
      await client
        .post("/api/auth/login")
        .send({ username: "user", password: "fixture" })
        .expect(200);
      const oldEpoch = (await client.get("/api/me/push").expect(200)).body.sessionEpoch as string;
      await client.post("/api/auth/logout").expect(204);
      await client.post("/api/auth/login").send({ username, password: "fixture" }).expect(200);
      const epoch = (await client.get("/api/me/push").expect(200)).body.sessionEpoch as string;
      await client
        .put("/api/me/push/subscription")
        .set("X-Nlistly-Push", "1")
        .set("X-Nlistly-Push-Session", epoch)
        .send({ subscription, events: ["panel_assigned"] })
        .expect(200);
      const before = (await f.pool.query("SELECT * FROM push_subscriptions ORDER BY id")).rows;
      const subscribe = vi.spyOn(push.routes.store, "subscribe");
      const status = vi.spyOn(push.routes.store, "status");
      const unsubscribe = vi.spyOn(push.routes.store, "unsubscribe");
      for (const token of [oldEpoch, "", "not-an-epoch"]) {
        for (const [method, path, body] of [
          ["put", "/subscription", { subscription, events: ["publish_notes"] }],
          ["post", "/subscription/status", { endpoint: subscription.endpoint }],
          ["delete", "/subscription", { endpoint: subscription.endpoint }],
        ] as const) {
          const attempt = client[method](`/api/me/push${path}`).set("X-Nlistly-Push", "1");
          if (token) attempt.set("X-Nlistly-Push-Session", token);
          await attempt.send(body).expect(409);
          expect((await f.pool.query("SELECT * FROM push_subscriptions ORDER BY id")).rows).toEqual(
            before
          );
        }
      }
      await client
        .put("/api/me/push/subscription")
        .set("X-Nlistly-Push", "1")
        .type("json")
        .send("not json")
        .expect(409);
      await client
        .put("/api/me/push/subscription")
        .set("X-Nlistly-Push", "1")
        .set("X-Nlistly-Push-Session", oldEpoch)
        .send({ padding: "x".repeat(20000) })
        .expect(409);
      await request(app)
        .put("/api/me/push/subscription")
        .set("X-Nlistly-Push", "1")
        .set("X-Nlistly-Push-Session", epoch)
        .send({ subscription, events: ["panel_assigned"] })
        .expect(401);
      expect(subscribe).not.toHaveBeenCalled();
      expect(status).not.toHaveBeenCalled();
      expect(unsubscribe).not.toHaveBeenCalled();
      await client
        .post("/api/me/push/subscription/status")
        .set("X-Nlistly-Push", "1")
        .set("X-Nlistly-Push-Session", epoch)
        .send({ endpoint: subscription.endpoint })
        .expect(200, { subscribed: true, events: ["panel_assigned"] });
    }
  );

  it("returns nullable disabled metadata without creating SQL subscriptions", async () => {
    const { app } = await setup(false);
    const client = request.agent(app);
    await client
      .post("/api/auth/login")
      .send({ username: "user", password: "fixture" })
      .expect(200);
    await client.get("/api/me/push").expect(200, {
      enabled: false,
      publicKey: null,
      sessionEpoch: null,
      employeeId: null,
    });
    expect((await f.pool.query("SELECT * FROM push_subscriptions")).rows).toEqual([]);
  });

  it.each(["user", "recruiter", "manager", "admin"])(
    "allows %s self-service without an email address or email setting",
    async (username) => {
      const { app } = await setup();
      const client = request.agent(app);
      await client.post("/api/auth/login").send({ username, password: "fixture" }).expect(200);
      const response = await client.get("/api/me/push").expect(200);
      expect(response.body).toEqual({
        enabled: true,
        publicKey: config.vapid.publicKey,
        sessionEpoch: expect.stringMatching(/^[a-f0-9]{64}$/),
        employeeId: ["user", "recruiter", "manager", "admin"].indexOf(username) + 1,
      });
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.text).not.toContain(config.vapid.privateKey);
    }
  );

  it("checks authentication, current application access and CSRF before decoding push bodies", async () => {
    const { app } = await setup();
    await request(app).put("/API/ME/PUSH/subscription").type("json").send("not json").expect(401);
    const client = request.agent(app);
    await client
      .post("/api/auth/login")
      .send({ username: "user", password: "fixture" })
      .expect(200);
    await client.put("/api/me/push/subscription").type("json").send("not json").expect(403);
    const epoch = (await client.get("/api/me/push").expect(200)).body.sessionEpoch as string;
    await client
      .put("/api/me/push/subscription")
      .set("X-Nlistly-Push", "1")
      .set("Origin", "https://attacker.invalid")
      .set("X-Nlistly-Push-Session", epoch)
      .send({ subscription, events: [] })
      .expect(403);
    await client
      .put("/api/me/push/subscription")
      .set("X-Nlistly-Push", "1")
      .set("X-Nlistly-Push-Session", epoch)
      .send({ padding: "x".repeat(20000) })
      .expect(413);
    for (const username of ["roleless", "disabled", "missing"]) {
      const denied = request.agent(app);
      await denied.post("/api/auth/login").send({ username, password: "fixture" }).expect(200);
      await denied.get("/api/me/push").expect(403);
      await denied
        .put("/api/me/push/subscription")
        .set("X-Nlistly-Push", "1")
        .set("X-Nlistly-Push-Session", epoch)
        .type("json")
        .send("not json")
        .expect(403);
    }
    expect(
      (await f.pool.query("SELECT count(*)::int AS count FROM push_subscriptions")).rows[0]!.count
    ).toBe(0);
  });

  it("round-trips opt-in, revalidates opaque background deliveries and revokes before roleless logout", async () => {
    const { app, push, domain } = await setup();
    const client = request.agent(app);
    await client
      .post("/api/auth/login")
      .send({ username: "user", password: "fixture" })
      .expect(200);
    const epoch = (await client.get("/api/me/push").expect(200)).body.sessionEpoch as string;
    await client
      .put("/api/me/push/subscription")
      .set("X-Nlistly-Push", "1")
      .set("X-Nlistly-Push-Session", epoch)
      .send({ subscription, events: ["panel_assigned"], employeeId: 4 })
      .expect(200);
    expect(
      (
        await client
          .post("/api/me/push/subscription/status")
          .set("X-Nlistly-Push", "1")
          .set("X-Nlistly-Push-Session", epoch)
          .send({ endpoint: subscription.endpoint })
          .expect(200)
      ).body
    ).toEqual({ subscribed: true, events: ["panel_assigned"] });
    const [device] = await push.routes.store.activeSubscriptions(new Date());
    expect(device!.employeeId).toBe(1);
    await push.routes.store.reconcile(
      device!,
      "panel_assigned",
      [{ type: "panel_assigned", key: "10:20", recipientId: 1 }],
      new Date()
    );
    const delivery = await push.routes.store.claim(new Date());
    const message = await client.get(`/api/me/push/deliveries/${delivery!.id}`).expect(200);
    expect(message.body).toMatchObject({ title: "Nlistly", url: "/interviews/10" });
    expect(message.text).not.toMatch(/Synthetic|p256dh|session_hash|endpoint/);
    domain.revalidate.mockResolvedValueOnce(null);
    await client.get(`/api/me/push/deliveries/${delivery!.id}`).expect(404);
    const other = request.agent(app);
    await other
      .post("/api/auth/login")
      .send({ username: "admin", password: "fixture" })
      .expect(200);
    await other.get(`/api/me/push/deliveries/${delivery!.id}`).expect(404);
    await f.pool.query('UPDATE employees SET "securityRole"=NULL WHERE id=1');
    await client.get("/api/me/push").expect(403);
    await client.post("/api/auth/logout").expect(204);
    await drainLogoutCleanup();
    expect(
      (await f.pool.query("SELECT count(*)::int AS count FROM push_subscriptions")).rows[0]!.count
    ).toBe(0);
    expect(
      (await f.pool.query("SELECT count(*)::int AS count FROM push_deliveries")).rows[0]!.count
    ).toBe(0);
  });

  it("does not display a category disabled during a pending workflow read", async () => {
    const { app, push, domain } = await setup();
    const client = request.agent(app);
    await client
      .post("/api/auth/login")
      .send({ username: "user", password: "fixture" })
      .expect(200);
    const epoch = (await client.get("/api/me/push").expect(200)).body.sessionEpoch as string;
    await client
      .put("/api/me/push/subscription")
      .set("X-Nlistly-Push", "1")
      .set("X-Nlistly-Push-Session", epoch)
      .send({ subscription, events: ["panel_assigned"] })
      .expect(200);
    const [device] = await push.routes.store.activeSubscriptions(new Date());
    await push.routes.store.reconcile(
      device!,
      "panel_assigned",
      [{ type: "panel_assigned", key: "10:20", recipientId: 1 }],
      new Date()
    );
    const delivery = await push.routes.store.claim(new Date());
    let entered!: () => void;
    let release!: (value: { path: string }) => void;
    const reading = new Promise<void>((resolve) => {
      entered = resolve;
    });
    domain.revalidate.mockImplementationOnce(() => {
      entered();
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    const pending = client
      .get(`/api/me/push/deliveries/${delivery!.id}`)
      .then((response) => response);
    try {
      await reading;
      await client
        .put("/api/me/push/subscription")
        .set("X-Nlistly-Push", "1")
        .set("X-Nlistly-Push-Session", epoch)
        .send({ subscription, events: [] })
        .expect(200);
    } finally {
      release({ path: "/interviews/10" });
    }
    expect((await pending).status).toBe(404);
  });
});
