import { describe, it, expect, vi } from "vitest";
import type { Pool } from "pg";
import {
  enqueueEmail,
  createEmailStore,
  createPostgresEmailDatabase,
  type EmailDatabase,
  type EmailSqlSession,
} from "../store.js";

const input = {
  eventType: "panel_assigned" as const,
  recipientId: 12,
  eventKey: "interview:4:revision:2",
  windowKey: "immediate",
  tasks: [{ key: "interview:4", type: "panel_assigned" as const, recipientId: 12 }],
  now: new Date("2026-11-01Z"),
};
describe("durable email store contract (no configured pool)", () => {
  it("propagates wrapped constraint/storage failures including unexpected duplicate errors unchanged", async () => {
    for (const cause of [
      Object.assign(new Error("foreign key fixture"), { code: "23503" }),
      Object.assign(new Error("disk fixture"), { code: "53100" }),
      Object.assign(new Error("other unique constraint fixture"), { code: "23505" }),
      new Error("23505 appears only in untrusted text"),
      null,
    ]) {
      const failure = new Error("ORM query failed", { cause });
      await expect(
        enqueueEmail(
          {
            async query() {
              throw failure;
            },
          },
          input
        )
      ).rejects.toBe(failure);
    }
    const cyclic: { cause?: unknown } = {};
    cyclic.cause = cyclic;
    await expect(
      enqueueEmail(
        {
          async query() {
            throw cyclic;
          },
        },
        input
      )
    ).rejects.toBe(cyclic);
  });
  it("persists only whitelisted reference fields, not injected private data or mailbox snapshots", async () => {
    let payload = "";
    const tx: EmailSqlSession = {
      async query(_sql, values = []) {
        payload = String(values[4]);
        return { rows: [{ id: 1 }], rowCount: 1 };
      },
    };
    const privateTask = {
      key: "rar:1",
      type: "screen_cvs" as const,
      recipientId: 12,
      privateNotes: "private fixture",
      email: "old@example.test",
    };
    await enqueueEmail(tx, {
      eventType: "screen_cvs",
      recipientId: 12,
      eventKey: "scheduled",
      windowKey: "2026-11-01",
      now: new Date("2026-11-01Z"),
      tasks: [privateTask],
    });
    expect(JSON.parse(payload)).toEqual([{ key: "rar:1", type: "screen_cvs", recipientId: 12 }]);
  });
  it("retains bounded large task-reference rollups rather than silently dropping items over 100", async () => {
    const tx: EmailSqlSession = {
      async query() {
        return { rows: [{ id: 1 }], rowCount: 1 };
      },
    };
    expect(
      await enqueueEmail(tx, {
        eventType: "screen_cvs",
        recipientId: 12,
        eventKey: "scheduled",
        windowKey: "2026-11-01",
        now: new Date("2026-11-01Z"),
        tasks: Array.from({ length: 125 }, (_, i) => ({
          key: `rar:${i}`,
          type: "screen_cvs" as const,
          recipientId: 12,
        })),
      })
    ).toBe(true);
  });
  it("normalizes native int8 strings to numeric delivery IDs, attempts and claimed counters", async () => {
    const row = {
      id: "17",
      recipient_id: "12",
      attempts: "2",
      event_type: "panel_assigned",
      state: "queued",
      created_at: input.now,
      updated_at: input.now,
      message_id: "<fixture@example.test>",
      reason: null,
      tasks: input.tasks,
      window_key: "immediate",
    };
    const db: EmailDatabase = {
      async query(text) {
        return {
          rows: text.startsWith("SELECT id FROM") ? [] : text.startsWith("SELECT") ? [row] : [],
          rowCount: 1,
        };
      },
      transaction: (work) => work(db),
    };
    const store = createEmailStore(db);
    expect(await store.deliveries()).toEqual([
      expect.objectContaining({ id: 17, recipientId: 12, attempts: 2 }),
    ]);
    expect(await store.claim(input.now)).toEqual([
      expect.objectContaining({ id: 17, recipientId: 12, attempts: 3 }),
    ]);
  });
  it.each([0, 1, null])("uses native rowCount for lease compare-and-set (%s)", async (rowCount) => {
    const db: EmailDatabase = {
      query: async () => ({ rows: [], rowCount }),
      transaction: (fn) => fn(db),
    };
    const store = createEmailStore(db);
    expect(await store.markSending(1, "lease", input.now)).toBe(rowCount === 1);
    expect(await store.finish(1, "lease", "accepted", null, input.now)).toBe(rowCount === 1);
  });
  it.each([false, true])(
    "pins business work to one PoolClient and releases after commit/rollback (fails=%s)",
    async (fails) => {
      const failure = new Error("business failure");
      const query = vi.fn(async (_text: string, _values?: unknown[]) => ({
        rows: [],
        rowCount: 0,
      }));
      const release = vi.fn();
      const client = { query, release };
      const pool = {
        connect: vi.fn(async () => client),
        query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
      };
      const database = createPostgresEmailDatabase(pool as unknown as Pool);
      const work = database.transaction(async (tx) => {
        await tx.query("SELECT $1", ["bound"]);
        if (fails) throw failure;
        return 42;
      });
      if (fails) await expect(work).rejects.toBe(failure);
      else await expect(work).resolves.toBe(42);
      expect(query.mock.calls).toEqual([
        ["BEGIN"],
        ["SELECT $1", ["bound"]],
        [fails ? "ROLLBACK" : "COMMIT"],
      ]);
      expect(pool.query).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledOnce();
      expect(pool.connect).toHaveBeenCalledOnce();
    }
  );
});
