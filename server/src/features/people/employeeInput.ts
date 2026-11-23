import { workEmailError, type EmployeeInput } from "@nlistly/shared";
import { CapabilityError } from "../capability/capabilityError.js";

export function requireRolelessEmployeeCreate(input: EmployeeInput): void {
  if (input.roleId != null)
    throw new CapabilityError(
      409,
      "initial_role_requires_assignment",
      "Create the employee without a role, then use the guarded assignment flow"
    );
}

export function rejectDirectPrimary(value: unknown): void {
  if (value && typeof value === "object" && "competencyId" in value)
    throw new CapabilityError(
      400,
      "primary_managed_by_awards",
      "Primary competency is managed only by qualification awards and revocation"
    );
}

export function validateEmployeeInput(value: unknown): EmployeeInput | undefined {
  rejectDirectPrimary(value);
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some(
      (key) =>
        ![
          "firstName",
          "lastName",
          "namecode",
          "email",
          "teamId",
          "roleId",
          "locationId",
          "lineManagerId",

          "orgUnitId",
        ].includes(key)
    )
  )
    return;
  if (workEmailError(input.email)) return;
  if (
    (input.orgUnitId !== undefined &&
      (!Number.isSafeInteger(input.orgUnitId) || (input.orgUnitId as number) < 1)) ||
    typeof input.firstName !== "string" ||
    input.firstName.trim().length < 1 ||
    input.firstName.length > 100 ||
    typeof input.lastName !== "string" ||
    input.lastName.trim().length < 1 ||
    input.lastName.length > 100 ||
    (input.namecode !== null &&
      input.namecode !== undefined &&
      (typeof input.namecode !== "string" || input.namecode.length > 100)) ||
    (input.teamId !== null &&
      input.teamId !== undefined &&
      (!Number.isSafeInteger(input.teamId) || (input.teamId as number) < 1)) ||
    (input.roleId !== null &&
      input.roleId !== undefined &&
      (!Number.isSafeInteger(input.roleId) || (input.roleId as number) < 1)) ||
    (input.lineManagerId !== null &&
      input.lineManagerId !== undefined &&
      (!Number.isSafeInteger(input.lineManagerId) || (input.lineManagerId as number) < 1)) ||
    (input.locationId !== null &&
      input.locationId !== undefined &&
      (!Number.isSafeInteger(input.locationId) || (input.locationId as number) < 1))
  )
    return;
  return {
    ...(input.orgUnitId !== undefined ? { orgUnitId: input.orgUnitId as number } : {}),
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
    namecode:
      typeof input.namecode === "string" && input.namecode.trim().length > 0
        ? input.namecode.trim()
        : null,
    ...(input.email !== undefined
      ? { email: typeof input.email === "string" && input.email.trim() ? input.email.trim() : null }
      : {}),
    teamId: typeof input.teamId === "number" ? input.teamId : null,
    roleId: typeof input.roleId === "number" ? input.roleId : null,
    locationId: typeof input.locationId === "number" ? input.locationId : null,

    ...(input.lineManagerId !== undefined
      ? { lineManagerId: typeof input.lineManagerId === "number" ? input.lineManagerId : null }
      : {}),
  };
}
