import {
  hasPermission,
  specialistForPermission,
  type OrgScopeSnapshot,
  type Permission,
} from "@nlistly/shared";

// Ordinary grants and reporting belong to the base role (or the explicit
// migration bridge). A specialist contributes only to actions of its own kind.
export function actionScope(scope: OrgScopeSnapshot, permission: Permission): OrgScopeSnapshot {
  const role = scope.baseRole;
  if (!role || scope.isAdministrator) return scope;
  const specialist = specialistForPermission(permission);
  const assignments =
    specialist === undefined
      ? []
      : (scope.specialistAssignments ?? []).filter((item) => item.role === specialist);
  const legacy = assignments.some((item) => item.scope === "legacy");
  const base = hasPermission(role, permission);
  const ordinary = base || legacy;
  const global =
    assignments.some((item) => item.scope === "organisation") ||
    (permission === "manage:graduates" && role === "graduate");
  return {
    ...scope,
    isAdministrator: global,
    orgUnitIds: [
      ...new Set([
        ...(ordinary ? scope.orgUnitIds : []),
        ...assignments
          .filter((item) => item.scope === "departments")
          .flatMap((item) => item.departmentIds),
      ]),
    ],
    employeeIds: ordinary ? scope.employeeIds : [],
  };
}
