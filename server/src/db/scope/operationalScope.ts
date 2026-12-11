import { and, eq, inArray, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  hasAccessPermission,
  specialistForPermission,
  type Permission,
  type SecurityRole,
} from "@nlistly/shared";
import {
  loadOrganisationScope,
  orgUnitScopePredicate,
  employeeScopePredicate,
  rarScopePredicate,
} from "../organisation/organisation.js";
import { actionScope } from "./actionScope.js";
import type { db } from "../index.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import { applicantProfiles, employees, interviews, rarApplicants, rars, teams } from "../schema.js";

import {
  currentOperationalAction,
  currentOperationalScope,
  withOperationalAction,
  withOperationalScope,
} from "./operationalScopeContext.js";
export {
  currentOperationalScope,
  withOperationalAction,
  withOperationalScope,
} from "./operationalScopeContext.js";
const ids = (column: SQLWrapper, values: number[]) =>
  values.length ? inArray(column, values) : sql`false`;
type Database = typeof db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
/** Authority/graph locks precede domain row locks. When supplied, a shared
 * cross-store mutex must be taken before the authority graph on this transaction.
 * A request snapshot is not write authority, including for direct store callers. */
export function operationalTransaction<T>(
  database: Database,
  username: string,
  permission: Permission,
  mutate: (tx: Transaction) => Promise<T>,
  options?: Parameters<Database["transaction"]>[1],
  beforeAuthorityLocks?: (tx: Transaction) => Promise<void>
): Promise<T> {
  return database.transaction(
    async (tx) => {
      // Cross-store mutexes, when needed, must precede authority/employee locks
      // on this same transaction connection.
      await beforeAuthorityLocks?.(tx);
      const scope = await loadOrganisationScope(tx, username, { lock: true });
      const [actor] = await tx
        .select({ securityRole: employees.securityRole, disabled: employees.disabled })
        .from(employees)
        .where(eq(employees.id, scope.actorEmployeeId));
      if (
        !actor ||
        actor.disabled ||
        !hasAccessPermission(
          actor.securityRole as SecurityRole | null,
          permission,
          scope.specialistAssignments
        )
      )
        throw new CapabilityError(
          403,
          "operational_action_denied",
          "Current action authority is required"
        );
      return withOperationalScope(scope, () => withOperationalAction(permission, () => mutate(tx)));
    },
    options ?? { isolationLevel: "read committed" }
  );
}
export function operationalUnitPredicate(column: SQLWrapper): SQL {
  const scope = currentOperationalScope();
  return scope ? orgUnitScopePredicate(scope, sql`${column}`) : sql`false`;
}
export function operationalEmployeePredicate(
  id: SQLWrapper = employees.id,
  unit: SQLWrapper = employees.orgUnitId
): SQL {
  const ordinary = currentOperationalScope();
  const action = currentOperationalAction();
  const scope =
    ordinary && action && specialistForPermission(action) === "recruiter"
      ? actionScope(ordinary, action)
      : ordinary;
  return scope ? employeeScopePredicate(scope, sql`${id}`, sql`${unit}`) : sql`false`;
}
/** RAR assignment is record-specific; never expands the actor's unit grants. */
export function operationalRarPredicate(
  id: SQLWrapper = rars.id,
  unit: SQLWrapper = rars.orgUnitId,
  manager: SQLWrapper = rars.hiringManagerEmployeeId
): SQL {
  const ordinary = currentOperationalScope();
  if (!ordinary) return sql`false`;
  const action = currentOperationalAction() ?? "manage:rar";
  const scope = actionScope(ordinary, action);
  // A direct recruiter appointment is not a hiring-manager decision assignment.
  const includeRecruiter = action !== "manage:review-decisions" && action !== "manage:people";
  // Legacy unassigned managers are NULL. Authority is a total boolean, also
  // when callers negate it to require scope over EVERY affected application.
  return sql`coalesce(${rarScopePredicate(scope, { id: sql`${id}`, orgUnitId: sql`${unit}`, hiringManagerEmployeeId: sql`${manager}` }, includeRecruiter)}, false)`;
}
export function operationalApplicationPredicate(id: SQLWrapper = rarApplicants.id): SQL {
  if (id === rarApplicants.id) return operationalApplicationRarPredicate();
  return sql`exists (select 1 from rar_applicants osa join rars osr on osr.id = osa."rarId" where osa.id = ${id} and ${operationalRarPredicate(sql`osr.id`, sql`osr."orgUnitId"`, sql`osr."hiringManagerEmployeeId"`)})`;
}
export function operationalApplicationRarPredicate(rarId: SQLWrapper = rarApplicants.rarId): SQL {
  return sql`exists (select 1 from rars osr where osr.id = ${rarId} and ${operationalRarPredicate(sql`osr.id`, sql`osr."orgUnitId"`, sql`osr."hiringManagerEmployeeId"`)})`;
}
/** Historical invalid self-membership never grants private panel participation.
 * Only the explicit employee link counts; coincident numeric IDs do not. */
export function operationalPanelIdentityPredicate(
  id: SQLWrapper,
  employeeId = currentOperationalScope()?.actorEmployeeId ?? 0
): SQL {
  return sql`not exists (select 1 from interviews ospi join rar_applicants ospa on ospa.id = ospi."rarApplicantId" join applicants ospp on ospp.id = ospa."applicantId" where ospi.id = ${id} and ospp."employeeId" = ${employeeId})`;
}
export function operationalInterviewPredicate(
  id: SQLWrapper = interviews.id,
  allowPanel = false
): SQL {
  const scope = currentOperationalScope();
  if (!scope) return sql`false`;
  const managed = sql`exists (select 1 from interviews osi join rar_applicants osa on osa.id = osi."rarApplicantId" join rars osr on osr.id = osa."rarId" where osi.id = ${id} and ${operationalRarPredicate(sql`osr.id`, sql`osr."orgUnitId"`, sql`osr."hiringManagerEmployeeId"`)})`;
  // Invalid self-membership grants no panel-derived authority. Independent
  // RAR-management authority remains separate from private panel participation.
  return allowPanel
    ? or(
        managed,
        and(
          operationalPanelIdentityPredicate(id),
          sql`exists (select 1 from interview_panel_members osp where osp."interviewId" = ${id} and osp."employeeId" = ${scope.actorEmployeeId})`
        )
      )!
    : managed;
}
/** Applicant identities are global; applications/counts remain scoped. A write must
 * cover EVERY affected application, not just one department's projection. */
export function operationalProfilePredicate(
  id: SQLWrapper = applicantProfiles.id,
  write = false
): SQL {
  const scope = currentOperationalScope();
  if (!scope) return sql`false`;
  if (scope.isAdministrator || !write) return sql`true`;
  return sql`not exists (select 1 from rar_applicants osa join rars osr on osr.id = osa."rarId" where osa."applicantId" = ${id} and not (${operationalRarPredicate(sql`osr.id`, sql`osr."orgUnitId"`, sql`osr."hiringManagerEmployeeId"`)}))`;
}
export function operationalTeamPredicate(
  id: SQLWrapper = teams.id,
  unit: SQLWrapper = teams.orgUnitId
): SQL {
  const scope = currentOperationalScope();
  if (!scope) return sql`false`;
  if (scope.isAdministrator) return sql`true`;
  const reportIds = scope.employeeIds.filter((value) => value !== scope.actorEmployeeId);
  return or(
    operationalUnitPredicate(unit),
    sql`exists (select 1 from employees ost where ost."teamId" = ${id} and ost.disabled = false and ${ids(sql`ost.id`, reportIds)})`
  )!;
}
