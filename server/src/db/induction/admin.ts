import { and, asc, desc, count, eq, gt, inArray, isNull, isNotNull, sql } from "drizzle-orm";
import type {
  InductionAdminCohortInput,
  InductionAdminSettings,
  InductionCategoryInput,
  InductionTemplateInput,
} from "@nlistly/shared";
import * as s from "../schema.js";
import { audit, fail, type Reader, type Tx } from "./common.js";
import { catalogue, distribute } from "./catalogue.js";
import { cohortRow } from "./intake.js";
import { dates, paging, search } from "./read.js";
import { inductionScopePredicate, type InductionOperator } from "./scope.js";
const c = s.inductionCategories,
  t = s.inductionTemplates,
  g = s.inductionCohorts;
const ref = <T extends { id: number; name: string }>(row: T) => ({ id: row.id, name: row.name });
const cohort = (row: typeof g.$inferSelect) => ({
  ...ref(row),
  plannedInductionStartDate: row.plannedInductionStartDate,
  revision: row.revision,
});
export async function settings(db: Reader): Promise<InductionAdminSettings> {
  const categories = await db.select().from(c).orderBy(c.sortOrder, c.id);
  const templates = (await catalogue(db)).map(({ template, targets }) => ({
    ...template,
    targets,
  }));
  const cohorts = (await db.select().from(g).orderBy(g.name, g.id)).map(cohort);
  const roles = await db
    .select({ id: s.roles.id, name: s.roles.name })
    .from(s.roles)
    .orderBy(s.roles.name, s.roles.id);
  const disciplines = await db
    .select({ id: s.disciplines.id, name: s.disciplines.name })
    .from(s.disciplines)
    .orderBy(s.disciplines.name, s.disciplines.id);
  const teams = await db
    .select({ id: s.teams.id, name: s.teams.name, orgUnitId: s.teams.orgUnitId })
    .from(s.teams)
    .orderBy(s.teams.name, s.teams.id);
  return { categories, templates, cohorts, options: { roles, disciplines, teams } };
}
export async function cohorts(
  db: Reader,
  op: InductionOperator,
  q: {
    q?: string;
    offset?: number;
    limit?: number;
    date?: "scheduled" | "unset";
    members?: "empty" | "present";
    sort?: "name" | "plannedInductionStartDate" | "scopedMemberCount";
    order?: "asc" | "desc";
  }
) {
  const scope = inductionScopePredicate(op);
  const members = s.inductions;
  const counts = db
    .select({ cohortId: members.cohortId, total: count().as("member_count") })
    .from(members)
    .where(and(isNotNull(members.cohortId), scope))
    .groupBy(members.cohortId)
    .as("cohort_counts");
  const scopedMemberCount = sql<number>`coalesce(${counts.total},0)`.mapWith(Number);
  const joinCounts = eq(counts.cohortId, g.id);
  const where = and(
    search(sql`${g.name}`, q.q),
    q.date === "scheduled"
      ? isNotNull(g.plannedInductionStartDate)
      : q.date === "unset"
        ? isNull(g.plannedInductionStartDate)
        : undefined,
    q.members === "present"
      ? gt(scopedMemberCount, 0)
      : q.members === "empty"
        ? eq(scopedMemberCount, 0)
        : undefined
  );
  const sortColumn =
    q.sort === "scopedMemberCount"
      ? scopedMemberCount
      : q.sort === "plannedInductionStartDate"
        ? g.plannedInductionStartDate
        : g.name;
  const page = paging(q);
  const rows = await db
    .select({
      row: g,
      scopedMemberCount,
    })
    .from(g)
    .leftJoin(counts, joinCounts)
    .where(where)
    .orderBy(q.order === "desc" ? desc(sortColumn) : asc(sortColumn), g.id)
    .limit(page.limit)
    .offset(page.offset);
  const [{ total }] = await db
    .select({ total: count() })
    .from(g)
    .leftJoin(counts, joinCounts)
    .where(where);
  return {
    items: rows.map(({ row, scopedMemberCount }) => ({ ...cohort(row), scopedMemberCount })),
    total,
  };
}
export async function saveCategory(
  tx: Tx,
  op: InductionOperator,
  username: string,
  input: InductionCategoryInput,
  id?: number,
  expected?: number
) {
  const previous =
    id === undefined ? undefined : (await tx.select().from(c).where(eq(c.id, id)))[0];
  if (id !== undefined && !previous) fail(404, "induction_category_not_found");
  if (previous && previous.version !== expected) fail(409, "stale_revision");
  const [dupe] = await tx.select({ id: c.id }).from(c).where(eq(c.name, input.name));
  if (dupe && dupe.id !== id) fail(409, "induction_category_name_conflict");
  const [saved] = previous
    ? await tx
        .update(c)
        .set({ ...input, version: previous.version + 1 })
        .where(eq(c.id, previous.id))
        .returning()
    : await tx.insert(c).values(input).returning();
  await tx.insert(s.inductionCategoryVersions).values({
    ...input,
    categoryId: saved.id,
    version: saved.version,
    createdByEmployeeId: op.employeeId,
  });
  await audit(
    tx,
    username,
    op.employeeId,
    saved.id,
    previous ? "updated" : "created",
    { before: previous, after: saved },
    "induction_category"
  );
  if (input.enabled && previous?.enabled === false) await distribute(tx, username, op.employeeId);
  return saved;
}
export async function saveTemplate(
  tx: Tx,
  op: InductionOperator,
  username: string,
  input: InductionTemplateInput,
  id?: number,
  expected?: number
) {
  const previous =
    id === undefined ? undefined : (await catalogue(tx)).find((x) => x.template.id === id);
  if (id !== undefined && !previous) fail(404, "induction_template_not_found");
  if (previous && previous.template.version !== expected) fail(409, "stale_revision");
  const { targets, ...values } = input;
  const [category] = await tx.select({ id: c.id }).from(c).where(eq(c.id, input.categoryId));
  if (!category) fail(400, "induction_invalid_category");
  const validate = async (
    table: typeof s.roles | typeof s.disciplines | typeof s.teams,
    ids: number[]
  ) => {
    if (
      ids.length &&
      (await tx.select({ id: table.id }).from(table).where(inArray(table.id, ids))).length !==
        ids.length
    )
      fail(400, "induction_invalid_targets");
  };
  await validate(s.roles, targets.roleIds);
  await validate(s.disciplines, targets.disciplineIds);
  await validate(s.teams, targets.teamIds);
  const [saved] = previous
    ? await tx
        .update(t)
        .set({ ...values, version: previous.template.version + 1 })
        .where(eq(t.id, previous.template.id))
        .returning()
    : await tx.insert(t).values(values).returning();
  await tx.insert(s.inductionTemplateVersions).values({
    ...values,
    templateId: saved.id,
    version: saved.version,
    createdByEmployeeId: op.employeeId,
  });
  const keys = { templateId: saved.id, templateVersion: saved.version };
  if (targets.roleIds.length)
    await tx
      .insert(s.inductionTemplateRoleTargets)
      .values(targets.roleIds.map((roleId) => ({ ...keys, roleId })));
  if (targets.disciplineIds.length)
    await tx
      .insert(s.inductionTemplateDisciplineTargets)
      .values(targets.disciplineIds.map((disciplineId) => ({ ...keys, disciplineId })));
  if (targets.teamIds.length)
    await tx
      .insert(s.inductionTemplateTeamTargets)
      .values(targets.teamIds.map((teamId) => ({ ...keys, teamId })));
  await audit(
    tx,
    username,
    op.employeeId,
    saved.id,
    previous ? "updated" : "created",
    { before: previous, after: { ...saved, targets } },
    "induction_template"
  );
  if (saved.enabled) await distribute(tx, username, op.employeeId);
  return { ...saved, targets };
}
export async function saveCohort(
  tx: Tx,
  op: InductionOperator,
  username: string,
  input: InductionAdminCohortInput,
  id?: number,
  expected?: number
) {
  const previous = id === undefined ? undefined : await cohortRow(tx, id);
  if (previous && previous.revision !== expected) fail(409, "stale_revision");
  const [dupe] = await tx.select({ id: g.id }).from(g).where(eq(g.name, input.name));
  if (dupe && dupe.id !== id) fail(409, "induction_cohort_name_conflict");
  const [saved] = previous
    ? await tx
        .update(g)
        .set({
          ...input,
          revision: previous.revision + 1,
          updatedByEmployeeId: op.employeeId,
          updatedAt: new Date(),
        })
        .where(eq(g.id, previous.id))
        .returning()
    : await tx
        .insert(g)
        .values({
          ...input,
          createdByEmployeeId: op.employeeId,
          updatedByEmployeeId: op.employeeId,
        })
        .returning();
  await audit(
    tx,
    username,
    op.employeeId,
    saved.id,
    previous ? "updated" : "created",
    { before: previous, after: saved },
    "induction_cohort"
  );
  if (previous && previous.plannedInductionStartDate !== saved.plannedInductionStartDate) {
    const i = s.inductions;
    const affected = await tx
      .update(i)
      .set({ revision: sql`${i.revision} + 1` })
      .where(eq(i.cohortId, saved.id))
      .returning();
    for (const run of affected)
      await audit(tx, username, op.employeeId, run.id, "dates_changed", {
        before: dates(run, previous.plannedInductionStartDate),
        after: dates(run, saved.plannedInductionStartDate),
      });
  }
  return cohort(saved);
}
export async function deleteCohort(
  tx: Tx,
  op: InductionOperator,
  username: string,
  id: number,
  expectedRevision: number
) {
  const previous = await cohortRow(tx, id);
  if (previous.revision !== expectedRevision) fail(409, "stale_revision");
  const [member] = await tx
    .select({ id: s.inductions.id })
    .from(s.inductions)
    .where(eq(s.inductions.cohortId, id))
    .limit(1);
  if (member) fail(409, "induction_cohort_has_members", "Only empty cohorts can be deleted.");
  await tx.delete(g).where(eq(g.id, id));
  await audit(tx, username, op.employeeId, id, "deleted", { before: previous }, "induction_cohort");
  return { id };
}
