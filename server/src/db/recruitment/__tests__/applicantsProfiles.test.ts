import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplicantInput } from "@nlistly/shared";
import { withOperationalScope } from "../../scope/operationalScope.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import { createApplicantStore, ApplicantIdentityError } from "../applicants.js";
const state = vi.hoisted(() => ({ database: {} as ReturnType<typeof memoryDatabase>["database"] }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
}));
let fixture: ReturnType<typeof memoryDatabase>;
const read = <T>(action: () => T): T =>
  withOperationalScope(
    { actorEmployeeId: 42, isAdministrator: false, employeeIds: [42], orgUnitIds: [1] },
    action
  );
const input: ApplicantInput = {
  firstName: "Ada",
  lastName: "Applicant",
  currentOrganisation: "Org",
  currentRole: "Engineer",
  education: "Degree",
  defenceClearance: "No/None Stated",
  clearanceHeld: null,
  itarEligible: true,
  defenceExperience: "None",
  suitability: "high",
};
beforeEach(() => {
  fixture = memoryDatabase({
    applicants: [{ id: 11, firstName: "Canonical", lastName: "Identity", employeeId: 42 }],
    employees: [{ id: 42, firstName: "Employee", lastName: "Name", securityRole: "manager" }],
    rar_applicants: [],
    rars: [
      { id: 10, req: "req-10", link: "RAR-10" },
      { id: 20, req: "req-20", link: "RAR-20" },
    ],
    workflow_states: [
      { id: 1, name: "New", section: "entry", sortOrder: 1 },
      { id: 8, name: "Hired", section: "offer", sortOrder: 8 },
    ],
  });
  fixture.rows.organisation_control = [{ id: 1, revision: 1, timeZone: "Australia/Adelaide" }];
  fixture.rows.org_units = [{ id: 1, name: "Synthetic recruitment", parentId: null }];
  fixture.rows.employee_org_scope_grants = [
    { employeeId: 42, orgUnitId: 1, includeDescendants: false },
  ];
  Object.assign(fixture.rows.employees[0]!, {
    namecode: "recruiter",
    disabled: false,
    lineManagerId: null,
    orgUnitId: 1,
  });
  for (const row of [...fixture.rows.rars, ...fixture.rows.applicants]) row.orgUnitId = 1;
  state.database = fixture.database;
});
describe("application/applicant persistence boundary", () => {
  it("creates only a new applicant, even if another identity or employee has the same name", async () => {
    await createApplicantStore().create(
      10,
      { ...input, firstName: "Canonical", lastName: "Identity" },
      "recruiter"
    );
    expect(fixture.rows.applicants).toHaveLength(2);
    expect(fixture.rows.applicants?.[1]).toMatchObject({ id: 12, employeeId: null });
    expect(fixture.rows.rar_applicants?.[0]).toMatchObject({ applicantProfileId: 12, rarId: 10 });
    expect(fixture.rows.employees).toHaveLength(1);
  });
  it("reuses an explicitly selected applicant across RARs without changing their canonical name", async () => {
    const store = createApplicantStore();
    await store.create(10, { ...input, applicantProfileId: 11 }, "recruiter");
    await store.create(20, { ...input, applicantProfileId: 11 }, "recruiter");
    expect(fixture.rows.applicants).toHaveLength(1);
    expect(fixture.rows.applicants?.[0]).toMatchObject({
      firstName: "Canonical",
      lastName: "Identity",
      employeeId: 42,
    });
    const list = await read(() => store.list());
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({
      id: 1,
      applicantProfileId: 11,
      firstName: "Canonical",
      lastName: "Identity",
      rarReq: "req-10",
    });
    expect(await read(() => store.get(1))).toMatchObject({
      applicantProfileId: 11,
      firstName: "Canonical",
    });
    expect(await read(() => store.listByRar(20))).toEqual([
      expect.objectContaining({ id: 2, applicantProfileId: 11, rarId: 20 }),
    ]);
    await expect(
      store.create(10, { ...input, applicantProfileId: 11 }, "recruiter")
    ).rejects.toMatchObject({ status: 409 });
    expect(fixture.rows.rar_applicants).toHaveLength(2);
  });
  it("rejects missing or unsafe explicit identities without partial writes", async () => {
    const store = createApplicantStore();
    await expect(
      store.create(10, { ...input, applicantProfileId: 999 }, "recruiter")
    ).rejects.toBeInstanceOf(ApplicantIdentityError);
    for (const applicantProfileId of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
      await expect(
        store.create(10, { ...input, applicantProfileId }, "recruiter")
      ).rejects.toMatchObject({ status: 400 });
    expect(fixture.rows.rar_applicants).toEqual([]);
    expect(fixture.rows.applicants).toHaveLength(1);
  });
  it("changes only applicant names and application screening, never relinks to an injected applicant ID or edits staff", async () => {
    const store = createApplicantStore();
    await store.create(10, { ...input, applicantProfileId: 11 }, "recruiter");
    const beforeEmployee = structuredClone(fixture.rows.employees);
    await store.update(
      1,
      { ...input, firstName: "Renamed", applicantProfileId: 999 } as ApplicantInput,
      "recruiter"
    );
    expect(fixture.rows.applicants?.[0]).toMatchObject({ firstName: "Renamed", employeeId: 42 });
    expect(fixture.rows.rar_applicants?.[0]).toMatchObject({ applicantProfileId: 11 });
    expect(fixture.rows.employees).toEqual(beforeEmployee);
  });
  it("keeps identity/history when an application is removed or moved to Hired", async () => {
    const store = createApplicantStore();
    await store.create(10, input, "recruiter");
    // Retained legacy Hired status is not employment or an offer-event history.
    fixture.rows.rar_applicants[0]!.workflowStateId = 8;
    expect(fixture.rows.applicants?.[1]?.employeeId).toBeNull();
    expect(fixture.rows.employees).toHaveLength(1);
    await expect(store.remove(1, "recruiter")).rejects.toMatchObject({
      code: "application_not_in_entry",
    });
    await store.changeWorkflowState(1, 1, "recruiter");
    const history = structuredClone(fixture.rows.audit_events);
    expect(await store.remove(1, "recruiter")).toBe(true);
    expect(fixture.rows.audit_events?.slice(0, history?.length)).toEqual(history);
    expect(fixture.rows.applicants).toHaveLength(2);
  });
  it("rolls back a newly-created applicant if application storage fails", async () => {
    fixture.failInsertsInto("rar_applicants");
    await expect(createApplicantStore().create(10, input, "recruiter")).rejects.toThrow(
      "simulated storage failure"
    );
    expect(fixture.rows.applicants).toHaveLength(1);
  });
  it("rolls back an applicant rename when saving application screening fails", async () => {
    const store = createApplicantStore();
    await store.create(10, { ...input, applicantProfileId: 11 }, "recruiter");
    fixture.failInsertsInto("rar_applicants");
    await expect(store.update(1, { ...input, firstName: "Partial" }, "recruiter")).rejects.toThrow(
      "simulated storage failure"
    );
    expect(fixture.rows.applicants?.[0]?.firstName).toBe("Canonical");
    expect(fixture.rows.employees?.[0]?.firstName).toBe("Employee");
  });
});
