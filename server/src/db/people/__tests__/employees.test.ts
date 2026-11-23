import { describe, expect, it, vi } from "vitest";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import { withOperationalScope } from "../../scope/operationalScope.js";
const state = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
}));
import { createEmployeeStore } from "../employees.js";
function setup(extra: Record<string, Array<Record<string, unknown>>> = {}) {
  const fixture = memoryDatabase({
    organisation_control: [{ id: 1, revision: 1 }],
    org_units: [{ id: 1, name: "SDG", parentId: null }],
    employee_org_scope_grants: [{ employeeId: 41, orgUnitId: 1, includeDescendants: true }],
    employees: [
      {
        id: 7,
        orgUnitId: 1,
        firstName: "Ada",
        lastName: "Employee",
        securityRole: null,
        disabled: false,
      },
      {
        id: 41,
        namecode: "manager",
        firstName: "Scoped",
        lastName: "Manager",
        orgUnitId: 1,
        securityRole: "admin",
        disabled: false,
      },
    ],
    ...extra,
  });
  state.database = fixture.database;
  return fixture;
}
const scoped = <T>(read: () => T) =>
  withOperationalScope(
    { actorEmployeeId: 41, isAdministrator: false, employeeIds: [41], orgUnitIds: [1] },
    read
  );
describe("employee store identity boundary", () => {
  it.each([
    ["rars", "createdByEmployeeId"],
    ["interview_questions", "employeeId"],
    ["interview_review_decisions", "employeeId"],
    ["employee_role_history", "createdByEmployeeId"],
    ["employee_team_history", "createdByEmployeeId"],
    ["employee_team_history", "employeeId"],
    ["employee_role_history", "employeeId"],
    ["employee_availability", "employeeId"],
    ["audit_events", "changedByEmployeeId"],
    ["competency_framework_versions", "createdByEmployeeId"],
    ["capability_criteria", "createdByEmployeeId"],
    ["capability_skill_categories", "createdByEmployeeId"],
    ["capability_skill_items", "createdByEmployeeId"],
    ["capability_employee_skills", "employeeId"],
    ["capability_skill_requests", "employeeId"],
    ["capability_skill_requests", "decidedByEmployeeId"],
    ["email_settings", "updated_by_employee_id"],
  ])("retains employees referenced as authors in %s", async (table, field) => {
    const fixture = setup({ [table]: [{ id: 80, [field]: 7 }] });
    await expect(createEmployeeStore().remove(7, "manager")).rejects.toMatchObject({
      status: 409,
      code: "employee_history_retained",
    });
    expect(fixture.rows.employees).toHaveLength(2);
  });
  it("preserves employees whose applicant notes still reference their authorship", async () => {
    const fixture = setup({
      applicant_notes: [{ id: 81, rarApplicantId: 40, employeeId: 7, body: "Retained" }],
    });
    expect(await createEmployeeStore().remove(7, "manager")).toBe("note_author");
    expect(fixture.rows.employees).toHaveLength(2);
    expect(fixture.rows.applicant_notes).toHaveLength(1);
  });
  it("lists employee records without mixing application categorisation into them", async () => {
    const fixture = setup({ rar_applicants: [{ id: 40, applicantProfileId: 7 }] });
    const records = await scoped(() => createEmployeeStore().list());
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ id: 7, firstName: "Ada", lastName: "Employee" });
    expect(fixture.operations).not.toContainEqual(
      expect.objectContaining({ kind: "select", table: "rar_applicants" })
    );
  });
  it("keeps employee history limited to staff audits and team or role assignments", async () => {
    setup({
      audit_events: [
        {
          entityType: "employee",
          entityId: 7,
          action: "created",
          changedAt: new Date("2026-01-01T00:00:00Z"),
          changedBy: "manager",
          details: { firstName: "Ada" },
        },
      ],
      employee_team_history: [
        {
          employeeId: 7,
          teamId: 1,
          startedAt: new Date("2026-01-02T00:00:00Z"),
          createdByEmployeeId: 41,
        },
      ],
      teams: [{ id: 1, orgUnitId: 1, name: "Platform" }],
      employee_role_history: [
        {
          employeeId: 7,
          roleId: 1,
          startedAt: new Date("2026-01-03T00:00:00Z"),
          createdByEmployeeId: 41,
        },
      ],
      roles: [{ id: 1, name: "Engineer" }],
      rar_applicants: [{ rarReq: "REQ-1", rarApplicantId: 7 }],
    });
    const history = await scoped(() => createEmployeeStore().history(7));
    expect(history?.map((entry) => entry.type)).toEqual([
      "created",
      "team_changed",
      "role_changed",
    ]);
    expect(history?.[0]?.description).toBe("Employee record created.");
    expect(
      history?.slice(1).map((entry) => ({
        changedBy: entry.changedBy,
        changedByEmployeeId: entry.changedByEmployeeId,
      }))
    ).toEqual([
      { changedBy: "Scoped Manager", changedByEmployeeId: 41 },
      { changedBy: "Scoped Manager", changedByEmployeeId: 41 },
    ]);
  });
  it("renders structured theme and department grant audit details without object coercion", async () => {
    const event = {
      entityType: "employee",
      entityId: 7,
      changedAt: new Date("2026-01-01T00:00:00Z"),
      changedBy: "manager",
    };
    setup({
      audit_events: [
        {
          ...event,
          action: "theme_changed",
          details: {
            before: { themeScheme: "corporate", themeMode: "dark" },
            after: { themeScheme: "paper", themeMode: "dark" },
          },
        },
        {
          ...event,
          action: "org_scopes_replaced",
          details: { before: [], after: [{ orgUnitId: 23, includeDescendants: true }] },
        },
      ],
    });
    const history = await scoped(() => createEmployeeStore().history(7));
    expect(history?.map(({ details }) => details)).toEqual([
      ["themeScheme: corporate → paper"],
      ['[] → [{"orgUnitId":23,"includeDescendants":true}]'],
    ]);
  });
  it("refuses to delete an employee explicitly linked to an applicant", async () => {
    const fixture = setup({ applicants: [{ id: 99, employeeId: 7 }] });
    expect(await createEmployeeStore().remove(7, "manager")).toBe("linked_applicant");
    expect(fixture.rows.employees).toHaveLength(2);
  });
  it("preserves panel-member identities when an employee still has interview history", async () => {
    const fixture = setup({
      interview_panel_members: [{ id: 21, employeeId: 7, interviewId: 40 }],
    });
    expect(await createEmployeeStore().remove(7, "manager")).toBe("panel_member");
    expect(fixture.rows.employees).toHaveLength(2);
  });
  it("does not leave a deletion committed without its audit when the audit fails", async () => {
    const fixture = setup();
    fixture.failInsertsInto("audit_events");
    await expect(createEmployeeStore().remove(7, "manager")).rejects.toThrow(
      "simulated storage failure"
    );
    expect(fixture.rows.employees).toHaveLength(2);
  });
  it("deletes unlinked employees independently of unrelated applicant applications", async () => {
    const fixture = setup({ rar_applicants: [{ id: 40, applicantProfileId: 7 }] });
    expect(await createEmployeeStore().remove(7, "manager")).toBe("removed");
    expect(await scoped(() => createEmployeeStore().findById(7))).toBeUndefined();
    expect(fixture.rows.employees).toHaveLength(1);
    expect(fixture.rows.audit_events).toMatchObject([
      {
        entityType: "employee",
        entityId: 7,
        action: "deleted",
        changedBy: "manager",
        details: { id: 7 },
      },
    ]);
  });
  it("returns missing rather than inventing employee history or deleting an applicant", async () => {
    const fixture = setup();
    expect(await scoped(() => createEmployeeStore().history(77))).toBeUndefined();
    expect(await createEmployeeStore().remove(77, "manager")).toBe("not_found");
    expect(fixture.rows.employees).toHaveLength(2);
  });
});
