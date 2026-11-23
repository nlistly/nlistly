import { computed } from "vue";
import { useCurrentUser } from "./useCurrentUser";

export function usePushIdentity() {
  const { employeeId, sessionState, sessionRevision } = useCurrentUser();
  return computed(() =>
    sessionState.value === "signed-in" && employeeId.value !== null
      ? `${sessionRevision.value}:${employeeId.value}`
      : null
  );
}
