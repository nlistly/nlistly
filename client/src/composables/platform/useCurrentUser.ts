import { computed, ref } from "vue";
import { useHistoricalImportAccess } from "../transfer/useHistoricalImportAccess";
import {
  hasAccessPermission,
  isSecurityRole,
  type SpecialistAssignment,
  type Permission,
  type SecurityRole,
  type ThemeMode,
  type ThemeScheme,
} from "@nlistly/shared";
import type { EmployeeSummary } from "@nlistly/shared";

export type CurrentUser = {
  username: string;
  displayName: string | null;
  /** Null means no assigned security role. */
  role: SecurityRole | null;
  specialistAssignments?: SpecialistAssignment[];
  employeeId: number | null;
  firstName: string | null;
  lastName: string | null;
  preferredScheme: ThemeScheme | null;
  preferredMode: ThemeMode | null;
};

// Shared session cache; protected navigation refreshes it before pages consume it.
const user = ref<CurrentUser | null>(null);
const loaded = ref(false);
const loading = ref(false);
let inFlight: Promise<CurrentUser | null> | null = null;
const sessionGeneration = ref(0);

export const accessError = ref(false);

// Unknown session state must fail closed without redirecting. Signed-out includes
// authenticated accounts denied app access, whose raw user may still be cached.
export type SessionState = "signed-in" | "signed-out" | "unknown";
export const sessionState = computed<SessionState>(() =>
  user.value && !accessError.value
    ? "signed-in"
    : loaded.value || accessError.value
      ? "signed-out"
      : "unknown"
);

/** Clear on sign-out so the next account cannot inherit cached identity or authority. */
export function clearSession() {
  useHistoricalImportAccess().reset();
  ++sessionGeneration.value;
  user.value = null;
  loaded.value = false;
  loading.value = false;
  inFlight = null;
  accessError.value = false;
}

/** Cache the login response without a redundant, potentially failing session read. */
export function adoptSession(me: CurrentUser) {
  useHistoricalImportAccess().reset();
  ++sessionGeneration.value;
  user.value = me;
  loaded.value = true;
  loading.value = false;
  inFlight = null;
  accessError.value = !hasApplicationAccess(me);
}

function hasApplicationAccess(me: CurrentUser): boolean {
  // Authentication alone does not grant app access to roleless workforce identities.
  return (
    !!me.firstName &&
    Number.isSafeInteger(me.employeeId) &&
    (me.employeeId ?? 0) > 0 &&
    isSecurityRole(me.role)
  );
}

export function useCurrentUser() {
  async function getMe(): Promise<CurrentUser | null> {
    if (loaded.value) return user.value && !accessError.value ? user.value : null;
    if (inFlight) return inFlight;
    const generation = sessionGeneration.value;
    inFlight = (async () => {
      loading.value = true;
      let ok = false; // only a resolved answer (signed in or 401) is cached
      try {
        const response = await fetch("/api/auth/me");
        if (generation !== sessionGeneration.value) return null;
        if (response.ok) {
          const raw = (await response.json()) as CurrentUser;
          if (generation !== sessionGeneration.value) return null;
          const me = {
            ...raw,
            displayName: raw.displayName ?? null,
            preferredScheme: raw.preferredScheme ?? null,
            preferredMode: raw.preferredMode ?? null,
          };
          user.value = me;
          ok = true;
          if (!hasApplicationAccess(me)) {
            accessError.value = true;
            return null;
          }
          accessError.value = false;
          ok = true;
          return me;
        }
        // A definitive signed-out response is safe to cache.
        user.value = null;
        accessError.value = false;
        ok = true;
        return null;
      } catch {
        if (generation !== sessionGeneration.value) return null;
        // Network failure remains retryable, but cannot grant access to a known roleless identity.
        accessError.value = user.value !== null && !hasApplicationAccess(user.value);
        return null;
      } finally {
        if (generation === sessionGeneration.value) {
          inFlight = null;
          if (ok) loaded.value = true;
          loading.value = false;
        }
      }
    })();
    return inFlight;
  }

  async function refreshMe(): Promise<CurrentUser | null> {
    loaded.value = false;
    return getMe();
  }

  // Never substitute a default role; missing or denied identities fail closed.
  const role = computed<SecurityRole | null>(() =>
    accessError.value ? null : (user.value?.role ?? null)
  );

  return {
    user,
    loading,
    sessionState,
    sessionRevision: computed(() => sessionGeneration.value),
    role,
    isAdmin: computed(() => role.value === "admin"),
    employeeId: computed(() => user.value?.employeeId ?? null),
    can: (permission: Permission) =>
      hasAccessPermission(role.value, permission, user.value?.specialistAssignments),
    getMe,
    refreshMe,
    load: getMe,
  };
}

/** Match panel membership by canonical employee ID. */
export function isPanelMember(
  employeeId: number | null | undefined,
  panelMembers: readonly EmployeeSummary[]
): boolean {
  if (employeeId == null) return false;
  return panelMembers.some((member) => member.id === employeeId);
}
