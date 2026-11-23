process.env.NODE_ENV = "development";
process.env.SESSION_SECRET = "synthetic-test-session-secret";
process.env.TRUST_PROXY = "0";
process.env.AUTH_PROVIDER = "ldap";
for (const key of [
  "SAML_APP_URL",
  "SAML_SP_ENTITY_ID",
  "SAML_IDP_ENTITY_ID",
  "SAML_ENTRY_POINT",
  "SAML_IDP_CERT",
  "SAML_USERNAME_ATTRIBUTE",
  "SAML_SP_PRIVATE_KEY",
  "SAML_SP_CERT",
])
  process.env[key] = "";
process.env.DATABASE_URL = "postgres://synthetic:synthetic@127.0.0.1:1/nlistly_hermetic_test";
for (const key of [
  "DATABASE_HOST",
  "DATABASE_PORT",
  "DATABASE_NAME",
  "DATABASE_USERNAME",
  "DATABASE_PASSWORD",
])
  process.env[key] = "";
