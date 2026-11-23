import { getTableName } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createCapabilityFrameworkStore } from "../capabilityFrameworks.js";
import type { db } from "../../index.js";

vi.mock("../../index.js", () => ({ db: undefined }));

const levels = [
  { rank: 1, label: "Developing" },
  { rank: 2, label: "Practising" },
];

// A narrow boundary probe: all row-lock/concurrency claims are separately
// exercised by the opt-in owned PostgreSQL engine tests, never by this double.
function scaleBoundary(failures: unknown[] = []) {
  let attempts = 0;
  const row = { id: 7, revision: 1, version: 1, state: "draft", levels, publishedAt: null };
  const tx = {
    select: () => {
      let table = "";
      const query = {
        from(value: Parameters<typeof getTableName>[0]) {
          table = getTableName(value);
          return query;
        },
        where() {
          return query;
        },
        orderBy() {
          return query;
        },
        for() {
          return query;
        },
        then(resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) {
          return Promise.resolve(
            table === "employees"
              ? [{ id: 1, username: "admin", securityRole: "admin", disabled: false }]
              : [row]
          ).then(resolve, reject);
        },
      };
      return query;
    },
    execute: async () => ({ rows: [] }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
    insert: () => ({
      values: () => ({
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ rows: [], rowCount: 1 }).then(resolve),
      }),
    }),
  };
  const database = {
    transaction: async (run: (value: typeof tx) => Promise<unknown>) => {
      attempts++;
      if (failures.length) throw failures.shift();
      return run(tx);
    },
  };
  return {
    attempts: () => attempts,
    store: createCapabilityFrameworkStore(database as unknown as typeof db),
  };
}

describe("PostgreSQL capability persistence boundaries", () => {
  it.each(["40001", "40P01"])(
    "retries a fresh scale transaction for SQLSTATE %s including wrapped driver errors",
    async (code) => {
      const f = scaleBoundary([
        new Error("query failed", {
          cause: Object.assign(new Error("synthetic contention"), { code }),
        }),
      ]);
      await expect(f.store.updateScale(7, { levels, version: 1 }, "admin")).resolves.toMatchObject({
        version: 2,
      });
      expect(f.attempts()).toBe(2);
    }
  );

  it("does not retry uniqueness violations and bounds retryable transaction failures", async () => {
    const unique = Object.assign(new Error("synthetic uniqueness"), { code: "23505" });
    const f = scaleBoundary([unique]);
    await expect(f.store.updateScale(7, { levels, version: 1 }, "admin")).rejects.toBe(unique);
    expect(f.attempts()).toBe(1);
    const serialization = Object.assign(new Error("synthetic serialization"), { code: "40001" });
    const exhausted = scaleBoundary(Array.from({ length: 6 }, () => serialization));
    await expect(exhausted.store.updateScale(7, { levels, version: 1 }, "admin")).rejects.toBe(
      serialization
    );
    expect(exhausted.attempts()).toBe(5);
  });
});
