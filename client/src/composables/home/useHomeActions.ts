import { ref, type Ref } from "vue";
import type { HomeAction, HomeActionContext, HomeActionsResponse } from "@nlistly/shared";

/** Per-consumer state. Only the latest load may commit, even after JSON awaits. */
export function useHomeActions() {
  const actions: Ref<HomeAction[]> = ref([]);
  const role = ref<string | null>(null);
  const loading = ref(false);
  const loaded = ref(false);
  const error = ref("");
  let generation = 0;

  function reset(): void {
    ++generation;
    actions.value = [];
    role.value = null;
    loading.value = false;
    loaded.value = false;
    error.value = "";
  }

  async function load(context: HomeActionContext = "visible"): Promise<HomeAction[]> {
    reset();
    const request = generation;
    loading.value = true;
    try {
      const response = await fetch(
        context === "mine" ? "/api/home-actions?context=mine" : "/api/home-actions"
      );
      if (request !== generation) return actions.value;
      if (response.status === 401) return actions.value;
      if (!response.ok) throw new Error("Unable to load your action list.");
      const data = (await response.json()) as HomeActionsResponse;
      if (request !== generation) return actions.value;
      actions.value = data.actions;
      role.value = data.role;
      loaded.value = true;
    } catch (err) {
      if (request === generation)
        error.value = err instanceof Error ? err.message : "Unable to load your action list.";
    } finally {
      if (request === generation) loading.value = false;
    }
    return actions.value;
  }

  function countFor(id: string): number {
    return actions.value.find((a) => a.id === id)?.count ?? 0;
  }

  return { actions, role, loading, loaded, error, load, reset, countFor };
}
