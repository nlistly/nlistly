import type { RarInput } from "@nlistly/shared";
import { normalizeRequisitionReference } from "./requisitionIdentity.js";

export function validateRarInput(value: unknown, requireOwnership = false): RarInput | undefined {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  if (
    (input.isGraduate !== undefined && typeof input.isGraduate !== "boolean") ||
    (requireOwnership &&
      (!Number.isSafeInteger(input.orgUnitId) ||
        !Number.isSafeInteger(input.hiringManagerEmployeeId) ||
        !Array.isArray(input.recruiterEmployeeIds) ||
        input.recruiterEmployeeIds.length === 0)) ||
    (input.orgUnitId !== undefined &&
      (!Number.isSafeInteger(input.orgUnitId) || (input.orgUnitId as number) < 1)) ||
    (input.hiringManagerEmployeeId !== undefined &&
      input.hiringManagerEmployeeId !== null &&
      (!Number.isSafeInteger(input.hiringManagerEmployeeId) ||
        (input.hiringManagerEmployeeId as number) < 1)) ||
    (input.recruiterEmployeeIds !== undefined &&
      (!Array.isArray(input.recruiterEmployeeIds) ||
        input.recruiterEmployeeIds.length > 100 ||
        input.recruiterEmployeeIds.some((id) => !Number.isSafeInteger(id) || id < 1) ||
        new Set(input.recruiterEmployeeIds).size !== input.recruiterEmployeeIds.length)) ||
    typeof input.link !== "string" ||
    input.link.length < 1 ||
    input.link.length > 500 ||
    (input.req !== undefined &&
      input.req !== null &&
      (typeof input.req !== "string" || input.req.length > 100)) ||
    (input.why !== undefined &&
      input.why !== null &&
      (typeof input.why !== "string" || input.why.length > 1000)) ||
    (input.notes !== undefined &&
      input.notes !== null &&
      (typeof input.notes !== "string" || input.notes.length > 2000)) ||
    !Number.isSafeInteger(input.roleId) ||
    (input.roleId as number) < 1 ||
    !Number.isSafeInteger(input.quantity) ||
    (input.quantity as number) < 1 ||
    (input.quantity as number) > 99 ||
    !Number.isSafeInteger(input.locationId) ||
    (input.locationId as number) < 1 ||
    !Number.isSafeInteger(input.statusId) ||
    (input.statusId as number) < 1
  )
    return;
  const req = normalizeRequisitionReference(input.req as string | null | undefined);
  if (req && req.length > 100) return;
  return {
    ...(typeof input.isGraduate === "boolean" ? { isGraduate: input.isGraduate } : {}),
    ...(input.orgUnitId !== undefined ? { orgUnitId: input.orgUnitId as number } : {}),
    ...(input.hiringManagerEmployeeId !== undefined
      ? { hiringManagerEmployeeId: input.hiringManagerEmployeeId as number | null }
      : {}),
    ...(input.recruiterEmployeeIds !== undefined
      ? { recruiterEmployeeIds: input.recruiterEmployeeIds as number[] }
      : {}),
    link: input.link,
    req,
    roleId: input.roleId as number,
    quantity: input.quantity as number,
    locationId: input.locationId as number,
    statusId: input.statusId as number,
    why: typeof input.why === "string" && input.why.trim().length > 0 ? input.why.trim() : null,
    notes:
      typeof input.notes === "string" && input.notes.trim().length > 0 ? input.notes.trim() : null,
  };
}
