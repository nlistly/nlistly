import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import type { GraduateTemplateStep } from "@nlistly/shared";
import { employees, orgUnits, rarApplicants, rars, teams } from "./schema.js";

const ref = () => bigint({ mode: "number" });
const id = () => ref().generatedByDefaultAsIdentity({ maxValue: 4294967295 }).primaryKey();
const person = () => ref().references(() => employees.id, { onDelete: "restrict" });
const team = () => ref().references(() => teams.id, { onDelete: "restrict" });
const unit = () => ref().references(() => orgUnits.id, { onDelete: "restrict" });
const instant = () => timestamp({ withTimezone: true, mode: "date", precision: 3 });
const day = () => date({ mode: "string" });

// Presence is the flag. No change to the frozen baseline relation is needed.
export const graduateRars = pgTable("graduate_rars", {
  rarId: ref()
    .primaryKey()
    .references(() => rars.id, { onDelete: "cascade" }),
});

export const graduateTemplates = pgTable(
  "graduate_templates",
  {
    id: id(),
    orgUnitId: unit(),
    name: varchar({ length: 150 }).notNull(),
    enabled: boolean().notNull(),
    revision: integer().default(1).notNull(),
    steps: jsonb().$type<GraduateTemplateStep[]>().notNull(),
  },
  (t) => [
    uniqueIndex("graduate_active_template_department")
      .on(t.orgUnitId)
      .where(sql`${t.enabled}`),
    check(
      "graduate_template_enabled_department",
      sql`not ${t.enabled} or ${t.orgUnitId} is not null`
    ),
    check("graduate_template_id", sql`${t.id} between 1 and 4294967295`),
    check("graduate_template_revision", sql`${t.revision} > 0`),
    check("graduate_template_name", sql`length(btrim(${t.name})) > 0`),
    check(
      "graduate_template_steps",
      sql`jsonb_typeof(${t.steps}) = 'array' and jsonb_array_length(${t.steps}) between 1 and 12`
    ),
  ]
);

export const graduates = pgTable(
  "graduates",
  {
    id: id(),
    sourceApplicationId: ref().references(() => rarApplicants.id, { onDelete: "restrict" }),
    sourceEmployeeId: person(),
    programmeOrgUnitId: unit().notNull(),
    // Pinned at the first activation, after resolving the explicit profile link.
    workforceEmployeeId: person(),
    templateId: ref().references(() => graduateTemplates.id, { onDelete: "restrict" }),
    templateName: varchar({ length: 150 }),
    createdByEmployeeId: person().notNull(),
    createdAt: instant().defaultNow().notNull(),
    placedAt: instant(),
    withdrawnAt: instant(),
    withdrawalReason: varchar({ length: 1000 }),
    finalTeamId: team(),
    finalOrgUnitId: unit(),
    finalManagerId: person(),
  },
  (t) => [
    check("graduate_id", sql`${t.id} between 1 and 4294967295`),
    check(
      "graduate_source",
      sql`(${t.sourceApplicationId} is null) <> (${t.sourceEmployeeId} is null)`
    ),
    check(
      "graduate_template_snapshot",
      sql`(${t.templateId} is null) = (${t.templateName} is null)`
    ),
    check(
      "graduate_final_placement",
      sql`num_nonnulls(${t.placedAt}, ${t.finalTeamId}, ${t.finalOrgUnitId}, ${t.finalManagerId}) in (0, 4) and (${t.placedAt} is null or ${t.workforceEmployeeId} is not null)`
    ),
    check(
      "graduate_withdrawal",
      sql`(${t.withdrawnAt} is null and ${t.withdrawalReason} is null) or (${t.withdrawnAt} is not null and ${t.withdrawalReason} is not null and length(btrim(${t.withdrawalReason})) > 0 and ${t.placedAt} is null and ${t.workforceEmployeeId} is null)`
    ),
    uniqueIndex("graduate_source_application").on(t.sourceApplicationId),
    uniqueIndex("graduate_open_manual_employee")
      .on(t.sourceEmployeeId)
      .where(sql`${t.placedAt} is null and ${t.withdrawnAt} is null`),
    uniqueIndex("graduate_open_workforce_employee")
      .on(t.workforceEmployeeId)
      .where(sql`${t.placedAt} is null and ${t.withdrawnAt} is null`),
  ]
);

export const graduateRotations = pgTable(
  "graduate_rotations",
  {
    id: id(),
    graduateId: ref()
      .notNull()
      .references(() => graduates.id, { onDelete: "restrict" }),
    position: integer().notNull(),
    title: varchar({ length: 150 }).notNull(),
    months: integer().notNull(),
    startsOn: day().notNull(),
    endsOn: day().notNull(),
    teamId: team(),
    orgUnitId: unit(),
    leadId: person(),
    outsideDepartment: boolean().default(false).notNull(),
    startedAt: instant(),
    completedAt: instant(),
  },
  (t) => [
    check("graduate_rotation_id", sql`${t.id} between 1 and 4294967295`),
    check(
      "graduate_rotation_order",
      sql`${t.position} between 1 and 12 and ${t.months} between 1 and 36`
    ),
    check(
      "graduate_rotation_placement",
      sql`(${t.outsideDepartment} and ${t.teamId} is null and ${t.orgUnitId} is null and ${t.leadId} is not null)
        or (not ${t.outsideDepartment} and (num_nonnulls(${t.teamId}, ${t.orgUnitId}, ${t.leadId}) = 3
          or (${t.position} > 1 and ${t.startedAt} is null and num_nonnulls(${t.teamId}, ${t.orgUnitId}, ${t.leadId}) = 0)))`
    ),
    check("graduate_rotation_dates", sql`${t.startsOn} < ${t.endsOn}`),
    check(
      "graduate_rotation_completion",
      sql`${t.completedAt} is null or (${t.startedAt} is not null and ${t.completedAt} >= ${t.startedAt})`
    ),
    uniqueIndex("graduate_rotation_position").on(t.graduateId, t.position),
    uniqueIndex("graduate_rotation_team").on(t.graduateId, t.teamId),
    uniqueIndex("graduate_active_rotation")
      .on(t.graduateId)
      .where(sql`${t.startedAt} is not null and ${t.completedAt} is null`),
  ]
);

// Preserve historical feedback for schema integrity and restricted full backups only.
export const graduateReviews = pgTable(
  "graduate_reviews",
  {
    rotationId: ref()
      .notNull()
      .references(() => graduateRotations.id, { onDelete: "restrict" }),
    authorId: person().notNull(),
    subjectId: person().notNull(),
    rating: integer(),
    comment: varchar({ length: 1000 }),
    submittedAt: instant(),
  },
  (t) => [
    primaryKey({ columns: [t.rotationId, t.authorId] }),
    check("graduate_review_participants", sql`${t.authorId} <> ${t.subjectId}`),
    check(
      "graduate_review_submission",
      sql`(${t.submittedAt} is null and ${t.rating} is null and ${t.comment} is null) or (${t.submittedAt} is not null and ${t.rating} is not null and ${t.rating} between 1 and 5)`
    ),
    index("graduate_review_author").on(t.authorId, t.rotationId),
  ]
);
