import type { OrgScopeSnapshot } from "@nlistly/shared";
import type { OrganisationStore } from "../../db/organisation/organisation.js";
import { withOperationalScope } from "../../db/scope/operationalScopeContext.js";
/** Explicit fictional SDG delegation for existing route-domain tests. This is
 * not administrator/global authority and is never imported by production. The
 * scope-boundary and MySQL tests use separate sibling-unit/persona fixtures. */
export function delegatedSdgScopeFixture(
  actorEmployeeId = 1
): Pick<OrganisationStore, "scope" | "readSnapshot"> {
  const snapshot: OrgScopeSnapshot = {
    actorEmployeeId,
    isAdministrator: false,
    employeeIds: [actorEmployeeId],
    orgUnitIds: [1],
  };
  return {
    scope: async () => structuredClone(snapshot),
    readSnapshot: async (_username, action, options) => {
      options?.signal?.throwIfAborted();
      return withOperationalScope(structuredClone(snapshot), action);
    },
  };
}
