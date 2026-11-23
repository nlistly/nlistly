import type { AssessmentAnswer, FrameworkSnapshot } from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";
export function safeEvidenceLink(value: string): boolean {
  if (
    !value ||
    value.length > 2000 ||
    value.trim() !== value ||
    !/^https?:\/\//i.test(value) ||
    /[\u0000-\u0020]/.test(value)
  )
    return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}
export function answerError(answer: AssessmentAnswer): string {
  if (answer.narrative.length > 4000) return "Narrative must be at most 4000 characters.";
  if (answer.links.length > 10 || answer.links.some((link) => !safeEvidenceLink(link)))
    return "Use at most 10 reference links, each at most 2000 characters.";
  return "";
}
export function assessmentError(
  framework: FrameworkSnapshot,
  answers: AssessmentAnswer[],
  submitting = false
): string {
  for (const criterion of framework.criteria) {
    const answer = answers.find((a) => a.criterionId === criterion.criterionId);
    if (!answer) return "Every criterion needs an answer.";
    const error = answerError(answer);
    if (error) return `${criterionLabel(criterion)}: ${error}`;
    if (answer.rank !== null && !framework.levels.some((level) => level.rank === answer.rank))
      return "Choose a configured level or Not assessed.";
    if (submitting && (answer.rank === null || !answer.narrative.trim()))
      return `${criterionLabel(criterion)}: choose a level and provide narrative before submitting.`;
  }
  return "";
}
export function validCalendarDate(value: string) {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
