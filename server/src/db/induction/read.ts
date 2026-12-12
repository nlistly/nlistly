import { actionScope } from "../scope/actionScope.js";
import { hasAccessPermission } from "@nlistly/shared";
import { alias } from "drizzle-orm/pg-core";
import { and, isNotNull, count, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import {
  INDUCTION_PHASES,
  hasPermission,
  inductionPhaseLabels,
  type InductionCompletionBlocker,
  type InductionDates,
  type InductionDetail,
  type InductionHistoryAction,
  type InductionListQuery,
  type InductionSummary,
  type InductionTask,
} from "@nlistly/shared";
import * as s from "../schema.js";
import { rarScopePredicate } from "../organisation/organisation.js";
import { fail, personName, type Reader, type Run } from "./common.js";
import { inductionScopePredicate, type InductionOperator } from "./scope.js";
const i = s.inductions;
const cohort = s.inductionCohorts;
const t = s.inductionTasks;
export const ref = (id: number | null, name: string | null) =>
  id === null ? null : { id, name: name ?? `#${id}` };
export const paging = (query: { offset?: number; limit?: number }) => ({
  offset: query.offset ?? 0,
  limit: query.limit ?? 50,
});
export const search = (column: SQL, q?: string) =>
  q ? sql`strpos(lower(${column}), lower(${q})) > 0` : undefined;
export function dates(
  run: Pick<Run, "plannedEmploymentStartDate">,
  cohortDate: string | null
): InductionDates {
  return {
    plannedEmploymentStartDate: run.plannedEmploymentStartDate,
    plannedInductionStartDate: cohortDate,
    inductionDateSource: cohortDate ? "cohort" : "unset",
  };
}
const starterName = sql<string>`concat(coalesce(${s.employees.firstName},${s.applicantProfiles.firstName}), ' ', coalesce(${s.employees.lastName},${s.applicantProfiles.lastName}))`;
const visibility = (op: InductionOperator, q: InductionListQuery) =>
  and(
    inductionScopePredicate(op),
    search(starterName, q.q),
    q.lifecycle ? eq(i.lifecycle, q.lifecycle) : undefined,
    q.phase ? eq(i.activePhase, q.phase) : undefined,
    q.source
      ? isNotNull(q.source === "manual" ? i.sourceEmployeeId : i.sourceApplicationId)
      : undefined,
    q.orgUnitId ? eq(i.orgUnitId, q.orgUnitId) : undefined,
    q.teamId ? eq(i.teamId, q.teamId) : undefined,
    q.cohortId === null
      ? isNull(i.cohortId)
      : q.cohortId !== undefined
        ? eq(i.cohortId, q.cohortId)
        : undefined
  )!;
export async function scopedRun(db: Reader, op: InductionOperator, id: number) {
  const [row] = await db
    .select({ run: i, disciplineId: s.competencies.disciplineId })
    .from(i)
    .leftJoin(s.roles, eq(s.roles.id, i.roleId))
    .leftJoin(s.competencies, eq(s.competencies.id, s.roles.competencyId))
    .where(and(eq(i.id, id), inductionScopePredicate(op)));
  if (!row) fail(404, "induction_not_found");
  return { ...row.run, disciplineId: row.disciplineId };
}
const version = s.inductionTemplateVersions;
const category = s.inductionCategoryVersions;
const taskFields = {
  id: t.id,
  templateId: t.templateId,
  templateVersion: t.templateVersion,
  categoryId: t.categoryId,
  categoryVersion: t.categoryVersion,
  categoryName: category.name,
  categorySortOrder: category.sortOrder,
  phase: version.phase,
  title: version.title,
  description: version.description,
  state: t.state,
  superseded: t.superseded,
  reason: t.reason,
  changedAt: t.changedAt,
  employeeId: t.changedByEmployeeId,
  first: s.employees.firstName,
  last: s.employees.lastName,
};
export async function taskList(db: Reader, id: number): Promise<InductionTask[]> {
  const rows = await db
    .select(taskFields)
    .from(t)
    .innerJoin(
      version,
      and(eq(version.templateId, t.templateId), eq(version.version, t.templateVersion))
    )
    .innerJoin(
      category,
      and(eq(category.categoryId, t.categoryId), eq(category.version, t.categoryVersion))
    )
    .innerJoin(s.employees, eq(s.employees.id, t.changedByEmployeeId))
    .where(eq(t.inductionId, id))
    .orderBy(category.sortOrder, category.categoryId, category.version, t.id);
  return rows.map(({ employeeId, first, last, changedAt, ...fields }) => ({
    ...fields,
    changedAt: changedAt.toISOString(),
    changedBy: { id: employeeId, name: personName(first, last) },
  }));
}
const zero = () => ({ pending: 0, done: 0, notApplicable: 0 });
async function summaries(db: Reader, op: InductionOperator, where: SQL, q?: InductionListQuery) {
  const rars = alias(s.rars, "induction_source_rar");
  const ordinary = op.ordinaryScope ?? op.scope;
  const source = {
    id: rars.id,
    orgUnitId: rars.orgUnitId,
    hiringManagerEmployeeId: rars.hiringManagerEmployeeId,
  };
  const mayReadRar = hasAccessPermission(
    op.role,
    "manage:applicants",
    ordinary.specialistAssignments
  )
    ? rarScopePredicate(actionScope(ordinary, "manage:applicants"), source)
    : sql`false`;
  const mayLinkProfile = hasPermission(op.role, "manage:people")
    ? rarScopePredicate(ordinary, source, false)
    : sql`false`;
  const selection = db
    .select({
      run: i,
      cohortName: cohort.name,
      cohortDate: cohort.plannedInductionStartDate,
      unitName: s.orgUnits.name,
      roleName: s.roles.name,
      disciplineName: s.disciplines.name,
      teamName: s.teams.name,
      starterName,
      disciplineId: s.competencies.disciplineId,
      sourceProfileId: sql<
        number | null
      >`case when ${s.applicantProfiles.employeeId} is null and ${mayReadRar} and ${mayLinkProfile} then ${s.applicantProfiles.id} end`.mapWith(
        s.applicantProfiles.id
      ),
      sourceRarLink: sql<string | null>`case when ${mayReadRar} then ${rars.link} end`,
      sourceRar: sql<number | null>`case when ${mayReadRar} then ${rars.id} end`.mapWith(
        (value: unknown) => (value == null ? null : Number(value))
      ),
    })
    .from(i)
    .innerJoin(s.orgUnits, eq(i.orgUnitId, s.orgUnits.id))
    .leftJoin(cohort, eq(i.cohortId, cohort.id))
    .leftJoin(s.roles, eq(i.roleId, s.roles.id))
    .leftJoin(s.competencies, eq(s.roles.competencyId, s.competencies.id))
    .leftJoin(s.disciplines, eq(s.competencies.disciplineId, s.disciplines.id))
    .leftJoin(s.teams, eq(i.teamId, s.teams.id))
    .leftJoin(s.rarApplicants, eq(i.sourceApplicationId, s.rarApplicants.id))
    .leftJoin(s.applicantProfiles, eq(s.rarApplicants.applicantProfileId, s.applicantProfiles.id))
    .leftJoin(s.employees, eq(s.employees.id, i.sourceEmployeeId))
    .leftJoin(rars, eq(s.rarApplicants.rarId, rars.id))
    .where(where)
    .orderBy(i.id);
  const rows = await (q ? selection.limit(paging(q).limit).offset(paging(q).offset) : selection);
  const progressRows = rows.length
    ? await db
        .select({ id: t.inductionId, phase: version.phase, state: t.state, total: count() })
        .from(t)
        .innerJoin(
          version,
          and(eq(version.templateId, t.templateId), eq(version.version, t.templateVersion))
        )
        .where(
          and(
            eq(t.superseded, false),
            inArray(
              t.inductionId,
              rows.map(({ run }) => run.id)
            )
          )
        )
        .groupBy(t.inductionId, version.phase, t.state)
    : [];
  const byId = new Map<number, typeof progressRows>();
  for (const row of progressRows) {
    const group = byId.get(row.id);
    if (group) group.push(row);
    else byId.set(row.id, [row]);
  }
  return rows.map(
    ({
      run,
      cohortDate,
      cohortName,
      unitName,
      roleName,
      starterName,
      disciplineId,
      disciplineName,
      teamName,
      sourceRar,
      sourceRarLink,
      sourceProfileId,
    }): InductionSummary => {
      const phaseProgress = {
        "pre-induction": zero(),
        "in-induction": zero(),
        "post-induction": zero(),
      };
      const progress = zero();
      for (const { phase, state, total } of byId.get(run.id) ?? []) {
        const key = state === "not_applicable" ? "notApplicable" : state;
        phaseProgress[phase][key] += total;
        progress[key] += total;
      }
      return {
        id: run.id,
        revision: run.revision,
        starterName,
        source:
          run.sourceEmployeeId !== null
            ? { kind: "manual", employeeId: run.sourceEmployeeId! }
            : {
                kind: "recruitment",
                applicationId: run.sourceApplicationId!,
                ...(sourceRar ? { rarId: sourceRar } : {}),
                rarLink: sourceRarLink,
                ...(sourceRar && sourceProfileId && hasPermission(op.role, "manage:people")
                  ? { applicantProfileId: sourceProfileId }
                  : {}),
                recruitmentHref: sourceRar
                  ? `/hiring-decisions/${sourceRar}?applicantId=${run.sourceApplicationId}`
                  : null,
              },
        lifecycle: run.lifecycle,
        activePhase: run.activePhase,
        dates: dates(run, cohortDate),
        orgUnit: { id: run.orgUnitId, name: unitName },
        role: ref(run.roleId, roleName),
        discipline: ref(disciplineId, disciplineName),
        team: ref(run.teamId, teamName),
        cohort: ref(run.cohortId, cohortName),
        progress,
        phaseProgress,
      };
    }
  );
}
export async function list(db: Reader, op: InductionOperator, q: InductionListQuery) {
  const where = visibility(op, q);
  const items = await summaries(db, op, where, q);
  const [{ total }] = await db
    .select({ total: count() })
    .from(i)
    .leftJoin(s.employees, eq(s.employees.id, i.sourceEmployeeId))
    .leftJoin(s.rarApplicants, eq(s.rarApplicants.id, i.sourceApplicationId))
    .leftJoin(s.applicantProfiles, eq(s.applicantProfiles.id, s.rarApplicants.applicantProfileId))
    .where(where);
  return { items, total };
}
const historyLabels: Record<InductionHistoryAction, string> = {
  created: "Induction created",
  planning_changed: "Placement changed",
  dates_changed: "Planned dates changed",
  cohort_changed: "Cohort changed",
  phase_changed: "Phase changed",
  task_changed: "Task updated",
  tasks_added: "Checklist work added",
  note_added: "Note added",
  note_edited: "Note edited",
  note_deleted: "Note deleted",
  completed: "Induction completed",
  cancelled: "Induction cancelled",
  reopened: "Induction reopened",
};
function historySummary(action: InductionHistoryAction, details: unknown) {
  const label = historyLabels[action];
  if (!details || typeof details !== "object") return label;
  const data = details as Record<string, unknown>;
  if (action === "phase_changed") {
    const before = INDUCTION_PHASES.find((phase) => phase === data.before);
    const after = INDUCTION_PHASES.find((phase) => phase === data.after);
    if (before && after)
      return `${inductionPhaseLabels[before]} → ${inductionPhaseLabels[after]}${typeof data.reason === "string" ? `: ${data.reason}` : ""}`;
  }
  if (["completed", "cancelled", "reopened"].includes(action) && typeof data.reason === "string")
    return `${label}: ${data.reason}`;
  if (
    action === "task_changed" &&
    typeof data.taskId === "number" &&
    data.after &&
    typeof data.after === "object" &&
    "state" in data.after
  ) {
    const labels = { pending: "Pending", done: "Done", not_applicable: "Not applicable" };
    const state = data.after.state;
    if (typeof state === "string" && Object.hasOwn(labels, state)) {
      const reason =
        "reason" in data.after && typeof data.after.reason === "string"
          ? `: ${data.after.reason}`
          : "";
      return `Task #${data.taskId}: ${labels[state as keyof typeof labels]}${reason}`;
    }
  }
  return label;
}
export function blockers(run: InductionSummary): InductionCompletionBlocker[] {
  const result: InductionCompletionBlocker[] = [];
  if (run.activePhase !== "post-induction") result.push("post_phase_required");
  if (!run.dates.plannedInductionStartDate) result.push("induction_date_required");
  if (run.source.kind === "recruitment" && !run.dates.plannedEmploymentStartDate)
    result.push("employment_date_required");
  if (!run.team) result.push("team_required");
  if (run.progress.pending) result.push("pending_tasks");
  return result;
}
export async function detail(
  db: Reader,
  op: InductionOperator,
  id: number
): Promise<InductionDetail> {
  const [summary] = await summaries(db, op, and(eq(i.id, id), inductionScopePredicate(op))!);
  if (!summary) fail(404, "induction_not_found");
  const tasks = await taskList(db, id);
  const notes = await db
    .select({ note: s.inductionNotes, first: s.employees.firstName, last: s.employees.lastName })
    .from(s.inductionNotes)
    .innerJoin(s.employees, eq(s.inductionNotes.employeeId, s.employees.id))
    .where(and(eq(s.inductionNotes.inductionId, id), isNull(s.inductionNotes.deletedAt)))
    .orderBy(s.inductionNotes.id);
  // Ordinary history must never select note bodies, even indirectly from audit details.
  const history = await db
    .select({
      id: s.auditEvents.id,
      action: s.auditEvents.action,
      createdAt: s.auditEvents.changedAt,
      employeeId: s.auditEvents.changedByEmployeeId,
      first: s.employees.firstName,
      last: s.employees.lastName,
      details: sql<unknown>`case when ${s.auditEvents.action} in ('phase_changed','task_changed','completed','cancelled','reopened') then ${s.auditEvents.details} else null end`,
    })
    .from(s.auditEvents)
    .innerJoin(s.employees, eq(s.auditEvents.changedByEmployeeId, s.employees.id))
    .where(and(eq(s.auditEvents.entityType, "induction"), eq(s.auditEvents.entityId, id)))
    .orderBy(s.auditEvents.id);
  const tasksByPhase: InductionDetail["tasksByPhase"] = {
    "pre-induction": [],
    "in-induction": [],
    "post-induction": [],
  };
  for (const phase of INDUCTION_PHASES)
    tasksByPhase[phase] = tasks.filter((task) => task.phase === phase);
  const open = summary.lifecycle === "open";
  const manager = op.role === "manager" || op.role === "admin";
  const completionBlockers = blockers(summary);
  return {
    ...summary,
    tasksByPhase,
    notes: notes.map(({ note, first, last }) => ({
      id: note.id,
      author: { id: note.employeeId, name: personName(first, last) },
      body: note.body!,
      createdAt: note.createdAt.toISOString(),
      editedAt: note.editedAt?.toISOString() ?? null,
      canEdit: op.employeeId === note.employeeId,
      canDelete: op.employeeId === note.employeeId,
    })),
    history: history.flatMap((row) => {
      const action = row.action as InductionHistoryAction;
      return Object.hasOwn(historyLabels, action)
        ? [
            {
              id: row.id,
              action,
              actor: { id: row.employeeId!, name: personName(row.first, row.last) },
              createdAt: row.createdAt.toISOString(),
              summary: historySummary(action, row.details),
            },
          ]
        : [];
    }),
    capabilities: {
      canEditPlanning: open,
      canChangeRoleDepartment: open && manager,
      canMovePhase: open,
      canComplete: open && !completionBlockers.length,
      canCancel: open,
      canReopen: !open && manager,
      canAddNote: true,
      completionBlockers,
      requiresEmptyChecklistReason: Object.values(summary.progress).every((value) => value === 0),
    },
  };
}
