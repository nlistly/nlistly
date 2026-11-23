import { describe, it, expect } from "vitest";
import {
  buildScoreRows,
  totalScore,
  maxPossible,
  scorePct,
  totalTone,
  scoreSeverity,
  questionPoints,
  type ScoreableQuestion,
} from "../interviewScoring";

type Q = ScoreableQuestion & { rating?: number | null; skipped?: boolean };

function rows(questions: Q[]) {
  return buildScoreRows(
    questions,
    (q) => (q as Q).rating ?? null,
    (q) => !!q.skipped
  );
}

const alwaysFalse = () => false;

describe("buildScoreRows", () => {
  it("emits one row per question in page order, numbered from 1", () => {
    const r = rows([
      { id: 1, question: "One", weight: 1 },
      { id: 2, question: "Two", weight: 2 },
      { id: 3, question: "Three", weight: 3 },
    ]);
    expect(r.map((row) => row.index)).toEqual([1, 2, 3]);
    expect(r.map((row) => row.id)).toEqual([1, 2, 3]);
    expect(r.map((row) => row.question)).toEqual(["One", "Two", "Three"]);
  });

  it("classifies rows as rated / unrated / skipped", () => {
    const r = rows([
      { id: 1, question: "a", weight: 1, rating: 4 },
      { id: 2, question: "b", weight: 1 },
      { id: 3, question: "c", weight: 1, skipped: true, rating: 3 },
    ]);
    expect(r.map((row) => row.status)).toEqual(["rated", "unrated", "skipped"]);
  });

  it("carries points = rating × weight only on rated rows; null on skipped/unrated", () => {
    const r = rows([
      { id: 1, question: "a", weight: 2, rating: 4 },
      { id: 2, question: "b", weight: 3 },
      { id: 3, question: "c", weight: 5, skipped: true, rating: 3 },
    ]);
    expect(r[0]!.points).toBe(8);
    expect(r[1]!.points).toBeNull();
    expect(r[2]!.points).toBeNull();
  });
});

describe("totalScore", () => {
  it("sums rating × weight over rated, non-skipped rows only", () => {
    const r = rows([
      { id: 1, question: "a", weight: 1, rating: 4 },
      { id: 2, question: "b", weight: 2, rating: 5 },
      { id: 3, question: "c", weight: 3 },
      { id: 4, question: "d", weight: 5, skipped: true, rating: 3 },
    ]);
    expect(totalScore(r)).toBe(14);
  });

  it("is 0 when nothing is rated", () => {
    expect(totalScore(rows([{ id: 1, question: "a", weight: 1 }]))).toBe(0);
  });
});

describe("maxPossible", () => {
  it("sums 5 × weight over non-skipped questions", () => {
    const qs: Q[] = [
      { id: 1, question: "a", weight: 1 },
      { id: 2, question: "b", weight: 2 },
      { id: 3, question: "c", weight: 3, skipped: true },
    ];
    expect(maxPossible(qs, (q) => !!q.skipped)).toBe(15);
  });

  it("a skipped question does not inflate the denominator", () => {
    const all: Q[] = [{ id: 1, question: "a", weight: 1, skipped: true }];
    expect(maxPossible(all, (q) => !!q.skipped)).toBe(0);
  });

  it("ignores skipped when the caller says none are skipped", () => {
    const qs: Q[] = [{ id: 1, question: "a", weight: 2, skipped: true }];
    expect(maxPossible(qs, alwaysFalse)).toBe(10);
  });
});

describe("scorePct", () => {
  it("is 0 when max is 0 (never NaN)", () => {
    expect(scorePct(0, 0)).toBe(0);
    expect(Number.isNaN(scorePct(0, 0))).toBe(false);
  });

  it("is 100 when every non-skipped question is rated 5", () => {
    const qs: Q[] = [
      { id: 1, question: "a", weight: 1, rating: 5 },
      { id: 2, question: "b", weight: 3, rating: 5 },
      { id: 3, question: "c", weight: 2, skipped: true },
    ];
    const r = rows(qs);
    expect(
      scorePct(
        totalScore(r),
        maxPossible(qs, (q) => !!q.skipped)
      )
    ).toBe(100);
  });

  it("rounds correctly in the middle", () => {
    expect(scorePct(10, 20)).toBe(50);
    expect(scorePct(7, 20)).toBe(35);
  });
});

describe("totalTone", () => {
  it("is primary with no rated rows", () => {
    expect(totalTone(rows([{ id: 1, question: "a", weight: 1 }]))).toBe("primary");
  });

  it("is error when the rated average is below 2.5", () => {
    expect(totalTone(rows([{ id: 1, question: "a", weight: 1, rating: 1 }]))).toBe("error");
    expect(totalTone(rows([{ id: 1, question: "a", weight: 1, rating: 2 }]))).toBe("error");
  });

  it("is primary for an average between 2.5 and 3.5", () => {
    expect(totalTone(rows([{ id: 1, question: "a", weight: 1, rating: 3 }]))).toBe("primary");
    const r = rows([
      { id: 1, question: "a", weight: 1, rating: 2 },
      { id: 2, question: "b", weight: 1, rating: 4 },
    ]);
    expect(totalTone(r)).toBe("primary");
  });

  it("is success when the rated average is above 3.5", () => {
    expect(totalTone(rows([{ id: 1, question: "a", weight: 1, rating: 5 }]))).toBe("success");
  });

  it("follows the rated average, not the points ratio (rated 1 and 5 → 3.0 → primary)", () => {
    const r = rows([
      { id: 1, question: "a", weight: 1, rating: 1 },
      { id: 2, question: "b", weight: 1, rating: 5 },
    ]);
    expect(totalTone(r)).toBe("primary");
  });
});

describe("scoreSeverity", () => {
  it("is null for unrated/skipped", () => {
    expect(scoreSeverity(null)).toBeNull();
  });

  it("maps low ratings (0–2) to low-N, strongest at 0", () => {
    expect(scoreSeverity(0)).toBe("low-2");
    expect(scoreSeverity(1)).toBe("low-1");
    expect(scoreSeverity(2)).toBe("low-0");
  });

  it("maps high ratings (3–5) to high-N, strongest at 5", () => {
    expect(scoreSeverity(3)).toBe("high-0");
    expect(scoreSeverity(4)).toBe("high-1");
    expect(scoreSeverity(5)).toBe("high-2");
  });
});

describe("questionPoints", () => {
  it("is rating × weight, the same rule the score rows use", () => {
    expect(questionPoints(4, 3)).toBe(12);
    expect(questionPoints(0, 5)).toBe(0);
  });

  it("keeps a fractional (panel-average) rating fractional", () => {
    expect(questionPoints(4.5, 3)).toBe(13.5);
  });

  it("is null for an unrated question - no score is not zero points", () => {
    expect(questionPoints(null, 3)).toBeNull();
  });
});
