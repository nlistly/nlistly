import { describe, expect, it } from "vitest";
import { getTableColumns, getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../../../db/schema.js";

const tables = schema as unknown as Record<string, PgTable>;

describe("separate employee and applicant identities", () => {
  it("stores employees and applicants in separate physical tables", () => {
    expect(schema).toHaveProperty("employees");
    expect(schema).toHaveProperty("applicantProfiles");
    expect(schema).not.toHaveProperty("candidates");
    expect(schema).not.toHaveProperty("people");
    expect(getTableName(tables.employees!)).toBe("employees");
    expect(getTableName(tables.applicantProfiles!)).toBe("applicants");
  });

  it("keeps authorization and workforce facts off applicant profiles", () => {
    expect(schema).toHaveProperty("applicantProfiles");
    const profileColumns = Object.keys(getTableColumns(tables.applicantProfiles!));
    expect(profileColumns).toEqual(["id", "firstName", "lastName", "employeeId"]);
    expect(profileColumns).not.toContain("securityRole");
    expect(profileColumns).not.toContain("teamId");
    expect(profileColumns).not.toContain("competencyId");
    const employeeColumns = Object.keys(getTableColumns(tables.employees!));
    expect(employeeColumns).toEqual(
      expect.arrayContaining(["namecode", "securityRole", "teamId", "roleId", "competencyId"])
    );
  });

  it("links applications to applicant profiles and interview panels to employees", () => {
    expect(Object.keys(getTableColumns(schema.rarApplicants))).toContain("applicantProfileId");
    expect(Object.keys(getTableColumns(schema.rarApplicants))).not.toContain("candidateId");
    expect(Object.keys(getTableColumns(schema.rarApplicants))).not.toContain("personId");
    expect(Object.keys(getTableColumns(schema.interviewPanelMembers))).toContain("employeeId");
    expect(Object.keys(getTableColumns(schema.interviewPanelMembers))).not.toContain("personId");
  });

  it("keeps availability and workforce histories employee-scoped", () => {
    for (const name of ["employeeAvailability", "employeeTeamHistory", "employeeRoleHistory"]) {
      expect(schema).toHaveProperty(name);
      expect(Object.keys(getTableColumns(tables[name]!))).toContain("employeeId");
      expect(Object.keys(getTableColumns(tables[name]!))).not.toContain("personId");
    }
  });
});
