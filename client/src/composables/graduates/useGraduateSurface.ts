import { onBeforeUnmount, ref, shallowRef, watch } from "vue";
import type { GraduateCommand, GraduateWorkspace, Permission } from "@nlistly/shared";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";

export function useGraduateSurface(reset: () => void, permission: Permission = "manage:graduates") {
  const session = useCurrentUser();
  const url = "/api/graduates";
  const data = shallowRef<GraduateWorkspace | null>(null);
  const loading = ref(false);
  const busy = ref(false);
  const error = ref("");
  let generation = 0;
  const allowed = () => session.employeeId.value !== null && session.can(permission);

  async function responseError(response: Response) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    return new Error(body?.error || "Unable to complete the graduate request.");
  }
  async function refresh() {
    const employeeId = session.employeeId.value;
    if (employeeId === null || !allowed() || loading.value) return;
    const token = generation;
    loading.value = true;
    try {
      const response = await fetch(url, {
        cache: "no-store",
        headers: { "X-Expected-Employee-Id": String(employeeId) },
      });
      if (!response.ok) throw await responseError(response);
      const value = (await response.json()) as GraduateWorkspace;
      if (generation === token) data.value = value;
    } catch (cause) {
      if (generation !== token) return;
      data.value = null;
      error.value = cause instanceof Error ? cause.message : "Unable to load graduate information.";
    } finally {
      if (generation === token) loading.value = false;
    }
  }
  async function save(command: GraduateCommand, onSaved: (id: number) => void = () => {}) {
    const employeeId = session.employeeId.value;
    if (employeeId === null || busy.value || loading.value || !data.value || !allowed()) return;
    const token = generation;
    busy.value = true;
    error.value = "";
    try {
      const response = await fetch(`${url}/commands`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Expected-Employee-Id": String(employeeId),
        },
        body: JSON.stringify(command),
      });
      if (!response.ok) throw await responseError(response);
      const { id } = (await response.json()) as { id: number };
      if (generation !== token) return;
      onSaved(id);
      await refresh();
    } catch (cause) {
      if (generation === token)
        error.value =
          cause instanceof Error ? cause.message : "Unable to save graduate information.";
    } finally {
      if (generation === token) busy.value = false;
    }
  }
  watch(
    [
      session.sessionRevision,
      session.employeeId,
      session.role,
      () => JSON.stringify(session.user.value?.specialistAssignments ?? []),
    ],
    () => {
      ++generation;
      data.value = null;
      busy.value = false;
      loading.value = false;
      error.value = "";
      reset();
      void refresh();
    },
    { immediate: true, flush: "sync" }
  );
  onBeforeUnmount(() => {
    ++generation;
  });
  return { data, loading, busy, error, save, refresh };
}
