import { AsyncLocalStorage } from "node:async_hooks";
import type { OrgScopeSnapshot, Permission } from "@nlistly/shared";

/** SQL predicates only. Connection lifetime is owned by readSnapshot.ts; writes
 * replace this value after taking fresh authority locks. Never an authority cache. */
const actions = new AsyncLocalStorage<Permission>();
export const currentOperationalAction = () => actions.getStore();
export const withOperationalAction = <T>(permission: Permission, action: () => T) =>
  actions.run(permission, action);

const scopes = new AsyncLocalStorage<OrgScopeSnapshot>();
export const currentOperationalScope = () => scopes.getStore();
export function withOperationalScope<T>(scope: OrgScopeSnapshot, action: () => T): T {
  return scopes.run(scope, action);
}
