import type { HomeActionContext } from "@nlistly/shared";
import { CapabilityError } from "../capability/capabilityError.js";
import { parseHomeActionContext } from "../../db/recruitment/homeActions.js";

/** Home-only query budget: raw UTF-8 bytes excluding '?', and '&'-separated
 * pairs (including empty pairs). Reject excess before parsing, never silently
 * discard a trailing personal context. Express's global parser is unchanged. */
export const HOME_ACTION_QUERY_MAX_BYTES = 8192;
export const HOME_ACTION_QUERY_MAX_PAIRS = 1000;

/** Read the complete raw query, not Express's potentially truncated query map.
 * Unknown keys remain ignored within budget; only context is reserved here. */
export function parseHomeActionQuery(originalUrl: string): HomeActionContext {
  const queryAt = originalUrl.indexOf("?");
  const query = queryAt < 0 ? "" : originalUrl.slice(queryAt + 1);
  if (
    Buffer.byteLength(query, "utf8") > HOME_ACTION_QUERY_MAX_BYTES ||
    (query !== "" && query.split("&").length > HOME_ACTION_QUERY_MAX_PAIRS)
  ) {
    throw new CapabilityError(
      400,
      "invalid_home_action_context",
      "Home action query exceeds 8192 UTF-8 bytes or 1000 pairs"
    );
  }
  const contexts: string[] = [];
  for (const [key, value] of new URLSearchParams(query)) {
    if (key.startsWith("context[")) return parseHomeActionContext(null);
    if (key === "context") contexts.push(value);
  }
  return parseHomeActionContext(contexts.length > 1 ? contexts : contexts[0]);
}
