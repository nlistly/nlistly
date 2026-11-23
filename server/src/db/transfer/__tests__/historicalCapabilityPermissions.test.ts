import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Permission } from "@nlistly/shared";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import { createHistoricalCapabilityStore } from "../historicalCapability.js";
import { DEFAULT_HISTORICAL_COLUMNS } from "../../../features/transfer/historicalWorkbook.js";
const policy = vi.hoisted(() => ({ denied: new Set<string>() }));
vi.mock("@nlistly/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nlistly/shared")>();
  return {
    ...actual,
    hasPermission: (role: Parameters<typeof actual.hasPermission>[0], permission: Permission) =>
      !policy.denied.has(permission) && actual.hasPermission(role, permission),
  };
});
vi.mock("../../index.js", () => ({ db: undefined }));
let f: ReturnType<typeof memoryDatabase>;
const store = () =>
  createHistoricalCapabilityStore(
    f.database as unknown as Parameters<typeof createHistoricalCapabilityStore>[0]
  );
const profile = {
  id: null,
  disciplineId: 1,
  name: "Owned mapping",
  mapping: { columns: DEFAULT_HISTORICAL_COLUMNS, criteria: {}, levels: {}, excludedCodes: [] },
};
beforeEach(() => {
  policy.denied.clear();
  f = memoryDatabase({
    employees: [
      { id: 11, namecode: "admin", securityRole: "admin", disabled: false },
      { id: 12, namecode: "lead", securityRole: "user", disabled: false },
      { id: 13, namecode: "reader", securityRole: "user", disabled: false },
    ],
    disciplines: [
      { id: 1, name: "Lead scope", leadEmployeeId: 12 },
      { id: 2, name: "Other scope", leadEmployeeId: null },
    ],
  });
});
describe("historical import authority is separate from settings and evidence readership", () => {
  it("does not substitute settings authority for the historical import grant", async () => {
    policy.denied.add("import:historical-assessments");
    expect(await store().context("admin")).toEqual({
      canImport: false,
      disciplines: [],
      frameworks: [],
      criteria: [],
      profiles: [],
    });
    await expect(store().saveProfile(profile, "admin")).rejects.toMatchObject({
      status: 403,
      code: "historical_import_denied",
    });
    expect(f.rows.audit_events ?? []).toEqual([]);
  });
  it("preserves current discipline-lead authority only within the appointed discipline", async () => {
    policy.denied.add("import:historical-assessments");
    expect(await store().context("lead")).toMatchObject({
      canImport: true,
      disciplines: [{ id: 1 }],
    });
    await expect(
      store().saveProfile({ ...profile, disciplineId: 2 }, "lead")
    ).rejects.toMatchObject({ status: 403 });
    expect(await store().saveProfile(profile, "lead")).toEqual({ saved: true });
    f.rows.disciplines[0]!.leadEmployeeId = 13;
    expect(await store().context("lead")).toMatchObject({ canImport: false });
    await expect(store().saveProfile(profile, "lead")).rejects.toMatchObject({ status: 403 });
  });
  it.each(["reader", "lead"])(
    "does not turn %s capability readership into import authority",
    async (username) => {
      if (username === "lead") f.rows.employees[1]!.disabled = true;
      if (username === "lead")
        await expect(store().context(username)).rejects.toMatchObject({ status: 403 });
      else
        expect(await store().context(username)).toMatchObject({
          canImport: false,
          disciplines: [],
        });
      await expect(store().saveProfile(profile, username)).rejects.toMatchObject({ status: 403 });
      expect(f.rows.audit_events ?? []).toEqual([]);
    }
  );
  it("uses historical-import permission for administrator context and mapping writes, not settings", async () => {
    policy.denied.add("manage:settings");
    expect(await store().context("admin")).toMatchObject({
      canImport: true,
      disciplines: [{ id: 1 }, { id: 2 }],
    });
    expect(await store().saveProfile(profile, "admin")).toEqual({ saved: true });
    expect(f.rows.audit_events).toContainEqual(
      expect.objectContaining({ action: "mapping_saved", changedByEmployeeId: 11 })
    );
  });
});
