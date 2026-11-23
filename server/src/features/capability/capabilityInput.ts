import type { AssessmentAnswer, FrameworkSnapshot } from "@nlistly/shared";
import { CapabilityError } from "./capabilityError.js";

export function invalidInput(): never {
  throw new CapabilityError(400, "invalid_input", "Invalid capability input");
}
export function inputObject(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalidInput();
  const result = value as Record<string, unknown>;
  if (Object.keys(result).some((key) => !allowed.includes(key))) return invalidInput();
  return result;
}
export function positiveInteger(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) return invalidInput();
  return value;
}
export function pathId(value: unknown): number {
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) return invalidInput();
  return positiveInteger(Number(value));
}
export function plainText(value: unknown, max: number, required = false): string {
  if (typeof value !== "string" || value.length > max || (required && !value.trim()))
    return invalidInput();
  return value.trim();
}
export function criterionCode(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,50}$/.test(value)) return invalidInput();
  return value;
}
export function calendarDate(value: unknown): string | null {
  if (value === null) return null;
  if (
    typeof value !== "string" ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) ||
    value.startsWith("0000")
  )
    return invalidInput();
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    return invalidInput();
  return value;
}
export function evidenceLinks(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 10) return invalidInput();
  return value.map((link: unknown) => {
    if (
      typeof link !== "string" ||
      link.length > 2000 ||
      link !== link.trim() ||
      !/^https?:\/\//i.test(link) ||
      /[\u0000-\u0020]/.test(link)
    )
      return invalidInput();
    let url: URL;
    try {
      url = new URL(link);
    } catch {
      return invalidInput();
    }
    if (!["http:", "https:"].includes(url.protocol) || !url.hostname) return invalidInput();
    return link;
  });
}
export function versionBody(value: unknown): { version: number } {
  const body = inputObject(value, ["version"]);
  return { version: positiveInteger(body.version) };
}
export function assessmentAnswers(
  value: unknown,
  framework: FrameworkSnapshot,
  submitted: boolean
): AssessmentAnswer[] {
  if (!Array.isArray(value)) return invalidInput();
  const seen = new Set<number>();
  const answers = value.map((item: unknown) => {
    const row = inputObject(item, ["criterionId", "rank", "narrative", "links"]);
    const criterionId = positiveInteger(row.criterionId);
    if (
      seen.has(criterionId) ||
      !framework.criteria.some((criterion) => criterion.criterionId === criterionId)
    )
      return invalidInput();
    seen.add(criterionId);
    const rank = row.rank === null && !submitted ? null : positiveInteger(row.rank);
    if (rank !== null && !framework.levels.some((level) => level.rank === rank))
      return invalidInput();
    return {
      criterionId,
      rank,
      narrative: plainText(row.narrative, 4000, submitted),
      links: evidenceLinks(row.links),
    };
  });
  if (submitted && (!framework.criteria.length || answers.length !== framework.criteria.length))
    return invalidInput();
  return answers;
}
