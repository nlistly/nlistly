import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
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
    disciplines: [
      { id: 10, name: "Software", leadEmployeeId: 8 },
      { id: 11, name: "Operations", leadEmployeeId: 7 },
      { id: 12, name: "Design", leadEmployeeId: null },
    ],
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
        specialistAssignments: [],
        ...target,
      },
      {
        id: 8,
        firstName: "Outside",
        lastName: "Lead",
        namecode: "outside",
        orgUnitId: 2,
        securityRole: null,
        disabled: true,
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

describe("employee Mobility appointment access update", () => {
  it.each([
    { namecode: null },
    { namecode: "" },
    { namecode: " " },
    { namecode: " employee " },
    { disabled: true },
  ])(
    "rejects new Mobility appointments for %j but permits inactive retention and removal",
    async (target) => {
      const f = setup("admin", target);
      Object.assign(f.database, { execute: vi.fn() });
      const expected = { securityRole: "user" as const, specialistAssignments: [] };
      const save = (prior: number[], selected: number[]) =>
        f.store.setSecurityRole(7, "user", "actor", {
          expected,
          mobilityCoordinator: { expected: prior, selected },
        });
      const before = structuredClone(f.rows);
      await expect(save([], [1])).rejects.toMatchObject({ code: "invalid_appointment" });
      expect(f.rows).toEqual(before);
      const membership = { employeeId: 7, createdByEmployeeId: 41, createdAt: "unchanged" };
      f.rows.capability_mobility_coordinators = [membership];
      f.rows.capability_mobility_coordinator_departments = [{ employeeId: 7, orgUnitId: 1 }];
      await expect(save([], [])).rejects.toMatchObject({
        code: "mobility_coordinator_conflict",
      });
      await save([1], [1]);
      expect(f.rows.capability_mobility_coordinators).toEqual([membership]);
      expect(f.rows.audit_events).toMatchObject([{ action: "security_role_changed" }]);
      await save([1], []);
      expect(f.rows.capability_mobility_coordinators).toEqual([]);
    }
  );

  it("requires explicit current membership before restoring access, without changing provenance", async () => {
    const f = setup("admin", { securityRole: null });
    Object.assign(f.database, {
      execute: vi.fn(async () => {
        f.operations.push({ kind: "roster mutex", table: "" });
      }),
    });
    const membership = { employeeId: 7, createdByEmployeeId: 41, createdAt: "unchanged" };
    f.rows.capability_mobility_coordinators = [membership];
    f.rows.capability_mobility_coordinator_departments = [{ employeeId: 7, orgUnitId: 1 }];
    const expected = { securityRole: null, specialistAssignments: [] };
    const before = structuredClone(f.rows);
    await expect(f.store.setSecurityRole(7, "user", "actor", { expected })).rejects.toMatchObject({
      status: 409,
    });
    await expect(f.store.setSecurityRole(7, "user", "actor")).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      f.store.setSecurityRole(7, "user", "actor", {
        expected,
        mobilityCoordinator: { expected: [], selected: [] },
      })
    ).rejects.toMatchObject({ code: "mobility_coordinator_conflict" });
    expect(f.rows).toEqual(before);
    expect(
      f.operations.filter(({ kind }) => ["insert", "update", "delete"].includes(kind))
    ).toEqual([]);
    const kinds = f.operations.map(({ kind }) => kind);
    expect(kinds.filter((kind) => kind === "roster mutex")).toHaveLength(3);
    kinds.forEach((kind, index) => {
      if (kind === "transaction") expect(kinds[index + 1]).toBe("roster mutex");
    });
    await f.store.setSecurityRole(7, "user", "actor", {
      expected,
      mobilityCoordinator: { expected: [1], selected: [1] },
    });
    expect(f.rows.capability_mobility_coordinators).toEqual([membership]);
    expect(f.rows.audit_events).toMatchObject([{ action: "security_role_changed" }]);
  });

  it("compares the department set under lock and preserves an appointment's provenance when editing coverage", async () => {
    const f = setup("admin");
    Object.assign(f.database, { execute: vi.fn() });
    const save = (expected: number[], selected: number[]) =>
      f.store.setSecurityRole(7, "user", "actor", {
        expected: { securityRole: "user", specialistAssignments: [] },
        mobilityCoordinator: { expected, selected },
      });
    await save([], [2, 1]);
    const appointed = structuredClone(f.rows);
    await expect(save([1], [2])).rejects.toMatchObject({ code: "mobility_coordinator_conflict" });
    await expect(save([2, 1], [99])).rejects.toMatchObject({
      code: "invalid_mobility_departments",
    });
    expect(f.rows).toEqual(appointed);
    await save([2, 1], [2]);
    expect(f.rows.capability_mobility_coordinators).toEqual(
      appointed.capability_mobility_coordinators
    );
    expect(f.rows.capability_mobility_coordinator_departments).toMatchObject([
      { employeeId: 7, orgUnitId: 2 },
    ]);
    expect(
      f.rows.audit_events.filter((row) => row.action === "mobility_coordinators_changed")
    ).toMatchObject([
      { entityId: 7, details: { before: { departmentIds: [] }, after: { departmentIds: [1, 2] } } },
      {
        entityId: 7,
        details: { before: { departmentIds: [1, 2] }, after: { departmentIds: [2] } },
      },
    ]);
  });

  it("uses the roster mutex, preserves unrelated membership and rolls back stale commands", async () => {
    const f = setup("admin");
    const unrelated = { employeeId: 8, createdByEmployeeId: 41, createdAt: "unchanged" };
    f.rows.capability_mobility_coordinators = [unrelated];
    const locks = vi.fn(async (query: SQL) => {
      expect(new PgDialect().sqlToQuery(query).sql).toBe("select pg_advisory_xact_lock(730031, 2)");
      f.operations.push({ kind: "roster mutex", table: "" });
    });
    Object.assign(f.database, { execute: locks });
    const update = {
      expected: { securityRole: "user" as const, specialistAssignments: [] },
      mobilityCoordinator: { expected: [], selected: [1] },
    };
    await f.store.setSecurityRole(7, "user", "actor", update);
    expect(f.operations.slice(0, 2).map((entry) => entry.kind)).toEqual([
      "transaction",
      "roster mutex",
    ]);
    expect(f.rows.capability_mobility_coordinators).toMatchObject([
      unrelated,
      { employeeId: 7, createdByEmployeeId: 41 },
    ]);
    expect(f.rows.audit_events).toMatchObject([
      {
        action: "mobility_coordinators_changed",
        details: { before: { departmentIds: [] }, after: { departmentIds: [1] } },
      },
      { action: "security_role_changed" },
    ]);
    const appointed = structuredClone(f.rows);
    await expect(f.store.setSecurityRole(7, "manager", "actor", update)).rejects.toMatchObject({
      status: 409,
      code: "mobility_coordinator_conflict",
    });
    expect(f.rows).toEqual(appointed);
    const clear = { ...update, mobilityCoordinator: { expected: [1], selected: [] } };
    f.failInsertsInto("audit_events");
    await expect(f.store.setSecurityRole(7, null, "actor", clear)).rejects.toThrow(
      "simulated storage failure"
    );
    expect(f.rows).toEqual(appointed);
    f.failInsertsInto("");
    await f.store.setSecurityRole(7, null, "actor", clear);
    expect(f.rows.capability_mobility_coordinators).toEqual([unrelated]);
    expect(f.rows.employees.find((row) => row.id === 7)?.securityRole).toBeNull();
  });
});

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

describe("discipline lead changes in employee access", () => {
  const expected = { securityRole: "user" as const, specialistAssignments: [] };
  const command = {
    expected: [
      { disciplineId: 10, leadEmployeeId: 8 },
      { disciplineId: 11, leadEmployeeId: 7 },
    ],
    selected: [10],
  };
  it("transfers the named discipline, releases only the target's omitted appointment and audits together", async () => {
    const f = setup("admin");
    const update = { expected, disciplineLead: command };
    await f.store.setSecurityRole(7, "manager", "actor", update);
    expect(f.rows.disciplines.map((row) => row.leadEmployeeId)).toEqual([7, null, null]);
    expect(f.rows.audit_events.map((row) => row.action)).toEqual([
      "discipline_lead_changed",
      "discipline_lead_changed",
      "security_role_changed",
    ]);
  });
  it("reads canonical lead names even for an ineligible incumbent", async () => {
    const f = setup("admin");
    expect(await f.store.listDisciplineLeadOptions()).toHaveLength(3);
    expect(await f.store.listDisciplineLeadOptions()).toEqual(
      expect.arrayContaining([
        { disciplineId: 12, name: "Design", leadEmployeeId: null, leadName: null },
        { disciplineId: 11, name: "Operations", leadEmployeeId: 7, leadName: "Original Employee" },
        { disciplineId: 10, name: "Software", leadEmployeeId: 8, leadName: "Outside Lead" },
      ])
    );
  });
  it("preserves appointments for old access commands and only releases explicitly owned rows", async () => {
    const f = setup("admin");
    await f.store.setSecurityRole(7, null, "actor", { expected });
    expect(f.rows.disciplines.map((row) => row.leadEmployeeId)).toEqual([8, 7, null]);
    await f.store.setSecurityRole(7, null, "actor", {
      expected: { ...expected, securityRole: null },
      disciplineLead: { expected: [{ disciplineId: 11, leadEmployeeId: 7 }], selected: [] },
    });
    expect(f.rows.disciplines.map((row) => row.leadEmployeeId)).toEqual([8, null, null]);
  });
  it("never uses an appointment to enable a disabled employee", async () => {
    const f = setup("admin", { disabled: true });
    await expect(
      f.store.setSecurityRole(7, "manager", "actor", {
        expected,
        disciplineLead: command,
      })
    ).rejects.toMatchObject({ code: "invalid_appointment" });
    expect(f.rows.employees[0]).toMatchObject({ securityRole: "user", disabled: true });
    expect(f.rows.disciplines.map((row) => row.leadEmployeeId)).toEqual([8, 7, null]);
  });
  it("rolls back discipline and access writes if the appointment audit fails", async () => {
    const f = setup("admin");
    const before = structuredClone(f.rows);
    f.failInsertsInto("audit_events");
    await expect(
      f.store.setSecurityRole(7, "manager", "actor", {
        expected,
        disciplineLead: command,
      })
    ).rejects.toThrow("simulated storage failure");
    expect(f.operations).toContainEqual({
      kind: "update",
      table: "disciplines",
      values: { leadEmployeeId: 7 },
    });
    expect(f.rows).toEqual(before);
  });
  it.each([10, 12])(
    "rejects drift in discipline %s without any access or audit writes",
    async (id) => {
      const f = setup("admin");
      f.rows.disciplines.find((row) => row.id === id)!.leadEmployeeId = 7;
      const update = { expected, disciplineLead: command };
      await expect(f.store.setSecurityRole(7, "manager", "actor", update)).rejects.toMatchObject({
        status: 409,
      });
      expect(f.rows.employees[0]?.securityRole).toBe("user");
      expect(f.rows.audit_events ?? []).toHaveLength(0);
    }
  );
});

describe("department scopes in employee access", () => {
  const expected = { securityRole: "user" as const, specialistAssignments: [] };
  const grant = { orgUnitId: 2, includeDescendants: false };

  const review = { actorEmployeeId: 41, revision: 1, binding: "a".repeat(43) };

  it("requires review only for actual app-role changes with retained grants", async () => {
    const f = setup("admin");
    Object.assign(f.database, { execute: vi.fn() });
    f.rows.employee_org_scope_grants.push({ employeeId: 7, ...grant });
    const before = structuredClone(f.rows);
    await expect(
      f.store.setSecurityRole(7, "manager", "actor", { expected })
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      f.store.setSecurityRole(7, "manager", "actor", {
        expected,
        departmentScopes: { expected: [], selected: [], review },
      })
    ).rejects.toMatchObject({ status: 409 });
    expect(f.rows).toEqual(before);
    await f.store.setSecurityRole(7, "user", "actor", { expected });
    await f.store.setSecurityRole(7, null, "actor", { expected });
    expect(f.rows.employee_org_scope_grants).toEqual(before.employee_org_scope_grants);
    await expect(f.store.setSecurityRole(7, "user", "actor")).rejects.toMatchObject({
      status: 409,
    });
    await f.store.setSecurityRole(7, "user", "actor", {
      expected: { securityRole: null, specialistAssignments: [] },
      departmentScopes: { expected: [grant], selected: [grant], review },
    });
    expect(f.rows.employee_org_scope_grants).toEqual(before.employee_org_scope_grants);
    expect(f.rows.organisation_control).toEqual(before.organisation_control);
    expect(f.rows.audit_events?.map((audit) => audit.action)).not.toContain("org_scopes_replaced");
  });

  it("rejects hierarchy drift or a remapped actor before any combined writer runs", async () => {
    const f = setup("admin");
    const root = { orgUnitId: 1, includeDescendants: true };
    f.rows.employee_org_scope_grants.push({ employeeId: 7, ...root });
    f.rows.org_units[1]!.parentId = 1;
    f.rows.organisation_control[0]!.revision = 2;
    const before = structuredClone(f.rows);
    const operations = f.operations.length;
    for (const authority of [review, { ...review, revision: 2, actorEmployeeId: 99 }])
      await expect(
        f.store.setSecurityRole(7, "manager", "actor", {
          expected,
          disciplineLead: { expected: [{ disciplineId: 11, leadEmployeeId: 7 }], selected: [] },
          departmentScopes: { expected: [root], selected: [root], review: authority },
        })
      ).rejects.toMatchObject({ status: 409 });
    expect(f.rows).toEqual(before);
    expect(
      f.operations
        .slice(operations)
        .filter((op) => ["insert", "update", "delete"].includes(op.kind))
    ).toEqual([]);
  });

  it("rolls back a base-role and discipline change on a stale department baseline", async () => {
    const f = setup("admin");
    const before = structuredClone(f.rows);
    await expect(
      f.store.setSecurityRole(7, "manager", "actor", {
        expected,
        disciplineLead: { expected: [{ disciplineId: 11, leadEmployeeId: 7 }], selected: [] },
        departmentScopes: { expected: [grant], selected: [], review },
      })
    ).rejects.toMatchObject({ status: 409, code: "org_scopes_conflict" });
    expect(f.rows).toEqual(before);
  });

  it("writes only the scope audit for a scope edit and performs no DML for a reviewed no-op", async () => {
    const f = setup("admin");
    await f.store.setSecurityRole(7, "user", "actor", {
      expected,
      departmentScopes: { expected: [], selected: [grant], review },
    });
    expect(f.rows.employee_org_scope_grants).toMatchObject([
      { employeeId: 41, orgUnitId: 1, includeDescendants: true },
      { employeeId: 7, ...grant },
    ]);
    expect(f.rows.audit_events).toMatchObject([
      {
        action: "org_scopes_replaced",
        details: { before: [], after: [{ employeeId: 7, ...grant }] },
      },
    ]);
    expect(f.rows.organisation_control).toEqual([{ id: 1, revision: 2 }]);
    const operations = f.operations.length;
    await f.store.setSecurityRole(7, "user", "actor", {
      expected,
      departmentScopes: {
        expected: [grant],
        selected: [grant],
        review: { ...review, revision: 2 },
      },
    });
    expect(
      f.operations
        .slice(operations)
        .filter((op) => ["insert", "update", "delete"].includes(op.kind))
    ).toEqual([]);
  });
});
