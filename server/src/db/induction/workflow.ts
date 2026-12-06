import { createHmac, randomBytes } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  INDUCTION_PHASES,
  type InductionDatesInput,
  type InductionCohortInput,
  type InductionPhaseInput,
  type InductionPlacementInput,
  type InductionPlacementPreview,
  type InductionReopenPreview,
  type InductionTaskInput,
} from "@nlistly/shared";
import * as s from "../schema.js";
import { orgUnitScopePredicate } from "../organisation/organisation.js";
import {
  audit,
  disciplineFor,
  fail,
  linkedEmployee,
  rejectOtherOpen,
  type Reader,
  type Run,
  type Tx,
} from "./common.js";
import { cohortRow } from "./intake.js";
import { dates, detail, scopedRun, taskList } from "./read.js";
import { addAssignments, catalogue, match, pinnedApplicability } from "./catalogue.js";
import { inductionOutstandingPredicate, type InductionOperator } from "./scope.js";
const i = s.inductions;
const t = s.inductionTasks;
const localSecret = randomBytes(32);
const token = (op: InductionOperator, run: Run, kind: string, context: unknown) =>
  createHmac("sha256", process.env.SESSION_SECRET ?? localSecret)
    .update(JSON.stringify([kind, op.employeeId, run.id, run.revision, context]))
    .digest("hex");
const isManager = (op: InductionOperator) => op.role === "manager" || op.role === "admin";
const needReason = (reason?: string) => {
  if (!reason?.trim()) fail(400, "induction_reason_required");
  return reason;
};
export function requireOpen(run: Run, expected?: number) {
  if (run.lifecycle !== "open") fail(409, "induction_closed");
  if (expected !== undefined && run.revision !== expected) fail(409, "stale_revision");
  return run;
}
async function cohortDate(conn: Reader, id: number | null) {
  return id === null ? null : (await cohortRow(conn, id)).plannedInductionStartDate;
}
async function pending(conn: Reader, id: number) {
  const [row] = await conn
    .select({ id: i.id })
    .from(i)
    .where(and(eq(i.id, id), inductionOutstandingPredicate()));
  return !!row;
}
async function save(
  tx: Tx,
  op: InductionOperator,
  username: string,
  run: Run,
  values: Partial<typeof i.$inferInsert>,
  action: string,
  event: Record<string, unknown>,
  pendingBefore = false
) {
  const invalidate =
    values.lifecycle === "completed" ||
    values.lifecycle === "cancelled" ||
    (pendingBefore && !(await pending(tx, run.id)));
  await tx
    .update(i)
    .set({
      ...values,
      revision: run.revision + 1,
      workRevision: run.workRevision + Number(invalidate),
    })
    .where(eq(i.id, run.id));
  await audit(tx, username, op.employeeId, run.id, action, event);
  return detail(tx, op, run.id);
}
export async function updateDates(
  tx: Tx,
  op: InductionOperator,
  username: string,
  id: number,
  { expectedRevision, ...input }: InductionDatesInput
) {
  const run = requireOpen(await scopedRun(tx, op, id), expectedRevision);
  const values = {
    plannedEmploymentStartDate:
      input.plannedEmploymentStartDate === undefined
        ? run.plannedEmploymentStartDate
        : input.plannedEmploymentStartDate,
  };
  const date = await cohortDate(tx, run.cohortId);
  return save(tx, op, username, run, values, "dates_changed", {
    before: dates(run, date),
    after: dates({ ...run, ...values }, date),
  });
}
export async function updateCohort(
  tx: Tx,
  op: InductionOperator,
  username: string,
  id: number,
  input: InductionCohortInput
) {
  const run = requireOpen(await scopedRun(tx, op, id), input.expectedRevision);
  const before = dates(run, await cohortDate(tx, run.cohortId));
  const targetDate = await cohortDate(tx, input.cohortId);
  const values = {
    cohortId: input.cohortId,
  };
  return save(tx, op, username, run, values, "cohort_changed", {
    before: { cohortId: run.cohortId, dates: before },
    after: { cohortId: values.cohortId, dates: dates({ ...run, ...values }, targetDate) },
  });
}
export async function placementOptions(conn: Reader, op: InductionOperator, id: number) {
  const run = await scopedRun(conn, op, id);
  const unitScope = orgUnitScopePredicate(op.scope, s.orgUnits.id);
  const orgUnits = await conn
    .select({ id: s.orgUnits.id, name: s.orgUnits.name })
    .from(s.orgUnits)
    .where(
      isManager(op)
        ? sql`(${unitScope} or ${s.orgUnits.id} = ${run.orgUnitId})`
        : eq(s.orgUnits.id, run.orgUnitId)
    )
    .orderBy(s.orgUnits.name, s.orgUnits.id);
  const roles = await conn
    .select({ id: s.roles.id, name: s.roles.name })
    .from(s.roles)
    .where(isManager(op) ? undefined : sql`${s.roles.id} = ${run.roleId}`)
    .orderBy(s.roles.name, s.roles.id);
  const teams = await conn
    .select({ id: s.teams.id, name: s.teams.name, orgUnitId: s.teams.orgUnitId })
    .from(s.teams)
    .where(
      inArray(
        s.teams.orgUnitId,
        orgUnits.map((u) => u.id)
      )
    )
    .orderBy(s.teams.name, s.teams.id);
  return { orgUnits, roles, teams };
}
async function placementDelta(
  conn: Reader,
  op: InductionOperator,
  run: Run,
  input: InductionPlacementInput
) {
  const placement = {
    orgUnitId: input.orgUnitId,
    roleId: input.roleId,
    teamId: input.teamId,
    ...(input.plannedEmploymentStartDate !== undefined
      ? { plannedEmploymentStartDate: input.plannedEmploymentStartDate }
      : {}),
  };
  const transferring = run.orgUnitId !== placement.orgUnitId;
  if ((transferring || run.roleId !== placement.roleId) && !isManager(op))
    fail(403, "induction_transfer_denied");
  if (transferring) {
    const [unit] = await conn
      .select({ id: s.orgUnits.id })
      .from(s.orgUnits)
      .where(
        and(eq(s.orgUnits.id, placement.orgUnitId), orgUnitScopePredicate(op.scope, s.orgUnits.id))
      );
    if (!unit) fail(404, "induction_department_not_found");
  }
  if (placement.teamId !== null) {
    const [team] = await conn
      .select({ id: s.teams.id })
      .from(s.teams)
      .where(and(eq(s.teams.id, placement.teamId), eq(s.teams.orgUnitId, placement.orgUnitId)));
    if (!team) fail(400, "induction_invalid_team");
  }
  const disciplineId =
    run.roleId === placement.roleId
      ? run.disciplineId
      : await disciplineFor(conn, placement.roleId);
  const nextPlan = { ...placement, disciplineId };
  const matching = match(await catalogue(conn), nextPlan);
  const tasks = await taskList(conn, run.id);
  const assigned = new Set(tasks.map((row) => row.templateId));
  // Catalogue edits affect discovery, not the applicability of pinned assignments.
  const applicable = await pinnedApplicability(conn, run.id);
  const add = matching.filter((row) => !assigned.has(row.templateId));
  const restore = tasks.filter((row) => row.superseded && applicable(row.id, nextPlan));
  const supersede = tasks.filter(
    (row) =>
      !row.superseded &&
      row.state === "pending" &&
      applicable(row.id, run) &&
      !applicable(row.id, nextPlan)
  );
  const review = { placement, add, restore, supersede };
  return {
    disciplineId,
    review,
    previewToken: token(op, run, "placement", { disciplineId, review }),
  };
}
export async function previewPlacement(
  conn: Reader,
  op: InductionOperator,
  id: number,
  input: InductionPlacementInput
): Promise<InductionPlacementPreview> {
  const run = requireOpen(await scopedRun(conn, op, id));
  const preview = await placementDelta(conn, op, run, input);
  return { ...preview.review, previewToken: preview.previewToken };
}
export async function confirmPlacement(
  tx: Tx,
  op: InductionOperator,
  username: string,
  id: number,
  input: InductionPlacementInput,
  previewToken: string
) {
  const run = requireOpen(await scopedRun(tx, op, id));
  const {
    review,
    disciplineId,
    previewToken: currentToken,
  } = await placementDelta(tx, op, run, input);
  if (previewToken !== currentToken) fail(409, "stale_preview");
  const hadWork = await pending(tx, id);
  await addAssignments(tx, id, op.employeeId, review.add);
  for (const [assignments, superseded] of [
    [review.restore, false],
    [review.supersede, true],
  ] as const) {
    if (assignments.length)
      await tx
        .update(t)
        .set({ superseded, changedAt: new Date(), changedByEmployeeId: op.employeeId })
        .where(
          and(
            eq(t.inductionId, id),
            inArray(
              t.id,
              assignments.map((row) => row.id)
            )
          )
        );
  }
  const placementDateChanged = review.placement.plannedEmploymentStartDate !== undefined;
  const values = { ...review.placement, disciplineId };
  return save(
    tx,
    op,
    username,
    run,
    review.placement,
    "planning_changed",
    {
      before: {
        orgUnitId: run.orgUnitId,
        roleId: run.roleId,
        teamId: run.teamId,
        disciplineId: run.disciplineId,
        ...(placementDateChanged
          ? { plannedEmploymentStartDate: run.plannedEmploymentStartDate }
          : {}),
      },
      after: values,
      add: review.add,
      restored: review.restore.map((task) => task.id),
      superseded: review.supersede.map((task) => task.id),
    },
    hadWork
  );
}
export async function movePhase(
  tx: Tx,
  op: InductionOperator,
  username: string,
  id: number,
  input: InductionPhaseInput
) {
  const run = requireOpen(await scopedRun(tx, op, id), input.expectedRevision);
  const delta = INDUCTION_PHASES.indexOf(input.to) - INDUCTION_PHASES.indexOf(run.activePhase);
  if (delta === 0 || delta > 1) fail(409, "induction_invalid_phase_transition");
  const reason = delta < 0 ? needReason(input.reason) : null;
  return save(tx, op, username, run, { activePhase: input.to }, "phase_changed", {
    before: run.activePhase,
    after: input.to,
    reason,
  });
}
export async function updateTask(
  tx: Tx,
  op: InductionOperator,
  username: string,
  id: number,
  taskId: number,
  input: InductionTaskInput
) {
  const run = requireOpen(await scopedRun(tx, op, id), input.expectedRevision);
  const [task] = await tx
    .select()
    .from(t)
    .where(and(eq(t.id, taskId), eq(t.inductionId, id), eq(t.superseded, false)));
  if (!task) fail(404, "induction_task_not_found");
  const reason = input.state === "not_applicable" ? needReason(input.reason) : null;
  if (input.state === task.state && reason === task.reason) return detail(tx, op, id);
  const hadWork = await pending(tx, id);
  const values = { state: input.state, reason };
  await tx
    .update(t)
    .set({ ...values, changedAt: new Date(), changedByEmployeeId: op.employeeId })
    .where(eq(t.id, taskId));
  return save(
    tx,
    op,
    username,
    run,
    {},
    "task_changed",
    { taskId, before: { state: task.state, reason: task.reason }, after: values },
    hadWork
  );
}
export async function close(
  tx: Tx,
  op: InductionOperator,
  username: string,
  id: number,
  expected: number,
  lifecycle: "completed" | "cancelled",
  reason?: string
) {
  const run = requireOpen(await scopedRun(tx, op, id), expected);
  let closeReason: string | null = null;
  if (lifecycle === "completed") {
    const additions = await addAssignments(tx, id, op.employeeId, match(await catalogue(tx), run));
    if (additions.length)
      await audit(tx, username, op.employeeId, id, "tasks_added", { added: additions });
    const current = await detail(tx, op, id);
    if (current.capabilities.completionBlockers.length)
      fail(409, "induction_completion_blocked", current.capabilities.completionBlockers.join(", "));
    if (current.capabilities.requiresEmptyChecklistReason) closeReason = needReason(reason);
  } else closeReason = needReason(reason);
  const current = dates(run, await cohortDate(tx, run.cohortId));
  const closedAt = new Date();
  return save(
    tx,
    op,
    username,
    run,
    {
      lifecycle,
      closedAt,
      closedByEmployeeId: op.employeeId,
      closeReason,
    },
    lifecycle,
    {
      dates: current,
      phase: run.activePhase,
      orgUnitId: run.orgUnitId,
      teamId: run.teamId,
      roleId: run.roleId,
      cohortId: run.cohortId,
      reason: closeReason,
      closedAt: closedAt.toISOString(),
    }
  );
}
async function reopenReview(tx: Tx, op: InductionOperator, id: number) {
  if (!isManager(op)) fail(403, "induction_reopen_denied");
  const run = await scopedRun(tx, op, id);
  if (run.lifecycle === "open") fail(409, "induction_already_open");
  let employeeId = run.sourceEmployeeId;
  if (run.sourceApplicationId !== null) {
    const [row] = await tx
      .select({
        linked: sql<number | null>`${linkedEmployee(run.sourceApplicationId)}`.mapWith(
          (value: unknown) => (value == null ? null : Number(value))
        ),
      })
      .from(i)
      .where(eq(i.id, id));
    employeeId = row.linked;
  }
  if (employeeId !== null) await rejectOtherOpen(tx, employeeId, id);
  const assigned = new Set((await taskList(tx, id)).map((task) => task.templateId));
  const add = match(await catalogue(tx), run).filter((task) => !assigned.has(task.templateId));
  const currentDates = dates(run, await cohortDate(tx, run.cohortId));
  const preview: InductionReopenPreview = {
    add,
    dates: currentDates,
    previewToken: token(op, run, "reopen", { add, dates: currentDates, employeeId }),
  };
  return { run, preview };
}
export async function previewReopen(tx: Tx, op: InductionOperator, id: number) {
  return (await reopenReview(tx, op, id)).preview;
}
export async function confirmReopen(
  tx: Tx,
  op: InductionOperator,
  username: string,
  id: number,
  previewToken: string,
  reason: string
) {
  const { run, preview } = await reopenReview(tx, op, id);
  if (previewToken !== preview.previewToken) fail(409, "stale_preview");
  await addAssignments(tx, id, op.employeeId, preview.add);
  return save(
    tx,
    op,
    username,
    run,
    {
      lifecycle: "open",
      closedAt: null,
      closedByEmployeeId: null,
      closeReason: null,
    },
    "reopened",
    { reason: needReason(reason), before: run.lifecycle, dates: preview.dates, added: preview.add }
  );
}
