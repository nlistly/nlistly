import { and, eq, getTableColumns, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  hasAccessPermission,
  type OrgScopeSnapshot,
  type GraduateEnrolmentItem,
  type GraduatePlacementReminder,
  type GraduateWorkspace,
} from "@nlistly/shared";
import type { Database, Tx } from "../induction/common.js";
import * as s from "../schema.js";
import { graduateDepartment } from "./common.js";
import {
  currentOperationalScope,
  operationalProfilePredicate,
  withOperationalAction,
  withOperationalScope,
} from "../scope/operationalScope.js";
import { loadOrganisationScope } from "../organisation/organisation.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import {
  graduateCohortAssignmentRecorded,
  graduateInductionMatch,
  graduateInductionOrder,
  inductionCohortAssignment,
} from "./inductionCohort.js";

const g = s.graduates;
const r = s.graduateRotations;
const t = s.graduateTemplates;
const e = s.employees;
const p = s.applicantProfiles;
async function readWithGraduateScope<T>(
  reader: Database,
  actor: number,
  read: (tx: Tx, scope: OrgScopeSnapshot) => Promise<T[]>
): Promise<T[]> {
  if (currentOperationalScope()?.actorEmployeeId !== actor) return [];
  return reader.transaction(
    async (tx) => {
      const [employee] = await tx
        .select({ namecode: e.namecode })
        .from(e)
        .where(and(eq(e.id, actor), eq(e.disabled, false)));
      if (!employee?.namecode) return [];
      let scope: OrgScopeSnapshot;
      try {
        scope = await loadOrganisationScope(tx, employee.namecode);
      } catch (error) {
        if (error instanceof CapabilityError && error.status === 403) return [];
        throw error;
      }
      if (
        scope.actorEmployeeId !== actor ||
        !hasAccessPermission(scope.baseRole, "manage:graduates", scope.specialistAssignments)
      )
        return [];
      return read(tx, scope);
    },
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
}
const name = (first: string, last: string) => `${first} ${last}`.trim();

function currentInductionMembership(reader: Tx) {
  const induction = s.inductions;
  const cohort = s.inductionCohorts;
  // The display and assignment use the same source identity and run precedence.
  return reader
    .select({
      cohortId: induction.cohortId,
      cohortName: cohort.name,
      lifecycle: induction.lifecycle,
    })
    .from(induction)
    .leftJoin(cohort, eq(cohort.id, induction.cohortId))
    .where(graduateInductionMatch(g.sourceApplicationId, g.sourceEmployeeId))
    .orderBy(...graduateInductionOrder())
    .limit(1)
    .as("graduate_induction_membership");
}

export async function readGraduateWorkspace(
  tx: Tx,
  scope: OrgScopeSnapshot,
  now = new Date()
): Promise<GraduateWorkspace> {
  const administrator = scope.isAdministrator;
  const manual = alias(e, "graduate_manual_employee");
  const linked = alias(e, "graduate_linked_employee");
  const inductionMembership = currentInductionMembership(tx);
  // A profile link affects every application. Use the writer's people scope,
  // independently of the grant that made this graduate programme visible.
  const canLinkProfile =
    hasAccessPermission(scope.baseRole, "manage:applicants", scope.specialistAssignments) &&
    hasAccessPermission(scope.baseRole, "manage:people", scope.specialistAssignments)
      ? withOperationalScope(scope, () =>
          withOperationalAction("manage:people", () => operationalProfilePredicate(p.id, true))
        )
      : sql`false`;
  const rows = await tx
    .select({
      id: g.id,
      inductionCohortName: inductionMembership.cohortName,
      inductionLifecycle: inductionMembership.lifecycle,

      inductionAssignmentRecorded: graduateCohortAssignmentRecorded(g.id),
      programmeOrgUnitId: g.programmeOrgUnitId,
      templateName: g.templateName,
      placedAt: g.placedAt,
      withdrawnAt: g.withdrawnAt,
      withdrawalReason: g.withdrawalReason,
      applicationId: g.sourceApplicationId,
      sourceRarLink: s.rars.link,
      workforceId: g.workforceEmployeeId,
      linkableProfileId: sql<
        number | null
      >`case when ${g.withdrawnAt} is null and ${g.placedAt} is null
        and ${g.workforceEmployeeId} is null and ${p.employeeId} is null and ${canLinkProfile}
        then ${p.id} end`.mapWith(p.id),
      profile: { first: p.firstName, last: p.lastName },
      manual: {
        id: manual.id,
        first: manual.firstName,
        last: manual.lastName,
        disabled: manual.disabled,
      },
      linked: { id: linked.id, disabled: linked.disabled },
      finalTeamId: g.finalTeamId,
      finalOrgUnitId: g.finalOrgUnitId,
      finalManagerId: g.finalManagerId,
    })
    .from(g)
    .leftJoin(s.rarApplicants, eq(s.rarApplicants.id, g.sourceApplicationId))
    .leftJoin(s.rars, eq(s.rars.id, s.rarApplicants.rarId))
    .leftJoin(p, eq(p.id, s.rarApplicants.applicantProfileId))
    .leftJoin(manual, eq(manual.id, g.sourceEmployeeId))
    .leftJoin(linked, eq(linked.id, p.employeeId))
    .leftJoinLateral(inductionMembership, sql`true`)
    .where(graduateDepartment(g.programmeOrgUnitId, scope))
    .orderBy(g.id);
  const people = await tx
    .select({
      id: e.id,
      teamId: e.teamId,
      first: e.firstName,
      last: e.lastName,
      namecode: e.namecode,
    })
    .from(e)
    .where(and(eq(e.disabled, false), graduateDepartment(e.orgUnitId, scope)))
    .orderBy(e.lastName, e.firstName, e.id);
  const rotations = await tx
    .select({
      ...getTableColumns(r),
      leadFirst: e.firstName,
      leadLast: e.lastName,
      leadNamecode: e.namecode,
    })
    .from(r)
    .innerJoin(g, eq(g.id, r.graduateId))
    .where(graduateDepartment(g.programmeOrgUnitId, scope))
    .leftJoin(e, eq(e.id, r.leadId))
    .orderBy(r.graduateId, r.position);
  const due = new Map(
    (await listPlacementReminders(tx, now, scope)).map((row) => [row.graduateId, row.rotationId])
  );
  const rotationsByGraduate = new Map<
    number,
    GraduateWorkspace["graduates"][number]["rotations"]
  >();
  for (const {
    graduateId,
    startedAt,
    completedAt,
    leadFirst,
    leadLast,
    ...rotation
  } of rotations) {
    const list = rotationsByGraduate.get(graduateId) ?? [];
    list.push({
      ...rotation,
      startedAt: startedAt?.toISOString() ?? null,
      completedAt: completedAt?.toISOString() ?? null,
      leadName:
        leadFirst === null && leadLast === null ? null : name(leadFirst ?? "", leadLast ?? ""),
    });
    rotationsByGraduate.set(graduateId, list);
  }
  const templates = await tx
    .select()
    .from(t)
    .where(
      and(administrator ? undefined : eq(t.enabled, true), graduateDepartment(t.orgUnitId, scope))
    )
    .orderBy(t.name, t.id);
  const teams = await tx
    .select({
      id: s.teams.id,
      name: s.teams.name,
      orgUnitId: s.teams.orgUnitId,
      department: s.orgUnits.name,
    })
    .from(s.teams)
    .innerJoin(s.orgUnits, eq(s.teams.orgUnitId, s.orgUnits.id))
    .where(graduateDepartment(s.teams.orgUnitId, scope))
    .orderBy(s.orgUnits.name, s.teams.name, s.teams.id);
  const cohorts = await tx
    .select({ id: s.inductionCohorts.id, name: s.inductionCohorts.name })
    .from(s.inductionCohorts)
    .orderBy(s.inductionCohorts.name, s.inductionCohorts.id);
  const departments = await tx
    .select({ id: s.orgUnits.id, name: s.orgUnits.name })
    .from(s.orgUnits)
    .where(graduateDepartment(s.orgUnits.id, scope));
  return {
    departments,
    canConfigureTemplates: administrator,
    templates,
    teams,
    cohorts,
    employees: people.map(({ first, last, id, teamId, namecode }) => ({
      id,
      teamId,
      name: name(first, last),
      namecode,
    })),
    graduates: rows.map((row) => {
      const person = row.profile ?? row.manual;
      const employee = row.manual ?? row.linked;
      const employeeId =
        employee &&
        !employee.disabled &&
        (row.workforceId === null || row.workforceId === employee.id)
          ? employee.id
          : null;
      return {
        id: row.id,
        name: person ? name(person.first, person.last) : "Graduate",
        inductionCohortName: row.inductionCohortName,
        inductionCohortAssignment: inductionCohortAssignment(
          { sourceApplicationId: row.applicationId, withdrawnAt: row.withdrawnAt },
          row.inductionLifecycle === "open" || row.inductionLifecycle === "completed"
            ? { lifecycle: row.inductionLifecycle, assigned: row.inductionCohortName !== null }
            : null,
          row.manual?.disabled === false,
          row.inductionAssignmentRecorded
        ),
        employeeId,
        ...(row.linkableProfileId === null
          ? {}
          : { linkableApplicantProfileId: row.linkableProfileId }),
        withdrawal:
          row.withdrawnAt && row.withdrawalReason !== null
            ? { at: row.withdrawnAt.toISOString(), reason: row.withdrawalReason }
            : null,
        sourceApplicationId: row.applicationId,
        sourceRarLink: row.sourceRarLink,
        placementDueRotationId: due.get(row.id) ?? null,
        programmeOrgUnitId: row.programmeOrgUnitId,
        templateName: row.templateName,
        placedAt: row.placedAt?.toISOString() ?? null,
        placement:
          row.finalTeamId !== null && row.finalOrgUnitId !== null && row.finalManagerId !== null
            ? { teamId: row.finalTeamId, orgUnitId: row.finalOrgUnitId, leadId: row.finalManagerId }
            : null,
        rotations: rotationsByGraduate.get(row.id) ?? [],
      };
    }),
  };
}

// The first unstarted rotation owns the reminder, even when its predecessor
// is still active. Do not skip an assigned upcoming rotation to find a later gap.
async function listPlacementReminders(
  reader: Database | Tx,
  now: Date,
  scope?: OrgScopeSnapshot,
  kind: "unassigned" | "upcoming" = "unassigned"
): Promise<GraduatePlacementReminder[]> {
  const earlier = alias(r, "earlier_unstarted");
  const org = s.organisationControl;
  const today = sql`(${now.toISOString()}::timestamptz at time zone
    coalesce((select ${org.timeZone} from ${org} where ${org.id} = 1), 'UTC'))::date`;
  const rows = await reader
    .select({
      graduateId: g.id,
      rotationId: r.id,
      title: r.title,
      startsOn: r.startsOn,
      name: sql<string>`trim(concat_ws(' ', coalesce(${p.firstName}, ${e.firstName}), coalesce(${p.lastName}, ${e.lastName})))`,
    })
    .from(r)
    .innerJoin(g, eq(g.id, r.graduateId))
    .leftJoin(s.rarApplicants, eq(s.rarApplicants.id, g.sourceApplicationId))
    .leftJoin(p, eq(p.id, s.rarApplicants.applicantProfileId))
    .leftJoin(e, eq(e.id, g.sourceEmployeeId))
    .where(
      and(
        isNull(g.placedAt),
        isNull(g.withdrawnAt),
        isNull(r.startedAt),
        kind === "unassigned" ? isNull(r.leadId) : isNotNull(r.leadId),
        kind === "upcoming" ? sql`${r.startsOn} >= ${today}` : undefined,
        sql`${r.startsOn} <= ${today} + 21`,
        sql`not exists (select 1 from ${r} as ${earlier}
        where ${earlier.graduateId} = ${r.graduateId}
          and ${earlier.position} < ${r.position}
          and ${earlier.startedAt} is null)`,
        scope && graduateDepartment(g.programmeOrgUnitId, scope)
      )
    )
    .orderBy(r.startsOn, g.id);
  return rows.map(({ name, ...row }) => ({ ...row, graduateName: name || "Graduate" }));
}

export function listHomeGraduatePlacementReminders(
  reader: Database,
  actor: number,
  now: Date,
  kind: "unassigned" | "upcoming" = "unassigned"
) {
  return readWithGraduateScope(reader, actor, (tx, scope) =>
    listPlacementReminders(tx, now, scope, kind)
  );
}

export function listHomeGraduateEnrolments(
  reader: Database,
  actor: number
): Promise<GraduateEnrolmentItem[]> {
  return readWithGraduateScope(reader, actor, listGraduateEnrolments);
}

async function listGraduateEnrolments(
  reader: Tx,
  scope: OrgScopeSnapshot
): Promise<GraduateEnrolmentItem[]> {
  const manual = alias(e, "graduate_manual_employee");
  const linked = alias(e, "graduate_linked_employee");
  const induction = currentInductionMembership(reader);
  const cohorts = s.inductionCohorts;
  const rows = await reader
    .select({
      graduateId: g.id,
      name: sql<string>`trim(concat_ws(' ', coalesce(${p.firstName}, ${manual.firstName}), coalesce(${p.lastName}, ${manual.lastName})))`,
      applicationId: g.sourceApplicationId,
      templateId: g.templateId,
      linkRequired: sql<boolean>`${g.sourceApplicationId} is not null and (
        ${linked.id} is null or ${linked.disabled} or
        (${g.workforceEmployeeId} is not null and ${g.workforceEmployeeId} <> ${linked.id}))`,
      lifecycle: induction.lifecycle,

      assigned: sql<boolean>`${induction.cohortId} is not null`,
      assignmentRecorded: graduateCohortAssignmentRecorded(g.id),
      activeEmployee: sql<boolean>`${manual.disabled} is false`,
      hasCohorts: sql<boolean>`exists (select 1 from ${cohorts})`,
    })
    .from(g)
    .leftJoin(s.rarApplicants, eq(s.rarApplicants.id, g.sourceApplicationId))
    .leftJoin(p, eq(p.id, s.rarApplicants.applicantProfileId))
    .leftJoin(manual, eq(manual.id, g.sourceEmployeeId))
    .leftJoin(linked, eq(linked.id, p.employeeId))
    .leftJoinLateral(induction, sql`true`)
    .where(
      and(
        graduateDepartment(g.programmeOrgUnitId, scope),
        isNull(g.placedAt),
        isNull(g.withdrawnAt),
        or(isNotNull(g.sourceApplicationId), eq(manual.disabled, false))
      )
    )
    .orderBy(g.id);

  return rows.flatMap((row) => {
    const needs: GraduateEnrolmentItem["needs"] = [];
    if (row.linkRequired) needs.push("employee-link");
    if (row.templateId === null) needs.push("programme");
    if (
      row.hasCohorts &&
      inductionCohortAssignment(
        { withdrawnAt: null, sourceApplicationId: row.applicationId },
        row.lifecycle === "open" || row.lifecycle === "completed"
          ? { lifecycle: row.lifecycle, assigned: row.assigned }
          : null,
        row.activeEmployee,
        row.assignmentRecorded
      ) === "available"
    )
      needs.push("induction");
    return needs.length
      ? [{ graduateId: row.graduateId, graduateName: row.name || "Graduate", needs }]
      : [];
  });
}
