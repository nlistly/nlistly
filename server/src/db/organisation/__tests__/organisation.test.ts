import { beforeEach, describe, expect, it } from "vitest";
import type { db } from "../../index.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";

let fixture: ReturnType<typeof memoryDatabase>;
beforeEach(() => {
  fixture = memoryDatabase({
    organisation_control: [{ id: 1, timeZone: "Australia/Adelaide", revision: 1 }],
    org_units: [
      { id: 1, name: "SDG", parentId: null },
      { id: 2, name: "R&D", parentId: 1 },
      { id: 3, name: "IT", parentId: null },
    ],
    employees: [
      {
        id: 1,
        namecode: "chief",
        firstName: "Chief",
        lastName: "One",
        securityRole: "manager",
        orgUnitId: 1,
        lineManagerId: null,
        disabled: false,
        teamId: null,
        roleId: null,
      },
      {
        id: 2,
        namecode: null,
        firstName: "Inactive",
        lastName: "Connector",
        securityRole: null,
        orgUnitId: 1,
        lineManagerId: 1,
        disabled: true,
        teamId: null,
        roleId: null,
      },
      {
        id: 3,
        namecode: "report",
        firstName: "Report",
        lastName: "Three",
        securityRole: "user",
        orgUnitId: 2,
        lineManagerId: 2,
        disabled: false,
        teamId: null,
        roleId: null,
      },
      {
        id: 4,
        namecode: "other",
        firstName: "Other",
        lastName: "Four",
        securityRole: "recruiter",
        orgUnitId: 3,
        lineManagerId: null,
        disabled: false,
        teamId: null,
        roleId: null,
      },
      {
        id: 5,
        namecode: "admin",
        firstName: "Admin",
        lastName: "Five",
        securityRole: "admin",
        orgUnitId: 3,
        lineManagerId: null,
        disabled: false,
        teamId: null,
        roleId: null,
      },
    ],
    employee_org_scope_grants: [],
  });
});
const connection = () => fixture.database as unknown as typeof db;

describe("organisation read store", () => {
  it("matches authenticated account case only without accepting padding or accent-folded identities", async () => {
    const { createOrganisationStore } = await import("../organisation.js");
    const store = createOrganisationStore(connection());
    expect(await store.scope("CHIEF")).toEqual(await store.scope("chief"));
    expect(await store.adminData("ADMIN")).toEqual(await store.adminData("admin"));
    for (const username of [" chief", "chief ", "chíef", "", "unknown"])
      await expect(store.scope(username)).rejects.toMatchObject({ status: 403 });
    expect(fixture.rows.employees![0]!.namecode).toBe("chief");
  });

  it("returns only the basic company-wide directory whitelist from one read snapshot", async () => {
    const { createOrganisationStore } = await import("../organisation.js");
    fixture.rows.employees![0]!.email = "private@example.test";
    fixture.rows.employees![0]!.competencyId = 88;
    fixture.rows.teams = [{ id: 10, name: "Tea", orgUnitId: 1 }];
    fixture.rows.roles = [{ id: 11, title: "Engineer" }];
    fixture.rows.employees![0]!.teamId = 10;
    fixture.rows.employees![0]!.roleId = 11;
    const result = await createOrganisationStore(connection()).directory("other");
    expect(result.people).toHaveLength(5);
    expect(result.people[0]).toEqual({
      id: 1,
      namecode: "chief",
      firstName: "Chief",
      lastName: "One",
      title: "Engineer",
      teamId: 10,
      teamName: "Tea",
      lineManagerId: null,
      orgUnitId: 1,
      orgUnitName: "SDG",
      disabled: false,
    });
    expect(result.people[1]).toMatchObject({ id: 2, disabled: true, lineManagerId: 1 });
    expect(result).toMatchObject({ revision: 1, units: fixture.rows.org_units });
    expect(Number.isFinite(Date.parse(result.generatedAt))).toBe(true);
    expect(fixture.operations.filter((o) => o.kind === "transaction")).toHaveLength(1);
    expect(fixture.operations.filter((o) => o.kind === "lock")).toEqual([]);
  });

  it("keeps administrator settings separate from basic directory disclosure", async () => {
    const { createOrganisationStore } = await import("../organisation.js");
    const store = createOrganisationStore(connection());
    await expect(store.adminData("chief")).rejects.toMatchObject({ status: 403 });
    expect(await store.adminData("admin")).toEqual({
      units: fixture.rows.org_units,
      settings: { timeZone: "Australia/Adelaide", revision: 1 },
    });
    expect(await store.scope("chief")).toMatchObject({ employeeIds: [1, 2, 3], orgUnitIds: [] });
  });
});

describe("organisation unit administration", () => {
  it("creates and reparents units with atomic metadata audits and revision increments", async () => {
    const { createOrganisationStore } = await import("../organisation.js");
    const store = createOrganisationStore(connection());
    const created = await store.createUnit({ name: "  SecOps  ", parentId: 1 }, "admin");
    expect(created).toEqual({ id: 4, name: "SecOps", parentId: 1 });
    expect(await store.updateUnit(4, { name: "Security", parentId: 2 }, "admin")).toEqual({
      id: 4,
      name: "Security",
      parentId: 2,
    });
    expect(fixture.rows.organisation_control![0]!.revision).toBe(3);
    expect(fixture.rows.audit_events).toEqual([
      expect.objectContaining({
        entityType: "org_unit",
        entityId: 4,
        action: "created",
        changedBy: "admin",
        details: { after: created },
      }),
      expect.objectContaining({
        entityType: "org_unit",
        entityId: 4,
        action: "updated",
        details: { before: created, after: { id: 4, name: "Security", parentId: 2 } },
      }),
    ]);
    expect(
      fixture.operations
        .filter((o) => o.kind === "lock")
        .slice(0, 2)
        .map((o) => o.table)
    ).toEqual(["organisation_control", "employees"]);
  });

  it("rejects cycles, colliding names, missing parents, malformed identities and non-admin mutation", async () => {
    const { createOrganisationStore } = await import("../organisation.js");
    const store = createOrganisationStore(connection());
    await expect(store.updateUnit(1, { name: "SDG", parentId: 2 }, "admin")).rejects.toMatchObject({
      status: 409,
      code: "org_unit_cycle",
    });
    await expect(store.createUnit({ name: "sdg", parentId: null }, "admin")).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      store.createUnit({ name: "Missing", parentId: 999 }, "admin")
    ).rejects.toMatchObject({ status: 400 });
    await expect(store.createUnit({ name: " ", parentId: null }, "admin")).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      store.updateUnit(-1, { name: "Bad", parentId: null }, "admin")
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      store.createUnit({ name: "Denied", parentId: null }, "chief")
    ).rejects.toMatchObject({ status: 403 });
    expect(fixture.rows.org_units).toHaveLength(3);
    expect(fixture.rows.audit_events ?? []).toHaveLength(0);
  });

  it("retains referenced/default units and rolls structure back if its metadata audit fails", async () => {
    const { createOrganisationStore } = await import("../organisation.js");
    const store = createOrganisationStore(connection());
    await expect(store.removeUnit(1, "admin")).rejects.toMatchObject({ status: 409 });
    for (const name of [
      "employees",
      "teams",
      "rars",
      "interview_questions",
      "employee_org_scope_grants",
    ]) {
      const empty = await store.createUnit({ name: `Referenced-${name}`, parentId: null }, "admin");
      const original = structuredClone(fixture.rows[name] ?? []);
      (fixture.rows[name] ??= []).push({ id: 100, orgUnitId: empty.id });
      await expect(store.removeUnit(empty.id, "admin")).rejects.toMatchObject({ status: 409 });
      fixture.rows[name] = original;
      await store.removeUnit(empty.id, "admin");
      expect(fixture.rows.org_units!.some((u) => u.id === empty.id)).toBe(false);
    }
    await expect(store.removeUnit(999, "admin")).rejects.toMatchObject({ status: 404 });
    const before = structuredClone(fixture.rows);
    fixture.failInsertsInto("audit_events");
    await expect(
      store.createUnit({ name: "Must roll back", parentId: null }, "admin")
    ).rejects.toThrow("simulated storage failure");
    expect(fixture.rows).toEqual(before);
  });
});

describe("organisation settings and scope grants", () => {
  it("updates a validated IANA zone with revision conflict protection and atomic audit", async () => {
    const { createOrganisationStore } = await import("../organisation.js");
    const store = createOrganisationStore(connection());
    expect(await store.updateSettings({ timeZone: "Europe/London", revision: 1 }, "admin")).toEqual(
      { timeZone: "Europe/London", revision: 2 }
    );
    await expect(
      store.updateSettings({ timeZone: "UTC", revision: 1 }, "admin")
    ).rejects.toMatchObject({ status: 409, code: "organisation_revision_conflict" });
    for (const timeZone of [
      "Australia\\\\Adelaide",
      "+09:30",
      "PST",
      "Australia/Imaginary",
      " UTC ",
    ]) {
      await expect(store.updateSettings({ timeZone, revision: 2 }, "admin")).rejects.toMatchObject({
        status: 400,
      });
    }
    await expect(
      store.updateSettings({ timeZone: "UTC", revision: 2 }, "other")
    ).rejects.toMatchObject({ status: 403 });
    expect(fixture.rows.audit_events).toEqual([
      expect.objectContaining({
        entityType: "organisation",
        entityId: 1,
        action: "settings_updated",
        details: {
          before: { timeZone: "Australia/Adelaide", revision: 1 },
          after: { timeZone: "Europe/London", revision: 2 },
        },
      }),
    ]);
    const before = structuredClone(fixture.rows);
    fixture.failInsertsInto("audit_events");
    await expect(store.updateSettings({ timeZone: "UTC", revision: 2 }, "admin")).rejects.toThrow(
      "simulated storage failure"
    );
    expect(fixture.rows).toEqual(before);
  });

  it("replaces and revokes only explicit grants without changing roles or deriving membership", async () => {
    const { createOrganisationStore } = await import("../organisation.js");
    const store = createOrganisationStore(connection());
    const employeesBefore = structuredClone(fixture.rows.employees);
    expect(await store.grants(4, "admin")).toEqual({ employeeId: 4, grants: [] });
    const response = await store.replaceGrants(
      4,
      [{ orgUnitId: 1, includeDescendants: true }],
      "admin",
      [],
      { actorEmployeeId: 5, revision: 1 }
    );
    expect(response).toEqual({
      employeeId: 4,
      grants: [{ employeeId: 4, orgUnitId: 1, includeDescendants: true }],
    });
    expect(await store.grants(4, "admin")).toEqual(response);
    expect((await store.scope("other")).orgUnitIds).toEqual([1, 2]);
    expect(
      await store.replaceGrants(4, [], "admin", [{ orgUnitId: 1, includeDescendants: true }], {
        actorEmployeeId: 5,
        revision: 2,
      })
    ).toEqual({ employeeId: 4, grants: [] });
    expect((await store.scope("other")).orgUnitIds).toEqual([]);
    expect(fixture.rows.employees).toEqual(employeesBefore);
    expect(fixture.rows.audit_events).toHaveLength(2);
  });

  it("rejects stale scope replacement and neither audits nor revises a reviewed no-op", async () => {
    const { createOrganisationStore } = await import("../organisation.js");
    const store = createOrganisationStore(connection());
    const first = { orgUnitId: 1, includeDescendants: false };
    const second = { orgUnitId: 2, includeDescendants: true };
    const changed = await store.replaceGrants(4, [second, first], "admin", [], {
      actorEmployeeId: 5,
      revision: 1,
    });
    const after = structuredClone(fixture.rows);
    await expect(
      store.replaceGrants(4, [], "admin", [], { actorEmployeeId: 5, revision: 2 })
    ).rejects.toMatchObject({
      status: 409,
      code: "org_scopes_conflict",
    });
    await expect(
      store.replaceGrants(4, [first, second], "admin", [second, first], {
        actorEmployeeId: 5,
        revision: 2,
      })
    ).resolves.toEqual(changed);
    expect(fixture.rows).toEqual(after);
  });

  it("rejects self, malformed, duplicate, missing and non-admin grants using current locked authority", async () => {
    const { createOrganisationStore } = await import("../organisation.js");
    const store = createOrganisationStore(connection());
    await expect(
      store.replaceGrants(5, [], "admin", [], { actorEmployeeId: 5, revision: 1 })
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      store.replaceGrants(4, [{ orgUnitId: 999, includeDescendants: false }], "admin", [], {
        actorEmployeeId: 5,
        revision: 1,
      })
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      store.replaceGrants(999, [], "admin", [], { actorEmployeeId: 5, revision: 1 })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      store.replaceGrants(
        4,
        [
          { orgUnitId: 1, includeDescendants: true },
          { orgUnitId: 1, includeDescendants: false },
        ],
        "admin",
        [],
        { actorEmployeeId: 5, revision: 1 }
      )
    ).rejects.toMatchObject({ status: 400 });
    await expect(store.grants(4, "chief")).rejects.toMatchObject({ status: 403 });
    await expect(
      store.replaceGrants(4, [], "chief", [], { actorEmployeeId: 5, revision: 1 })
    ).rejects.toMatchObject({ status: 403 });
    await store.adminData("admin"); // an earlier authorised request is not write authority
    fixture.rows.employees![4]!.securityRole = "manager";
    await expect(
      store.replaceGrants(4, [], "admin", [], { actorEmployeeId: 5, revision: 1 })
    ).rejects.toMatchObject({ status: 403 });
    fixture.rows.employees![4]!.securityRole = "admin";
    fixture.rows.employees![4]!.disabled = true;
    await expect(
      store.replaceGrants(4, [], "admin", [], { actorEmployeeId: 5, revision: 1 })
    ).rejects.toMatchObject({ status: 403 });
    expect(fixture.rows.employee_org_scope_grants).toEqual([]);
    expect(fixture.rows.audit_events ?? []).toEqual([]);
  });

  it("rolls back both revoked grants and replacement if the metadata audit fails", async () => {
    const { createOrganisationStore } = await import("../organisation.js");
    const store = createOrganisationStore(connection());
    const original = [{ orgUnitId: 1, includeDescendants: true }];
    await store.replaceGrants(4, original, "admin", [], { actorEmployeeId: 5, revision: 1 });
    const before = structuredClone(fixture.rows);
    fixture.failInsertsInto("audit_events");
    await expect(
      store.replaceGrants(4, [{ orgUnitId: 3, includeDescendants: false }], "admin", original, {
        actorEmployeeId: 5,
        revision: 2,
      })
    ).rejects.toThrow("simulated storage failure");
    expect(fixture.rows).toEqual(before);
  });
  it("rejects a legacy replacement after a reviewed descendant moves, with no grant write", async () => {
    const { createOrganisationStore } = await import("../organisation.js");
    const store = createOrganisationStore(connection());
    const grant = { orgUnitId: 1, includeDescendants: true };
    await store.replaceGrants(4, [grant], "admin", [], { actorEmployeeId: 5, revision: 1 });
    const snapshot = await store.scopeReview(4, "admin");
    expect(snapshot).toEqual({
      employeeId: 4,
      units: fixture.rows.org_units,
      grants: [{ ...grant, employeeId: 4 }],
      authority: { actorEmployeeId: 5, revision: 2 },
    });
    await store.updateUnit(2, { name: "Moved", parentId: null }, "admin");
    const before = structuredClone(fixture.rows);
    await expect(
      store.replaceGrants(4, [grant], "admin", [grant], snapshot.authority)
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      store.replaceGrants(4, [], "admin", [grant], { actorEmployeeId: 4, revision: 3 })
    ).rejects.toMatchObject({ status: 409 });
    expect(fixture.rows).toEqual(before);
    await expect(store.scopeReview(4, "chief")).rejects.toMatchObject({ status: 403 });
  });
});

describe("fresh organisation scope", () => {
  it("handles the agreed 1200-person topology with deep/inactive connectors and a separate root", async () => {
    const { loadOrganisationScope, createOrganisationStore } = await import("../organisation.js");
    const population = Array.from({ length: 1200 }, (_, index) => {
      const id = index + 1;
      return {
        id,
        namecode: id === 1 ? "chief" : null,
        securityRole: id === 1 ? "manager" : null,
        firstName: `Fictional-${id}`,
        lastName: "Staff",
        teamId: null,
        roleId: null,
        orgUnitId: 1,
        disabled: id === 2,
        lineManagerId: id === 1 || id === 1200 ? null : id <= 16 ? id - 1 : 16,
      };
    });
    fixture.rows.employees = population;
    const start = performance.now();
    const scope = await loadOrganisationScope(connection(), "chief");
    expect(scope.employeeIds).toEqual(
      population.filter((person) => person.id !== 1200).map((person) => person.id)
    );
    expect((await createOrganisationStore(connection()).directory("chief")).people).toHaveLength(
      1200
    );
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it("distinguishes direct grants and fails closed with a safe conflict for corrupt hierarchy cycles", async () => {
    const { loadOrganisationScope } = await import("../organisation.js");
    fixture.rows.employee_org_scope_grants!.push({
      employeeId: 4,
      orgUnitId: 1,
      includeDescendants: false,
    });
    expect((await loadOrganisationScope(connection(), "other")).orgUnitIds).toEqual([1]);
    fixture.rows.employee_org_scope_grants![0]!.includeDescendants = true;
    expect((await loadOrganisationScope(connection(), "other")).orgUnitIds).toEqual([1, 2]);
    fixture.rows.org_units![0]!.parentId = 2;
    await expect(loadOrganisationScope(connection(), "other")).rejects.toMatchObject({
      status: 409,
      code: "organisation_hierarchy_invalid",
    });
    fixture.rows.org_units![0]!.parentId = null;
    fixture.rows.employees![0]!.lineManagerId = 3;
    await expect(loadOrganisationScope(connection(), "chief")).rejects.toMatchObject({
      status: 409,
      code: "organisation_hierarchy_invalid",
    });
  });
  it("traverses inactive connecting nodes at arbitrary depth without granting a department by membership", async () => {
    const { loadOrganisationScope } = await import("../organisation.js");
    for (let id = 6; id <= 20; id++)
      fixture.rows.employees!.push({
        id,
        lineManagerId: id === 6 ? 3 : id - 1,
        orgUnitId: 2,
        disabled: false,
      });
    const scope = await loadOrganisationScope(connection(), "chief");
    expect(scope).toEqual({
      actorEmployeeId: 1,
      baseRole: "manager",
      specialistAssignments: [],
      isAdministrator: false,
      employeeIds: [1, 2, 3, ...Array.from({ length: 15 }, (_, i) => i + 6)],
      orgUnitIds: [],
    });
    expect(await loadOrganisationScope(connection(), "other")).toEqual({
      actorEmployeeId: 4,
      baseRole: "recruiter",
      specialistAssignments: [],
      isAdministrator: false,
      employeeIds: [4],
      orgUnitIds: [],
    });
    fixture.rows.employee_org_scope_grants!.push({
      employeeId: 4,
      orgUnitId: 1,
      includeDescendants: true,
    });
    expect((await loadOrganisationScope(connection(), "other")).orgUnitIds).toEqual([1, 2]);
    fixture.rows.employee_org_scope_grants = [];
    expect((await loadOrganisationScope(connection(), "other")).orgUnitIds).toEqual([]);
    expect((await loadOrganisationScope(connection(), "admin")).isAdministrator).toBe(true);
  });

  it("rejects unknown, disabled and roleless actors, including revoked current authority", async () => {
    const { loadOrganisationScope } = await import("../organisation.js");
    await expect(loadOrganisationScope(connection(), "missing")).rejects.toMatchObject({
      status: 403,
    });
    fixture.rows.employees![0]!.disabled = true;
    await expect(loadOrganisationScope(connection(), "chief")).rejects.toMatchObject({
      status: 403,
    });
    fixture.rows.employees![0]!.disabled = false;
    fixture.rows.employees![0]!.securityRole = null;
    await expect(loadOrganisationScope(connection(), "chief")).rejects.toMatchObject({
      status: 403,
    });
  });
});
