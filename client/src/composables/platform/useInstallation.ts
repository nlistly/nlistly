import { readonly, ref } from "vue";
import { authenticationNavigation } from "@/lib/platform/authentication";
import type {
  InstallationPublicState,
  InstallationStage,
  InstallationSession,
  InstallationDatabaseReport,
  InstallationIdentity,
  InstallationInitializeInput,
  InstallationConfiguration,
} from "@nlistly/shared";
import { installationConfigurationKeys } from "@nlistly/shared";

const state = ref<InstallationPublicState | null>(null);
const configuration = ref<InstallationConfiguration | null>(null);
const statusFailure = ref<"request-failed" | "response-invalid" | null>(null);
let pending: Promise<InstallationPublicState> | null = null;

function refreshStatus(): Promise<InstallationPublicState> {
  if (pending) return pending;
  state.value = null;
  configuration.value = null;
  statusFailure.value = null;
  pending = (async () => {
    let receivedResponse = false;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch("/api/installation", {
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });
      receivedResponse = true;
      const result: unknown = await response.json();
      if (
        !response.ok ||
        !result ||
        typeof result !== "object" ||
        !("state" in result) ||
        !["setup", "ready", "blocked", "unavailable"].includes(String(result.state))
      ) {
        throw new Error("Invalid installation status");
      }
      if ("configuration" in result && result.configuration !== undefined) {
        const value = result.configuration;
        if (
          !value ||
          typeof value !== "object" ||
          !("canUnlock" in value) ||
          typeof value.canUnlock !== "boolean" ||
          !("issues" in value) ||
          !Array.isArray(value.issues) ||
          value.issues.length > installationConfigurationKeys.length ||
          !value.issues.every(
            (issue: unknown) =>
              issue &&
              typeof issue === "object" &&
              "key" in issue &&
              "reason" in issue &&
              installationConfigurationKeys.some((key) => key === issue.key) &&
              (issue.reason === "missing" || issue.reason === "invalid")
          )
        ) {
          throw new Error("Invalid deployment configuration status");
        }
        configuration.value = value as InstallationConfiguration;
      }
      state.value = result.state as InstallationPublicState;
    } catch {
      // An absent endpoint or an unusable database is never evidence of readiness.
      state.value = "unavailable";
      configuration.value = null;
      statusFailure.value = receivedResponse ? "response-invalid" : "request-failed";
    } finally {
      clearTimeout(timeout);
    }
    return state.value;
  })().finally(() => {
    pending = null;
  });
  return pending;
}
function ensureStatus(): Promise<InstallationPublicState> {
  return state.value ? Promise.resolve(state.value) : refreshStatus();
}
export async function installationRouteDecision(path: string): Promise<true | { path: string }> {
  const status = await ensureStatus();
  if (status !== "ready") return path === "/setup" ? true : { path: "/setup" };
  return path === "/setup" ? { path: "/login" } : true;
}

export type DirectoryCredentials = { username: string; password: string };
export class InstallationRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
  }
}

export const installationNavigation = { enterApp: () => window.location.assign("/") };

export function useInstallation() {
  // Only readiness is shared. Installer authority lives in this component's memory.
  const stage = ref<InstallationStage | null>(null);
  let csrfToken: string | null = null;
  let generation = 0;

  function clearInstaller() {
    ++generation;
    csrfToken = null;
    stage.value = null;
  }

  async function request<T>(path: string, body?: object, unlocked = true): Promise<T> {
    const currentGeneration = generation;
    if (unlocked && !csrfToken) throw new Error("Unlock installation before continuing.");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (unlocked && csrfToken) headers["X-Installation-CSRF"] = csrfToken;
    let response: Response;
    try {
      response = await fetch(`/api/installation/${path}`, {
        credentials: "same-origin",
        cache: "no-store",
        ...(body === undefined ? {} : { method: "POST", headers, body: JSON.stringify(body) }),
      });
    } catch {
      throw new Error(
        "Cannot reach the API. Check the server/container logs and API connection, then retry."
      );
    }
    const result: unknown = await response.json().catch(() => null);
    if (currentGeneration !== generation)
      throw new Error("Installer request cancelled. Unlock installation again.");
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) clearInstaller();
      const message =
        result &&
        typeof result === "object" &&
        "error" in result &&
        typeof result.error === "string"
          ? result.error
          : "The API did not return an installation response. Check the server/container logs and API/proxy connection, then retry.";
      throw new InstallationRequestError(message, response.status);
    }
    return result as T;
  }
  function adoptSession(session: InstallationSession) {
    if (
      !session ||
      typeof session.csrfToken !== "string" ||
      !session.csrfToken ||
      !["database", "schema", "administrator"].includes(session.stage)
    ) {
      clearInstaller();
      throw new Error("Invalid installer session. Unlock installation again.");
    }
    csrfToken = session.csrfToken;
    stage.value = session.stage;
  }
  async function unlock(token: string) {
    adoptSession(await request<InstallationSession>("unlock", { token }, false));
  }
  async function resume() {
    try {
      adoptSession(await request<InstallationSession>("session", undefined, false));
    } catch (error) {
      clearInstaller();
      if (!(error instanceof InstallationRequestError && error.status === 401)) throw error;
    }
  }
  return {
    state: readonly(state),
    configuration: readonly(configuration),
    statusFailure: readonly(statusFailure),
    ensureStatus,
    refreshStatus,
    stage: readonly(stage),
    clearInstaller,
    unlock,
    resume,
    samlIdentity: () => request<{ identity: InstallationIdentity | null }>("saml/identity"),
    startSaml: async (
      input: { complete?: boolean; firstName?: string; lastName?: string } = {}
    ) => {
      const result = await request<{ url: string }>("saml/start", input);
      if (typeof result?.url !== "string" || new URL(result.url).protocol !== "https:")
        throw new Error("Organisation sign-in could not be started.");
      authenticationNavigation.redirect(result.url);
    },
    checkDatabase: async () => {
      const result = await request<InstallationDatabaseReport>("database", {});
      if (
        !result ||
        result.privileges !== "verified" ||
        !result.schema ||
        typeof result.schema !== "string" ||
        typeof result.account !== "string" ||
        typeof result.version !== "string"
      ) {
        throw new Error(
          "Database verification was not confirmed. Check connection and privileges again."
        );
      }
      return result;
    },
    initialize: async (input: InstallationInitializeInput) => {
      const result = await request<{ stage: "administrator" }>("initialize", input);
      if (result?.stage !== "administrator")
        throw new Error("Schema initialisation was not confirmed. Retry installation status.");
      stage.value = result.stage;
    },
    testLdap: (credentials: DirectoryCredentials) =>
      request<InstallationIdentity>("ldap", credentials),
    complete: async (input: DirectoryCredentials & { firstName: string; lastName: string }) => {
      const result = await request<{ complete: true }>("complete", input);
      if (result?.complete !== true)
        throw new Error("Installation completion was not confirmed. Retry installation status.");
    },
  };
}
