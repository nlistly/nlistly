import type { ProtectedCount } from "@nlistly/shared";

/** Show only the interval or suppression reason supplied for this whole team. */
export function protectedCountText(count: ProtectedCount): string {
  if (count.state === "band") return `${count.lower}–${count.upper} ${count.unit}`;
  return count.reason === "small_cohort"
    ? "Hidden for small teams"
    : count.reason === "small_cell"
      ? "Hidden for small groups"
      : "Hidden for complementary protection";
}
