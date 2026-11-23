import type {
  EmployeeImportRequest,
  EmployeeImportPreview,
  EmployeeImportResult,
} from "@nlistly/shared";
import { db as productionDb } from "../index.js";
import { asc, eq } from "drizzle-orm";
import { planEmployeeImport } from "../../features/transfer/employeeImport.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import { currentOperationalScope, operationalTransaction } from "../scope/operationalScope.js";
import { lockEmployeeGraph, validateLineManager } from "../people/employeeReportingLines.js";
import { validateEmployeePlacement } from "../people/employees.js";
import {
  auditEvents,
  employees,
  employeeRoleHistory,
  employeeTeamHistory,
  locations,
  orgUnits,
  roles,
  teams,
} from "../schema.js";
export type EmployeeImportStore = {
  preview: (input: EmployeeImportRequest, username: string) => Promise<EmployeeImportPreview>;
  import: (input: EmployeeImportRequest, username: string) => Promise<EmployeeImportResult>;
};
type Transaction = Parameters<Parameters<typeof productionDb.transaction>[0]>[0];
async function plan(tx: Transaction, input: EmployeeImportRequest) {
  await lockEmployeeGraph(tx);
  const departments = await tx
    .select({ id: orgUnits.id, name: orgUnits.name })
    .from(orgUnits)
    .orderBy(asc(orgUnits.id))
    .for("share");
  const roleRows = await tx
    .select({ id: roles.id, name: roles.name })
    .from(roles)
    .orderBy(asc(roles.id))
    .for("share");
  const locationRows = await tx
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .orderBy(asc(locations.id))
    .for("share");
  const teamRows = await tx
    .select({ id: teams.id, name: teams.name, orgUnitId: teams.orgUnitId })
    .from(teams)
    .orderBy(asc(teams.id))
    .for("share");
  const people = await tx
    .select({
      id: employees.id,
      namecode: employees.namecode,
      firstName: employees.firstName,
      lastName: employees.lastName,
      disabled: employees.disabled,
      lineManagerId: employees.lineManagerId,
    })
    .from(employees);
  try {
    return planEmployeeImport(input.csv, input.mapping, {
      departments,
      roles: roleRows,
      locations: locationRows,
      teams: teamRows,
      employees: people,
    });
  } catch (error) {
    throw new CapabilityError(
      400,
      "invalid_employee_csv",
      error instanceof Error ? error.message : "Invalid employee CSV."
    );
  }
}
export function createEmployeeImportStore(database = productionDb): EmployeeImportStore {
  return {
    async preview(input, username) {
      return operationalTransaction(
        database,
        username,
        "import:employees",
        async (tx) => (await plan(tx, input)).preview
      );
    },
    async import(input, username) {
      return operationalTransaction(database, username, "import:employees", async (tx) => {
        // A preview is not authority: reread and rebuild the entire plan under
        // the same organisation/graph locks as manual employee writers.
        const { preview, entries } = await plan(tx, input);
        if (!preview.valid) return { status: "invalid", preview };
        const actorId = currentOperationalScope()!.actorEmployeeId;
        const ids = new Map<string, number>();
        for (const entry of entries) {
          await validateEmployeePlacement(tx, entry.input);
          const [created] = await tx
            .insert(employees)
            .values({
              ...entry.input,
              securityRole: null,
              disabled: false,
              competencyId: null,
              lineManagerId: null,
            })
            .returning({ id: employees.id });
          ids.set(entry.input.namecode!.toLowerCase(), created!.id);
        }
        const graph = await lockEmployeeGraph(tx);
        for (const entry of entries) {
          const id = ids.get(entry.input.namecode!.toLowerCase())!;
          const lineManagerId =
            typeof entry.manager === "string" ? ids.get(entry.manager)! : entry.manager;
          validateLineManager(graph, id, lineManagerId);
          graph.find((employee) => employee.id === id)!.lineManagerId = lineManagerId;
          await tx.update(employees).set({ lineManagerId }).where(eq(employees.id, id));
          if (entry.input.roleId !== null)
            await tx.insert(employeeRoleHistory).values({
              employeeId: id,
              roleId: entry.input.roleId,
              startedAt: new Date(),
              createdByEmployeeId: actorId,
            });
          if (entry.input.teamId !== null)
            await tx.insert(employeeTeamHistory).values({
              employeeId: id,
              teamId: entry.input.teamId,
              startedAt: new Date(),
              createdByEmployeeId: actorId,
            });
          await tx.insert(auditEvents).values({
            entityType: "employee",
            entityId: id,
            action: "created",
            changedBy: username,
            changedByEmployeeId: actorId,
            details: {
              ...entry.input,
              lineManagerId,
              source: "employee_csv_import",
              csvRow: entry.row,
            },
          });
        }
        return { status: "imported", created: entries.length };
      });
    },
  };
}
