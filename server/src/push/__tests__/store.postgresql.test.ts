import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createECDH, randomBytes } from "node:crypto";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { createPostgresEmailDatabase } from "../../notifications/store.js";

vi.mock("../../db/index.js", () => {
  throw new Error("Push persistence must use the owned pool");
});
const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
const now = new Date("2026-11-22T01:00:00Z");
const session = { hash: "a".repeat(64), expiresAt: new Date("2026-11-22T13:00:00Z") };
const pair = createECDH("prime256v1");
pair.generateKeys();
const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/fictional-owned-device",
  keys: {
    p256dh: pair.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  },
};
describe.skipIf(!explicit)("durable browser push schema on PostgreSQL 18", () => {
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
      (1,'actor','Synthetic','Actor','user',false), (2,'other','Synthetic','Other','manager',false),
      (3,'revoked','Synthetic','Revoked',NULL,false), (4,'disabled','Synthetic','Disabled','admin',true)`);
  });

  it("installs independent subscriptions and delivery state through the native journal", async () => {
    const result = await f.pool.query(
      "SELECT to_regclass('public.push_subscriptions')::text AS subscriptions, to_regclass('public.push_deliveries')::text AS deliveries"
    );
    expect(result.rows).toEqual([
      { subscriptions: "push_subscriptions", deliveries: "push_deliveries" },
    ]);
  });

  it("round-trips explicit device preferences for the current employee and session only", async () => {
    const { createPushStore } = await import("../store.js");
    const store = createPushStore(createPostgresEmailDatabase(f.pool));
    expect(await store.subscribe("ACTOR", session, subscription, ["panel_assigned"], now)).toEqual({
      subscribed: true,
      events: ["panel_assigned"],
    });
    expect(await store.status("actor", session, subscription.endpoint, now)).toEqual({
      subscribed: true,
      events: ["panel_assigned"],
    });
    expect((await store.status("other", session, subscription.endpoint, now)).subscribed).toBe(
      false
    );
    expect(
      (
        await store.status(
          "actor",
          { ...session, hash: "b".repeat(64) },
          subscription.endpoint,
          now
        )
      ).subscribed
    ).toBe(false);
    expect(
      (
        await store.status(
          "actor",
          session,
          subscription.endpoint,
          new Date("2026-11-23T00:00:00Z")
        )
      ).subscribed
    ).toBe(false);
    expect(
      (
        await f.pool.query(
          "SELECT employee_id::text AS employee_id,session_hash,events FROM push_subscriptions"
        )
      ).rows
    ).toEqual([{ employee_id: "1", session_hash: session.hash, events: ["panel_assigned"] }]);
  });

  it("refuses induction through the recurring reconciliation API", async () => {
    const { createPushStore } = await import("../store.js");
    const store = createPushStore(createPostgresEmailDatabase(f.pool));
    await store.subscribe("actor", session, subscription, ["panel_assigned"], now);
    const [device] = await store.activeSubscriptions(now);
    await expect(store.reconcile(device!, "induction_work", [], now)).rejects.toMatchObject({
      status: 400,
    });
  });

  it.each(["revoked", "disabled", "missing", " actor"])(
    "rejects inactive or unlinked identity %s before subscription writes",
    async (username) => {
      const { createPushStore } = await import("../store.js");
      const store = createPushStore(createPostgresEmailDatabase(f.pool));
      await expect(
        store.subscribe(username, session, subscription, ["panel_assigned"], now)
      ).rejects.toMatchObject({ status: 403 });
      expect(
        (await f.pool.query("SELECT count(*)::int AS count FROM push_subscriptions")).rows
      ).toEqual([{ count: 0 }]);
    }
  );

  it.each([
    "http://fcm.googleapis.com/fcm/send/device",
    "https://127.0.0.1/internal",
    "https://metadata.google.internal/computeMetadata/v1/",
    "https://fcm.googleapis.com.attacker.invalid/device",
    "https://user:secret@fcm.googleapis.com/device",
    "https://fcm.googleapis.com:444/device",
    "https://fcm.googleapis.com/device#fragment",
  ])(
    "refuses non-vendor or unsafe endpoint %s before storage or network access",
    async (endpoint) => {
      const { createPushStore } = await import("../store.js");
      const store = createPushStore(createPostgresEmailDatabase(f.pool));
      await expect(
        store.subscribe("actor", session, { ...subscription, endpoint }, ["panel_assigned"], now)
      ).rejects.toMatchObject({ status: 400 });
      expect(
        (await f.pool.query("SELECT count(*)::int AS count FROM push_subscriptions")).rows[0]!.count
      ).toBe(0);
    }
  );

  it("rejects malformed encryption keys, event selections and expired bindings", async () => {
    const { createPushStore } = await import("../store.js");
    const store = createPushStore(createPostgresEmailDatabase(f.pool));
    await expect(
      store.subscribe(
        "actor",
        session,
        { ...subscription, keys: { ...subscription.keys, auth: "invalid" } },
        ["panel_assigned"],
        now
      )
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      store.subscribe("actor", session, subscription, ["panel_assigned", "panel_assigned"], now)
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      store.subscribe("actor", session, subscription, ["invented"] as never, now)
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      store.subscribe("actor", { ...session, expiresAt: now }, subscription, [], now)
    ).rejects.toMatchObject({ status: 400 });
    expect(
      (await f.pool.query("SELECT count(*)::int AS count FROM push_subscriptions")).rows[0]!.count
    ).toBe(0);
  });

  it("durably suppresses unchanged work and creates a new occurrence after resolution", async () => {
    const { createPushStore } = await import("../store.js");
    const store = createPushStore(createPostgresEmailDatabase(f.pool));
    await store.subscribe("actor", session, subscription, ["panel_assigned"], now);
    const [device] = await store.activeSubscriptions(now);
    const task = { recipientId: 1, type: "panel_assigned" as const, key: "20:30" };
    await store.reconcile(device!, "panel_assigned", [task], now);
    await store.reconcile(device!, "panel_assigned", [task], now);
    expect(
      (await f.pool.query("SELECT count(*)::int AS count FROM push_deliveries")).rows[0]!.count
    ).toBe(1);
    const claimed = await store.claim(now);
    expect(claimed).toMatchObject({ type: "panel_assigned", key: "20:30", attempts: 1 });
    expect(await store.claim(now)).toBeNull();
    expect(
      await store.finish(
        { ...claimed!, leaseToken: "00000000-0000-4000-8000-000000000000" },
        "accepted",
        now
      )
    ).toBe(false);
    expect(await store.finish(claimed!, "accepted", now)).toBe(true);
    await store.reconcile(device!, "panel_assigned", [task], now);
    expect(await store.claim(now)).toBeNull();
    await store.reconcile(device!, "panel_assigned", [], now);
    await store.reconcile(device!, "panel_assigned", [task], now);
    expect(
      (await f.pool.query("SELECT count(*)::int AS count FROM push_deliveries")).rows[0]!.count
    ).toBe(2);
  });

  it("revokes only the current browser binding and removes its queued delivery references", async () => {
    const { createPushStore } = await import("../store.js");
    const store = createPushStore(createPostgresEmailDatabase(f.pool));
    await store.subscribe("actor", session, subscription, ["panel_assigned"], now);
    const [device] = await store.activeSubscriptions(now);
    await store.reconcile(
      device!,
      "panel_assigned",
      [{ recipientId: 1, type: "panel_assigned", key: "20:30" }],
      now
    );
    await store.unsubscribe("other", session, subscription.endpoint);
    expect((await store.status("actor", session, subscription.endpoint, now)).subscribed).toBe(
      true
    );
    await store.revokeSession(session.hash);
    expect(await store.activeSubscriptions(now)).toEqual([]);
    expect(
      (await f.pool.query("SELECT count(*)::int AS count FROM push_deliveries")).rows[0]!.count
    ).toBe(0);
  });

  it("never reclaims an expired uncertain sending attempt", async () => {
    const { createPushStore } = await import("../store.js");
    const store = createPushStore(createPostgresEmailDatabase(f.pool));
    await store.subscribe("actor", session, subscription, ["panel_assigned"], now);
    const [device] = await store.activeSubscriptions(now);
    await store.reconcile(
      device!,
      "panel_assigned",
      [{ recipientId: 1, type: "panel_assigned", key: "20:30" }],
      now
    );
    const claimed = await store.claim(now);
    expect(await store.claim(new Date(now.getTime() + 300001))).toBeNull();
    expect((await f.pool.query("SELECT state,attempts FROM push_deliveries")).rows).toEqual([
      { state: "ambiguous", attempts: 1 },
    ]);
    expect(await store.finish(claimed!, "accepted", now)).toBe(false);
  });

  it("bounds queued age and active device count", async () => {
    const { createPushStore } = await import("../store.js");
    const store = createPushStore(createPostgresEmailDatabase(f.pool));
    for (let i = 0; i < 10; i++) {
      await store.subscribe(
        "actor",
        session,
        { ...subscription, endpoint: `${subscription.endpoint}-${i}` },
        ["panel_assigned"],
        now
      );
    }
    await expect(
      store.subscribe("actor", session, subscription, ["panel_assigned"], now)
    ).rejects.toMatchObject({ status: 429 });
    const [device] = await store.activeSubscriptions(now);
    await store.reconcile(
      device!,
      "panel_assigned",
      [{ recipientId: 1, type: "panel_assigned", key: "20:30" }],
      now
    );
    expect(await store.claim(new Date(now.getTime() + 21600001))).toBeNull();
    expect((await f.pool.query("SELECT state FROM push_deliveries")).rows).toEqual([
      { state: "cancelled" },
    ]);
  });

  it("binds browser readback to the same current identity, session and device revision", async () => {
    const { createPushStore } = await import("../store.js");
    const store = createPushStore(createPostgresEmailDatabase(f.pool));
    await store.subscribe("actor", session, subscription, ["panel_assigned"], now);
    const [device] = await store.activeSubscriptions(now);
    await store.reconcile(
      device!,
      "panel_assigned",
      [{ recipientId: 1, type: "panel_assigned", key: "20:30" }],
      now
    );
    const claimed = await store.claim(now);
    expect((await store.deliveryForSession("actor", session, claimed!.id, now))?.task).toEqual({
      recipientId: 1,
      type: "panel_assigned",
      key: "20:30",
    });
    expect(await store.deliveryForSession("other", session, claimed!.id, now)).toBeNull();
    expect(
      await store.deliveryForSession(
        "actor",
        { ...session, hash: "b".repeat(64) },
        claimed!.id,
        now
      )
    ).toBeNull();
    expect(await store.deliveryForSession("actor", session, "invalid", now)).toBeNull();
    await store.subscribe(
      "other",
      { ...session, hash: "b".repeat(64) },
      subscription,
      ["panel_assigned"],
      now
    );
    expect(await store.currentSubscription(device!.id, device!.revision, now)).toBeNull();
    expect(await store.deliveryForSession("actor", session, claimed!.id, now)).toBeNull();
  });
});
