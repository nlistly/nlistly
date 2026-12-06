import { and, eq, inArray, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { hasPermission, type OrgScopeSnapshot, type SecurityRole } from "@nlistly/shared";
import type { SnapshotDatabase } from "../readSnapshot.js";
import { employees, inductions, inductionTasks, rarApplicants, rars } from "../schema.js";
import {
  loadOrganisationScope,
  orgUnitScopePredicate,
  employeeScopePredicate,
} from "../organisation/organisation.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";

export type InductionOperator = { employeeId: number; role: SecurityRole; scope: OrgScopeSnapshot };
export type Connection = Pick<SnapshotDatabase, "select" | "update" | "insert" | "delete">;
export async function loadInductionOperator(
  connection: Connection,
  employeeId: number
): Promise<InductionOperator | null> {
  const [row] = await connection
    .select({
      namecode: employees.namecode,
      role: employees.securityRole,
      disabled: employees.disabled,
    })
    .from(employees)
    .where(eq(employees.id, employeeId));
  const role = row?.role as SecurityRole | null | undefined;
  if (!row?.namecode || row.disabled || !role || !hasPermission(role, "manage:induction"))
    return null;
  try {
    const scope = await loadOrganisationScope(connection, row.namecode);
    return scope.actorEmployeeId === employeeId ? { employeeId, role, scope } : null;
  } catch (error) {
    if (error instanceof CapabilityError && error.status === 403) return null;
    throw error;
  }
}
export function inductionScopePredicate(operator: InductionOperator | null): SQL {
  if (!operator || !hasPermission(operator.role, "manage:induction")) return sql`false`;
  const unit = orgUnitScopePredicate(operator.scope, sql`${inductions.orgUnitId}`);
  if (operator.role !== "manager" || !operator.scope.employeeIds.length) return unit;
  return sql`coalesce(${or(unit, inArray(sql<number>`${inductions.sourceEmployeeId}`, operator.scope.employeeIds), sql`exists (select 1 from ${rarApplicants} join ${rars} on ${rarApplicants.rarId} = ${rars.id} where ${rarApplicants.id} = ${inductions.sourceApplicationId} and ${inArray(rars.hiringManagerEmployeeId, operator.scope.employeeIds)})`)}, false)`;
}
export function inductionEmployeePredicate(operator: InductionOperator): SQL {
  return and(
    eq(employees.disabled, false),
    operator.role === "induction"
      ? orgUnitScopePredicate(operator.scope, employees.orgUnitId)
      : employeeScopePredicate(operator.scope)
  )!;
}
export function inductionOutstandingPredicate(
  id: SQLWrapper = inductions.id,
  lifecycle: SQLWrapper = inductions.lifecycle
): SQL {
  return sql`${lifecycle} = 'open' and exists (select 1 from ${inductionTasks} where ${inductionTasks.inductionId} = ${id} and ${inductionTasks.state} = 'pending' and not ${inductionTasks.superseded})`;
}
