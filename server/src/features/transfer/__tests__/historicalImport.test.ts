import { describe, expect, it } from "vitest";
import { historicalRequest, prepareHistoricalFile } from "../historicalImport.js";
import { DEFAULT_HISTORICAL_COLUMNS } from "../historicalWorkbook.js";
import type { FrameworkSnapshot, HistoricalFileInput, HistoricalInspection } from "@nlistly/shared";
const framework: FrameworkSnapshot = {
  competencyId: 4,
  competencyName: "Senior",
  disciplineId: 1,
  disciplineName: "Software",
  scaleVersionId: 7,
  levels: [
    { rank: 1, label: "0" },
    { rank: 2, label: "1" },
    { rank: 3, label: "2" },
  ],
  criteria: [
    {
      criterionId: 8,
      criterionRevision: 1,
      name: "Thinking",
      description: "",
      anchors: [],
      targetRank: 3,
    },
  ],
};
const inspection: HistoricalInspection = {
  filename: "TEST.xlsx",
  fileHash: "a".repeat(64),
  namecode: "TEST",
  suggestedDate: null,
  suggestedQualification: "Senior",
  suggestedAssessor: null,
  warnings: [],
  rows: [
    {
      row: 3,
      area: "Foundation",
      code: "EF01",
      title: "Thinking",
      selfScore: "0",
      evidence: "Self evidence",
      assessorScore: "2",
      notes: "Assessor evidence",
    },
  ],
};
const input: HistoricalFileInput = {
  filename: "TEST.xlsx",
  content: "",
  employeeId: 1,
  frameworkVersionId: 3,
  assessmentDate: "2024-05-31",
  assessorEmployeeId: null,
  assessorLabel: "Unverified source assessor",
  qualificationConfirmed: true,
  validityConfirmed: true,
  mapping: {
    columns: DEFAULT_HISTORICAL_COLUMNS,
    criteria: { EF01: 8 },
    levels: { "0": 1, "1": 2, "2": 3 },
    excludedCodes: [],
  },
};
describe("historical mapping", () => {
  it("retains an assessor rating outside the qualification targets with its own pinned definition", () => {
    const criterion = {
      criterionId: 9,
      criterionRevision: 1,
      code: "PM3_3",
      name: "Project objectives",
      description: "Clarify scope",
      anchors: [{ rank: 3, text: "Observed independently" }],
    };
    const rows = { ...inspection, rows: [{ ...inspection.rows[0]!, code: "PM3_3" }] };
    const file = {
      ...input,
      mapping: {
        ...input.mapping,
        criteria: { PM3_3: 9 },
        levels: { "0": "unassessed" as const, "2": 3 },
      },
    };
    const result = prepareHistoricalFile(rows, file, framework, [criterion]);
    expect(result.selfAnswers[0]!.rank).toBeNull();
    expect(result.assessorAnswers[0]).toMatchObject({ criterionId: 9, rank: 3 });
    expect(result.sourceRows[0]).toMatchObject({
      code: "PM3_3",
      selfScore: "0",
      assessorScore: "2",
      mappedCriterion: criterion,
    });
    expect(result.framework.criteria).toEqual(framework.criteria);
    expect(result.framework.criteria.some((row) => row.criterionId === 9)).toBe(false);
  });

  it("accepts explicit unassessed mappings without treating unmapped scores as unassessed", () => {
    const file = {
      ...input,
      content: Buffer.from("synthetic workbook").toString("base64"),
      mapping: { ...input.mapping, levels: { "0": "unassessed" as const, "2": 3 } },
    };
    const request = historicalRequest({ files: [file], backfill: { "1": 4 } });
    expect(request.files[0]!.mapping.levels["0"]).toBe("unassessed");
    const result = prepareHistoricalFile(inspection, request.files[0]!, framework);
    expect(result.selfAnswers[0]).toEqual({
      criterionId: 8,
      rank: null,
      narrative: "Self evidence",
      links: [],
    });
    expect(result.assessorAnswers[0]!.rank).toBe(3);
    expect(result.sourceRows[0]!.selfScore).toBe("0");
    const assessorUnassessed = prepareHistoricalFile(
      inspection,
      { ...input, mapping: { ...input.mapping, levels: { "0": 1, "2": "unassessed" } } },
      framework
    );
    expect(assessorUnassessed.assessorAnswers[0]).toEqual({
      criterionId: 8,
      rank: null,
      narrative: "Assessor evidence",
      links: [],
    });
    expect(assessorUnassessed.selfAnswers[0]!.rank).toBe(1);
    expect(assessorUnassessed.sourceRows[0]!.assessorScore).toBe("2");
    expect(() =>
      prepareHistoricalFile(
        inspection,
        { ...file, mapping: { ...file.mapping, levels: { "0": null, "2": 3 } } },
        framework
      )
    ).toThrow("Map source score 0");
    expect(() =>
      prepareHistoricalFile(
        inspection,
        { ...file, mapping: { ...file.mapping, levels: { "0": "unassessed", "2": "unassessed" } } },
        framework
      )
    ).toThrow("at least one assessed");
    expect(() =>
      historicalRequest({
        files: [{ ...file, mapping: { ...file.mapping, criteria: { EF01: "unassessed" } } }],
        backfill: { "1": 4 },
      })
    ).toThrow();
  });
  it("binds re-award confirmation to a selected employee and qualification", () => {
    const request = {
      files: [{ ...input, content: Buffer.from("synthetic workbook").toString("base64") }],
      backfill: { "1": 4 },
    };
    expect(historicalRequest({ ...request, reaward: { "1": 4 } }).reaward).toEqual({ "1": 4 });
    for (const reaward of [null, [], true, { "1": true }, { "1": 5 }, { "2": 4 }, { "01": 4 }])
      expect(() => historicalRequest({ ...request, reaward })).toThrow();
  });
  it("maps explicit zero to a configured rank and retains separate original narratives", () => {
    const result = prepareHistoricalFile(inspection, input, framework);
    expect(result.selfAnswers).toEqual([
      { criterionId: 8, rank: 1, narrative: "Self evidence", links: [] },
    ]);
    expect(result.assessorAnswers).toEqual([
      { criterionId: 8, rank: 3, narrative: "Assessor evidence", links: [] },
    ]);
    expect(result.contentHash).toMatch(/^[a-f0-9]{64}$/);
  });
  it("rejects unmapped scores, reused criteria, and unconfirmed metadata", () => {
    expect(() =>
      prepareHistoricalFile(inspection, { ...input, qualificationConfirmed: false }, framework)
    ).toThrow("Confirm");
    expect(() =>
      prepareHistoricalFile(
        inspection,
        { ...input, mapping: { ...input.mapping, levels: { "2": 3 } } },
        framework
      )
    ).toThrow("0");
    expect(() =>
      prepareHistoricalFile(
        {
          ...inspection,
          rows: [...inspection.rows, { ...inspection.rows[0]!, row: 4, code: "EF02" }],
        },
        { ...input, mapping: { ...input.mapping, criteria: { EF01: 8, EF02: 8 } } },
        framework
      )
    ).toThrow("once");
  });
  it("has a semantic idempotency hash independent of filename and formatting bytes", () => {
    expect(
      prepareHistoricalFile(
        { ...inspection, filename: "renamed.xlsx", fileHash: "b".repeat(64) },
        input,
        framework
      ).contentHash
    ).toBe(prepareHistoricalFile(inspection, input, framework).contentHash);
    expect(
      prepareHistoricalFile(
        { ...inspection, rows: [{ ...inspection.rows[0]!, notes: "Changed" }] },
        input,
        framework
      ).contentHash
    ).not.toBe(prepareHistoricalFile(inspection, input, framework).contentHash);
  });
});
