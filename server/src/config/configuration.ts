import { isIP } from "node:net";
import { samlConfigurationIssues, type SamlKey } from "../auth/samlConfiguration.js";
import { readPushConfig } from "../push/config.js";

const pushConfigurationKeys = [
  "PUSH_ENABLED",
  "PUSH_APP_URL",
  "PUSH_VAPID_SUBJECT",
  "PUSH_VAPID_PUBLIC_KEY",
  "PUSH_VAPID_PRIVATE_KEY",
] as const;

const databaseComponentKeys = [
  "DATABASE_HOST",
  "DATABASE_PORT",
  "DATABASE_NAME",
  "DATABASE_USERNAME",
  "DATABASE_PASSWORD",
] as const;
export type ConfigurationKey =
  | "DATABASE_URL"
  | (typeof databaseComponentKeys)[number]
  | "SESSION_SECRET"
  | "LDAP_URL"
  | "LDAP_BASE_DN"
  | "INSTALLATION_TOKEN"
  | "AUTH_PROVIDER"
  | (typeof pushConfigurationKeys)[number]
  | SamlKey;
export type ConfigurationIssue = { key: ConfigurationKey; reason: "missing" | "invalid" };
type Environment = Readonly<Record<string, string | undefined>>;

function validConnectionUrl(
  value: string,
  protocols: readonly string[],
  schemaRequired: boolean
): boolean {
  try {
    if (value !== value.trim() || /[\u0000-\u0020\u007f]/u.test(value)) return false;
    const url = new URL(value);
    if (!protocols.includes(url.protocol) || !url.hostname || url.hash) return false;
    // The driver decodes these when constructing the pool; reject malformed percent
    // escapes here, before importing the driver. No parser error is public.
    decodeURIComponent(url.hostname);
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
    const path = decodeURIComponent(url.pathname);
    if (
      schemaRequired &&
      (!path.startsWith("/") || !path.slice(1).trim() || path.slice(1).includes("/"))
    )
      return false;
    return true;
  } catch {
    return false;
  }
}

/** Pure and public-safe: never return environment values or parser errors. */
export function validPostgresDatabaseUrl(value: string): boolean {
  return validConnectionUrl(value, ["postgres:", "postgresql:"], true);
}

function validDatabaseHost(value: string): boolean {
  if (isIP(value)) return true;
  return (
    value.length <= 253 &&
    !/^[\d.]+$/.test(value) &&
    /^(?:[a-z\d_](?:[a-z\d_-]*[a-z\d_])?\.)*[a-z\d_](?:[a-z\d_-]*[a-z\d_])?\.?$/i.test(value)
  );
}

function databaseConfigurationIssues(environment: Environment): ConfigurationIssue[] {
  const url = environment.DATABASE_URL;
  if (url) {
    const mixed = databaseComponentKeys.some((key) => Boolean(environment[key]));
    return mixed || !validPostgresDatabaseUrl(url)
      ? [{ key: "DATABASE_URL", reason: "invalid" }]
      : [];
  }
  const issues: ConfigurationIssue[] = [];
  for (const key of databaseComponentKeys) {
    const value = environment[key];
    if (key === "DATABASE_PORT" && !value) continue;
    // Passwords are literal: whitespace and URL punctuation are not formatting.
    if (!value || (key !== "DATABASE_PASSWORD" && !value.trim())) {
      issues.push({ key, reason: "missing" });
    } else if (
      value.includes("\0") ||
      (key === "DATABASE_HOST" && !validDatabaseHost(value)) ||
      (key === "DATABASE_PORT" &&
        (!/^[0-9]{1,5}$/.test(value) || Number(value) < 1 || Number(value) > 65535))
    ) {
      issues.push({ key, reason: "invalid" });
    }
  }
  return issues;
}

export type PostgresConnectionConfiguration =
  | { connectionString: string }
  | { host: string; port: number; database: string; user: string; password: string };

/** Internal driver input only. Never include this credential-bearing result in diagnostics. */
export function postgresConnectionConfiguration(
  environment: Environment
): PostgresConnectionConfiguration {
  if (databaseConfigurationIssues(environment).length)
    throw new Error("PostgreSQL database configuration is missing or invalid");
  if (environment.DATABASE_URL) return { connectionString: environment.DATABASE_URL };
  return {
    host: environment.DATABASE_HOST!,
    port: Number(environment.DATABASE_PORT || 5432),
    database: environment.DATABASE_NAME!,
    user: environment.DATABASE_USERNAME!,
    password: environment.DATABASE_PASSWORD!,
  };
}

/** Pure and public-safe: never return environment values or parser errors. */
export function configurationIssues(environment: Environment): ConfigurationIssue[] {
  const provider = environment.AUTH_PROVIDER ?? "ldap";
  const keys: ConfigurationKey[] = [
    ...(!environment.NODE_ENV?.toLowerCase().startsWith("dev") ? ["SESSION_SECRET" as const] : []),
    ...(provider === "ldap" ? ["LDAP_URL" as const, "LDAP_BASE_DN" as const] : []),
    "INSTALLATION_TOKEN",
  ];
  const issues: ConfigurationIssue[] = databaseConfigurationIssues(environment);
  if (provider === "saml") issues.push(...samlConfigurationIssues(environment));
  else if (provider !== "ldap") issues.push({ key: "AUTH_PROVIDER", reason: "invalid" });
  for (const key of keys) {
    const value = environment[key];
    if (!value?.trim()) {
      issues.push({ key, reason: "missing" });
      continue;
    }
    const invalid =
      key === "LDAP_URL"
        ? !validConnectionUrl(value, ["ldap:", "ldaps:"], false)
        : key === "INSTALLATION_TOKEN"
          ? value.length < 32 || value.length > 512
          : false;
    if (invalid) issues.push({ key, reason: "invalid" });
  }
  try {
    readPushConfig(environment);
  } catch (error) {
    // Only the pure validator's exact safe names are public. Do not disguise
    // programming errors, import transports, or return raw parser messages.
    const key =
      error instanceof Error
        ? pushConfigurationKeys.find((candidate) => error.message === `Invalid ${candidate}`)
        : undefined;
    if (!key) throw error;
    issues.push({ key, reason: "invalid" });
  }
  return issues;
}

/** Require explicit provider/database configuration, valid opt-in push settings and a production session secret.
 * INSTALLATION_TOKEN gates setup only and may be removed after completion. */
export function bootConfigurationIssues(environment: Environment): ConfigurationIssue[] {
  return configurationIssues(environment).filter((issue) => issue.key !== "INSTALLATION_TOKEN");
}
