import { pool } from "./index.js";
import { createInstallationStore } from "../installation/store.js";

// Use the same database-scoped lock/classification as web setup and startup.
// Empty, foreign, MySQL-history and unowned targets are never replay targets.
try {
  const installation = createInstallationStore(pool);
  await installation.upgradeExisting();
  if ((await installation.status()).state !== "ready") throw new Error("Installation is required");
  console.log("Database migrations are current.");
} catch {
  console.error(
    "Database upgrade could not complete. Use /setup for a new installation or review the documented migration recovery procedure."
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}
