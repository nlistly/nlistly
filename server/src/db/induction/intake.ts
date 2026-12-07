import { and, count, eq, sql } from "drizzle-orm";
import type { InductionManualInput } from "@nlistly/shared";
import * as s from "../schema.js";
import {
  audit,
  disciplineFor,
  fail,
  personName,
  rejectOtherOpen,
  type Reader,
  type Tx,
} from "./common.js";
import { addAssignments, catalogue, match } from "./catalogue.js";
import { detail, paging, search } from "./read.js";
import { inductionEmployeePredicate, type InductionOperator } from "./scope.js";
import { recordInductionCreation } from "./creationNotifications.js";
const i = s.inductions;
export async function manualOptions(
  db: Reader,
  op: InductionOperator,
  q: { q?: string; limit?: number; offset?: number }
) {
  const page = paging(q);
  const where = and(
    inductionEmployeePredicate(op),
    search(sql`concat(${s.employees.firstName},' ',${s.employees.lastName})`, q.q)
  );
  const rows = await db
    .select({
      id: s.employees.id,
      first: s.employees.firstName,
      last: s.employees.lastName,
      orgUnit: { id: s.orgUnits.id, name: s.orgUnits.name },
      role: { id: s.roles.id, name: s.roles.name },
      team: { id: s.teams.id, name: s.teams.name },
    })
    .from(s.employees)
    .innerJoin(s.orgUnits, eq(s.employees.orgUnitId, s.orgUnits.id))
    .leftJoin(s.roles, eq(s.employees.roleId, s.roles.id))
    .leftJoin(s.teams, eq(s.employees.teamId, s.teams.id))
    .where(where)
    .orderBy(s.employees.lastName, s.employees.firstName, s.employees.id)
    .limit(page.limit)
    .offset(page.offset);
  const [{ total }] = await db.select({ total: count() }).from(s.employees).where(where);
  return {
    items: rows.map(({ first, last, ...row }) => ({ ...row, name: personName(first, last) })),
    total,
  };
}
export async function cohortRow(db: Reader, id: number) {
  const [row] = await db.select().from(s.inductionCohorts).where(eq(s.inductionCohorts.id, id));
  if (!row) fail(404, "induction_cohort_not_found");
  return row;
}
async function create(tx: Tx, username: string, values: typeof i.$inferInsert) {
  const [run] = await tx
    .insert(i)
    .values(values)
    .onConflictDoNothing({ target: i.sourceApplicationId })
    .returning();
  if (!run) return null;
  await addAssignments(
    tx,
    run.id,
    run.createdByEmployeeId,
    match(await catalogue(tx), { ...run, disciplineId: await disciplineFor(tx, run.roleId) })
  );
  await audit(tx, username, run.createdByEmployeeId, run.id, "created", {
    source: run.sourceApplicationId === null ? "manual" : "recruitment",
    plan: {
      orgUnitId: run.orgUnitId,
      roleId: run.roleId,
      teamId: run.teamId,
      cohortId: run.cohortId,
    },
    plannedEmploymentStartDate: run.plannedEmploymentStartDate,
  });
  await recordInductionCreation(tx, run.id);
  return run;
}
export async function manual(
  tx: Tx,
  op: InductionOperator,
  username: string,
  input: InductionManualInput
) {
  const [employee] = await tx
    .select()
    .from(s.employees)
    .where(and(eq(s.employees.id, input.employeeId), inductionEmployeePredicate(op)));
  if (!employee) fail(404, "induction_employee_not_found");
  const run = await createManualStarter(tx, username, op.employeeId, employee, input);
  return detail(tx, op, run.id);
}

/** Ordinary new-starter intake after the calling workflow has authorised its
 * specific active employee. Does not confer an induction read or edit grant. */
export async function createManualStarter(
  tx: Tx,
  username: string,
  actorId: number,
  employee: Pick<typeof s.employees.$inferSelect, "id" | "orgUnitId" | "roleId" | "teamId">,
  input: Pick<InductionManualInput, "cohortId" | "plannedEmploymentStartDate">
) {
  await cohortRow(tx, input.cohortId);
  await rejectOtherOpen(tx, employee.id);
  const { id, orgUnitId, roleId, teamId } = employee;
  const run = await create(tx, username, {
    sourceEmployeeId: id,
    orgUnitId,
    roleId,
    teamId,
    cohortId: input.cohortId,
    plannedEmploymentStartDate: input.plannedEmploymentStartDate ?? null,
    createdByEmployeeId: actorId,
  });
  return run!;
}
export async function createFromAcceptedOffer(
  tx: Tx,
  applicationId: number,
  actorId: number,
  username: string,
  plannedEmploymentStartDate: string
) {
  const [row] = await tx
    .select({
      orgUnitId: s.rars.orgUnitId,
      roleId: s.rars.roleId,
    })
    .from(s.rarApplicants)
    .innerJoin(s.rars, eq(s.rarApplicants.rarId, s.rars.id))
    .where(eq(s.rarApplicants.id, applicationId));
  if (!row) fail(404, "induction_application_not_found");
  await create(tx, username, {
    ...row,
    sourceApplicationId: applicationId,
    plannedEmploymentStartDate,
    createdByEmployeeId: actorId,
  });
}
