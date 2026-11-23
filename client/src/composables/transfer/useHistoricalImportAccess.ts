import { computed } from "vue";
import type { CurrentUser } from "../platform/useCurrentUser";
import { useCapabilityPageAccess } from "../capability/useCapabilityPageAccess";

export function useHistoricalImportAccess() {
  const access = useCapabilityPageAccess();
  return {
    allowed: computed(() => access.allowed.value.discipline),
    ensure: async (me: CurrentUser | null) => (await access.ensure(me)).discipline,
    refresh: async (me: CurrentUser | null) => (await access.refresh(me)).discipline,
    reset: access.reset,
  };
}
