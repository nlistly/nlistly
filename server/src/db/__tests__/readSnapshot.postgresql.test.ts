import { randomUUID } from "node:crypto";
import { Client, Pool } from "pg";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ownedPostgresTestUrl } from "../../__tests__/fixtures/postgresFixture.js";
import { postgresPoolConfiguration } from "../poolConfiguration.js";
import {
  createPostgresSnapshotDatabase,
  readDatabaseSnapshot,
  type SnapshotDatabase,
} from "../readSnapshot.js";

const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!explicit)("PostgreSQL read snapshots on the real engine", () => {
  let administrator: Pool;
  let reader: Pool;
  let writer: Pool;
  let database: SnapshotDatabase;
  let name: string;
  const application = `nlistly_snapshot_${randomUUID().replaceAll("-", "")}`;
  beforeAll(async () => {
    const url = ownedPostgresTestUrl(explicit);
    administrator = new Pool({ connectionString: url.href, max: 1, connectionTimeoutMillis: 5000 });
    name = `nlistly_snapshot_${randomUUID().replaceAll("-", "")}_test`;
    await administrator.query(`CREATE DATABASE "${name}"`);
    url.pathname = `/${name}`;
    const config = {
      ...postgresPoolConfiguration({ DATABASE_URL: url.href }),
      application_name: application,
      max: 1,
    };
    reader = new Pool(config);
    writer = new Pool({ ...config, application_name: `${application}_writer`, max: 2 });
    database = createPostgresSnapshotDatabase(reader, async () => {
      const control = new Client({
        ...config,
        application_name: `${application}_control`,
        statement_timeout: 5000,
      });
      await control.connect();
      return control;
    });
    await writer.query(
      "CREATE TABLE snapshot_probe (id integer PRIMARY KEY, value integer NOT NULL)"
    );
    await writer.query("INSERT INTO snapshot_probe VALUES (1, 1)");
  }, 30000);
  afterAll(async () => {
    await reader?.end();
    await writer?.end();
    if (name && /^nlistly_snapshot_[a-f0-9]{32}_test$/.test(name))
      await administrator.query(`DROP DATABASE "${name}"`);
    await administrator?.end();
  });

  it("keeps one repeatable-read, read-only UTC view across an independent committed change", async () => {
    await writer.query("UPDATE snapshot_probe SET value = 1 WHERE id = 1");
    await readDatabaseSnapshot(database, async () => {
      const settings = await database.execute<{
        isolation: string;
        readonly: string;
        zone: string;
      }>(
        sql`SELECT current_setting('transaction_isolation') AS isolation, current_setting('transaction_read_only') AS readonly, current_setting('TimeZone') AS zone`
      );
      expect(settings.rows[0]).toEqual({
        isolation: "repeatable read",
        readonly: "on",
        zone: "UTC",
      });
      const first = await database.execute<{ value: number }>(
        sql`SELECT value FROM snapshot_probe WHERE id = 1`
      );
      await writer.query("UPDATE snapshot_probe SET value = 2 WHERE id = 1");
      const second = await database.execute<{ value: number }>(
        sql`SELECT value FROM snapshot_probe WHERE id = 1`
      );
      expect(first.rows).toEqual([{ value: 1 }]);
      expect(second.rows).toEqual(first.rows);
      await readDatabaseSnapshot(database, async () => {
        expect(
          (
            await database.execute<{ value: number }>(
              sql`SELECT value FROM snapshot_probe WHERE id = 1`
            )
          ).rows
        ).toEqual(first.rows);
      });
    });
    expect(
      (
        await database.execute<{ value: number }>(
          sql`SELECT value FROM snapshot_probe WHERE id = 1`
        )
      ).rows
    ).toEqual([{ value: 2 }]);
    await expect(
      readDatabaseSnapshot(database, async (tx) => {
        await tx.execute(sql`UPDATE snapshot_probe SET value = 3 WHERE id = 1`);
      })
    ).rejects.toMatchObject({ cause: { code: "25006" } });
    expect((await writer.query("SELECT value FROM snapshot_probe WHERE id = 1")).rows).toEqual([
      { value: 2 },
    ]);
  });

  it("aborts a queued pool request promptly and returns its late unused lease", async () => {
    const lease = await reader.connect();
    const controller = new AbortController();
    const reason = new Error("queued reader disconnected");
    const action = vi.fn(async () => undefined);
    const pending = readDatabaseSnapshot(database, action, { signal: controller.signal });
    const rejected = expect(pending).rejects.toBe(reason);
    try {
      await vi.waitFor(() => expect(reader.waitingCount).toBe(1));
      controller.abort(reason);
      await rejected;
      expect(action).not.toHaveBeenCalled();
    } finally {
      lease.release();
    }
    await vi.waitFor(() => {
      expect(reader.waitingCount).toBe(0);
      expect(reader.idleCount).toBe(1);
    });
  });

  it("terminates an in-flight owned query using an independent control connection and replaces its lease", async () => {
    const controller = new AbortController();
    const reason = new Error("active reader disconnected");
    let pid = 0;
    const pending = readDatabaseSnapshot(
      database,
      async (tx) => {
        pid = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)).rows[0]!.pid;
        await tx.execute(sql`SELECT pg_sleep(30)`);
      },
      { signal: controller.signal }
    );
    const rejected = expect(pending).rejects.toBe(reason);
    await vi.waitFor(
      async () => {
        expect(
          (
            await writer.query(
              "SELECT pid FROM pg_stat_activity WHERE pid = $1 AND wait_event = 'PgSleep'",
              [pid]
            )
          ).rows
        ).toHaveLength(1);
      },
      { timeout: 5000 }
    );
    controller.abort(reason);
    await rejected;
    await vi.waitFor(async () => {
      expect(
        (await writer.query("SELECT pid FROM pg_stat_activity WHERE pid = $1", [pid])).rows
      ).toEqual([]);
    });
    await readDatabaseSnapshot(database, async (tx) => {
      const current = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      expect(current.rows[0]!.pid).not.toBe(pid);
    });
    expect(reader.totalCount).toBe(1);
  }, 10000);
});
