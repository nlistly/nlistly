import {
  EMPLOYEE_IMPORT_FIELDS,
  type EmployeeImportField,
  type EmployeeInput,
  type EmployeeCsvInspection,
  type EmployeeImportMapping,
  type EmployeeImportPreview,
  type PlannedEmployeeImportRow,
} from "@nlistly/shared";
import { parseCsv } from "./csv.js";
import { validateEmployeeInput } from "../people/employeeInput.js";

export type EmployeeImportContext = {
  departments: Array<{ id: number; name: string }>;
  roles: Array<{ id: number; name: string }>;
  locations: Array<{ id: number; name: string }>;
  teams: Array<{ id: number; name: string; orgUnitId: number }>;
  employees: Array<{
    id: number;
    namecode: string | null;
    firstName: string;
    lastName: string;
    disabled: boolean;
    lineManagerId: number | null;
  }>;
};
function document(csv: string) {
  if (Buffer.byteLength(csv, "utf8") > 5 * 1024 * 1024)
    throw new Error("The CSV is larger than 5 MB.");
  const rows = parseCsv(csv, { preserveEmptyRows: true, maxRows: 2001, maxColumns: 100 });
  if (rows.length < 2) throw new Error("Upload a header row and at least one employee row.");
  return { headers: rows[0]!, rows: rows.slice(1) };
}

const aliases: Record<EmployeeImportField, string[]> = {
  namecode: ["namecode", "login", "username", "employee code"],
  firstName: ["first name", "firstname", "given name", "given"],
  lastName: ["last name", "lastname", "surname", "family name", "family"],
  department: ["department", "org unit", "unit"],
  email: ["email", "work email", "email address"],
  role: ["role", "job role", "position", "job title"],
  location: ["location", "office"],
  lineManager: ["line manager", "manager", "supervisor", "manager namecode"],
  team: ["team", "squad"],
};
export function inspectEmployeeCsv(csv: string): EmployeeCsvInspection {
  const { headers, rows } = document(csv);
  const mapping: EmployeeImportMapping = {};
  for (const { key } of EMPLOYEE_IMPORT_FIELDS) {
    const matches = headers.flatMap((label, index) =>
      aliases[key].includes(label.trim().toLowerCase()) ? [index] : []
    );
    if (matches.length === 1) mapping[key] = matches[0];
  }
  return {
    columns: headers.map((label, index) => ({
      index,
      label,
      samples: rows
        .filter((row) => row.some((cell) => cell.trim()))
        .slice(0, 3)
        .map((row) => row[index] ?? ""),
    })),
    mapping,
    rowCount: rows.filter((row) => row.some((cell) => cell.trim())).length,
  };
}

export function employeeMappingError(mapping: unknown, columnCount = 100): string | null {
  const invalid =
    "Select a unique CSV column for every required field and check the column mapping.";
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) return invalid;
  const values = mapping as Record<string, unknown>;
  if (Object.keys(values).some((key) => !EMPLOYEE_IMPORT_FIELDS.some((field) => field.key === key)))
    return invalid;
  const seen = new Set<number>();
  for (const field of EMPLOYEE_IMPORT_FIELDS) {
    const index = values[field.key];
    if (index == null) {
      if (field.required) return invalid;
      else continue;
    }
    if (
      typeof index !== "number" ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= columnCount ||
      seen.has(index)
    )
      return invalid;
    seen.add(index);
  }
  return null;
}

export function planEmployeeImport(
  csv: string,
  mapping: EmployeeImportMapping,
  context: EmployeeImportContext
): { preview: EmployeeImportPreview; entries: PlannedEmployeeImportRow[] } {
  const parsed = document(csv);
  const mappingError = employeeMappingError(mapping, parsed.headers.length);
  if (mappingError) throw new Error(mappingError);
  const entries: PlannedEmployeeImportRow[] = [];
  const rows = parsed.rows.flatMap((cells, index) => {
    if (cells.every((cell) => !cell.trim())) return [];
    const values = Object.fromEntries(
      EMPLOYEE_IMPORT_FIELDS.map(({ key }) => [key, cells[mapping[key] ?? -1]?.trim() ?? ""])
    ) as Record<EmployeeImportField, string>;
    const issues: string[] = [];
    if (cells.length !== parsed.headers.length)
      issues.push("The number of values does not match the CSV header.");
    for (const field of EMPLOYEE_IMPORT_FIELDS) {
      if (field.required && !values[field.key]) issues.push(`${field.label} is required.`);
    }
    if (
      context.employees.some(
        (employee) => employee.namecode?.toLowerCase() === values.namecode.toLowerCase()
      )
    )
      issues.push("Namecode already exists. Existing employees are never overwritten.");
    const resolve = (
      field: EmployeeImportField,
      candidates: Array<{ id: number; name: string }>
    ): number | null => {
      const value = values[field];
      if (!value) return null;
      const matches = candidates.filter(
        (item) => item.name.toLowerCase() === value.toLowerCase() || `#${item.id}` === value
      );
      if (matches.length !== 1) {
        issues.push(
          `${field}: ${matches.length ? "ambiguous match" : "no matching record"} (${value}).`
        );
        return null;
      }
      return matches[0]!.id;
    };
    const orgUnitId = resolve("department", context.departments);
    const roleId = resolve("role", context.roles);
    const locationId = resolve("location", context.locations);
    const teamId = resolve(
      "team",
      context.teams.filter((team) => team.orgUnitId === orgUnitId)
    );
    const input: EmployeeInput | undefined = validateEmployeeInput({
      namecode: values.namecode,
      firstName: values.firstName,
      lastName: values.lastName,
      email: values.email || null,
      orgUnitId: orgUnitId ?? undefined,
      roleId,
      locationId,
      teamId,
      lineManagerId: null,
    });
    if (!input) issues.push("Check the employee names, namecode and work email.");
    if (input) entries.push({ row: index + 2, manager: null, input });
    return [{ row: index + 2, values, issues }];
  });
  const counts = new Map<string, number>();
  for (const row of rows)
    counts.set(
      row.values.namecode.toLowerCase(),
      (counts.get(row.values.namecode.toLowerCase()) ?? 0) + 1
    );
  const managers = new Map<number | string, number | string | null>(
    context.employees.map((employee) => [employee.id, employee.lineManagerId])
  );
  for (const row of rows) {
    const key = row.values.namecode.toLowerCase();
    if ((counts.get(key) ?? 0) > 1) row.issues.push("Duplicate namecode in this CSV.");
    const managerKey = row.values.lineManager.toLowerCase();
    const matches = context.employees.filter(
      (employee) =>
        employee.namecode?.toLowerCase() === managerKey || `#${employee.id}` === managerKey
    );
    const incoming = rows.filter(
      (candidate) => candidate.values.namecode.toLowerCase() === managerKey
    );
    let manager: number | string | null = null;
    if (managerKey) {
      if (matches.length + incoming.length !== 1 || matches[0]?.disabled)
        row.issues.push(
          "Line manager must match one active employee namecode (or #ID), or one new namecode in this CSV."
        );
      else manager = matches[0]?.id ?? incoming[0]!.values.namecode.toLowerCase();
    }
    const entry = entries.find((candidate) => candidate.row === row.row);
    if (entry) entry.manager = manager;
    managers.set(key, manager);
  }
  for (const row of rows) {
    const seen = new Set<number | string>();
    let current: number | string | null = row.values.namecode.toLowerCase();
    while (current !== null) {
      if (seen.has(current)) {
        row.issues.push("Reporting lines cannot form a cycle.");
        break;
      }
      seen.add(current);
      current = managers.get(current) ?? null;
    }
  }
  const ready = rows.filter((row) => !row.issues.length).length;
  const valid = ready === rows.length && rows.length > 0;
  return { preview: { rows, total: rows.length, ready, valid }, entries: valid ? entries : [] };
}
