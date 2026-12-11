export type ProtectedCount =
  | {
      state: "band";
      lower: number;
      upper: number;
      unit: "employees" | "observations" | "reviews" | "actions";
    }
  | { state: "suppressed"; reason: "small_cohort" | "small_cell" | "complementary" };
export type PrivateCountCell = { count: number; contributors: number };

/** Server-side only: callers supply a fixed authorised cohort and ALL related
 * cells, including derived totals/denominators. Never serialise input cells.
 * Complements count cohort employees who did not contribute to that cell;
 * overlapping record states do not make other-state contributors a complement.
 */
export function protectCountPartition<K extends string>(
  cohort: number,
  cells: Record<K, PrivateCountCell>,
  unit: Extract<ProtectedCount, { state: "band" }>["unit"]
): Record<K, ProtectedCount> {
  const values = Object.values(cells) as PrivateCountCell[];
  const valid =
    Number.isSafeInteger(cohort) &&
    cohort >= 0 &&
    values.every(
      (c) =>
        Number.isSafeInteger(c.count) &&
        Number.isSafeInteger(c.contributors) &&
        c.count >= c.contributors &&
        c.contributors >= 0 &&
        c.contributors <= cohort
    );
  const reason = !valid
    ? "small_cell"
    : cohort < 5
      ? "small_cohort"
      : values.some((c) => c.contributors < 5)
        ? "small_cell"
        : values.some((c) => cohort - c.contributors < 5)
          ? "complementary"
          : null;
  return Object.fromEntries(
    (Object.entries(cells) as Array<[K, PrivateCountCell]>).map(([key, c]) => {
      const lower = Math.floor(c.count / 5) * 5;
      return [
        key,
        reason ? { state: "suppressed", reason } : { state: "band", lower, upper: lower + 4, unit },
      ];
    })
  ) as Record<K, ProtectedCount>;
}
