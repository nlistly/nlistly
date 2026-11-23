import type { HomeActionContext } from "@nlistly/shared";
import type { LocationQuery } from "vue-router";

type NavigationContext = { query: LocationQuery; hash: string };

export function homeActionTargetUrl(
  path: string,
  context: HomeActionContext = "visible",
  actionId?: string
): string {
  if (context === "visible") return path;
  const url = new URL(path, "https://nlistly.invalid");
  url.searchParams.set("context", "mine");
  if (!url.hash && actionId) url.hash = actionId;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Carry only this feature's navigation context, not one-shot applicant IDs. */
export function carryHomeActionContext(path: string, route: NavigationContext): string {
  try {
    if (readHomeActionContext(route.query) === "visible") return path;
  } catch {
    // Malformed source URLs remain malformed on the way back to Home, where
    // validation displays an error. Never repair them into a broad queue.
  }
  const url = new URL(path, "https://nlistly.invalid");
  for (const [key, value] of Object.entries(route.query)) {
    if (key !== "context" && !key.startsWith("context[")) continue;
    url.searchParams.delete(key);
    for (const entry of Array.isArray(value) ? value : [value])
      url.searchParams.append(key, entry ?? "");
  }
  if (!url.hash) url.hash = route.hash;
  return `${url.pathname}${url.search}${url.hash}`;
}

export function homeActionBackLink(fallback: string, route: NavigationContext): string {
  try {
    if (readHomeActionContext(route.query) === "visible") return fallback;
  } catch {}
  return carryHomeActionContext("/", route);
}

export function homeActionBackLabel(fallback: string, route: NavigationContext): string {
  try {
    return readHomeActionContext(route.query) === "mine" ? "Assigned to me" : fallback;
  } catch {
    return "Home actions";
  }
}

/** Do not trim, pick one duplicate, or fall back from malformed URL input. */
export function readHomeActionContext(query: Record<string, unknown>): HomeActionContext {
  if (Object.keys(query).some((key) => key.startsWith("context[")))
    throw new Error("context must be visible or mine");
  const value = query.context;
  if (value === undefined) return "visible";
  if (value === "visible" || value === "mine") return value;
  throw new Error("context must be visible or mine");
}
