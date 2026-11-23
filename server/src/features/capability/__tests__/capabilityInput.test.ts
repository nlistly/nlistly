import { expect, it } from "vitest";
import * as input from "../capabilityInput.js";
import type { FrameworkSnapshot } from "@nlistly/shared";

const framework: FrameworkSnapshot = {
  competencyId: 1,
  competencyName: "Fixture",
  disciplineId: 1,
  disciplineName: "Fixture",
  scaleVersionId: 1,
  levels: [
    { rank: 1, label: "Supported" },
    { rank: 2, label: "Independent" },
  ],
  criteria: [
    {
      criterionId: 5,
      criterionRevision: 1,
      name: "Fixture",
      description: "Text",
      targetRank: 2,
      anchors: [],
    },
  ],
};
const bad = (run: () => unknown) =>
  expect(run).toThrow(expect.objectContaining({ status: 400, code: "invalid_input" }));
it("rejects malformed IDs and unsafe evidence references", () => {
  for (const value of [
    0,
    -1,
    1.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    "1",
    null,
    true,
    {},
    [],
  ])
    bad(() => input.positiveInteger(value));
  expect(input.positiveInteger(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
  for (const value of [
    "01",
    "0",
    "-1",
    "+1",
    " 1",
    "1 ",
    "1e2",
    "1.0",
    "1x",
    "9007199254740992",
    "١",
  ])
    bad(() => input.pathId(value));
  expect(input.pathId("123")).toBe(123);
  for (const value of [
    "javascript:alert(1)",
    "data:text/html,hi",
    "file:///x",
    "ftp://host/x",
    "https://",
    "https://host/" + "x".repeat(2000),
  ])
    bad(() => input.evidenceLinks([value]));
  bad(() => input.evidenceLinks(Array(11).fill("https://example.org")));
  expect(input.evidenceLinks(["https://example.org/x", "http://example.org"])).toEqual([
    "https://example.org/x",
    "http://example.org",
  ]);
  expect(input.plainText(" x ", 200, true)).toBe("x");
  for (const max of [200, 2000, 4000]) {
    expect(input.plainText("x".repeat(max), max, true)).toHaveLength(max);
    bad(() => input.plainText("x".repeat(max + 1), max, true));
  }
  bad(() => input.plainText("  ", 200, true));
  expect(input.criterionCode("A_z-09")).toBe("A_z-09");
  for (const value of [" A", "é", "A.B", "x".repeat(51), ""]) bad(() => input.criterionCode(value));
  expect(input.calendarDate("2024-02-29")).toBe("2024-02-29");
  expect(input.calendarDate(null)).toBeNull();
  for (const value of [
    "2023-02-29",
    "2024-04-31",
    "2024-2-01",
    "2024-01-01T00:00:00Z",
    "0000-01-01",
    " 2024-01-01",
  ])
    bad(() => input.calendarDate(value));
  const answer = { criterionId: 5, rank: null, narrative: "", links: [] };
  expect(input.assessmentAnswers([answer], framework, false)[0]?.rank).toBeNull();
  expect(
    input.assessmentAnswers([{ ...answer, rank: 1, narrative: "Evidence" }], framework, true)[0]
      ?.rank
  ).toBe(1);
  for (const answers of [
    [answer],
    [{ ...answer, rank: 3 }],
    [{ ...answer, criterionId: 6 }],
    [answer, answer],
    [{ ...answer, authorEmployeeId: 2 }],
  ])
    bad(() => input.assessmentAnswers(answers, framework, true));
  for (const value of [undefined, 0, "1"]) bad(() => input.versionBody({ version: value }));
  expect(input.versionBody({ version: 1 })).toEqual({ version: 1 });
  for (const key of ["employeeId", "authorEmployeeId", "role", "submittedAt", "snapshot"])
    bad(() => input.versionBody({ version: 1, [key]: 1 }));
});
