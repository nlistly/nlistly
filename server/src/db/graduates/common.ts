import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import type { Tx } from "../induction/common.js";
import { currentOperationalScope } from "../scope/operationalScopeContext.js";
import { actionScope } from "../scope/actionScope.js";
import { orgUnitScopePredicate } from "../organisation/organisation.js";
import type { SQLWrapper } from "drizzle-orm";
import type { OrgScopeSnapshot } from "@nlistly/shared";
import * as s from "../schema.js";

export function fail(status: 400 | 403 | 404 | 409, code: string, message: string): never {
  throw new CapabilityError(status, code, message);
}
const g = s.graduates;

export function graduateDepartment(
  column: SQLWrapper = g.programmeOrgUnitId,
  scope: OrgScopeSnapshot | undefined = currentOperationalScope()
) {
  return scope
    ? orgUnitScopePredicate(actionScope(scope, "manage:graduates"), sql`${column}`)
    : sql`false`;
}

export async function graduateAudit(
  tx: Tx,
  username: string,
  actor: number,
  entityId: number,
  action: string,
  details: Record<string, unknown>,
  entityType = "graduate"
) {
  await tx.insert(s.auditEvents).values({
    entityType,
    entityId,
    action,
    details,
    changedBy: username,
    changedByEmployeeId: actor,
  });
}

// The common organisation writer serializes admission and identity changes.
// Resolve application programmes through the profile link, not matching names.
export async function requireNoOtherProgramme(tx: Tx, employeeId: number, graduateId?: number) {
  const [existing] = await tx
    .select({ id: g.id })
    .from(g)
    .where(
      and(
        isNull(g.placedAt),
        isNull(g.withdrawnAt),
        graduateId === undefined ? undefined : ne(g.id, graduateId),
        or(
          eq(g.sourceEmployeeId, employeeId),
          eq(g.workforceEmployeeId, employeeId),
          graduateId === undefined
            ? sql`exists (select 1 from ${s.rarApplicants} a join ${s.applicantProfiles} p on p.id = a."applicantId"
        where a.id = ${g.sourceApplicationId} and p."employeeId" = ${employeeId})`
            : undefined
        )
      )
    )
    .limit(1);
  if (existing)
    fail(
      409,
      "graduate_already_enrolled",
      graduateId === undefined
        ? "This employee already has an open graduate programme."
        : "This employee already has another open graduate programme. Withdraw the duplicate enrolment that has not started before continuing."
    );
}
