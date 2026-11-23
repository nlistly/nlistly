/** Compare viewer-local calendar days, not UTC days or midnight instants, to keep both bounds inclusive. */

/** The `YYYY-MM-DD` calendar day of an instant, in the viewer's timezone. */
export function localDateKey(value: string | Date): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return "";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Inclusive YYYY-MM-DD bounds; empty bounds are open and invalid instants remain visible. */
export function withinDateRange(value: string | Date, from: string, to: string): boolean {
  const key = localDateKey(value);
  if (!key) return true;
  if (from && key < from) return false;
  if (to && key > to) return false;
  return true;
}
