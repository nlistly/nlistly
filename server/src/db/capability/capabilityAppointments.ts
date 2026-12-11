import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  hasPermission,
  roleOrder,
  type CapabilityActor,
  type CapabilityAppointments,
  type CapabilityContext,
  type CapabilityEmployeeChoice,
  type SecurityRole,
  type MobilityCoordinatorUpdate,
} from "@nlistly/shared";
import { alias } from "drizzle-orm/pg-core";
import { resolveCapabilityActor } from "../../features/capability/capabilityAccess.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import { db } from "../index.js";
import {
  auditEvents,
  capabilityMobilityCoordinators,
  capabilityMobilityCoordinatorDepartments as mobilityDepartments,
  orgUnits,
  capabilityScaleVersions,
  competencies,
  competencyAssessments,
  competencyReviews,
  disciplines,
  employees,
  teams,
} from "../schema.js";
import { currentLineManagedTeams } from "./capabilityTeamScope.js";

type Database = typeof db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Reader = Database | Transaction;
const identityColumns = {
  id: employees.id,
  username: employees.namecode,
  disabled: employees.disabled,
  securityRole: sql<SecurityRole | null>`${employees.securityRole}`,
};
const invalidAppointment = () =>
  new CapabilityError(409, "invalid_appointment", "Select an active app-enabled employee");

export function isMobilityAppointmentEligible(
  person: { namecode: string | null; disabled: boolean },
  securityRole: SecurityRole | null
): boolean {
  return Boolean(
    !person.disabled &&
    person.namecode &&
    person.namecode === person.namecode.trim() &&
    hasPermission(securityRole, "view:capability")
  );
}

export type CapabilityAppointmentStore = {
  resolveActor: (username: string | null) => Promise<CapabilityActor>;
  /** Read scopes only. Mutations must recheck their scope under transaction locks. */
  requireDisciplineLead: (username: string, disciplineId: number) => Promise<CapabilityActor>;
  /** Current line-manager authority only; historical team-lead rosters never grant access. */
  requireTeamLead: (username: string, teamId: number) => Promise<CapabilityActor>;
  requireMobilityCoordinator: (username: string) => Promise<CapabilityActor>;
  context: (username: string) => Promise<CapabilityContext>;
  getConfiguration: (username: string) => Promise<CapabilityAppointments>;
  listCandidates: (username: string) => Promise<CapabilityEmployeeChoice[]>;
  replaceDisciplineLead: (
    disciplineId: number,
    employeeId: number | null,
    username: string,
    expectedLeadEmployeeId?: number | null
  ) => Promise<void>;
  /** Used by fixtures; the HTTP editor compares and updates one explicit department set. */
  replaceMobilityCoordinators: (
    assignments: readonly { employeeId: number; departmentIds: number[] }[],
    username: string
  ) => Promise<void>;
};

async function actorFrom(connection: Reader, username: string | null): Promise<CapabilityActor> {
  return resolveCapabilityActor(
    username,
    async (name) =>
      (
        await connection.select(identityColumns).from(employees).where(eq(employees.namecode, name))
      )[0]
  );
}

function requireSettings(actor: CapabilityActor) {
  if (!hasPermission(actor.securityRole, "manage:settings"))
    throw new CapabilityError(403, "settings_access_denied", "Settings administration required");
}

/** Employees first (ascending PK), then scope parent, then reviews/rosters.
 * Do not invert this order in review decisions or reporting-line writes. */
async function lockCandidates(transaction: Transaction, username: string, ids: readonly number[]) {
  const actor = await actorFrom(transaction, username);
  requireSettings(actor);
  if (ids.some((id) => !Number.isSafeInteger(id) || id < 1) || new Set(ids).size !== ids.length) {
    throw new CapabilityError(400, "invalid_appointment_ids", "Use distinct positive employee IDs");
  }
  const rows = await transaction
    .select(identityColumns)
    .from(employees)
    .where(
      inArray(
        employees.id,
        [...new Set([actor.employeeId, ...ids])].sort((a, b) => a - b)
      )
    )
    .orderBy(asc(employees.id))
    .for("update");
  const lockedActor = await resolveCapabilityActor(username, async () =>
    rows.find((row) => row.id === actor.employeeId)
  );
  requireSettings(lockedActor);
  return { actor: lockedActor, rows };
}

/** The caller has locked the actor, incoming employee (if any) and discipline first. */
export async function writeLockedDisciplineLead(
  transaction: Transaction,
  discipline: Pick<typeof disciplines.$inferSelect, "id" | "leadEmployeeId">,
  employeeId: number | null,
  username: string,
  actorEmployeeId: number
) {
  const disciplineId = discipline.id;
  if (discipline.leadEmployeeId === employeeId) return;
  await transaction
    .update(disciplines)
    .set({ leadEmployeeId: employeeId })
    .where(eq(disciplines.id, disciplineId));
  const openReviews = await transaction
    .select({
      id: competencyReviews.id,
      approverEmployeeId: competencyReviews.approverEmployeeId,
    })
    .from(competencyReviews)
    .innerJoin(competencies, eq(competencyReviews.competencyId, competencies.id))
    .where(
      and(
        eq(competencies.disciplineId, disciplineId),
        inArray(competencyReviews.state, ["draft", "self_submitted", "reviewer_submitted"])
      )
    )
    .orderBy(asc(competencyReviews.id))
    .for("update", { of: competencyReviews });
  for (const review of openReviews) {
    if (review.approverEmployeeId === employeeId) continue;
    // Retain the outgoing lead's private work, but never transfer it or
    // let an earlier appointment's draft become a new lead's assessment.
    await transaction
      .update(competencyAssessments)
      .set({
        supersededAt: new Date(),
        updatedAt: new Date(),
        version: sql`${competencyAssessments.version} + 1`,
      })
      .where(
        and(
          eq(competencyAssessments.reviewId, review.id),
          eq(competencyAssessments.phase, "approver"),
          isNull(competencyAssessments.submittedAt),
          isNull(competencyAssessments.supersededAt)
        )
      );
    await transaction
      .update(competencyReviews)
      .set({
        approverEmployeeId: employeeId,
        updatedAt: new Date(),
        version: sql`${competencyReviews.version} + 1`,
      })
      .where(eq(competencyReviews.id, review.id));
    await transaction.insert(auditEvents).values({
      entityType: "competency_review",
      entityId: review.id,
      action: "review_approver_rebound",
      changedBy: username,
      changedByEmployeeId: actorEmployeeId,
      details: { before: review.approverEmployeeId, after: employeeId },
    });
  }
  await transaction.insert(auditEvents).values({
    entityType: "discipline",
    entityId: disciplineId,
    action: "discipline_lead_changed",
    changedBy: username,
    changedByEmployeeId: actorEmployeeId,
    details: { before: discipline.leadEmployeeId, after: employeeId },
  });
}

/** Both roster writers take the mutex before acquiring ANY employee locks.
 * Order: roster mutex → operational authority/ordered employees → roster rows. */
export async function lockMobilityRoster(tx: Transaction): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(730031, 2)`);
}

const mobilityConflict = (message: string) =>
  new CapabilityError(409, "mobility_coordinator_conflict", message);

export function validMobilityDepartments(ids: unknown): ids is number[] {
  return (
    Array.isArray(ids) &&
    ids.every((id) => Number.isSafeInteger(id) && id > 0) &&
    new Set(ids).size === ids.length
  );
}

/** The caller holds the roster mutex and employee locks before checking restoration. */
export async function requireMobilityChoiceForRestore(tx: Transaction, employeeId: number) {
  const [coverage] = await tx
    .select({ id: mobilityDepartments.orgUnitId })
    .from(mobilityDepartments)
    .where(eq(mobilityDepartments.employeeId, employeeId))
    .limit(1);
  if (coverage)
    throw mobilityConflict(
      "Reopen the editor and review the current Mobility Coordinator departments before restoring app access."
    );
}

async function currentMobilityDepartments(tx: Transaction, employeeId: number) {
  const rows = await tx
    .select({ id: mobilityDepartments.orgUnitId })
    .from(mobilityDepartments)
    .where(eq(mobilityDepartments.employeeId, employeeId))
    .orderBy(asc(mobilityDepartments.orgUnitId));
  return rows.map((row) => row.id);
}

/** Caller holds the roster mutex and fresh, ordered employee/authority locks. */
export async function writeLockedMobilityDepartments(
  tx: Transaction,
  employeeId: number,
  command: MobilityCoordinatorUpdate,
  eligible: boolean,
  username: string,
  actorId: number
) {
  if (!validMobilityDepartments(command.expected) || !validMobilityDepartments(command.selected))
    throw new CapabilityError(
      400,
      "invalid_mobility_departments",
      "Choose distinct positive department IDs."
    );
  // Keep the parent’s identity and creation metadata across changes to its department rows.
  const [membership] = await tx
    .select({ id: capabilityMobilityCoordinators.employeeId })
    .from(capabilityMobilityCoordinators)
    .where(eq(capabilityMobilityCoordinators.employeeId, employeeId))
    .for("update");
  const before = await currentMobilityDepartments(tx, employeeId);
  const expected = [...command.expected].sort((a, b) => a - b);
  if (before.length !== expected.length || before.some((id, i) => id !== expected[i]))
    throw mobilityConflict(
      "Mobility Coordinator departments changed. Reopen the editor and review the current appointment."
    );
  const after = [...command.selected].sort((a, b) => a - b);
  if (
    before.length === after.length &&
    before.every((id, i) => id === after[i]) &&
    (after.length || !membership)
  )
    return;
  if (after.length) {
    if (!eligible) throw invalidAppointment();
    const selected = await tx
      .select({ id: orgUnits.id })
      .from(orgUnits)
      .where(inArray(orgUnits.id, after))
      .orderBy(asc(orgUnits.id))
      .for("share");
    if (selected.length !== after.length)
      throw new CapabilityError(
        400,
        "invalid_mobility_departments",
        "Choose existing departments."
      );
    if (!membership)
      await tx
        .insert(capabilityMobilityCoordinators)
        .values({ employeeId, createdByEmployeeId: actorId });
  }
  const removed = before.filter((id) => !after.includes(id));
  if (removed.length)
    await tx
      .delete(mobilityDepartments)
      .where(
        and(
          eq(mobilityDepartments.employeeId, employeeId),
          inArray(mobilityDepartments.orgUnitId, removed)
        )
      );
  const added = after.filter((id) => !before.includes(id));
  if (added.length)
    await tx
      .insert(mobilityDepartments)
      .values(added.map((orgUnitId) => ({ employeeId, orgUnitId })));
  if (!after.length)
    await tx
      .delete(capabilityMobilityCoordinators)
      .where(eq(capabilityMobilityCoordinators.employeeId, employeeId));
  await tx.insert(auditEvents).values({
    entityType: "capability_mobility_coordinators",
    entityId: employeeId,
    action: "mobility_coordinators_changed",
    changedBy: username,
    changedByEmployeeId: actorId,
    details: { before: { departmentIds: before }, after: { departmentIds: after } },
  });
}

async function configuration(connection: Reader, coordinatorEmployeeId?: number) {
  const manager = alias(employees, "line_manager");
  const [disciplineLeads, teamLeads, departmentRows] = await Promise.all([
    connection
      .select({ disciplineId: disciplines.id, employeeId: disciplines.leadEmployeeId })
      .from(disciplines)
      .orderBy(asc(disciplines.id)),
    connection
      .selectDistinct({ teamId: teams.id, employeeId: manager.id })
      .from(employees)
      .innerJoin(teams, eq(teams.id, employees.teamId))
      .innerJoin(manager, eq(manager.id, employees.lineManagerId))
      .where(
        and(
          eq(employees.disabled, false),
          eq(manager.disabled, false),
          inArray(manager.securityRole, [...roleOrder])
        )
      )
      .orderBy(asc(teams.id), asc(manager.id)),
    connection
      .select({
        employeeId: mobilityDepartments.employeeId,
        departmentId: mobilityDepartments.orgUnitId,
      })
      .from(mobilityDepartments)
      .where(
        coordinatorEmployeeId === undefined
          ? undefined
          : eq(mobilityDepartments.employeeId, coordinatorEmployeeId)
      )
      .orderBy(asc(mobilityDepartments.employeeId), asc(mobilityDepartments.orgUnitId)),
  ]);
  return {
    disciplineLeads,
    teamLeads,
    mobilityCoordinatorIds: [...new Set(departmentRows.map((row) => row.employeeId))],
    departmentRows,
  };
}

export function createCapabilityAppointmentStore(
  database: Database = db
): CapabilityAppointmentStore {
  return {
    resolveActor: (username) => actorFrom(database, username),
    async requireDisciplineLead(username, disciplineId) {
      const actor = await actorFrom(database, username);
      const [appointment] = await database
        .select({ id: disciplines.id })
        .from(disciplines)
        .where(
          and(eq(disciplines.id, disciplineId), eq(disciplines.leadEmployeeId, actor.employeeId))
        );
      if (!appointment) throw new CapabilityError(404, "not_found", "Record not found");
      return actor;
    },
    async requireTeamLead(username, teamId) {
      return database.transaction(
        async (tx) => {
          const actor = await actorFrom(tx, username);
          if (
            !(await currentLineManagedTeams(tx, actor.employeeId)).some(
              (team) => team.id === teamId
            )
          )
            throw new CapabilityError(404, "not_found", "Record not found");
          return actor;
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async requireMobilityCoordinator(username) {
      return database.transaction(
        async (tx) => {
          const actor = await actorFrom(tx, username);
          const [appointment] = await tx
            .select({ employeeId: mobilityDepartments.employeeId })
            .from(mobilityDepartments)
            .where(eq(mobilityDepartments.employeeId, actor.employeeId))
            .limit(1);
          if (!appointment) throw new CapabilityError(404, "not_found", "Record not found");
          return actor;
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async context(username) {
      return database.transaction(
        async (tx) => {
          const actor = await actorFrom(tx, username);
          const lineManagedTeams = await currentLineManagedTeams(tx, actor.employeeId);
          const appointments = await configuration(tx, actor.employeeId);
          const [employee] = await tx
            .select({
              id: employees.id,
              firstName: employees.firstName,
              lastName: employees.lastName,
              lineManagerId: employees.lineManagerId,
            })
            .from(employees)
            .where(eq(employees.id, actor.employeeId));
          if (!employee)
            throw new CapabilityError(403, "capability_access_denied", "Capability access denied");
          const directReports = await tx
            .select({ id: employees.id })
            .from(employees)
            .where(
              and(eq(employees.lineManagerId, actor.employeeId), eq(employees.disabled, false))
            )
            .limit(1);
          const ids = [
            ...new Set(
              [
                employee.lineManagerId,
                ...appointments.disciplineLeads.map((row) => row.employeeId),
              ].filter((id): id is number => id !== null)
            ),
          ];
          const people = ids.length
            ? await tx.select(identityColumns).from(employees).where(inArray(employees.id, ids))
            : [];
          const available = (id: number) =>
            people.some(
              (row) =>
                row.id === id && !row.disabled && hasPermission(row.securityRole, "view:capability")
            );
          const routingBlockers: CapabilityContext["routingBlockers"] = [];
          if (employee.lineManagerId === null)
            routingBlockers.push({ code: "line_manager_missing" });
          else if (!available(employee.lineManagerId))
            routingBlockers.push({ code: "line_manager_unavailable" });
          const [scale] = await tx
            .select({ id: capabilityScaleVersions.id })
            .from(capabilityScaleVersions)
            .where(eq(capabilityScaleVersions.state, "published"))
            .limit(1);
          if (!scale) routingBlockers.push({ code: "scale_missing" });
          for (const appointment of appointments.disciplineLeads) {
            const disciplineId = appointment.disciplineId;
            if (appointment.employeeId === null)
              routingBlockers.push({ code: "discipline_lead_missing", disciplineId });
            else if (!available(appointment.employeeId))
              routingBlockers.push({ code: "discipline_lead_unavailable", disciplineId });
            else if (
              appointment.employeeId === actor.employeeId ||
              appointment.employeeId === employee.lineManagerId ||
              employee.lineManagerId === actor.employeeId
            )
              routingBlockers.push({ code: "participant_conflict", disciplineId });
          }
          return {
            employeeId: actor.employeeId,
            employee,
            hasDirectReports: directReports.length > 0,
            disciplineIds: appointments.disciplineLeads
              .filter((row) => row.employeeId === actor.employeeId)
              .map((row) => row.disciplineId),
            teamIds: lineManagedTeams.map((team) => team.id),
            mobilityCoordinator: appointments.mobilityCoordinatorIds.includes(actor.employeeId),
            canManageSettings: hasPermission(actor.securityRole, "manage:settings"),
            routingBlockers,
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async getConfiguration(username) {
      return database.transaction(
        async (tx) => {
          requireSettings(await actorFrom(tx, username));
          const { departmentRows, ...snapshot } = await configuration(tx);
          const people = snapshot.mobilityCoordinatorIds.length
            ? await tx
                .select({
                  id: employees.id,
                  firstName: employees.firstName,
                  lastName: employees.lastName,
                  disabled: employees.disabled,
                  namecode: employees.namecode,
                  securityRole: identityColumns.securityRole,
                })
                .from(employees)
                .where(inArray(employees.id, snapshot.mobilityCoordinatorIds))
                .orderBy(asc(employees.id))
            : [];
          return {
            ...snapshot,
            mobilityCoordinators: people.map((person) => ({
              employeeId: person.id,
              name: `${person.firstName} ${person.lastName}`,
              departmentIds: departmentRows
                .filter((row) => row.employeeId === person.id)
                .map((row) => row.departmentId),
              appEnabled: isMobilityAppointmentEligible(person, person.securityRole),
            })),
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async listCandidates(username) {
      return database.transaction(
        async (tx) => {
          requireSettings(await actorFrom(tx, username));
          const people = await tx
            .select({
              id: employees.id,
              firstName: employees.firstName,
              lastName: employees.lastName,
              securityRole: employees.securityRole,
            })
            .from(employees)
            .where(
              and(eq(employees.disabled, false), inArray(employees.securityRole, [...roleOrder]))
            )
            .orderBy(asc(employees.lastName), asc(employees.firstName), asc(employees.id));
          return people
            .filter((person) =>
              hasPermission(person.securityRole as SecurityRole | null, "view:capability")
            )
            .map((person) => ({ id: person.id, name: `${person.firstName} ${person.lastName}` }));
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async replaceDisciplineLead(disciplineId, employeeId, username, expectedLeadEmployeeId) {
      await database.transaction(async (transaction) => {
        const { actor, rows } = await lockCandidates(
          transaction,
          username,
          employeeId === null ? [] : [employeeId]
        );
        if (employeeId !== null) {
          const row = rows.find((employee) => employee.id === employeeId);
          if (!row || row.disabled || !hasPermission(row.securityRole, "view:capability"))
            throw invalidAppointment();
        }
        const [discipline] = await transaction
          .select()
          .from(disciplines)
          .where(eq(disciplines.id, disciplineId))
          .for("update");
        if (!discipline) throw new CapabilityError(404, "not_found", "Discipline not found");
        if (
          expectedLeadEmployeeId !== undefined &&
          discipline.leadEmployeeId !== expectedLeadEmployeeId
        )
          throw new CapabilityError(
            409,
            "discipline_lead_conflict",
            "Discipline lead changed. Reload and review the current lead."
          );
        await writeLockedDisciplineLead(
          transaction,
          discipline,
          employeeId,
          username,
          actor.employeeId
        );
      });
    },
    async replaceMobilityCoordinators(assignments, username) {
      await database.transaction(
        async (transaction) => {
          await lockMobilityRoster(transaction);
          const selected = new Map(assignments.map((row) => [row.employeeId, row.departmentIds]));
          const { actor, rows } = await lockCandidates(
            transaction,
            username,
            assignments.map((row) => row.employeeId)
          );
          const roster = await transaction
            .select({ id: capabilityMobilityCoordinators.employeeId })
            .from(capabilityMobilityCoordinators)
            .orderBy(asc(capabilityMobilityCoordinators.employeeId));
          const ids = new Set([...roster.map((row) => row.id), ...selected.keys()]);
          for (const employeeId of ids) {
            const departmentIds = selected.get(employeeId);
            if (departmentIds && !departmentIds.length)
              throw new CapabilityError(
                400,
                "invalid_mobility_departments",
                "Choose at least one department."
              );
            const person = rows.find((row) => row.id === employeeId);
            const expected = await currentMobilityDepartments(transaction, employeeId);
            await writeLockedMobilityDepartments(
              transaction,
              employeeId,
              { expected, selected: departmentIds ?? [] },
              !!person &&
                isMobilityAppointmentEligible(
                  { namecode: person.username, disabled: person.disabled },
                  person.securityRole
                ),
              username,
              actor.employeeId
            );
          }
        },
        { isolationLevel: "read committed" }
      );
    },
  };
}
