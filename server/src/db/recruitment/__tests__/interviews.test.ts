import { describe, expect, it, vi } from "vitest";
import { selectApplicableQuestionIds } from "../interviews.js";

vi.mock("../../index.js", () => ({ db: undefined }));

// Snapshot only active questions of the interview type that apply to the applicant's role.
describe("selectApplicableQuestionIds", () => {
  const bank = [
    { id: 1, appliesToAllRoles: true, active: true },
    { id: 2, appliesToAllRoles: false, active: true },
    { id: 3, appliesToAllRoles: true, active: false },
    { id: 4, appliesToAllRoles: false, active: false },
  ];
  const links = [
    { questionId: 2, roleId: 7 },
    { questionId: 4, roleId: 7 },
  ];

  it("takes applies-to-all-role and role-linked questions, in bank order", () => {
    expect(selectApplicableQuestionIds(bank, links, 7)).toEqual([1, 2]);
  });

  it("never takes a disabled question", () => {
    const ids = selectApplicableQuestionIds(bank, links, 7);
    expect(ids).not.toContain(3);
    expect(ids).not.toContain(4);
  });

  it("excludes a question linked only to another role", () => {
    expect(selectApplicableQuestionIds(bank, links, 99)).toEqual([1]);
  });

  it("returns an empty set when nothing active applies", () => {
    const disabledOnly = [{ id: 3, appliesToAllRoles: true, active: false }];
    expect(selectApplicableQuestionIds(disabledOnly, [], 7)).toEqual([]);
  });
});
