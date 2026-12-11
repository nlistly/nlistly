import { and, eq, sql } from "drizzle-orm";
import { hasAccessPermission, type Permission, type SecurityRole } from "@nlistly/shared";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import type { db } from "../index.js";
import { currentOperationalScope, operationalTransaction } from "../scope/operationalScope.js";
import { loadOrganisationScope } from "../organisation/organisation.js";
import {
  auditEvents,
  employees,
  inductions,
  rarApplicants,
  applicantProfiles,
  roles,
  competencies,
} from "../schema.js";
import { actionScope } from "../scope/actionScope.js";
import type { InductionOperator } from "./scope.js";

export type Database = typeof db;
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type Reader = Database | Tx;
export type Run = typeof inductions.$inferSelect & { disciplineId: number | null };
export function fail(
  status: ConstructorParameters<typeof CapabilityError>[0],
  code: string,
  message = code.replaceAll("_", " ")
): never {
  throw new CapabilityError(status, code, message);
}
export async function actor(
  connection: Reader,
  username: string,
  admin = false
): Promise<InductionOperator> {
  const scope = currentOperationalScope() ?? (await loadOrganisationScope(connection, username));
  const [row] = await connection
    .select({
      role: employees.securityRole,
      disabled: employees.disabled,
      namecode: employees.namecode,
    })
    .from(employees)
    .where(eq(employees.id, scope.actorEmployeeId));
  const role = row?.role as SecurityRole | null | undefined;
  const permission: Permission = admin ? "manage:settings" : "manage:induction";
  if (
    !row ||
    row.namecode?.toLowerCase() !== username.toLowerCase() ||
    row.disabled ||
    !role ||
    !hasAccessPermission(role, permission, scope.specialistAssignments) ||
    (admin && role !== "admin")
  )
    fail(403, "induction_action_denied");
  return {
    employeeId: scope.actorEmployeeId,
    role,
    scope: actionScope(scope, permission),
    ordinaryScope: scope,
  };
}
// The shared organisation-control lock also precedes offer acceptance and profile linking.
// Every induction writer participates, so empty other-open checks and catalogue/closure
// interactions are serialized without relying on nonexistent PostgreSQL gap locks.
export const inWrite = <T>(
  db: Database,
  username: string,
  action: (tx: Tx, operator: InductionOperator) => Promise<T>,
  admin = false
) =>
  operationalTransaction(db, username, admin ? "manage:settings" : "manage:induction", async (tx) =>
    action(tx, await actor(tx, username, admin))
  );
export async function audit(
  tx: Tx,
  username: string,
  employeeId: number,
  entityId: number,
  action: string,
  details: Record<string, unknown> = {},
  entityType = "induction"
) {
  await tx.insert(auditEvents).values({
    entityType,
    entityId,
    action,
    changedBy: username,
    changedByEmployeeId: employeeId,
    details,
  });
}
export const linkedEmployee = (applicationId: number | ReturnType<typeof sql>) =>
  sql`(select p."employeeId" from ${rarApplicants} a join ${applicantProfiles} p on p.id = a."applicantId" where a.id = ${applicationId})`;
export async function rejectOtherOpen(tx: Tx, employeeId: number, excludeId?: number) {
  const [hit] = await tx
    .select({ id: inductions.id })
    .from(inductions)
    .where(
      and(
        eq(inductions.lifecycle, "open"),
        excludeId === undefined ? undefined : sql`${inductions.id} <> ${excludeId}`,
        sql`(${inductions.sourceEmployeeId} = ${employeeId} or ${linkedEmployee(sql`${inductions.sourceApplicationId}`)} = ${employeeId})`
      )
    )
    .limit(1);
  if (hit) fail(409, "employee_has_open_induction", "The employee already has an open induction.");
}
export async function disciplineFor(db: Reader, roleId: number | null) {
  if (roleId === null) return null;
  const [row] = await db
    .select({ id: competencies.disciplineId })
    .from(roles)
    .innerJoin(competencies, eq(roles.competencyId, competencies.id))
    .where(eq(roles.id, roleId));
  if (!row) fail(400, "induction_invalid_role");
  return row.id;
}
export const personName = (first: string, last: string) => `${first} ${last}`.trim();
