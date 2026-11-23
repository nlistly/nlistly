import { createECDH, randomBytes } from "node:crypto";
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { createPostgresEmailDatabase } from "../../notifications/store.js";
import { createPushStore } from "../store.js";
import type { EmailTask } from "@nlistly/shared";

vi.mock("../../db/index.js", () => {
  throw new Error("Worker acceptance may only use owned storage");
});
const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
const key = createECDH("prime256v1");
key.generateKeys();
const browser = {
  endpoint: "https://fcm.googleapis.com/fcm/send/owned-worker",
  keys: {
    p256dh: key.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  },
};
const task: EmailTask = { type: "panel_assigned", recipientId: 1, key: "10:20" };

describe.skipIf(!explicit)(
  "push worker with durable PostgreSQL state and capture-only provider",
  () => {
    let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
    let now: Date;
    let store: ReturnType<typeof createPushStore>;
    beforeAll(async () => {
      f = await createRecruitmentPostgresFixture(explicit!);
    }, 60000);
    afterAll(async () => {
      if (f) await f.cleanup();
    });
    beforeEach(async () => {
      now = new Date("2026-11-22T00:00:00Z");
      await f.pool.query(
        "DELETE FROM push_deliveries; DELETE FROM push_subscriptions; DELETE FROM employees"
      );
      await f.pool.query(
        `INSERT INTO employees (id,namecode,"firstName","lastName","securityRole") VALUES (1,'actor','Synthetic','Actor','user')`
      );
      store = createPushStore(createPostgresEmailDatabase(f.pool));
      await store.subscribe(
        "actor",
        { hash: "a".repeat(64), expiresAt: new Date("2026-11-22T12:00:00Z") },
        browser,
        ["panel_assigned"],
        now
      );
    });

    it("delivers new actionable work independently of email and suppresses duplicates", async () => {
      const { createPushWorker } = await import("../worker.js");
      const send = vi.fn(async () => {});
      const domain = {
        readTasks: vi.fn(async (_id: number, type: string) => (type === task.type ? [task] : [])),
        revalidate: vi.fn(async () => ({ path: "/interviews/10" })),
      };
      const worker = createPushWorker({
        store,
        domain,
        transport: { send },
        isSessionActive: async () => true,
        clock: () => now,
      });
      await worker.scan();
      expect(await worker.runOnce()).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ endpoint: browser.endpoint }),
        expect.stringMatching(/^[a-f0-9-]{36}$/)
      );
      expect((await f.pool.query("SELECT state,attempts FROM push_deliveries")).rows).toEqual([
        { state: "accepted", attempts: 1 },
      ]);
      await worker.scan();
      expect(await worker.runOnce()).toBe(0);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it.each([
      { statusCode: 429, expected: "retry" },
      { statusCode: 503, expected: "retry" },
      { statusCode: 400, expected: "failed" },
      { statusCode: undefined, expected: "ambiguous" },
    ])(
      "classifies provider rejection or uncertainty as $expected",
      async ({ statusCode, expected }) => {
        const { createPushWorker } = await import("../worker.js");
        const worker = createPushWorker({
          store,
          domain: {
            readTasks: async () => [task],
            revalidate: async () => ({ path: "/interviews/10" }),
          },
          transport: {
            send: async () => {
              throw { statusCode, body: "Private provider diagnostics must never be logged" };
            },
          },
          isSessionActive: async () => true,
          clock: () => now,
        });
        await worker.scan();
        expect(await worker.runOnce()).toBe(1);
        expect(
          (await f.pool.query("SELECT state,attempts,available_at FROM push_deliveries")).rows[0]
        ).toMatchObject({ state: expected, attempts: 1 });
        if (expected === "retry")
          expect(
            (
              await f.pool.query("SELECT available_at FROM push_deliveries")
            ).rows[0]!.available_at.getTime()
          ).toBeGreaterThan(now.getTime());
      }
    );

    it("removes a provider-expired device without touching other subscriptions", async () => {
      const { createPushWorker } = await import("../worker.js");
      const worker = createPushWorker({
        store,
        domain: {
          readTasks: async () => [task],
          revalidate: async () => ({ path: "/interviews/10" }),
        },
        transport: {
          send: async () => {
            throw { statusCode: 410 };
          },
        },
        isSessionActive: async () => true,
        clock: () => now,
      });
      await worker.scan();
      await store.subscribe(
        "actor",
        { hash: "b".repeat(64), expiresAt: new Date("2026-11-22T12:00:00Z") },
        { ...browser, endpoint: `${browser.endpoint}-other` },
        [],
        now
      );
      expect(await worker.runOnce()).toBe(1);
      expect((await store.activeSubscriptions(now)).map((device) => device.endpoint)).toEqual([
        `${browser.endpoint}-other`,
      ]);
    });

    it("suppresses resolved or signed-out work and cleans expired device secrets", async () => {
      const { createPushWorker } = await import("../worker.js");
      const send = vi.fn(async () => {});
      const worker = createPushWorker({
        store,
        domain: { readTasks: async () => [task], revalidate: async () => null },
        transport: { send },
        isSessionActive: async () => true,
        clock: () => now,
      });
      await worker.scan();
      await worker.runOnce();
      expect(send).not.toHaveBeenCalled();
      expect((await f.pool.query("SELECT state FROM push_deliveries")).rows).toEqual([
        { state: "cancelled" },
      ]);
      now = new Date("2026-11-22T13:00:00Z");
      await worker.scan();
      expect(
        (await f.pool.query("SELECT count(*)::int AS count FROM push_subscriptions")).rows[0]!.count
      ).toBe(0);
    });

    it("does not retry a provider-accepted message when recording acceptance fails", async () => {
      const { createPushWorker } = await import("../worker.js");
      const send = vi.fn(async () => {});
      const worker = createPushWorker({
        store,
        domain: {
          readTasks: async () => [task],
          revalidate: async () => ({ path: "/interviews/10" }),
        },
        transport: { send },
        isSessionActive: async () => true,
        clock: () => now,
      });
      await worker.scan();
      vi.spyOn(store, "finish").mockRejectedValueOnce(
        new Error("Synthetic acceptance write failure")
      );
      await expect(worker.runOnce()).rejects.toThrow("Synthetic acceptance write failure");
      now = new Date(now.getTime() + 300001);
      expect(await worker.runOnce()).toBe(0);
      expect(send).toHaveBeenCalledTimes(1);
      expect((await f.pool.query("SELECT state FROM push_deliveries")).rows).toEqual([
        { state: "ambiguous" },
      ]);
    });

    it("safely retries a transient authority-read failure before any provider call", async () => {
      const { createPushWorker } = await import("../worker.js");
      const send = vi.fn(async () => {});
      const worker = createPushWorker({
        store,
        domain: {
          readTasks: async () => [task],
          revalidate: async () => {
            throw new Error("Synthetic read outage");
          },
        },
        transport: { send },
        isSessionActive: async () => true,
        clock: () => now,
      });
      await worker.scan();
      expect(await worker.runOnce()).toBe(1);
      expect(send).not.toHaveBeenCalled();
      expect((await f.pool.query("SELECT state FROM push_deliveries")).rows).toEqual([
        { state: "retry" },
      ]);
    });

    it("honours provider Retry-After and stops after five rejected attempts", async () => {
      const { createPushWorker } = await import("../worker.js");
      const send = vi.fn(async () => {
        throw { statusCode: 429, headers: { "retry-after": "120" } };
      });
      const worker = createPushWorker({
        store,
        domain: {
          readTasks: async () => [task],
          revalidate: async () => ({ path: "/interviews/10" }),
        },
        transport: { send },
        isSessionActive: async () => true,
        clock: () => now,
      });
      await worker.scan();
      await worker.runOnce();
      expect(
        (
          await f.pool.query("SELECT available_at FROM push_deliveries")
        ).rows[0]!.available_at.getTime()
      ).toBe(now.getTime() + 120000);
      for (let i = 0; i < 4; i++) {
        now = new Date(now.getTime() + 3600000);
        await worker.runOnce();
      }
      expect((await f.pool.query("SELECT state,attempts FROM push_deliveries")).rows).toEqual([
        { state: "failed", attempts: 5 },
      ]);
      expect(await worker.runOnce()).toBe(0);
      expect(send).toHaveBeenCalledTimes(5);
    });
  }
);
