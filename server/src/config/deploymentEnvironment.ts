import { randomUUID } from "node:crypto";
import { closeSync, fchmodSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const deploymentKeys = [
  "PUBLISH_PORT",
  "DATABASE_URL",
  "DATABASE_HOST",
  "DATABASE_PORT",
  "DATABASE_NAME",
  "DATABASE_USERNAME",
  "DATABASE_PASSWORD",
  "SESSION_SECRET",
  "INSTALLATION_TOKEN",
  "AUTH_PROVIDER",
  "SAML_APP_URL",
  "SAML_SP_ENTITY_ID",
  "SAML_IDP_ENTITY_ID",
  "SAML_ENTRY_POINT",
  "SAML_IDP_CERT",
  "SAML_USERNAME_ATTRIBUTE",
  "SAML_SP_PRIVATE_KEY",
  "SAML_SP_CERT",
  "LDAP_URL",
  "LDAP_BASE_DN",
  "LDAP_SEARCH_FILTER",
  "LDAP_GROUP_BASE_DN",
  "LDAP_BIND_DN",
  "LDAP_BIND_CREDENTIALS",
  "LDAP_AUTHORIZED_GROUP",
  "LDAP_ADMIN_GROUP",
  "TRUST_PROXY",
  "EMAIL_MODE",
  "EMAIL_APP_URL",
  "EMAIL_TENANT_ID",
  "EMAIL_CLIENT_ID",
  "EMAIL_CREDENTIAL_SOURCE",
  "EMAIL_CLIENT_SECRET",
  "EMAIL_CERTIFICATE_SHA256",
  "EMAIL_CERTIFICATE_PRIVATE_KEY",
  "EMAIL_SMTP_HOST",
  "EMAIL_SMTP_PORT",
  "EMAIL_SENDER_ADDRESS",
  "EMAIL_SENDER_NAME",
  "EMAIL_CONNECTION_TIMEOUT_MS",
  "EMAIL_GREETING_TIMEOUT_MS",
  "EMAIL_SOCKET_TIMEOUT_MS",
  "PUSH_ENABLED",
  "PUSH_APP_URL",
  "PUSH_VAPID_SUBJECT",
  "PUSH_VAPID_PUBLIC_KEY",
  "PUSH_VAPID_PRIVATE_KEY",
] as const;
const emailDefaults: Readonly<Record<string, string>> = {
  EMAIL_MODE: "disabled",
  EMAIL_APP_URL: "https://nlistly.example",
  EMAIL_CREDENTIAL_SOURCE: "client_secret",
  EMAIL_SMTP_HOST: "smtp.office365.com",
  EMAIL_SMTP_PORT: "587",
  EMAIL_SENDER_NAME: "Nlistly",
  EMAIL_CONNECTION_TIMEOUT_MS: "10000",
  EMAIL_GREETING_TIMEOUT_MS: "10000",
  EMAIL_SOCKET_TIMEOUT_MS: "30000",
};
const portDefaults: Readonly<Record<string, string>> = { PUBLISH_PORT: "8080" };
const composeEscapes: Readonly<Record<string, string>> = {
  "\\": "\\\\",
  '"': '\\"',
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
  $: "$$",
};

/**
 * Serialize process data for Compose's env-file parser, NOT shell/dotenv.
 * Compose-specific double quoting preserves newlines, quotes and backslashes;
 * $$ prevents interpolation. JSON's Unicode escapes are NOT Compose escapes.
 * The image excludes .env and receives resolved process env.
 * Never source, print, mount or parse this file with Node dotenv.
 */
export function materializeDeploymentEnvironment(
  env: Record<string, string | undefined>,
  target: string
): void {
  const values: Record<string, string> = { NODE_ENV: "production", PORT: "3000" };
  for (const key of deploymentKeys) {
    const value = env[key] ?? "";
    if (value.includes("\0")) throw new Error("Invalid deployment environment");
    if (key in portDefaults) {
      const port = value || portDefaults[key]!;
      if (!/^[0-9]{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)
        throw new Error("Invalid deployment environment");
      values[key] = port;
    } else if (key === "AUTH_PROVIDER") {
      values[key] = value || "ldap";
    } else if (key === "PUSH_ENABLED") {
      values[key] = value || "false";
    } else if (key.startsWith("PUSH_")) {
      if (value) values[key] = value;
    } else if (key.startsWith("EMAIL_")) {
      // Absent deployment vars may arrive as "": preserve mail's nullish defaults
      // (Number("") is 0) and omit empty credentials.
      const optional = value || emailDefaults[key];
      if (optional !== undefined) values[key] = optional;
    } else values[key] = value;
  }
  const content = Object.entries(values)
    .map(([key, value]) => {
      // Only the strictly numeric public port is emitted unquoted.
      const encoded =
        key in portDefaults
          ? value
          : `"${value.replace(/[\\"\n\r\t$]/g, (character) => composeEscapes[character]!)}"`;
      return `${key}=${encoded}\n`;
    })
    .join("");
  // Create privately from the outset, then atomically replace the destination
  // (including a pre-existing symlink), never opening/truncating its target.
  const temporary = `${target}.${randomUUID()}`;
  try {
    const descriptor = openSync(temporary, "wx", 0o600);
    try {
      fchmodSync(descriptor, 0o600); // Exact mode, independent of runner umask.
      writeFileSync(descriptor, content, "utf8");
    } finally {
      closeSync(descriptor);
    }
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    materializeDeploymentEnvironment(process.env, resolve(process.argv[2] ?? ".env"));
  } catch {
    process.stderr.write("Deployment environment materialization failed.\n");
    process.exitCode = 1;
  }
}
