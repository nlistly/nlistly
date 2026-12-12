import {
  currentOperationalScope,
  operationalApplicationPredicate,
  operationalEmployeePredicate,
  operationalProfilePredicate,
  operationalTransaction,
} from "../scope/operationalScope.js";
import { and, asc, count, eq, sql } from "drizzle-orm";
import type {
  Applicant,
  ApplicantProfile,
  ApplicantProfileDetail,
  ApplicantProfileEmployeeLinkInput,
  ApplicantProfileInput,
} from "@nlistly/shared";
import { db as productionDb } from "../index.js";
import {
  auditEvents,
  applicantProfiles,
  employees,
  employeeRoleHistory,
  employeeTeamHistory,
  interviewPanelMembers,
  interviews,
  locations,
  rarApplicants,
  rars,
  roles,
  teams,
  workflowStates,
} from "../schema.js";
import {
  requireRolelessEmployeeCreate,
  validateEmployeeInput,
} from "../../features/people/employeeInput.js";
import { validateEmployeePlacement } from "../people/employees.js";

import { lockEmployeeGraph, validateLineManager } from "../people/employeeReportingLines.js";

export type ApplicantProfileRemovalResult =
  "removed" | "not_found" | "has_applications" | "linked_employee";
export type ApplicantProfileEmployeeResult =
  | { status: "linked"; candidate: ApplicantProfileDetail }
  | { status: "not_found" }
  | { status: "employee_not_found" }
  | { status: "conflict" }
  | { status: "invalid_employee" };
export type ApplicantProfileStore = {
  list: () => Promise<ApplicantProfile[]>;
  get: (id: number) => Promise<ApplicantProfileDetail | undefined>;
  create: (input: ApplicantProfileInput, username: string) => Promise<ApplicantProfile>;
  update: (
    id: number,
    input: ApplicantProfileInput,
    username: string
  ) => Promise<ApplicantProfile | undefined>;
  remove: (id: number, username: string) => Promise<ApplicantProfileRemovalResult>;
  createOrLinkEmployee: (
    id: number,
    input: ApplicantProfileEmployeeLinkInput,
    username: string
  ) => Promise<ApplicantProfileEmployeeResult>;
};
type Database = Pick<typeof productionDb, "select" | "insert" | "update" | "delete">;
const positiveId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

async function readApplicantProfiles(database: Database, id?: number): Promise<ApplicantProfile[]> {
  const rows = await database
    .select({
      id: applicantProfiles.id,
      firstName: applicantProfiles.firstName,
      lastName: applicantProfiles.lastName,
      ...(id === undefined
        ? {}
        : {
            availableForEmployeeLink: sql<boolean>`(${applicantProfiles.employeeId} is null and ${operationalProfilePredicate(applicantProfiles.id, true)})`,
          }),
      employeeId: sql<
        number | null
      >`case when ${operationalEmployeePredicate()} then ${applicantProfiles.employeeId} else null end`.mapWith(
        applicantProfiles.employeeId
      ),
      employeeFirstName: employees.firstName,
      employeeLastName: employees.lastName,
      applicationCount: count(rarApplicants.id),
    })
    .from(applicantProfiles)

    .leftJoin(
      employees,
      and(eq(applicantProfiles.employeeId, employees.id), operationalEmployeePredicate())
    )
    .leftJoin(
      rarApplicants,
      and(
        eq(rarApplicants.applicantProfileId, applicantProfiles.id),
        operationalApplicationPredicate()
      )
    )
    .where(
      and(
        id === undefined ? undefined : eq(applicantProfiles.id, id),
        operationalProfilePredicate()
      )
    )
    .groupBy(
      applicantProfiles.id,
      applicantProfiles.firstName,
      applicantProfiles.lastName,
      applicantProfiles.employeeId,
      employees.id,
      employees.firstName,
      employees.lastName
    )
    .orderBy(
      asc(applicantProfiles.lastName),
      asc(applicantProfiles.firstName),
      asc(applicantProfiles.id)
    );
  return rows.map(({ employeeFirstName, employeeLastName, ...row }) => ({
    ...row,
    employeeName:
      row.employeeId == null
        ? null
        : [employeeFirstName, employeeLastName].filter(Boolean).join(" ") || null,
    applicationCount: Number(row.applicationCount),
  }));
}
async function readDetail(
  database: Database,
  id: number
): Promise<ApplicantProfileDetail | undefined> {
  const [candidate] = await readApplicantProfiles(database, id);
  if (!candidate) return undefined;
  const applications = await database
    .select({
      id: rarApplicants.id,
      rarId: rarApplicants.rarId,
      applicantProfileId: rarApplicants.applicantProfileId,
      workflowStateId: rarApplicants.workflowStateId,
      firstName: applicantProfiles.firstName,
      lastName: applicantProfiles.lastName,
      currentOrganisation: rarApplicants.currentOrganisation,
      currentRole: rarApplicants.currentRole,
      education: rarApplicants.education,
      defenceClearance: rarApplicants.defenceClearance,
      clearanceHeld: rarApplicants.clearanceHeld,
      itarEligible: rarApplicants.itarEligible,
      defenceExperience: rarApplicants.defenceExperience,
      suitability: rarApplicants.suitability,
      workflowStateName: workflowStates.name,
      rarReq: rars.req,
      rarLink: rars.link,
    })
    .from(rarApplicants)
    .innerJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
    .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
    .innerJoin(workflowStates, eq(rarApplicants.workflowStateId, workflowStates.id))
    .where(and(eq(rarApplicants.applicantProfileId, id), operationalApplicationPredicate()))
    .orderBy(asc(rarApplicants.id));
  return { ...candidate, applications: applications as Applicant[] };
}
function duplicateEntry(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const failure = error as { code?: unknown; cause?: unknown };
  return (
    failure.code === "23505" ||
    (failure.cause !== undefined && failure.cause !== error && duplicateEntry(failure.cause))
  );
}

export function createApplicantProfileStore(
  db: typeof productionDb = productionDb
): ApplicantProfileStore {
  return {
    list: () => readApplicantProfiles(db),
    get: (id) => readDetail(db, id),
    async create(input, username) {
      return operationalTransaction(db, username, "manage:applicants", async (transaction) => {
        const names = { firstName: input.firstName, lastName: input.lastName };
        const [result] = await transaction
          .insert(applicantProfiles)
          .values({ ...names, employeeId: null })
          .returning({ id: applicantProfiles.id });
        const id = result.id;
        await transaction.insert(auditEvents).values({
          entityType: "applicant",
          entityId: id,
          action: "created",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
          details: names,
        });
        return (await readApplicantProfiles(transaction, id))[0]!;
      });
    },
    async update(id, input, username) {
      return operationalTransaction(db, username, "manage:applicants", async (transaction) => {
        const [existing] = await transaction
          .select()
          .from(applicantProfiles)
          .where(
            and(
              eq(applicantProfiles.id, id),
              operationalProfilePredicate(applicantProfiles.id, true)
            )
          )
          .for("update");
        if (!existing) return undefined;
        const names = { firstName: input.firstName, lastName: input.lastName };
        await transaction.update(applicantProfiles).set(names).where(eq(applicantProfiles.id, id));
        await transaction.insert(auditEvents).values({
          entityType: "applicant",
          entityId: id,
          action: "updated",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
          details: {
            before: { firstName: existing.firstName, lastName: existing.lastName },
            after: names,
          },
        });
        return (await readApplicantProfiles(transaction, id))[0];
      });
    },
    async remove(id, username) {
      return operationalTransaction(db, username, "manage:applicants", async (transaction) => {
        const [existing] = await transaction
          .select()
          .from(applicantProfiles)
          .where(
            and(
              eq(applicantProfiles.id, id),
              operationalProfilePredicate(applicantProfiles.id, true)
            )
          )
          .for("update");
        if (!existing) return "not_found";
        const [application] = await transaction
          .select({ id: rarApplicants.id })
          .from(rarApplicants)
          .where(eq(rarApplicants.applicantProfileId, id))
          .limit(1);
        if (application) return "has_applications";
        if (existing.employeeId !== null) return "linked_employee";
        await transaction.delete(applicantProfiles).where(eq(applicantProfiles.id, id));
        await transaction.insert(auditEvents).values({
          entityType: "applicant",
          entityId: id,
          action: "deleted",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
          details: existing,
        });
        return "removed";
      });
    },
    async createOrLinkEmployee(id, input, username) {
      try {
        return await operationalTransaction(
          db,
          username,
          "manage:people",
          async (transaction): Promise<ApplicantProfileEmployeeResult> => {
            const proposedEmployee =
              input.employeeId === undefined ? validateEmployeeInput(input.employee) : undefined;
            if (proposedEmployee) requireRolelessEmployeeCreate(proposedEmployee);
            if (proposedEmployee?.lineManagerId !== undefined) {
              validateLineManager(
                await lockEmployeeGraph(transaction),
                undefined,
                proposedEmployee.lineManagerId
              );
            }
            // Serialise conversion/retries on the identity. No workflow status,
            // name match or external creation can implicitly perform this action.
            const [candidate] = await transaction
              .select()
              .from(applicantProfiles)
              .where(
                and(
                  eq(applicantProfiles.id, id),
                  operationalProfilePredicate(applicantProfiles.id, true)
                )
              )
              .for("update");
            if (!candidate) return { status: "not_found" };
            if (input.employeeId !== undefined) {
              if (!positiveId(input.employeeId)) return { status: "invalid_employee" };
              if (candidate.employeeId !== null && input.employeeId !== candidate.employeeId)
                return { status: "conflict" };
              if (candidate.employeeId === null || input.requireActiveEmployee) {
                // Hold the target stable while checking its scope, active status and unique link.
                const [employee] = await transaction
                  .select({ id: employees.id })
                  .from(employees)
                  .where(
                    and(
                      eq(employees.id, input.employeeId),
                      operationalEmployeePredicate(),
                      input.requireActiveEmployee ? eq(employees.disabled, false) : undefined
                    )
                  )
                  .for("update");
                if (!employee) return { status: "employee_not_found" };
              }
            }
            if (candidate.employeeId !== null)
              return { status: "linked", candidate: (await readDetail(transaction, id))! };
            let employeeId: number;
            if (input.employeeId !== undefined) {
              const [linked] = await transaction
                .select({ id: applicantProfiles.id })
                .from(applicantProfiles)
                .where(eq(applicantProfiles.employeeId, input.employeeId))
                .limit(1);
              if (linked) return { status: "conflict" };
              employeeId = input.employeeId;
            } else {
              const employee = proposedEmployee;
              if (!employee) return { status: "invalid_employee" };
              const references = [
                [employee.roleId, roles],
                [employee.teamId, teams],
                [employee.locationId, locations],
              ] as const;
              for (const [reference, table] of references) {
                if (reference == null) continue;
                if (!positiveId(reference)) return { status: "invalid_employee" };
                const [found] = await transaction
                  .select({ id: table.id })
                  .from(table)
                  .where(eq(table.id, reference));
                if (!found) return { status: "invalid_employee" };
              }
              // Always no application access. Held competency is independent of
              // the assigned job role and defaults to unrecorded, never inferred.
              const orgUnitId = await validateEmployeePlacement(transaction, employee);
              const staff = {
                orgUnitId,
                firstName: employee.firstName,
                lastName: employee.lastName,
                namecode: employee.namecode,
                teamId: employee.teamId,
                roleId: employee.roleId,
                locationId: employee.locationId,
                ...(employee.lineManagerId !== undefined
                  ? { lineManagerId: employee.lineManagerId }
                  : {}),
                securityRole: null,
                disabled: false,
              };
              const [result] = await transaction
                .insert(employees)
                .values(staff)
                .returning({ id: employees.id });
              employeeId = result.id;
              const startedAt = new Date();
              if (staff.teamId !== null)
                await transaction.insert(employeeTeamHistory).values({
                  employeeId,
                  teamId: staff.teamId,
                  startedAt,
                  createdByEmployeeId: currentOperationalScope()!.actorEmployeeId,
                });
              if (staff.roleId !== null)
                await transaction.insert(employeeRoleHistory).values({
                  employeeId,
                  roleId: staff.roleId,
                  startedAt,
                  createdByEmployeeId: currentOperationalScope()!.actorEmployeeId,
                });
              await transaction.insert(auditEvents).values({
                entityType: "employee",
                entityId: employeeId,
                action: "created",
                changedBy: username,
                changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
                details: { ...staff, applicantProfileId: id },
              });
            }
            // Both writer orders share organisation_control → employees → profile.
            // Booking writers cannot change these panels while we hold authority
            // and identity locks; inspect ALL candidacies, not just the projection.
            const [ownPanel] = await transaction
              .select({ id: interviewPanelMembers.id })
              .from(rarApplicants)
              .innerJoin(interviews, eq(interviews.rarApplicantId, rarApplicants.id))
              .innerJoin(
                interviewPanelMembers,
                eq(interviewPanelMembers.interviewId, interviews.id)
              )
              .where(
                and(
                  eq(rarApplicants.applicantProfileId, id),
                  eq(interviewPanelMembers.employeeId, employeeId)
                )
              )
              .limit(1);
            if (ownPanel) return { status: "conflict" };
            await transaction
              .update(applicantProfiles)
              .set({ employeeId })
              .where(eq(applicantProfiles.id, id));
            await transaction.insert(auditEvents).values({
              entityType: "applicant",
              entityId: id,
              action: "employee_linked",
              changedBy: username,
              changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
              details: { employeeId },
            });
            return { status: "linked", candidate: (await readDetail(transaction, id))! };
          }
        );
      } catch (error) {
        // Unique employee links (and namecodes) remain safe even across races;
        // the transaction has rolled back any employee/history rows we created.
        if (duplicateEntry(error)) return { status: "conflict" };
        throw error;
      }
    },
  };
}
