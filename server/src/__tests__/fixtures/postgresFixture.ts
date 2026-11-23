import { Client, type ClientConfig } from "pg";

export function ownedPostgresTestUrl(explicitUrl: string | undefined): URL {
  const message =
    "POSTGRES_TEST_DATABASE_URL must explicitly name an owned loopback PostgreSQL database ending _test";
  let url: URL;
  try {
    url = new URL(explicitUrl ?? "");
  } catch {
    throw new Error(message);
  }
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    !url.port ||
    !url.username ||
    !/^\/[A-Za-z0-9_]+_test$/.test(url.pathname) ||
    url.search ||
    url.hash
  )
    throw new Error(message);
  return url;
}

export async function connectPostgres(config: ClientConfig | string) {
  const client = new Client(typeof config === "string" ? { connectionString: config } : config);
  await client.connect();
  return client;
}

/** Raw Drizzle execute supplies its own parsers. Normalize only actual int8
 * fields for whole-row snapshots; textual identifiers and JSONB stay exact. */
export function postgresSnapshotRows(result: {
  rows: Record<string, unknown>[];
  fields: Array<{ name: string; dataTypeID: number }>;
}) {
  return result.rows.map((source) => {
    const row = { ...source };
    for (const field of result.fields) {
      const value = row[field.name];
      if (field.dataTypeID !== 20 || value === null || value === undefined) continue;
      if (
        (typeof value !== "string" && typeof value !== "number") ||
        !/^-?\d+$/.test(String(value))
      )
        throw new Error("Unsafe PostgreSQL int8");
      const number = Number(value);
      if (!Number.isSafeInteger(number)) throw new Error("Unsafe PostgreSQL int8");
      row[field.name] = number;
    }
    return row;
  });
}
