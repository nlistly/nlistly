import {
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  time,
  timestamp,
  uniqueIndex,
  varchar,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { canonicalRequisitionSql } from "../features/recruitment/requisitionIdentity.js";
export { emailSettings, emailSettingAudit, emailOutbox } from "./emailSchema.js";
export { pushSubscriptions, pushDeliveries } from "./pushSchema.js";
export * from "./inductionSchema.js";
export * from "./inductionPushSchema.js";
import type {
  SpecialistAssignment,
  AssessmentAnswer,
  AssessmentPhase,
  AssignmentExceptionState,
  CapabilityDefinitionState,
  CapabilitySkillRelationship,
  CareerTargetState,
  CriterionSnapshot,
  DevelopmentActionState,
  FrameworkSnapshot,
  HistoricalMapping,
  HistoricalSourceRow,
  MobilityInterestState,
  ProficiencyLevel,
  ReviewState,
} from "@nlistly/shared";

const id = () =>
  bigint({ mode: "number" }).generatedByDefaultAsIdentity({ maxValue: 4294967295 }).primaryKey();
const requisitionReference = customType<{ data: string; driverData: string }>({
  dataType: () => 'varchar(100) COLLATE "C"',
});
/** User-facing unique names use nondeterministic ICU root primary-strength
 * collation for accent/case-insensitivity, independent of the database locale.
 * REQ and email identities deliberately use deterministic C instead.
 */
const nameVarchar = customType<{
  data: string;
  driverData: string;
  config: { length: number };
  configRequired: true;
}>({
  dataType: ({ length }) => `varchar(${length}) COLLATE "nlistly_name_ci"`,
});
const createdAt = () =>
  timestamp({ withTimezone: true, mode: "date", precision: 0 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`);

/** One explicit lock row serializes Workday imports before their read-plan-write transaction. */
export const workdayImportControl = pgTable(
  "workday_import_control",
  { id: smallint().primaryKey() },
  () => [check("workday_import_control_unsigned", sql`"id" between 0 and 255`)]
);

/** Durable first-run completion; deleting employees must never reopen installation. */
export const installationControl = pgTable(
  "installation_control",
  {
    id: smallint().primaryKey(),
    installationId: varchar({ length: 36 }).notNull(),
    baselineHash: varchar({ length: 64 }).notNull(),
    baselineWhen: bigint({ mode: "number" }).notNull(),
    phase: varchar({ length: 20 }).notNull(),
    nextStep: bigint({ mode: "number" }).notNull().default(0),
    completedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    firstAdminEmployeeId: bigint({ mode: "number" }).references((): AnyPgColumn => employees.id, {
      onDelete: "restrict",
    }),
  },
  (table) => [
    check(
      "installation_control_unsigned",
      sql`"id" between 0 and 255 and "baselineWhen" between 0 and 9007199254740991 and "nextStep" between 0 and 4294967295 and "firstAdminEmployeeId" between 0 and 4294967295`
    ),
    check("installation_control_singleton", sql`${table.id} = 1`),
  ]
);

export const roles = pgTable(
  "roles",
  {
    id: id(),
    name: nameVarchar({ length: 100 }).notNull(),
    title: varchar({ length: 200 }).notNull(),
    payBandId: bigint({ mode: "number" })
      .notNull()
      .references(() => payBands.id, { onDelete: "restrict" }),
    // The discipline is derived from that competency, never duplicated here.
    competencyId: bigint({ mode: "number" })
      .notNull()
      .references(() => competencies.id, { onDelete: "restrict" }),
  },
  (table) => [
    check(
      "roles_unsigned",
      sql`"id" between 0 and 4294967295 and "payBandId" between 0 and 4294967295 and "competencyId" between 0 and 4294967295`
    ),
    uniqueIndex("roles_name_unique").on(table.name),
  ]
);

/** Tracks changes to the competency a role requires. */
export const roleCapabilitySettings = pgTable(
  "role_capability_settings",
  {
    roleId: bigint({ mode: "number" })
      .primaryKey()
      .references(() => roles.id, { onDelete: "restrict" }),
    competencyRequirementRevision: bigint({ mode: "number" }).notNull().default(1),
    // Retired configuration is retained for existing installations and full custodian backups.
    analyticsBenchmarkFrameworkVersionId: bigint({ mode: "number" }).references(
      (): AnyPgColumn => competencyFrameworkVersions.id,
      { onDelete: "restrict" }
    ),
    analyticsBenchmarkRevision: bigint({ mode: "number" }).notNull().default(1),
    analyticsBenchmarkSettings: jsonb()
      .notNull()
      .default(sql`'[]'::jsonb`),
  },
  () => [
    check(
      "role_capability_settings_unsigned",
      sql`"roleId" between 0 and 4294967295 and "competencyRequirementRevision" between 0 and 4294967295 and "analyticsBenchmarkFrameworkVersionId" between 0 and 4294967295 and "analyticsBenchmarkRevision" between 0 and 4294967295`
    ),
  ]
);

export const payBands = pgTable(
  "pay_bands",
  {
    id: id(),
    name: nameVarchar({ length: 50 }).notNull(),
  },
  (table) => [
    check("pay_bands_unsigned", sql`"id" between 0 and 4294967295`),
    uniqueIndex("pay_bands_name_unique").on(table.name),
  ]
);

export const disciplines = pgTable(
  "disciplines",
  {
    id: id(),
    name: nameVarchar({ length: 100 }).notNull(),
    leadEmployeeId: bigint({ mode: "number" }).references((): AnyPgColumn => employees.id, {
      onDelete: "restrict",
    }),
  },
  (table) => [
    check(
      "disciplines_unsigned",
      sql`"id" between 0 and 4294967295 and "leadEmployeeId" between 0 and 4294967295`
    ),
    uniqueIndex("disciplines_name_unique").on(table.name),
  ]
);

export const competencies = pgTable(
  "competencies",
  {
    id: id(),
    name: nameVarchar({ length: 100 }).notNull(),
    disciplineId: bigint({ mode: "number" })
      .notNull()
      .references(() => disciplines.id, { onDelete: "restrict" }),
  },
  (table) => [
    check(
      "competencies_unsigned",
      sql`"id" between 0 and 4294967295 and "disciplineId" between 0 and 4294967295`
    ),
    uniqueIndex("competencies_discipline_name_unique").on(table.disciplineId, table.name),
  ]
);

/** Organisation structure is independent of workforce reporting and access roles. */
export const orgUnits = pgTable(
  "org_units",
  {
    id: id(),
    name: nameVarchar({ length: 150 }).notNull(),
    parentId: bigint({ mode: "number" }).references((): AnyPgColumn => orgUnits.id, {
      onDelete: "restrict",
    }),
  },
  (table) => [
    check(
      "org_units_unsigned",
      sql`"id" between 0 and 4294967295 and "parentId" between 0 and 4294967295`
    ),
    uniqueIndex("org_units_name_unique").on(table.name),
    index("org_units_parent_idx").on(table.parentId),
  ]
);

/** The seeded id=1 row serializes structural/scope writes; lock it BEFORE employees. */
export const organisationControl = pgTable(
  "organisation_control",
  {
    id: bigint({ mode: "number" }).primaryKey(),
    timeZone: varchar({ length: 64 }).notNull().default("Australia/Adelaide"),
    revision: bigint({ mode: "number" }).notNull().default(1),
  },
  (table) => [
    check(
      "organisation_control_unsigned",
      sql`"id" between 0 and 4294967295 and "revision" between 0 and 4294967295`
    ),
    check("organisation_control_singleton", sql`${table.id} = 1`),
  ]
);

export const teams = pgTable(
  "teams",
  {
    id: id(),
    name: nameVarchar({ length: 150 }).notNull(),
    orgUnitId: bigint({ mode: "number" })
      .notNull()
      .default(1)
      .references(() => orgUnits.id, { onDelete: "restrict" }),
  },
  (table) => [
    check(
      "teams_unsigned",
      sql`"id" between 0 and 4294967295 and "orgUnitId" between 0 and 4294967295`
    ),
    uniqueIndex("teams_name_unique").on(table.name),
    uniqueIndex("teams_id_org_unit_unique").on(table.id, table.orgUnitId),
  ]
);

export const employees = pgTable(
  "employees",
  {
    id: id(),
    orgUnitId: bigint({ mode: "number" })
      .notNull()
      .default(1)
      .references(() => orgUnits.id, { onDelete: "restrict" }),
    namecode: nameVarchar({ length: 100 }),
    email: varchar({ length: 254 }),
    firstName: varchar({ length: 100 }).notNull(),
    lastName: varchar({ length: 100 }).notNull(),
    teamId: bigint({ mode: "number" }),
    roleId: bigint({ mode: "number" }).references((): AnyPgColumn => roles.id, {
      onDelete: "restrict",
    }),
    lineManagerId: bigint({ mode: "number" }).references((): AnyPgColumn => employees.id, {
      onDelete: "restrict",
    }),
    roleAssignmentRevision: bigint({ mode: "number" }).notNull().default(1),
    locationId: bigint({ mode: "number" }).references((): AnyPgColumn => locations.id, {
      onDelete: "restrict",
    }),
    // Held competency is independent of job requirements; role assignments never overwrite it.
    competencyId: bigint({ mode: "number" }).references(() => competencies.id, {
      onDelete: "restrict",
    }),
    // App authority is independent of job role and directory identity. NULL grants no access.
    // Allowed role tokens are validated by the application, not a SQL CHECK.
    securityRole: varchar({ length: 20 }),
    specialistAssignments: jsonb()
      .$type<SpecialistAssignment[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    themeScheme: varchar({ length: 20 }).notNull().default("corporate"),
    themeMode: varchar({ length: 10 }).notNull().default("system"),
    // Disabling preserves employee evidence and independent recruitment history.
    disabled: boolean().notNull().default(false),
  },
  (table) => [
    check(
      "employees_unsigned",
      sql`"id" between 0 and 4294967295 and "orgUnitId" between 0 and 4294967295 and "teamId" between 0 and 4294967295 and "roleId" between 0 and 4294967295 and "lineManagerId" between 0 and 4294967295 and "roleAssignmentRevision" between 0 and 4294967295 and "locationId" between 0 and 4294967295 and "competencyId" between 0 and 4294967295`
    ),
    uniqueIndex("employees_namecode_unique").on(table.namecode),
    index("employees_line_manager_idx").on(table.lineManagerId),
    index("employees_org_unit_idx").on(table.orgUnitId),
    foreignKey({
      name: "employees_team_org_unit_fk",
      columns: [table.teamId, table.orgUnitId],
      foreignColumns: [teams.id, teams.orgUnitId],
    })
      .onDelete("restrict")
      .onUpdate("restrict"),
  ]
);

/** Explicit delegation only: no migration-generated grants or access-role changes. */
export const employeeOrgScopeGrants = pgTable(
  "employee_org_scope_grants",
  {
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    orgUnitId: bigint({ mode: "number" })
      .notNull()
      .references(() => orgUnits.id, { onDelete: "restrict" }),
    includeDescendants: boolean().notNull().default(false),
  },
  (table) => [
    check(
      "employee_org_scope_grants_unsigned",
      sql`"employeeId" between 0 and 4294967295 and "orgUnitId" between 0 and 4294967295`
    ),
    primaryKey({ columns: [table.employeeId, table.orgUnitId] }),
  ]
);

/** Global recruitment identities never carry department ownership, authorization or workforce assignments. */
export const applicantProfiles = pgTable(
  "applicants",
  {
    id: id(),
    firstName: varchar({ length: 100 }).notNull(),
    lastName: varchar({ length: 100 }).notNull(),
    // Explicit create/link only; Hired workflow status never infers employment.
    employeeId: bigint({ mode: "number" }).references(() => employees.id, { onDelete: "restrict" }),
  },
  (table) => [
    check(
      "applicants_unsigned",
      sql`"id" between 0 and 4294967295 and "employeeId" between 0 and 4294967295`
    ),
    uniqueIndex("applicants_employee_unique").on(table.employeeId),
  ]
);

export const employeeAvailability = pgTable(
  "employee_availability",
  {
    id: id(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    weekday: smallint().notNull(),
    startTime: time().notNull(),
    endTime: time().notNull(),
  },
  (table) => [
    check(
      "employee_availability_unsigned",
      sql`"id" between 0 and 4294967295 and "employeeId" between 0 and 4294967295 and "weekday" between 0 and 255`
    ),
    uniqueIndex("employee_availability_employee_weekday_start_unique").on(
      table.employeeId,
      table.weekday,
      table.startTime
    ),
    check(
      "availability_valid_range",
      sql`${table.weekday} between 1 and 7 and ${table.startTime} < ${table.endTime}`
    ),
  ]
);

export const employeeTeamHistory = pgTable(
  "employee_team_history",
  {
    id: id(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => employees.id, { onDelete: "restrict" }),
    teamId: bigint({ mode: "number" }).references((): AnyPgColumn => teams.id, {
      onDelete: "restrict",
    }),
    startedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }).notNull(),
    endedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    openKey: smallint().generatedAlwaysAs(sql`case when "endedAt" is null then 1 else null end`),
    createdAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
  },
  (table) => [
    check(
      "employee_team_history_unsigned",
      sql`"id" between 0 and 4294967295 and "employeeId" between 0 and 4294967295 and "teamId" between 0 and 4294967295 and "openKey" between 0 and 255 and "createdByEmployeeId" between 0 and 4294967295`
    ),
    index("team_history_employee_end_idx").on(table.employeeId, table.endedAt),
    uniqueIndex("team_history_open_unique").on(table.employeeId, table.openKey),
    check(
      "team_history_valid_interval",
      sql`${table.endedAt} is null or ${table.endedAt} >= ${table.startedAt}`
    ),
  ]
);

export const employeeRoleHistory = pgTable(
  "employee_role_history",
  {
    id: id(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => employees.id, { onDelete: "restrict" }),
    roleId: bigint({ mode: "number" }).references((): AnyPgColumn => roles.id, {
      onDelete: "restrict",
    }),
    startedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }).notNull(),
    endedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    openKey: smallint().generatedAlwaysAs(sql`case when "endedAt" is null then 1 else null end`),
    createdAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
  },
  (table) => [
    check(
      "employee_role_history_unsigned",
      sql`"id" between 0 and 4294967295 and "employeeId" between 0 and 4294967295 and "roleId" between 0 and 4294967295 and "openKey" between 0 and 255 and "createdByEmployeeId" between 0 and 4294967295`
    ),
    index("role_history_employee_end_idx").on(table.employeeId, table.endedAt),
    uniqueIndex("role_history_open_unique").on(table.employeeId, table.openKey),
    check(
      "role_history_valid_interval",
      sql`${table.endedAt} is null or ${table.endedAt} >= ${table.startedAt}`
    ),
  ]
);

export const rarStatuses = pgTable(
  "rar_statuses",
  {
    id: id(),
    name: nameVarchar({ length: 100 }).notNull(),
    color: varchar({ length: 7 }).notNull().default("#9e9e9e"),
    sortOrder: integer().notNull(),
    stage: varchar({ length: 20 }).notNull().default("in_progress"),
  },
  (table) => [
    check("rar_statuses_unsigned", sql`"id" between 0 and 4294967295`),
    uniqueIndex("rar_statuses_name_unique").on(table.name),
  ]
);

export const locations = pgTable(
  "locations",
  {
    id: id(),
    name: nameVarchar({ length: 150 }).notNull(),
    timeZone: varchar({ length: 64 }).notNull().default("Australia/Adelaide"),
    opensAt: time().notNull().default("09:00:00"),
    closesAt: time().notNull().default("17:00:00"),
  },
  (table) => [
    check("locations_unsigned", sql`"id" between 0 and 4294967295`),
    uniqueIndex("locations_name_unique").on(table.name),
  ]
);

export const locationRooms = pgTable(
  "rooms",
  {
    id: id(),
    locationId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => locations.id, { onDelete: "restrict" }),
    name: nameVarchar({ length: 100 }).notNull(),
  },
  (table) => [
    check(
      "rooms_unsigned",
      sql`"id" between 0 and 4294967295 and "locationId" between 0 and 4294967295`
    ),
    uniqueIndex("location_rooms_location_name_unique").on(table.locationId, table.name),
  ]
);

export const rars = pgTable(
  "rars",
  {
    id: id(),
    orgUnitId: bigint({ mode: "number" })
      .notNull()
      .default(1)
      .references(() => orgUnits.id, { onDelete: "restrict" }),
    hiringManagerEmployeeId: bigint({ mode: "number" }).references(() => employees.id, {
      onDelete: "restrict",
    }),
    link: varchar({ length: 500 }).notNull(),
    // Canonical lowercase/trimmed identity; NULL means not assigned.
    req: requisitionReference(),
    roleId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => roles.id, { onDelete: "restrict" }),
    quantity: bigint({ mode: "number" }).notNull(),
    locationId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => locations.id, { onDelete: "restrict" }),
    statusId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => rarStatuses.id, { onDelete: "restrict" }),
    why: varchar({ length: 1000 }),
    notes: varchar({ length: 2000 }),
    createdAt: createdAt(),
    updatedAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
  },
  (table) => [
    check(
      "rars_unsigned",
      sql`"id" between 0 and 4294967295 and "orgUnitId" between 0 and 4294967295 and "hiringManagerEmployeeId" between 0 and 4294967295 and "roleId" between 0 and 4294967295 and "quantity" between 0 and 4294967295 and "locationId" between 0 and 4294967295 and "statusId" between 0 and 4294967295 and "createdByEmployeeId" between 0 and 4294967295`
    ),
    uniqueIndex("rars_req_unique").on(table.req),
    check(
      "rars_req_canonical",
      sql`${table.req} is null or coalesce(${table.req} = (${canonicalRequisitionSql(sql`${table.req}`)} COLLATE "C"), false)`
    ),
    check("rars_positive_quantity", sql`${table.quantity} > 0`),
  ]
);

export const rarRecruiters = pgTable(
  "rar_recruiters",
  {
    rarId: bigint({ mode: "number" })
      .notNull()
      .references(() => rars.id, { onDelete: "restrict" }),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
  },
  (table) => [
    check(
      "rar_recruiters_unsigned",
      sql`"rarId" between 0 and 4294967295 and "employeeId" between 0 and 4294967295`
    ),
    primaryKey({ columns: [table.rarId, table.employeeId] }),
    index("rar_recruiters_employee_idx").on(table.employeeId),
  ]
);

export const workflowStates = pgTable(
  "workflow_states",
  {
    id: id(),
    name: nameVarchar({ length: 100 }).notNull(),
    sortOrder: integer().notNull(),
    section: varchar({ length: 20 }).notNull().default("active"),
  },
  (table) => [
    check("workflow_states_unsigned", sql`"id" between 0 and 4294967295`),
    uniqueIndex("workflow_states_name_integrity_unique").on(table.name),
  ]
);

export const rarApplicants = pgTable(
  "rar_applicants",
  {
    id: id(),
    rarId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => rars.id, { onDelete: "restrict" }),
    // Preserve the API/DTO identity name while mapping the shorter physical column.
    applicantProfileId: bigint("applicantId", { mode: "number" })
      .notNull()
      .references(() => applicantProfiles.id, { onDelete: "restrict" }),
    workflowStateId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => workflowStates.id, { onDelete: "restrict" }),
    currentOrganisation: varchar({ length: 200 }),
    currentRole: varchar({ length: 200 }),
    education: text(),
    defenceClearance: varchar({ length: 20 }),
    clearanceHeld: varchar({ length: 20 }),
    itarEligible: boolean(),
    defenceExperience: varchar({ length: 20 }),
    suitability: varchar({ length: 10 }),
  },
  (table) => [
    check(
      "rar_applicants_unsigned",
      sql`"id" between 0 and 4294967295 and "rarId" between 0 and 4294967295 and "applicantId" between 0 and 4294967295 and "workflowStateId" between 0 and 4294967295`
    ),
    uniqueIndex("rar_applicants_rar_applicant_unique").on(table.rarId, table.applicantProfileId),
  ]
);

/** Append-only offer discussion and outcomes; retry identity is scoped to its author/application. */
export const offerEvents = pgTable(
  "offer_events",
  {
    id: id(),
    rarApplicantId: bigint({ mode: "number" })
      .notNull()
      .references(() => rarApplicants.id, { onDelete: "restrict" }),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    kind: varchar({ length: 20 }).$type<import("@nlistly/shared").OfferEventKind>().notNull(),
    body: text().notNull(),
    requestId: varchar({ length: 36 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("offer_event_retry").on(t.rarApplicantId, t.employeeId, t.requestId),
    index("offer_event_application").on(t.rarApplicantId, t.id),
    check("offer_event_kind", sql`${t.kind} in ('message','negotiating','accepted','declined')`),
    check("offer_event_body", sql`length(${t.body}) <= 2000`),
    check(
      "offer_events_unsigned",
      sql`${t.id} between 0 and 4294967295 and ${t.rarApplicantId} between 0 and 4294967295 and ${t.employeeId} between 0 and 4294967295`
    ),
  ]
);

export const offerReads = pgTable(
  "offer_reads",
  {
    rarApplicantId: bigint({ mode: "number" })
      .notNull()
      .references(() => rarApplicants.id, { onDelete: "restrict" }),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    lastReadEventId: bigint({ mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.rarApplicantId, t.employeeId] }),
    check(
      "offer_reads_unsigned",
      sql`${t.rarApplicantId} between 0 and 4294967295 and ${t.employeeId} between 0 and 4294967295 and ${t.lastReadEventId} between 0 and 4294967295`
    ),
  ]
);

/** Application-scoped notes, distinct from private scored interview evidence. */
export const applicantNotes = pgTable(
  "applicant_notes",
  {
    id: id(),
    rarApplicantId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => rarApplicants.id, { onDelete: "restrict" }),
    body: text().notNull(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    editedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
  },
  () => [
    check(
      "applicant_notes_unsigned",
      sql`"id" between 0 and 4294967295 and "rarApplicantId" between 0 and 4294967295 and "employeeId" between 0 and 4294967295`
    ),
  ]
);

export const interviewTypes = pgTable(
  "interview_types",
  {
    id: id(),
    name: nameVarchar({ length: 30 }).notNull(),
    // Booking default only; existing interviews retain their own duration.
    durationMinutes: integer().notNull().default(60),
  },
  (table) => [
    check(
      "interview_types_unsigned",
      sql`"id" between 0 and 4294967295 and "durationMinutes" between 0 and 65535`
    ),
    uniqueIndex("interview_types_name_unique").on(table.name),
    check("types_positive_duration", sql`${table.durationMinutes} > 0`),
  ]
);

// Composition uses job roles, never security roles. No rows means the base two-employee rule.
export const interviewPanelRequirements = pgTable(
  "interview_panel_requirements",
  {
    id: id(),
    interviewTypeId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => interviewTypes.id, { onDelete: "restrict" }),
    roleId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => roles.id, { onDelete: "restrict" }),
    minCount: bigint({ mode: "number" }).notNull().default(1),
  },
  (table) => [
    check(
      "interview_panel_requirements_unsigned",
      sql`"id" between 0 and 4294967295 and "interviewTypeId" between 0 and 4294967295 and "roleId" between 0 and 4294967295 and "minCount" between 0 and 4294967295`
    ),
    uniqueIndex("interview_panel_requirements_type_role_unique").on(
      table.interviewTypeId,
      table.roleId
    ),
    check("requirements_positive_count", sql`${table.minCount} > 0`),
  ]
);

export const interviewQuestions = pgTable(
  "interview_questions",
  {
    id: id(),
    orgUnitId: bigint({ mode: "number" })
      .notNull()
      .default(1)
      .references(() => orgUnits.id, { onDelete: "restrict" }),
    question: text().notNull(),
    interviewTypeId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => interviewTypes.id, { onDelete: "restrict" }),
    expectedAnswer: text(),
    appliesToAllRoles: boolean().notNull().default(false),
    // Disabling prevents new adoption; existing interviews retain their question IDs.
    active: boolean().notNull().default(true),
    weight: integer().notNull().default(1),
    sortOrder: bigint({ mode: "number" }).notNull().default(0),
    createdAt: createdAt(),
    updatedAt: createdAt(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
  },
  (table) => [
    check(
      "interview_questions_unsigned",
      sql`"id" between 0 and 4294967295 and "orgUnitId" between 0 and 4294967295 and "interviewTypeId" between 0 and 4294967295 and "weight" between 0 and 65535 and "sortOrder" between 0 and 4294967295 and "employeeId" between 0 and 4294967295`
    ),
    check("questions_valid_weight", sql`${table.weight} between 1 and 5`),
  ]
);

export const interviewQuestionRoles = pgTable(
  "interview_question_roles",
  {
    questionId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => interviewQuestions.id, { onDelete: "restrict" }),
    roleId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => roles.id, { onDelete: "restrict" }),
  },
  (table) => [
    check(
      "interview_question_roles_unsigned",
      sql`"questionId" between 0 and 4294967295 and "roleId" between 0 and 4294967295`
    ),
    uniqueIndex("interview_question_roles_question_role_unique").on(table.questionId, table.roleId),
  ]
);

/** Frozen adopted IDs, not text snapshots: bank wording remains live.
 * Restrictive FKs preserve adopted membership. */
export const interviewQuestionSnapshot = pgTable(
  "interview_question_snapshot",
  {
    id: id(),
    interviewId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => interviews.id, { onDelete: "restrict" }),
    questionId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => interviewQuestions.id, { onDelete: "restrict" }),
  },
  (table) => [
    check(
      "interview_question_snapshot_unsigned",
      sql`"id" between 0 and 4294967295 and "interviewId" between 0 and 4294967295 and "questionId" between 0 and 4294967295`
    ),
    uniqueIndex("interview_question_snapshot_interview_question_unique").on(
      table.interviewId,
      table.questionId
    ),
  ]
);

export const interviewQuestionAnswers = pgTable(
  "interview_question_answers",
  {
    id: id(),
    // Canonical participant identity is the membership row, never an interview/author-name pair.
    panelMemberId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => interviewPanelMembers.id, { onDelete: "restrict" }),
    questionId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => interviewQuestions.id, { onDelete: "restrict" }),
    notes: text().notNull(),
    rating: integer(),
    skipped: boolean().notNull().default(false),
    createdAt: createdAt(),
  },
  (table) => [
    check(
      "interview_question_answers_unsigned",
      sql`"id" between 0 and 4294967295 and "panelMemberId" between 0 and 4294967295 and "questionId" between 0 and 4294967295 and "rating" between 0 and 65535`
    ),
    uniqueIndex("interview_question_answers_question_panel_member_unique").on(
      table.questionId,
      table.panelMemberId
    ),
    check(
      "answers_valid_rating",
      sql`(${table.rating} is null or ${table.rating} between 0 and 5) and (not ${table.skipped} or ${table.rating} is null)`
    ),
  ]
);

export const interviews = pgTable(
  "interviews",
  {
    id: id(),
    rarApplicantId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => rarApplicants.id, { onDelete: "restrict" }),
    interviewTypeId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => interviewTypes.id, { onDelete: "restrict" }),
    // Location is derived exclusively from roomId -> rooms.locationId.
    scheduledAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }).notNull(),
    // Conflict checks use this booked duration, never the type's later default.
    durationMinutes: integer().notNull().default(60),
    calendarRevision: bigint({ mode: "number" }).notNull().default(0),
    // Booking validates room ownership and checks conflicts by room ID.
    roomId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => locationRooms.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (table) => [
    check(
      "interviews_unsigned",
      sql`"id" between 0 and 4294967295 and "rarApplicantId" between 0 and 4294967295 and "interviewTypeId" between 0 and 4294967295 and "durationMinutes" between 0 and 65535 and "calendarRevision" between 0 and 4294967295 and "roomId" between 0 and 4294967295`
    ),
    uniqueIndex("interviews_application_type_unique").on(
      table.rarApplicantId,
      table.interviewTypeId
    ),
    check("interviews_positive_duration", sql`${table.durationMinutes} > 0`),
  ]
);

export const interviewPanelMembers = pgTable(
  "interview_panel_members",
  {
    id: id(),
    interviewId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => interviews.id, { onDelete: "restrict" }),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    finalSummary: text(),
    published: boolean().notNull().default(false),
    lastReadChatMessageId: bigint({ mode: "number" }).notNull().default(0),
  },
  (table) => [
    check(
      "interview_panel_members_unsigned",
      sql`"id" between 0 and 4294967295 and "interviewId" between 0 and 4294967295 and "employeeId" between 0 and 4294967295 and "lastReadChatMessageId" between 0 and 4294967295`
    ),
    uniqueIndex("interview_panel_members_interview_employee_unique").on(
      table.interviewId,
      table.employeeId
    ),
  ]
);

export const interviewChatMessages = pgTable(
  "interview_chat_messages",
  {
    id: id(),
    interviewId: bigint({ mode: "number" })
      .notNull()
      .references(() => interviews.id, { onDelete: "restrict" }),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    clientMessageId: nameVarchar({ length: 36 }).notNull(),
    body: varchar({ length: 2000 }).notNull(),
    createdAt: timestamp({ withTimezone: true, mode: "date", precision: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (table) => [
    check(
      "interview_chat_messages_unsigned",
      sql`"id" between 0 and 4294967295 and "interviewId" between 0 and 4294967295 and "employeeId" between 0 and 4294967295`
    ),
    index("interview_chat_interview_id_idx").on(table.interviewId, table.id),
    uniqueIndex("interview_chat_retry_unique").on(
      table.interviewId,
      table.employeeId,
      table.clientMessageId
    ),
    check("interview_chat_nonempty", sql`char_length(trim(${table.body})) between 1 and 2000`),
  ]
);

/** Opening review never publishes or takes ownership of the panel's drafts. */
export const interviewReviewOverrides = pgTable(
  "interview_review_overrides",
  {
    id: id(),
    interviewId: bigint({ mode: "number" })
      .notNull()
      .references(() => interviews.id, { onDelete: "restrict" }),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    reason: text().notNull(),
    bypassedPanelMemberIds: jsonb().$type<number[]>().notNull(),
    openedAt: timestamp({ withTimezone: true, mode: "date", precision: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (table) => [
    check(
      "interview_review_overrides_unsigned",
      sql`"id" between 0 and 4294967295 and "interviewId" between 0 and 4294967295 and "employeeId" between 0 and 4294967295`
    ),
    uniqueIndex("interview_review_overrides_interview_unique").on(table.interviewId),
    check(
      "interview_review_override_reason",
      sql`char_length(trim(${table.reason})) between 1 and 5000`
    ),
    check(
      "interview_review_override_members",
      sql`jsonb_typeof(${table.bypassedPanelMemberIds}) = 'array' and jsonb_array_length(${table.bypassedPanelMemberIds}) > 0`
    ),
  ]
);

export const interviewReviewDecisions = pgTable(
  "interview_review_decisions",
  {
    id: id(),
    interviewId: bigint({ mode: "number" })
      .notNull()
      .references((): AnyPgColumn => interviews.id, { onDelete: "restrict" }),
    decision: varchar({ length: 20 }).notNull(),
    note: text(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    decidedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    check(
      "interview_review_decisions_unsigned",
      sql`"id" between 0 and 4294967295 and "interviewId" between 0 and 4294967295 and "employeeId" between 0 and 4294967295`
    ),
    uniqueIndex("interview_review_decisions_interview_unique").on(table.interviewId),
  ]
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: id(),
    entityType: varchar({ length: 100 }).notNull(),
    entityId: bigint({ mode: "number" }).notNull(),
    action: varchar({ length: 100 }).notNull(),
    // Immutable actor spelling is provenance, never a relationship key.
    changedBy: varchar({ length: 255 }).notNull(),
    changedByEmployeeId: bigint({ mode: "number" }).references(() => employees.id, {
      onDelete: "restrict",
    }),
    changedAt: createdAt(),
    details: jsonb(),
  },
  () => [
    check(
      "audit_events_unsigned",
      sql`"id" between 0 and 4294967295 and "entityId" between 0 and 4294967295 and "changedByEmployeeId" between 0 and 4294967295`
    ),
  ]
);

// Capability appointments grant record scope, never a security-role upgrade.
// Actor relationships use immutable employee IDs, not directory names.
export const capabilityMobilityCoordinators = pgTable(
  "capability_mobility_coordinators",
  {
    employeeId: bigint({ mode: "number" })
      .primaryKey()
      .references(() => employees.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
  },
  () => [
    check(
      "capability_mobility_coordinators_unsigned",
      sql`"employeeId" between 0 and 4294967295 and "createdByEmployeeId" between 0 and 4294967295`
    ),
  ]
);

export const capabilityMobilityCoordinatorDepartments = pgTable(
  "capability_mobility_coordinator_departments",
  {
    employeeId: bigint({ mode: "number" }).notNull(),
    orgUnitId: bigint({ mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "mobility_coordinator_departments_pk",
      columns: [table.employeeId, table.orgUnitId],
    }),
    foreignKey({
      name: "mobility_coordinator_departments_appointment_fk",
      columns: [table.employeeId],
      foreignColumns: [capabilityMobilityCoordinators.employeeId],
    }).onDelete("cascade"),
    foreignKey({
      name: "mobility_coordinator_departments_unit_fk",
      columns: [table.orgUnitId],
      foreignColumns: [orgUnits.id],
    }).onDelete("restrict"),
    index("mobility_coordinator_departments_unit_idx").on(table.orgUnitId),
  ]
);

export const capabilityScaleVersions = pgTable(
  "capability_scale_versions",
  {
    id: id(),
    revision: bigint({ mode: "number" }).notNull(),
    state: varchar({ length: 20 }).$type<CapabilityDefinitionState>().notNull().default("draft"),
    levels: jsonb().$type<ProficiencyLevel[]>().notNull(),
    publishedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    publishedByEmployeeId: bigint({ mode: "number" }).references(() => employees.id, {
      onDelete: "restrict",
    }),
    createdAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    updatedAt: createdAt(),
    version: bigint({ mode: "number" }).notNull().default(1),
  },
  (table) => [
    check(
      "capability_scale_versions_unsigned",
      sql`"id" between 0 and 4294967295 and "revision" between 0 and 4294967295 and "publishedByEmployeeId" between 0 and 4294967295 and "createdByEmployeeId" between 0 and 4294967295 and "version" between 0 and 4294967295`
    ),
    uniqueIndex("capability_scale_versions_revision_unique").on(table.revision),
  ]
);

export const capabilityCriteria = pgTable(
  "capability_criteria",
  {
    id: id(),
    disciplineId: bigint({ mode: "number" })
      .notNull()
      .references(() => disciplines.id, { onDelete: "restrict" }),
    code: nameVarchar({ length: 50 }).notNull(),
    name: nameVarchar({ length: 200 }).notNull(),
    description: text().notNull(),
    scaleVersionId: bigint({ mode: "number" })
      .notNull()
      .references(() => capabilityScaleVersions.id, { onDelete: "restrict" }),
    anchors: jsonb().$type<CriterionSnapshot["anchors"]>().notNull(),
    // Definition compatibility and optimistic concurrency are independent.
    revision: bigint({ mode: "number" }).notNull().default(1),
    archivedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    createdAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    updatedAt: createdAt(),
    version: bigint({ mode: "number" }).notNull().default(1),
  },
  (table) => [
    check(
      "capability_criteria_unsigned",
      sql`"id" between 0 and 4294967295 and "disciplineId" between 0 and 4294967295 and "scaleVersionId" between 0 and 4294967295 and "revision" between 0 and 4294967295 and "createdByEmployeeId" between 0 and 4294967295 and "version" between 0 and 4294967295`
    ),
    uniqueIndex("capability_criteria_discipline_code_unique").on(table.disciplineId, table.code),
  ]
);

export const competencyFrameworkVersions = pgTable(
  "competency_framework_versions",
  {
    id: id(),
    competencyId: bigint({ mode: "number" })
      .notNull()
      .references(() => competencies.id, { onDelete: "restrict" }),
    revision: bigint({ mode: "number" }).notNull(),
    state: varchar({ length: 20 }).$type<CapabilityDefinitionState>().notNull().default("draft"),
    draftKey: smallint().generatedAlwaysAs(sql`case when "state" = 'draft' then 1 else null end`),
    snapshot: jsonb().$type<FrameworkSnapshot>().notNull(),
    publishedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    publishedByEmployeeId: bigint({ mode: "number" }).references(() => employees.id, {
      onDelete: "restrict",
    }),
    createdAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    updatedAt: createdAt(),
    version: bigint({ mode: "number" }).notNull().default(1),
  },
  (table) => [
    check(
      "competency_framework_versions_unsigned",
      sql`"id" between 0 and 4294967295 and "competencyId" between 0 and 4294967295 and "revision" between 0 and 4294967295 and "draftKey" between 0 and 255 and "publishedByEmployeeId" between 0 and 4294967295 and "createdByEmployeeId" between 0 and 4294967295 and "version" between 0 and 4294967295`
    ),
    uniqueIndex("competency_framework_versions_competency_revision_unique").on(
      table.competencyId,
      table.revision
    ),
    uniqueIndex("frameworks_identity_unique").on(table.id, table.competencyId),
    uniqueIndex("frameworks_draft_unique").on(table.competencyId, table.draftKey),
  ]
);

export const competencyReviews = pgTable(
  "competency_reviews",
  {
    id: id(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    competencyId: bigint({ mode: "number" })
      .notNull()
      .references(() => competencies.id, { onDelete: "restrict" }),
    frameworkVersionId: bigint({ mode: "number" })
      .notNull()
      .references(() => competencyFrameworkVersions.id, { onDelete: "restrict" }),
    reviewerEmployeeId: bigint({ mode: "number" }).references(() => employees.id, {
      onDelete: "restrict",
    }),
    approverEmployeeId: bigint({ mode: "number" }).references(() => employees.id, {
      onDelete: "restrict",
    }),
    state: varchar({ length: 30 }).$type<ReviewState>().notNull().default("draft"),
    openKey: smallint().generatedAlwaysAs(
      sql`case when "state" in ('draft', 'self_submitted', 'reviewer_submitted') then 1 else null end`
    ),
    selfSubmittedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    reviewerSubmittedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    decidedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    decidedByEmployeeId: bigint({ mode: "number" }).references(() => employees.id, {
      onDelete: "restrict",
    }),
    decisionReason: text(),
    belowTargetCriterionIds: jsonb()
      .$type<number[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    updatedAt: createdAt(),
    version: bigint({ mode: "number" }).notNull().default(1),
  },
  (table) => [
    check(
      "competency_reviews_unsigned",
      sql`"id" between 0 and 4294967295 and "employeeId" between 0 and 4294967295 and "competencyId" between 0 and 4294967295 and "frameworkVersionId" between 0 and 4294967295 and "reviewerEmployeeId" between 0 and 4294967295 and "approverEmployeeId" between 0 and 4294967295 and "openKey" between 0 and 255 and "decidedByEmployeeId" between 0 and 4294967295 and "createdByEmployeeId" between 0 and 4294967295 and "version" between 0 and 4294967295`
    ),
    uniqueIndex("reviews_identity_unique").on(table.id, table.employeeId, table.competencyId),
    uniqueIndex("reviews_owner_unique").on(table.id, table.employeeId),
    uniqueIndex("reviews_open_unique").on(table.employeeId, table.competencyId, table.openKey),
    foreignKey({
      name: "reviews_framework_competency_fk",
      columns: [table.frameworkVersionId, table.competencyId],
      foreignColumns: [competencyFrameworkVersions.id, competencyFrameworkVersions.competencyId],
    }).onDelete("restrict"),
    index("competency_reviews_employee_state_idx").on(table.employeeId, table.state),
    index("competency_reviews_reviewer_state_idx").on(table.reviewerEmployeeId, table.state),
    index("competency_reviews_approver_state_idx").on(table.approverEmployeeId, table.state),
    index("competency_reviews_competency_state_idx").on(table.competencyId, table.state),
  ]
);

export const competencyAssessments = pgTable(
  "competency_assessments",
  {
    id: id(),
    reviewId: bigint({ mode: "number" })
      .notNull()
      .references(() => competencyReviews.id, { onDelete: "restrict" }),
    phase: nameVarchar({ length: 20 }).$type<AssessmentPhase>().notNull(),
    authorEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    attempt: bigint({ mode: "number" }).notNull().default(1),
    answers: jsonb()
      .$type<AssessmentAnswer[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    submittedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    supersededAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    currentKey: smallint().generatedAlwaysAs(
      sql`case when "supersededAt" is null then 1 else null end`
    ),
    createdAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    updatedAt: createdAt(),
    version: bigint({ mode: "number" }).notNull().default(1),
  },
  (table) => [
    check(
      "competency_assessments_unsigned",
      sql`"id" between 0 and 4294967295 and "reviewId" between 0 and 4294967295 and "authorEmployeeId" between 0 and 4294967295 and "attempt" between 0 and 4294967295 and "currentKey" between 0 and 255 and "createdByEmployeeId" between 0 and 4294967295 and "version" between 0 and 4294967295`
    ),
    uniqueIndex("competency_assessments_review_phase_attempt_unique").on(
      table.reviewId,
      table.phase,
      table.attempt
    ),
    uniqueIndex("assessments_current_unique").on(table.reviewId, table.phase, table.currentKey),
  ]
);

export const historicalCompetencyAssessments = pgTable(
  "historical_competency_assessments",
  {
    id: id(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    competencyId: bigint({ mode: "number" })
      .notNull()
      .references(() => competencies.id, { onDelete: "restrict" }),
    frameworkVersionId: bigint({ mode: "number" }).notNull(),
    assessmentDate: date({ mode: "string" }).notNull(),
    assessorEmployeeId: bigint({ mode: "number" }).references(() => employees.id, {
      onDelete: "restrict",
    }),
    assessorLabel: varchar({ length: 200 }).notNull(),
    sourceFilename: varchar({ length: 205 }).notNull(),
    fileHash: varchar({ length: 64 }).notNull(),
    contentHash: varchar({ length: 64 }).notNull(),
    sourceQualification: varchar({ length: 200 }),
    selfAnswers: jsonb().$type<AssessmentAnswer[]>().notNull(),
    assessorAnswers: jsonb().$type<AssessmentAnswer[]>().notNull(),
    sourceRows: jsonb().$type<HistoricalSourceRow[]>().notNull(),
    importedAt: createdAt(),
    importedByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
  },
  (table) => [
    check(
      "historical_competency_assessments_unsigned",
      sql`"id" between 0 and 4294967295 and "employeeId" between 0 and 4294967295 and "competencyId" between 0 and 4294967295 and "frameworkVersionId" between 0 and 4294967295 and "assessorEmployeeId" between 0 and 4294967295 and "importedByEmployeeId" between 0 and 4294967295`
    ),
    uniqueIndex("historical_assessment_date_unique").on(
      table.employeeId,
      table.competencyId,
      table.assessmentDate
    ),
    uniqueIndex("historical_assessment_identity_unique").on(
      table.id,
      table.employeeId,
      table.competencyId
    ),
    check("historical_self_array", sql`jsonb_typeof("selfAnswers") = 'array'`),
    check("historical_assessor_array", sql`jsonb_typeof("assessorAnswers") = 'array'`),
    check("historical_source_array", sql`jsonb_typeof("sourceRows") = 'array'`),
    foreignKey({
      name: "historical_framework_identity_fk",
      columns: [table.frameworkVersionId, table.competencyId],
      foreignColumns: [competencyFrameworkVersions.id, competencyFrameworkVersions.competencyId],
    }).onDelete("restrict"),
  ]
);

export const historicalCapabilityMappings = pgTable(
  "historical_capability_mappings",
  {
    id: id(),
    disciplineId: bigint({ mode: "number" })
      .notNull()
      .references(() => disciplines.id, { onDelete: "restrict" }),
    name: nameVarchar({ length: 100 }).notNull(),
    mapping: jsonb().$type<HistoricalMapping>().notNull(),
    version: bigint({ mode: "number" }).notNull().default(1),
    updatedAt: createdAt(),
    updatedByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
  },
  (table) => [
    check(
      "historical_capability_mappings_unsigned",
      sql`"id" between 0 and 4294967295 and "disciplineId" between 0 and 4294967295 and "version" between 0 and 4294967295 and "updatedByEmployeeId" between 0 and 4294967295`
    ),
    uniqueIndex("historical_mapping_name_unique").on(table.disciplineId, table.name),
  ]
);

export const employeeCompetencyAwards = pgTable(
  "employee_competency_awards",
  {
    id: id(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    competencyId: bigint({ mode: "number" })
      .notNull()
      .references(() => competencies.id, { onDelete: "restrict" }),
    reviewId: bigint({ mode: "number" }).references(() => competencyReviews.id, {
      onDelete: "restrict",
    }),
    historicalAssessmentId: bigint({ mode: "number" }),
    awardedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }).notNull(),
    awardedByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    revokedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    activeKey: smallint().generatedAlwaysAs(
      sql`case when "revokedAt" is null then 1 else null end`
    ),
    revokedByEmployeeId: bigint({ mode: "number" }).references(() => employees.id, {
      onDelete: "restrict",
    }),
    revocationReason: text(),
    createdAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    updatedAt: createdAt(),
    version: bigint({ mode: "number" }).notNull().default(1),
  },
  (table) => [
    check(
      "employee_competency_awards_unsigned",
      sql`"id" between 0 and 4294967295 and "employeeId" between 0 and 4294967295 and "competencyId" between 0 and 4294967295 and "reviewId" between 0 and 4294967295 and "historicalAssessmentId" between 0 and 4294967295 and "awardedByEmployeeId" between 0 and 4294967295 and "activeKey" between 0 and 255 and "revokedByEmployeeId" between 0 and 4294967295 and "createdByEmployeeId" between 0 and 4294967295 and "version" between 0 and 4294967295`
    ),
    uniqueIndex("employee_competency_awards_review_unique").on(table.reviewId),
    uniqueIndex("awards_historical_source_unique").on(table.historicalAssessmentId),
    check(
      "awards_exact_source",
      sql`("reviewId" is not null) <> ("historicalAssessmentId" is not null)`
    ),
    foreignKey({
      name: "awards_historical_identity_fk",
      columns: [table.historicalAssessmentId, table.employeeId, table.competencyId],
      foreignColumns: [
        historicalCompetencyAssessments.id,
        historicalCompetencyAssessments.employeeId,
        historicalCompetencyAssessments.competencyId,
      ],
    }).onDelete("restrict"),
    uniqueIndex("awards_active_unique").on(table.employeeId, table.competencyId, table.activeKey),
    foreignKey({
      name: "awards_review_identity_fk",
      columns: [table.reviewId, table.employeeId, table.competencyId],
      foreignColumns: [
        competencyReviews.id,
        competencyReviews.employeeId,
        competencyReviews.competencyId,
      ],
    }).onDelete("restrict"),
    index("employee_competency_awards_employee_competency_revoked_idx").on(
      table.employeeId,
      table.competencyId,
      table.revokedAt
    ),
  ]
);

export const capabilityCareerTargets = pgTable(
  "capability_career_targets",
  {
    id: id(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    competencyId: bigint({ mode: "number" })
      .notNull()
      .references(() => competencies.id, { onDelete: "restrict" }),
    targetDate: date({ mode: "string" }),
    state: varchar({ length: 20 }).$type<CareerTargetState>().notNull().default("active"),
    createdAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    updatedAt: createdAt(),
    version: bigint({ mode: "number" }).notNull().default(1),
  },
  (table) => [
    check(
      "capability_career_targets_unsigned",
      sql`"id" between 0 and 4294967295 and "employeeId" between 0 and 4294967295 and "competencyId" between 0 and 4294967295 and "createdByEmployeeId" between 0 and 4294967295 and "version" between 0 and 4294967295`
    ),
    uniqueIndex("capability_career_targets_employee_competency_unique").on(
      table.employeeId,
      table.competencyId
    ),
    uniqueIndex("targets_owner_unique").on(table.id, table.employeeId),
  ]
);

export const capabilitySkillCategories = pgTable(
  "capability_skill_categories",
  {
    id: id(),
    name: nameVarchar({ length: 150 }).notNull(),
    active: boolean().notNull().default(true),
    version: bigint({ mode: "number" }).notNull().default(1),
    createdAt: createdAt(),
    updatedAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
  },
  (table) => [
    uniqueIndex("capability_skill_categories_name_unique").on(table.name),
    check("capability_skill_categories_name", sql`length(btrim(${table.name})) > 0`),
    check(
      "capability_skill_categories_unsigned",
      sql`${table.id} between 0 and 4294967295 and ${table.version} between 1 and 4294967295 and ${table.createdByEmployeeId} between 0 and 4294967295`
    ),
  ]
);

export const capabilitySkillItems = pgTable(
  "capability_skill_items",
  {
    id: id(),
    categoryId: bigint({ mode: "number" }).notNull(),
    name: nameVarchar({ length: 150 }).notNull(),
    description: text().notNull(),
    active: boolean().notNull().default(true),
    version: bigint({ mode: "number" }).notNull().default(1),
    createdAt: createdAt(),
    updatedAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
  },
  (table) => [
    uniqueIndex("capability_skill_items_name_unique").on(table.name),
    index("capability_skill_items_category_idx").on(table.categoryId),
    foreignKey({
      name: "skill_items_category_fk",
      columns: [table.categoryId],
      foreignColumns: [capabilitySkillCategories.id],
    }).onDelete("restrict"),
    check("capability_skill_items_name", sql`length(btrim(${table.name})) > 0`),
    check("capability_skill_items_description", sql`length(${table.description}) <= 4000`),
    check(
      "capability_skill_items_unsigned",
      sql`${table.id} between 0 and 4294967295 and ${table.categoryId} between 0 and 4294967295 and ${table.version} between 1 and 4294967295 and ${table.createdByEmployeeId} between 0 and 4294967295`
    ),
  ]
);

export const capabilityEmployeeSkills = pgTable(
  "capability_employee_skills",
  {
    id: id(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    itemId: bigint({ mode: "number" })
      .notNull()
      .references(() => capabilitySkillItems.id, { onDelete: "restrict" }),
    relationship: varchar({ length: 20 })
      .$type<CapabilitySkillRelationship>()
      .notNull()
      .default("skill"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("capability_employee_skills_employee_item_unique").on(
      table.employeeId,
      table.itemId
    ),
    index("capability_employee_skills_item_idx").on(table.itemId),
    check(
      "capability_employee_skills_relationship",
      sql`${table.relationship} in ('skill', 'interest')`
    ),
    check(
      "capability_employee_skills_unsigned",
      sql`${table.id} between 0 and 4294967295 and ${table.employeeId} between 0 and 4294967295 and ${table.itemId} between 0 and 4294967295`
    ),
  ]
);

export const capabilitySkillRequests = pgTable(
  "capability_skill_requests",
  {
    id: id(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    categoryId: bigint({ mode: "number" }),
    name: nameVarchar({ length: 150 }).notNull(),
    reason: text().notNull(),
    state: varchar({ length: 20 })
      .$type<"pending" | "approved" | "rejected" | "superseded">()
      .notNull()
      .default("pending"),
    itemId: bigint({ mode: "number" }),
    supersededByRequestId: bigint({ mode: "number" }),
    decisionReason: text(),
    decidedByEmployeeId: bigint({ mode: "number" }).references(() => employees.id, {
      onDelete: "restrict",
    }),
    createdAt: createdAt(),
    decidedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    version: bigint({ mode: "number" }).notNull().default(1),
  },
  (table) => [
    uniqueIndex("capability_skill_requests_pending_unique")
      .on(table.employeeId, table.name)
      .where(sql`${table.state} = 'pending'`),
    uniqueIndex("capability_skill_requests_owner_unique").on(table.id, table.employeeId),
    index("capability_skill_requests_state_idx").on(table.state),
    foreignKey({
      name: "skill_requests_category_fk",
      columns: [table.categoryId],
      foreignColumns: [capabilitySkillCategories.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "skill_requests_item_fk",
      columns: [table.itemId],
      foreignColumns: [capabilitySkillItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "skill_requests_superseded_owner_fk",
      columns: [table.supersededByRequestId, table.employeeId],
      foreignColumns: [table.id, table.employeeId],
    }).onDelete("restrict"),
    check("capability_skill_requests_name", sql`length(btrim(${table.name})) > 0`),
    check(
      "capability_skill_requests_text",
      sql`length(${table.reason}) <= 4000 and length(${table.decisionReason}) <= 4000`
    ),
    check(
      "capability_skill_requests_decision",
      sql`(${table.state} = 'pending' and ${table.itemId} is null and ${table.decidedByEmployeeId} is null and ${table.decidedAt} is null and ${table.decisionReason} is null and ${table.supersededByRequestId} is null)
        or (${table.state} = 'approved' and ${table.itemId} is not null and ${table.decidedByEmployeeId} is not null and ${table.decidedAt} is not null and ${table.decisionReason} is not null and ${table.supersededByRequestId} is null)
        or (${table.state} = 'rejected' and ${table.itemId} is null and ${table.decidedByEmployeeId} is not null and ${table.decidedAt} is not null and ${table.decisionReason} is not null and length(btrim(${table.decisionReason})) > 0 and ${table.supersededByRequestId} is null)
        or (${table.state} = 'superseded' and ${table.itemId} is null and ${table.decidedByEmployeeId} is null and ${table.decidedAt} is null and ${table.decisionReason} is null and ${table.supersededByRequestId} is not null and ${table.supersededByRequestId} <> ${table.id})`
    ),
    check(
      "capability_skill_requests_unsigned",
      sql`${table.id} between 0 and 4294967295 and ${table.employeeId} between 0 and 4294967295 and ${table.categoryId} between 0 and 4294967295 and ${table.itemId} between 0 and 4294967295 and ${table.decidedByEmployeeId} between 0 and 4294967295 and ${table.version} between 1 and 4294967295 and ${table.supersededByRequestId} between 0 and 4294967295`
    ),
  ]
);

export const capabilityDevelopmentActions = pgTable(
  "capability_development_actions",
  {
    id: id(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    careerTargetId: bigint({ mode: "number" }).references(() => capabilityCareerTargets.id, {
      onDelete: "restrict",
    }),
    criterionId: bigint({ mode: "number" }).references(() => capabilityCriteria.id, {
      onDelete: "restrict",
    }),
    skillItemId: bigint({ mode: "number" }),
    reviewId: bigint({ mode: "number" }).references(() => competencyReviews.id, {
      onDelete: "restrict",
    }),
    proposedByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    title: varchar({ length: 200 }).notNull(),
    description: text().notNull(),
    dueDate: date({ mode: "string" }),
    state: varchar({ length: 20 }).$type<DevelopmentActionState>().notNull().default("planned"),
    completedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    createdAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    updatedAt: createdAt(),
    version: bigint({ mode: "number" }).notNull().default(1),
  },
  (table) => [
    check(
      "capability_development_actions_unsigned",
      sql`"id" between 0 and 4294967295 and "employeeId" between 0 and 4294967295 and "careerTargetId" between 0 and 4294967295 and "criterionId" between 0 and 4294967295 and "reviewId" between 0 and 4294967295 and "proposedByEmployeeId" between 0 and 4294967295 and "createdByEmployeeId" between 0 and 4294967295 and "version" between 0 and 4294967295`
    ),
    check(
      "capability_development_actions_skill_unsigned",
      sql`${table.skillItemId} between 0 and 4294967295`
    ),
    check(
      "capability_development_actions_skill_context",
      sql`${table.skillItemId} is null or (${table.careerTargetId} is null and ${table.criterionId} is null and ${table.reviewId} is null)`
    ),
    foreignKey({
      name: "actions_skill_item_fk",
      columns: [table.skillItemId],
      foreignColumns: [capabilitySkillItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "actions_target_owner_fk",
      columns: [table.careerTargetId, table.employeeId],
      foreignColumns: [capabilityCareerTargets.id, capabilityCareerTargets.employeeId],
    }).onDelete("restrict"),
    foreignKey({
      name: "actions_review_owner_fk",
      columns: [table.reviewId, table.employeeId],
      foreignColumns: [competencyReviews.id, competencyReviews.employeeId],
    }).onDelete("restrict"),
  ]
);

export const capabilityAssignmentExceptions = pgTable(
  "capability_assignment_exceptions",
  {
    id: id(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    startingRoleId: bigint({ mode: "number" }).references(() => roles.id, { onDelete: "restrict" }),
    startingRoleRevision: bigint({ mode: "number" }).notNull(),
    targetRoleId: bigint({ mode: "number" })
      .notNull()
      .references(() => roles.id, { onDelete: "restrict" }),
    requiredCompetencyId: bigint({ mode: "number" })
      .notNull()
      .references(() => competencies.id, { onDelete: "restrict" }),
    requiredCompetencyRevision: bigint({ mode: "number" }).notNull(),
    // Descriptive provenance only; never re-establish unverified requester authority.
    requestedBySnapshot: varchar({ length: 255 }).notNull(),
    // Historical names may be renamed/reused; null legacy ownership is unverified.
    requestedByEmployeeId: bigint({ mode: "number" }),
    requestReason: text().notNull(),
    state: varchar({ length: 20 }).$type<AssignmentExceptionState>().notNull().default("pending"),
    decidedByEmployeeId: bigint({ mode: "number" }).references(() => employees.id, {
      onDelete: "restrict",
    }),
    decisionReason: text(),
    approvedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    consumedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    createdAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    updatedAt: createdAt(),
    version: bigint({ mode: "number" }).notNull().default(1),
  },
  (table) => [
    check(
      "capability_assignment_exceptions_unsigned",
      sql`"id" between 0 and 4294967295 and "employeeId" between 0 and 4294967295 and "startingRoleId" between 0 and 4294967295 and "startingRoleRevision" between 0 and 4294967295 and "targetRoleId" between 0 and 4294967295 and "requiredCompetencyId" between 0 and 4294967295 and "requiredCompetencyRevision" between 0 and 4294967295 and "requestedByEmployeeId" between 0 and 4294967295 and "decidedByEmployeeId" between 0 and 4294967295 and "createdByEmployeeId" between 0 and 4294967295 and "version" between 0 and 4294967295`
    ),
    foreignKey({
      name: "capability_assignment_exceptions_requester_fk",
      columns: [table.requestedByEmployeeId],
      foreignColumns: [employees.id],
    }).onDelete("restrict"),
    index("capability_assignment_exceptions_employee_target_state_idx").on(
      table.employeeId,
      table.targetRoleId,
      table.state
    ),
    index("capability_assignment_exceptions_required_state_idx").on(
      table.requiredCompetencyId,
      table.state
    ),
  ]
);

export const capabilityMobilityInterests = pgTable(
  "capability_mobility_interests",
  {
    id: id(),
    employeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    roleId: bigint({ mode: "number" })
      .notNull()
      .references(() => roles.id, { onDelete: "restrict" }),
    message: text().notNull(),
    state: varchar({ length: 20 }).$type<MobilityInterestState>().notNull().default("submitted"),
    activeKey: smallint().generatedAlwaysAs(
      sql`case when "state" in ('submitted', 'acknowledged') then 1 else null end`
    ),
    coordinatorNote: text(),
    closedAt: timestamp({ withTimezone: true, mode: "date", precision: 0 }),
    createdAt: createdAt(),
    createdByEmployeeId: bigint({ mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    updatedAt: createdAt(),
    version: bigint({ mode: "number" }).notNull().default(1),
  },
  (table) => [
    check(
      "capability_mobility_interests_unsigned",
      sql`"id" between 0 and 4294967295 and "employeeId" between 0 and 4294967295 and "roleId" between 0 and 4294967295 and "activeKey" between 0 and 255 and "createdByEmployeeId" between 0 and 4294967295 and "version" between 0 and 4294967295`
    ),
    uniqueIndex("mobility_active_unique").on(table.employeeId, table.roleId, table.activeKey),
  ]
);

/** User-authored product feedback; the name snapshot survives employee removal. */
export const userFeedback = pgTable(
  "user_feedback",
  {
    id: id(),
    submissionId: varchar({ length: 36 }).notNull(),
    employeeId: bigint({ mode: "number" }).references(() => employees.id, { onDelete: "set null" }),
    submitterName: varchar({ length: 201 }).notNull(),
    notes: text().notNull(),
    pagePath: varchar({ length: 500 }).notNull(),
    themeName: varchar({ length: 64 }).notNull(),
    themeMode: varchar({ length: 8 }).notNull(),
    capturedAt: timestamp({ withTimezone: true, mode: "date", precision: 3 }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    check(
      "user_feedback_unsigned",
      sql`"id" between 0 and 4294967295 and "employeeId" between 0 and 4294967295`
    ),
    check("user_feedback_notes_length", sql`length(btrim("notes")) between 1 and 5000`),
    uniqueIndex("user_feedback_submission_unique").on(table.submissionId),
    index("user_feedback_created_idx").on(table.createdAt, table.id),
  ]
);

export const generalSettings = pgTable(
  "general_settings",
  {
    key: nameVarchar({ length: 100 }).primaryKey(),
    value: jsonb().$type<unknown>().notNull(),
    version: bigint({ mode: "number" }).notNull().default(1),
  },
  () => [check("general_settings_unsigned", sql`"version" between 0 and 4294967295`)]
);
export * from "./graduateSchema.js";
