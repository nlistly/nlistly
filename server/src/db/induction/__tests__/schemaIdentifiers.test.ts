import { describe, expect, it } from "vitest";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "../../inductionSchema.js";
import * as pushSchema from "../../inductionPushSchema.js";

describe("induction schema identifiers", () => {
  it("keeps every new key name within PostgreSQL's identifier byte limit", () => {
    const keys = [...Object.values(schema), ...Object.values(pushSchema)].flatMap((table) => {
      const config = getTableConfig(table);
      return [
        ...config.primaryKeys.map((key) => key.getName()),
        ...config.foreignKeys.map((key) => key.getName()),
        ...config.checks.map((key) => key.name),
        ...config.indexes.map((key) => key.config.name),
      ];
    });
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every((name) => typeof name === "string")).toBe(true);
    expect(
      keys.filter((name) => name !== undefined && Buffer.byteLength(name, "utf8") > 63)
    ).toEqual([]);
  });
});
