import dotenv from "dotenv";
import { defineConfig } from "drizzle-kit";
import { fileURLToPath } from "node:url";
import { postgresConnectionConfiguration } from "./server/src/config/configuration.ts";

dotenv.config({ path: fileURLToPath(new URL(".env", import.meta.url)), quiet: true });
const connection = postgresConnectionConfiguration(process.env);

export default defineConfig({
  dialect: "postgresql",
  schema: "server/src/db/schema.ts",
  out: "server/drizzle-postgresql",
  dbCredentials:
    "connectionString" in connection ? { url: connection.connectionString } : connection,
});
