import { describe, expect, it, vi } from "vitest";
import type { EmployeeInput, SecurityRole } from "@nlistly/shared";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import { validateEmployeeInput } from "../../../features/people/employeeInput.js";

vi.mock("../../index.js", () => ({ db: undefined }));
import { createEmployeeStore } from "../employees.js";

const input: EmployeeInput = {
  firstName: "Updated",
  lastName: "Employee",
  namecode: "employee",
  email: "employee@example.test",
  orgUnitId: 1,
  teamId: null,
  roleId: null,
  locationId: null,
};
function setup(role: SecurityRole = "manager", target: Record<string, unknown> = {}) {
  const fixture = memoryDatabase({
    organisation_control: [{ id: 1, revision: 1 }],
    org_units: [
      { id: 1, name: "Department", parentId: null },
      { id: 2, name: "Other", parentId: null },
    ],
    employee_org_scope_grants: [{ employeeId: 41, orgUnitId: 1, includeDescendants: true }],
    employees: [
      {
        ...input,
        id: 7,
        firstName: "Original",
        securityRole: "user",
        disabled: false,
        lineManagerId: null,
        competencyId: null,
        roleAssignmentRevision: 1,
        ...target,
      },
      {
        id: 41,
        namecode: "actor",
        firstName: "Current",
        lastName: "Actor",
        orgUnitId: 1,
        securityRole: role,
        disabled: false,
        lineManagerId: null,
      },
    ],
  });
  return {
    ...fixture,
    store: createEmployeeStore(
      fixture.database as unknown as Parameters<typeof createEmployeeStore>[0]
    ),
  };
}

describe("existing employee identity editing", () => {
  it.each(["manager", "admin"] as const)(
    "preserves ordinary %s edits with unchanged identity",
    async (role) => {
      const f = setup(role);
      await expect(f.store.update(7, input, "actor")).resolves.toMatchObject(input);
      expect(f.rows.audit_events).toMatchObject([{ action: "updated", changedByEmployeeId: 41 }]);
    }
  );
  it.each(["manager", "admin"] as const)(
    "preserves omitted optional email for %s",
    async (role) => {
      const f = setup(role);
      const { email: _email, ...withoutEmail } = input;
      await expect(f.store.update(7, withoutEmail, "actor")).resolves.toMatchObject({
        email: input.email,
        firstName: "Updated",
      });
    }
  );
  it.each([
    { namecode: "other" },
    { namecode: null },
    { email: "other@example.test" },
    { email: null },
  ])("allows administrator identity change %j", async (change) => {
    const f = setup("admin");
    await expect(f.store.update(7, { ...input, ...change }, "actor")).resolves.toMatchObject(
      change
    );
    expect(f.rows.audit_events).toMatchObject([
      {
        action: "updated",
        details: { before: { namecode: input.namecode, email: input.email }, after: change },
      },
    ]);
  });
  it.each(["manager", "admin"] as const)(
    "allows %s creation with both identity fields",
    async (role) => {
      const f = setup(role);
      await expect(
        f.store.create({ ...input, namecode: "new", email: "new@example.test" }, "actor")
      ).resolves.toMatchObject({ namecode: "new", email: "new@example.test" });
    }
  );
  it("accepts unchanged null identity fields", async () => {
    const f = setup("manager", { namecode: null, email: null });
    await expect(
      f.store.update(7, { ...input, namecode: null, email: null }, "actor")
    ).resolves.toMatchObject({ namecode: null, email: null });
  });
  it("retains existing complete-input namecode omission semantics rather than widening PATCH", async () => {
    const f = setup();
    const { namecode: _namecode, ...withoutNamecode } = input;
    const validated = validateEmployeeInput(withoutNamecode)!;
    expect(validated.namecode).toBeNull();
    await expect(f.store.update(7, validated, "actor")).rejects.toMatchObject({
      status: 403,
      code: "employee_identity_edit_denied",
    });
  });
  it.each(["recruiter", "manager", "admin"] as const)(
    "retains manager privilege ceiling for %s targets",
    async (securityRole) => {
      const f = setup("manager", { securityRole });
      await expect(f.store.update(7, input, "actor")).rejects.toMatchObject({
        status: 403,
        code: "employee_edit_denied",
      });
    }
  );
  it.each(["manager", "admin"] as const)("retains the %s self-edit prohibition", async (role) => {
    const f = setup(role);
    await expect(
      f.store.update(41, { ...input, namecode: "actor" }, "actor")
    ).rejects.toMatchObject({ status: 403, code: "employee_edit_denied" });
  });
  it("does not expose or update an out-of-scope target", async () => {
    const f = setup("manager", { orgUnitId: 2 });
    await expect(
      f.store.update(7, { ...input, namecode: "changed" }, "actor")
    ).resolves.toBeUndefined();
    expect(f.operations.filter((op) => ["insert", "update", "delete"].includes(op.kind))).toEqual(
      []
    );
  });
  it("rolls administrator identity changes back when audit persistence fails", async () => {
    const f = setup("admin");
    const before = structuredClone(f.rows);
    f.failInsertsInto("audit_events");
    await expect(f.store.update(7, { ...input, namecode: "changed" }, "actor")).rejects.toThrow(
      "simulated storage failure"
    );
    expect(f.rows).toEqual(before);
  });
  it.each([
    { namecode: "other" },
    { namecode: null },
    { email: "other@example.test" },
    { email: null },
  ])("denies manager identity change %j before any writes", async (change) => {
    const f = setup();
    const before = structuredClone(f.rows);
    await expect(f.store.update(7, { ...input, ...change }, "actor")).rejects.toMatchObject({
      status: 403,
      code: "employee_identity_edit_denied",
    });
    expect(f.rows).toEqual(before);
    expect(f.operations.filter((op) => ["insert", "update", "delete"].includes(op.kind))).toEqual(
      []
    );
    expect(f.operations).toContainEqual({ kind: "lock", table: "employees", sql: "update" });
  });
});
