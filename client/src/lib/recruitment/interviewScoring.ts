export interface ScoreableQuestion {
  id: number;
  question: string;
  weight: number;
}

export interface ScoreRow {
  id: number;
  index: number;
  question: string;
  status: "rated" | "unrated" | "skipped";
  rating: number | null;
  weight: number;
  points: number | null;
}

/** Preserve question order; skipped and unrated rows carry null points. */
export function buildScoreRows<T extends ScoreableQuestion>(
  questions: T[],
  ratingFor: (question: T) => number | null,
  skipped: (question: T) => boolean
): ScoreRow[] {
  return questions.map((q, index) => {
    const rating = ratingFor(q);
    const status: ScoreRow["status"] = skipped(q)
      ? "skipped"
      : rating != null
        ? "rated"
        : "unrated";
    return {
      id: q.id,
      index: index + 1,
      question: q.question,
      status,
      rating,
      weight: q.weight,
      points: status === "rated" ? (rating as number) * q.weight : null,
    };
  });
}

export function totalScore(rows: ScoreRow[]): number {
  return rows.reduce((sum, row) => sum + (row.points ?? 0), 0);
}

export function maxPossible<T extends ScoreableQuestion>(
  questions: T[],
  skipped: (question: T) => boolean
): number {
  return questions.filter((q) => !skipped(q)).reduce((sum, q) => sum + 5 * q.weight, 0);
}

/** Percentage of maxPossible achieved; 0 (never NaN) when maxPossible is 0. */
export function scorePct(total: number, max: number): number {
  return max === 0 ? 0 : Math.round((total / max) * 100);
}

export function totalTone(rows: ScoreRow[]): "error" | "primary" | "success" {
  const rated = rows.filter((row) => row.status === "rated");
  if (rated.length === 0) return "primary";
  const avg = rated.reduce((sum, row) => sum + (row.rating as number), 0) / rated.length;
  if (avg < 2.5) return "error";
  if (avg > 3.5) return "success";
  return "primary";
}

export function questionPoints(rating: number | null, weight: number): number | null {
  return rating == null ? null : rating * weight;
}

export function scoreSeverity(rating: number | null): string | null {
  if (rating == null) return null;
  if (rating < 3) return `low-${2 - rating}`;
  return `high-${rating - 3}`;
}
