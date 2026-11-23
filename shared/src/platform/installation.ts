export type InstallationPublicState = "setup" | "ready" | "blocked" | "unavailable";
export type InstallationStage = "database" | "schema" | "administrator";
export const installationConfigurationKeys = [
  "DATABASE_URL",
  "DATABASE_HOST",
  "DATABASE_PORT",
  "DATABASE_NAME",
  "DATABASE_USERNAME",
  "DATABASE_PASSWORD",
  "SESSION_SECRET",
  "INSTALLATION_TOKEN",
  "LDAP_URL",
  "LDAP_BASE_DN",
  "LDAP_BIND_DN",
  "LDAP_BIND_CREDENTIALS",
  "AUTH_PROVIDER",
  "SAML_APP_URL",
  "SAML_SP_ENTITY_ID",
  "SAML_IDP_ENTITY_ID",
  "SAML_ENTRY_POINT",
  "SAML_IDP_CERT",
  "SAML_USERNAME_ATTRIBUTE",
  "SAML_SP_PRIVATE_KEY",
  "SAML_SP_CERT",
  "TRUST_PROXY",
  "PUSH_ENABLED",
  "PUSH_APP_URL",
  "PUSH_VAPID_SUBJECT",
  "PUSH_VAPID_PUBLIC_KEY",
  "PUSH_VAPID_PRIVATE_KEY",
] as const;
export type InstallationConfigurationIssue = {
  key: (typeof installationConfigurationKeys)[number];
  reason: "missing" | "invalid";
};
export type InstallationConfiguration = {
  issues: InstallationConfigurationIssue[];
  canUnlock: boolean;
};
export type InstallationStatus = {
  state: InstallationPublicState;
  configuration?: InstallationConfiguration;
};
export type InstallationSession = { csrfToken: string; stage: InstallationStage };
export type InstallationDatabaseReport = {
  schema: string;
  account: string;
  version: string;
  privileges: "verified";
};
export type InstallationIdentity = {
  username: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
};
export type InstallationInitializeInput = {
  organisationName: string;
  timeZone: string;
  confirmSchema: string;
};
