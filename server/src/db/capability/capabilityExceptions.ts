import {
  operationalEmployeePredicate,
  operationalTransaction,
  withOperationalScope,
} from "../scope/operationalScope.js";
import { loadOrganisationScope } from "../organisation/organisation.js";
import { and, asc, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import {
  canEditEmployee,
  exceptionBindingMatches,
  qualificationReadiness,
  type CapabilityActor,
  type SecurityRole,
} from "@nlistly/shared";
import { db } from "../index.js";
import {
  auditEvents,
  capabilityAssignmentExceptions as exceptions,
  competencies,
  disciplines,
  employeeCompetencyAwards,
  employees,
} from "../schema.js";
import { resolveCapabilityActor } from "../../features/capability/capabilityAccess.js";
import { readRoleCapability } from "./roleCapabilitySettings.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import {
  inputObject,
  invalidInput,
  plainText,
  positiveInteger,
  versionBody,
} from "../../features/capability/capabilityInput.js";

type Database = typeof db;
export type AssignmentTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Reader = Database | AssignmentTransaction;
type Employee = typeof employees.$inferSelect;
type Exception = typeof exceptions.$inferSelect;
const missing = () => new CapabilityError(404, "not_found", "Record not found");
export const assignmentConflict = (code: string, message: string) =>
  new CapabilityError(409, code, message);
export const assignmentNow = () => {
  const date = new Date();
  date.setUTCMilliseconds(0);
  return date;
};
export async function assignmentActor(connection: Reader, username: string) {
  return resolveCapabilityActor(username, async () => {
    const [row] = await connection.select().from(employees).where(eq(employees.namecode, username));
    return row
      ? {
          id: row.id,
          username: row.namecode,
          securityRole: row.securityRole as SecurityRole | null,
          disabled: row.disabled,
        }
      : undefined;
  });
}
export function requirePeopleEditor(actor: CapabilityActor, subject: Employee) {
  if (
    actor.employeeId === subject.id ||
    (actor.securityRole !== "admin" && Boolean(subject.specialistAssignments?.length)) ||
    !canEditEmployee(actor.securityRole, subject.securityRole as SecurityRole | null)
  )
    throw new CapabilityError(
      403,
      "employee_edit_denied",
      "You do not have permission to edit this employee"
    );
}
/** Relevant employees ascending, before any qualification, role or exception lock. */
export async function lockAssignmentPeople(
  tx: AssignmentTransaction,
  username: string,
  employeeId: number
) {
  const initial = await assignmentActor(tx, username);
  const ids = [...new Set([initial.employeeId, employeeId])].sort((a, b) => a - b);
  const people = await tx
    .select()
    .from(employees)
    .where(inArray(employees.id, ids))
    .orderBy(asc(employees.id))
    .for("update");
  const actor = await assignmentActor(tx, username);
  if (actor.employeeId !== initial.employeeId)
    throw assignmentConflict("routing_changed", "Identity changed; refresh and retry");
  const subject = people.find((p) => p.id === employeeId);
  if (!subject) throw missing();
  return { actor, subject };
}
function project(row: Exception, names: Map<number, string>) {
  const name = (id: number | null) => (id === null ? null : (names.get(id) ?? null));
  return {
    id: row.id,
    employeeId: row.employeeId,
    startingRoleId: row.startingRoleId,
    startingRoleRevision: row.startingRoleRevision,
    targetRoleId: row.targetRoleId,
    requiredCompetencyId: row.requiredCompetencyId,
    requiredCompetencyRevision: row.requiredCompetencyRevision,
    requestedByEmployeeId: row.requestedByEmployeeId,
    requestedByName:
      row.requestedByEmployeeId === null
        ? row.requestedBySnapshot
        : name(row.requestedByEmployeeId),
    requestReason: row.requestReason,
    state: row.state,
    decidedByEmployeeId: row.decidedByEmployeeId,
    decidedByName: name(row.decidedByEmployeeId),
    decisionReason: row.decisionReason,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    consumedAt: row.consumedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    version: row.version,
  };
}
/** Resolve labels in one batch; names never establish requester authority. */
async function projectRows(connection: Reader, rows: Exception[]) {
  const ids = [
    ...new Set(
      rows
        .flatMap((row) => [row.requestedByEmployeeId, row.decidedByEmployeeId])
        .filter((id): id is number => id !== null)
    ),
  ];
  const people = ids.length
    ? await connection
        .select({ id: employees.id, firstName: employees.firstName, lastName: employees.lastName })
        .from(employees)
        .where(inArray(employees.id, ids))
    : [];
  const names = new Map(
    people.map((person) => [person.id, `${person.firstName} ${person.lastName}`.trim()])
  );
  return rows.map((row) => project(row, names));
}
export async function guardRoleAssignment(
  tx: AssignmentTransaction,
  subject: Employee,
  targetRoleId: number | null,
  username: string
) {
  await assignmentActor(tx, username);
  const before = targetRoleId === null ? undefined : await readRoleCapability(tx, targetRoleId);
  if (targetRoleId !== null && !before)
    throw assignmentConflict("role_not_found", "Select an existing role");
  // State is part of the child FK indexes: invalidation can acquire
  // implicit parent competency locks. Take them before role/exception rows,
  // including outstanding requests to other roles when clearing/changing roles.
  const bindings = await tx
    .select({ competencyId: exceptions.requiredCompetencyId })
    .from(exceptions)
    .where(
      and(eq(exceptions.employeeId, subject.id), inArray(exceptions.state, ["pending", "approved"]))
    );
  const ids = [
    ...new Set([
      ...bindings.map((row) => row.competencyId),
      ...(before ? [before.competencyId] : []),
    ]),
  ].sort((a, b) => a - b);
  if (ids.length) {
    const scope = await tx.select().from(competencies).where(inArray(competencies.id, ids));
    const disciplineIds = [...new Set(scope.map((row) => row.disciplineId))].sort((a, b) => a - b);
    if (disciplineIds.length)
      await tx
        .select()
        .from(disciplines)
        .where(inArray(disciplines.id, disciplineIds))
        .orderBy(asc(disciplines.id))
        .for("update");
    const locked = await tx
      .select()
      .from(competencies)
      .where(inArray(competencies.id, ids))
      .orderBy(asc(competencies.id))
      .for("update");
    if (
      locked.length !== ids.length ||
      locked.some((row) => row.disciplineId !== scope.find((s) => s.id === row.id)?.disciplineId)
    )
      throw assignmentConflict("routing_changed", "Requirement scope changed; refresh and retry");
  }
  if (targetRoleId === null) return;
  const role = await readRoleCapability(tx, targetRoleId, true);
  if (
    !role ||
    role.competencyId !== before!.competencyId ||
    role.competencyRequirementRevision !== before!.competencyRequirementRevision
  )
    throw assignmentConflict("routing_changed", "Requirement changed; refresh and retry");
}
/** Binding owner lock (employee or target role) must precede these rows. */
export async function invalidateAssignmentExceptions(
  tx: AssignmentTransaction,
  binding: SQL,
  username: string,
  cause: "assignment_changed" | "requirement_changed"
) {
  const actor = await assignmentActor(tx, username);
  const rows = await tx
    .select()
    .from(exceptions)
    .where(and(binding, inArray(exceptions.state, ["pending", "approved"])))
    .orderBy(asc(exceptions.id))
    .for("update");
  for (const row of rows) {
    await tx
      .update(exceptions)
      .set({ state: "invalidated", version: row.version + 1, updatedAt: assignmentNow() })
      .where(eq(exceptions.id, row.id));
    await tx.insert(auditEvents).values({
      entityType: "assignment_exception",
      entityId: row.id,
      action: "invalidated",
      changedBy: username,
      changedByEmployeeId: actor.employeeId,
      details: {
        cause,
        employeeId: row.employeeId,
        targetRoleId: row.targetRoleId,
        beforeState: row.state,
        version: row.version + 1,
      },
    });
  }
}
export type CapabilityExceptionStore = ReturnType<typeof createCapabilityExceptionStore>;
export function createCapabilityExceptionStore(database: Database = db) {
  async function write(
    id: number,
    username: string,
    version: number,
    decision?: { state: "approved" | "declined"; reason: string }
  ) {
    const mutate = async (tx: AssignmentTransaction) => {
      const [before] = await tx.select().from(exceptions).where(eq(exceptions.id, id));
      if (!before) throw missing();
      const { actor, subject } = await lockAssignmentPeople(tx, username, before.employeeId);
      if (!decision) {
        const [visible] = await tx
          .select({ id: employees.id })
          .from(employees)
          .where(and(eq(employees.id, subject.id), operationalEmployeePredicate()));
        if (!visible) throw missing();
        requirePeopleEditor(actor, subject);
        if (before.requestedByEmployeeId !== actor.employeeId) throw missing();
      }
      const [scope] = await tx
        .select()
        .from(competencies)
        .where(eq(competencies.id, before.requiredCompetencyId));
      if (!scope) throw missing();
      const [discipline] = await tx
        .select()
        .from(disciplines)
        .where(eq(disciplines.id, scope.disciplineId))
        .for("update");
      const [competency] = await tx
        .select()
        .from(competencies)
        .where(eq(competencies.id, scope.id))
        .for("update");
      const role = await readRoleCapability(tx, before.targetRoleId, true);
      const [row] = await tx.select().from(exceptions).where(eq(exceptions.id, id)).for("update");
      if (
        !row ||
        !role ||
        !competency ||
        !discipline ||
        competency.disciplineId !== scope.disciplineId ||
        row.employeeId !== before.employeeId ||
        row.requiredCompetencyId !== before.requiredCompetencyId ||
        row.targetRoleId !== before.targetRoleId
      )
        throw assignmentConflict("routing_changed", "Binding changed; refresh and retry");
      if (decision && discipline.leadEmployeeId !== actor.employeeId) throw missing();
      if (!decision && row.requestedByEmployeeId !== actor.employeeId) throw missing();
      if (decision && row.requestedByEmployeeId === null)
        throw assignmentConflict(
          "requester_identity_unresolved",
          "This historical request has no verified requester identity; create a new exception request"
        );
      if (
        decision &&
        (actor.employeeId === row.employeeId || actor.employeeId === row.requestedByEmployeeId)
      )
        throw assignmentConflict(
          "self_approval",
          "You cannot decide your own assignment or request"
        );
      if (row.version !== version)
        throw assignmentConflict("stale_version", "Refresh and compare before saving");
      if (decision ? row.state !== "pending" : !["pending", "approved"].includes(row.state))
        throw assignmentConflict("invalid_state", "This exception no longer permits that action");
      if (
        decision &&
        !exceptionBindingMatches(
          { ...row, state: "approved" },
          {
            employeeId: subject.id,
            startingRoleId: subject.roleId,
            startingRoleRevision: subject.roleAssignmentRevision,
            targetRoleId: role.id,
            requiredCompetencyId: role.competencyId,
            requiredCompetencyRevision: role.competencyRequirementRevision,
          }
        )
      )
        throw assignmentConflict(
          "exception_binding_changed",
          "The assignment binding changed; request a new exception"
        );
      const state = decision?.state ?? "withdrawn",
        timestamp = assignmentNow();
      await tx
        .update(exceptions)
        .set({
          state,
          version: version + 1,
          updatedAt: timestamp,
          ...(decision
            ? {
                decidedByEmployeeId: actor.employeeId,
                decisionReason: decision.reason,
                approvedAt: state === "approved" ? timestamp : null,
              }
            : {}),
        })
        .where(eq(exceptions.id, id));
      await tx.insert(auditEvents).values({
        entityType: "assignment_exception",
        entityId: id,
        action: state,
        changedBy: username,
        changedByEmployeeId: actor.employeeId,
        details: {
          employeeId: row.employeeId,
          targetRoleId: row.targetRoleId,
          beforeState: row.state,
          version: version + 1,
        },
      });
      return (
        await projectRows(tx, await tx.select().from(exceptions).where(eq(exceptions.id, id)))
      )[0]!;
    };
    // A decision belongs to the current discipline appointment, not ordinary
    // employee visibility. Keep its relevant employee -> domain lock order;
    // only requester withdrawal needs the ordinary operational authority locks.
    return decision
      ? database.transaction(mutate, { isolationLevel: "read committed" })
      : operationalTransaction(database, username, "manage:people", mutate, {
          isolationLevel: "read committed",
        });
  }
  return {
    async decideException(id: number, value: unknown, username: string) {
      const body = inputObject(value, ["decision", "reason", "version"]);
      if (body.decision !== "approve" && body.decision !== "decline") return invalidInput();
      return write(id, username, positiveInteger(body.version), {
        state: body.decision === "approve" ? "approved" : "declined",
        reason: plainText(body.reason, 4000, true),
      });
    },
    async withdrawException(id: number, value: unknown, username: string) {
      return write(id, username, versionBody(value).version);
    },
    async createException(value: unknown, username: string) {
      const body = inputObject(value, ["employeeId", "targetRoleId", "reason"]);
      const employeeId = positiveInteger(body.employeeId),
        targetRoleId = positiveInteger(body.targetRoleId),
        requestReason = plainText(body.reason, 4000, true);
      return operationalTransaction(
        database,
        username,
        "manage:people",
        async (tx) => {
          const [visible] = await tx
            .select({ id: employees.id })
            .from(employees)
            .where(and(eq(employees.id, employeeId), operationalEmployeePredicate()));
          if (!visible) throw missing();
          const { actor, subject } = await lockAssignmentPeople(tx, username, employeeId);
          requirePeopleEditor(actor, subject);
          const before = await readRoleCapability(tx, targetRoleId);
          if (!before) throw missing();
          const [scope] = await tx
            .select()
            .from(competencies)
            .where(eq(competencies.id, before.competencyId));
          if (!scope) throw missing();
          await tx
            .select()
            .from(disciplines)
            .where(eq(disciplines.id, scope.disciplineId))
            .for("update");
          const [competency] = await tx
            .select()
            .from(competencies)
            .where(eq(competencies.id, before.competencyId))
            .for("update");
          const role = await readRoleCapability(tx, targetRoleId, true);
          if (
            !role ||
            !competency ||
            competency.disciplineId !== scope.disciplineId ||
            role.competencyId !== before.competencyId ||
            role.competencyRequirementRevision !== before.competencyRequirementRevision
          )
            throw assignmentConflict("routing_changed", "Requirement changed; refresh and retry");
          const awards = await tx
            .select()
            .from(employeeCompetencyAwards)
            .where(
              and(
                eq(employeeCompetencyAwards.employeeId, employeeId),
                isNull(employeeCompetencyAwards.revokedAt)
              )
            );
          if (
            subject.roleId === targetRoleId ||
            qualificationReadiness(
              role.competencyId,
              awards.map((award) => ({
                competencyId: award.competencyId,
                revokedAt: award.revokedAt?.toISOString() ?? null,
              }))
            ).state === "recognised"
          )
            throw assignmentConflict(
              "exception_not_required",
              "An exception is not required for this assignment"
            );
          const [{ id }] = await tx
            .insert(exceptions)
            .values({
              employeeId,
              startingRoleId: subject.roleId,
              startingRoleRevision: subject.roleAssignmentRevision,
              targetRoleId,
              requiredCompetencyId: role.competencyId,
              requiredCompetencyRevision: role.competencyRequirementRevision,
              requestedBySnapshot: username,
              requestedByEmployeeId: actor.employeeId,
              requestReason,
              createdByEmployeeId: actor.employeeId,
            })
            .returning({ id: exceptions.id });
          await tx.insert(auditEvents).values({
            entityType: "assignment_exception",
            entityId: id,
            action: "requested",
            changedBy: username,
            changedByEmployeeId: actor.employeeId,
            details: {
              employeeId,
              targetRoleId,
              requiredCompetencyId: role.competencyId,
              version: 1,
            },
          });
          return (
            await projectRows(tx, await tx.select().from(exceptions).where(eq(exceptions.id, id)))
          )[0]!;
        },
        { isolationLevel: "read committed" }
      );
    },
    async listExceptions(username: string) {
      return database.transaction(
        async (tx) => {
          const scope = await loadOrganisationScope(tx, username);
          const actor = await assignmentActor(tx, username);
          const manageableRole =
            actor.securityRole === "admin"
              ? sql`true`
              : actor.securityRole === "manager"
                ? or(isNull(employees.securityRole), eq(employees.securityRole, "user"))!
                : sql`false`;
          const scopedEmployee = withOperationalScope(scope, () => operationalEmployeePredicate());
          const rows = await tx
            .select({ row: exceptions, subject: employees, discipline: disciplines })
            .from(exceptions)
            .innerJoin(employees, eq(exceptions.employeeId, employees.id))
            .innerJoin(competencies, eq(exceptions.requiredCompetencyId, competencies.id))
            .innerJoin(disciplines, eq(competencies.disciplineId, disciplines.id))
            .where(
              or(
                eq(exceptions.employeeId, actor.employeeId),
                and(ne(employees.id, actor.employeeId), manageableRole, scopedEmployee),
                and(
                  eq(disciplines.leadEmployeeId, actor.employeeId),
                  eq(exceptions.state, "pending")
                )
              )
            )
            .orderBy(asc(exceptions.id));
          return projectRows(
            tx,
            rows.map(({ row }) => row)
          );
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
  };
}
