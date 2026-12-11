import { actionScope } from "../scope/actionScope.js";
import { and, eq, gte, inArray, lt, ne, or, sql, type SQL } from "drizzle-orm";
import {
  CLOSED_RAR_STAGE,
  FINAL_ASSESSMENT_STATE,
  interviewReviewStages,
  type EmailEventType,
  type OrgScopeSnapshot,
  type SecurityRole,
} from "@nlistly/shared";
import {
  employees,
  interviewPanelMembers,
  interviews,
  interviewTypes,
  rarRecruiters,
  rarStatuses,
  rars,
  workflowStates,
} from "../schema.js";
import { rarScopePredicate } from "../organisation/organisation.js";
import { operationalPanelIdentityPredicate } from "../scope/operationalScope.js";
import { offerResponsibilityPredicate, offerUpdatesPredicate } from "./offerTasks.js";

export const notificationMinimumRole: Record<EmailEventType, SecurityRole> = {
  induction_work: "induction",
  screen_cvs: "recruiter",
  review_results: "manager",
  final_assessments: "manager",
  offer_updates: "recruiter",
  panel_assigned: "user",
  publish_notes: "user",
};

/** Shared Home/reminder predicates. RAR lifecycle gates screening only;
 * notification generation must not change sibling actions' outstanding-work rules. */
export function screenCvsPredicate(): SQL {
  return and(eq(workflowStates.name, "New"), ne(rarStatuses.stage, CLOSED_RAR_STAGE))!;
}
export function finalAssessmentsPredicate(): SQL {
  return eq(workflowStates.name, FINAL_ASSESSMENT_STATE);
}
function interviewUndecidedPredicate(): SQL {
  return sql`not exists (select 1 from interview_review_decisions d where d."interviewId" = ${interviews.id})`;
}
export function upcomingPredicate(employeeId: number, now: Date): SQL {
  // This is eligibility for a receiver's own panel task, not a manager-review
  // conflict-of-interest policy or a repair of retained legacy membership.
  return and(
    eq(interviewPanelMembers.employeeId, employeeId),
    eq(interviewPanelMembers.published, false),
    gte(interviews.scheduledAt, now),
    operationalPanelIdentityPredicate(interviews.id, employeeId),
    interviewUndecidedPredicate()
  )!;
}
export function publishNotesPredicate(employeeId: number, now: Date): SQL {
  return and(
    eq(interviewPanelMembers.employeeId, employeeId),
    eq(interviewPanelMembers.published, false),
    lt(interviews.scheduledAt, now),
    operationalPanelIdentityPredicate(interviews.id, employeeId),
    interviewUndecidedPredicate()
  )!;
}
export function reviewResultsPredicate(): SQL {
  return and(
    inArray(interviewTypes.name, Object.keys(interviewReviewStages)),
    sql`exists (select 1 from interview_panel_members pm1 where pm1."interviewId" = ${interviews.id})`,
    or(
      sql`not exists (select 1 from interview_panel_members pm2 where pm2."interviewId" = ${interviews.id} and pm2.published = false)`,
      sql`exists (select 1 from interview_review_overrides ro where ro."interviewId" = ${interviews.id})`
    ),
    interviewUndecidedPredicate()
  )!;
}

/** Responsibility is NOT visibility: a broader unit/reporting grant never
 * subscribes an employee to another person's work. Apply before aggregation. */
export function notificationResponsibilityPredicate(type: EmailEventType, employeeId: number): SQL {
  switch (type) {
    case "induction_work":
      return sql`false`;
    case "offer_updates":
      return offerResponsibilityPredicate(employeeId);
    case "screen_cvs":
      return sql`exists (select 1 from ${rarRecruiters} where ${and(eq(rarRecruiters.rarId, rars.id), eq(rarRecruiters.employeeId, employeeId))})`;
    case "review_results":
    case "final_assessments":
      return eq(rars.hiringManagerEmployeeId, employeeId);
    case "panel_assigned":
    case "publish_notes":
      return eq(interviewPanelMembers.employeeId, employeeId);
  }
}
export function notificationOutstandingPredicate(
  type: EmailEventType,
  employeeId: number,
  now: Date
): SQL {
  switch (type) {
    case "induction_work":
      return sql`false`;
    case "offer_updates":
      return offerUpdatesPredicate(employeeId);
    case "screen_cvs":
      return screenCvsPredicate();
    case "final_assessments":
      return finalAssessmentsPredicate();
    case "review_results":
      return reviewResultsPredicate();
    case "panel_assigned":
      return upcomingPredicate(employeeId, now);
    case "publish_notes":
      return publishNotesPredicate(employeeId, now);
  }
}
/** Candidates are themselves SQL-bound to an explicit role in this workflow;
 * this never loads a company-wide employee payload or infers an owner. */
export function notificationCandidatePredicate(type: EmailEventType): SQL {
  switch (type) {
    case "induction_work":
      return sql`false`;
    case "offer_updates":
      return sql`exists (select 1 from ${rars} where ${rars.hiringManagerEmployeeId} = ${employees.id}) or exists (select 1 from ${rarRecruiters} where ${rarRecruiters.employeeId} = ${employees.id})`;
    case "screen_cvs":
      return sql`exists (select 1 from ${rarRecruiters} where ${rarRecruiters.employeeId} = ${employees.id})`;
    case "review_results":
    case "final_assessments":
      return sql`exists (select 1 from ${rars} where ${rars.hiringManagerEmployeeId} = ${employees.id})`;
    case "panel_assigned":
    case "publish_notes":
      return sql`exists (select 1 from ${interviewPanelMembers} where ${interviewPanelMembers.employeeId} = ${employees.id})`;
  }
}
export function notificationScopePredicate(scope: OrgScopeSnapshot, type: EmailEventType): SQL {
  if (type === "induction_work") return sql`false`;
  const decision = type === "review_results" || type === "final_assessments";
  const managed = rarScopePredicate(
    type === "screen_cvs" || type === "offer_updates"
      ? actionScope(scope, "manage:applicants")
      : decision
        ? actionScope(scope, "manage:review-decisions")
        : scope,
    rars,
    !decision
  );
  // Current own-panel membership is a narrow interview workflow exception,
  // never a grant to browse its RAR, department, profiles or other interviews.
  return type === "panel_assigned" || type === "publish_notes"
    ? or(managed, eq(interviewPanelMembers.employeeId, scope.actorEmployeeId))!
    : managed;
}
