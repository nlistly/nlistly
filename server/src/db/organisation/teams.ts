import { and, asc, eq } from "drizzle-orm";
import {
  hasPermission,
  type OrgScopeSnapshot,
  type SecurityRole,
  type TeamDirectoryMember,
  type TeamManagementData,
  type TeamManagementInput,
  type TeamManagementRow,
} from "@nlistly/shared";
import { db } from "../index.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import { loadOrganisationScope, orgUnitScopePredicate } from "./organisation.js";
import {
  currentOperationalScope,
  operationalTransaction,
  withOperationalScope,
} from "../scope/operationalScope.js";
import { auditEvents, employees, employeeTeamHistory, orgUnits, roles, teams } from "../schema.js";

function invalidTeamInput(): never {
  throw new CapabilityError(
    400,
    "invalid_team_input",
    "Provide a team name and an explicit department"
  );
}
export function teamId(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 4294967295)
    return invalidTeamInput();
  return value;
}
export function teamManagementInput(value: unknown): TeamManagementInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalidTeamInput();
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some((key) => !["name", "orgUnitId"].includes(key)) ||
    typeof input.name !== "string" ||
    !input.name.trim() ||
    input.name.trim().length > 150 ||
    /[\u0000-\u001f\u007f]/.test(input.name)
  )
    return invalidTeamInput();
  return { name: input.name.trim(), orgUnitId: teamId(input.orgUnitId) };
}
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function department(tx: Transaction, id: number) {
  const [unit] = await tx
    .select({ id: orgUnits.id, name: orgUnits.name })
    .from(orgUnits)
    .where(eq(orgUnits.id, id))
    .for("update");
  if (!unit)
    throw new CapabilityError(400, "invalid_team_department", "Choose an existing department");
  if (!manages(currentOperationalScope()!, id))
    throw new CapabilityError(
      403,
      "team_scope_denied",
      "The team department is outside your explicit scope"
    );
  return unit;
}
async function readTeam(tx: Transaction, id: number): Promise<TeamManagementRow> {
  const [row] = await tx
    .select({
      id: teams.id,
      name: teams.name,
      orgUnitId: teams.orgUnitId,
      orgUnitName: orgUnits.name,
    })
    .from(teams)
    .leftJoin(orgUnits, eq(teams.orgUnitId, orgUnits.id))
    .where(eq(teams.id, id));
  if (!row) throw new Error("Saved team is missing");
  return { ...row, canManage: true };
}
async function audit(
  tx: Transaction,
  id: number,
  action: string,
  username: string,
  details: unknown
) {
  await tx.insert(auditEvents).values({
    entityType: "team",
    entityId: id,
    action,
    changedBy: username,
    changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
    details,
  });
}

export type TeamStore = ReturnType<typeof createTeamStore>;
/** Direct consumers resolve their own current actor and snapshot; ALS is not authority. */
export function createTeamStore(database: typeof db = db) {
  async function write<T>(
    username: string,
    action: (tx: Transaction) => Promise<T>,
    options?: Parameters<typeof database.transaction>[1]
  ): Promise<T> {
    try {
      return await operationalTransaction(database, username, "manage:teams", action, options);
    } catch (error) {
      if (databaseErrorCode(error, "23505"))
        throw new CapabilityError(
          409,
          "team_name_conflict",
          "A team with that name already exists"
        );
      throw error;
    }
  }
  return {
    async create(value: TeamManagementInput, username: string): Promise<TeamManagementRow> {
      const input = teamManagementInput(value);
      return write(username, async (tx) => {
        await department(tx, input.orgUnitId);
        const [result] = await tx.insert(teams).values(input).returning({ id: teams.id });
        const id = result.id;
        await audit(tx, id, "created", username, input);
        return readTeam(tx, id);
      });
    },
    async update(
      id: number,
      value: TeamManagementInput,
      username: string
    ): Promise<TeamManagementRow | undefined> {
      teamId(id);
      const input = teamManagementInput(value);
      return write(
        username,
        async (tx) => {
          const [existing] = await tx
            .select()
            .from(teams)
            .where(
              and(
                eq(teams.id, id),
                orgUnitScopePredicate(currentOperationalScope()!, teams.orgUnitId)
              )
            )
            .for("update");
          if (!existing) return undefined;
          // The graph's department and employee locks already precede the team
          // resource lock. Both old and proposed departments require delegation.
          await department(tx, input.orgUnitId);
          if (existing.orgUnitId !== input.orgUnitId) {
            const members = await tx
              .select({ id: employees.id })
              .from(employees)
              .where(eq(employees.teamId, id))
              .for("update");
            if (members.length)
              throw new CapabilityError(
                409,
                "team_department_mismatch",
                "Remove or move every team member before changing the team's department"
              );
          }
          await tx.update(teams).set(input).where(eq(teams.id, id));
          await audit(tx, id, "updated", username, { before: existing, after: input });
          return readTeam(tx, id);
        },
        { isolationLevel: "read committed" }
      );
    },
    async remove(id: number, username: string): Promise<boolean> {
      teamId(id);
      return write(
        username,
        async (tx) => {
          const [existing] = await tx
            .select()
            .from(teams)
            .where(
              and(
                eq(teams.id, id),
                orgUnitScopePredicate(currentOperationalScope()!, teams.orgUnitId)
              )
            )
            .for("update");
          if (!existing) return false;
          // Deliberately unbounded locking reads, including disabled members.
          // The locked parent and restrictive FKs serialize new references;
          // PostgreSQL has no empty reference-range locks.
          const members = await tx
            .select({ id: employees.id })
            .from(employees)
            .where(eq(employees.teamId, id))
            .for("update");
          if (members.length)
            throw new CapabilityError(
              409,
              "team_in_use",
              "This team cannot be deleted while referenced by employees"
            );
          const history = await tx
            .select({ id: employeeTeamHistory.id })
            .from(employeeTeamHistory)
            .where(eq(employeeTeamHistory.teamId, id))
            .for("update");
          if (history.length)
            throw new CapabilityError(
              409,
              "team_in_use",
              "This team cannot be deleted while referenced by team history records"
            );
          await tx.delete(teams).where(eq(teams.id, id));
          await audit(tx, id, "deleted", username, existing);
          return true;
        },
        { isolationLevel: "read committed" }
      ).catch((error) => {
        if (databaseErrorCode(error, "23503") || databaseErrorCode(error, "23001"))
          throw new CapabilityError(
            409,
            "team_in_use",
            "This team cannot be deleted while referenced"
          );
        throw error;
      });
    },
    async members(id: number, username: string): Promise<TeamDirectoryMember[]> {
      teamId(id);
      return database.transaction(
        async (tx) => {
          const [actor] = await tx
            .select({ namecode: employees.namecode, role: employees.securityRole })
            .from(employees)
            .where(and(eq(employees.namecode, username), eq(employees.disabled, false)));
          const role = actor?.role as SecurityRole | null | undefined;
          // The namecode index also folds accents. Session identities match case only.
          if (
            !username ||
            actor?.namecode?.toLowerCase() !== username.toLowerCase() ||
            !hasPermission(role, "view:teams") ||
            !hasPermission(role, "view:org")
          )
            throw new CapabilityError(403, "team_access_denied", "Team directory access required");
          const [team] = await tx.select({ id: teams.id }).from(teams).where(eq(teams.id, id));
          if (!team) throw new CapabilityError(404, "not_found", "Team not found");
          return tx
            .select({
              id: employees.id,
              firstName: employees.firstName,
              lastName: employees.lastName,
              title: roles.title,
            })
            .from(employees)
            .leftJoin(roles, eq(employees.roleId, roles.id))
            .where(and(eq(employees.teamId, id), eq(employees.disabled, false)))
            .orderBy(asc(employees.lastName), asc(employees.firstName), asc(employees.id));
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async list(username: string): Promise<TeamManagementData> {
      return database.transaction(
        async (tx) => {
          const scope = await loadOrganisationScope(tx, username);
          const [actor] = await tx
            .select({ securityRole: employees.securityRole, disabled: employees.disabled })
            .from(employees)
            .where(eq(employees.id, scope.actorEmployeeId));
          if (
            !actor ||
            actor.disabled ||
            !hasPermission(actor.securityRole as SecurityRole | null, "view:teams")
          )
            throw new CapabilityError(403, "team_access_denied", "Team viewing access required");
          const canWrite = hasPermission(actor.securityRole as SecurityRole | null, "manage:teams");
          return withOperationalScope(scope, async () => {
            // Organisation-wide structural metadata only; write authority remains
            // explicitly department-scoped and never follows reporting/membership.
            const rows = await tx
              .select({
                id: teams.id,
                name: teams.name,
                orgUnitId: teams.orgUnitId,
                orgUnitName: orgUnits.name,
              })
              .from(teams)
              .leftJoin(orgUnits, eq(teams.orgUnitId, orgUnits.id))
              .orderBy(asc(teams.id));
            const departments = canWrite
              ? await tx
                  .select({ id: orgUnits.id, name: orgUnits.name })
                  .from(orgUnits)
                  .where(orgUnitScopePredicate(scope, orgUnits.id))
                  .orderBy(asc(orgUnits.id))
              : [];
            return {
              teams: rows.map((row) => ({
                ...row,
                canManage: canWrite && manages(scope, row.orgUnitId),
              })),
              departments,
            };
          });
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
  };
}
function databaseErrorCode(error: unknown, code: string): boolean {
  if (!error || typeof error !== "object") return false;
  const failure = error as { code?: unknown; cause?: unknown };
  return (
    failure.code === code ||
    (failure.cause !== undefined &&
      failure.cause !== error &&
      databaseErrorCode(failure.cause, code))
  );
}
function manages(scope: OrgScopeSnapshot, orgUnitId: number): boolean {
  return scope.isAdministrator || scope.orgUnitIds.includes(orgUnitId);
}
