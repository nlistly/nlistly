import { describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { createDrizzleEmailSession } from "../domain.js";
vi.mock("../../db/index.js", () => {
  throw new Error("Email SQL bridge must not import configured DB");
});

describe("transaction-bound native PostgreSQL email SQL bridge", () => {
  it("binds numbered/repeated placeholders without interpolating private values and returns native rows/count", async () => {
    const dialect = new PgDialect();
    const hostile = "'); DROP TABLE employees; -- $1 ?";
    const now = new Date("2026-11-12T00:00:00Z");
    const result = { rows: [{ payload: hostile }], rowCount: 1 };
    const execute = vi.fn(async (statement: Parameters<PgDialect["sqlToQuery"]>[0]) => {
      const query = dialect.sqlToQuery(statement);
      expect(query.sql).toBe("SELECT $1 AS instant, $2 AS payload, $3 AS again");
      expect(query.params).toEqual([now, hostile, hostile]);
      return result;
    });
    expect(
      await createDrizzleEmailSession({ execute }).query(
        "SELECT $2 AS instant, $1 AS payload, $1 AS again",
        [hostile, now]
      )
    ).toBe(result);
    expect(execute).toHaveBeenCalledOnce();
  });
  it("rejects mismatched placeholder bindings before executing SQL", async () => {
    const execute = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const session = createDrizzleEmailSession({ execute });
    for (const [text, values] of [
      ["SELECT $1", []],
      ["SELECT $2", [1]],
      ["SELECT 1", [1]],
    ] as const)
      await expect(session.query(text, [...values])).rejects.toThrow("placeholder count");
    expect(execute).not.toHaveBeenCalled();
  });
  it("does not accept legacy tuple results or swallow Drizzle errors", async () => {
    await expect(
      createDrizzleEmailSession({ execute: async () => [[], []] }).query("SELECT 1")
    ).rejects.toThrow("driver result");
    const failure = new Error("driver failure", { cause: { code: "53100" } });
    await expect(
      createDrizzleEmailSession({
        execute: async () => {
          throw failure;
        },
      }).query("SELECT 1")
    ).rejects.toBe(failure);
  });
});
