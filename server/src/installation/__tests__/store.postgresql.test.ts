import { describe, expect, it, vi } from "vitest";
import type { Pool, PoolClient } from "pg";
import { createInstallationStore, installationSchemaMetadata } from "../store.js";
import {
  createPostgresqlFixture,
  ownedPostgresqlUrl,
} from "../../__tests__/fixtures/postgresqlFixture.js";

function fakePool(answer: (sql: string) => unknown[] = () => []) {
  const query = vi.fn(async (options: { text: string; query_timeout: number }) => ({
    rows: answer(options.text),
    rowCount: 0,
  }));
  const release = vi.fn();
  const connection = { query, release } as unknown as PoolClient;
  const pool = { connect: vi.fn(async () => connection) } as unknown as Pool;
  return { pool, query, release };
}

describe("PostgreSQL installation safety", () => {
  it.each([
    ["42501", "database_privileges", "denied access"],
    ["28P01", "database_authentication", "sign-in"],
    ["28000", "database_authentication", "sign-in"],
    ["3D000", "database_not_found", "does not exist"],
    ["42P01", "schema_blocked", "backup"],
    ["42703", "schema_blocked", "backup"],
  ])(
    "maps SQLSTATE %s to a safe actionable protected diagnostic",
    async (code, expectedCode, explanation) => {
      const pool = {
        connect: vi
          .fn()
          .mockRejectedValue(
            Object.assign(new Error("private-password host.internal SELECT secret"), { code })
          ),
      } as unknown as Pool;
      await expect(createInstallationStore(pool).diagnose()).rejects.toMatchObject({
        code: expectedCode,
        message: expect.stringContaining(explanation),
      });
      await expect(createInstallationStore(pool).diagnose()).rejects.not.toMatchObject({
        message: expect.stringContaining("private-password"),
      });
    }
  );
  it("blocks any unowned object without loading baseline assets or issuing DDL", async () => {
    const { pool, query } = fakePool((sql) => {
      if (sql.includes("current_database()"))
        return [
          { schemaName: "owned", account: "fixture", version: "18.1", versionNumber: "180001" },
        ];
      if (sql.includes("has_schema_privilege")) return [{ usable: true, creatable: true }];
      if (sql.includes("FROM pg_catalog.pg_class"))
        return [{ schema: "public", name: "foreign", type: "r" }];
      return [];
    });
    expect(
      await createInstallationStore(pool, { assetsDirectory: "/missing" }).status()
    ).toMatchObject({ state: "blocked" });
    await expect(createInstallationStore(pool).upgradeExisting()).rejects.toMatchObject({
      code: "schema_blocked",
    });
    expect(
      query.mock.calls.some(([query]) => /CREATE |INSERT |UPDATE |DELETE /u.test(query.text))
    ).toBe(false);
  });
  it("runs PostgreSQL diagnostics under a transaction-scoped advisory lock and rolls back probe DDL", async () => {
    const { pool, query } = fakePool((sql) => {
      if (sql.includes("current_database()"))
        return [
          { schemaName: "owned", account: "fixture", version: "18.1", versionNumber: "180001" },
        ];
      if (sql.includes("has_schema_privilege")) return [{ usable: true, creatable: true }];
      return [];
    });
    expect(await createInstallationStore(pool).diagnose()).toEqual({
      schema: "owned",
      account: "fixture",
      version: "18.1",
      privileges: "verified",
    });
    const statements = query.mock.calls.map(([query]) => query.text);
    expect(statements).toContain("BEGIN");
    expect(statements.some((sql) => sql.includes("pg_advisory_xact_lock"))).toBe(true);
    expect(statements).toContain("ROLLBACK TO SAVEPOINT installation_probe");
    expect(statements.at(-1)).toBe("COMMIT");
    expect(statements.some((sql) => /ENGINE=|GET_LOCK|SHOW GRANTS|\?/u.test(sql))).toBe(false);
  });
  it("recognises a catalog-verified empty dedicated PostgreSQL 18 database without DDL", async () => {
    const { pool, query, release } = fakePool((sql) => {
      if (sql.includes("current_database()"))
        return [
          { schemaName: "owned", account: "fixture", version: "18.1", versionNumber: "180001" },
        ];
      if (sql.includes("has_schema_privilege")) return [{ usable: true, creatable: true }];
      return [];
    });
    expect(await createInstallationStore(pool).status()).toEqual({
      state: "setup",
      stage: "database",
    });
    expect(
      query.mock.calls.some(([query]) => /CREATE |INSERT |UPDATE |DELETE /u.test(query.text))
    ).toBe(false);
    expect(release).toHaveBeenCalledOnce();
  });
});

describe("owned PostgreSQL fixture guard", () => {
  it.each([
    "not-a-url-private-password",
    "postgres://nlistly_fixture@192.168.0.9:5432/nlistly",
    "mysql://nlistly_fixture@127.0.0.1:35432/nlistly_postgresql_test",
    "postgres://nlistly_fixture@127.0.0.1:35432/nlistly",
    "postgres://other@127.0.0.1:35432/nlistly_postgresql_test",
  ])("rejects unsafe fixture %s before connecting", (raw) => {
    expect(() => ownedPostgresqlUrl(raw)).toThrow("non-owned");
  });
});

describe.skipIf(!process.env.POSTGRES_TEST_DATABASE_URL)("owned PostgreSQL catalog safety", () => {
  it("refuses an unowned custom collation as nonempty and fingerprints its full identity", async () => {
    const fixture = await createPostgresqlFixture(process.env.POSTGRES_TEST_DATABASE_URL!);
    try {
      const client = await fixture.pool.connect();
      try {
        const before = await installationSchemaMetadata(client, fixture.database);
        await fixture.pool.query(
          "CREATE COLLATION public.foreign_ci (provider=icu, locale='und-u-ks-level1', deterministic=false)"
        );
        expect(await createInstallationStore(fixture.pool).status()).toMatchObject({
          state: "blocked",
        });
        const after = await installationSchemaMetadata(client, fixture.database);
        expect(after).not.toEqual(before);
        expect(after.flat()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: "foreign_ci",
              deterministic: false,
              provider: "i",
              locale: "und-u-ks-level1",
            }),
          ])
        );
      } finally {
        client.release();
      }
    } finally {
      await fixture.close();
    }
  });
  it("fingerprints PG defaults, checks, identity and uniqueness without reading rows", async () => {
    const fixture = await createPostgresqlFixture(process.env.POSTGRES_TEST_DATABASE_URL!);
    try {
      await fixture.pool.query(
        "CREATE TABLE public.metadata_parent (id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, value text NOT NULL DEFAULT 'safe', CONSTRAINT positive CHECK (id > 0)); CREATE UNIQUE INDEX metadata_unique ON public.metadata_parent(value)"
      );
      const client = await fixture.pool.connect();
      try {
        const before = await installationSchemaMetadata(client, fixture.database);
        expect(before.flat()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ TABLE_NAME: "metadata_parent", COLUMN_NAME: "id" }),
          ])
        );
        await fixture.pool.query("INSERT INTO public.metadata_parent(value) VALUES ('synthetic')");
        expect(await installationSchemaMetadata(client, fixture.database)).toEqual(before);
        await fixture.pool.query(
          "ALTER TABLE public.metadata_parent ALTER COLUMN value SET DEFAULT 'changed'"
        );
        expect(await installationSchemaMetadata(client, fixture.database)).not.toEqual(before);
      } finally {
        client.release();
      }
    } finally {
      await fixture.close();
    }
  });
});
