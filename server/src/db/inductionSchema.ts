import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import type { InductionLifecycle, InductionPhase, InductionTaskState } from "@nlistly/shared";
import { disciplines, employees, orgUnits, rarApplicants, roles, teams } from "./schema.js";

const id = () =>
  bigint({ mode: "number" }).generatedByDefaultAsIdentity({ maxValue: 4294967295 }).primaryKey();
const reference = () => bigint({ mode: "number" });
const version = () => reference().notNull().default(1);
const instant = () => timestamp({ withTimezone: true, mode: "date", precision: 3 });
const createdAt = () => instant().notNull().defaultNow();
const actor = () =>
  reference()
    .notNull()
    .references(() => employees.id, { onDelete: "restrict" });
const dateOnly = () => date({ mode: "string" });
const name = customType<{
  data: string;
  driverData: string;
  config: { length: number };
  configRequired: true;
}>({
  dataType: ({ length }) => `varchar(${length}) COLLATE "nlistly_name_ci"`,
});
const phases = sql.raw("('pre-induction','in-induction','post-induction')");

export const inductionCategories = pgTable(
  "induction_categories",
  {
    id: id(),
    name: name({ length: 100 }).notNull(),
    sortOrder: integer().notNull().default(0),
    enabled: boolean().notNull().default(true),
    version: version(),
  },
  (t) => [
    uniqueIndex("induction_category_name").on(t.name),
    check("induction_category_id", sql`${t.id} between 1 and 4294967295`),
    check("induction_category_version", sql`${t.version} between 1 and 4294967295`),
    check("induction_category_sort", sql`${t.sortOrder} between 0 and 1000000`),
    check("induction_category_text", sql`length(btrim(${t.name})) between 1 and 100`),
  ]
);
export const inductionCategoryVersions = pgTable(
  "induction_category_versions",
  {
    categoryId: reference().notNull(),
    version: reference().notNull(),
    name: varchar({ length: 100 }).notNull(),
    sortOrder: integer().notNull(),
    enabled: boolean().notNull(),
    createdAt: createdAt(),
    createdByEmployeeId: actor(),
  },
  (t) => [
    primaryKey({ columns: [t.categoryId, t.version] }),
    foreignKey({
      name: "induction_category_version_parent",
      columns: [t.categoryId],
      foreignColumns: [inductionCategories.id],
    }).onDelete("restrict"),
    check("induction_category_snapshot_version", sql`${t.version} between 1 and 4294967295`),
    check("induction_category_snapshot_sort", sql`${t.sortOrder} between 0 and 1000000`),
    check("induction_category_snapshot_text", sql`length(btrim(${t.name})) between 1 and 100`),
  ]
);
export const inductionTemplates = pgTable(
  "induction_templates",
  {
    id: id(),
    version: version(),
    title: varchar({ length: 200 }).notNull(),
    description: text(),
    phase: varchar({ length: 20 }).$type<InductionPhase>().notNull(),
    categoryId: reference()
      .notNull()
      .references(() => inductionCategories.id, { onDelete: "restrict" }),
    enabled: boolean().notNull().default(true),
  },
  (t) => [
    check("induction_template_id", sql`${t.id} between 1 and 4294967295`),
    check("induction_template_version", sql`${t.version} between 1 and 4294967295`),
    check("induction_template_phase", sql`${t.phase} in ${phases}`),
    check("induction_template_title", sql`length(btrim(${t.title})) between 1 and 200`),
    check(
      "induction_template_description",
      sql`${t.description} is null or length(${t.description}) <= 4000`
    ),
  ]
);
export const inductionTemplateVersions = pgTable(
  "induction_template_versions",
  {
    templateId: reference().notNull(),
    version: reference().notNull(),
    title: varchar({ length: 200 }).notNull(),
    description: text(),
    phase: varchar({ length: 20 }).$type<InductionPhase>().notNull(),
    categoryId: reference().notNull(),
    enabled: boolean().notNull(),
    createdAt: createdAt(),
    createdByEmployeeId: actor(),
  },
  (t) => [
    primaryKey({ columns: [t.templateId, t.version] }),
    foreignKey({
      name: "induction_template_version_parent",
      columns: [t.templateId],
      foreignColumns: [inductionTemplates.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "induction_template_version_category",
      columns: [t.categoryId],
      foreignColumns: [inductionCategories.id],
    }).onDelete("restrict"),
    uniqueIndex("induction_template_snapshot_category").on(t.templateId, t.version, t.categoryId),
    check("induction_template_snapshot_version", sql`${t.version} between 1 and 4294967295`),
    check("induction_template_snapshot_phase", sql`${t.phase} in ${phases}`),
    check("induction_template_snapshot_title", sql`length(btrim(${t.title})) between 1 and 200`),
    check(
      "induction_template_snapshot_description",
      sql`${t.description} is null or length(${t.description}) <= 4000`
    ),
  ]
);
export const inductionTemplateRoleTargets = pgTable(
  "induction_template_role_targets",
  {
    templateId: reference().notNull(),
    templateVersion: reference().notNull(),
    roleId: reference()
      .notNull()
      .references(() => roles.id, { onDelete: "restrict" }),
  },
  (t) => [
    primaryKey({
      name: "induction_role_target_pk",
      columns: [t.templateId, t.templateVersion, t.roleId],
    }),
    foreignKey({
      name: "induction_role_target_version",
      columns: [t.templateId, t.templateVersion],
      foreignColumns: [inductionTemplateVersions.templateId, inductionTemplateVersions.version],
    }).onDelete("restrict"),
  ]
);
export const inductionTemplateDisciplineTargets = pgTable(
  "induction_template_discipline_targets",
  {
    templateId: reference().notNull(),
    templateVersion: reference().notNull(),
    disciplineId: reference().notNull(),
  },
  (t) => [
    primaryKey({
      name: "induction_discipline_target_pk",
      columns: [t.templateId, t.templateVersion, t.disciplineId],
    }),
    foreignKey({
      name: "induction_discipline_target_parent",
      columns: [t.disciplineId],
      foreignColumns: [disciplines.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "induction_discipline_target_version",
      columns: [t.templateId, t.templateVersion],
      foreignColumns: [inductionTemplateVersions.templateId, inductionTemplateVersions.version],
    }).onDelete("restrict"),
  ]
);
export const inductionTemplateTeamTargets = pgTable(
  "induction_template_team_targets",
  {
    templateId: reference().notNull(),
    templateVersion: reference().notNull(),
    teamId: reference()
      .notNull()
      .references(() => teams.id, { onDelete: "restrict" }),
  },
  (t) => [
    primaryKey({
      name: "induction_team_target_pk",
      columns: [t.templateId, t.templateVersion, t.teamId],
    }),
    foreignKey({
      name: "induction_team_target_version",
      columns: [t.templateId, t.templateVersion],
      foreignColumns: [inductionTemplateVersions.templateId, inductionTemplateVersions.version],
    }).onDelete("restrict"),
  ]
);
export const inductionCohorts = pgTable(
  "induction_cohorts",
  {
    id: id(),
    name: name({ length: 150 }).notNull(),
    plannedInductionStartDate: dateOnly(),
    revision: version(),
    createdAt: createdAt(),
    createdByEmployeeId: actor(),
    updatedAt: createdAt(),
    updatedByEmployeeId: actor(),
  },
  (t) => [
    uniqueIndex("induction_cohort_name").on(t.name),
    check("induction_cohort_id", sql`${t.id} between 1 and 4294967295`),
    check("induction_cohort_revision", sql`${t.revision} between 1 and 4294967295`),
    check("induction_cohort_text", sql`length(btrim(${t.name})) between 1 and 150`),
  ]
);
export const inductions = pgTable(
  "induction_members",
  {
    id: id(),
    sourceApplicationId: reference().references(() => rarApplicants.id, { onDelete: "restrict" }),
    sourceEmployeeId: reference().references(() => employees.id, { onDelete: "restrict" }),
    orgUnitId: bigint("plannedOrgUnitId", { mode: "number" })
      .notNull()
      .references(() => orgUnits.id, { onDelete: "restrict" }),
    roleId: reference().references(() => roles.id, { onDelete: "restrict" }),
    teamId: reference(),
    cohortId: reference().references(() => inductionCohorts.id, { onDelete: "restrict" }),
    plannedEmploymentStartDate: dateOnly(),
    lifecycle: varchar({ length: 10 }).$type<InductionLifecycle>().notNull().default("open"),
    activePhase: varchar({ length: 20 }).$type<InductionPhase>().notNull().default("pre-induction"),
    revision: version(),
    workRevision: version(),
    createdAt: createdAt(),
    createdByEmployeeId: actor(),
    closedAt: instant(),
    closedByEmployeeId: reference().references(() => employees.id, { onDelete: "restrict" }),
    closeReason: text(),
  },
  (t) => [
    uniqueIndex("induction_source_application").on(t.sourceApplicationId),
    index("induction_scope_list").on(t.orgUnitId, t.lifecycle, t.id),
    index("induction_manual_open").on(t.sourceEmployeeId, t.lifecycle),
    index("induction_cohort_members").on(t.cohortId),
    foreignKey({
      name: "induction_team_department",
      columns: [t.teamId, t.orgUnitId],
      foreignColumns: [teams.id, teams.orgUnitId],
    }).onDelete("restrict"),
    check("induction_id", sql`${t.id} between 1 and 4294967295`),
    check(
      "induction_revisions",
      sql`${t.revision} between 1 and 4294967295 and ${t.workRevision} between 1 and 4294967295`
    ),
    check(
      "induction_source",
      sql`(${t.sourceApplicationId} is not null and ${t.sourceEmployeeId} is null) or (${t.sourceApplicationId} is null and ${t.sourceEmployeeId} is not null)`
    ),
    check("induction_phase", sql`${t.activePhase} in ${phases}`),
    check("induction_lifecycle", sql`${t.lifecycle} in ('open','completed','cancelled')`),
    check(
      "induction_closure",
      sql`(${t.lifecycle} = 'open' and ${t.closedAt} is null and ${t.closedByEmployeeId} is null and ${t.closeReason} is null) or (${t.lifecycle} in ('completed','cancelled') and ${t.closedAt} is not null and ${t.closedByEmployeeId} is not null and (${t.lifecycle} != 'cancelled' or (${t.closeReason} is not null and length(btrim(${t.closeReason})) between 1 and 2000)))`
    ),
    check(
      "induction_close_reason_length",
      sql`${t.closeReason} is null or length(${t.closeReason}) <= 2000`
    ),
  ]
);
export const inductionTasks = pgTable(
  "induction_tasks",
  {
    id: id(),
    inductionId: reference()
      .notNull()
      .references(() => inductions.id, { onDelete: "restrict" }),
    templateId: reference().notNull(),
    templateVersion: reference().notNull(),
    categoryId: reference().notNull(),
    categoryVersion: reference().notNull(),
    state: varchar({ length: 16 }).$type<InductionTaskState>().notNull().default("pending"),
    reason: text(),
    superseded: boolean().notNull().default(false),
    changedAt: createdAt(),
    changedByEmployeeId: actor(),
  },
  (t) => [
    uniqueIndex("induction_logical_task").on(t.inductionId, t.templateId),
    index("induction_pending_work").on(t.inductionId, t.state, t.superseded),
    foreignKey({
      name: "induction_task_template_snapshot",
      columns: [t.templateId, t.templateVersion, t.categoryId],
      foreignColumns: [
        inductionTemplateVersions.templateId,
        inductionTemplateVersions.version,
        inductionTemplateVersions.categoryId,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "induction_task_category_snapshot",
      columns: [t.categoryId, t.categoryVersion],
      foreignColumns: [inductionCategoryVersions.categoryId, inductionCategoryVersions.version],
    }).onDelete("restrict"),
    check("induction_task_id", sql`${t.id} between 1 and 4294967295`),
    check("induction_task_state", sql`${t.state} in ('pending','done','not_applicable')`),
    check(
      "induction_task_waiver",
      sql`(${t.state} = 'not_applicable' and ${t.reason} is not null and length(btrim(${t.reason})) between 1 and 2000) or (${t.state} != 'not_applicable' and ${t.reason} is null)`
    ),
    check("induction_task_supersession", sql`not ${t.superseded} or ${t.state} = 'pending'`),
  ]
);
export const inductionNotes = pgTable(
  "induction_notes",
  {
    id: id(),
    inductionId: reference()
      .notNull()
      .references(() => inductions.id, { onDelete: "restrict" }),
    employeeId: actor(),
    body: text(),
    createdAt: createdAt(),
    editedAt: instant(),
    deletedAt: instant(),
  },
  (t) => [
    index("induction_note_thread").on(t.inductionId, t.id),
    check("induction_note_id", sql`${t.id} between 1 and 4294967295`),
    check(
      "induction_note_body",
      sql`(${t.deletedAt} is null and ${t.body} is not null and length(btrim(${t.body})) between 1 and 2000) or (${t.deletedAt} is not null and ${t.body} is null)`
    ),
  ]
);
export const inductionEmailPreferences = pgTable("induction_email_preferences", {
  employeeId: reference()
    .primaryKey()
    .references(() => employees.id, { onDelete: "restrict" }),
  enabled: boolean().notNull().default(true),
  updatedAt: createdAt(),
});
