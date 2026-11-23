import type { InterviewWithPanelMemberInfo } from "@nlistly/shared";
import { withinDateRange } from "../common/dateRange";

/** Substring text, exact multi-selects, and inclusive viewer-local calendar dates. */
export type InterviewFilters = {
  applicant: string;
  dateFrom: string;
  dateTo: string;
  locationName: string[];
  roleName: string[];
  interviewType: string[];
  status: string[];
  panelMember: number[];
};

export const COMPLETE_STATUS = "complete";
export const PUBLISHED_STATUS = "published";
export const IN_PROGRESS_STATUS = "in-progress";

export function emptyInterviewFilters(): InterviewFilters {
  return {
    applicant: "",
    dateFrom: "",
    dateTo: "",
    locationName: [],
    roleName: [],
    interviewType: [],
    status: [],
    panelMember: [],
  };
}

export function interviewStatus(item: InterviewWithPanelMemberInfo): string {
  if (item.isComplete) return COMPLETE_STATUS;
  if (item.publishedCount > 0) return PUBLISHED_STATUS;
  return IN_PROGRESS_STATUS;
}

export function matchesInterviewFilters(
  interview: InterviewWithPanelMemberInfo,
  filters: InterviewFilters
): boolean {
  const term = filters.applicant?.trim().toLowerCase();
  if (term) {
    const applicant =
      `${interview.applicantFirstName ?? ""} ${interview.applicantLastName ?? ""}`.trim();
    if (!applicant.toLowerCase().includes(term)) return false;
  }

  if (!withinDateRange(interview.scheduledAt, filters.dateFrom, filters.dateTo)) return false;
  if (filters.locationName.length && !filters.locationName.includes(interview.locationName ?? ""))
    return false;
  if (filters.roleName.length && !filters.roleName.includes(interview.roleName ?? "")) return false;
  if (filters.interviewType.length && !filters.interviewType.includes(interview.interviewType))
    return false;
  if (filters.status.length && !filters.status.includes(interviewStatus(interview))) return false;
  if (
    filters.panelMember.length &&
    !(interview.panelMembers ?? []).some((member) => filters.panelMember.includes(member.id))
  )
    return false;
  return true;
}

export function filterInterviews(
  interviews: InterviewWithPanelMemberInfo[],
  filters: InterviewFilters
): InterviewWithPanelMemberInfo[] {
  const statusChosen = filters.status.length > 0;
  return interviews.filter(
    (interview) =>
      matchesInterviewFilters(interview, filters) && (statusChosen || !interview.isComplete)
  );
}

export function completedInterviewsHiddenByDefault(
  interviews: InterviewWithPanelMemberInfo[],
  filters: InterviewFilters
): number {
  if (filters.status.length > 0) return 0;
  return interviews.filter(
    (interview) => matchesInterviewFilters(interview, filters) && interview.isComplete
  ).length;
}
