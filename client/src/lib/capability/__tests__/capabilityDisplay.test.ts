import { describe, expect, it } from "vitest";
import type { AssessmentAnswer } from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";
import { assessmentProgress, capabilityDate } from "@/lib/capability/capabilityDisplay";
import { assessmentAnswerIssue, assessmentError } from "@/lib/capability/capabilityForms";
import { framework } from "@/pages/capability/__tests__/helpers";

describe("Capability presentation", () => {
  it.each([
    { change: { rank: null }, field: "rating" },
    { change: { rank: 0 }, field: "rating" },
    { change: { rank: 99 }, field: "rating" },
    { change: { narrative: " \n " }, field: "narrative" },
    { change: { narrative: "x".repeat(4001), rank: null }, field: "narrative" },
    { change: { links: ["https://example.test", ""] }, field: "reference", referenceIndex: 1 },
    {
      change: { links: ["javascript:invalid"], rank: null },
      field: "reference",
      referenceIndex: 0,
    },
    { change: { links: [" https://example.test"] }, field: "reference", referenceIndex: 0 },
    {
      change: { links: ["https://example.test/has space"] },
      field: "reference",
      referenceIndex: 0,
    },
    {
      change: { links: ["https://example.test/" + "x".repeat(2000)] },
      field: "reference",
      referenceIndex: 0,
    },
    {
      change: { links: Array.from({ length: 11 }, () => "https://example.test") },
      field: "reference",
      referenceIndex: 10,
    },
  ])(
    "targets the field rejected by existing completion validation: $field",
    ({ change, field, referenceIndex }) => {
      const answer: AssessmentAnswer = {
        criterionId: 30,
        rank: 1,
        narrative: "Evidence",
        links: [],
        ...change,
      };
      expect(assessmentAnswerIssue(framework, answer, true)).toMatchObject({
        field,
        ...(referenceIndex === undefined ? {} : { referenceIndex }),
      });
      expect(assessmentError(framework, [answer], true)).not.toBe("");
      expect(assessmentProgress(framework, [answer]).complete).toBe(0);
    }
  );
  it("leaves valid boundary values complete and missing criteria unassessed", () => {
    const answer = {
      criterionId: 30,
      rank: 1,
      narrative: "x".repeat(4000),
      links: Array.from({ length: 10 }, () => "https://example.test"),
    };
    expect(assessmentAnswerIssue(framework, answer, true)).toBeNull();
    expect(assessmentAnswerIssue(framework, undefined, true)?.field).toBe("rating");
    expect(assessmentProgress(framework, [answer]).complete).toBe(1);
    expect(assessmentAnswerIssue(framework, { ...answer, rank: null, narrative: "" })).toBeNull();
  });

  it("formats criterion names with one colon prefix without rewriting canonical names", () => {
    const criterion = Object.freeze({ code: "DELIVERY", name: "Delivery" });
    expect(criterionLabel(criterion)).toBe("DELIVERY: Delivery");
    expect(criterion.name).toBe("Delivery");
    expect(criterionLabel({ code: "DELIVERY", name: "DELIVERY: Delivery" })).toBe(
      "DELIVERY: Delivery"
    );
    expect(criterionLabel({ name: "Pinned criterion" })).toBe("Code unavailable: Pinned criterion");
  });
  it("identifies the code and pinned name in both evidence and submission validation errors", () => {
    const answer: AssessmentAnswer = {
      criterionId: 30,
      rank: 1,
      narrative: "Evidence",
      links: ["javascript:alert(1)"],
    };
    expect(assessmentError(framework, [answer])).toBe(
      "DELIVERY: Delivery: Use at most 10 reference links, each at most 2000 characters."
    );
    expect(
      assessmentError(framework, [{ ...answer, rank: null, narrative: "", links: [] }], true)
    ).toBe("DELIVERY: Delivery: choose a level and provide narrative before submitting.");
  });

  it("counts only complete valid criterion answers, not just selected ratings", () => {
    const snapshot = {
      ...framework,
      criteria: [framework.criteria[0]!, { ...framework.criteria[0]!, criterionId: 31 }],
    };
    const answers: AssessmentAnswer[] = [
      { criterionId: 30, rank: 1, narrative: "Evidence", links: [] },
      { criterionId: 31, rank: 2, narrative: "", links: [] },
      { criterionId: 99, rank: 1, narrative: "Unrelated", links: [] },
    ];
    expect(assessmentProgress(snapshot, answers)).toEqual({
      complete: 1,
      total: 2,
      percentage: 50,
    });
    answers[1]!.narrative = "More evidence";
    expect(assessmentProgress(snapshot, answers).complete).toBe(2);
    answers[1]!.links.push("javascript:alert(1)");
    expect(assessmentProgress(snapshot, answers).complete).toBe(1);
    expect(assessmentProgress({ ...snapshot, criteria: [] }, [])).toEqual({
      complete: 0,
      total: 0,
      percentage: 0,
    });
  });
  it("formats calendar dates in UTC without exposing ISO timestamps as the label", () => {
    expect(capabilityDate("2026-11-08")).toBe("8 Nov 2026");
    expect(capabilityDate("2026-11-08T23:30:00.000Z")).toBe("8 Nov 2026");
    expect(capabilityDate(null)).toBe("Not set");
    expect(capabilityDate("not a date")).toBe("Date unavailable");
  });
});
