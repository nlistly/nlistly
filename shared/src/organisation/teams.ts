import type { OrgDirectoryPerson } from "./organisation.js";

/** Dedicated team management projection; never includes settings or personnel. */
export type TeamManagementRow = {
  id: number;
  name: string;
  orgUnitId: number;
  orgUnitName: string | null;
  canManage: boolean;
};
export type TeamDepartmentChoice = { id: number; name: string };
export type TeamManagementData = {
  teams: TeamManagementRow[];
  /** Only departments the current actor may write, including granted descendants. */
  departments: TeamDepartmentChoice[];
};
export type TeamManagementInput = { name: string; orgUnitId: number };
export type TeamDirectoryMember = Pick<
  OrgDirectoryPerson,
  "id" | "firstName" | "lastName" | "title"
>;
