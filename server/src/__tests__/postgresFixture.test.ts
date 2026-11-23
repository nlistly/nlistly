import { describe, expect, it } from "vitest";
import { ownedPostgresTestUrl, postgresSnapshotRows } from "./fixtures/postgresFixture.js";

describe("owned PostgreSQL test URL boundary", () => {
  it("normalizes only int8 result fields, preserving JSONB, text and NULL losslessly", () => {
    const result = {
      rows: [{ id: "42", code: "0042", nullable: null, details: { reference: "42", count: 7 } }],
      fields: [
        { name: "id", dataTypeID: 20 },
        { name: "code", dataTypeID: 1043 },
        { name: "nullable", dataTypeID: 20 },
        { name: "details", dataTypeID: 3802 },
      ],
    };
    expect(postgresSnapshotRows(result)).toEqual([
      { id: 42, code: "0042", nullable: null, details: { reference: "42", count: 7 } },
    ]);
    expect(result.rows[0]!.id).toBe("42");
    expect(() =>
      postgresSnapshotRows({
        rows: [{ id: "9007199254740992" }],
        fields: [{ name: "id", dataTypeID: 20 }],
      })
    ).toThrow("Unsafe PostgreSQL int8");
  });
  it("accepts only an explicit loopback PostgreSQL URL with the test marker", () => {
    expect(
      ownedPostgresTestUrl("postgres://nlistly_fixture@127.0.0.1:35432/nlistly_postgresql_test")
        .pathname
    ).toBe("/nlistly_postgresql_test");
    for (const url of [
      undefined,
      "",
      "mysql://root@127.0.0.1:35432/nlistly_postgresql_test",
      "postgres://fixture@192.168.0.9:5432/nlistly",
      "postgres://fixture@localhost:35432/live",
      "postgres://fixture@127.0.0.1:35432/nlistly_postgresql_test?host=192.168.0.9",
      "postgres://fixture@127.0.0.1:35432/nlistly_postgresql_test#x",
    ]) {
      expect(() => ownedPostgresTestUrl(url)).toThrow("POSTGRES_TEST_DATABASE_URL");
    }
  });
});
