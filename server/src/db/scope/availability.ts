import {
  currentOperationalScope,
  operationalEmployeePredicate,
  operationalTransaction,
} from "./operationalScope.js";
import { and, asc, eq } from "drizzle-orm";
import type { AvailabilityInput, EmployeeAvailability } from "@nlistly/shared";
import { auditEvents, locations, employees, employeeAvailability } from "../schema.js";
import { db as productionDb } from "../index.js";

/** Self-service IDs come from the session; replace the week as one validated unit. */
export type AvailabilityStore = {
  forEmployee: (employeeId: number) => Promise<EmployeeAvailability | undefined>;
  save: (
    employeeId: number,
    input: AvailabilityInput,
    username: string
  ) => Promise<EmployeeAvailability | undefined>;
};

export function createAvailabilityStore(database = productionDb): AvailabilityStore {
  async function read(
    employeeId: number,
    db: Pick<typeof productionDb, "select"> = database
  ): Promise<EmployeeAvailability> {
    const [employee] = await db
      .select({
        timeZone: locations.timeZone,
        opensAt: locations.opensAt,
        closesAt: locations.closesAt,
      })
      .from(employees)
      .leftJoin(locations, eq(employees.locationId, locations.id))
      .where(eq(employees.id, employeeId));
    const slots = await db
      .select({
        id: employeeAvailability.id,
        weekday: employeeAvailability.weekday,
        startTime: employeeAvailability.startTime,
        endTime: employeeAvailability.endTime,
      })
      .from(employeeAvailability)
      .where(eq(employeeAvailability.employeeId, employeeId))
      .orderBy(asc(employeeAvailability.weekday), asc(employeeAvailability.startTime));
    return {
      employeeId,
      timeZone: employee?.timeZone ?? null,
      businessHours:
        employee?.opensAt && employee.closesAt
          ? { opensAt: employee.opensAt, closesAt: employee.closesAt }
          : null,
      slots,
    };
  }

  return {
    async forEmployee(employeeId) {
      const [employee] = await database
        .select({ id: employees.id })
        .from(employees)
        .where(and(eq(employees.id, employeeId), operationalEmployeePredicate()));
      if (!employee) return undefined;
      return read(employeeId);
    },
    async save(employeeId, input, username) {
      return operationalTransaction(database, username, "view:capability", async (tx) => {
        if (currentOperationalScope()?.actorEmployeeId !== employeeId) return undefined;
        const [employee] = await tx
          .select({ id: employees.id })
          .from(employees)
          .where(and(eq(employees.id, employeeId), operationalEmployeePredicate()));
        if (!employee) return undefined;
        const before = await read(employeeId, tx);
        // One transaction: a failure between the delete and the insert would
        // otherwise leave the employee with no availability at all.
        {
          await tx
            .delete(employeeAvailability)
            .where(eq(employeeAvailability.employeeId, employeeId));
          if (input.slots.length > 0) {
            await tx.insert(employeeAvailability).values(
              input.slots.map((slot) => ({
                employeeId,
                weekday: slot.weekday,
                startTime: slot.startTime,
                endTime: slot.endTime,
              }))
            );
          }
        }
        await tx.insert(auditEvents).values({
          entityType: "employee_availability",
          entityId: employeeId,
          action: "updated",
          changedBy: username,
          changedByEmployeeId: employeeId,
          details: {
            slots: { before: before.slots.length, after: input.slots.length },
          },
        });
        return read(employeeId, tx);
      });
    },
  };
}
