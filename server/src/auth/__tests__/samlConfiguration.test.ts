import { describe, it, expect } from "vitest";
import { bootConfigurationIssues } from "../../config/configuration.js";

describe("SAML deployment configuration", () => {
  const env = {
    NODE_ENV: "production",
    DATABASE_URL: "postgres://test@db.invalid/test",
    SESSION_SECRET: "synthetic",
    AUTH_PROVIDER: "saml",
  };
  it("requires SAML settings instead of LDAP and rejects unknown providers", () => {
    const keys = bootConfigurationIssues(env).map((issue) => issue.key);
    expect(keys).not.toContain("LDAP_URL");
    expect(keys).toContain("SAML_IDP_CERT");
    expect(keys).toContain("SAML_USERNAME_ATTRIBUTE");
    expect(bootConfigurationIssues({ ...env, AUTH_PROVIDER: "typo" })).toContainEqual({
      key: "AUTH_PROVIDER",
      reason: "invalid",
    });
  });
  it("rejects insecure, credential-bearing or non-origin application URLs and invalid certificates", () => {
    for (const SAML_APP_URL of [
      "http://app.invalid",
      "https://user:password@app.invalid",
      "https://app.invalid/path",
      "https://app.invalid?query",
    ]) {
      expect(bootConfigurationIssues({ ...env, SAML_APP_URL })).toContainEqual({
        key: "SAML_APP_URL",
        reason: "invalid",
      });
    }
    expect(bootConfigurationIssues({ ...env, SAML_IDP_CERT: "not a cert" })).toContainEqual({
      key: "SAML_IDP_CERT",
      reason: "invalid",
    });
  });
});
