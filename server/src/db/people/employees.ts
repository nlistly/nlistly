import {
  hasLockedDepartmentGrants,
  prepareLockedDepartmentScopes,
  scopeReviewConflict,
} from "../organisation/organisation.js";
import {
  currentOperationalScope,
  operationalEmployeePredicate,
  operationalTeamPredicate,
  operationalTransaction,
} from "../scope/operationalScope.js";
import { and, asc, eq, getTableColumns, inArray, isNull, isTable, or, sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "../schema.js";
import {
  canonicalSpecialistAssignments,
  describeAuditDetails,
  hasPermission,
} from "@nlistly/shared";
import type {
  DisciplineLeadOption,
  EmployeeHistoryEntry,
  EmployeeInput,
  EmployeeOptions,
  SecurityRole,
  SpecialistAssignment,
  SecurityAccessUpdate,
  ThemeMode,
  ThemeScheme,
} from "@nlistly/shared";
import {
  auditEvents,
  applicantNotes,
  capabilityAssignmentExceptions,
  competencies,
  disciplines,
  employees,
  employeeRoleHistory,
  employeeTeamHistory,
  interviewPanelMembers,
  locations,
  applicantProfiles,
  orgUnits,
  employeeOrgScopeGrants,
  rarRecruiters,
  rars,
  emailOutbox,
  roles,
  teams,
} from "../schema.js";
import { db as productionDb } from "../index.js";
import { lockEmployeeGraph, validateLineManager } from "./employeeReportingLines.js";
import {
  guardRoleAssignment,
  invalidateAssignmentExceptions,
  lockAssignmentPeople,
  requirePeopleEditor,
} from "../capability/capabilityExceptions.js";
import { rejectDirectPrimary } from "../../features/people/employeeInput.js";
import {
  isMobilityAppointmentEligible,
  lockMobilityRoster,
  requireMobilityChoiceForRestore,
  writeLockedMobilityDepartments,
  writeLockedDisciplineLead,
} from "../capability/capabilityAppointments.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";

type Database = typeof productionDb;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function validateEmployeePlacement(
  tx: Transaction,
  input: { orgUnitId?: number; teamId: number | null; lineManagerId?: number | null },
  existing?: { orgUnitId: number; lineManagerId: number | null }
) {
  const orgUnitId = input.orgUnitId ?? existing?.orgUnitId;
  if (!Number.isSafeInteger(orgUnitId) || !orgUnitId)
    throw new CapabilityError(
      400,
      "employee_department_required",
      "Select an explicit employee department"
    );
  const scope = currentOperationalScope();
  const manager = input.lineManagerId === undefined ? existing?.lineManagerId : input.lineManagerId;
  const changed =
    !existing ||
    orgUnitId !== existing.orgUnitId ||
    (input.lineManagerId !== undefined && manager !== existing.lineManagerId);
  if (
    !scope ||
    (changed &&
      !scope.isAdministrator &&
      !scope.orgUnitIds.includes(orgUnitId) &&
      !scope.employeeIds.includes(manager ?? 0))
  )
    throw new CapabilityError(
      403,
      "employee_placement_denied",
      "The proposed employee placement is outside your scope"
    );
  if (input.teamId !== null) {
    const [team] = await tx
      .select({ id: teams.id, orgUnitId: teams.orgUnitId })
      .from(teams)
      .where(eq(teams.id, input.teamId))
      .for("share");
    if (!team || team.orgUnitId !== orgUnitId)
      throw new CapabilityError(
        409,
        "team_department_mismatch",
        "An employee and their team must belong to the same department"
      );
  }
  const [unit] = await tx
    .select({ id: orgUnits.id })
    .from(orgUnits)
    .where(eq(orgUnits.id, orgUnitId))
    .for("share");
  if (!unit) throw new CapabilityError(400, "invalid_org_unit", "Select an existing department");
  return orgUnitId;
}

export type EmployeeRemovalResult =
  | "removed"
  | "not_found"
  | "linked_applicant"
  | "panel_member"
  | "note_author"
  | "organisation_reference";

export type EmployeeStore = {
  list: () => Promise<unknown[]>;
  options: () => Promise<EmployeeOptions>;
  create: (input: EmployeeInput, username: string) => Promise<unknown>;
  update: (id: number, input: EmployeeInput, username: string) => Promise<unknown | undefined>;
  remove: (id: number, username: string) => Promise<EmployeeRemovalResult>;
  history: (id: number) => Promise<EmployeeHistoryEntry[] | undefined>;
  findByNamecode: (namecode: string) => Promise<
    | {
        id: number;
        firstName: string;
        lastName: string;
        securityRole: SecurityRole | null;
        specialistAssignments?: SpecialistAssignment[];
        themeScheme: ThemeScheme;
        themeMode: ThemeMode;
      }
    | undefined
  >;
  findById: (id: number) => Promise<
    | {
        id: number;
        firstName: string;
        lastName: string;
        securityRole: SecurityRole | null;
        roleId: number | null;
      }
    | undefined
  >;
  listDisciplineLeadOptions: () => Promise<DisciplineLeadOption[]>;
  /** Recheck administrator/self-edit authority under employee locks; commit role and audit together. */
  setSecurityRole: (
    employeeId: number,
    securityRole: SecurityRole | null,
    username: string,
    accessUpdate?: SecurityAccessUpdate
  ) => Promise<unknown | undefined>;
  /** Share security-role writer locks and recheck self-edit/privilege ceilings before an atomic audit. */
  setDisabled: (
    employeeId: number,
    disabled: boolean,
    username: string
  ) => Promise<unknown | undefined>;
  /** Self-service only; username is the authenticated actor's namecode. */
  setTheme: (
    employeeId: number,
    scheme: ThemeScheme,
    mode: ThemeMode,
    username: string
  ) => Promise<unknown | undefined>;
};

export async function recordTeamChange(
  db: Database | Transaction,
  employeeId: number,
  teamId: number | null
) {
  await db
    .update(employeeTeamHistory)
    .set({ endedAt: new Date() })
    .where(
      and(eq(employeeTeamHistory.employeeId, employeeId), isNull(employeeTeamHistory.endedAt))
    );
  if (teamId !== null) {
    await db.insert(employeeTeamHistory).values({
      employeeId,
      teamId,
      startedAt: new Date(),
      createdByEmployeeId: currentOperationalScope()!.actorEmployeeId,
    });
  }
}

async function recordRoleChange(
  db: Database | Transaction,
  employeeId: number,
  roleId: number | null
) {
  await db
    .update(employeeRoleHistory)
    .set({ endedAt: new Date() })
    .where(
      and(eq(employeeRoleHistory.employeeId, employeeId), isNull(employeeRoleHistory.endedAt))
    );
  if (roleId !== null) {
    await db.insert(employeeRoleHistory).values({
      employeeId,
      roleId,
      startedAt: new Date(),
      createdByEmployeeId: currentOperationalScope()!.actorEmployeeId,
    });
  }
}

async function validateEmployeeLocation(tx: Transaction, id: number | null | undefined) {
  if (id === null || id === undefined) return;
  const [location] = await tx
    .select({ id: locations.id })
    .from(locations)
    .where(eq(locations.id, id))
    .for("share");
  if (!location) throw new CapabilityError(400, "invalid_location", "Select an existing location");
}

export function createEmployeeStore(db: Database = productionDb): EmployeeStore {
  const { specialistAssignments: _privateAssignments, ...employeeFields } =
    getTableColumns(employees);
  return {
    async list() {
      return db
        .select({
          id: employees.id,
          orgUnitId: employees.orgUnitId,
          orgUnitName: orgUnits.name,
          namecode: employees.namecode,
          email: employees.email,
          firstName: employees.firstName,
          lastName: employees.lastName,
          teamId: employees.teamId,
          roleId: employees.roleId,
          competencyId: employees.competencyId,
          lineManagerId: employees.lineManagerId,
          competencyName: competencies.name,
          locationId: employees.locationId,
          teamName: teams.name,
          roleName: roles.name,
          locationName: locations.name,
          securityRole: employees.securityRole,
          ...(currentOperationalScope()?.isAdministrator
            ? { specialistAssignments: employees.specialistAssignments }
            : {}),
          disabled: employees.disabled,
        })
        .from(employees)
        .innerJoin(orgUnits, eq(employees.orgUnitId, orgUnits.id))
        .leftJoin(teams, eq(employees.teamId, teams.id))
        .leftJoin(roles, eq(employees.roleId, roles.id))
        .leftJoin(competencies, eq(employees.competencyId, competencies.id))
        .leftJoin(locations, eq(employees.locationId, locations.id))
        .where(operationalEmployeePredicate())
        .orderBy(asc(employees.lastName), asc(employees.firstName));
    },
    async options() {
      const [teamRows, roleRows, locationRows, competencyRows] = await Promise.all([
        db
          .select({ id: teams.id, name: teams.name, orgUnitId: teams.orgUnitId })
          .from(teams)
          .where(operationalTeamPredicate())
          .orderBy(asc(teams.name)),
        db.select({ id: roles.id, name: roles.name }).from(roles).orderBy(asc(roles.name)),
        db
          .select({ id: locations.id, name: locations.name })
          .from(locations)
          .orderBy(asc(locations.name)),
        db
          .select({
            id: competencies.id,
            name: competencies.name,
            disciplineId: competencies.disciplineId,
            disciplineName: disciplines.name,
          })
          .from(competencies)
          .leftJoin(disciplines, eq(competencies.disciplineId, disciplines.id))
          .orderBy(asc(disciplines.name), asc(competencies.name)),
      ]);
      return {
        teams: teamRows,
        roles: roleRows,
        locations: locationRows,
        competencies: competencyRows,
      };
    },
    async create(input, username) {
      rejectDirectPrimary(input);

      return operationalTransaction(db, username, "manage:people", async (transaction) => {
        if (input.lineManagerId !== undefined)
          validateLineManager(await lockEmployeeGraph(transaction), undefined, input.lineManagerId);
        await validateEmployeeLocation(transaction, input.locationId);
        const orgUnitId = await validateEmployeePlacement(transaction, input);
        if (input.roleId != null) {
          const [role] = await transaction
            .select({ id: roles.id })
            .from(roles)
            .where(eq(roles.id, input.roleId))
            .for("share");
          if (!role) throw new CapabilityError(409, "role_not_found", "Select an existing role");
        }
        const [result] = await transaction
          .insert(employees)
          .values({ ...input, orgUnitId })
          .returning({ id: employees.id });
        const id = result.id;
        await recordTeamChange(transaction, id, input.teamId);
        await recordRoleChange(transaction, id, input.roleId);
        await transaction.insert(auditEvents).values({
          entityType: "employee",
          entityId: id,
          action: "created",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
          details: input,
        });
        const [employee] = await transaction
          .select(employeeFields)
          .from(employees)
          .where(eq(employees.id, id));
        return employee;
      });
    },
    async update(id, input, username) {
      rejectDirectPrimary(input);
      return operationalTransaction(
        db,
        username,
        "manage:people",
        async (transaction) => {
          const graph =
            input.lineManagerId !== undefined ? await lockEmployeeGraph(transaction) : undefined;
          const [found] = await transaction
            .select({ id: employees.id })
            .from(employees)
            .where(and(eq(employees.id, id), operationalEmployeePredicate()));
          if (!found) return undefined;
          const { actor, subject: existing } = await lockAssignmentPeople(
            transaction,
            username,
            id
          );
          requirePeopleEditor(actor, existing);
          // Identity changes require the literal administrator tier, freshly
          // resolved under the same employee locks as other authority writers.
          // An omitted optional email is a no-op, not an instruction to clear it.
          if (
            actor.securityRole !== "admin" &&
            (input.namecode !== existing.namecode ||
              (input.email !== undefined && input.email !== existing.email))
          )
            throw new CapabilityError(
              403,
              "employee_identity_edit_denied",
              "Only administrators can change an existing employee's namecode or email"
            );
          await validateEmployeeLocation(transaction, input.locationId);
          await validateEmployeePlacement(transaction, input, existing);
          if (graph && input.lineManagerId !== undefined)
            validateLineManager(graph, id, input.lineManagerId);
          const roleChanged = existing.roleId !== input.roleId;
          if (roleChanged) await guardRoleAssignment(transaction, existing, input.roleId, username);
          await transaction
            .update(employees)
            .set({
              ...input,
              ...(roleChanged
                ? { roleAssignmentRevision: existing.roleAssignmentRevision + 1 }
                : {}),
            })
            .where(eq(employees.id, id));
          if (existing.teamId !== input.teamId)
            await recordTeamChange(transaction, id, input.teamId);
          if (existing.roleId !== input.roleId)
            await recordRoleChange(transaction, id, input.roleId);
          if (roleChanged)
            await invalidateAssignmentExceptions(
              transaction,
              eq(capabilityAssignmentExceptions.employeeId, id),
              username,
              "assignment_changed"
            );
          const [updated] = await transaction
            .select(employeeFields)
            .from(employees)
            .where(eq(employees.id, id));
          await transaction.insert(auditEvents).values({
            entityType: "employee",
            entityId: id,
            action: "updated",
            changedBy: username,
            changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
            details: { before: { ...existing, specialistAssignments: undefined }, after: updated },
          });
          return updated;
        },
        { isolationLevel: "read committed" }
      );
    },
    async remove(id, username) {
      return operationalTransaction(db, username, "delete:people", async (transaction) => {
        const [existing] = await transaction
          .select()
          .from(employees)
          .where(and(eq(employees.id, id), operationalEmployeePredicate()))
          .for("update");
        if (existing?.id === currentOperationalScope()?.actorEmployeeId)
          throw new CapabilityError(
            403,
            "self_edit_denied",
            "You cannot delete your own employee record"
          );
        if (!existing) return "not_found";
        const [assignment] = await transaction
          .select({ id: applicantProfiles.id })
          .from(applicantProfiles)
          .where(eq(applicantProfiles.employeeId, id))
          .limit(1);
        if (assignment) return "linked_applicant";
        const [panel] = await transaction
          .select({ id: interviewPanelMembers.id })
          .from(interviewPanelMembers)
          .where(eq(interviewPanelMembers.employeeId, id))
          .limit(1);
        if (panel) return "panel_member";
        const [note] = await transaction
          .select({ id: applicantNotes.id })
          .from(applicantNotes)
          .where(eq(applicantNotes.employeeId, id))
          .limit(1);
        if (note) return "note_author";
        const references = [
          [employees, employees.lineManagerId],
          [rars, rars.hiringManagerEmployeeId],
          [rarRecruiters, rarRecruiters.employeeId],
          [employeeOrgScopeGrants, employeeOrgScopeGrants.employeeId],
          [emailOutbox, emailOutbox.recipientId],
        ] as const;
        for (const [table, column] of references) {
          const [reference] = await transaction
            .select({ value: column })
            .from(table)
            .where(eq(column, id))
            .limit(1);
          if (reference) return "organisation_reference";
        }
        // Legacy subjects may be retained without physical FKs, but deleting
        // another current subject must not create more orphaned history.
        for (const table of [employeeRoleHistory, employeeTeamHistory]) {
          const [retained] = await transaction
            .select({ value: table.employeeId })
            .from(table)
            .where(eq(table.employeeId, id))
            .limit(1);
          if (retained)
            throw new CapabilityError(
              409,
              "employee_history_retained",
              "This employee has retained workforce assignment history and cannot be deleted. Disable the employee instead to preserve their history."
            );
        }
        // Include capability and configuration authorship, not just recruitment.
        // Follow actual employee FKs so newly retained history cannot turn a
        // domain-level conflict into an opaque database constraint failure.
        for (const table of Object.values(schema).filter(isTable)) {
          for (const foreignKey of getTableConfig(table).foreignKeys) {
            const reference = foreignKey.reference();
            if (reference.foreignTable !== employees) continue;
            const column = reference.columns[0];
            if (!column || reference.columns.length !== 1) continue;
            const [retained] = await transaction
              .select({ value: column })
              .from(table)
              .where(eq(column, id))
              .limit(1);
            if (retained)
              throw new CapabilityError(
                409,
                "employee_history_retained",
                "This employee is referenced by retained workforce, recruitment, capability or configuration records and cannot be deleted. Disable the employee instead to preserve their history."
              );
          }
        }
        await transaction.delete(employees).where(eq(employees.id, id));
        await transaction.insert(auditEvents).values({
          entityType: "employee",
          entityId: id,
          action: "deleted",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
          details: existing,
        });
        return "removed";
      });
    },
    async history(id) {
      const [existing] = await db
        .select()
        .from(employees)
        .where(and(eq(employees.id, id), operationalEmployeePredicate()));
      if (!existing) return undefined;

      const [events, teamHistory, roleHistory] = await Promise.all([
        db
          .select()
          .from(auditEvents)
          .where(and(eq(auditEvents.entityType, "employee"), eq(auditEvents.entityId, id))),
        db
          .select({
            teamName: teams.name,
            startedAt: employeeTeamHistory.startedAt,
            createdByEmployeeId: employeeTeamHistory.createdByEmployeeId,
            createdByFirstName: employees.firstName,
            createdByLastName: employees.lastName,
          })
          .from(employeeTeamHistory)
          .innerJoin(employees, eq(employeeTeamHistory.createdByEmployeeId, employees.id))
          .leftJoin(teams, eq(employeeTeamHistory.teamId, teams.id))
          .where(eq(employeeTeamHistory.employeeId, id)),
        db
          .select({
            roleName: roles.name,
            startedAt: employeeRoleHistory.startedAt,
            createdByEmployeeId: employeeRoleHistory.createdByEmployeeId,
            createdByFirstName: employees.firstName,
            createdByLastName: employees.lastName,
          })
          .from(employeeRoleHistory)
          .innerJoin(employees, eq(employeeRoleHistory.createdByEmployeeId, employees.id))
          .leftJoin(roles, eq(employeeRoleHistory.roleId, roles.id))
          .where(eq(employeeRoleHistory.employeeId, id)),
      ]);

      const entries: EmployeeHistoryEntry[] = [];

      for (const event of events) {
        const description =
          event.action === "created"
            ? "Employee record created."
            : event.action === "updated"
              ? "Employee details updated."
              : event.action === "deleted"
                ? "Employee record deleted."
                : `Employee ${event.action}.`;

        entries.push({
          type:
            event.action === "created" || event.action === "updated" || event.action === "deleted"
              ? event.action
              : "updated",
          occurredAt: event.changedAt.toISOString(),
          description,
          changedBy: event.changedBy,
          changedByEmployeeId: event.changedByEmployeeId,
          details: describeAuditDetails(
            event.action === "security_role_changed" &&
              !currentOperationalScope()?.isAdministrator &&
              event.details &&
              typeof event.details === "object"
              ? {
                  before: (event.details as Record<string, unknown>).before,
                  after: (event.details as Record<string, unknown>).after,
                }
              : event.details
          ),
        });
      }

      for (const row of teamHistory) {
        entries.push({
          type: "team_changed",
          occurredAt: row.startedAt.toISOString(),
          description: row.teamName ? `Assigned to team "${row.teamName}".` : "Removed from team.",
          changedBy: `${row.createdByFirstName} ${row.createdByLastName}`.trim(),
          changedByEmployeeId: row.createdByEmployeeId,
          details: [`team: ${row.teamName ?? "(none)"}`],
        });
      }

      for (const row of roleHistory) {
        entries.push({
          type: "role_changed",
          occurredAt: row.startedAt.toISOString(),
          description: row.roleName ? `Assigned to role "${row.roleName}".` : "Removed from role.",
          changedBy: `${row.createdByFirstName} ${row.createdByLastName}`.trim(),
          changedByEmployeeId: row.createdByEmployeeId,
          details: [`role: ${row.roleName ?? "(none)"}`],
        });
      }

      entries.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
      return entries;
    },
    async findById(id) {
      const [employee] = await db
        .select({
          id: employees.id,
          firstName: employees.firstName,
          lastName: employees.lastName,
          securityRole: sql<SecurityRole | null>`${employees.securityRole}`,
          // The JOB role (roles.id), not the security role above.
          roleId: employees.roleId,
        })
        .from(employees)
        .where(and(eq(employees.id, id), operationalEmployeePredicate()));
      return employee;
    },
    async findByNamecode(namecode) {
      const [employee] = await db
        .select({
          id: employees.id,
          namecode: employees.namecode,
          disabled: employees.disabled,
          firstName: employees.firstName,
          lastName: employees.lastName,
          // Plain text is typed at the boundary; hasPermission denies unknown roles.
          securityRole: sql<SecurityRole | null>`${employees.securityRole}`,
          specialistAssignments: employees.specialistAssignments,
          themeScheme: sql<ThemeScheme>`${employees.themeScheme}`,
          themeMode: sql<ThemeMode>`${employees.themeMode}`,
        })
        .from(employees)
        .where(eq(employees.namecode, namecode));
      // Identity matches case only, never accents/padding; deny inactive accounts even before scope middleware.
      if (
        !namecode ||
        !employee ||
        employee.disabled ||
        employee.namecode?.toLowerCase() !== namecode.toLowerCase()
      )
        return undefined;
      const { namecode: _storedNamecode, disabled: _disabled, ...profile } = employee;
      return profile;
    },
    async listDisciplineLeadOptions() {
      const rows = await db
        .select({
          disciplineId: disciplines.id,
          name: disciplines.name,
          leadEmployeeId: disciplines.leadEmployeeId,
          firstName: employees.firstName,
          lastName: employees.lastName,
        })
        .from(disciplines)
        .leftJoin(employees, eq(employees.id, disciplines.leadEmployeeId))
        .orderBy(asc(disciplines.name), asc(disciplines.id));
      return rows.map(({ firstName, lastName, ...row }) => ({
        ...row,
        leadName: firstName === null ? null : `${firstName} ${lastName}`,
      }));
    },
    async setSecurityRole(employeeId, securityRole, username, accessUpdate) {
      // A supplied prior role is checked again under lock. Without a snapshot,
      // conservatively take the mutex for any potentially app-enabling write.
      const lockRoster =
        accessUpdate?.mobilityCoordinator ||
        (hasPermission(securityRole, "view:capability") &&
          (!accessUpdate || !hasPermission(accessUpdate.expected.securityRole, "view:capability")));
      return operationalTransaction(
        db,
        username,
        "manage:security",
        async (transaction) => {
          const { actor, subject: existing } = await lockAssignmentPeople(
            transaction,
            username,
            employeeId
          );
          if (actor.securityRole !== "admin")
            throw new CapabilityError(
              403,
              "security_access_denied",
              "Security administration required"
            );
          requirePeopleEditor(actor, existing);
          const priorAssignments = existing.specialistAssignments;
          if (accessUpdate) {
            const { expected } = accessUpdate;
            if (
              expected.securityRole !== existing.securityRole ||
              JSON.stringify(canonicalSpecialistAssignments(expected.specialistAssignments)) !==
                JSON.stringify(canonicalSpecialistAssignments(priorAssignments))
            )
              throw new CapabilityError(
                409,
                "security_access_conflict",
                "Employee access changed since you opened the editor. Reload the page and review the current access before trying again."
              );
          }
          const departmentScopes = accessUpdate?.departmentScopes;
          const applyDepartmentScopes = departmentScopes
            ? await prepareLockedDepartmentScopes(
                transaction,
                employeeId,
                departmentScopes.selected,
                username,
                actor.employeeId,
                departmentScopes.expected,
                departmentScopes.review
              )
            : undefined;
          if (
            !departmentScopes &&
            securityRole !== existing.securityRole &&
            hasPermission(securityRole, "view:org") &&
            (await hasLockedDepartmentGrants(transaction, employeeId))
          )
            throw scopeReviewConflict();
          const mobilityEligible = isMobilityAppointmentEligible(existing, securityRole);
          if (
            !accessUpdate?.mobilityCoordinator &&
            mobilityEligible &&
            !hasPermission(existing.securityRole as SecurityRole | null, "view:capability")
          )
            await requireMobilityChoiceForRestore(transaction, employeeId);
          const specialistAssignments =
            securityRole === null ? [] : (accessUpdate?.specialistAssignments ?? priorAssignments);
          const units = [...new Set(specialistAssignments.flatMap((item) => item.departmentIds))];
          if (
            units.length &&
            (
              await transaction
                .select({ id: orgUnits.id })
                .from(orgUnits)
                .where(inArray(orgUnits.id, units))
            ).length !== units.length
          )
            throw new CapabilityError(
              400,
              "invalid_specialist_department",
              "Choose existing departments."
            );
          if (
            specialistAssignments.some(
              (item) =>
                item.scope === "legacy" &&
                !priorAssignments.some((old) => old.role === item.role && old.scope === "legacy")
            )
          )
            throw new CapabilityError(
              400,
              "invalid_legacy_scope",
              "Legacy scope can only be retained."
            );
          if (accessUpdate?.mobilityCoordinator) {
            await writeLockedMobilityDepartments(
              transaction,
              employeeId,
              accessUpdate.mobilityCoordinator,
              mobilityEligible,
              username,
              actor.employeeId
            );
          }
          const disciplineLead = accessUpdate?.disciplineLead;
          if (disciplineLead) {
            // Every incoming appointment locks this employee first, so no newly held
            // discipline can appear after this check. Lock matched parents before reviews.
            const expected = new Map(
              disciplineLead.expected.map(({ disciplineId, leadEmployeeId }) => [
                disciplineId,
                leadEmployeeId,
              ])
            );
            const selected = new Set(disciplineLead.selected);
            const parents = await transaction
              .select()
              .from(disciplines)
              .where(
                or(
                  eq(disciplines.leadEmployeeId, employeeId),
                  expected.size ? inArray(disciplines.id, [...expected.keys()]) : undefined
                )
              )
              .orderBy(asc(disciplines.id))
              .for("update");
            if (
              parents.length !== expected.size ||
              parents.some((row) => expected.get(row.id) !== row.leadEmployeeId) ||
              [...selected].some((id) => !expected.has(id)) ||
              parents.some((row) => row.leadEmployeeId !== employeeId && !selected.has(row.id))
            )
              throw new CapabilityError(
                409,
                "discipline_lead_conflict",
                "Discipline lead assignments changed. Reopen the editor and review the current leads."
              );
            if (
              (existing.securityRole !== null && securityRole === null && selected.size) ||
              (parents.some((row) => selected.has(row.id) && row.leadEmployeeId !== employeeId) &&
                (existing.disabled || !hasPermission(securityRole, "view:capability")))
            )
              throw new CapabilityError(
                409,
                "invalid_appointment",
                "Select an active app-enabled employee"
              );
            for (const parent of parents) {
              await writeLockedDisciplineLead(
                transaction,
                parent,
                selected.has(parent.id) ? employeeId : null,
                username,
                actor.employeeId
              );
            }
          }
          if (
            !departmentScopes ||
            securityRole !== existing.securityRole ||
            JSON.stringify(canonicalSpecialistAssignments(priorAssignments)) !==
              JSON.stringify(canonicalSpecialistAssignments(specialistAssignments))
          ) {
            await transaction
              .update(employees)
              .set({ securityRole, specialistAssignments })
              .where(eq(employees.id, employeeId));
            await transaction.insert(auditEvents).values({
              entityType: "employee",
              entityId: employeeId,
              action: "security_role_changed",
              changedBy: username,
              changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
              details: {
                before: existing.securityRole,
                after: securityRole,
                assignmentsBefore: priorAssignments,
                assignmentsAfter: specialistAssignments,
              },
            });
          }
          await applyDepartmentScopes?.();
          const [updated] = await transaction
            .select()
            .from(employees)
            .where(eq(employees.id, employeeId));
          return updated;
        },
        { isolationLevel: "read committed" },
        lockRoster ? lockMobilityRoster : undefined
      );
    },
    async setDisabled(employeeId, disabled, username) {
      return operationalTransaction(
        db,
        username,
        "manage:people",
        async (transaction) => {
          const [visible] = await transaction
            .select({ id: employees.id })
            .from(employees)
            .where(and(eq(employees.id, employeeId), operationalEmployeePredicate()));
          if (!visible) throw new CapabilityError(404, "employee_not_found", "Employee not found");
          const { actor, subject: existing } = await lockAssignmentPeople(
            transaction,
            username,
            employeeId
          );
          requirePeopleEditor(actor, existing);
          await transaction.update(employees).set({ disabled }).where(eq(employees.id, employeeId));
          await transaction.insert(auditEvents).values({
            entityType: "employee",
            entityId: employeeId,
            action: disabled ? "disabled" : "enabled",
            changedBy: username,
            changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
            details: { namecode: existing.namecode },
          });
          const [updated] = await transaction
            .select(employeeFields)
            .from(employees)
            .where(eq(employees.id, employeeId));
          return updated;
        },
        { isolationLevel: "read committed" }
      );
    },
    async setTheme(employeeId, scheme, mode, username) {
      return operationalTransaction(db, username, "view:org", async (db) => {
        if (currentOperationalScope()?.actorEmployeeId !== employeeId) return undefined;
        const [existing] = await db
          .select(employeeFields)
          .from(employees)
          .where(eq(employees.id, employeeId));
        if (!existing) return undefined;
        await db
          .update(employees)
          .set({ themeScheme: scheme, themeMode: mode })
          .where(eq(employees.id, employeeId));
        await db.insert(auditEvents).values({
          entityType: "employee",
          entityId: employeeId,
          action: "theme_changed",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
          details: {
            before: { themeScheme: existing.themeScheme, themeMode: existing.themeMode },
            after: { themeScheme: scheme, themeMode: mode },
          },
        });
        const [updated] = await db
          .select(employeeFields)
          .from(employees)
          .where(eq(employees.id, employeeId));
        return updated;
      });
    },
  };
}
