import { execFileSync } from "node:child_process";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

export function ownedPostgresqlUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Refusing non-owned PostgreSQL fixture URL.");
  }
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.hostname !== "127.0.0.1" ||
    url.port !== "35432" ||
    url.username !== "nlistly_fixture" ||
    url.password ||
    url.pathname !== "/nlistly_postgresql_test" ||
    url.search ||
    url.hash
  ) {
    throw new Error("Refusing non-owned PostgreSQL fixture URL.");
  }
  return url;
}
export function verifyPostgresqlFixture(raw: string): URL {
  const url = ownedPostgresqlUrl(raw);
  const inspection = execFileSync(
    "docker",
    [
      "inspect",
      "--format",
      "{{json .State.Running}}\n{{json .Config.Labels}}\n{{json .NetworkSettings.Ports}}",
      "nlistly-postgresql-verification",
    ],
    { encoding: "utf8" }
  )
    .trim()
    .split("\n");
  if (
    JSON.parse(inspection[0]!) !== true ||
    JSON.parse(inspection[1]!)["nlistly.owner"] !== "postgresql-verification" ||
    JSON.stringify(JSON.parse(inspection[2]!)["5432/tcp"]) !==
      JSON.stringify([{ HostIp: "127.0.0.1", HostPort: "35432" }])
  ) {
    throw new Error("Owned PostgreSQL fixture identity or loopback mapping changed.");
  }
  return url;
}
export const fixtureDatabasePattern = /^nlistly_[a-f0-9]{32}_postgresql_test$/u;
export async function createPostgresqlFixture(raw: string) {
  const url = verifyPostgresqlFixture(raw);
  const admin = new Pool({
    connectionString: url.toString(),
    max: 2,
    connectionTimeoutMillis: 5000,
  });
  const database = `nlistly_${randomUUID().replaceAll("-", "")}_postgresql_test`;
  if (!fixtureDatabasePattern.test(database)) throw new Error("Unsafe fixture database name.");
  await admin.query(`CREATE DATABASE "${database}"`);
  url.pathname = `/${database}`;
  const pool = new Pool({
    connectionString: url.toString(),
    max: 6,
    connectionTimeoutMillis: 5000,
  });
  return {
    pool,
    database,
    url,
    async close() {
      await pool.end();
      verifyPostgresqlFixture(raw);
      try {
        await admin.query(`DROP DATABASE "${database}"`);
        const remaining = await admin.query(
          "SELECT datname FROM pg_catalog.pg_database WHERE datname=$1",
          [database]
        );
        if (remaining.rows.length) throw new Error("PostgreSQL fixture database cleanup failed.");
      } finally {
        await admin.end();
      }
    },
  };
}
