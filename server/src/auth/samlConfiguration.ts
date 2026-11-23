import { X509Certificate, createPrivateKey, createPublicKey } from "node:crypto";
import type { AuthEnvironment } from "./saml.js";

export const samlKeys = [
  "SAML_APP_URL",
  "SAML_SP_ENTITY_ID",
  "SAML_IDP_ENTITY_ID",
  "SAML_ENTRY_POINT",
  "SAML_IDP_CERT",
  "SAML_USERNAME_ATTRIBUTE",
  "SAML_SP_PRIVATE_KEY",
  "SAML_SP_CERT",
  "TRUST_PROXY",
] as const;
export type SamlKey = (typeof samlKeys)[number];
export const pem = (value: string) => value.replace(/\\n/g, "\n");
export function samlConfigurationIssues(
  env: AuthEnvironment
): { key: SamlKey; reason: "missing" | "invalid" }[] {
  const issues: { key: SamlKey; reason: "missing" | "invalid" }[] = [];
  for (const key of samlKeys) {
    const value = env[key];
    if (
      (key === "SAML_SP_PRIVATE_KEY" || key === "SAML_SP_CERT") &&
      !env.SAML_SP_PRIVATE_KEY &&
      !env.SAML_SP_CERT
    )
      continue;
    if (!value?.trim()) {
      issues.push({ key, reason: "missing" });
      continue;
    }
    const isPem =
      key === "SAML_IDP_CERT" || key === "SAML_SP_CERT" || key === "SAML_SP_PRIVATE_KEY";
    let invalid = (!isPem && value !== value.trim()) || value.length > 32_768;
    try {
      if (key === "SAML_APP_URL" || key === "SAML_ENTRY_POINT") {
        const url = new URL(value);
        invalid ||=
          url.protocol !== "https:" ||
          !url.hostname ||
          Boolean(url.username || url.password || url.hash);
        if (key === "SAML_APP_URL") invalid ||= url.origin !== value;
      } else if (key === "SAML_IDP_CERT" || key === "SAML_SP_CERT") {
        const certs = pem(value).match(
          /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g
        );
        if (!certs?.length || (key === "SAML_SP_CERT" && certs.length !== 1)) throw new Error();
        for (const cert of certs) new X509Certificate(cert);
      } else if (key === "SAML_SP_PRIVATE_KEY") {
        const privateKey = createPrivateKey(pem(value));
        if (
          env.SAML_SP_CERT &&
          !createPublicKey(privateKey).equals(new X509Certificate(pem(env.SAML_SP_CERT)).publicKey)
        )
          invalid = true;
      } else if (key === "TRUST_PROXY") invalid ||= value !== "1";
      else invalid ||= /[\u0000-\u0020\u007f]/u.test(value) || value.length > 1024;
    } catch {
      invalid = true;
    }
    if (invalid) issues.push({ key, reason: "invalid" });
  }
  return issues;
}
