import { describe, expect, it, vi } from "vitest";
import type { Pool, PoolClient } from "pg";
import { createInstallationStore, InstallationError } from "../store.js";

function fakePool(answer: (sql: string) => unknown[] = () => []) {
  const query = vi.fn(async (options: { text: string; query_timeout: number }) => ({
    rows: answer(options.text),
  }));
  const release = vi.fn();
  const connection = { query, release } as unknown as PoolClient;
  const pool = { connect: vi.fn(async () => connection) } as unknown as Pool;
  return { pool, query, release };
}
const info = (version = "18.7", versionNumber = "180007") => ({
  schemaName: "owned",
  account: "fixture",
  version,
  versionNumber,
});

describe("installation connection and input boundaries", () => {
  it.each([
    ["18.0", "180000"],
    ["18.7 (Debian 18.7-1)", "180007"],
  ])("accepts the verified PostgreSQL 18 engine: %s", async (version, number) => {
    const { pool } = fakePool((sql) =>
      sql.includes("current_database()")
        ? [info(version, number)]
        : sql.includes("has_schema_privilege")
          ? [{ usable: true, creatable: true }]
          : []
    );
    expect(await createInstallationStore(pool).status()).toEqual({
      state: "setup",
      stage: "database",
    });
  });
  it.each([
    ["17.7", "170007"],
    ["19.0", "190000"],
    ["8.4.13", "80413"],
    ["18", "bad"],
    ["not-a-version", "180007"],
  ])("refuses unsupported or malformed engine provenance: %s", async (version, number) => {
    const { pool } = fakePool((sql) =>
      sql.includes("current_database()") ? [info(version, number)] : []
    );
    await expect(createInstallationStore(pool).diagnose()).rejects.toMatchObject({
      code: "unsupported_database",
    });
  });
  it("names a failed probe operation without SQL or private driver text", async () => {
    const { pool } = fakePool((sql) => {
      if (sql.includes("current_database()")) return [info()];
      if (sql.includes("has_schema_privilege")) return [{ usable: true, creatable: true }];
      if (sql.startsWith("CREATE INDEX")) throw new Error("private SQL and password");
      return [];
    });
    const result = createInstallationStore(pool).diagnose();
    await expect(result).rejects.toMatchObject({
      code: "database_privileges",
      message: expect.stringContaining("CREATE INDEX"),
    });
    await expect(result).rejects.not.toMatchObject({ message: expect.stringContaining("private") });
  });
  it.each([
    { usable: false, creatable: true },
    { usable: true, creatable: false },
  ])(
    "requires exact public schema privileges before treating its catalog as empty: %o",
    async (privilege) => {
      const { pool, query } = fakePool((sql) =>
        sql.includes("current_database()")
          ? [info()]
          : sql.includes("has_schema_privilege")
            ? [privilege]
            : []
      );
      expect(await createInstallationStore(pool).status()).toMatchObject({ state: "blocked" });
      expect(
        query.mock.calls.some(([query]) => query.text.includes("FROM pg_catalog.pg_class"))
      ).toBe(false);
    }
  );
  it("explains a missing selected database before capabilities", async () => {
    const { pool, query } = fakePool((sql) =>
      sql.includes("current_database()") ? [{ ...info(), schemaName: null }] : []
    );
    await expect(createInstallationStore(pool).diagnose()).rejects.toMatchObject({
      code: "database_schema_missing",
      message: expect.stringContaining("DATABASE_URL"),
    });
    expect(query.mock.calls.some(([query]) => query.text.includes("has_schema_privilege"))).toBe(
      false
    );
  });
  it("turns arbitrary driver errors into a safe unavailable status", async () => {
    const pool = {
      connect: vi.fn().mockRejectedValue(new Error("SQL password and private host")),
    } as unknown as Pool;
    expect(await createInstallationStore(pool).status()).toEqual({
      state: "unavailable",
      message: "Database is unavailable.",
    });
    await expect(createInstallationStore(pool).diagnose()).rejects.toMatchObject({
      code: "database_unavailable",
      message: "Database is unavailable.",
    });
  });
  it("validates wizard and canonical administrator input before acquiring a connection", async () => {
    const { pool } = fakePool();
    await expect(
      createInstallationStore(pool).initialize({
        organisationName: " ",
        timeZone: "invalid",
        confirmSchema: "x",
      })
    ).rejects.toMatchObject({ status: 400, code: "invalid_input" });
    await expect(
      createInstallationStore(pool).complete({ username: " user ", firstName: "A", lastName: "B" })
    ).rejects.toMatchObject({ status: 400, code: "invalid_input" });
    expect(pool.connect).not.toHaveBeenCalled();
  });
  it("keeps network failure during marker lookup distinct from corrupt metadata", async () => {
    const { pool } = fakePool((sql) => {
      if (sql.includes("current_database()")) return [info()];
      if (sql.includes("has_schema_privilege")) return [{ usable: true, creatable: true }];
      if (sql.includes("UNION ALL SELECT"))
        return [{ schema: "public", name: "installation_control", type: "r" }];
      if (sql.includes("FROM public.installation_control"))
        throw Object.assign(new Error("private socket"), { code: "ECONNRESET" });
      return [];
    });
    expect(await createInstallationStore(pool).status()).toEqual({
      state: "unavailable",
      message: "Database is unavailable.",
    });
  });
  it("never starts a probe when another installation transaction holds its lock", async () => {
    const { pool, query } = fakePool((sql) => {
      if (sql.includes("current_database()")) return [info()];
      if (sql.includes("pg_advisory_xact_lock"))
        throw Object.assign(new Error("private lock"), { code: "55P03" });
      return [];
    });
    await expect(createInstallationStore(pool).diagnose()).rejects.toMatchObject({
      code: "installation_busy",
    });
    expect(query.mock.calls.some(([query]) => query.text.startsWith("CREATE TABLE"))).toBe(false);
  });
  it("bounds queued acquisitions and releases a late unused lease once", async () => {
    vi.useFakeTimers();
    try {
      let resolve!: (client: PoolClient) => void;
      const release = vi.fn(),
        query = vi.fn();
      const pool = {
        connect: vi.fn(
          () =>
            new Promise<PoolClient>((done) => {
              resolve = done;
            })
        ),
      } as unknown as Pool;
      const pending = createInstallationStore(pool).status();
      await vi.advanceTimersByTimeAsync(10_001);
      expect(await pending).toEqual({ state: "unavailable", message: "Database is unavailable." });
      resolve({ release, query } as unknown as PoolClient);
      await vi.advanceTimersByTimeAsync(0);
      expect(release).toHaveBeenCalledExactlyOnceWith();
      expect(query).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("retires a client-side timed-out connection exactly once instead of reusing still-running SQL", async () => {
    const { pool, release } = fakePool(() => {
      throw new Error("Query read timeout");
    });
    expect(await createInstallationStore(pool).status()).toEqual({
      state: "unavailable",
      message: "Database is unavailable.",
    });
    expect(release).toHaveBeenCalledExactlyOnceWith(true);
  });
  it("releases a failed transaction and gives every query a finite client deadline", async () => {
    const { pool, query, release } = fakePool();
    expect(await createInstallationStore(pool).status()).toMatchObject({ state: "blocked" });
    expect(release).toHaveBeenCalledExactlyOnceWith();
    expect(query.mock.calls.every(([query]) => query.query_timeout === 15_000)).toBe(true);
    expect(query.mock.calls.at(-1)![0].text).toBe("ROLLBACK");
  });
  it("exposes only explicitly safe typed errors", () => {
    const error = new InstallationError(
      409,
      "schema_blocked",
      "Database schema requires operator review."
    );
    expect(error).toBeInstanceOf(Error);
    expect(error.status).toBe(409);
    expect(error.code).toBe("schema_blocked");
  });
});
