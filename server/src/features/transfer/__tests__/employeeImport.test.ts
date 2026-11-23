import { expect, it } from "vitest";
import { planEmployeeImport, type EmployeeImportContext } from "../employeeImport.js";
const context: EmployeeImportContext = {
  departments: [{ id: 1, name: "Engineering" }],
  roles: [{ id: 2, name: "Engineer" }],
  locations: [{ id: 3, name: "Adelaide" }],
  teams: [{ id: 4, name: "Platform", orgUnitId: 1 }],
  employees: [
    {
      id: 10,
      namecode: "boss",
      firstName: "Morgan",
      lastName: "Lead",
      disabled: false,
      lineManagerId: null,
    },
  ],
};
const csv =
  "Login,Given,Family,Unit,Position,Office,Supervisor,Squad,Email\nada,Ada,Lovelace,Engineering,Engineer,Adelaide,boss,Platform,ada@example.test";
const mapping = {
  namecode: 0,
  firstName: 1,
  lastName: 2,
  department: 3,
  role: 4,
  location: 5,
  lineManager: 6,
  team: 7,
  email: 8,
};
it("maps arbitrary CSV columns to employees and resolves existing organisational records", () => {
  const result = planEmployeeImport(csv, mapping, context);
  expect(result.preview).toMatchObject({ valid: true, total: 1, ready: 1 });
  expect(result.entries).toEqual([
    {
      row: 2,
      manager: 10,
      input: {
        namecode: "ada",
        firstName: "Ada",
        lastName: "Lovelace",
        orgUnitId: 1,
        roleId: 2,
        locationId: 3,
        teamId: 4,
        email: "ada@example.test",
        lineManagerId: null,
      },
    },
  ]);
});
it("rejects duplicate identities, invalid placement and invalid employee data without preparing writes", () => {
  for (const invalid of [
    csv.replace("ada,Ada", "BOSS,Ada"),
    `${csv}\nada,Another,Person,Engineering,Engineer,Adelaide,boss,Platform,other@example.test`,
    csv.replace("Engineering,Engineer", ",Engineer"),
    csv.replace("Engineer,Adelaide", "Unknown,Adelaide"),
    csv.replace("boss,Platform", "missing,Platform"),
    csv.replace("ada@example.test", "not-an-email"),
    csv.replace("ada,Ada", ",Ada"),
    csv.replace("boss,Platform", "boss,Other team"),
    csv.replace("ada,Ada,Lovelace", "ada,,Lovelace"),
  ]) {
    const result = planEmployeeImport(invalid, mapping, context);
    expect(result.preview.valid, invalid).toBe(false);
    expect(result.entries, invalid).toEqual([]);
    expect(result.preview.rows.some((row) => row.issues.length)).toBe(true);
  }
  expect(
    planEmployeeImport(csv, mapping, {
      ...context,
      employees: context.employees.map((employee) => ({ ...employee, disabled: true })),
    }).preview.valid
  ).toBe(false);
  expect(
    planEmployeeImport(csv, mapping, {
      ...context,
      roles: [...context.roles, { id: 22, name: "ENGINEER" }],
    }).preview.valid
  ).toBe(false);
});
it("supports forward manager references within the file but rejects self and reporting cycles", () => {
  const forward = `${csv.replace(",boss,", ",newboss,")}\nnewboss,New,Manager,Engineering,Engineer,Adelaide,boss,Platform,`;
  expect(planEmployeeImport(forward, mapping, context).entries.map((row) => row.manager)).toEqual([
    "newboss",
    10,
  ]);
  for (const invalid of [
    forward.replace("Adelaide,boss,", "Adelaide,ada,"),
    csv.replace(",boss,", ",ada,"),
  ]) {
    const result = planEmployeeImport(invalid, mapping, context);
    expect(result.preview.valid).toBe(false);
    expect(result.entries).toEqual([]);
    expect(result.preview.rows.some((row) => row.issues.join().includes("cycle"))).toBe(true);
  }
});
