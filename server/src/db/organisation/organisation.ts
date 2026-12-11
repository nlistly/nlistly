import { and, asc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  hasAccessPermission,
  hasPermission,
  reportingSubtreeIds,
  roleOrder,
  type DepartmentScopeReview,
  type OrganisationAdminData,
  type OrganisationOptions,
  type OrganisationSettings,
  type OrgDirectoryResponse,
  type OrgScopeGrantInput,
  type OrgScopeGrantsResponse,
  type OrgScopeSnapshot,
  type OrgUnit,
  type OrgUnitInput,
  type Permission,
  type SecurityRole,
} from "@nlistly/shared";
import { actionScope } from "../scope/actionScope.js";
import type { db } from "../index.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import { readDatabaseSnapshot, type ReadSnapshotOptions } from "../readSnapshot.js";
import { withOperationalScope } from "../scope/operationalScopeContext.js";
import {
  auditEvents,
  employeeOrgScopeGrants,
  employees,
  interviewQuestions,
  organisationControl,
  orgUnits,
  rarRecruiters,
  rars,
  roles,
  teams,
} from "../schema.js";

export type OrganisationDatabase = typeof db;
export type OrganisationConnection = Pick<
  OrganisationDatabase,
  "select" | "insert" | "update" | "delete"
>;
type ScopeColumn = AnyPgColumn | SQL;

function hierarchySubtree(
  root: number,
  graph: readonly { id: number; lineManagerId: number | null }[]
) {
  try {
    return reportingSubtreeIds(root, graph);
  } catch {
    throw new CapabilityError(
      409,
      "organisation_hierarchy_invalid",
      "Organisation hierarchy requires correction"
    );
  }
}

/** Scope does not grant action or private-data access. Reads share the caller’s snapshot; writes lock control then employees before domain rows. */
export async function loadOrganisationScope(
  connection: OrganisationConnection,
  username: string,
  options: { lock?: boolean } = {}
): Promise<OrgScopeSnapshot> {
  if (options.lock) {
    const [control] = await connection
      .select()
      .from(organisationControl)
      .where(eq(organisationControl.id, 1))
      .for("update");
    if (!control)
      throw new CapabilityError(
        409,
        "organisation_not_initialized",
        "Organisation setup is required"
      );
  }
  const employeeQuery = connection
    .select({
      id: employees.id,
      namecode: employees.namecode,
      securityRole: employees.securityRole,
      specialistAssignments: employees.specialistAssignments,
      disabled: employees.disabled,
      lineManagerId: employees.lineManagerId,
      orgUnitId: employees.orgUnitId,
    })
    .from(employees)
    .orderBy(asc(employees.id));
  const graph = await (options.lock ? employeeQuery.for("update") : employeeQuery);
  // Match the existing account lookup/Capability contract: case only, never padding or accents.
  const account = username.toLowerCase();
  const actor = graph.find((row) => row.namecode?.toLowerCase() === account);
  if (
    !username ||
    !actor ||
    actor.disabled ||
    !hasPermission(actor.securityRole as SecurityRole | null, "view:org")
  ) {
    throw new CapabilityError(
      403,
      "organisation_access_denied",
      "Active app-enabled employee required"
    );
  }
  const unitQuery = connection.select().from(orgUnits).orderBy(asc(orgUnits.id));
  const units = await (options.lock ? unitQuery.for("update") : unitQuery);
  const grantQuery = connection
    .select()
    .from(employeeOrgScopeGrants)
    .where(eq(employeeOrgScopeGrants.employeeId, actor.id))
    .orderBy(asc(employeeOrgScopeGrants.orgUnitId));
  const grants = await (options.lock ? grantQuery.for("update") : grantQuery);
  const unitIds = new Set<number>();
  const unitGraph = units.map((unit) => ({ id: unit.id, lineManagerId: unit.parentId }));
  for (const grant of grants) {
    if (!units.some((unit) => unit.id === grant.orgUnitId)) continue;
    const ids = grant.includeDescendants
      ? hierarchySubtree(grant.orgUnitId, unitGraph)
      : [grant.orgUnitId];
    for (const id of ids) unitIds.add(id);
  }
  return {
    actorEmployeeId: actor.id,
    isAdministrator: actor.securityRole === "admin",
    baseRole: actor.securityRole as SecurityRole,
    specialistAssignments: (actor.specialistAssignments ?? []).map((assignment) => ({
      ...assignment,
      departmentIds: assignment.departmentIds.filter((id) => units.some((unit) => unit.id === id)),
    })),
    employeeIds: hierarchySubtree(actor.id, graph),
    orgUnitIds: [...unitIds].sort((a, b) => a - b),
  };
}

/** Explicit delegation only: being employed in a unit is not a unit grant. */
export function orgUnitScopePredicate(
  scope: OrgScopeSnapshot,
  orgUnitId: ScopeColumn = employees.orgUnitId
): SQL {
  return scope.isAdministrator
    ? sql`true`
    : scope.orgUnitIds.length
      ? inArray(sql<number>`${orgUnitId}`, scope.orgUnitIds)
      : sql`false`;
}
export function employeeScopePredicate(
  scope: OrgScopeSnapshot,
  employeeId: ScopeColumn = employees.id,
  orgUnitId: ScopeColumn = employees.orgUnitId
): SQL {
  if (scope.isAdministrator) return sql`true`;
  return or(
    scope.employeeIds.length ? inArray(sql<number>`${employeeId}`, scope.employeeIds) : sql`false`,
    orgUnitScopePredicate(scope, orgUnitId)
  )!;
}
export function rarScopePredicate(
  scope: OrgScopeSnapshot,
  columns: { id: ScopeColumn; orgUnitId: ScopeColumn; hiringManagerEmployeeId: ScopeColumn } = rars,
  includeRecruiter = true
): SQL {
  if (scope.isAdministrator) return sql`true`;
  // An explicit department assignment supersedes old named recruiter access.
  // Ordinary department and hiring-manager/reporting authority remain independent.
  const allowDirectRecruiter =
    includeRecruiter &&
    !scope.specialistAssignments?.some(
      (assignment) => assignment.role === "recruiter" && assignment.scope === "departments"
    );
  return or(
    orgUnitScopePredicate(scope, columns.orgUnitId),
    scope.employeeIds.length
      ? inArray(sql<number>`${columns.hiringManagerEmployeeId}`, scope.employeeIds)
      : sql`false`,
    allowDirectRecruiter
      ? sql`exists (select 1 from ${rarRecruiters} where ${and(eq(rarRecruiters.rarId, columns.id), eq(rarRecruiters.employeeId, scope.actorEmployeeId))})`
      : undefined
  )!;
}

async function requirePermission(
  connection: OrganisationConnection,
  scope: OrgScopeSnapshot,
  permissions: Permission[]
) {
  const [actor] = await connection
    .select({ securityRole: employees.securityRole })
    .from(employees)
    .where(eq(employees.id, scope.actorEmployeeId));
  if (
    !actor ||
    !permissions.some((permission) =>
      hasAccessPermission(
        actor.securityRole as SecurityRole | null,
        permission,
        scope.specialistAssignments
      )
    )
  ) {
    throw new CapabilityError(
      403,
      "organisation_access_denied",
      "Organisation action not permitted"
    );
  }
}
async function readControl(connection: OrganisationConnection) {
  const [control] = await connection
    .select()
    .from(organisationControl)
    .where(eq(organisationControl.id, 1));
  if (!control)
    throw new CapabilityError(
      409,
      "organisation_not_initialized",
      "Organisation setup is required"
    );
  return control;
}

function invalidInput(): never {
  throw new CapabilityError(400, "invalid_organisation_input", "Invalid organisation input");
}
export function organisationId(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 4294967295)
    return invalidInput();
  return value;
}
export function organisationPathId(value: unknown): number {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,9}$/.test(value)) return invalidInput();
  return organisationId(Number(value));
}
function inputRecord(value: unknown, allowed: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    return invalidInput();
  return value as Record<string, unknown>;
}
export function organisationUnitInput(value: unknown): OrgUnitInput {
  const input = inputRecord(value, ["name", "parentId"]);
  if (
    typeof input.name !== "string" ||
    !input.name.trim() ||
    input.name.trim().length > 150 ||
    /[\u0000-\u001f\u007f]/.test(input.name)
  )
    return invalidInput();
  return {
    name: input.name.trim(),
    parentId: input.parentId === null ? null : organisationId(input.parentId),
  };
}
export function organisationSettingsInput(value: unknown): OrganisationSettings {
  const input = inputRecord(value, ["timeZone", "revision"]);
  const zone = input.timeZone;
  if (
    typeof zone !== "string" ||
    zone.length > 64 ||
    (zone !== "UTC" && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+.-]+)+$/.test(zone))
  )
    return invalidInput();
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone }).format();
  } catch {
    return invalidInput();
  }
  return { timeZone: zone, revision: organisationId(input.revision) };
}
export function organisationGrantsInput(value: unknown): OrgScopeGrantInput[] {
  if (!Array.isArray(value) || value.length > 10000) return invalidInput();
  const seen = new Set<number>();
  return value
    .map((item) => {
      const input = inputRecord(item, ["orgUnitId", "includeDescendants"]);
      const orgUnitId = organisationId(input.orgUnitId);
      if (seen.has(orgUnitId) || typeof input.includeDescendants !== "boolean")
        return invalidInput();
      seen.add(orgUnitId);
      return { orgUnitId, includeDescendants: input.includeDescendants };
    })
    .sort((a, b) => a.orgUnitId - b.orgUnitId);
}
export function departmentScopeReviewInput(value: unknown): DepartmentScopeReview {
  const input = inputRecord(value, ["revision", "actorEmployeeId", "binding"]);
  if (typeof input.binding !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(input.binding))
    return invalidInput();
  return {
    revision: organisationId(input.revision),
    actorEmployeeId: organisationId(input.actorEmployeeId),
    binding: input.binding,
  };
}
export function departmentScopesInput(value: unknown) {
  const input = inputRecord(value, ["expected", "selected", "review"]);
  return {
    expected: organisationGrantsInput(input.expected),
    selected: organisationGrantsInput(input.selected),
    review: departmentScopeReviewInput(input.review),
  };
}

async function readGrants(
  tx: OrganisationConnection,
  employeeId: number
): Promise<OrgScopeGrantsResponse> {
  const [target] = await tx
    .select({ id: employees.id })
    .from(employees)
    .where(eq(employees.id, employeeId));
  if (!target) throw new CapabilityError(404, "not_found", "Employee not found");
  const grants = await tx
    .select({
      employeeId: employeeOrgScopeGrants.employeeId,
      orgUnitId: employeeOrgScopeGrants.orgUnitId,
      includeDescendants: employeeOrgScopeGrants.includeDescendants,
    })
    .from(employeeOrgScopeGrants)
    .where(eq(employeeOrgScopeGrants.employeeId, employeeId))
    .orderBy(asc(employeeOrgScopeGrants.orgUnitId));
  return { employeeId, grants };
}
function validateUnit(units: OrgUnit[], input: OrgUnitInput, id?: number) {
  if (units.some((unit) => unit.id !== id && unit.name.toLowerCase() === input.name.toLowerCase()))
    throw new CapabilityError(
      409,
      "org_unit_name_conflict",
      "An organisation unit with that name already exists"
    );
  if (input.parentId !== null && !units.some((unit) => unit.id === input.parentId))
    return invalidInput();
  const parents = new Map(units.map((unit) => [unit.id, unit.parentId]));
  const seen = new Set<number>(id === undefined ? [] : [id]);
  let parent = input.parentId;
  while (parent !== null) {
    if (seen.has(parent))
      throw new CapabilityError(409, "org_unit_cycle", "Organisation units cannot form a cycle");
    seen.add(parent);
    parent = parents.get(parent) ?? null;
  }
}
async function bumpRevision(tx: OrganisationConnection) {
  const control = await readControl(tx);
  if (control.revision >= 4294967295)
    throw new CapabilityError(
      409,
      "organisation_revision_exhausted",
      "Organisation revision requires maintenance"
    );
  await tx
    .update(organisationControl)
    .set({ revision: control.revision + 1 })
    .where(eq(organisationControl.id, 1));
}
export type ScopeReviewAuthority = Pick<DepartmentScopeReview, "actorEmployeeId" | "revision">;

export function scopeReviewConflict() {
  return new CapabilityError(
    409,
    "org_scopes_conflict",
    "Department scope review is missing or stale. Reopen the editor and review the current grants and hierarchy."
  );
}

export async function hasLockedDepartmentGrants(tx: OrganisationConnection, employeeId: number) {
  const [grant] = await tx
    .select({ orgUnitId: employeeOrgScopeGrants.orgUnitId })
    .from(employeeOrgScopeGrants)
    .where(eq(employeeOrgScopeGrants.employeeId, employeeId))
    .limit(1);
  return Boolean(grant);
}

/** Validate before any access writes, then apply at the caller's existing write position. */
export async function prepareLockedDepartmentScopes(
  tx: OrganisationConnection,
  employeeId: number,
  selected: OrgScopeGrantInput[],
  username: string,
  actorId: number,
  expected: OrgScopeGrantInput[],
  review: ScopeReviewAuthority
): Promise<() => Promise<OrgScopeGrantsResponse>> {
  if (employeeId === actorId)
    throw new CapabilityError(
      403,
      "self_edit_denied",
      "You cannot change your own organisation scope grants"
    );
  if (review.actorEmployeeId !== actorId)
    throw new CapabilityError(
      409,
      "org_scope_review_identity_conflict",
      "The signed-in employee identity changed. Reopen the editor and review department scopes again."
    );
  if ((await readControl(tx)).revision !== review.revision) throw scopeReviewConflict();
  const before = await readGrants(tx, organisationId(employeeId));
  const baseline = before.grants.map(({ orgUnitId, includeDescendants }) => ({
    orgUnitId,
    includeDescendants,
  }));
  const snapshot = JSON.stringify(baseline);
  if (JSON.stringify(organisationGrantsInput(expected)) !== snapshot)
    throw new CapabilityError(
      409,
      "org_scopes_conflict",
      "Department scopes changed since you opened the editor. Reopen it and review the current grants."
    );
  const values = organisationGrantsInput(selected);
  if (JSON.stringify(values) === snapshot) return async () => before;
  const units = await tx.select({ id: orgUnits.id }).from(orgUnits);
  const unitIds = new Set(units.map((unit) => unit.id));
  if (values.some((grant) => !unitIds.has(grant.orgUnitId))) return invalidInput();

  return async () => {
    const grants = values.map((grant) => ({ employeeId, ...grant }));
    await tx
      .delete(employeeOrgScopeGrants)
      .where(eq(employeeOrgScopeGrants.employeeId, employeeId));
    if (grants.length) await tx.insert(employeeOrgScopeGrants).values(grants);
    await bumpRevision(tx);
    await tx.insert(auditEvents).values({
      entityType: "employee",
      entityId: employeeId,
      action: "org_scopes_replaced",
      changedBy: username,
      changedByEmployeeId: actorId,
      details: { before: before.grants, after: grants },
    });
    return { employeeId, grants };
  };
}

function hasDatabaseCode(error: unknown, code: string): boolean {
  if (!error || typeof error !== "object") return false;
  const failure = error as { code?: unknown; cause?: unknown };
  return (
    failure.code === code ||
    (failure.cause !== undefined && failure.cause !== error && hasDatabaseCode(failure.cause, code))
  );
}

/** Picker current values only; never a reusable scope or write-authority grant. */
export type OrganisationOptionsContext =
  { employeeId: number; rarId?: never } | { rarId: number; employeeId?: never };
export type OrganisationStore = ReturnType<typeof createOrganisationStore>;
/** DB injection is deliberate: importing policy/routes never connects to a configured service. */
export function createOrganisationStore(database: OrganisationDatabase) {
  function read<T>(
    username: string,
    action: (tx: OrganisationConnection, scope: OrgScopeSnapshot) => Promise<T>
  ) {
    return database.transaction(
      async (tx) => action(tx, await loadOrganisationScope(tx, username)),
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }
  async function write<T>(
    username: string,
    permission: Permission,
    action: (tx: OrganisationConnection, scope: OrgScopeSnapshot) => Promise<T>
  ): Promise<T> {
    try {
      return await database.transaction(
        async (tx) => {
          const scope = await loadOrganisationScope(tx, username, { lock: true });
          await requirePermission(tx, scope, [permission]);
          return action(tx, scope);
        },
        { isolationLevel: "read committed", accessMode: "read write" }
      );
    } catch (error) {
      if (hasDatabaseCode(error, "23505"))
        throw new CapabilityError(
          409,
          "org_unit_name_conflict",
          "An organisation unit with that name already exists"
        );
      if (hasDatabaseCode(error, "23503") || hasDatabaseCode(error, "23001"))
        throw new CapabilityError(409, "org_unit_in_use", "Organisation unit is still referenced");
      throw error;
    }
  }
  return {
    /** Keep scope AND every default store SELECT in the same engine snapshot. */
    readSnapshot: <T>(
      username: string,
      action: () => Promise<T>,
      options?: ReadSnapshotOptions
    ): Promise<T> =>
      readDatabaseSnapshot(
        database,
        async (tx) => withOperationalScope(await loadOrganisationScope(tx, username), action),
        options
      ),
    scope: (username: string) => read(username, async (_tx, scope) => scope),
    adminData: (username: string): Promise<OrganisationAdminData> =>
      read(username, async (tx, scope) => {
        await requirePermission(tx, scope, ["manage:settings"]);
        const control = await readControl(tx);
        return {
          units: await tx.select().from(orgUnits).orderBy(asc(orgUnits.id)),
          settings: { timeZone: control.timeZone, revision: control.revision },
        };
      }),
    directory: (username: string): Promise<OrgDirectoryResponse> =>
      read(username, async (tx) => {
        const control = await readControl(tx);
        const units = await tx.select().from(orgUnits).orderBy(asc(orgUnits.id));
        // SQL projection is the directory privacy boundary, not a full employee DTO.
        const people = await tx
          .select({
            id: employees.id,
            namecode: employees.namecode,
            firstName: employees.firstName,
            lastName: employees.lastName,
            title: roles.title,
            teamId: employees.teamId,
            teamName: teams.name,
            lineManagerId: employees.lineManagerId,
            orgUnitId: employees.orgUnitId,
            orgUnitName: orgUnits.name,
            disabled: employees.disabled,
          })
          .from(employees)
          .leftJoin(roles, eq(employees.roleId, roles.id))
          .leftJoin(teams, eq(employees.teamId, teams.id))
          .innerJoin(orgUnits, eq(employees.orgUnitId, orgUnits.id))
          .orderBy(asc(employees.id));
        return { people, units, revision: control.revision, generatedAt: new Date().toISOString() };
      }),
    options: (
      username: string,
      context?: OrganisationOptionsContext
    ): Promise<OrganisationOptions> =>
      read(username, async (tx, scope) => {
        const input =
          context === undefined ? undefined : inputRecord(context, ["employeeId", "rarId"]);
        if (input && Object.keys(input).length !== 1) return invalidInput();
        await requirePermission(
          tx,
          scope,
          input
            ? ["employeeId" in input ? "manage:people" : "manage:rar"]
            : ["manage:people", "manage:rar"]
        );
        const pickerScope =
          input && "employeeId" in input ? scope : actionScope(scope, "manage:rar");
        let currentOrgUnitId: number | undefined;
        let currentHiringManagerId: number | null = null;
        let currentRarId: number | undefined;
        if (input && "employeeId" in input) {
          const employeeId = organisationId(input.employeeId);
          const [current] = await tx
            .select({ orgUnitId: employees.orgUnitId })
            .from(employees)
            .where(and(eq(employees.id, employeeId), employeeScopePredicate(scope)));
          if (!current)
            throw new CapabilityError(404, "not_found", "Organisation context not found");
          currentOrgUnitId = current.orgUnitId;
        } else if (input) {
          currentRarId = organisationId(input.rarId);
          const [current] = await tx
            .select({
              orgUnitId: rars.orgUnitId,
              hiringManagerEmployeeId: rars.hiringManagerEmployeeId,
            })
            .from(rars)
            .where(and(eq(rars.id, currentRarId), rarScopePredicate(pickerScope)));
          if (!current)
            throw new CapabilityError(404, "not_found", "Organisation context not found");
          currentOrgUnitId = current.orgUnitId;
          currentHiringManagerId = current.hiringManagerEmployeeId;
        }
        // Current values are picker data, never additional department authority.
        const units = await tx
          .select()
          .from(orgUnits)
          .where(
            or(
              orgUnitScopePredicate(pickerScope, orgUnits.id),
              currentOrgUnitId === undefined ? sql`false` : eq(orgUnits.id, currentOrgUnitId)
            )
          )
          .orderBy(asc(orgUnits.id));
        const recruiterRoles = roleOrder.filter((role) => hasPermission(role, "manage:rar"));
        const managerRoles = roleOrder.filter((role) => hasPermission(role, "manage:people"));
        const specialistRecruiter = sql`${employees.specialistAssignments} @> ${JSON.stringify([{ role: "recruiter" }])}::jsonb`;
        const eligibleRoles = roleOrder.filter(
          (role) => recruiterRoles.includes(role) || managerRoles.includes(role)
        );
        const currentOwners =
          currentRarId === undefined
            ? sql`false`
            : or(
                currentHiringManagerId === null
                  ? sql`false`
                  : and(
                      eq(employees.id, currentHiringManagerId),
                      inArray(employees.securityRole, managerRoles)
                    ),
                and(
                  or(inArray(employees.securityRole, recruiterRoles), specialistRecruiter),
                  sql`exists (select 1 from ${rarRecruiters} where ${and(
                    eq(rarRecruiters.rarId, currentRarId),
                    eq(rarRecruiters.employeeId, employees.id)
                  )})`
                )
              );
        const candidates = await tx
          .select({
            id: employees.id,
            namecode: employees.namecode,
            firstName: employees.firstName,
            lastName: employees.lastName,
            orgUnitId: employees.orgUnitId,
            securityRole: employees.securityRole,
            specialistAssignments: employees.specialistAssignments,
          })
          .from(employees)
          .where(
            and(
              eq(employees.disabled, false),
              inArray(employees.securityRole, roleOrder),
              or(inArray(employees.securityRole, eligibleRoles), specialistRecruiter),
              or(employeeScopePredicate(scope), orgUnitScopePredicate(pickerScope), currentOwners)
            )
          )
          .orderBy(asc(employees.id));
        const owners = candidates.map((person) => ({
          id: person.id,
          namecode: person.namecode,
          firstName: person.firstName,
          lastName: person.lastName,
          orgUnitId: person.orgUnitId,
          canRecruit: hasAccessPermission(
            person.securityRole as SecurityRole | null,
            "manage:rar",
            person.specialistAssignments
          ),
          canReview: hasPermission(person.securityRole as SecurityRole | null, "manage:people"),
        }));
        return { units, employees: owners };
      }),
    async createUnit(input: OrgUnitInput, username: string): Promise<OrgUnit> {
      const values = organisationUnitInput(input);
      return write(username, "manage:settings", async (tx, scope) => {
        validateUnit(await tx.select().from(orgUnits), values);
        const [result] = await tx.insert(orgUnits).values(values).returning({ id: orgUnits.id });
        const after = { id: result.id, ...values };
        await bumpRevision(tx);
        await tx.insert(auditEvents).values({
          entityType: "org_unit",
          entityId: after.id,
          action: "created",
          changedBy: username,
          changedByEmployeeId: scope.actorEmployeeId,
          details: { after },
        });
        return after;
      });
    },
    async updateUnit(id: number, input: OrgUnitInput, username: string): Promise<OrgUnit> {
      organisationId(id);
      const values = organisationUnitInput(input);
      return write(username, "manage:settings", async (tx, scope) => {
        const units = await tx.select().from(orgUnits);
        const before = units.find((unit) => unit.id === id);
        if (!before) throw new CapabilityError(404, "not_found", "Organisation unit not found");
        validateUnit(units, values, id);
        const after = { id, ...values };
        await tx.update(orgUnits).set(values).where(eq(orgUnits.id, id));
        await bumpRevision(tx);
        await tx.insert(auditEvents).values({
          entityType: "org_unit",
          entityId: id,
          action: "updated",
          changedBy: username,
          changedByEmployeeId: scope.actorEmployeeId,
          details: { before, after },
        });
        return after;
      });
    },
    async removeUnit(id: number, username: string): Promise<void> {
      organisationId(id);
      return write(username, "manage:settings", async (tx, scope) => {
        const [before] = await tx.select().from(orgUnits).where(eq(orgUnits.id, id));
        if (!before) throw new CapabilityError(404, "not_found", "Organisation unit not found");
        if (id === 1)
          throw new CapabilityError(
            409,
            "org_unit_in_use",
            "The default organisation unit cannot be removed"
          );
        const references = [
          [orgUnits, orgUnits.parentId],
          [employees, employees.orgUnitId],
          [teams, teams.orgUnitId],
          [rars, rars.orgUnitId],
          [interviewQuestions, interviewQuestions.orgUnitId],
          [employeeOrgScopeGrants, employeeOrgScopeGrants.orgUnitId],
        ] as const;
        for (const [table, column] of references) {
          const [reference] = await tx
            .select({ value: column })
            .from(table)
            .where(eq(column, id))
            .limit(1);
          if (reference)
            throw new CapabilityError(
              409,
              "org_unit_in_use",
              "Move or remove all unit references before deleting this organisation unit"
            );
        }
        const [specialist] = await tx
          .select({ id: employees.id })
          .from(employees)
          .where(
            sql`${employees.specialistAssignments} @> ${JSON.stringify([{ departmentIds: [id] }])}::jsonb`
          )
          .limit(1);
        if (specialist)
          throw new CapabilityError(
            409,
            "org_unit_in_use",
            "Remove specialist assignments for this department first"
          );
        await tx.delete(orgUnits).where(eq(orgUnits.id, id));
        await bumpRevision(tx);
        await tx.insert(auditEvents).values({
          entityType: "org_unit",
          entityId: id,
          action: "deleted",
          changedBy: username,
          changedByEmployeeId: scope.actorEmployeeId,
          details: { before },
        });
      });
    },
    async updateSettings(
      input: OrganisationSettings,
      username: string
    ): Promise<OrganisationSettings> {
      const values = organisationSettingsInput(input);
      return write(username, "manage:settings", async (tx, scope) => {
        const control = await readControl(tx);
        const before = { timeZone: control.timeZone, revision: control.revision };
        if (before.revision !== values.revision)
          throw new CapabilityError(
            409,
            "organisation_revision_conflict",
            "Organisation settings changed; reload before saving"
          );
        await bumpRevision(tx);
        const after = { timeZone: values.timeZone, revision: before.revision + 1 };
        await tx.update(organisationControl).set(after).where(eq(organisationControl.id, 1));
        await tx.insert(auditEvents).values({
          entityType: "organisation",
          entityId: 1,
          action: "settings_updated",
          changedBy: username,
          changedByEmployeeId: scope.actorEmployeeId,
          details: { before, after },
        });
        return after;
      });
    },
    async grants(employeeId: number, username: string): Promise<OrgScopeGrantsResponse> {
      organisationId(employeeId);
      return read(username, async (tx, scope) => {
        await requirePermission(tx, scope, ["manage:security"]);
        return readGrants(tx, employeeId);
      });
    },
    async scopeReview(employeeId: number, username: string) {
      organisationId(employeeId);
      return read(username, async (tx, scope) => {
        await requirePermission(tx, scope, ["manage:security"]);
        return {
          ...(await readGrants(tx, employeeId)),
          units: await tx.select().from(orgUnits).orderBy(asc(orgUnits.id)),
          authority: {
            revision: (await readControl(tx)).revision,
            actorEmployeeId: scope.actorEmployeeId,
          },
        };
      });
    },
    async replaceGrants(
      employeeId: number,
      input: OrgScopeGrantInput[],
      username: string,
      expected: OrgScopeGrantInput[],
      review: ScopeReviewAuthority
    ): Promise<OrgScopeGrantsResponse> {
      return write(username, "manage:security", async (tx, scope) => {
        const apply = await prepareLockedDepartmentScopes(
          tx,
          employeeId,
          input,
          username,
          scope.actorEmployeeId,
          expected,
          review
        );
        return apply();
      });
    },
  };
}
