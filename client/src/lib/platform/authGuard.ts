import {
  hasAccessPermission,
  type SpecialistAssignment,
  type Permission,
  type SecurityRole,
} from "@nlistly/shared";
import type { CapabilityPageAccess } from "@/composables/capability/useCapabilityPageAccess";

export type GuardSession = {
  role: SecurityRole | null;
  specialistAssignments?: SpecialistAssignment[];
  firstName: string | null;
  historicalImportAllowed?: boolean;
  capabilityAccess?: CapabilityPageAccess;
};

export type GuardMeta = {
  requiresAuth?: boolean;
  requiresPermission?: Permission;
  requiresCapability?: keyof CapabilityPageAccess;
};

/** Access errors use /login too, but Root displays AccessError instead of the sign-in form. */
export type GuardDecision =
  | { kind: "allow" }
  | { kind: "redirect"; path: string; replace: boolean }
  | { kind: "access-error"; path: string; replace: boolean };

/** The caller resolves the session; accessError distinguishes denied identities from signed-out visitors. */
export function resolveGuardDecision(
  me: GuardSession | null,
  accessError: boolean,
  meta: GuardMeta
): GuardDecision {
  if (!meta.requiresAuth) return { kind: "allow" };

  if (me !== null && (!me.firstName || me.role == null)) {
    return { kind: "access-error", path: "/login", replace: true };
  }

  if (me === null) {
    return accessError
      ? { kind: "access-error", path: "/login", replace: true }
      : { kind: "redirect", path: "/login", replace: true };
  }

  if (
    meta.requiresCapability &&
    me.role !== "admin" &&
    me.capabilityAccess?.[meta.requiresCapability] !== true
  )
    return { kind: "redirect", path: "/", replace: false };

  if (meta.requiresPermission) {
    // Permission denials navigate home without replacing browser history.
    const appointmentGrant =
      meta.requiresPermission === "import:historical-assessments" &&
      me.historicalImportAllowed === true;
    if (
      !hasAccessPermission(me.role, meta.requiresPermission, me.specialistAssignments) &&
      !appointmentGrant
    ) {
      return { kind: "redirect", path: "/", replace: false };
    }
  }

  return { kind: "allow" };
}

export function decisionToRoute(
  decision: GuardDecision
): true | { path: string; replace: boolean } {
  if (decision.kind === "allow") return true;
  return { path: decision.path, replace: decision.replace };
}
