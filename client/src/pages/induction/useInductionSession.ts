import { computed, onScopeDispose, ref, watch } from "vue";
import type { Permission } from "@nlistly/shared";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";

export function useInductionSession(
  permission: Permission,
  resource: () => string,
  reset: () => void
) {
  const session = useCurrentUser();
  const key = computed(() =>
    session.can(permission) && session.employeeId.value
      ? JSON.stringify([
          session.sessionRevision.value,
          session.user.value?.username,
          session.employeeId.value,
          session.role.value,
          session.user.value?.specialistAssignments ?? [],
          resource(),
        ])
      : null
  );
  const denied = ref(false);
  const busy = ref(false);
  const error = ref("");
  let generation = 0;
  let controller = new AbortController();
  function invalidate() {
    ++generation;
    controller.abort();
    controller = new AbortController();
    busy.value = false;
    reset();
  }
  watch(
    key,
    () => {
      denied.value = false;
      error.value = "";
      invalidate();
    },
    { flush: "sync" }
  );
  onScopeDispose(invalidate);
  const allowed = computed(() => !!key.value && !denied.value);
  async function run<T>(
    path: string,
    accept: (value: T) => void,
    options: {
      method?: string;
      body?: unknown;
      current?: () => boolean;
      quiet?: boolean;
      preview?: boolean;
    } = {}
  ) {
    const writing = options.method !== undefined;
    if (!allowed.value || (writing && busy.value)) return;
    const epoch = generation;
    const current = () => generation === epoch && (options.current?.() ?? true);
    if (writing) busy.value = true;
    if (!options.quiet) error.value = "";
    let acknowledged = false;
    try {
      const response = await fetch(path, {
        signal: controller.signal,
        ...(writing
          ? {
              method: options.method,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(options.body),
            }
          : {}),
      });
      if (!current()) return;
      if ([401, 403, 404].includes(response.status)) {
        denied.value = true;
        invalidate();
        error.value = "This induction resource is no longer available to you.";
        return;
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
        throw new Error(
          typeof body?.error === "string" ? body.error : "The induction request failed. Try again."
        );
      }
      acknowledged = writing && !options.preview;
      const value = (await response.json()) as T;
      if (current()) accept(value);
    } catch (cause) {
      if (!current()) return;
      if (acknowledged) {
        invalidate();
        error.value =
          "The server accepted the change, but its response could not be read. Refresh to see the current result.";
      } else {
        error.value =
          cause instanceof Error ? cause.message : "The induction request failed. Try again.";
      }
    } finally {
      if (generation === epoch && writing) busy.value = false;
    }
  }
  return { contextKey: key, allowed, busy, error, run };
}

export function inductionQuery(path: string, values: Record<string, string | number | undefined>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  return `${path}?${query}`;
}
