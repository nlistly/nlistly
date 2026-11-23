import { Passport } from "passport";
import {
  CancellableLdapStrategy as LdapStrategy,
  LDAP_PROFILE_ATTRIBUTES,
} from "./ldapAuthentication.js";
import type { LdapProfile } from "./authorization.js";
import { authenticationProvider } from "./saml.js";

function escapeFilterValue(value: string): string {
  return value
    .replace(/\\/g, "\\5c")
    .replace(/\*/g, "\\2a")
    .replace(/\(/g, "\\28")
    .replace(/\)/g, "\\29")
    .replace(/\0/g, "\\00");
}

function configureLdap(passport: InstanceType<typeof Passport>) {
  const group = escapeFilterValue(process.env.LDAP_AUTHORIZED_GROUP ?? "nlistly-users");
  const groupBase = process.env.LDAP_GROUP_BASE_DN ?? `ou=groups,${process.env.LDAP_BASE_DN ?? ""}`;
  const groupDn = `cn=${group},${groupBase}`;
  const adminGroup = escapeFilterValue(
    process.env.LDAP_ADMIN_GROUP ?? process.env.LDAP_AUTHORIZED_GROUP ?? "nlistly-users"
  );
  const adminGroupBase =
    process.env.LDAP_GROUP_BASE_DN ?? `ou=groups,${process.env.LDAP_BASE_DN ?? ""}`;
  const adminGroupDn = `cn=${adminGroup},${adminGroupBase}`;
  const configuredFilter = process.env.LDAP_SEARCH_FILTER ?? "(uid={{username}})";
  // Either group permits directory sign-in, not an application security tier.
  const searchFilter = configuredFilter.includes("memberOf")
    ? configuredFilter
    : `(&${configuredFilter}(|(memberOf=${groupDn})(memberOf=${adminGroupDn})))`;
  const adminFilter = configuredFilter.includes("memberOf")
    ? configuredFilter
    : `(&${configuredFilter}(memberOf=${adminGroupDn}))`;
  const ldapServer = {
    url: process.env.LDAP_URL ?? "ldap://localhost:389",
    connectTimeout: 5_000,
    timeout: 10_000,
    searchBase: process.env.LDAP_BASE_DN ?? "",
    searchFilter,
    searchAttributes: LDAP_PROFILE_ATTRIBUTES.map((name) => name.toLowerCase()),
    ...(process.env.LDAP_BIND_DN ? { bindDn: process.env.LDAP_BIND_DN } : {}),
    ...(process.env.LDAP_BIND_CREDENTIALS
      ? { bindCredentials: process.env.LDAP_BIND_CREDENTIALS }
      : {}),
  };

  passport.use(
    new LdapStrategy(
      {
        server: ldapServer,
        usernameField: "username",
        passwordField: "password",
      },
      (profile: LdapProfile, done: (error: Error | null, user?: LdapProfile | false) => void) => {
        profile.authorizedByGroupSearch = true;
        done(null, profile);
      }
    )
  );
  passport.use(
    "ldapadmin",
    new LdapStrategy(
      {
        server: { ...ldapServer, searchFilter: adminFilter },
        usernameField: "username",
        passwordField: "password",
      },
      (profile: LdapProfile, done: (error: Error | null, user?: LdapProfile | false) => void) => {
        profile.adminByGroupSearch = true;
        done(null, profile);
      }
    )
  );
}

export function configurePassport() {
  const passport = new Passport();
  const provider = authenticationProvider();
  if (provider === "ldap") configureLdap(passport);
  passport.serializeUser((user, done) => {
    const profile = user as LdapProfile;
    const fields = [
      "uid",
      "sAMAccountName",
      "cn",
      "displayName",
      "memberOf",
      "groups",
      "groupMembership",
      "groupMemberships",
      "isMemberOf",
      "memberof",
      "groupmembership",
      "authorizedByGroupSearch",
      "adminByGroupSearch",
    ] as const;
    done(null, {
      version: 1,
      provider,
      profile: Object.fromEntries(
        fields
          .filter((field) => profile[field] !== undefined)
          .map((field) => [field, profile[field]])
      ),
    });
  });
  // Reject unversioned sessions rather than reinterpreting their authority.
  passport.deserializeUser(
    (stored: { version?: unknown; provider?: unknown; profile?: LdapProfile } | null, done) => {
      if (
        stored?.version !== 1 ||
        stored.provider !== provider ||
        !stored.profile ||
        typeof stored.profile !== "object" ||
        Array.isArray(stored.profile)
      ) {
        done(null, false);
        return;
      }
      done(null, stored.profile);
    }
  );
  return passport;
}
