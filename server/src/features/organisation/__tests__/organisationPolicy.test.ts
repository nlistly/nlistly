import { describe, expect, it } from "vitest";
import * as contracts from "@nlistly/shared";

type ReportingRow = { id: number; lineManagerId: number | null };
function subtree(root: number, rows: ReportingRow[]): number[] {
  const fn: unknown = Reflect.get(contracts, "reportingSubtreeIds");
  expect(fn, "shared reporting-subtree policy must be implemented").toBeTypeOf("function");
  return (fn as (root: number, rows: ReportingRow[]) => number[])(root, rows);
}

describe("enterprise organisation policy", () => {
  it("does not invent an employee when the requested root is missing", () => {
    expect(subtree(99, [{ id: 1, lineManagerId: null }])).toEqual([]);
  });

  it("refuses a cyclic reporting subtree instead of returning a misleading scope", () => {
    expect(() =>
      subtree(1, [
        { id: 1, lineManagerId: 2 },
        { id: 2, lineManagerId: 1 },
      ])
    ).toThrow(/cycle/i);
  });

  it("handles the agreed workforce size without a recursive depth limit", () => {
    const rows = Array.from({ length: 1200 }, (_, index) => ({
      id: index + 1,
      lineManagerId: index === 0 ? null : index,
    }));
    expect(subtree(1, rows)).toEqual(rows.map((row) => row.id));
  });

  it("follows the complete reporting chain without including another root", () => {
    expect(
      subtree(1, [
        { id: 1, lineManagerId: null },
        { id: 2, lineManagerId: 1 },
        { id: 3, lineManagerId: 2 },
        { id: 4, lineManagerId: null },
      ])
    ).toEqual([1, 2, 3]);
  });
});
