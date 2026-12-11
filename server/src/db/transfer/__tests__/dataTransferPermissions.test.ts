import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import { createDataTransferStore } from "../dataTransfer.js";
import type { Permission, SpecialistAssignment } from "@nlistly/shared";

const policy = vi.hoisted(() => ({ denied: new Set<string>() }));
vi.mock("@nlistly/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nlistly/shared")>();
  return {
    ...actual,
    hasAccessPermission: (
      role: Parameters<typeof actual.hasAccessPermission>[0],
      permission: Permission,
      assignments?: SpecialistAssignment[]
    ) =>
      !(role === "admin" && policy.denied.has(permission)) &&
      actual.hasAccessPermission(role, permission, assignments),
    hasPermission: (role: Parameters<typeof actual.hasPermission>[0], permission: Permission) =>
      !(role === "admin" && policy.denied.has(permission)) &&
      actual.hasPermission(role, permission),
  };
});
vi.mock("../../index.js", () => ({ db: undefined }));
let f: ReturnType<typeof memoryDatabase>;
const options = {
  ownership: { orgUnitId: 1, hiringManagerEmployeeId: 12, recruiterEmployeeIds: [12] },
};
const csv = "Requisition ID,Role,Location,Candidate Name\nREQ-1,Engineer,Adelaide,Ada Applicant";
beforeEach(() => {
  policy.denied.clear();
  f = memoryDatabase({
    employees: [
      {
        id: 11,
        namecode: "actor",
        firstName: "Actor",
        lastName: "Fixture",
        securityRole: "admin",
        disabled: false,
        orgUnitId: 1,
        lineManagerId: null,
      },
      {
        id: 12,
        namecode: "owner",
        securityRole: "manager",
        disabled: false,
        orgUnitId: 1,
        lineManagerId: null,
      },
    ],
    org_units: [{ id: 1, name: "Owned", parentId: null }],
    organisation_control: [{ id: 1, revision: 1 }],
    workday_import_control: [{ id: 1 }],
    roles: [{ id: 5, name: "Engineer", title: "Engineer" }],
    locations: [{ id: 4, name: "Adelaide" }],
    rar_statuses: [{ id: 1, name: "Planned", sortOrder: 1, stage: "start" }],
    workflow_states: [{ id: 1, name: "New", sortOrder: 1, section: "entry" }],
    rars: [],
    rar_applicants: [],
    applicants: [],
  });
});
describe("distinct data transfer command permissions", () => {
  it("does not substitute RAR management for the Workday import grant", async () => {
    policy.denied.add("import:workday");
    await expect(
      createDataTransferStore(
        f.database as unknown as Parameters<typeof createDataTransferStore>[0]
      ).importWorkday(csv, "actor", options)
    ).rejects.toMatchObject({ status: 403 });
    expect(f.rows.rars).toEqual([]);
    expect(f.rows.audit_events ?? []).toEqual([]);
  });
  it.each(["user", "recruiter", "manager", null, "disabled", "missing"])(
    "refuses sensitive full export for %s",
    async (role) => {
      if (role === "missing") f.rows.employees.shift();
      else
        Object.assign(f.rows.employees[0]!, {
          securityRole: role === "disabled" ? "admin" : role,
          disabled: role === "disabled",
        });
      await expect(
        createDataTransferStore(
          f.database as unknown as Parameters<typeof createDataTransferStore>[0]
        ).exportSensitive("actor")
      ).rejects.toMatchObject({ status: 403 });
      expect(f.rows.audit_events ?? []).toEqual([]);
    }
  );
  it("exports and audits with export:data even without settings authority", async () => {
    policy.denied.add("manage:settings");
    const result = await createDataTransferStore(
      f.database as unknown as Parameters<typeof createDataTransferStore>[0]
    ).exportSensitive("actor");
    expect(result.manifest.map((row) => row.filename)).toContain(
      "historical_competency_assessments.csv"
    );
    expect(f.rows.audit_events).toContainEqual(
      expect.objectContaining({
        action: "sensitive_full_export",
        changedByEmployeeId: 11,
        details: { generatedAt: result.generatedAt, manifest: result.manifest },
      })
    );
  });
  it("denies full export when export:data is absent even for an active settings administrator", async () => {
    policy.denied.add("export:data");
    await expect(
      createDataTransferStore(
        f.database as unknown as Parameters<typeof createDataTransferStore>[0]
      ).exportSensitive("actor")
    ).rejects.toMatchObject({ status: 403, code: "backup_custody_denied" });
    expect(f.operations.some((operation) => operation.kind === "insert")).toBe(false);
  });
  it("imports Workday without the unrelated RAR management grant", async () => {
    policy.denied.add("manage:rar");
    expect(
      await createDataTransferStore(
        f.database as unknown as Parameters<typeof createDataTransferStore>[0]
      ).importWorkday(csv, "actor", options)
    ).toMatchObject({ status: "imported", summary: { newRequisitions: 1, newApplicants: 1 } });
    expect(f.rows.audit_events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entityType: "rar", changedByEmployeeId: 11 }),
        expect.objectContaining({ entityType: "rar_applicant", changedByEmployeeId: 11 }),
      ])
    );
  });
});
