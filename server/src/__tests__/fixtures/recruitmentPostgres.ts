import { Client, Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import * as schema from "../../db/schema.js";
import { createPostgresSnapshotDatabase } from "../../db/readSnapshot.js";
import { ownedPostgresTestUrl } from "./postgresFixture.js";
import { postgresPoolConfiguration } from "../../db/poolConfiguration.js";

export async function createRecruitmentPostgresFixture(
  explicitUrl: string,
  migrationsFolder = fileURLToPath(new URL("../../../drizzle-postgresql", import.meta.url))
) {
  const anchor = ownedPostgresTestUrl(explicitUrl);
  const name = `nlistly_${process.pid}_${randomUUID().replaceAll("-", "")}_test`;
  const ownedUrl = new URL(anchor);
  ownedUrl.pathname = `/${name}`;
  const config = postgresPoolConfiguration({
    DATABASE_URL: ownedUrl.href,
    DATABASE_CONNECTION_LIMIT: "8",
  });
  const admin = new Client({ connectionString: anchor.href, connectionTimeoutMillis: 5000 });
  let owned = false;
  const pool = new Pool({ ...config, max: 8 });
  const cleanup = async () => {
    try {
      await pool.end();
    } finally {
      try {
        if (owned) {
          await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
          if (
            (await admin.query("SELECT datname FROM pg_database WHERE datname=$1", [name])).rows
              .length
          )
            throw new Error("Owned PostgreSQL fixture cleanup was not verified");
          owned = false;
        }
      } finally {
        await admin.end();
      }
    }
  };
  try {
    await admin.connect();
    const version = Number(
      (await admin.query("SHOW server_version_num")).rows[0]!.server_version_num
    );
    if (version < 180000 || version >= 190000)
      throw new Error("Owned fixture requires PostgreSQL 18");
    await admin.query(`CREATE DATABASE "${name}"`);
    owned = true;
    await migrate(drizzle(pool, { schema }), { migrationsFolder });
    await pool.query("INSERT INTO org_units (id,name) VALUES (1,'SDG') ON CONFLICT DO NOTHING");
    await pool.query(
      "INSERT INTO organisation_control (id,\"timeZone\",revision) VALUES (1,'Australia/Adelaide',1) ON CONFLICT DO NOTHING"
    );
    const identities = await pool.query<{ table_name: string; column_name: string }>(
      "SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' AND is_identity='YES'"
    );
    for (const identity of identities.rows)
      await pool.query("SELECT setval(pg_get_serial_sequence($1,$2),1000000,false)", [
        identity.table_name,
        identity.column_name,
      ]);
    const connectControl = async () => {
      const client = new Client(config);
      await client.connect();
      return client;
    };
    function snapshotDatabase(ownedPool: Pool = pool, logQuery?: (query: string) => void) {
      if (!logQuery) return createPostgresSnapshotDatabase(ownedPool, connectControl);
      const observedPool = new Proxy(ownedPool, {
        get(target, key) {
          if (key === "connect")
            return async () => {
              const client = await target.connect();
              return new Proxy(client, {
                get(receiver, method) {
                  if (method === "query")
                    return (...args: unknown[]) => {
                      const first = args[0];
                      logQuery(
                        typeof first === "string"
                          ? first
                          : first && typeof first === "object" && "text" in first
                            ? String(first.text)
                            : ""
                      );
                      return Reflect.apply(receiver.query, receiver, args);
                    };
                  const value: unknown = Reflect.get(receiver, method, receiver);
                  return typeof value === "function" ? value.bind(receiver) : value;
                },
              });
            };
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      return createPostgresSnapshotDatabase(observedPool, connectControl);
    }
    return {
      database: snapshotDatabase(),
      pool,
      schemaName: name,
      connectionString: ownedUrl.href,
      cleanup,
      snapshotDatabase,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export const createCapabilityPostgresFixture = createRecruitmentPostgresFixture;
