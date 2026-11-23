/** Minimal read-only job context for a current, valid interview panelist.
 * This is deliberately not a Rar: no ownership, free text, links or applicants.
 */
export type InterviewJobSummary = {
  interviewId: number;
  rarId: number;
  req: string | null;
  roleName: string;
  roleTitle: string;
  departmentName: string;
  locationName: string;
  statusName: string;
  quantity: number;
};
