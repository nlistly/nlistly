import { and, eq, sql } from "drizzle-orm";
import type { InductionTaskSnapshot, InductionTargets } from "@nlistly/shared";
import {
  inductionCategories as categories,
  inductionTemplates as templates,
  inductionTasks as tasks,
  inductionTemplateRoleTargets as roleTargets,
  inductionTemplateDisciplineTargets as disciplineTargets,
  inductionTemplateTeamTargets as teamTargets,
  inductions,
  roles,
  competencies,
} from "../schema.js";
import { audit, type Reader, type Run, type Tx } from "./common.js";

type Plan = Pick<Run, "roleId" | "disciplineId" | "teamId">;
const emptyTargets = (): InductionTargets => ({ roleIds: [], disciplineIds: [], teamIds: [] });
const fits = (ids: number[], id: number | null) =>
  ids.length === 0 || (id !== null && ids.includes(id));
const matchesTargets = (targets: InductionTargets, plan: Plan) =>
  fits(targets.roleIds, plan.roleId) &&
  fits(targets.disciplineIds, plan.disciplineId) &&
  fits(targets.teamIds, plan.teamId);

export async function pinnedApplicability(db: Reader, inductionId: number) {
  const forAssignment = (
    target: typeof roleTargets | typeof disciplineTargets | typeof teamTargets
  ) =>
    and(eq(target.templateId, tasks.templateId), eq(target.templateVersion, tasks.templateVersion));
  const forRun = eq(tasks.inductionId, inductionId);
  const roles = await db
    .select({ taskId: tasks.id, roleId: roleTargets.roleId })
    .from(tasks)
    .innerJoin(roleTargets, forAssignment(roleTargets))
    .where(forRun);
  const disciplines = await db
    .select({ taskId: tasks.id, disciplineId: disciplineTargets.disciplineId })
    .from(tasks)
    .innerJoin(disciplineTargets, forAssignment(disciplineTargets))
    .where(forRun);
  const teams = await db
    .select({ taskId: tasks.id, teamId: teamTargets.teamId })
    .from(tasks)
    .innerJoin(teamTargets, forAssignment(teamTargets))
    .where(forRun);
  const grouped = new Map<number, InductionTargets>();
  const bucket = (id: number) => {
    let targets = grouped.get(id);
    if (!targets) grouped.set(id, (targets = emptyTargets()));
    return targets;
  };
  for (const row of roles) bucket(row.taskId).roleIds.push(row.roleId);
  for (const row of disciplines) bucket(row.taskId).disciplineIds.push(row.disciplineId);
  for (const row of teams) bucket(row.taskId).teamIds.push(row.teamId);
  const universal = emptyTargets();
  return (taskId: number, plan: Plan) => matchesTargets(grouped.get(taskId) ?? universal, plan);
}

export async function catalogue(db: Reader) {
  const rows = await db
    .select({ template: templates, category: categories })
    .from(templates)
    .innerJoin(categories, eq(templates.categoryId, categories.id))
    .orderBy(templates.id);
  const roles = await db
    .select({ target: roleTargets })
    .from(roleTargets)
    .innerJoin(
      templates,
      and(
        eq(templates.id, roleTargets.templateId),
        eq(templates.version, roleTargets.templateVersion)
      )
    )
    .orderBy(roleTargets.roleId);
  const disciplines = await db
    .select({ target: disciplineTargets })
    .from(disciplineTargets)
    .innerJoin(
      templates,
      and(
        eq(templates.id, disciplineTargets.templateId),
        eq(templates.version, disciplineTargets.templateVersion)
      )
    )
    .orderBy(disciplineTargets.disciplineId);
  const teams = await db
    .select({ target: teamTargets })
    .from(teamTargets)
    .innerJoin(
      templates,
      and(
        eq(templates.id, teamTargets.templateId),
        eq(templates.version, teamTargets.templateVersion)
      )
    )
    .orderBy(teamTargets.teamId);
  const grouped = new Map<string, InductionTargets>();
  const bucket = (id: number, version: number) => {
    const key = `${id}:${version}`;
    let targets = grouped.get(key);
    if (!targets) grouped.set(key, (targets = emptyTargets()));
    return targets;
  };
  for (const { target: t } of roles) bucket(t.templateId, t.templateVersion).roleIds.push(t.roleId);
  for (const { target: t } of disciplines)
    bucket(t.templateId, t.templateVersion).disciplineIds.push(t.disciplineId);
  for (const { target: t } of teams) bucket(t.templateId, t.templateVersion).teamIds.push(t.teamId);
  return rows.map(({ template, category }) => ({
    template,
    category,
    targets: bucket(template.id, template.version),
  }));
}
export function match(
  rows: Awaited<ReturnType<typeof catalogue>>,
  plan: Plan
): InductionTaskSnapshot[] {
  return rows
    .filter(
      ({ template, category, targets }) =>
        template.enabled && category.enabled && matchesTargets(targets, plan)
    )
    .map(({ template, category }) => ({
      templateId: template.id,
      templateVersion: template.version,
      categoryId: category.id,
      categoryVersion: category.version,
      categoryName: category.name,
      categorySortOrder: category.sortOrder,
      phase: template.phase,
      title: template.title,
      description: template.description,
    }));
}
export async function addAssignments(
  tx: Tx,
  runId: number,
  actorId: number,
  snapshots: InductionTaskSnapshot[]
) {
  if (!snapshots.length) return [];
  return tx
    .insert(tasks)
    .values(
      snapshots.map(({ templateId, templateVersion, categoryId, categoryVersion }) => ({
        inductionId: runId,
        templateId,
        templateVersion,
        categoryId,
        categoryVersion,
        changedByEmployeeId: actorId,
      }))
    )
    .onConflictDoNothing({ target: [tasks.inductionId, tasks.templateId] })
    .returning({ templateId: tasks.templateId });
}
export async function distribute(tx: Tx, username: string, actorId: number) {
  const current = await catalogue(tx);
  const runs = await tx
    .select({
      id: inductions.id,
      roleId: inductions.roleId,
      teamId: inductions.teamId,
      disciplineId: competencies.disciplineId,
    })
    .from(inductions)
    .leftJoin(roles, eq(roles.id, inductions.roleId))
    .leftJoin(competencies, eq(competencies.id, roles.competencyId))
    .where(eq(inductions.lifecycle, "open"))
    .orderBy(inductions.id);
  for (const run of runs) {
    const added = await addAssignments(tx, run.id, actorId, match(current, run));
    if (!added.length) continue;
    await tx
      .update(inductions)
      .set({ revision: sql`${inductions.revision} + 1` })
      .where(and(eq(inductions.id, run.id), eq(inductions.lifecycle, "open")));
    await audit(tx, username, actorId, run.id, "tasks_added", { added });
  }
}
