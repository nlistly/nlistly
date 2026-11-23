import dotenv from "dotenv";
import { Client, Pool } from "pg";
import { fileURLToPath } from "node:url";
import { createPostgresSnapshotDatabase } from "./readSnapshot.js";
import { postgresPoolConfiguration } from "./poolConfiguration.js";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });

const options = postgresPoolConfiguration(process.env);
export const pool = new Pool(options);
// Idle socket failures are recoverable; never log driver errors or credentials.
// Active-query failures still reject the caller and readiness checks fail closed.
pool.on("error", () => {
  console.warn("PostgreSQL idle connection closed; the pool will reconnect.");
});

export const db = createPostgresSnapshotDatabase(pool, async () => {
  const control = new Client({ ...options, statement_timeout: 5000, query_timeout: 5000 });
  try {
    await control.connect();
    return control;
  } catch (error) {
    await control.end().catch(() => {});
    throw error;
  }
});

export async function checkDatabase(): Promise<boolean> {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}
