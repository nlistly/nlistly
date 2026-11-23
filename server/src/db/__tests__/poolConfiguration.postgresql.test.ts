import { Client, Pool } from "pg";
import { describe, expect, it } from "vitest";
import { ownedPostgresTestUrl } from "../../__tests__/fixtures/postgresFixture.js";
import { postgresPoolConfiguration } from "../poolConfiguration.js";

const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
function separateConfiguration() {
  const url = ownedPostgresTestUrl(explicit);
  return postgresPoolConfiguration({
    DATABASE_HOST: url.hostname === "[::1]" ? "::1" : url.hostname,
    DATABASE_PORT: url.port,
    DATABASE_NAME: decodeURIComponent(url.pathname.slice(1)),
    DATABASE_USERNAME: decodeURIComponent(url.username),
    DATABASE_PASSWORD: decodeURIComponent(url.password) || "synthetic-trust-fixture-only",
    DATABASE_CONNECTION_LIMIT: "1",
  });
}

describe.skipIf(!explicit)("separate database settings against an owned PostgreSQL engine", () => {
  it("connects the real pool with literal credentials, numeric IDs and UTC without a URL", async () => {
    const config = separateConfiguration();
    expect(config).not.toHaveProperty("connectionString");
    const pool = new Pool(config);
    try {
      const result = await pool.query<{
        database: string;
        account: string;
        zone: string;
        id: number;
      }>(
        "SELECT current_database() AS database, current_user AS account, current_setting('TimeZone') AS zone, 4294967295::int8 AS id"
      );
      expect(result.rows[0]).toEqual({
        database: config.database,
        account: config.user,
        zone: "UTC",
        id: 4294967295,
      });
    } finally {
      await pool.end();
    }
  });
  it("also connects the independent native control-client shape used by read-snapshot cancellation", async () => {
    const config = separateConfiguration();
    const client = new Client({ ...config, statement_timeout: 5000, query_timeout: 5000 });
    try {
      await client.connect();
      const result = await client.query(
        "SELECT current_database() AS database, current_user AS account, current_setting('TimeZone') AS zone"
      );
      expect(result.rows[0]).toEqual({
        database: config.database,
        account: config.user,
        zone: "UTC",
      });
    } finally {
      await client.end();
    }
  });
});
