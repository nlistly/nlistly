import { describe, expect, it } from "vitest";
import { isAuthorizedUser } from "../authorization.js";

describe("isAuthorizedUser", () => {
  it("accepts a member of the configured group by group name", () => {
    expect(
      isAuthorizedUser(
        { memberOf: ["cn=nlistly-users,ou=groups,dc=example,dc=org"] },
        "nlistly-users"
      )
    ).toBe(true);
  });

  it("accepts a configured group supplied as a distinguished name", () => {
    expect(
      isAuthorizedUser(
        { memberOf: "CN=nlistly-Users,OU=Groups,DC=example,DC=org" },
        "nlistly-users"
      )
    ).toBe(true);
  });

  it("rejects users without the configured group", () => {
    expect(
      isAuthorizedUser(
        { memberOf: ["cn=other-group,ou=groups,dc=example,dc=org"] },
        "nlistly-users"
      )
    ).toBe(false);
  });

  it("accepts alternate LDAP group attributes and attribute objects", () => {
    expect(
      isAuthorizedUser(
        { groups: [{ value: "cn=nlistly-users,ou=groups,dc=example,dc=org" }] },
        "nlistly-users"
      )
    ).toBe(true);
  });
});
