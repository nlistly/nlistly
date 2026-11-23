import { describe, expect, it } from "vitest";
import { configurePassport } from "../passport.js";

type StrategyWithFilter = { options: { server: { searchFilter: string } } };

describe("configurePassport", () => {
  it("isolates strategies and session callbacks between application instances", () => {
    expect(configurePassport()).not.toBe(configurePassport());
  });
  it("bounds directory connection and operation time for both authentication strategies", () => {
    const configured = configurePassport() as unknown as {
      _strategies: Record<
        string,
        { options: { server: { timeout?: number; connectTimeout?: number } } }
      >;
    };
    for (const name of ["ldapauth", "ldapadmin"]) {
      expect(configured._strategies[name]!.options.server).toMatchObject({
        timeout: 10_000,
        connectTimeout: 5_000,
      });
    }
  });
  it("requests only authorization attributes using the installed adapter's option", () => {
    const configured = configurePassport() as unknown as {
      _strategies: Record<
        string,
        { options: { server: { searchAttributes?: string[]; attributes?: string[] } } }
      >;
    };
    for (const name of ["ldapauth", "ldapadmin"]) {
      const server = configured._strategies[name]!.options.server;
      expect(server.searchAttributes).toEqual(
        expect.arrayContaining(["uid", "memberof", "givenname", "sn", "mail"])
      );
      expect(server.searchAttributes).not.toContain("*");
      expect(server.attributes).toBeUndefined();
    }
  });

  it("persists only the authentication profile rather than arbitrary directory fields", () => {
    type Serializer = (
      user: Record<string, unknown>,
      done: (error: unknown, value: Record<string, unknown>) => void
    ) => void;
    const configured = configurePassport() as unknown as { _serializers: Serializer[] };
    const profile = {
      uid: "alex",
      displayName: "Alex",
      memberOf: ["cn=nlistly-users"],
      authorizedByGroupSearch: true,
      jpegPhoto: "UNNEEDED_PHOTO",
      userPassword: "UNNEEDED_SECRET",
      employeePrivateData: "UNNEEDED_EVIDENCE",
    };
    let stored: Record<string, unknown> | undefined;
    configured._serializers.at(-1)!(profile, (_error, value) => {
      stored = value;
    });
    expect(stored).toEqual({
      version: 1,
      provider: "ldap",
      profile: {
        uid: "alex",
        displayName: "Alex",
        memberOf: ["cn=nlistly-users"],
        authorizedByGroupSearch: true,
      },
    });
  });
  it("accepts only current versioned directory sessions and rejects all earlier session formats", () => {
    type Deserializer = (stored: unknown, done: (error: unknown, value?: unknown) => void) => void;
    const configured = configurePassport() as unknown as { _deserializers: Deserializer[] };
    const deserialize = (stored: unknown) => {
      let result: unknown;
      configured._deserializers.at(-1)!(stored, (error, value) => {
        expect(error).toBeNull();
        result = value;
      });
      return result;
    };
    const profile = { uid: "alex", authorizedByGroupSearch: true };
    for (const invalid of [
      null,
      undefined,
      profile,
      { version: 0, profile },
      { version: 1, profile },
      { version: 1, profile, provider: "saml" },
      { version: 1 },
      { version: 1, profile: [] },
      { version: 1, profile: null },
    ]) {
      expect(deserialize(invalid)).toBe(false);
    }
    expect(deserialize({ version: 1, profile, provider: "ldap" })).toEqual(profile);
  });
  it("allows the default strategy's LDAP search to match either the authorized or admin group", () => {
    const previousAuthorizedGroup = process.env.LDAP_AUTHORIZED_GROUP;
    const previousAdminGroup = process.env.LDAP_ADMIN_GROUP;
    const previousBaseDn = process.env.LDAP_BASE_DN;
    const previousGroupBaseDn = process.env.LDAP_GROUP_BASE_DN;
    process.env.LDAP_AUTHORIZED_GROUP = "nlistly-users";
    process.env.LDAP_ADMIN_GROUP = "nlistly-admins";
    process.env.LDAP_BASE_DN = "dc=example,dc=com";
    process.env.LDAP_GROUP_BASE_DN = "ou=groups,dc=example,dc=com";
    try {
      const passport = configurePassport();
      const strategies = (
        passport as unknown as { _strategies: Record<string, StrategyWithFilter> }
      )._strategies;
      const defaultFilter = strategies.ldapauth.options.server.searchFilter;
      const adminFilter = strategies.ldapadmin.options.server.searchFilter;
      expect(defaultFilter).toContain("(memberOf=cn=nlistly-users,ou=groups,dc=example,dc=com)");
      expect(defaultFilter).toContain("(memberOf=cn=nlistly-admins,ou=groups,dc=example,dc=com)");
      expect(adminFilter).toContain("(memberOf=cn=nlistly-admins,ou=groups,dc=example,dc=com)");
      expect(adminFilter).not.toContain("nlistly-users,ou=groups");
    } finally {
      if (previousAuthorizedGroup === undefined) delete process.env.LDAP_AUTHORIZED_GROUP;
      else process.env.LDAP_AUTHORIZED_GROUP = previousAuthorizedGroup;
      if (previousAdminGroup === undefined) delete process.env.LDAP_ADMIN_GROUP;
      else process.env.LDAP_ADMIN_GROUP = previousAdminGroup;
      if (previousBaseDn === undefined) delete process.env.LDAP_BASE_DN;
      else process.env.LDAP_BASE_DN = previousBaseDn;
      if (previousGroupBaseDn === undefined) delete process.env.LDAP_GROUP_BASE_DN;
      else process.env.LDAP_GROUP_BASE_DN = previousGroupBaseDn;
    }
  });
});
