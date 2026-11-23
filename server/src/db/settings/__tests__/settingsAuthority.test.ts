import { describe, expect, it, vi } from "vitest";
import { createAdminStore, createCapabilityBenchmarkStore, type AdminStore } from "../admin.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import { withOperationalScope } from "../../scope/operationalScope.js";
import type { db } from "../../index.js";
vi.mock("../../index.js", () => ({ db: undefined }));

const staleScope = { actorEmployeeId: 1, isAdministrator: true, employeeIds: [1], orgUnitIds: [1] };
function fixture(securityRole: string | null = "admin", disabled = false) {
  return memoryDatabase({
    organisation_control: [{ id: 1, revision: 1, timeZone: "Australia/Adelaide" }],
    org_units: [{ id: 1, name: "Synthetic", parentId: null }],
    employee_org_scope_grants: [],
    employees: [
      {
        id: 1,
        namecode: "settings-admin",
        securityRole,
        disabled,
        lineManagerId: null,
        orgUnitId: 1,
        roleId: null,
        teamId: null,
        locationId: null,
      },
    ],
    roles: [7, 8].map((id) => ({
      id,
      name: `Synthetic role ${id}`,
      title: "Synthetic",
      competencyId: 7,
      payBandId: 7,
    })),
    role_capability_settings: [7, 8].map((roleId) => ({
      roleId,
      competencyRequirementRevision: 1,
      analyticsBenchmarkRevision: 1,
      analyticsBenchmarkSettings: [],
      analyticsBenchmarkFrameworkVersionId: null,
    })),
    disciplines: [{ id: 7, name: "Synthetic discipline" }],
    competencies: [{ id: 7, name: "Synthetic competency", disciplineId: 7 }],
    pay_bands: [{ id: 7, name: "Synthetic band" }],
    locations: [
      { id: 7, name: "Synthetic location", timeZone: "UTC", opensAt: "09:00", closesAt: "17:00" },
    ],
    rooms: [{ id: 7, name: "Synthetic room", locationId: 7 }],
    interview_types: [{ id: 7, name: "technical", durationMinutes: 60 }],
    interview_panel_requirements: [{ id: 7, interviewTypeId: 7, roleId: 7, minCount: 1 }],
    rar_statuses: [{ id: 7, name: "Synthetic status", sortOrder: 1, stage: "start" }],
    audit_events: [],
    interviews: [],
    capability_assignment_exceptions: [],
  });
}
const denied = [
  { label: "unknown account", username: "arbitrary-audit-name", role: "admin", disabled: false },
  { label: "empty account", username: "", role: "admin", disabled: false },
  { label: "padded alias", username: "settings-admin ", role: "admin", disabled: false },
  { label: "accent alias", username: "séttings-admin", role: "admin", disabled: false },
  { label: "disabled admin", username: "settings-admin", role: "admin", disabled: true },
  ...[null, "user", "recruiter", "manager"].map((role) => ({
    label: `role ${role}`,
    username: "settings-admin",
    role,
    disabled: false,
  })),
];
type Command = {
  name: string;
  run: (store: AdminStore, username: string) => Promise<unknown>;
  action: string;
};
const role = { name: "Synthetic new role", title: "Synthetic new", competencyId: 7, payBandId: 7 };
const commands: Command[] = [
  { name: "createRole", run: (s, u) => s.createRole(role, u), action: "created" },
  {
    name: "createLocation",
    run: (s, u) => s.createLocation({ name: "Synthetic new location" }, u),
    action: "created",
  },
  {
    name: "updateLocation",
    run: (s, u) => s.updateLocation(7, { name: "Synthetic renamed" }, u),
    action: "updated",
  },
  {
    name: "setLocationHours",
    run: (s, u) =>
      s.setLocationHours(
        7,
        { timeZone: "Australia/Adelaide", opensAt: "08:00", closesAt: "18:00" },
        u
      ),
    action: "hours_changed",
  },
  {
    name: "setInterviewTypeDuration",
    run: (s, u) => s.setInterviewTypeDuration(7, 90, u),
    action: "duration_changed",
  },
  {
    name: "createRoom",
    run: (s, u) => s.createRoom(7, { name: "Synthetic new room" }, u),
    action: "created",
  },
  {
    name: "updateRoom",
    run: (s, u) => s.updateRoom(7, { name: "Synthetic renamed" }, u),
    action: "updated",
  },
  { name: "removeRoom", run: (s, u) => s.removeRoom(7, u), action: "deleted" },
  {
    name: "createPanelRequirement",
    run: (s, u) => s.createPanelRequirement(7, { roleId: 8, minCount: 2 }, u),
    action: "created",
  },
  {
    name: "updatePanelRequirement",
    run: (s, u) => s.updatePanelRequirement(7, { roleId: 7, minCount: 2 }, u),
    action: "updated",
  },
  {
    name: "removePanelRequirement",
    run: (s, u) => s.removePanelRequirement(7, u),
    action: "deleted",
  },
  {
    name: "createStatus",
    run: (s, u) => s.createStatus({ name: "Synthetic new status", sortOrder: 2, stage: "end" }, u),
    action: "created",
  },
  {
    name: "updateStatus",
    run: (s, u) => s.updateStatus(7, { name: "Synthetic renamed", sortOrder: 3, stage: "end" }, u),
    action: "updated",
  },
];
const classificationCommands: Command[] = [
  {
    name: "createPayBand",
    run: (s, u) => s.createPayBand({ name: "Synthetic new band" }, u),
    action: "created",
  },
  {
    name: "updatePayBand",
    run: (s, u) => s.updatePayBand(7, { name: "Synthetic renamed" }, u),
    action: "updated",
  },
  { name: "removePayBand", run: (s, u) => s.removePayBand(7, u), action: "deleted" },
  {
    name: "createDiscipline",
    run: (s, u) => s.createDiscipline({ name: "Synthetic new discipline" }, u),
    action: "created",
  },
  {
    name: "updateDiscipline",
    run: (s, u) => s.updateDiscipline(7, { name: "Synthetic renamed" }, u),
    action: "updated",
  },
  { name: "removeDiscipline", run: (s, u) => s.removeDiscipline(7, u), action: "deleted" },
  {
    name: "createCompetency",
    run: (s, u) => s.createCompetency({ name: "Synthetic new competency", disciplineId: 7 }, u),
    action: "created",
  },
  {
    name: "updateCompetency",
    run: (s, u) => s.updateCompetency(7, { name: "Synthetic renamed", disciplineId: 7 }, u),
    action: "updated",
  },
  { name: "removeCompetency", run: (s, u) => s.removeCompetency(7, u), action: "deleted" },
];
describe("classification commands through the actual AdminStore facade", () => {
  for (const command of classificationCommands) {
    it.each(denied)(
      `${command.name} denies $label before even a duplicate, dependency or no-op result`,
      async ({ username, role, disabled }) => {
        const f = fixture(role, disabled),
          before = structuredClone(f.rows);
        await expect(
          withOperationalScope(staleScope, () =>
            command.run(createAdminStore(f.database as unknown as typeof db), username)
          )
        ).rejects.toMatchObject({ status: 403 });
        expect(f.rows).toEqual(before);
        expect(
          f.operations.filter((op) => ["update", "insert", "delete"].includes(op.kind))
        ).toEqual([]);
      }
    );
  }
});

const guardedRoleCommands: Command[] = [
  { name: "updateRole", run: (s, u) => s.updateRole(7, role, u), action: "updated" },
];
const benchmarkInput = { frameworkVersionId: null, settings: [], version: 1 };

describe("role requirement and benchmark authority prefix", () => {
  for (const command of guardedRoleCommands) {
    it.each(denied)(
      `${command.name} rejects $label before any domain work`,
      async ({ username, role, disabled }) => {
        const f = fixture(role, disabled),
          before = structuredClone(f.rows);
        await expect(
          withOperationalScope(staleScope, () =>
            command.run(createAdminStore(f.database as unknown as typeof db), username)
          )
        ).rejects.toMatchObject({ status: 403 });
        expect(f.rows).toEqual(before);
      }
    );
    it(`${command.name} takes serial authority before its existing requirement locks`, async () => {
      const f = fixture();
      await command.run(createAdminStore(f.database as unknown as typeof db), "settings-admin");
      expect(
        f.operations
          .filter((op) => op.kind === "lock")
          .map((op) => op.table)
          .slice(0, 2)
      ).toEqual(["organisation_control", "employees"]);
      expect(f.rows.audit_events).toMatchObject([{ action: command.action }]);
    });
  }
  it.each(denied)(
    "benchmark rejects $label despite cached admin scope",
    async ({ username, role, disabled }) => {
      const f = fixture(role, disabled),
        before = structuredClone(f.rows);
      await expect(
        withOperationalScope(staleScope, () =>
          createCapabilityBenchmarkStore(f.database as unknown as typeof db).updateBenchmark(
            7,
            benchmarkInput,
            username
          )
        )
      ).rejects.toMatchObject({ status: 403 });
      expect(f.rows).toEqual(before);
    }
  );
  it("benchmark locks serial authority before retained discipline/competency/role locks", async () => {
    const f = fixture();
    await createCapabilityBenchmarkStore(f.database as unknown as typeof db).updateBenchmark(
      7,
      benchmarkInput,
      "settings-admin"
    );
    expect(
      f.operations
        .filter((op) => op.kind === "lock")
        .map((op) => op.table)
        .slice(0, 2)
    ).toEqual(["organisation_control", "employees"]);
    expect(f.rows.audit_events).toMatchObject([{ action: "analytics_benchmark_updated" }]);
  });
});

describe("global settings direct-consumer authority", () => {
  for (const command of commands) {
    it.each(denied)(
      `${command.name} denies $label, not accepting a fake audit identity or previous administrator scope`,
      async ({ username, role, disabled }) => {
        const f = fixture(role, disabled),
          before = structuredClone(f.rows);
        await expect(
          withOperationalScope(staleScope, () =>
            command.run(createAdminStore(f.database as unknown as typeof db), username)
          )
        ).rejects.toMatchObject({ status: 403 });
        expect(f.rows).toEqual(before);
        expect(
          f.operations.filter((op) => ["update", "insert", "delete"].includes(op.kind))
        ).toEqual([]);
        expect(
          f.operations
            .filter((op) => op.kind === "lock")
            .every((op) =>
              [
                "organisation_control",
                "employees",
                "org_units",
                "employee_org_scope_grants",
              ].includes(op.table)
            )
        ).toBe(true);
      }
    );
    it(`${command.name} accepts only case differences, locks fresh authority and commits its audit`, async () => {
      const f = fixture();
      await command.run(createAdminStore(f.database as unknown as typeof db), "SETTINGS-ADMIN");
      expect(
        f.operations
          .filter((op) => op.kind === "lock")
          .map((op) => op.table)
          .slice(0, 2)
      ).toEqual(["organisation_control", "employees"]);
      expect(f.rows.audit_events).toMatchObject([
        { action: command.action, changedBy: "SETTINGS-ADMIN" },
      ]);
    });
    it(`${command.name} rolls back business rows on the exact audit storage failure`, async () => {
      const f = fixture(),
        before = structuredClone(f.rows);
      f.failInsertsInto("audit_events");
      await expect(
        command.run(createAdminStore(f.database as unknown as typeof db), "settings-admin")
      ).rejects.toThrow("simulated storage failure");
      expect(f.rows).toEqual(before);
    });
  }
});
