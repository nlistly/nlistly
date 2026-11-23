import type { Interview } from "@nlistly/shared";

/** Scheduling DTOs never carry summaries. A scoped detail response carries only its author's summary. */
export function interviewSummaryScope<T extends Interview>(
  interview: T,
  authorEmployeeId?: number
): T {
  return {
    ...interview,
    panelMembers: (interview.panelMembers ?? []).map((member) => ({
      id: member.id,
      firstName: member.firstName,
      lastName: member.lastName,
      namecode: member.namecode,
      published: member.published,
      finalSummary:
        authorEmployeeId !== undefined && member.id === authorEmployeeId
          ? member.finalSummary
          : null,
    })),
  };
}
