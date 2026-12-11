import {
  hasAccessPermission,
  type SecurityRole,
  type GraduateCommand,
  type GraduateWorkspace,
} from "@nlistly/shared";
import { and, eq } from "drizzle-orm";
import * as s from "../schema.js";
import { createManualStarter } from "../induction/intake.js";
import { currentOperationalScope, operationalTransaction } from "../scope/operationalScope.js";
import type { Database } from "../induction/common.js";
import { fail, graduateAudit, graduateDepartment, requireNoOtherProgramme } from "./common.js";
import { loadOrganisationScope } from "../organisation/organisation.js";
import { readGraduateWorkspace } from "./read.js";
import { assignGraduateInductionCohort } from "./inductionCohort.js";
import { runProgrammeCommand } from "./programme.js";
import { parseGraduateCommand } from "../../features/graduates/input.js";
import { db as productionDb } from "../index.js";

export type GraduateStore = {
  workspace(username: string, expectedActorId?: number): Promise<GraduateWorkspace>;
  run(username: string, command: GraduateCommand, expectedActorId?: number): Promise<number>;
};

function verifyActor(actor: number, expectedActorId?: number) {
  if (expectedActorId !== undefined && actor !== expectedActorId)
    fail(403, "graduate_actor_changed", "Your employee account changed. Reload and try again.");
}

export function createGraduateStore(database: Database = productionDb): GraduateStore {
  return {
    workspace(username, expectedActorId) {
      return database.transaction(
        async (tx) => {
          const scope = await loadOrganisationScope(tx, username);
          verifyActor(scope.actorEmployeeId, expectedActorId);
          const [actor] = await tx
            .select({ role: s.employees.securityRole })
            .from(s.employees)
            .where(eq(s.employees.id, scope.actorEmployeeId));
          if (
            !hasAccessPermission(
              actor?.role as SecurityRole | null,
              "manage:graduates",
              scope.specialistAssignments
            )
          )
            fail(403, "graduate_access_denied", "Graduate management permission is required.");
          return readGraduateWorkspace(tx, scope);
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async run(username, input, expectedActorId) {
      const command = parseGraduateCommand(input);
      if (!command) fail(400, "graduate_invalid_input", "Check the graduate workflow input.");

      return operationalTransaction(database, username, "manage:graduates", async (tx) => {
        const { actorEmployeeId: actor, isAdministrator } = currentOperationalScope()!;
        verifyActor(actor, expectedActorId);
        if (command.kind === "assign-induction-cohort")
          return assignGraduateInductionCohort(
            tx,
            username,
            actor,
            command.id,
            command.inductionCohortId
          );
        if (command.kind === "enrol") {
          const [employee] = await tx
            .select()
            .from(s.employees)
            .where(
              and(
                eq(s.employees.id, command.employeeId),
                eq(s.employees.disabled, false),
                graduateDepartment(s.employees.orgUnitId)
              )
            );
          if (!employee)
            fail(404, "graduate_employee_not_found", "Choose an existing active employee.");
          await requireNoOtherProgramme(tx, employee.id);
          const [created] = await tx
            .insert(s.graduates)
            .values({
              sourceEmployeeId: employee.id,
              programmeOrgUnitId: employee.orgUnitId,
              createdByEmployeeId: actor,
            })
            .returning({ id: s.graduates.id });
          if (command.inductionCohortId !== undefined)
            await createManualStarter(tx, username, actor, employee, {
              cohortId: command.inductionCohortId,
            });
          await graduateAudit(tx, username, actor, created.id, "enrolled", {
            source: "employee",
            employeeId: employee.id,
            programmeOrgUnitId: employee.orgUnitId,
            inductionCohortId: command.inductionCohortId ?? null,
          });
          return created.id;
        }
        return runProgrammeCommand(tx, username, actor, isAdministrator, command);
      });
    },
  };
}
