import * as permissions from "@nlistly/shared";
import { describe, expect, it, vi } from "vitest";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
vi.mock("../../index.js", () => ({ db: undefined }));

/** Actual store/authority/predicates with fictional persistence, not engine isolation proof. */
export function teamFixture() {
  return memoryDatabase({
    organisation_control: [{ id: 1, revision: 1 }],
    employees: [
      {
        id: 1,
        namecode: "manager",
        securityRole: "manager",
        disabled: false,
        lineManagerId: null,
        orgUnitId: 99,
        teamId: null,
      },
      {
        id: 2,
        namecode: "report",
        securityRole: "user",
        disabled: false,
        lineManagerId: 1,
        orgUnitId: 99,
        teamId: 30,
      },
      {
        id: 3,
        namecode: "admin",
        securityRole: "admin",
        disabled: false,
        lineManagerId: null,
        orgUnitId: 99,
        teamId: null,
      },
      {
        id: 4,
        namecode: "recruiter",
        securityRole: "recruiter",
        disabled: false,
        lineManagerId: null,
        orgUnitId: 10,
        teamId: null,
      },
      {
        id: 5,
        namecode: "user",
        securityRole: "user",
        disabled: false,
        lineManagerId: null,
        orgUnitId: 10,
        teamId: null,
      },
    ],
    org_units: [
      { id: 10, name: "Engineering", parentId: null },
      { id: 11, name: "Child", parentId: 10 },
      { id: 99, name: "Other", parentId: null },
    ],
    employee_org_scope_grants: [{ employeeId: 1, orgUnitId: 10, includeDescendants: true }],
    teams: [
      { id: 10, name: "Granted", orgUnitId: 10 },
      { id: 11, name: "Descendant", orgUnitId: 11 },
      { id: 30, name: "Reporting only", orgUnitId: 99 },
      { id: 40, name: "Hidden", orgUnitId: 99 },
    ],
    employee_team_history: [],
    audit_events: [],
  });
}
async function moduleUnderTest() {
  const module = await import("../teams.js").catch(() => null);
  expect(module, "dedicated team store must exist").not.toBeNull();
  return module!;
}

describe("dedicated teams", () => {
  it.each(["create", "update", "remove"] as const)(
    "requires independent Teams authority for direct %s even when people authority remains",
    async (command) => {
      const f = teamFixture();
      const before = structuredClone(f.rows);
      const { createTeamStore } = await moduleUnderTest();
      const store = createTeamStore(f.database as never);
      const original = permissions.hasAccessPermission;
      const permission = vi
        .spyOn(permissions, "hasAccessPermission")
        .mockImplementation((role, action, assignments) =>
          action === "manage:teams" ? false : original(role, action, assignments)
        );
      try {
        const action =
          command === "create"
            ? () => store.create({ name: "Denied", orgUnitId: 10 }, "manager")
            : command === "update"
              ? () => store.update(10, { name: "Denied", orgUnitId: 10 }, "manager")
              : () => store.remove(10, "manager");
        await expect(action()).rejects.toMatchObject({ status: 403 });
        expect(f.rows).toEqual(before);
      } finally {
        permission.mockRestore();
      }
    }
  );
  it("reads a minimal snapshot without ambient authority and separates reporting visibility from write departments", async () => {
    const f = teamFixture();
    const transaction = vi.spyOn(f.database, "transaction");
    const { createTeamStore } = await moduleUnderTest();
    const result = await createTeamStore(f.database as never).list("MaNaGeR");
    expect(result).toEqual({
      teams: [
        { id: 10, name: "Granted", orgUnitId: 10, orgUnitName: "Engineering", canManage: true },
        { id: 11, name: "Descendant", orgUnitId: 11, orgUnitName: "Child", canManage: true },
        { id: 30, name: "Reporting only", orgUnitId: 99, orgUnitName: "Other", canManage: false },
        { id: 40, name: "Hidden", orgUnitId: 99, orgUnitName: "Other", canManage: false },
      ],
      departments: [
        { id: 10, name: "Engineering" },
        { id: 11, name: "Child" },
      ],
    });
    expect((transaction.mock.calls as unknown[][])[0]?.[1]).toEqual({
      isolationLevel: "repeatable read",
      accessMode: "read only",
    });
    expect(f.operations.filter((op) => op.kind === "lock")).toEqual([]);
  });
  it("creates in a granted descendant with a current actor audit and persisted readback", async () => {
    const f = teamFixture();
    const { createTeamStore } = await moduleUnderTest();
    const store = createTeamStore(f.database as never);
    expect(typeof store.create, "dedicated create command").toBe("function");
    const row = await store.create({ name: " New child team ", orgUnitId: 11 }, "MaNaGeR");
    expect(row).toEqual({
      id: 41,
      name: "New child team",
      orgUnitId: 11,
      orgUnitName: "Child",
      canManage: true,
    });
    expect((await store.list("manager")).teams).toContainEqual(row);
    expect(f.rows.audit_events).toEqual([
      expect.objectContaining({
        entityType: "team",
        entityId: 41,
        action: "created",
        changedBy: "MaNaGeR",
        changedByEmployeeId: 1,
        details: { name: "New child team", orgUnitId: 11 },
      }),
    ]);
    expect(
      f.operations
        .filter((op) => op.kind === "lock")
        .slice(0, 4)
        .map((op) => op.table)
    ).toEqual(["organisation_control", "employees", "org_units", "employee_org_scope_grants"]);
  });
  it.each(["user", "recruiter"])(
    "lets %s read all minimal teams but never exposes writable choices, even with stale grants",
    async (username) => {
      const f = teamFixture();
      const actor = f.rows.employees!.find((row) => row.namecode === username)!;
      f.rows.employee_org_scope_grants!.push({
        employeeId: actor.id,
        orgUnitId: 99,
        includeDescendants: true,
      });
      const { createTeamStore } = await moduleUnderTest();
      const store = createTeamStore(f.database as never);
      const result = await store.list(username);
      expect(result.teams.map((row) => [row.id, row.canManage])).toEqual([
        [10, false],
        [11, false],
        [30, false],
        [40, false],
      ]);
      expect(result.departments).toEqual([]);
      for (const row of result.teams)
        expect(Object.keys(row).sort()).toEqual([
          "canManage",
          "id",
          "name",
          "orgUnitId",
          "orgUnitName",
        ]);
      await expect(store.create({ name: "Denied", orgUnitId: 99 }, username)).rejects.toMatchObject(
        { status: 403 }
      );
      await expect(
        store.update(40, { name: "Denied", orgUnitId: 99 }, username)
      ).rejects.toMatchObject({ status: 403 });
      await expect(store.remove(40, username)).rejects.toMatchObject({ status: 403 });
      expect(f.rows.audit_events).toEqual([]);
    }
  );
  it.each(["manager ", "mánager", "missing"])(
    "refuses direct reads/writes for %s without audit",
    async (username) => {
      const f = teamFixture();
      const { createTeamStore } = await moduleUnderTest();
      const store = createTeamStore(f.database as never);
      await expect(store.list(username)).rejects.toMatchObject({ status: 403 });
      await expect(store.create({ name: "Denied", orgUnitId: 10 }, username)).rejects.toMatchObject(
        { status: 403 }
      );
      expect(f.rows.audit_events).toEqual([]);
      expect(f.rows.teams).toHaveLength(4);
    }
  );
  it("does not turn reporting visibility or employment into a create grant", async () => {
    const f = teamFixture();
    const { createTeamStore } = await moduleUnderTest();
    await expect(
      createTeamStore(f.database as never).create({ name: "Denied", orgUnitId: 99 }, "manager")
    ).rejects.toMatchObject({ status: 403, code: "team_scope_denied" });
    expect(f.rows.audit_events).toEqual([]);
    expect(f.rows.teams).toHaveLength(4);
  });
  it("validates explicit existing departments and complete strict inputs for direct commands", async () => {
    const f = teamFixture();
    const { createTeamStore } = await moduleUnderTest();
    const store = createTeamStore(f.database as never);
    for (const input of [
      { name: "Valid", orgUnitId: 999 },
      { name: "Valid" },
      { name: "", orgUnitId: 10 },
      { name: "x".repeat(151), orgUnitId: 10 },
      { name: "a\u0000", orgUnitId: 10 },
      { name: "Valid", orgUnitId: "10" },
      { name: "Valid", orgUnitId: 10, securityRole: "admin" },
    ]) {
      await expect(store.create(input as never, "admin")).rejects.toMatchObject({ status: 400 });
    }
    expect(f.rows.audit_events).toEqual([]);
    expect(f.rows.teams).toHaveLength(4);
  });
  it("edits and moves only between currently granted departments with an audited readback", async () => {
    const f = teamFixture();
    const { createTeamStore } = await moduleUnderTest();
    const store = createTeamStore(f.database as never);
    expect(typeof store.update, "dedicated update command").toBe("function");
    const row = await store.update(10, { name: "Moved", orgUnitId: 11 }, "manager");
    expect(row).toEqual({
      id: 10,
      name: "Moved",
      orgUnitId: 11,
      orgUnitName: "Child",
      canManage: true,
    });
    expect((await store.list("manager")).teams).toContainEqual(row);
    expect(f.rows.audit_events).toContainEqual(
      expect.objectContaining({
        action: "updated",
        changedByEmployeeId: 1,
        details: {
          before: { id: 10, name: "Granted", orgUnitId: 10 },
          after: { name: "Moved", orgUnitId: 11 },
        },
      })
    );
  });
  it("masks hidden and reporting-only existing teams and rejects a proposed department outside delegation", async () => {
    const f = teamFixture();
    const { createTeamStore } = await moduleUnderTest();
    const store = createTeamStore(f.database as never);
    for (const id of [30, 40, 999]) {
      expect(await store.update(id, { name: "Denied", orgUnitId: 10 }, "manager")).toBeUndefined();
      expect(await store.remove(id, "manager")).toBe(false);
    }
    await expect(
      store.update(10, { name: "Denied", orgUnitId: 99 }, "manager")
    ).rejects.toMatchObject({ status: 403 });
    expect(f.rows.audit_events).toEqual([]);
    expect(f.rows.teams?.[0]?.name).toBe("Granted");
  });
  it.each([false, true])(
    "refuses a department move with a current member (disabled=%s), but permits a same-department rename",
    async (disabled) => {
      const f = teamFixture();
      f.rows.employees!.push({
        id: 6,
        namecode: null,
        securityRole: null,
        lineManagerId: null,
        orgUnitId: 10,
        teamId: 10,
        disabled,
      });
      const { createTeamStore } = await moduleUnderTest();
      const store = createTeamStore(f.database as never);
      await expect(
        store.update(10, { name: "Moved", orgUnitId: 11 }, "manager")
      ).rejects.toMatchObject({ status: 409, code: "team_department_mismatch" });
      expect(f.rows.audit_events).toEqual([]);
      expect(await store.update(10, { name: "Renamed", orgUnitId: 10 }, "manager")).toMatchObject({
        name: "Renamed",
        orgUnitId: 10,
      });
    }
  );
  it("deletes an unused scoped team under current parent/reference locks and a current-actor audit", async () => {
    const f = teamFixture();
    const transaction = vi.spyOn(f.database, "transaction");
    const { createTeamStore } = await moduleUnderTest();
    const store = createTeamStore(f.database as never);
    expect(typeof store.remove, "dedicated remove command").toBe("function");
    expect(await store.remove(10, "manager")).toBe(true);
    expect(f.rows.teams?.some((row) => row.id === 10)).toBe(false);
    expect(f.rows.audit_events).toEqual([
      expect.objectContaining({ action: "deleted", entityId: 10, changedByEmployeeId: 1 }),
    ]);
    expect((transaction.mock.calls as unknown[][])[0]?.[1]).toMatchObject({
      isolationLevel: "read committed",
    });
    expect(f.operations.filter((op) => op.kind === "lock").map((op) => op.table)).toEqual([
      "organisation_control",
      "employees",
      "org_units",
      "employee_org_scope_grants",
      "teams",
      "employees",
      "employee_team_history",
    ]);
    expect((await store.list("manager")).teams.some((row) => row.id === 10)).toBe(false);
  });
  it.each(["current", "disabled", "history"])(
    "retains %s reference deletion protection without audit",
    async (reference) => {
      const f = teamFixture();
      if (reference === "history")
        f.rows.employee_team_history!.push({ id: 1, teamId: 10, employeeId: 2 });
      else
        f.rows.employees!.push({
          id: 6,
          namecode: null,
          lineManagerId: null,
          orgUnitId: 10,
          teamId: 10,
          disabled: reference === "disabled",
        });
      const { createTeamStore } = await moduleUnderTest();
      await expect(
        createTeamStore(f.database as never).remove(10, "manager")
      ).rejects.toMatchObject({ status: 409, code: "team_in_use" });
      expect(f.rows.teams).toHaveLength(4);
      expect(f.rows.audit_events).toEqual([]);
    }
  );
  it("lets administrators manage all departments without a delegation", async () => {
    const f = teamFixture();
    const { createTeamStore } = await moduleUnderTest();
    const store = createTeamStore(f.database as never);
    expect((await store.list("admin")).teams.every((row) => row.canManage)).toBe(true);
    expect((await store.list("admin")).departments.map((unit) => unit.id)).toEqual([10, 11, 99]);
    const created = await store.create({ name: "All-department admin", orgUnitId: 99 }, "admin");
    expect(
      await store.update(created.id, { name: "Moved by admin", orgUnitId: 10 }, "admin")
    ).toMatchObject({ orgUnitId: 10 });
    expect(await store.remove(created.id, "admin")).toBe(true);
  });
  it.each(["create", "update", "remove"])(
    "rolls back %s and its audit on audit insertion failure",
    async (command) => {
      const f = teamFixture();
      const before = structuredClone(f.rows);
      f.failInsertsInto("audit_events");
      const { createTeamStore } = await moduleUnderTest();
      const store = createTeamStore(f.database as never);
      const action =
        command === "create"
          ? () => store.create({ name: "Rollback", orgUnitId: 10 }, "manager")
          : command === "update"
            ? () => store.update(10, { name: "Rollback", orgUnitId: 10 }, "manager")
            : () => store.remove(10, "manager");
      await expect(action()).rejects.toThrow("simulated storage failure");
      expect(f.rows).toEqual(before);
    }
  );
  it.each(["grant", "role", "disabled"])(
    "rechecks fresh %s revocation after successful list and ignores forged ambient scope",
    async (revocation) => {
      const f = teamFixture();
      const { createTeamStore } = await moduleUnderTest();
      const store = createTeamStore(f.database as never);
      expect((await store.list("manager")).teams[0]?.canManage).toBe(true);
      if (revocation === "grant") f.rows.employee_org_scope_grants = [];
      if (revocation === "role") f.rows.employees![0]!.securityRole = "recruiter";
      if (revocation === "disabled") f.rows.employees![0]!.disabled = true;
      const { withOperationalScope } = await import("../../scope/operationalScope.js");
      await withOperationalScope(
        {
          actorEmployeeId: 3,
          isAdministrator: true,
          employeeIds: [1, 2, 3],
          orgUnitIds: [10, 11, 99],
        },
        async () => {
          if (revocation === "grant") {
            expect(
              await store.update(10, { name: "Denied", orgUnitId: 10 }, "manager")
            ).toBeUndefined();
            expect(await store.remove(10, "manager")).toBe(false);
          } else {
            await expect(
              store.update(10, { name: "Denied", orgUnitId: 10 }, "manager")
            ).rejects.toMatchObject({ status: 403 });
            await expect(store.remove(10, "manager")).rejects.toMatchObject({ status: 403 });
          }
          await expect(
            store.create({ name: "Denied", orgUnitId: 10 }, "manager")
          ).rejects.toMatchObject({ status: 403 });
        }
      );
      expect(f.rows.audit_events).toEqual([]);
      expect(f.rows.teams).toHaveLength(4);
    }
  );
});
