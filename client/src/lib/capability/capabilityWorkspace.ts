import type { CapabilityContext, CapabilityReviewSummary } from "@nlistly/shared";

export type CapabilityWorkspace = "personal" | "manager" | "lead";

export function reviewComplete(review: CapabilityReviewSummary): boolean {
  return ["approved", "rejected", "withdrawn"].includes(review.state);
}

export function reviewInWorkspace(
  review: CapabilityReviewSummary,
  workspace: CapabilityWorkspace,
  actor: CapabilityContext
): boolean {
  if (workspace === "manager") return review.reviewerEmployeeId === actor.employeeId;
  if (workspace === "lead")
    return (
      review.approverEmployeeId === actor.employeeId &&
      (reviewComplete(review) || actor.disciplineIds.includes(review.disciplineId))
    );
  return review.employeeId === actor.employeeId;
}

export function reviewNeedsAttention(
  review: CapabilityReviewSummary,
  workspace: CapabilityWorkspace,
  actor: CapabilityContext
): boolean {
  if (!reviewInWorkspace(review, workspace, actor) || reviewComplete(review)) return false;
  if (workspace === "manager")
    return (
      review.state === "self_submitted" &&
      review.nextActor === "reviewer" &&
      !review.routingBlockers.length
    );
  if (workspace === "lead")
    return (
      actor.disciplineIds.includes(review.disciplineId) &&
      (review.nextActor === "routing" || review.nextActor === "approver")
    );
  return review.state === "draft";
}

export function reviewActionLabel(
  review: CapabilityReviewSummary,
  workspace: CapabilityWorkspace,
  actor: CapabilityContext
): string {
  if (!reviewNeedsAttention(review, workspace, actor)) return "View review";
  if (workspace === "manager") return "Assess review";
  if (workspace === "lead")
    return review.nextActor === "routing" ? "Check routing" : "Make decision";
  return "Continue self-assessment";
}

export function capabilityWorkspace(path: string, requested?: unknown): CapabilityWorkspace {
  if (path.startsWith("/capability/discipline")) return "lead";
  if (
    path === "/capability/team" ||
    path.startsWith("/capability/team/") ||
    path.startsWith("/capability/teams/")
  )
    return "manager";
  if (
    /^\/capability\/reviews\/[^/]+$/.test(path) &&
    (requested === "manager" || requested === "lead")
  )
    return requested;
  return "personal";
}

export function capabilityReviewLink(id: number, workspace: CapabilityWorkspace): string {
  return `/capability/reviews/${id}${workspace === "manager" || workspace === "lead" ? `?workspace=${workspace}` : ""}`;
}
