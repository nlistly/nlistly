import { describe, expect, it } from "vitest";
import type { FrameworkSnapshot, HistoricalImportContext } from "@nlistly/shared";
import type {
  HistoricalAssessmentImportDraft as Draft,
  HistoricalAssessmentFileStep,
} from "@/components/transfer/historicalAssessmentReview";
import { defaultHistoricalColumns } from "../historicalMapping";
import { historicalAssessmentStepErrors } from "../historicalAssessmentValidation";

const framework: FrameworkSnapshot = {
  competencyId: 1,
  competencyName: "SwSER",
  disciplineId: 2,
  disciplineName: "Software",
  scaleVersionId: 3,
  levels: [
    { rank: 1, label: "0" },
    { rank: 2, label: "1" },
  ],
  criteria: [
    {
      criterionId: 20,
      criterionRevision: 1,
      name: "Core criterion",
      description: "",
      anchors: [],
      targetRank: 1,
    },
  ],
};
const criteria: HistoricalImportContext["criteria"] = [
  { id: 10, code: "PM3_3", name: "Project objectives", disciplineId: 2, scaleVersionId: 3 },
];
function ready(): Draft {
  const columns = defaultHistoricalColumns();
  return {
    key: 1,
    file: new File(["owned fixture"], "employee.xlsx"),
    filename: "employee.xlsx",
    content: "fixture",
    loading: false,
    error: "",
    inspection: {
      filename: "employee.xlsx",
      fileHash: "fixture",
      namecode: "employee",
      suggestedDate: null,
      suggestedQualification: null,
      suggestedAssessor: null,
      warnings: [],
      rows: [
        {
          row: 3,
          area: "Projects",
          code: "PM3_3",
          title: "Project objectives",
          selfScore: "0",
          evidence: "",
          assessorScore: "1",
          notes: "",
        },
      ],
    },
    inspectSequence: 1,
    inspectedColumns: JSON.stringify(columns),
    mapping: {
      columns,
      criteria: { PM3_3: 10 },
      levels: { "0": "unassessed", "1": 2 },
      excludedCodes: [],
    },
    mappingChoices: { criteria: {}, levels: {} },
    mappingWarnings: [],
    mappingConfirmed: true,
    employeeQuery: "employee",
    employeeChoices: [{ id: 8, name: "Employee Fixture" }],
    employeeId: 8,
    matchingEmployee: false,
    employeeMatch: 1,
    assessorQuery: "",
    assessorChoices: [],
    assessorEmployeeId: null,
    matchingAssessor: false,
    assessorMatch: 0,
    frameworkVersionId: 1,
    assessmentDate: "2024-02-29",
    assessorLabel: "Unverified assessor",
    qualificationConfirmed: true,
    validityConfirmed: true,
    profileId: null,
    profileName: "",
    profileMapping: null,
  };
}
const cases: {
  name: string;
  change: (draft: Draft) => void;
  step: HistoricalAssessmentFileStep;
}[] = [
  {
    name: "pending inspection",
    change: (draft) => {
      draft.loading = true;
    },
    step: 1,
  },
  {
    name: "failed inspection",
    change: (draft) => {
      draft.inspection = null;
    },
    step: 1,
  },
  {
    name: "invalid columns",
    change: (draft) => {
      draft.mapping.columns.code = "b";
    },
    step: 1,
  },
  {
    name: "columns edited after inspection",
    change: (draft) => {
      draft.mapping.columns.code = "D";
    },
    step: 1,
  },
  {
    name: "pending identity match",
    change: (draft) => {
      draft.matchingEmployee = true;
    },
    step: 2,
  },
  {
    name: "unmatched employee",
    change: (draft) => {
      draft.employeeId = 9;
    },
    step: 2,
  },
  {
    name: "invalid calendar date",
    change: (draft) => {
      draft.assessmentDate = "2023-02-29";
    },
    step: 2,
  },
  {
    name: "unconfirmed source",
    change: (draft) => {
      draft.validityConfirmed = false;
    },
    step: 2,
  },
  {
    name: "unmatched assessor",
    change: (draft) => {
      draft.assessorEmployeeId = 9;
    },
    step: 2,
  },
  {
    name: "unconfirmed mapping",
    change: (draft) => {
      draft.mappingConfirmed = false;
    },
    step: 3,
  },
  {
    name: "unmapped criterion",
    change: (draft) => {
      draft.mapping.criteria.PM3_3 = null;
    },
    step: 3,
  },
  {
    name: "unmapped assessor score",
    change: (draft) => {
      draft.mapping.levels["1"] = null;
    },
    step: 3,
  },
  {
    name: "all criteria excluded",
    change: (draft) => {
      draft.mapping.excludedCodes = ["PM3_3"];
    },
    step: 3,
  },
];
describe("historical assessment wizard validation", () => {
  it.each(cases)("routes $name to step $step", ({ change, step }) => {
    const draft = ready();
    change(draft);
    expect(historicalAssessmentStepErrors(draft, framework, criteria)[step].length).toBeGreaterThan(
      0
    );
  });
  it("retains explicit Not assessed and outside-qualification evidence without changing the draft", () => {
    const draft = ready();
    const before = JSON.stringify(draft);
    expect(historicalAssessmentStepErrors(draft, framework, criteria)).toEqual({
      1: [],
      2: [],
      3: [],
    });
    expect(JSON.stringify(draft)).toBe(before);
  });
  it("keeps a missing framework in Source and incompatible extra criteria in Scores", () => {
    expect(historicalAssessmentStepErrors(ready(), undefined, criteria)[1]).toContain(
      "Select an authorised pinned framework."
    );
    expect(
      historicalAssessmentStepErrors(ready(), framework, [
        { ...criteria[0]!, scaleVersionId: 99 },
      ])[3]
    ).toContain("Map PM3_3 to a compatible criterion or explicitly exclude it.");
  });
});
