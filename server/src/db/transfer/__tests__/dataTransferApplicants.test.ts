import { beforeEach, describe, expect, it, vi } from "vitest";
import { withOperationalScope } from "../../scope/operationalScope.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import { createDataTransferStore } from "../dataTransfer.js";
const state = vi.hoisted(() => ({ database: {} as ReturnType<typeof memoryDatabase>["database"] }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
}));
let fixture: ReturnType<typeof memoryDatabase>;
const options = {
  ownership: { orgUnitId: 1, hiringManagerEmployeeId: 11, recruiterEmployeeIds: [11] },
};
const csv = "Requisition ID,Role,Location,Candidate Name\nREQ-1,Engineer,Adelaide,Ada Applicant";
beforeEach(() => {
  fixture = memoryDatabase({
    roles: [{ id: 5, name: "Engineer", title: "Software Engineer" }],
    locations: [{ id: 4, name: "Adelaide" }],
    rar_statuses: [{ id: 1, name: "Planned", sortOrder: 1, stage: "start" }],
    workflow_states: [{ id: 1, name: "New", sortOrder: 1, section: "entry" }],
    employees: [{ id: 11, firstName: "Ada", lastName: "Applicant", securityRole: "manager" }],
    applicants: [{ id: 11, firstName: "Ada", lastName: "Applicant", employeeId: null }],
    rars: [],
    rar_applicants: [],
  });
  fixture.rows.organisation_control = [{ id: 1, revision: 1, timeZone: "Australia/Adelaide" }];
  fixture.rows.org_units = [{ id: 1, name: "Synthetic recruitment", parentId: null }];
  fixture.rows.employee_org_scope_grants = [
    { employeeId: 11, orgUnitId: 1, includeDescendants: false },
  ];
  fixture.rows.rar_recruiters = [];

  Object.assign(fixture.rows.employees[0]!, { orgUnitId: 1, lineManagerId: null });
  state.database = fixture.database;
  fixture.rows.workday_import_control = [{ id: 1 }];
  Object.assign(fixture.rows.employees[0]!, { namecode: "recruiter", disabled: false });
});
describe("Workday applicant identity persistence", () => {
  it("creates only applicant/application identities, never merges names or grants employment/access", async () => {
    const store = createDataTransferStore();
    const beforeEmployees = structuredClone(fixture.rows.employees);
    const preview = await withOperationalScope(
      { actorEmployeeId: 11, isAdministrator: false, employeeIds: [11], orgUnitIds: [1] },
      () => store.previewWorkday(csv, options)
    );
    expect(preview).toMatchObject({ newApplicants: 1, newRequisitions: 1, issues: [] });
    expect(fixture.operations.some((o) => o.kind === "insert")).toBe(false);
    expect(await store.importWorkday(csv, "recruiter", options)).toMatchObject({
      status: "imported",
      summary: { newApplicants: 1 },
    });
    expect(fixture.rows.employees).toEqual(beforeEmployees);
    expect(fixture.rows.applicants).toEqual([
      { id: 11, firstName: "Ada", lastName: "Applicant", employeeId: null },
      { id: 12, firstName: "Ada", lastName: "Applicant", employeeId: null },
    ]);
    expect(fixture.rows.rar_applicants).toEqual([
      expect.objectContaining({ applicantProfileId: 12, rarId: 1 }),
    ]);
    expect(fixture.rows.audit_events).toContainEqual(
      expect.objectContaining({
        entityType: "applicant",
        entityId: 12,
        action: "created",
        changedBy: "recruiter",
      })
    );
    expect(await store.importWorkday(csv, "recruiter", options)).toMatchObject({
      status: "imported",
      summary: { newApplicants: 0, existingApplicants: 1, newRequisitions: 0 },
    });
    expect(fixture.rows.applicants).toHaveLength(2);
    expect(fixture.rows.rar_applicants).toHaveLength(1);
  });
  it("persists distinct punctuation/Unicode REQs with their own applications and reimports without duplicates", async () => {
    const references = ["REQ-1", "REQ1", "申請-一", "申請-二"];
    const report = `Requisition ID,Role,Location,Candidate First Name,Candidate Last Name\n${references.map((req, index) => `${req},Engineer,Adelaide,Applicant${index},Integrity`).join("\n")}`;
    const store = createDataTransferStore();
    const employees = structuredClone(fixture.rows.employees);
    expect(await store.importWorkday(report, "recruiter", options)).toMatchObject({
      status: "imported",
      summary: { newRequisitions: 4, newApplicants: 4 },
    });
    expect(fixture.rows.rars.map((rar) => rar.req)).toEqual(
      references.map((req) => req.toLowerCase())
    );
    for (const [index, req] of references.entries()) {
      const rar = fixture.rows.rars.find((row) => row.req === req.toLowerCase())!;
      const application = fixture.rows.rar_applicants.find((row) => row.rarId === rar.id)!;
      expect(
        fixture.rows.applicants.find((row) => row.id === application.applicantProfileId)
      ).toMatchObject({ firstName: `Applicant${index}`, lastName: "Integrity", employeeId: null });
    }
    const importedRows = structuredClone(fixture.rows);
    expect(await store.importWorkday(report, "recruiter", options)).toMatchObject({
      status: "imported",
      summary: {
        newRequisitions: 0,
        newApplicants: 0,
        existingRequisitions: 4,
        existingApplicants: 4,
      },
    });
    expect(fixture.rows).toEqual(importedRows);
    expect(fixture.rows.employees).toEqual(employees);
    expect(
      await store.importWorkday(report.replaceAll("Applicant", "Second"), "recruiter", options)
    ).toMatchObject({ status: "imported", summary: { newRequisitions: 0, newApplicants: 4 } });
    for (const [index, req] of references.entries()) {
      const rar = fixture.rows.rars.find((row) => row.req === req.toLowerCase())!;
      const profiles = fixture.rows.rar_applicants
        .filter((row) => row.rarId === rar.id)
        .map(
          (application) =>
            fixture.rows.applicants.find((profile) => profile.id === application.applicantProfileId)
              ?.firstName
        );
      expect(profiles).toEqual([`Applicant${index}`, `Second${index}`]);
    }
  });
  it("reimports pipe-containing name tuples without conflating distinct applicants", async () => {
    const report =
      "Requisition ID,Role,Location,Candidate First Name,Candidate Last Name\nREQ-1,Engineer,Adelaide,Alex|van,Morgan\nREQ-1,Engineer,Adelaide,Alex,van|Morgan";
    const store = createDataTransferStore();
    expect(await store.importWorkday(report, "recruiter", options)).toMatchObject({
      status: "imported",
      summary: { newRequisitions: 1, newApplicants: 2 },
    });
    expect(await store.importWorkday(report, "recruiter", options)).toMatchObject({
      status: "imported",
      summary: { newRequisitions: 0, newApplicants: 0, existingApplicants: 2 },
    });
    expect(fixture.rows.rar_applicants).toHaveLength(2);
    expect(
      fixture.rows.applicants.slice(1).map((profile) => [profile.firstName, profile.lastName])
    ).toEqual([
      ["Alex|van", "Morgan"],
      ["Alex", "van|Morgan"],
    ]);
  });
  it("does not write when a lookup is invalid", async () => {
    const result = await createDataTransferStore().importWorkday(
      csv.replace("Engineer,Adelaide", "Unknown,Adelaide"),
      "recruiter",
      options
    );
    expect(result.status).toBe("invalid");
    expect(fixture.operations.some((o) => o.kind === "insert")).toBe(false);
  });
  it("rolls back applicant and requisition rows if application storage fails", async () => {
    fixture.failInsertsInto("rar_applicants");
    await expect(
      createDataTransferStore().importWorkday(csv, "recruiter", options)
    ).rejects.toThrow("simulated storage failure");
    expect(fixture.rows.rars).toEqual([]);
    expect(fixture.rows.applicants).toHaveLength(1);
    expect(fixture.rows.employees).toHaveLength(1);
  });
});
