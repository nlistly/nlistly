import type { CacheItem, CacheProvider } from "@node-saml/node-saml";
import type { LdapProfile } from "./authorization.js";

export type AuthEnvironment = Readonly<Record<string, string | undefined>>;
export function authenticationProvider(
  environment: AuthEnvironment = process.env
): "ldap" | "saml" {
  const provider = environment.AUTH_PROVIDER ?? "ldap";
  if (provider !== "ldap" && provider !== "saml")
    throw new Error("AUTH_PROVIDER must be ldap or saml");
  return provider;
}

const scalar = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  value === value.trim() &&
  !/[\u0000-\u001f\u007f]/u.test(value);
/** Only verified assertion attributes may be passed here. Never infer aliases or authority. */
export function samlIdentity(
  profile: Record<string, unknown>,
  usernameAttribute: string
): LdapProfile {
  const username = Object.hasOwn(profile, usernameAttribute)
    ? profile[usernameAttribute]
    : undefined;
  if (!scalar(username, 100)) throw new Error("SAML account claim is missing or invalid");
  const result: LdapProfile = { uid: username };
  for (const [claim, field, max] of [
    ["displayName", "displayName", 200],
    ["givenName", "givenName", 100],
    ["sn", "sn", 100],
    ["mail", "mail", 254],
  ] as const) {
    if (scalar(profile[claim], max)) result[field] = profile[claim];
  }
  return result;
}

/** Process-local, bounded, atomic replay protection. Replicas require shared atomic storage. */
export class SamlCache implements CacheProvider {
  private readonly entries = new Map<string, CacheItem & { expiresAt: number }>();
  constructor(private readonly capacity = 10_000) {}
  private prune() {
    for (const [key, item] of this.entries)
      if (item.expiresAt <= Date.now()) this.entries.delete(key);
  }
  async saveAsync(key: string, value: string): Promise<CacheItem | null> {
    this.prune();
    if (this.entries.has(key)) return null;
    if (this.entries.size >= this.capacity) throw new Error("SAML request capacity exceeded");
    const item = { value, createdAt: Date.now(), expiresAt: Date.now() + 600_000 };
    this.entries.set(key, item);
    return item;
  }
  async getAsync(key: string) {
    this.prune();
    return this.entries.get(key)?.value ?? null;
  }
  async removeAsync(key: string | null) {
    this.prune();
    if (key === null) return null;
    const value = this.entries.get(key)?.value ?? null;
    this.entries.delete(key);
    return value;
  }
  async consumeAsync(key: string) {
    return this.removeAsync(key);
  }
  async saveIfAbsentAsync(key: string, value: string, expiresAt: number) {
    this.prune();
    if (this.entries.has(key)) return false;
    if (this.entries.size >= this.capacity) throw new Error("SAML replay capacity exceeded");
    this.entries.set(key, { value, createdAt: Date.now(), expiresAt });
    return true;
  }
}
