import { beforeEach, describe, expect, it, vi } from "vitest";
import { withOperationalScope } from "../../scope/operationalScope.js";
import type { EmployeeInput } from "@nlistly/shared";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import { createApplicantProfileStore } from "../applicantProfiles.js";
const state = vi.hoisted(() => ({ database: {} as ReturnType<typeof memoryDatabase>["database"] }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
}));
let fixture: ReturnType<typeof memoryDatabase>;
function scopedStore() {
  const store = createApplicantProfileStore();
  return new Proxy(store, {
    get(target, property: keyof typeof store) {
      const method = target[property] as (...args: unknown[]) => unknown;
      return (...args: unknown[]) =>
        withOperationalScope(
          { actorEmployeeId: 41, isAdministrator: false, employeeIds: [41], orgUnitIds: [1] },
          () => method(...args)
        );
    },
  });
}
beforeEach(() => {
  fixture = memoryDatabase({
    organisation_control: [{ id: 1, revision: 1 }],
    org_units: [{ id: 1, name: "SDG", parentId: null }],
    employee_org_scope_grants: [{ employeeId: 41, orgUnitId: 1, includeDescendants: true }],
    applicants: [{ id: 11, firstName: "Ada", lastName: "Applicant", employeeId: null }],
    employees: [
      {
        id: 42,
        firstName: "Existing",
        lastName: "Employee",
        securityRole: "admin",
        competencyId: 9,
        orgUnitId: 1,
        disabled: false,
      },
      {
        id: 41,
        firstName: "Scoped",
        lastName: "Manager",
        namecode: "actor",
        securityRole: "manager",
        disabled: false,
        orgUnitId: 1,
        lineManagerId: null,
      },
    ],
    competencies: [{ id: 7, name: "Held", disciplineId: 2 }],
    roles: [{ id: 5, name: "Job", competencyId: 99 }],
    teams: [{ id: 3, orgUnitId: 1, name: "Team" }],
    locations: [{ id: 4, name: "Office" }],
    rar_applicants: [{ id: 71, rarId: 10, applicantProfileId: 11, workflowStateId: 8 }],
    rars: [{ id: 10, orgUnitId: 1, hiringManagerEmployeeId: 41, req: "req-10", link: "RAR-10" }],
    workflow_states: [{ id: 8, name: "Hired" }],
  });
  state.database = fixture.database;
});
const newEmployee: EmployeeInput = {
  orgUnitId: 1,
  firstName: "Ada",
  lastName: "Employee",
  namecode: "ada",
  teamId: 3,
  roleId: null,
  locationId: 4,
};

describe("applicant identity store", () => {
  it("lists applicant identities with links and application counts, without employee-only fields", async () => {
    const store = scopedStore();
    expect(await store.list()).toEqual([
      {
        id: 11,
        firstName: "Ada",
        lastName: "Applicant",
        employeeId: null,
        employeeName: null,
        applicationCount: 1,
      },
    ]);
    const detail = await store.get(11);
    expect(detail?.applications).toEqual([
      expect.objectContaining({
        id: 71,
        applicantProfileId: 11,
        rarId: 10,
        rarReq: "req-10",
        workflowStateName: "Hired",
      }),
    ]);
    expect(await store.get(999)).toBeUndefined();
  });
  it("creates duplicate names as distinct identities and whitelists staff-field injection", async () => {
    const input = {
      orgUnitId: 1,
      firstName: "Ada",
      lastName: "Applicant",
      employeeId: 42,
      securityRole: "admin",
    };
    const created = await scopedStore().create(input, "actor");
    expect(created).toMatchObject({ id: 12, employeeId: null, applicationCount: 0 });
    expect(fixture.rows.employees).toHaveLength(2);
    expect(fixture.rows.applicants).toHaveLength(2);
    expect(fixture.rows.applicants?.[1]).not.toHaveProperty("securityRole");
    expect(fixture.rows.audit_events).toEqual([
      expect.objectContaining({ entityType: "applicant", entityId: 12, changedBy: "actor" }),
    ]);
  });
  it("edits applicant names without changing the linked employee or application IDs", async () => {
    fixture.rows.applicants![0]!.employeeId = 42;
    const result = await scopedStore().update(
      11,
      { firstName: "Renamed", lastName: "Applicant", employeeId: 100 } as {
        firstName: string;
        lastName: string;
      },
      "actor"
    );
    expect(result).toMatchObject({
      firstName: "Renamed",
      employeeId: 42,
      employeeName: "Existing Employee",
    });
    expect(fixture.rows.employees?.[0]).toMatchObject({
      firstName: "Existing",
      securityRole: "admin",
    });
    expect(fixture.rows.rar_applicants?.[0]).toMatchObject({
      id: 71,
      applicantProfileId: 11,
      workflowStateId: 8,
    });
    expect(
      await scopedStore().update(999, { firstName: "A", lastName: "B" }, "actor")
    ).toBeUndefined();
  });
  it("protects application history and linked applicants from deletion", async () => {
    const store = scopedStore();
    expect(await store.remove(11, "actor")).toBe("has_applications");
    fixture.rows.rar_applicants = [];
    fixture.rows.applicants![0]!.employeeId = 42;
    expect(await store.remove(11, "actor")).toBe("linked_employee");
    fixture.rows.applicants![0]!.employeeId = null;
    expect(await store.remove(11, "actor")).toBe("removed");
    expect(await store.remove(11, "actor")).toBe("not_found");
    expect(fixture.rows.employees).toHaveLength(2);
  });
  it("does not convert Hired applications implicitly", async () => {
    await scopedStore().get(11);
    expect(fixture.rows.applicants?.[0]?.employeeId).toBeNull();
    expect(fixture.operations.filter((o) => o.kind === "insert")).toEqual([]);
  });
});

describe("explicit employee creation/link", () => {
  it("creates one roleless employee and team history atomically without recognition", async () => {
    const store = scopedStore();
    const result = await store.createOrLinkEmployee(11, { employee: newEmployee }, "actor");
    expect(result).toMatchObject({
      status: "linked",
      candidate: {
        id: 11,
        employeeId: 43,
        employeeName: "Ada Employee",
        applicationCount: 1,
        applications: [
          expect.objectContaining({ id: 71, applicantProfileId: 11, workflowStateId: 8 }),
        ],
      },
    });
    expect(fixture.rows.employees?.[2]).toMatchObject({
      id: 43,
      competencyId: null,
      roleId: null,
      securityRole: null,
    });
    expect(fixture.rows.employees?.[2]?.disabled).not.toBe(true);
    expect(fixture.rows.employee_team_history).toEqual([
      expect.objectContaining({ employeeId: 43, teamId: 3, createdByEmployeeId: 41 }),
    ]);
    expect(fixture.rows.employee_role_history ?? []).toEqual([]);
    expect(fixture.operations).toContainEqual({ kind: "lock", table: "applicants", sql: "update" });
    expect((await store.get(11))?.employeeId).toBe(43);
    expect(fixture.rows.rar_applicants?.[0]).toEqual({
      id: 71,
      rarId: 10,
      applicantProfileId: 11,
      workflowStateId: 8,
    });
  });
  it("returns the existing link on repeated or concurrent creates without another employee", async () => {
    const store = scopedStore();
    const results = await Promise.all([
      store.createOrLinkEmployee(11, { employee: newEmployee }, "actor"),
      store.createOrLinkEmployee(11, { employee: newEmployee }, "actor"),
    ]);
    expect(results.map((r) => r.status)).toEqual(["linked", "linked"]);
    expect(fixture.rows.employees).toHaveLength(3);
    expect(fixture.rows.employee_team_history).toHaveLength(1);
  });
  it("links by stable ID without modifying a privileged employee or matching names", async () => {
    const before = structuredClone(fixture.rows.employees);
    const store = scopedStore();
    expect(await store.createOrLinkEmployee(11, { employeeId: 42 }, "actor")).toMatchObject({
      status: "linked",
      candidate: { employeeId: 42 },
    });
    expect(fixture.rows.employees).toEqual(before);
    expect(await store.createOrLinkEmployee(11, { employeeId: 42 }, "actor")).toMatchObject({
      status: "linked",
    });
    expect(await store.createOrLinkEmployee(11, { employeeId: 999 }, "actor")).toEqual({
      status: "conflict",
    });
  });
  it("checks the active employee requirement on the target before linking", async () => {
    const input = { employeeId: 42, requireActiveEmployee: true } as const;
    const store = scopedStore();
    const employee = fixture.rows.employees!.find((row) => row.id === 42)!;
    employee.disabled = true;
    expect(await store.createOrLinkEmployee(11, input, "actor")).toEqual({
      status: "employee_not_found",
    });
    expect(fixture.rows.applicants![0]!.employeeId).toBeNull();
    expect(fixture.rows.audit_events ?? []).toHaveLength(0);
    employee.disabled = false;
    expect(await store.createOrLinkEmployee(11, input, "actor")).toMatchObject({
      status: "linked",
    });
    employee.disabled = true;
    expect(await store.createOrLinkEmployee(11, input, "actor")).toEqual({
      status: "employee_not_found",
    });
    expect(fixture.rows.audit_events).toHaveLength(1);
  });
  it("refuses missing applicant/employee and already-linked target identities", async () => {
    const store = scopedStore();
    expect(await store.createOrLinkEmployee(999, { employee: newEmployee }, "actor")).toEqual({
      status: "not_found",
    });
    expect(await store.createOrLinkEmployee(11, { employeeId: 999 }, "actor")).toEqual({
      status: "employee_not_found",
    });
    fixture.rows.applicants!.push({
      id: 12,
      firstName: "Other",
      lastName: "Applicant",
      employeeId: 42,
    });
    expect(await store.createOrLinkEmployee(11, { employeeId: 42 }, "actor")).toEqual({
      status: "conflict",
    });
    expect(fixture.rows.employees).toHaveLength(2);
  });
  it.each(["teamId", "locationId"] as const)(
    "rejects unknown %s without partial writes",
    async (field) => {
      expect(
        await scopedStore().createOrLinkEmployee(
          11,
          { employee: { ...newEmployee, [field]: 999 } },
          "actor"
        )
      ).toEqual({ status: "invalid_employee" });
      expect(fixture.rows.employees).toHaveLength(2);
      expect(fixture.rows.applicants?.[0]?.employeeId).toBeNull();
    }
  );
  it("does not infer held competency from job-role requirements", async () => {
    expect(
      await scopedStore().createOrLinkEmployee(11, { employee: newEmployee }, "actor")
    ).toMatchObject({ status: "linked" });
    expect(fixture.rows.employees?.[2]?.competencyId).toBeNull();
  });
  it("rolls back employee, assignment history and applicant link on failure", async () => {
    fixture.failInsertsInto("audit_events");
    await expect(
      scopedStore().createOrLinkEmployee(11, { employee: newEmployee }, "actor")
    ).rejects.toThrow("simulated storage failure");
    expect(fixture.rows.employees).toHaveLength(2);
    expect(fixture.rows.applicants?.[0]?.employeeId).toBeNull();
    expect(fixture.rows.employee_team_history ?? []).toEqual([]);
    expect(fixture.rows.employee_role_history ?? []).toEqual([]);
  });
});
