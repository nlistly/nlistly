import { and, eq, sql } from "drizzle-orm";
import { integer, pgTable, text } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { memoryDatabase } from "./fixtures/recruitmentTestDatabase.js";
import { memorySql } from "./fixtures/memoryScopeSql.js";

vi.mock("../db/index.js", () => ({ db: {} }));
const records = pgTable("fixture_records", {
  id: integer().primaryKey(),
  label: text(),
  ownerId: integer(),
});

describe("PostgreSQL hermetic persistence boundary", () => {
  it("evaluates PostgreSQL numbered parameters by position, including reuse", () => {
    expect(
      memorySql(
        '"fixture_records"."ownerId" = $2 and "fixture_records"."id" = $1 and "fixture_records"."ownerId" = $2',
        [7, 42],
        { fixture_records: { id: 7, ownerId: 42 } },
        {}
      )
    ).toBe(true);
    expect(
      memorySql('"fixture_records"."ownerId" = $1', [43], { fixture_records: { ownerId: 42 } }, {})
    ).toBe(false);
    expect(() => memorySql('"fixture_records"."ownerId" = unsupported($1)', [42], {}, {})).toThrow(
      "Unsupported test SQL operand"
    );
  });

  it("uses the PostgreSQL dialect for real Drizzle predicates and aggregates", async () => {
    const f = memoryDatabase({
      fixture_records: [
        { id: 7, ownerId: 42, label: "visible" },
        { id: 8, ownerId: 43, label: "private" },
      ],
    });
    expect(
      await f.database
        .select({ label: records.label })
        .from(records)
        .where(and(eq(records.id, 7), eq(records.ownerId, 42))!)
    ).toEqual([{ label: "visible" }]);
    expect(f.operations[0]!.sql).toContain('"fixture_records"."id" = $1');
    expect(
      await f.database
        .select({ count: sql`count(${records.id})` })
        .from(records)
        .where(eq(records.ownerId, 42))
    ).toEqual([{ count: 1 }]);
  });

  it("returns selected PostgreSQL insert identities without executing twice", async () => {
    const f = memoryDatabase();
    const query = f.database.insert(records).values([{ label: "first" }, { label: "second" }]);
    expect(await query.returning({ id: records.id, label: records.label })).toEqual([
      { id: 1, label: "first" },
      { id: 2, label: "second" },
    ]);
    expect(f.rows.fixture_records).toHaveLength(2);
    expect(f.operations.filter((operation) => operation.kind === "insert")).toHaveLength(2);
  });
});
