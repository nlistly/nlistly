import { describe, expect, it, vi } from "vitest";
import { createAdminStore } from "../admin.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import { withOperationalScope } from "../../scope/operationalScope.js";
import type { db } from "../../index.js";
vi.mock("../../index.js", () => ({ db: undefined }));

const groups = ["role", "team", "location", "status"] as const;
const staleScope = { actorEmployeeId: 1, isAdministrator: true, employeeIds: [1], orgUnitIds: [1] };
function fixture(securityRole: string | null = "admin", disabled = false) {
  return memoryDatabase({
    organisation_control: [{ id: 1, revision: 1, timeZone: "Australia/Adelaide" }],
    org_units: [{ id: 1, name: "Synthetic", parentId: null }],
    employees: [
      {
        id: 1,
        namecode: "lookup-admin",
        securityRole,
        disabled,
        lineManagerId: null,
        orgUnitId: 1,
        roleId: null,
        teamId: null,
        locationId: null,
      },
    ],
    roles: [{ id: 7, name: "Synthetic role" }],
    teams: [{ id: 7, name: "Synthetic team", orgUnitId: 1 }],
    locations: [{ id: 7, name: "Synthetic location" }],
    rar_statuses: [{ id: 7, name: "Synthetic status" }],
    audit_events: [],
    employee_org_scope_grants: [],
  });
}
const denied = [
  {
    label: "unknown account",
    username: "arbitrary-audit-username",
    role: "admin",
    disabled: false,
  },
  { label: "empty account", username: "", role: "admin", disabled: false },
  { label: "padded alias", username: "lookup-admin ", role: "admin", disabled: false },
  { label: "accent-folded alias", username: "lóokup-admin", role: "admin", disabled: false },
  { label: "disabled administrator", username: "lookup-admin", role: "admin", disabled: true },
  ...[null, "user", "recruiter", "manager"].map((role) => ({
    label: `current role ${role}`,
    username: "lookup-admin",
    role,
    disabled: false,
  })),
];

describe("lookup deletion direct-consumer current authority", () => {
  for (const group of groups) {
    it.each(denied)(
      `${group} denies $label despite an authorised request snapshot, without domain locks or writes`,
      async ({ username, role, disabled }) => {
        const f = fixture(role, disabled),
          before = structuredClone(f.rows);
        const store = createAdminStore(f.database as unknown as typeof db);
        const remove =
          group === "role"
            ? store.removeRole
            : group === "team"
              ? store.removeTeam
              : group === "location"
                ? store.removeLocation
                : store.removeStatus;
        await expect(
          withOperationalScope(staleScope, () => remove(7, username))
        ).rejects.toMatchObject({ status: 403 });
        expect(f.rows).toEqual(before);
        expect(
          f.operations.filter((op) => ["delete", "insert", "update"].includes(op.kind))
        ).toEqual([]);
        expect(f.operations.filter((op) => op.kind === "lock").map((op) => op.table)).not.toContain(
          group === "status" ? "rar_statuses" : `${group}s`
        );
      }
    );
    it(`${group} locks authority before lookup rows, accepts case-only identity, retains fresh locked reads and atomic audit`, async () => {
      const f = fixture(),
        transaction = vi.spyOn(f.database, "transaction");
      const store = createAdminStore(f.database as unknown as typeof db);
      const remove =
        group === "role"
          ? store.removeRole
          : group === "team"
            ? store.removeTeam
            : group === "location"
              ? store.removeLocation
              : store.removeStatus;
      expect(await remove(7, "LOOKUP-ADMIN")).toBe(true);
      expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: "read committed",
      });
      const locks = f.operations.filter((op) => op.kind === "lock").map((op) => op.table);
      expect(locks.slice(0, 2)).toEqual(["organisation_control", "employees"]);
      expect(locks.indexOf(group === "status" ? "rar_statuses" : `${group}s`)).toBeGreaterThan(
        locks.indexOf("employees")
      );
      expect(f.rows.audit_events).toMatchObject([
        { entityId: 7, action: "deleted", changedBy: "LOOKUP-ADMIN" },
      ]);
    });
  }
});
