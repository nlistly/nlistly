import { expect, it } from "vitest";
import * as importer from "../employeeImport.js";
const mapping = { namecode: 0, firstName: 1, lastName: 2, department: 3 };
const context = {
  departments: [{ id: 1, name: "Engineering" }],
  roles: [],
  locations: [],
  teams: [],
  employees: [],
};
it("inspects CSV by position and does not guess ambiguous headers", () => {
  expect(importer).toHaveProperty("inspectEmployeeCsv");
  const result = importer.inspectEmployeeCsv(
    "\uFEFFNamecode,First name,Last name,Department,Team,Team\r\nada,Ada,Lovelace,Engineering,Platform,Other"
  );
  expect(result).toMatchObject({ rowCount: 1, mapping });
  expect(result.mapping.team).toBeUndefined();
  expect(result.columns[4]).toEqual({ index: 4, label: "Team", samples: ["Platform"] });
});
it("rejects malformed, oversized or incomplete mappings and preserves CSV record numbers", () => {
  const csv = "Login,Given,Family,Unit\nada,Ada,Lovelace,Engineering";
  for (const invalid of [
    { ...mapping, firstName: null },
    { ...mapping, firstName: 0 },
    { ...mapping, team: 99 },
    { ...mapping, securityRole: 0 },
  ]) {
    expect(() => importer.planEmployeeImport(csv, invalid, context)).toThrow(/mapping/i);
  }
  expect(() => importer.inspectEmployeeCsv('a,b\n"unterminated')).toThrow();
  expect(() => importer.inspectEmployeeCsv("a".repeat(5 * 1024 * 1024 + 1))).toThrow(/5 MB/);
  expect(() => importer.inspectEmployeeCsv("a\n" + "x\n".repeat(2001))).toThrow(/row limit/);
  const result = importer.planEmployeeImport(csv.replace("\nada", "\n\nada"), mapping, context);
  expect(result.preview.rows.map((row) => row.row)).toEqual([3]);
});
