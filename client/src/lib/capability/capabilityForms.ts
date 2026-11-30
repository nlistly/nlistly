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
type AssessmentIssue = {
  field: "rating" | "narrative" | "reference";
  referenceIndex?: number;
  message: string;
};
function answerIssue(answer: AssessmentAnswer): AssessmentIssue | null {
  if (answer.narrative.length > 4000)
    return { field: "narrative", message: "Narrative must be at most 4000 characters." };
  const invalidLink = answer.links.findIndex((link) => !safeEvidenceLink(link));
  if (answer.links.length > 10 || invalidLink !== -1)
    return {
      field: "reference",
      referenceIndex: invalidLink === -1 ? 10 : invalidLink,
      message: "Use at most 10 reference links, each at most 2000 characters.",
    };
  return null;
}
export function answerError(answer: AssessmentAnswer): string {
  return answerIssue(answer)?.message ?? "";
}
export function assessmentAnswerIssue(
  framework: FrameworkSnapshot,
  answer: AssessmentAnswer | undefined,
  submitting = false
): AssessmentIssue | null {
  if (!answer) return { field: "rating", message: "Every criterion needs an answer." };
  const issue = answerIssue(answer);
  if (issue) return issue;
  if (answer.rank !== null && !framework.levels.some((level) => level.rank === answer.rank))
    return { field: "rating", message: "Choose a configured level or Not assessed." };
  if (submitting && (answer.rank === null || !answer.narrative.trim()))
    return {
      field: answer.rank === null ? "rating" : "narrative",
      message: "choose a level and provide narrative before submitting.",
    };
  return null;
}
export function assessmentError(
  framework: FrameworkSnapshot,
  answers: AssessmentAnswer[],
  submitting = false
): string {
  for (const criterion of framework.criteria) {
    const answer = answers.find((a) => a.criterionId === criterion.criterionId);
    const issue = assessmentAnswerIssue(framework, answer, submitting);
    if (issue) {
      if (!answer || (issue.field === "rating" && answer.rank !== null)) return issue.message;
      return `${criterionLabel(criterion)}: ${issue.message}`;
    }
  }
  return "";
}
export function validCalendarDate(value: string) {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
