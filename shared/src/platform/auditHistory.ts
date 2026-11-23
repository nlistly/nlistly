function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
  return undefined;
}

function formatValue(value: unknown): string {
  if (value == null || value === "") return "(none)";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function describeAuditDetails(
  details: unknown,
  labels: Readonly<Record<string, string>> = {}
): string[] {
  const data = asRecord(details);
  if (!data) return [];
  const label = (key: string) => (Object.hasOwn(labels, key) ? labels[key] : key);
  const changed = (before: unknown, after: unknown) =>
    JSON.stringify(before) !== JSON.stringify(after);
  const transition = (before: unknown, after: unknown) =>
    `${formatValue(before)} → ${formatValue(after)}`;
  if (!Object.hasOwn(data, "before") || !Object.hasOwn(data, "after"))
    return Object.entries(data)
      .filter(([key]) => key !== "id")
      .map(([key, value]) => `${label(key)}: ${formatValue(value)}`);
  const before = asRecord(data.before);
  const after = asRecord(data.after);
  if (!before || !after)
    return changed(data.before, data.after) ? [transition(data.before, data.after)] : [];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => key !== "id" && changed(before[key], after[key]))
    .map((key) => `${label(key)}: ${transition(before[key], after[key])}`);
}
