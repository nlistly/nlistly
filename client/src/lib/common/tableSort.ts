/** Register these row comparators as Vuetify sortRaw; sort receives cell values instead. */
import type { InterviewQuestion, InterviewWithPanelMemberInfo, Rar } from "@nlistly/shared";

export function interviewTypeKey(type: string | null | undefined): string {
  if (type === "technical") return "technical";
  if (type === "soft-skills") return "soft skills";
  return type ?? "";
}

export function compareInterviewType(
  a: InterviewWithPanelMemberInfo,
  b: InterviewWithPanelMemberInfo
): number {
  return interviewTypeKey(a.interviewType).localeCompare(interviewTypeKey(b.interviewType));
}

export function compareApplicantName(
  a: InterviewWithPanelMemberInfo,
  b: InterviewWithPanelMemberInfo
): number {
  const name = (row: InterviewWithPanelMemberInfo) =>
    `${row.applicantLastName ?? ""} ${row.applicantFirstName ?? ""}`;
  return name(a).localeCompare(name(b));
}

export function compareQuestionAppliesTo(a: InterviewQuestion, b: InterviewQuestion): number {
  const key = (row: InterviewQuestion) =>
    row.appliesToAllRoles ? "ALL ROLES" : row.roleNames.join(", ");
  return key(a).localeCompare(key(b));
}

export function compareRarQuantity(a: Rar, b: Rar): number {
  return (a.quantity ?? 0) - (b.quantity ?? 0);
}
