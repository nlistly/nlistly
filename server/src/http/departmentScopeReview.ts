import { createHmac, timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import type { DepartmentScopeReview } from "@nlistly/shared";
import { CapabilityError } from "../features/capability/capabilityError.js";

type ReviewAuthority = Omit<DepartmentScopeReview, "binding">;

export function createDepartmentScopeReviewBinding(
  secret: string,
  username: (request: Request) => string,
  actorId: (request: Request) => Promise<number | undefined>
) {
  function sign(request: Request, employeeId: number, review: ReviewAuthority) {
    return createHmac("sha256", secret)
      .update(
        JSON.stringify([
          "nlistly:department-scope-review:v1",
          request.sessionID,
          username(request),
          review.actorEmployeeId,
          employeeId,
          review.revision,
        ])
      )
      .digest("base64url");
  }

  return {
    issue(request: Request, employeeId: number, review: ReviewAuthority): DepartmentScopeReview {
      return { ...review, binding: sign(request, employeeId, review) };
    },
    async verify(request: Request, employeeId: number, review: DepartmentScopeReview) {
      const expected = Buffer.from(sign(request, employeeId, review));
      const actual = Buffer.from(review.binding);
      if (
        !request.sessionID ||
        actual.length !== expected.length ||
        !timingSafeEqual(actual, expected) ||
        (await actorId(request)) !== review.actorEmployeeId
      )
        throw new CapabilityError(
          409,
          "org_scope_review_identity_conflict",
          "The signed-in session changed. Reopen the editor and review department scopes again."
        );
    },
  };
}

export type DepartmentScopeReviewBinding = ReturnType<typeof createDepartmentScopeReviewBinding>;
