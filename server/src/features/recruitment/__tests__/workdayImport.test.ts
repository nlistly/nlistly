import { describe, expect, it } from "vitest";
import {
  planWorkdayImport,
  workdayTemplateCsv,
  type WorkdayImportContext,
} from "../workdayImport.js";

const ownership = { orgUnitId: 1, hiringManagerEmployeeId: 42, recruiterEmployeeIds: [43] };
const context: WorkdayImportContext = {
  options: {
    roles: [{ id: 4, name: "Engineer", title: "Software Engineer" }],
    locations: [{ id: 7, name: "Adelaide" }],
    statuses: [
      { id: 2, name: "Advertised", sortOrder: 2, stage: "in_progress" },
      { id: 1, name: "Planned", sortOrder: 1, stage: "start" },
    ],
  },
  workflow: {
    states: [
      { id: 1, name: "New", sortOrder: 1, section: "entry" },
      { id: 2, name: "Screened", sortOrder: 2, section: "active" },
    ],
  },
  existingRars: [],
  existingApplicants: [],
};

const HEADER =
  "Requisition ID,Job Title,Primary Location,Number of Openings,Candidate Name,Current Employer,Current Job Title";

describe("Workday import planning", () => {
  it.each(["\u0085", " \t\u0085\u00a0\ufeff ", "İ".repeat(100)])(
    "rejects unusable formatted REQs without attaching to blank RARs (%j)",
    (req) => {
      const existing: WorkdayImportContext = {
        ...context,
        existingRars: [
          { id: 10, req: "\u0085" },
          { id: 11, req: " \u0085\ufeff " },
        ],
      };
      const plan = planWorkdayImport(
        `${HEADER}\n${req},Engineer,Adelaide,1,Jane Doe,Acme,Developer`,
        existing,
        { ownership }
      );
      expect(plan.preview.issues).toEqual([
        expect.objectContaining({
          row: 2,
          message: "Requisition ID is required and must be at most 100 characters.",
        }),
      ]);
      expect(plan.requisitions).toEqual([]);
      expect(plan.applicants).toEqual([]);
      expect(plan.preview).toMatchObject({
        existingRequisitions: 0,
        newRequisitions: 0,
        newApplicants: 0,
      });
    }
  );

  it("accepts common Workday aliases and creates one RAR plus its applicants", () => {
    const plan = planWorkdayImport(
      `${HEADER}\nREQ-1,Software Engineer,Adelaide,2,Jane Doe,Acme,Developer\nREQ-1,Software Engineer,Adelaide,2,Alex Morgan,Example Co,Manager`,
      context,
      { ownership }
    );
    expect(plan.preview).toMatchObject({
      requisitions: 1,
      applicants: 2,
      newRequisitions: 1,
      existingRequisitions: 0,
      newApplicants: 2,
      existingApplicants: 0,
      issues: [],
    });
    expect(plan.requisitions[0]?.input).toMatchObject({
      req: "req-1",
      roleId: 4,
      locationId: 7,
      statusId: 1,
      quantity: 2,
      ...ownership,
    });
    expect(plan.preview.rows).toEqual({ total: 2, included: 2, excluded: 0 });
    expect(plan.preview.rowResults).toHaveLength(2);
    expect(plan.applicants.map((candidate) => candidate.input.firstName)).toEqual(["Jane", "Alex"]);
    expect(plan.applicants[0]?.input).toMatchObject({
      lastName: "Doe",
      currentOrganisation: "Acme",
      currentRole: "Developer",
      education: "Not provided",
      defenceClearance: "No/None Stated",
    });
  });

  it("is idempotent against existing REQs and applicant names without changing them", () => {
    const existing: WorkdayImportContext = {
      ...context,
      existingRars: [{ id: 10, req: "req-1" }],
      existingApplicants: [{ rarId: 10, firstName: "Jane", lastName: "Doe" }],
    };
    const plan = planWorkdayImport(
      `${HEADER}\nREQ-1,Engineer,Adelaide,2,Jane Doe,New Employer,New Title\nREQ-1,Engineer,Adelaide,2,Alex Morgan,Acme,Developer`,
      existing,
      { ownership }
    );
    expect(plan.preview).toMatchObject({
      newRequisitions: 0,
      existingRequisitions: 1,
      newApplicants: 1,
      existingApplicants: 1,
    });
    expect(plan.requisitions).toEqual([]);
    expect(plan.applicants).toHaveLength(1);
    expect(plan.applicants[0]?.input.firstName).toBe("Alex");
  });

  it("does not update existing RARs or applications when supplied values differ", () => {
    const stored = {
      req: "REQ-1",
      link: "Stored RAR",
      roleId: 4,
      locationId: 7,
      statusId: 1,
      quantity: 2,
      why: "Stored reason",
      notes: "Stored note",
    };
    const existing: WorkdayImportContext = {
      ...context,
      existingRars: [{ id: 9, req: "REQ-1", input: { ...stored } }],
      existingApplicants: [{ rarId: 9, firstName: "Alex", lastName: "Morgan" }],
    };
    const csv =
      "Requisition ID,Role,Location,Headcount,Requisition URL,Why,Notes,Nlistly RAR Status,Candidate Name,Current Employer,Workflow State\nREQ-1,Unknown role,Unknown location,invalid,Other RAR,Other reason,Other note,Advertised,Alex Morgan,New employer,Screened";
    const plan = planWorkdayImport(csv, existing, { ownership });
    expect(plan.preview).toMatchObject({
      issues: [],
      newRequisitions: 0,
      newApplicants: 0,
      existingRequisitions: 1,
      existingApplicants: 1,
    });
    expect(plan.requisitions).toEqual([]);
    expect(plan.applicants).toEqual([]);
    expect(existing.existingRars[0]?.input).toEqual(stored);
  });

  it("retains requisition-scoped name deduplication without merging applications across RARs", () => {
    const csv = `${HEADER}\nREQ-1,Engineer,Adelaide,1,Alex Morgan,Acme,Developer\nREQ-2,Engineer,Adelaide,1,Alex Morgan,Acme,Developer`;
    const plan = planWorkdayImport(csv, context, { ownership });
    expect(plan.preview).toMatchObject({ issues: [], newRequisitions: 2, newApplicants: 2 });
    expect(plan.applicants.map((applicant) => applicant.requisitionKey)).toEqual([
      "req-1",
      "req-2",
    ]);
  });

  it("keeps punctuation and Unicode distinct in requisition identities, including reruns", () => {
    const references = ["REQ-1", "REQ1", "申請-一", "申請-二"];
    const csv = `${HEADER}\n${references.map((req) => `${req},Engineer,Adelaide,1,Alex Morgan,Acme,Developer`).join("\n")}`;
    const first = planWorkdayImport(csv, context, { ownership });
    expect(first.preview).toMatchObject({ issues: [], newRequisitions: 4, newApplicants: 4 });
    expect(first.requisitions.map((requisition) => requisition.input.req)).toEqual(
      references.map((req) => req.toLowerCase())
    );
    expect(new Set(first.requisitions.map((requisition) => requisition.key)).size).toBe(4);
    const existing: WorkdayImportContext = {
      ...context,
      existingRars: first.requisitions.map((requisition, index) => ({
        id: index + 1,
        req: requisition.input.req ?? null,
        input: requisition.input,
      })),
      existingApplicants: references.map((_, index) => ({
        rarId: index + 1,
        firstName: "Alex",
        lastName: "Morgan",
      })),
    };
    expect(planWorkdayImport(csv, existing, { ownership }).preview).toMatchObject({
      issues: [],
      newRequisitions: 0,
      newApplicants: 0,
      existingRequisitions: 4,
      existingApplicants: 4,
    });
    expect(
      planWorkdayImport(csv.replace("REQ-1,", " req-1 ,"), existing, { ownership }).preview
    ).toMatchObject({ issues: [], newRequisitions: 0, newApplicants: 0 });
  });

  it("uses collision-safe applicant name tuples within the same requisition", () => {
    const csv =
      "Requisition ID,Role,Location,Candidate First Name,Candidate Last Name\nREQ-1,Engineer,Adelaide,Alex|van,Morgan\nREQ-1,Engineer,Adelaide,Alex,van|Morgan";
    expect(planWorkdayImport(csv, context, { ownership }).preview).toMatchObject({
      issues: [],
      newRequisitions: 1,
      newApplicants: 2,
    });
    const existing: WorkdayImportContext = {
      ...context,
      existingRars: [{ id: 9, req: "REQ-1" }],
      existingApplicants: [{ rarId: 9, firstName: "Alex|van", lastName: "Morgan" }],
    };
    const rerun = planWorkdayImport(csv, existing, { ownership });
    expect(rerun.preview).toMatchObject({
      issues: [],
      existingRequisitions: 1,
      newApplicants: 1,
      existingApplicants: 1,
    });
    expect(rerun.applicants[0]?.input).toMatchObject({ firstName: "Alex", lastName: "van|Morgan" });
  });

  it("imports a requisition-only row and defaults its headcount", () => {
    const plan = planWorkdayImport(
      "Requisition ID,Role,Location\nREQ-2,Engineer,Adelaide",
      context,
      { ownership }
    );
    expect(plan.preview).toMatchObject({
      requisitions: 1,
      applicants: 0,
      newRequisitions: 1,
      issues: [],
    });
    expect(plan.requisitions[0]?.input).toMatchObject({ quantity: 1, link: "Workday REQ-2" });
  });

  it("reports unknown lookups and conflicting repeated requisition fields before any write", () => {
    const unknown = planWorkdayImport(
      "Requisition ID,Role,Location\nREQ-3,Missing Role,Nowhere",
      context,
      { ownership }
    );
    expect(unknown.preview.issues.map((issue) => issue.message)).toEqual([
      'Role "Missing Role" does not match an existing nlistly role name or title.',
    ]);
    expect(unknown.requisitions).toEqual([]);

    const conflict = planWorkdayImport(
      `${HEADER}\nREQ-1,Engineer,Adelaide,1,Jane Doe,Acme,Developer\nREQ-1,Engineer,Adelaide,2,Alex Morgan,Acme,Developer`,
      context,
      { ownership }
    );
    expect(conflict.preview.issues).toEqual([
      { row: 3, message: "Headcount conflicts with requisition REQ-1 on row 2." },
    ]);
  });

  it.each([
    [
      "Requisition URL",
      "https://example.invalid/first",
      "https://example.invalid/second",
      "Requisition URL",
    ],
    ["Why", "Team growth", "Replacement", "Why"],
    ["Notes", "First note", "Different note", "Notes"],
    ["Nlistly RAR Status", "Planned", "Advertised", "RAR status"],
  ])(
    "refuses conflicting repeated new-RAR %s rather than keeping the first row",
    (header, first, second, label) => {
      const csv = `Requisition ID,Role,Location,Candidate Name,${header}\nREQ-1,Engineer,Adelaide,Alex Morgan,${first}\nREQ-1,Engineer,Adelaide,Sam Smith,${second}`;
      const conflict = planWorkdayImport(csv, context, { ownership });
      expect(conflict.preview.issues).toContainEqual({
        row: 3,
        message: `${label} conflicts with requisition REQ-1 on row 2.`,
      });
      const matching = planWorkdayImport(csv.replace(second, first), context, { ownership });
      expect(matching.preview).toMatchObject({ newRequisitions: 1, newApplicants: 2, issues: [] });
    }
  );

  it.each([
    ["Current Organisation", "Other employer"],
    ["Current Role", "Manager"],
    ["Education", "Masters"],
    ["Defence Clearance", "Previously Held"],
    ["Clearance Held", "NV2"],
    ["ITAR Eligible", "Yes"],
    ["Defence Experience", "Experienced"],
    ["Suitability", "high"],
    ["Workflow State", "Screened"],
  ])("refuses duplicate applicant rows with conflicting %s", (header, different) => {
    const headers = [
      "Requisition ID",
      "Role",
      "Location",
      "Candidate First Name",
      "Candidate Last Name",
      "Current Organisation",
      "Current Role",
      "Education",
      "Defence Clearance",
      "Clearance Held",
      "ITAR Eligible",
      "Defence Experience",
      "Suitability",
      "Workflow State",
    ];
    const first = [
      "REQ-1",
      "Engineer",
      "Adelaide",
      "Alex",
      "Morgan",
      "Acme",
      "Developer",
      "Bachelors",
      "Yes",
      "NV1",
      "No",
      "Some",
      "medium",
      "New",
    ];
    const second = [...first];
    second[headers.indexOf(header)] = different;
    const csv = [headers.join(","), first.join(","), second.join(",")].join("\n");
    const conflict = planWorkdayImport(csv, context, { ownership });
    expect(conflict.preview.issues).toContainEqual({
      row: 3,
      message: "Applicant details or workflow state conflict with row 2 for requisition REQ-1.",
    });
    const matching = planWorkdayImport(
      [headers.join(","), first.join(","), first.join(",")].join("\n"),
      context,
      { ownership }
    );
    expect(matching.preview).toMatchObject({ newRequisitions: 1, newApplicants: 1, issues: [] });
  });

  it.each(["new", "repeated", "existing"] as const)(
    "refuses ambiguous nonblank RAR statuses on %s requisition rows",
    (kind) => {
      const ambiguous: WorkdayImportContext = {
        ...context,
        options: {
          ...context.options,
          statuses: [
            ...context.options.statuses,
            { id: 3, name: "Plan-ned", sortOrder: 3, stage: "start" },
          ],
        },
        existingRars:
          kind === "existing"
            ? [
                {
                  id: 9,
                  req: "REQ-1",
                  input: {
                    req: "REQ-1",
                    link: "Stored",
                    roleId: 4,
                    locationId: 7,
                    statusId: 1,
                    quantity: 1,
                    why: null,
                    notes: null,
                  },
                },
              ]
            : [],
      };
      const csv = `Requisition ID,Role,Location,Nlistly RAR Status\n${kind === "repeated" ? "REQ-1,Engineer,Adelaide,\n" : ""}REQ-1,Engineer,Adelaide,Planned`;
      expect(planWorkdayImport(csv, ambiguous, { ownership }).preview.issues).toContainEqual({
        row: kind === "repeated" ? 3 : 2,
        message: 'RAR status "Planned" matches more than one nlistly status.',
      });
      expect(
        planWorkdayImport("Requisition ID,Role,Location\nREQ-1,Engineer,Adelaide", ambiguous, {
          ownership,
        }).preview.issues
      ).toEqual([]);
    }
  );

  it("refuses ambiguous nonblank workflow states instead of selecting the first match", () => {
    const ambiguous: WorkdayImportContext = {
      ...context,
      workflow: {
        states: [
          ...context.workflow.states,
          { id: 3, name: "N-ew", sortOrder: 3, section: "entry" },
        ],
      },
    };
    const csv =
      "Requisition ID,Role,Location,Candidate Name,Workflow State\nREQ-1,Engineer,Adelaide,Alex Morgan,New";
    expect(planWorkdayImport(csv, ambiguous, { ownership }).preview.issues).toContainEqual({
      row: 2,
      message: 'Workflow state "New" matches more than one nlistly workflow state.',
    });
    expect(
      planWorkdayImport(csv.replace(",New", ","), ambiguous, { ownership }).preview.issues
    ).toEqual([]);
  });

  it("validates screening vocabularies and maps a requested workflow state", () => {
    const valid = planWorkdayImport(
      "Requisition ID,Role,Location,Candidate First Name,Candidate Last Name,Workflow State,Defence Clearance,Clearance Held,ITAR Eligible,Defence Experience,Suitability\nREQ-1,Engineer,Adelaide,Jane,Doe,Screened,Yes,NV1,Yes,Some,high",
      context,
      { ownership }
    );
    expect(valid.preview.issues).toEqual([]);
    expect(valid.applicants[0]).toMatchObject({ workflowStateId: 2 });
    expect(valid.applicants[0]?.input).toMatchObject({
      defenceClearance: "Yes",
      clearanceHeld: "NV1",
      itarEligible: true,
      defenceExperience: "Some",
      suitability: "high",
    });

    const invalid = planWorkdayImport(
      "Requisition ID,Role,Location,Candidate First Name,Candidate Last Name,Defence Clearance\nREQ-1,Engineer,Adelaide,Jane,Doe,Yes",
      context,
      { ownership }
    );
    expect(invalid.preview.issues[0]?.message).toContain("Clearance Held");
  });

  it("requires the requisition columns and a real applicant surname", () => {
    expect(
      planWorkdayImport("Role,Location\nEngineer,Adelaide", context, { ownership }).preview
        .issues[0]?.message
    ).toContain("Requisition ID");
    const singleName = planWorkdayImport(
      "Requisition ID,Role,Location,Candidate Name\nREQ-1,Engineer,Adelaide,Cher",
      context,
      { ownership }
    );
    expect(singleName.preview.issues[0]?.message).toContain("first and last names");
  });

  it("ships a template the parser accepts apart from its deliberately unknown example lookups", () => {
    const plan = planWorkdayImport(workdayTemplateCsv(), context, { ownership });
    expect(plan.preview.issues.some((issue) => issue.message.includes("Software Engineer"))).toBe(
      false
    );
    expect(plan.preview.requisitions).toBe(2);
  });
});
