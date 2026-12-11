import type { SecurityRole, SpecialistAssignment } from "../index.js";

/** A department/unit identity, independent of job classifications and security tiers. */
export type OrgUnit = { id: number; name: string; parentId: number | null };
export type OrgUnitInput = { name: string; parentId: number | null };
export type OrganisationSettings = { timeZone: string; revision: number };
export type OrganisationAdminData = { units: OrgUnit[]; settings: OrganisationSettings };
export type OrgScopeGrant = { employeeId: number; orgUnitId: number; includeDescendants: boolean };
export type OrgScopeGrantInput = { orgUnitId: number; includeDescendants: boolean };
export type OrgScopeGrantsResponse = { employeeId: number; grants: OrgScopeGrant[] };
export type DepartmentScopeReview = { revision: number; actorEmployeeId: number; binding: string };
export type OrgScopeReviewResponse = OrgScopeGrantsResponse & {
  units: OrgUnit[];
  review: DepartmentScopeReview;
};

/** Explicit directory whitelist: never add email, access role or evidence here. */
export type OrgDirectoryPerson = {
  id: number;
  namecode: string | null;
  firstName: string;
  lastName: string;
  title: string | null;
  teamId: number | null;
  teamName: string | null;
  lineManagerId: number | null;
  orgUnitId: number;
  orgUnitName: string;
  disabled: boolean;
};
export type OrgDirectoryResponse = {
  people: OrgDirectoryPerson[];
  units: OrgUnit[];
  revision: number;
  generatedAt: string;
};
export type OrgScopeActor = {
  employeeId: number;
  securityRole: SecurityRole | null;
  disabled: boolean;
};
export type OrgScopeEmployee = {
  id: number;
  lineManagerId: number | null;
  orgUnitId: number;
  disabled: boolean;
};
/** Server-derived operational scope; directory visibility does not imply this scope. */
export type OrgScopeSnapshot = {
  actorEmployeeId: number;
  isAdministrator: boolean;
  baseRole?: SecurityRole;
  specialistAssignments?: SpecialistAssignment[];
  employeeIds: number[];
  orgUnitIds: number[];
};
export type RarResponsibility = {
  orgUnitId: number;
  hiringManagerEmployeeId: number | null;
  recruiterEmployeeIds: number[];
};
export type OrganisationOwnerOption = {
  id: number;
  namecode: string | null;
  firstName: string;
  lastName: string;
  orgUnitId: number;
  canRecruit: boolean;
  canReview: boolean;
};
export type OrganisationOptions = { units: OrgUnit[]; employees: OrganisationOwnerOption[] };

export function reportingSubtreeIds(
  rootId: number,
  rows: readonly { id: number; lineManagerId: number | null }[]
): number[] {
  if (!rows.some((row) => row.id === rootId)) return [];
  const children = new Map<number, number[]>();
  for (const row of rows) {
    if (row.lineManagerId === null) continue;
    const siblings = children.get(row.lineManagerId) ?? [];
    siblings.push(row.id);
    children.set(row.lineManagerId, siblings);
  }
  const result = new Set<number>();
  const pending = [rootId];
  while (pending.length) {
    const id = pending.pop()!;
    if (result.has(id)) throw new Error("Reporting lines contain a cycle");
    result.add(id);
    pending.push(...(children.get(id) ?? []));
  }
  return [...result].sort((a, b) => a - b);
}
