import { readonly, ref } from "vue";
import { hasPermission } from "@nlistly/shared";
import type { CurrentUser } from "../platform/useCurrentUser";

export type CapabilityPageAccess = { team: boolean; discipline: boolean };
const denied: CapabilityPageAccess = { team: false, discipline: false };
const allowed = ref<CapabilityPageAccess>({ ...denied });
let identity: string | null = null;
let generation = 0;
let loaded = false;
let pending: Promise<CapabilityPageAccess> | null = null;

function reset() {
  ++generation;
  identity = null;
  loaded = false;
  pending = null;
  allowed.value = { ...denied };
}

// Navigation hints only: private records and mutations retain their server-side gates.
async function load(me: CurrentUser | null, force: boolean): Promise<CapabilityPageAccess> {
  if (
    !me ||
    !me.firstName ||
    !Number.isSafeInteger(me.employeeId) ||
    (me.employeeId ?? 0) < 1 ||
    !hasPermission(me.role, "view:capability")
  ) {
    reset();
    return { ...denied };
  }
  const key = JSON.stringify([me.username, me.employeeId, me.role]);
  if (identity !== key) {
    reset();
    identity = key;
  }
  if (me.role === "admin") {
    loaded = true;
    allowed.value = { team: true, discipline: true };
    return allowed.value;
  }
  if (pending) return pending;
  if (loaded && !force) return allowed.value;
  allowed.value = { ...denied };
  loaded = false;
  const request = ++generation;
  pending = (async () => {
    try {
      const response = await fetch("/api/capability/context");
      if (!response.ok) return { ...denied };
      const result: unknown = await response.json();
      if (request !== generation) return { ...denied };
      if (
        !result ||
        typeof result !== "object" ||
        !("employeeId" in result) ||
        result.employeeId !== me.employeeId ||
        !("disciplineIds" in result) ||
        !Array.isArray(result.disciplineIds) ||
        !result.disciplineIds.every((id) => Number.isSafeInteger(id) && id > 0)
      )
        return { ...denied };
      loaded = true;
      allowed.value = {
        team: "hasDirectReports" in result && result.hasDirectReports === true,
        discipline: result.disciplineIds.length > 0,
      };
      return allowed.value;
    } catch {
      return { ...denied };
    } finally {
      if (request === generation) pending = null;
    }
  })();
  return pending;
}

export function useCapabilityPageAccess() {
  return {
    allowed: readonly(allowed),
    ensure: (me: CurrentUser | null) => load(me, false),
    refresh: (me: CurrentUser | null) => load(me, true),
    reset,
  };
}
