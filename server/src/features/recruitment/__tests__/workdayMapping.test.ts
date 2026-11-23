import { describe, expect, it } from "vitest";
import {
  inspectWorkdayCsv,
  planWorkdayImport,
  validateWorkdayOptions,
  type WorkdayImportContext,
} from "../workdayImport.js";
const ownership = { orgUnitId: 1, hiringManagerEmployeeId: 42, recruiterEmployeeIds: [43] };
const context: WorkdayImportContext = {
  options: {
    roles: [{ id: 4, name: "Engineer", title: "Software Engineer" }],
    locations: [{ id: 7, name: "Adelaide" }],
    statuses: [{ id: 1, name: "Planned", sortOrder: 1, stage: "start" }],
  },
  workflow: { states: [{ id: 1, name: "New", sortOrder: 1, section: "entry" }] },
  existingRars: [],
  existingApplicants: [],
};

describe("guided Workday column mapping", () => {
  it("inspects arbitrary/duplicate headers and samples without losing their source column indexes", () => {
    const csv = "Export Key,Title,Title,Extra\n001,Engineer,Adelaide,ignored";
    expect(inspectWorkdayCsv(csv)).toMatchObject({
      rowCount: 1,
      columns: [
        { index: 0, label: "Export Key", samples: ["001"] },
        { index: 1, label: "Title", samples: ["Engineer"] },
        { index: 2, label: "Title", samples: ["Adelaide"] },
        { index: 3, label: "Extra", samples: ["ignored"] },
      ],
    });
    const plan = planWorkdayImport(csv, context, {
      ownership,
      mapping: { req: 0, role: 1, location: 2 },
    });
    expect(plan.preview.issues).toEqual([]);
    expect(plan.requisitions[0]?.input).toMatchObject({ req: "001", roleId: 4, locationId: 7 });
  });
  it.each([3, 4, 5])(
    "keeps %i alias headers unmapped until a source column is explicitly selected",
    (count) => {
      const headers = [
        "Requisition ID",
        "REQ",
        "Job Requisition ID",
        "Req ID",
        "Requisition Number",
      ].slice(0, count);
      const csv = `${headers.join(",")},Role,Location\n${headers.map((_, index) => `REQ-${index + 1}`).join(",")},Engineer,Adelaide`;
      const inspection = inspectWorkdayCsv(csv);
      expect(inspection.mapping.req).toBeNull();
      expect(inspection.warnings).not.toEqual([]);
      expect(
        planWorkdayImport(csv, context, { ownership, mapping: inspection.mapping }).preview.issues
      ).toContainEqual(
        expect.objectContaining({ row: 1, message: expect.stringContaining("Requisition ID") })
      );
      const explicit = planWorkdayImport(csv, context, {
        ownership,
        mapping: { ...inspection.mapping, req: 1 },
      });
      expect(explicit.preview.issues).toEqual([]);
      expect(explicit.requisitions[0]?.input.req).toBe("req-2");
      expect(planWorkdayImport(csv, context, { ownership }).preview.issues).toContainEqual(
        expect.objectContaining({ row: 1, message: expect.stringContaining("duplicates") })
      );
    }
  );
  it("fills missing new-requisition values using explicit defaults, never overrides a nonempty source cell", () => {
    const options = {
      mapping: { req: 0, role: 1 },
      defaults: { role: "Engineer", location: "Adelaide", quantity: "2" },
    } as const;
    const plan = planWorkdayImport("Key,Job\nREQ-1,", context, { ...options, ownership });
    expect(plan.preview.issues).toEqual([]);
    expect(plan.requisitions[0]?.input).toMatchObject({ roleId: 4, locationId: 7, quantity: 2 });
    expect(
      planWorkdayImport("Key,Job\nREQ-1,Unknown job", context, { ...options, ownership }).preview
        .issues[0]?.message
    ).toContain("Unknown job");
  });
  it("keeps every selected row atomic, with explicit exclusions visible in the preview", () => {
    const csv =
      "Key,Job,Office,Given,Family\nREQ-1,Engineer,Adelaide,Alex,Morgan\nREQ-2,Unknown,Nowhere,Sam,Smith";
    const mapping = { req: 0, role: 1, location: 2, firstName: 3, lastName: 4 } as const;
    const all = planWorkdayImport(csv, context, { ownership, mapping });
    expect(all.preview.issues).not.toEqual([]);
    const selected = planWorkdayImport(csv, context, { ownership, mapping, excludedRows: [3] });
    expect(selected.preview).toMatchObject({
      newRequisitions: 1,
      newApplicants: 1,
      issues: [],
      rows: { total: 2, included: 1, excluded: 1 },
    });
    expect(selected.preview.rowResults).toContainEqual(
      expect.objectContaining({ row: 3, excluded: true })
    );
    expect(
      planWorkdayImport(csv, context, { ownership, mapping, excludedRows: [2, 3] }).preview
        .issues[0]?.message
    ).toContain("Select at least one");
  });
  it("reuses the unchanged existing requisition when only its ID and applicant names are available", () => {
    const existing = {
      ...context,
      existingRars: [
        {
          id: 9,
          req: "REQ-1",
          input: {
            link: "RAR-1",
            req: "REQ-1",
            roleId: 4,
            locationId: 7,
            quantity: 2,
            statusId: 1,
            why: null,
            notes: null,
          },
        },
      ],
    };
    const plan = planWorkdayImport("Ref,Given,Family\nREQ-1,Alex,Morgan", existing, {
      ownership,
      mapping: { req: 0, firstName: 1, lastName: 2 },
    });
    expect(plan.preview).toMatchObject({
      issues: [],
      newRequisitions: 0,
      newApplicants: 1,
      existingRequisitions: 1,
    });
  });
  it.each([
    ["link", "https://example.invalid/first", "https://example.invalid/second"],
    ["why", "Team growth", "Replacement"],
    ["notes", "First note", "Different note"],
  ] as const)(
    "reports repeated %s conflicts in the guided row ledger and honours explicit exclusions",
    (field, first, second) => {
      const csv = `Ref,Detail,Given,Family\nREQ-1,${first},Alex,Morgan\nREQ-1,${second},Sam,Smith`;
      const options = {
        mapping: { req: 0, [field]: 1, firstName: 2, lastName: 3 },
        defaults: { role: "Engineer", location: "Adelaide" },
      };
      const invalid = planWorkdayImport(csv, context, { ...options, ownership });
      expect(invalid.preview.issues).toContainEqual(
        expect.objectContaining({ row: 3, message: expect.stringContaining("conflicts") })
      );
      expect(invalid.preview.rowResults?.[1]?.issues).toEqual(
        invalid.preview.issues.filter((issue) => issue.row === 3).map((issue) => issue.message)
      );
      const selected = planWorkdayImport(csv, context, {
        ownership,
        ...options,
        excludedRows: [3],
      });
      expect(selected.preview).toMatchObject({
        newRequisitions: 1,
        newApplicants: 1,
        issues: [],
        rows: { total: 2, included: 1, excluded: 1 },
      });
      expect(selected.preview.rowResults?.[1]).toMatchObject({
        row: 3,
        excluded: true,
        issues: [],
      });
    }
  );
  it("refuses duplicate applicant payload conflicts after applying explicit defaults", () => {
    const csv = "Ref,Given,Family,Employer\nREQ-1,Alex,Morgan,\nREQ-1, alex ,MORGAN,Other employer";
    const options = {
      mapping: { req: 0, firstName: 1, lastName: 2, organisation: 3 },
      defaults: { role: "Engineer", location: "Adelaide", organisation: "Acme" },
    };
    expect(
      planWorkdayImport(csv, context, { ...options, ownership }).preview.issues
    ).toContainEqual(
      expect.objectContaining({ row: 3, message: expect.stringContaining("conflict with row 2") })
    );
    expect(
      planWorkdayImport(csv, context, { ownership, ...options, excludedRows: [3] }).preview
    ).toMatchObject({ issues: [], newApplicants: 1 });
    const matching = planWorkdayImport(csv.replace("Other employer", "Acme"), context, {
      ...options,
      ownership,
    });
    expect(matching.preview).toMatchObject({ issues: [], applicants: 1, newApplicants: 1 });
  });
  it.each(["rarStatus", "workflowState"] as const)(
    "refuses an ambiguous nonblank explicit %s default",
    (field) => {
      const ambiguous: WorkdayImportContext = {
        ...context,
        options: {
          ...context.options,
          statuses: [
            ...context.options.statuses,
            { id: 2, name: "Plan-ned", sortOrder: 2, stage: "start" },
          ],
        },
        workflow: {
          states: [
            ...context.workflow.states,
            { id: 2, name: "N-ew", sortOrder: 2, section: "entry" },
          ],
        },
      };
      const options = {
        mapping: { req: 0, firstName: 1, lastName: 2 },
        defaults: {
          role: "Engineer",
          location: "Adelaide",
          [field]: field === "rarStatus" ? "Planned" : "New",
        },
      };
      expect(
        planWorkdayImport("Ref,Given,Family\nREQ-1,Alex,Morgan", ambiguous, {
          ...options,
          ownership,
        }).preview.issues
      ).toContainEqual(
        expect.objectContaining({
          row: 2,
          message: expect.stringContaining("matches more than one"),
        })
      );
    }
  );
  it("preserves spreadsheet row numbers across blank rows and flags data with no requisition", () => {
    const csv = "Key,Job,Office,Given,Family\nREQ-1,Engineer,Adelaide,Alex,Morgan\n\n,,,Sam,Smith";
    const plan = planWorkdayImport(csv, context, {
      ownership,
      mapping: { req: 0, role: 1, location: 2, firstName: 3, lastName: 4 },
    });
    expect(plan.preview.issues).toContainEqual(
      expect.objectContaining({ row: 4, message: expect.stringContaining("Requisition ID") })
    );
    expect(plan.preview.rows).toEqual({ total: 2, included: 2, excluded: 0 });
  });
  it.each([
    { mapping: { req: -1 } },
    { mapping: { req: "0" } },
    { mapping: { req: 10000 } },
    { mapping: { bogus: 0 } },
    { defaults: { firstName: "Invented" } },
    { excludedRows: [1] },
    { excludedRows: [2, 2] },
    { unknown: true },
  ])("rejects malformed mapping/default/selection options %j", (options) => {
    expect(validateWorkdayOptions(options)).toBeUndefined();
  });
  it("refuses a mapped column outside the real CSV width rather than silently skipping cells", () => {
    const plan = planWorkdayImport("Key\nREQ-1", context, {
      ownership,
      mapping: { req: 4 },
      defaults: { role: "Engineer", location: "Adelaide" },
    });
    expect(plan.preview.issues[0]?.message).toContain("column");
  });
});
