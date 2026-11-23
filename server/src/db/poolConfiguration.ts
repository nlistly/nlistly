import { types, type PoolConfig } from "pg";
import { postgresConnectionConfiguration } from "../config/configuration.js";

type Environment = Readonly<Record<string, string | undefined>>;

function safeInteger(value: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number))
    throw new Error("PostgreSQL integer exceeds the safe JavaScript range");
  return number;
}
function integerArray(value: unknown): unknown {
  if (value === null) return null;
  if (Array.isArray(value)) return value.map(integerArray);
  if (typeof value === "string") return safeInteger(value);
  throw new Error("Unsupported PostgreSQL integer array");
}
const numericTypes = {
  getTypeParser(oid: number, format?: "text" | "binary") {
    const native: (value: string) => unknown = types.getTypeParser(oid, format);
    if (format !== "binary" && oid === 20) return safeInteger;
    if (format !== "binary" && oid === 1016) return (value: string) => integerArray(native(value));
    return native;
  },
};

/** Pure configuration only: never opens a connection or logs credentials. */
export function postgresPoolConfiguration(environment: Environment): PoolConfig {
  let connection = postgresConnectionConfiguration(environment);
  const max = Number(environment.DATABASE_CONNECTION_LIMIT ?? 10);
  if (!Number.isSafeInteger(max) || max < 1)
    throw new Error("DATABASE_CONNECTION_LIMIT must be a positive integer");
  let options = "-c timezone=UTC";
  if ("connectionString" in connection) {
    const url = new URL(connection.connectionString);
    // pg gives URL options precedence over explicit ClientConfig. Extract them so
    // an operator's other startup settings survive but UTC is always applied last.
    options = [url.searchParams.get("options"), options].filter(Boolean).join(" ");
    url.searchParams.delete("options");
    connection = { connectionString: url.toString() };
  }
  return {
    ...connection,
    max,
    connectionTimeoutMillis: 5000,
    options,
    application_name: "nlistly",
    keepAlive: true,
    types: numericTypes,
  };
}
