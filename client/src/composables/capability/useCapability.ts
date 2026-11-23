import { computed, inject, provide, ref, type InjectionKey } from "vue";
import type { CapabilityContext } from "@nlistly/shared";

export class CapabilityRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}
export function capabilityError(error: unknown): string {
  if (error instanceof CapabilityRequestError && error.status === 409)
    return `${error.message} Refresh and compare before trying again; your entered text is retained.`;
  return error instanceof Error ? error.message : "Capability request failed. Please retry.";
}
export async function capabilityRequest<T>(
  path: string,
  method = "GET",
  body?: object
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/capability${path}`, {
      method,
      ...(body
        ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
        : {}),
    });
  } catch {
    throw new CapabilityRequestError(
      0,
      "network_error",
      "Unable to reach Capability. Please retry."
    );
  }
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    const data = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const message =
      response.status === 404
        ? "Record not found or no longer available to you."
        : typeof data.error === "string"
          ? data.error
          : "Capability request failed.";
    throw new CapabilityRequestError(
      response.status,
      typeof data.code === "string" ? data.code : "request_failed",
      message
    );
  }
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}
export function createCapabilityContext() {
  const context = ref<CapabilityContext | null>(null);
  const loading = ref(false);
  const error = ref("");
  let generation = 0;
  async function refreshContext() {
    const request = ++generation;
    loading.value = true;
    error.value = "";
    try {
      const result = await capabilityRequest<CapabilityContext>("/context");
      if (request === generation) context.value = result;
    } catch (cause) {
      if (request === generation) error.value = capabilityError(cause);
    } finally {
      if (request === generation) loading.value = false;
    }
  }
  const contextCurrent = computed(() => context.value !== null && !loading.value && !error.value);
  return { context, contextCurrent, loading, error, refreshContext };
}
export type CapabilityContextProvider = ReturnType<typeof createCapabilityContext>;
export const capabilityContextKey: InjectionKey<CapabilityContextProvider> =
  Symbol("capability-context");
export function provideCapability() {
  const state = createCapabilityContext();
  provide(capabilityContextKey, state);
  return state;
}
/** Scoped to the workspace, never a second session cache. */
export function useCapability() {
  return inject(capabilityContextKey, null);
}
