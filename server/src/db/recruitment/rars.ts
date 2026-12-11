import { actionScope } from "../scope/actionScope.js";
import {
  currentOperationalScope,
  operationalRarPredicate,
  operationalTransaction,
} from "../scope/operationalScope.js";
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import {
  hasAccessPermission,
  hasPermission,
  type RarInput,
  type RarOptions,
  type RarStatusStage,
  type SecurityRole,
} from "@nlistly/shared";
import {
  auditEvents,
  employees,
  graduateRars,
  locations,
  locationRooms,
  orgUnits,
  rarApplicants,
  rarRecruiters,
  rarStatuses,
  rars,
  roles,
} from "../schema.js";
import { db as productionDb } from "../index.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import { createRequisitionLinkSettingsStore } from "../settings/requisitionSettings.js";
import { normalizeRequisitionReference } from "../../features/recruitment/requisitionIdentity.js";

export type RarStore = {
  list: () => Promise<unknown[]>;
  options: () => Promise<RarOptions>;
  create: (input: RarInput, username: string) => Promise<unknown>;
  update: (id: number, input: RarInput, username: string) => Promise<unknown | undefined>;
  remove: (id: number, username: string) => Promise<boolean>;
};

type Database = typeof productionDb;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
/** New records never infer responsibility from audit provenance. Existing
 * unassigned records can retain null owners, visibly flagged for assignment. */
export async function validateRarOwnership(
  tx: Transaction,
  input: RarInput,
  existing?: typeof rars.$inferSelect
) {
  const unitId = input.orgUnitId ?? existing?.orgUnitId;
  const managerId =
    input.hiringManagerEmployeeId === undefined
      ? existing?.hiringManagerEmployeeId
      : input.hiringManagerEmployeeId;
  const recruiters = input.recruiterEmployeeIds;
  if (
    !Number.isSafeInteger(unitId) ||
    !unitId ||
    (!existing &&
      (!Number.isSafeInteger(managerId) ||
        !managerId ||
        !Array.isArray(recruiters) ||
        recruiters.length === 0)) ||
    (managerId !== null &&
      managerId !== undefined &&
      (!Number.isSafeInteger(managerId) || managerId < 1)) ||
    (recruiters !== undefined &&
      (!Array.isArray(recruiters) ||
        recruiters.length > 100 ||
        recruiters.some((id) => !Number.isSafeInteger(id) || id < 1) ||
        new Set(recruiters).size !== recruiters.length))
  )
    throw new CapabilityError(
      400,
      "rar_ownership_required",
      "Select an explicit department, eligible hiring manager and recruiter(s)"
    );
  const ordinary = currentOperationalScope();
  const scope = ordinary && actionScope(ordinary, "manage:rar");
  const ownershipChanged =
    !existing || existing.orgUnitId !== unitId || existing.hiringManagerEmployeeId !== managerId;
  if (
    !scope ||
    (ownershipChanged &&
      !scope.isAdministrator &&
      !scope.orgUnitIds.includes(unitId) &&
      !scope.employeeIds.includes(managerId ?? 0))
  )
    throw new CapabilityError(
      403,
      "rar_ownership_denied",
      "The proposed RAR ownership is outside your scope"
    );
  const [unit] = await tx.select({ id: orgUnits.id }).from(orgUnits).where(eq(orgUnits.id, unitId));
  if (!unit) throw new CapabilityError(400, "invalid_org_unit", "Select an existing department");
  const ownerIds = [...new Set([...(managerId ? [managerId] : []), ...(recruiters ?? [])])].sort(
    (a, b) => a - b
  );
  const owners = ownerIds.length
    ? await tx
        .select({
          id: employees.id,
          disabled: employees.disabled,
          securityRole: employees.securityRole,
          specialistAssignments: employees.specialistAssignments,
        })
        .from(employees)
        .where(inArray(employees.id, ownerIds))
        .orderBy(asc(employees.id))
        .for("share")
    : [];
  const eligible = (id: number, permission: "manage:rar" | "manage:review-decisions") =>
    owners.some(
      (owner) =>
        owner.id === id &&
        !owner.disabled &&
        (hasPermission(owner.securityRole as SecurityRole | null, permission) ||
          (hasAccessPermission(
            owner.securityRole as SecurityRole | null,
            permission,
            owner.specialistAssignments
          ) &&
            owner.specialistAssignments?.some(
              (assignment) =>
                assignment.role === "recruiter" &&
                (assignment.scope === "legacy" ||
                  assignment.scope === "organisation" ||
                  assignment.departmentIds.includes(unitId))
            )))
    );
  if (
    (managerId && !eligible(managerId, "manage:review-decisions")) ||
    recruiters?.some((id) => !eligible(id, "manage:rar"))
  )
    throw new CapabilityError(
      409,
      "rar_owner_ineligible",
      "RAR owners must be active employees with the required recruitment/review authority"
    );
  return {
    orgUnitId: unitId,
    hiringManagerEmployeeId: managerId ?? null,
    recruiterEmployeeIds: recruiters,
  };
}
async function validateRarLookups(tx: Transaction, input: RarInput) {
  for (const [table, id, label] of [
    [roles, input.roleId, "role"],
    [locations, input.locationId, "location"],
    [rarStatuses, input.statusId, "status"],
  ] as const) {
    const [row] = await tx
      .select({ id: table.id })
      .from(table)
      .where(eq(table.id, id))
      .for("share");
    if (!row) throw new CapabilityError(400, `invalid_${label}`, `Select an existing ${label}`);
  }
}
const duplicateReq = () =>
  new CapabilityError(
    409,
    "duplicate_req",
    "This REQ is already assigned to another RAR. Enter a unique REQ."
  );
async function validateReq(tx: Transaction, req: string | null, existingId?: number) {
  if (req === null) return;
  if (req.length > 100)
    throw new CapabilityError(
      400,
      "invalid_req",
      "REQ must not exceed 100 characters after formatting"
    );
  const rows = await tx.select({ id: rars.id }).from(rars).where(eq(rars.req, req)).for("update");
  if (rows.some((row) => row.id !== existingId)) throw duplicateReq();
}
function mapReqConflict(error: unknown): never {
  const cause =
    (error as { cause?: { code?: string; constraint?: string } })?.cause ??
    (error as { code?: string; constraint?: string });
  if (cause?.code === "23505" && cause.constraint === "rars_req_unique") throw duplicateReq();
  throw error;
}
export function createRarStore(db: Database = productionDb): RarStore {
  return {
    async list() {
      return db
        .select({
          id: rars.id,
          isGraduate: sql<boolean>`exists (select 1 from ${graduateRars} where ${graduateRars.rarId} = ${rars.id})`,
          orgUnitId: rars.orgUnitId,
          orgUnitName: orgUnits.name,
          hiringManagerEmployeeId: rars.hiringManagerEmployeeId,
          hiringManagerName: sql<
            string | null
          >`(select concat(hm."firstName", ' ', hm."lastName") from employees hm where hm.id = ${rars.hiringManagerEmployeeId})`,
          recruiterEmployeeIds: sql<
            number[]
          >`coalesce((select jsonb_agg(rr."employeeId" order by rr."employeeId") from rar_recruiters rr where rr."rarId" = ${rars.id}), '[]'::jsonb)`.mapWith(
            (value) =>
              typeof value === "string" ? (JSON.parse(value) as number[]) : (value as number[])
          ),
          responsibilityNeedsAssignment:
            sql<boolean>`${rars.hiringManagerEmployeeId} is null or not exists (select 1 from rar_recruiters rr where rr."rarId" = ${rars.id})`.mapWith(
              Boolean
            ),
          link: rars.link,
          req: rars.req,
          roleId: rars.roleId,
          quantity: rars.quantity,
          locationId: rars.locationId,
          statusId: rars.statusId,
          why: rars.why,
          notes: rars.notes,
          createdAt: rars.createdAt,
          updatedAt: rars.updatedAt,
          createdByEmployeeId: rars.createdByEmployeeId,
          roleName: roles.name,
          locationName: locations.name,
          statusName: rarStatuses.name,
          statusColor: rarStatuses.color,
          statusStage: rarStatuses.stage,
        })
        .from(rars)
        .leftJoin(orgUnits, eq(rars.orgUnitId, orgUnits.id))
        .leftJoin(roles, eq(rars.roleId, roles.id))
        .leftJoin(locations, eq(rars.locationId, locations.id))
        .leftJoin(rarStatuses, eq(rars.statusId, rarStatuses.id))
        .where(operationalRarPredicate())
        .orderBy(desc(rars.createdAt));
    },
    async options() {
      const links = await createRequisitionLinkSettingsStore(db).get();
      const [roleRows, locationRows, statusRows, roomRows] = await Promise.all([
        db
          .select({ id: roles.id, name: roles.name, title: roles.title })
          .from(roles)
          .orderBy(asc(roles.name)),
        db
          .select({
            id: locations.id,
            name: locations.name,
            timeZone: locations.timeZone,
            opensAt: locations.opensAt,
            closesAt: locations.closesAt,
          })
          .from(locations)
          .orderBy(asc(locations.name)),
        db
          .select({
            id: rarStatuses.id,
            name: rarStatuses.name,
            color: rarStatuses.color,
            sortOrder: rarStatuses.sortOrder,
            stage: rarStatuses.stage,
          })
          .from(rarStatuses)
          .orderBy(asc(rarStatuses.sortOrder)),
        db
          .select({
            id: locationRooms.id,
            locationId: locationRooms.locationId,
            name: locationRooms.name,
          })
          .from(locationRooms)
          .orderBy(asc(locationRooms.name)),
      ]);
      return {
        requisitionLinks: { rar: links.rar, req: links.req },
        roles: roleRows,
        locations: locationRows.map((location) => ({
          ...location,
          rooms: roomRows
            .filter((room) => room.locationId === location.id)
            .map(({ id, name }) => ({ id, name })),
        })),
        statuses: statusRows.map((s) => ({
          id: s.id,
          name: s.name,
          color: s.color,
          sortOrder: s.sortOrder,
          stage: s.stage as RarStatusStage,
        })),
      };
    },
    async create(input, username) {
      return operationalTransaction(db, username, "manage:rar", async (tx) => {
        input = { ...input, req: normalizeRequisitionReference(input.req) };
        const ownership = await validateRarOwnership(tx, input);
        await validateRarLookups(tx, input);
        await validateReq(tx, input.req);
        const { recruiterEmployeeIds: _ids, isGraduate, ...fields } = input;
        const [result] = await tx
          .insert(rars)
          .values({
            ...fields,
            orgUnitId: ownership.orgUnitId,
            hiringManagerEmployeeId: ownership.hiringManagerEmployeeId,
            createdByEmployeeId: currentOperationalScope()!.actorEmployeeId,
          })
          .returning({ id: rars.id });
        const id = result.id;
        if (isGraduate) await tx.insert(graduateRars).values({ rarId: id });
        await tx
          .insert(rarRecruiters)
          .values(ownership.recruiterEmployeeIds!.map((employeeId) => ({ rarId: id, employeeId })));
        await tx.insert(auditEvents).values({
          entityType: "rar",
          entityId: id,
          action: "created",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
          details: input,
        });
        const [rar] = await tx.select().from(rars).where(eq(rars.id, id));
        return {
          ...rar,
          isGraduate: isGraduate ?? false,
          recruiterEmployeeIds: ownership.recruiterEmployeeIds,
          responsibilityNeedsAssignment: false,
        };
      }).catch(mapReqConflict);
    },
    async update(id, input, username) {
      return operationalTransaction(db, username, "manage:rar", async (tx) => {
        const [existing] = await tx
          .select()
          .from(rars)
          .where(and(eq(rars.id, id), operationalRarPredicate()))
          .for("update");
        if (!existing) return undefined;
        input = { ...input, req: normalizeRequisitionReference(input.req) };
        const ownership = await validateRarOwnership(tx, input, existing);
        await validateRarLookups(tx, input);
        await validateReq(tx, input.req, id);
        const { recruiterEmployeeIds, isGraduate, ...fields } = input;
        await tx
          .update(rars)
          .set({
            ...fields,
            orgUnitId: ownership.orgUnitId,
            hiringManagerEmployeeId: ownership.hiringManagerEmployeeId,
            updatedAt: new Date(),
          })
          .where(eq(rars.id, id));
        const [marker] =
          isGraduate === undefined
            ? []
            : await tx
                .select({ rarId: graduateRars.rarId })
                .from(graduateRars)
                .where(eq(graduateRars.rarId, id));
        if (isGraduate === true && !marker) await tx.insert(graduateRars).values({ rarId: id });
        if (isGraduate === false && marker)
          await tx.delete(graduateRars).where(eq(graduateRars.rarId, id));
        if (recruiterEmployeeIds !== undefined) {
          await tx.delete(rarRecruiters).where(eq(rarRecruiters.rarId, id));
          if (recruiterEmployeeIds.length)
            await tx
              .insert(rarRecruiters)
              .values(recruiterEmployeeIds.map((employeeId) => ({ rarId: id, employeeId })));
        }
        await tx.insert(auditEvents).values({
          entityType: "rar",
          entityId: id,
          action: "updated",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
          details: {
            before: isGraduate === undefined ? existing : { ...existing, isGraduate: !!marker },
            after: input,
          },
        });
        const [updated] = await tx.select().from(rars).where(eq(rars.id, id));
        const [current] =
          isGraduate === undefined
            ? await tx
                .select({ rarId: graduateRars.rarId })
                .from(graduateRars)
                .where(eq(graduateRars.rarId, id))
            : [];
        return { ...updated, isGraduate: isGraduate ?? !!current };
      }).catch(mapReqConflict);
    },
    async remove(id, username) {
      return operationalTransaction(db, username, "manage:rar", async (tx) => {
        const [existing] = await tx
          .select()
          .from(rars)
          .where(and(eq(rars.id, id), operationalRarPredicate()))
          .for("update");
        if (!existing) return false;
        const [usage] = await tx
          .select({ n: count() })
          .from(rarApplicants)
          .where(eq(rarApplicants.rarId, id));
        if (Number(usage?.n))
          throw new CapabilityError(
            409,
            "rar_has_applications",
            "Remove the RAR's applications before deleting it"
          );
        await tx.delete(rarRecruiters).where(eq(rarRecruiters.rarId, id));
        await tx.delete(rars).where(eq(rars.id, id));
        await tx.insert(auditEvents).values({
          entityType: "rar",
          entityId: id,
          action: "deleted",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
          details: existing,
        });
        return true;
      });
    },
  };
}
