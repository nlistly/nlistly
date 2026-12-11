import { and, desc, eq, getTableColumns, isNull, ne, or, sql, type SQLWrapper } from "drizzle-orm";
import type { GraduateInductionCohortAssignment } from "@nlistly/shared";
import { audit, linkedEmployee, type Tx } from "../induction/common.js";
import { createManualStarter } from "../induction/intake.js";
import { dates } from "../induction/read.js";
import * as s from "../schema.js";
import { fail, graduateAudit, graduateDepartment } from "./common.js";

const i = s.inductions;
const g = s.graduates;
const assignmentAction = "induction_cohort_assigned";

// Keep the purpose-bound write one-time even if induction staff later clear
// the cohort or cancel a manually created run. Nest the outer ID so Drizzle
// retains its qualification in a single-table SELECT projection.
export const graduateCohortAssignmentRecorded = (id: SQLWrapper) =>
  sql<boolean>`exists (select 1 from ${s.auditEvents}
    where ${s.auditEvents.entityType} = 'graduate'
      and ${s.auditEvents.entityId} = ${sql`${id}`}
      and ${s.auditEvents.action} = ${assignmentAction})`;

// Used by the workspace's lateral projection and the locked write lookup.
export function graduateInductionMatch(applicationId: SQLWrapper, employeeId: SQLWrapper) {
  return and(
    ne(i.lifecycle, "cancelled"),
    or(
      eq(i.sourceApplicationId, applicationId),
      eq(i.sourceEmployeeId, employeeId),
      eq(linkedEmployee(sql`${i.sourceApplicationId}`), employeeId)
    )
  );
}

export const graduateInductionOrder = () =>
  [desc(eq(i.lifecycle, "open")), desc(i.createdAt), desc(i.id)] as const;

export function inductionCohortAssignment(
  graduate: { withdrawnAt: Date | null; sourceApplicationId: number | null },
  run: { lifecycle: "open" | "completed"; assigned: boolean } | null,
  activeEmployee: boolean,
  assignmentRecorded: boolean
): GraduateInductionCohortAssignment {
  if (run?.assigned) return "assigned";
  if (graduate.withdrawnAt !== null) return "withdrawn";
  if (run?.lifecycle === "completed") return "closed";
  if (assignmentRecorded) return "previously-assigned";
  if (run) return "available";
  if (graduate.sourceApplicationId !== null) return "recruitment-unavailable";
  return activeEmployee ? "available" : "inactive-employee";
}

/** Only called after the graduate transaction has checked current authority and
 * acquired the organisation writer lock shared by induction/intake/link writers. */
export async function assignGraduateInductionCohort(
  tx: Tx,
  username: string,
  actor: number,
  id: number,
  cohortId: number
) {
  const [graduate] = await tx
    .select({ ...getTableColumns(g), assignmentRecorded: graduateCohortAssignmentRecorded(g.id) })
    .from(g)
    .where(and(eq(g.id, id), graduateDepartment()))
    .for("update");
  if (!graduate) fail(404, "graduate_not_found", "Graduate not found.");
  if (graduate.withdrawnAt !== null)
    fail(409, "graduate_withdrawn", "A withdrawn graduate cannot enroll into induction.");

  // Pinned programme scope authorizes this one action on the matching source run.
  // It does not grant access to the induction workspace or to other starters.
  const [run] = await tx
    .select()
    .from(i)
    .where(
      graduateInductionMatch(
        sql`${graduate.sourceApplicationId}`,
        sql`${graduate.sourceEmployeeId}`
      )
    )
    .orderBy(...graduateInductionOrder())
    .limit(1)
    .for("update");
  if (run) {
    if (run.lifecycle !== "open")
      fail(409, "graduate_induction_closed", "The existing induction is closed.");
    if (run.cohortId === cohortId) return id;
    if (run.cohortId !== null)
      fail(409, "graduate_induction_cohort_assigned", "An induction cohort is already assigned.");
  }

  if (graduate.assignmentRecorded)
    fail(
      409,
      "graduate_induction_cohort_previously_assigned",
      "A cohort has already been set through Graduate Workspace."
    );

  if (!run && graduate.sourceApplicationId !== null)
    fail(
      409,
      "graduate_induction_unavailable",
      "There is no eligible induction for this recruitment application."
    );

  const [cohort] = await tx
    .select()
    .from(s.inductionCohorts)
    .where(eq(s.inductionCohorts.id, cohortId))
    .for("share");
  if (!cohort)
    fail(
      404,
      "induction_cohort_not_found",
      "The selected induction cohort is no longer available."
    );

  if (run) {
    const [updated] = await tx
      .update(i)
      .set({ cohortId, revision: run.revision + 1 })
      .where(
        and(
          eq(i.id, run.id),
          eq(i.lifecycle, "open"),
          isNull(i.cohortId),
          eq(i.revision, run.revision)
        )
      )
      .returning();
    if (!updated)
      fail(409, "graduate_induction_changed", "The induction changed. Reload and try again.");
    await audit(tx, username, actor, run.id, "cohort_changed", {
      before: { cohortId: null, dates: dates(run, null) },
      after: { cohortId, dates: dates(updated, cohort.plannedInductionStartDate) },
    });
  } else {
    const [employee] = await tx
      .select()
      .from(s.employees)
      .where(and(eq(s.employees.id, graduate.sourceEmployeeId!), eq(s.employees.disabled, false)))
      .for("update");
    if (!employee)
      fail(
        409,
        "graduate_induction_inactive_employee",
        "An active employee is required to start a new induction."
      );
    await createManualStarter(tx, username, actor, employee, { cohortId });
  }
  await graduateAudit(tx, username, actor, id, assignmentAction, { cohortId });
  return id;
}
