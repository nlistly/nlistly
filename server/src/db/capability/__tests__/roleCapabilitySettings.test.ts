import { describe, expect, it, vi } from "vitest";
import { readTeamAnalytics } from "../capabilityAnalytics.js";
import { guardRoleAssignment } from "../capabilityExceptions.js";
import { initialRoleCapabilitySettings, readRoleCapability } from "../roleCapabilitySettings.js";
import { createAdminStore, createCapabilityBenchmarkStore } from "../../settings/admin.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import type { db } from "../../index.js";
vi.mock("../../index.js", () => ({ db: undefined }));

function fixture() {
  return memoryDatabase({
    organisation_control: [{ id: 1, revision: 1 }],
    org_units: [],
    employee_org_scope_grants: [],
    employees: [{ id: 1, namecode: "admin", securityRole: "admin", disabled: false }],
    roles: [{ id: 7, name: "Role", title: "Role", competencyId: 7, payBandId: 7 }],
    role_capability_settings: [
      {
        roleId: 7,
        competencyRequirementRevision: 4,
        analyticsBenchmarkFrameworkVersionId: null,
        analyticsBenchmarkRevision: 9,
        analyticsBenchmarkSettings: [],
      },
    ],
    disciplines: [{ id: 7 }],
    competencies: [
      { id: 7, disciplineId: 7 },
      { id: 8, disciplineId: 7 },
    ],
    capability_assignment_exceptions: [],
    competency_framework_versions: [],
    audit_events: [],
  });
}
describe("role capability storage", () => {
  it("creates default owned settings and rolls the role back if that insert fails", async () => {
    const f = fixture(),
      store = createAdminStore(f.database as unknown as typeof db);
    const input = { name: "New", title: "New", competencyId: 7, payBandId: 7 };
    const created = (await store.createRole(input, "admin")) as { id: number };
    expect(created).toMatchObject(initialRoleCapabilitySettings());
    expect(f.rows.role_capability_settings).toContainEqual(
      expect.objectContaining({ roleId: created.id, ...initialRoleCapabilitySettings() })
    );
    const before = structuredClone(f.rows);
    f.failInsertsInto("role_capability_settings");
    await expect(store.createRole(input, "admin")).rejects.toThrow("simulated storage failure");
    expect(f.rows).toEqual(before);
  });
  it("checks real children before deleting settings, then removes both owned rows atomically", async () => {
    const f = fixture(),
      store = createAdminStore(f.database as unknown as typeof db);
    f.rows.employees!.push({ id: 2, roleId: 7 });
    const before = structuredClone(f.rows);
    await expect(store.removeRole(7, "admin")).rejects.toMatchObject({ code: "lookup_in_use" });
    expect(f.rows).toEqual(before);
    f.rows.employees!.pop();
    expect(await store.removeRole(7, "admin")).toBe(true);
    expect(f.rows.roles).toEqual([]);
    expect(f.rows.role_capability_settings).toEqual([]);
    expect(f.operations.filter((op) => op.kind === "delete").map((op) => op.table)).toEqual([
      "role_capability_settings",
      "roles",
    ]);
    expect(f.rows.audit_events![0]).toMatchObject({
      details: { competencyRequirementRevision: 4, analyticsBenchmarkRevision: 9 },
    });
  });
  it("changes only benchmark revision, retaining requirement bindings and exact JSON", async () => {
    const f = fixture();
    f.rows.competency_framework_versions!.push({
      id: 11,
      competencyId: 7,
      state: "published",
      revision: 1,
      snapshot: { criteria: [{ criterionId: 37 }] },
    });
    const settings = [{ criterionId: 37, critical: false, desiredDepth: null }];
    const result = await createCapabilityBenchmarkStore(
      f.database as unknown as typeof db
    ).updateBenchmark(7, { frameworkVersionId: 11, settings, version: 9 }, "admin");
    expect(result).toMatchObject({ version: 10, settings, state: "configured" });
    expect(f.rows.role_capability_settings![0]).toMatchObject({
      competencyRequirementRevision: 4,
      analyticsBenchmarkRevision: 10,
      analyticsBenchmarkFrameworkVersionId: 11,
      analyticsBenchmarkSettings: settings,
    });
    const locks = f.operations.filter((op) => op.kind === "lock").map((op) => op.table);
    expect(locks.indexOf("role_capability_settings")).toBeGreaterThan(locks.indexOf("roles"));
  });
  it("uses initial defaults for optional raw role reads without writing", async () => {
    const f = fixture();
    f.rows.role_capability_settings = [];
    expect(await readRoleCapability(f.database as unknown as typeof db, 7)).toMatchObject(
      initialRoleCapabilitySettings()
    );
    expect(f.operations.some((op) => op.kind === "insert")).toBe(false);
    await createCapabilityBenchmarkStore(f.database as unknown as typeof db).updateBenchmark(
      7,
      { frameworkVersionId: null, settings: [], version: 1 },
      "admin"
    );
    expect(f.rows.role_capability_settings).toMatchObject([
      { roleId: 7, competencyRequirementRevision: 1, analyticsBenchmarkRevision: 2 },
    ]);
  });
  it.each([4, 3])(
    "keeps legacy approval independent of assignment (exception revision %i)",
    async (requiredCompetencyRevision) => {
      const f = fixture();
      f.rows.capability_assignment_exceptions!.push({
        id: 12,
        employeeId: 2,
        startingRoleId: null,
        startingRoleRevision: 1,
        targetRoleId: 7,
        requiredCompetencyId: 7,
        requiredCompetencyRevision,
        requestedByEmployeeId: 1,
        state: "approved",
        version: 2,
      });
      const subject = { id: 2, roleId: null, roleAssignmentRevision: 1 } as Parameters<
        typeof guardRoleAssignment
      >[1];
      const run = () =>
        f.database.transaction((tx) =>
          guardRoleAssignment(
            tx as unknown as Parameters<typeof guardRoleAssignment>[0],
            subject,
            7,
            "admin"
          )
        );
      await run();
      expect(f.rows.capability_assignment_exceptions![0]).toMatchObject({
        state: "approved",
        version: 2,
      });
      expect(f.rows.audit_events).toEqual([]);
      expect(f.operations.filter((op) => op.kind === "lock").map((op) => op.table)).toEqual([
        "disciplines",
        "competencies",
        "roles",
        "role_capability_settings",
      ]);
    }
  );
  it("retains raw roles as unconfigured analytics cohorts in exactly four queries including historical evidence", async () => {
    const results = [
      [
        {
          roleId: 7,
          name: "Role",
          competencyId: 7,
          benchmarkRevision: null,
          settings: null,
          frameworkId: null,
        },
      ],
      [],
      [],
      [],
    ];
    let queries = 0;
    const query = {
      from: () => query,
      innerJoin: () => query,
      leftJoin: () => query,
      where: () => query,
      orderBy: () => query,
      then: (resolve: (rows: unknown[]) => unknown) => resolve(results[queries++]!),
    };
    const tx = { select: () => query, selectDistinct: () => query };
    const result = await readTeamAnalytics(
      tx as unknown as Parameters<typeof readTeamAnalytics>[0],
      1,
      "2026-01-01",
      [{ id: 1, roleId: 7 }]
    );
    expect(result.roleCohorts).toMatchObject([
      { role: { id: 7 }, state: "not_configured", headcount: 1, benchmarkRevision: 1 },
    ]);
    expect(queries).toBe(4);
  });
  it("keeps independent revisions and the merged API/audit shape on requirement changes", async () => {
    const f = fixture();
    const updated = await createAdminStore(f.database as unknown as typeof db).updateRole(
      7,
      { name: "Renamed", title: "Role", competencyId: 8, payBandId: 7 },
      "admin"
    );
    expect(updated).toMatchObject({
      competencyId: 8,
      competencyRequirementRevision: 5,
      analyticsBenchmarkRevision: 10,
    });
    expect(f.rows.roles![0]).not.toHaveProperty("competencyRequirementRevision");
    expect(f.rows.role_capability_settings![0]).toMatchObject({
      roleId: 7,
      competencyRequirementRevision: 5,
      analyticsBenchmarkRevision: 10,
    });
    expect(f.rows.audit_events![0]).toMatchObject({
      details: {
        before: { competencyRequirementRevision: 4 },
        after: { competencyRequirementRevision: 5 },
      },
    });
  });
});
