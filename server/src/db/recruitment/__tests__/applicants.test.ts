import { describe, expect, it, vi } from "vitest";
vi.mock("../../index.js", () => ({ db: undefined }));
import { buildRoundBreakdowns, roundPanelKey, type RoundScoreAnswer } from "../applicants.js";

function answer(over: Partial<RoundScoreAnswer> & { applicantId: number }): RoundScoreAnswer {
  return {
    interviewType: "technical",
    questionId: 1,
    question: "Q",
    weight: 1,
    sortOrder: 1,
    rating: null,
    skipped: false,
    ...over,
  };
}

describe("buildRoundBreakdowns", () => {
  it("averages the non-skipped ratings per round, per applicant", () => {
    const breakdowns = buildRoundBreakdowns([
      answer({ applicantId: 1, rating: 4 }),
      answer({ applicantId: 1, rating: 2 }),
      answer({ applicantId: 1, interviewType: "soft-skills", rating: 5 }),
      answer({ applicantId: 2, rating: 3 }),
    ]);

    expect(breakdowns.get(1)?.technical?.average).toBe(3);
    expect(breakdowns.get(1)?.["soft-skills"]?.average).toBe(5);
    expect(breakdowns.get(2)?.technical?.average).toBe(3);
    expect(breakdowns.get(2)?.["soft-skills"]).toBeNull();
  });

  it("counts ratings and skips, and ignores unrated answers in the average", () => {
    const breakdowns = buildRoundBreakdowns([
      answer({ applicantId: 1, rating: 5, skipped: true }),
      answer({ applicantId: 1, rating: null }),
      answer({ applicantId: 1, rating: 4 }),
    ]);

    const technical = breakdowns.get(1)?.technical;
    expect(technical?.average).toBe(4);
    expect(technical?.ratedCount).toBe(1);
    expect(technical?.skippedCount).toBe(1);
  });

  it("keeps a zero rating (a real score) distinct from no score at all", () => {
    const breakdowns = buildRoundBreakdowns([answer({ applicantId: 1, rating: 0 })]);
    expect(breakdowns.get(1)?.technical?.average).toBe(0);
  });

  it("keeps a round null when nothing was rated in it", () => {
    const breakdowns = buildRoundBreakdowns([
      answer({ applicantId: 1, interviewType: "soft-skills", rating: 3 }),
    ]);
    expect(breakdowns.get(1)?.technical).toBeNull();
    expect(breakdowns.get(1)?.["soft-skills"]?.average).toBe(3);
  });

  it("ignores an interviewer type that is not a gated round", () => {
    const breakdowns = buildRoundBreakdowns([
      answer({ applicantId: 1, interviewType: "behavioural", rating: 5 }),
    ]);
    expect(breakdowns.get(1)).toBeUndefined();
  });

  it("carries the per-question detail in display order, with its own counts", () => {
    const breakdowns = buildRoundBreakdowns(
      [
        answer({
          applicantId: 1,
          questionId: 2,
          question: "Second",
          weight: 5,
          sortOrder: 2,
          rating: 2,
        }),
        answer({
          applicantId: 1,
          questionId: 2,
          question: "Second",
          weight: 5,
          sortOrder: 2,
          rating: 4,
        }),
        answer({
          applicantId: 1,
          questionId: 1,
          question: "First",
          weight: 3,
          sortOrder: 1,
          rating: 5,
        }),
        answer({
          applicantId: 1,
          questionId: 1,
          question: "First",
          weight: 3,
          sortOrder: 1,
          skipped: true,
        }),
      ],
      new Map([[roundPanelKey(1, "technical"), 2]])
    );

    const technical = breakdowns.get(1)?.technical;
    expect(technical?.panelSize).toBe(2);
    expect(technical?.questions.map((q) => q.question)).toEqual(["First", "Second"]);
    expect(technical?.questions[0]).toMatchObject({
      questionId: 1,
      weight: 3,
      average: 5,
      ratedCount: 1,
      skippedCount: 1,
    });
    expect(technical?.questions[1]).toMatchObject({ average: 3, ratedCount: 2, skippedCount: 0 });
    expect(technical?.average).toBeCloseTo(11 / 3);
    expect(technical?.ratedCount).toBe(3);
  });

  it("reports a zero panel size when the round's panel is unknown", () => {
    const breakdowns = buildRoundBreakdowns([answer({ applicantId: 1, rating: 3 })]);
    expect(breakdowns.get(1)?.technical?.panelSize).toBe(0);
  });
});
