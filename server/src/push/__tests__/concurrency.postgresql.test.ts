import { createECDH, randomBytes } from "node:crypto";
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { createPostgresEmailDatabase } from "../../notifications/store.js";
import { createPushStore } from "../store.js";

vi.mock("../../db/index.js", () => {
  throw new Error("Push concurrency must not import configured storage");
});
const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
const now = new Date("2026-11-22T00:00:00Z");
const binding = { hash: "a".repeat(64), expiresAt: new Date("2026-11-22T12:00:00Z") };
const pair = createECDH("prime256v1");
pair.generateKeys();
const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/owned-concurrency",
  keys: {
    p256dh: pair.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  },
};

describe.skipIf(!explicit)(
  "push authority and claim locks on independent PostgreSQL connections",
  () => {
    let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
    let store: ReturnType<typeof createPushStore>;
    beforeAll(async () => {
      f = await createRecruitmentPostgresFixture(explicit!);
      store = createPushStore(createPostgresEmailDatabase(f.pool));
    }, 60000);
    afterAll(async () => {
      if (f) await f.cleanup();
    });
    beforeEach(async () => {
      await f.pool.query(
        "DELETE FROM push_deliveries; DELETE FROM push_subscriptions; DELETE FROM employees"
      );
      await f.pool.query(
        `INSERT INTO employees (id,namecode,"firstName","lastName","securityRole") VALUES (1,'actor','Synthetic','Actor','user')`
      );
    });

    it("rejects role revocation after an observed actor-row lock wait without writing a device", async () => {
      const blocker = await f.pool.connect();
      let pending: Promise<unknown> | undefined;
      try {
        await blocker.query("BEGIN");
        const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid as number;
        await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
        pending = store.subscribe("actor", binding, subscription, ["panel_assigned"], now).then(
          () => ({ accepted: true }),
          (error: unknown) => ({ error })
        );
        let observed = false;
        for (let i = 0; i < 200; i++) {
          const state = await f.pool.query(
            "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))) AS waiting",
            [pid]
          );
          if (state.rows[0]!.waiting) {
            observed = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(observed).toBe(true);
        await blocker.query('UPDATE employees SET "securityRole"=NULL WHERE id=1');
        await blocker.query("COMMIT");
        expect(await pending).toMatchObject({ error: { status: 403 } });
        expect(
          (await f.pool.query("SELECT count(*)::int AS count FROM push_subscriptions")).rows[0]!
            .count
        ).toBe(0);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await pending;
      }
    });

    it("skips an independently locked queued receipt instead of double-claiming or blocking", async () => {
      await store.subscribe("actor", binding, subscription, ["panel_assigned"], now);
      const [device] = await store.activeSubscriptions(now);
      await store.reconcile(
        device!,
        "panel_assigned",
        [
          { type: "panel_assigned", key: "10:20", recipientId: 1 },
          { type: "panel_assigned", key: "11:21", recipientId: 1 },
        ],
        now
      );
      const id = (await f.pool.query("SELECT id FROM push_deliveries ORDER BY id LIMIT 1")).rows[0]!
        .id as string;
      const blocker = await f.pool.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT id FROM push_deliveries WHERE id=$1 FOR UPDATE", [id]);
        const claimed = await store.claim(now);
        expect(claimed).not.toBeNull();
        expect(claimed!.id).not.toBe(id);
        await blocker.query("COMMIT");
        expect((await store.claim(now))?.id).toBe(id);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
    });
  }
);
