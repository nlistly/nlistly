import type { Request } from "express";
import { describe, expect, it, vi } from "vitest";
import { createDepartmentScopeReviewBinding } from "../departmentScopeReview.js";

describe("department scope review binding", () => {
  it("binds the review to the exact account, numeric actor, subject, revision and session", async () => {
    const actorId = vi.fn(async () => 42);
    let username = "actor";
    const binding = createDepartmentScopeReviewBinding("fixture-secret", () => username, actorId);
    const request = { sessionID: "fixture-session-one" } as Request;
    const review = binding.issue(request, 7, { actorEmployeeId: 42, revision: 17 });
    expect(review).toEqual({
      revision: 17,
      actorEmployeeId: 42,
      binding: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    await expect(binding.verify(request, 7, review)).resolves.toBeUndefined();
    actorId.mockClear();
    const conflict = { status: 409, code: "org_scope_review_identity_conflict" };
    await expect(binding.verify(request, 8, review)).rejects.toMatchObject(conflict);
    await expect(binding.verify(request, 7, { ...review, revision: 18 })).rejects.toMatchObject(
      conflict
    );
    await expect(
      binding.verify(request, 7, { ...review, actorEmployeeId: 43 })
    ).rejects.toMatchObject(conflict);
    const replacement = { sessionID: "fixture-session-two" } as Request;
    await expect(binding.verify(replacement, 7, review)).rejects.toMatchObject(conflict);
    username = "Actor";
    await expect(binding.verify(request, 7, review)).rejects.toMatchObject(conflict);
    expect(actorId).not.toHaveBeenCalled();
    username = "actor";
    actorId.mockResolvedValueOnce(43);
    await expect(binding.verify(request, 7, review)).rejects.toMatchObject(conflict);
  });
});
