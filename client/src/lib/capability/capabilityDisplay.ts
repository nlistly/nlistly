import type {
  AssessmentAnswer,
  FrameworkSnapshot,
  CapabilityParticipant,
  ReviewRoutingBlocker,
  ReviewState,
} from "@nlistly/shared";
import { assessmentError } from "./capabilityForms";
export const reviewStates: ReviewState[] = [
  "draft",
  "self_submitted",
  "reviewer_submitted",
  "approved",
  "rejected",
  "withdrawn",
];
export const reviewStateLabels: Record<ReviewState, string> = {
  draft: "Draft",
  self_submitted: "Self submitted",
  reviewer_submitted: "Reviewer submitted",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};
export const routingLabels: Record<ReviewRoutingBlocker, string> = {
  line_manager_missing: "Line manager missing",
  line_manager_unavailable: "Line manager unavailable",
  discipline_lead_missing: "Discipline lead missing",
  discipline_lead_unavailable: "Discipline lead unavailable",
  participant_conflict: "Participant conflict - appointment change required",
  subject_unavailable: "Subject unavailable",
};
export function participantName(person: CapabilityParticipant | null) {
  return person ? `${person.firstName} ${person.lastName}` : "Not assigned";
}

export function capabilityStateLabel(state: string): string {
  const words = state.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
export function capabilityStateColor(state: string): string {
  if (["approved", "completed", "recognised", "published", "active"].includes(state))
    return "success";
  if (["rejected", "revoked"].includes(state)) return "error";
  if (["proposed", "submitted", "self_submitted", "reviewer_submitted"].includes(state))
    return "info";
  if (["in_progress", "acknowledged"].includes(state)) return "primary";
  return "secondary";
}
export function capabilityDate(value: string | null | undefined): string {
  if (!value) return "Not set";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Date unavailable"
    : new Intl.DateTimeFormat("en-AU", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      }).format(date);
}
/** Use submission validation, so a rating alone cannot imply a completed assessment. */
export function assessmentProgress(framework: FrameworkSnapshot, answers: AssessmentAnswer[]) {
  const total = framework.criteria.length;
  const complete = framework.criteria.filter(
    (criterion) => !assessmentError({ ...framework, criteria: [criterion] }, answers, true)
  ).length;
  return { complete, total, percentage: total ? Math.round((complete / total) * 100) : 0 };
}
