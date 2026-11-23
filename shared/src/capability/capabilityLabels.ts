/** Presentation only: never use this label as a persisted name or import-matching key. */
export function criterionLabel(criterion: { code?: string | null; name: string }): string {
  const prefix = `${criterion.code || "Code unavailable"}: `;
  return criterion.name.startsWith(prefix) ? criterion.name : `${prefix}${criterion.name}`;
}
