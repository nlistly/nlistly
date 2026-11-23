import { afterEach, describe, expect, it, vi } from "vitest";
import { authenticationProvider, samlIdentity, SamlCache } from "../saml.js";

afterEach(() => vi.restoreAllMocks());
describe("SAML identity boundary", () => {
  it("defaults to LDAP and rejects unknown authentication providers", () => {
    expect(authenticationProvider({})).toBe("ldap");
    expect(authenticationProvider({ AUTH_PROVIDER: "saml" })).toBe("saml");
    expect(() => authenticationProvider({ AUTH_PROVIDER: "typo" })).toThrow();
  });
  it("maps only the explicit scalar claim to the existing namecode without alias rewriting or role claims", () => {
    expect(
      samlIdentity(
        { nameID: "opaque", account: "jdoe", role: "admin", givenName: "Jane" },
        "account"
      )
    ).toEqual({ uid: "jdoe", givenName: "Jane" });
    for (const account of [undefined, ["jdoe"], " jdoe", "", "x\n", "x".repeat(101)]) {
      expect(() => samlIdentity({ nameID: "jdoe", account }, "account")).toThrow();
    }
    expect(samlIdentity({ nameID: "jdoe@example.test" }, "nameID").uid).toBe("jdoe@example.test");
  });
  it("atomically consumes request IDs, expires entries and fails closed at capacity", async () => {
    const cache = new SamlCache(2);
    await cache.saveAsync("a", "value");
    expect(await Promise.all([cache.consumeAsync("a"), cache.consumeAsync("a")])).toEqual([
      "value",
      null,
    ]);
    expect(await cache.saveIfAbsentAsync("assertion", "value", Date.now() + 1000)).toBe(true);
    expect(await cache.saveIfAbsentAsync("assertion", "value", Date.now() + 1000)).toBe(false);
    await cache.saveAsync("b", "value");
    await expect(cache.saveAsync("c", "value")).rejects.toThrow();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600_001);
    expect(await cache.getAsync("b")).toBeNull();
  });
});
