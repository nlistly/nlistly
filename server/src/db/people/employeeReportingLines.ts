import { asc, sql } from "drizzle-orm";
import type { SecurityRole } from "@nlistly/shared";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import type { db } from "../index.js";
import { employees } from "../schema.js";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Rare reporting-line writes lock the graph before any other row, in PK order.
 * All writers (including employee creation/conversion) must use this helper. */
export async function lockEmployeeGraph(transaction: Transaction) {
  return transaction
    .select({
      id: employees.id,
      lineManagerId: employees.lineManagerId,
      disabled: employees.disabled,
      securityRole: sql<SecurityRole | null>`${employees.securityRole}`,
    })
    .from(employees)
    .orderBy(asc(employees.id))
    .for("update");
}

export function validateLineManager(
  graph: Awaited<ReturnType<typeof lockEmployeeGraph>>,
  employeeId: number | undefined,
  lineManagerId: number | null
) {
  if (lineManagerId === null) return;
  const manager = graph.find((row) => row.id === lineManagerId);
  if (!manager || manager.disabled) {
    throw new CapabilityError(409, "invalid_line_manager", "Select an active line manager");
  }
  const managers = new Map(graph.map((row) => [row.id, row.lineManagerId]));
  const seen = new Set<number>(employeeId === undefined ? [] : [employeeId]);
  let current: number | null = lineManagerId;
  while (current !== null) {
    if (seen.has(current))
      throw new CapabilityError(409, "reporting_cycle", "Reporting lines cannot form a cycle");
    seen.add(current);
    current = managers.get(current) ?? null;
  }
}
