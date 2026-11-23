import {
  hasPermission,
  mayReadAssessment,
  type CapabilityActor,
  type CapabilityAssessment,
  type CapabilityReview,
  type ReviewParticipants,
  type SecurityRole,
} from "@nlistly/shared";
import { CapabilityError } from "./capabilityError.js";

export type CapabilityEmployeeIdentity = {
  id: number;
  username: string | null;
  securityRole: SecurityRole | null;
  disabled: boolean;
};

/** username must come from the authenticated session, never a request body. */
export async function resolveCapabilityActor(
  username: string | null,
  lookup: (username: string) => Promise<CapabilityEmployeeIdentity | undefined>
): Promise<CapabilityActor> {
  if (!username)
    throw new CapabilityError(401, "authentication_required", "Authentication required");
  let employee: CapabilityEmployeeIdentity | undefined;
  try {
    employee = await lookup(username);
  } catch {
    /* fail closed without exposing storage errors */
  }
  // Directory account names are case-insensitive, like the employee lookup.
  // Compare case only: do not trim or accept unrelated/accent-folded names.
  if (
    !employee ||
    employee.username?.toLowerCase() !== username.toLowerCase() ||
    employee.disabled ||
    !employee.securityRole ||
    !hasPermission(employee.securityRole, "view:capability")
  ) {
    throw new CapabilityError(403, "capability_access_denied", "Capability access denied");
  }
  return { employeeId: employee.id, username, securityRole: employee.securityRole };
}

export type CapabilityReviewRecord = Omit<CapabilityReview, "assessments">;
export type CapabilityAssessmentRecord = Omit<
  CapabilityAssessment,
  "submittedAt" | "supersededAt"
> & {
  submittedAt: Date | string | null;
  supersededAt: Date | string | null;
};
const instant = (value: Date | string | null): string | null =>
  value instanceof Date ? value.toISOString() : value;

export function requireReviewParticipant<T extends ReviewParticipants>(
  actor: CapabilityActor,
  review: T | undefined
): asserts review is T {
  if (
    !review ||
    ![review.employeeId, review.reviewerEmployeeId, review.approverEmployeeId].includes(
      actor.employeeId
    )
  ) {
    throw new CapabilityError(404, "not_found", "Record not found");
  }
}

/** Whitelist fields before serialisation; never spread storage rows into a response. */
export function projectCapabilityReview(
  actor: CapabilityActor,
  review: CapabilityReviewRecord | undefined,
  assessments: readonly CapabilityAssessmentRecord[]
): CapabilityReview {
  requireReviewParticipant(actor, review);
  return {
    id: review.id,
    employeeId: review.employeeId,
    reviewerEmployeeId: review.reviewerEmployeeId,
    approverEmployeeId: review.approverEmployeeId,
    competencyId: review.competencyId,
    frameworkVersionId: review.frameworkVersionId,
    state: review.state,
    version: review.version,
    assessments: assessments
      .filter(
        (row) =>
          row.reviewId === review.id &&
          mayReadAssessment(actor.employeeId, review, {
            authorEmployeeId: row.authorEmployeeId,
            submittedAt: instant(row.submittedAt),
            supersededAt: instant(row.supersededAt),
          })
      )
      .map((row) => ({
        id: row.id,
        reviewId: row.reviewId,
        phase: row.phase,
        authorEmployeeId: row.authorEmployeeId,
        version: row.version,
        submittedAt: instant(row.submittedAt),
        supersededAt: instant(row.supersededAt),
        answers: row.answers.map((answer) => ({
          criterionId: answer.criterionId,
          rank: answer.rank,
          narrative: answer.narrative,
          links: [...answer.links],
        })),
      })),
  };
}
