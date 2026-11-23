import type { EmployeeInput } from "../index.js";

export const EMPLOYEE_IMPORT_FIELDS = [
  { key: "namecode", label: "Namecode", required: true },
  { key: "firstName", label: "First name", required: true },
  { key: "lastName", label: "Last name", required: true },
  { key: "department", label: "Department", required: true },
  { key: "email", label: "Work email", required: false },
  { key: "role", label: "Job role", required: false },
  { key: "location", label: "Location", required: false },
  { key: "lineManager", label: "Line manager", required: false },
  { key: "team", label: "Team", required: false },
] as const;
export type EmployeeImportField = (typeof EMPLOYEE_IMPORT_FIELDS)[number]["key"];
export type EmployeeImportMapping = Partial<Record<EmployeeImportField, number | null>>;
export type EmployeeCsvInspection = {
  columns: Array<{ index: number; label: string; samples: string[] }>;
  mapping: EmployeeImportMapping;
  rowCount: number;
};
export type EmployeeImportRow = {
  row: number;
  values: Record<EmployeeImportField, string>;
  issues: string[];
};
export type EmployeeImportPreview = {
  rows: EmployeeImportRow[];
  total: number;
  ready: number;
  valid: boolean;
};
export type EmployeeImportRequest = { csv: string; mapping: EmployeeImportMapping };
export type EmployeeImportResult =
  { status: "invalid"; preview: EmployeeImportPreview } | { status: "imported"; created: number };
export type PlannedEmployeeImportRow = {
  row: number;
  input: EmployeeInput;
  /** Existing employee ID, or namecode of another new employee in this batch. */
  manager: number | string | null;
};
