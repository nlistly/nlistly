import { AsyncLocalStorage } from "node:async_hooks";
import type { OrgScopeSnapshot } from "@nlistly/shared";

/** SQL predicates only. Connection lifetime is owned by readSnapshot.ts; writes
 * replace this value after taking fresh authority locks. Never an authority cache. */
const scopes = new AsyncLocalStorage<OrgScopeSnapshot>();
export const currentOperationalScope = () => scopes.getStore();
export function withOperationalScope<T>(scope: OrgScopeSnapshot, action: () => T): T {
  return scopes.run(scope, action);
}
