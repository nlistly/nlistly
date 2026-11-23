import { describe, expect, it } from "vitest";
import * as capability from "@nlistly/shared";

const framework: capability.FrameworkSnapshot = {
  competencyId: 101,
  competencyName: "Software Engineer I",
  disciplineId: 10,
  disciplineName: "Software",
  scaleVersionId: 1,
  levels: [
    { rank: 1, label: "Assisted" },
    { rank: 2, label: "Independent" },
  ],
  criteria: [
    {
      criterionId: 501,
      criterionRevision: 1,
      name: "Design",
      description: "Explain design decisions",
      targetRank: 2,
      anchors: [
        { rank: 1, text: "Explains with support" },
        { rank: 2, text: "Explains independently" },
      ],
    },
  ],
};
const answer = (rank: number | null): capability.AssessmentAnswer => ({
  criterionId: 501,
  rank,
  narrative: "Design evidence",
  links: [],
});

describe("capability domain", () => {
  it("requires three different review participants", () => {
    expect(
      capability.distinctReviewParticipants({
        employeeId: 1,
        reviewerEmployeeId: 2,
        approverEmployeeId: 3,
      })
    ).toBe(true);
    expect(
      capability.distinctReviewParticipants({
        employeeId: 1,
        reviewerEmployeeId: 3,
        approverEmployeeId: 3,
      })
    ).toBe(false);
    expect(
      capability.distinctReviewParticipants({
        employeeId: 1,
        reviewerEmployeeId: null,
        approverEmployeeId: 3,
      })
    ).toBe(false);
    expect(
      capability.distinctReviewParticipants({
        employeeId: 1,
        reviewerEmployeeId: 1,
        approverEmployeeId: 3,
      })
    ).toBe(false);
    expect(
      capability.distinctReviewParticipants({
        employeeId: 1,
        reviewerEmployeeId: 2,
        approverEmployeeId: 1,
      })
    ).toBe(false);
  });
  it("requires the exact active qualification", () => {
    expect(
      capability.qualificationReadiness(101, [{ competencyId: 102, revokedAt: null }]).state
    ).toBe("not_recorded");
    expect(
      capability.qualificationReadiness(101, [{ competencyId: 101, revokedAt: null }]).state
    ).toBe("recognised");
    expect(
      capability.qualificationReadiness(101, [
        { competencyId: 101, revokedAt: "2026-11-01T00:00:00Z" },
      ]).state
    ).toBe("not_recorded");
    expect(capability.qualificationReadiness(null, []).state).toBe("no_requirement");
  });
  it("keeps drafts author-only and submissions assignment-scoped", () => {
    const participants = { employeeId: 1, reviewerEmployeeId: 2, approverEmployeeId: 3 };
    const draft = { authorEmployeeId: 2, submittedAt: null, supersededAt: null };
    expect(capability.mayReadAssessment(2, participants, draft)).toBe(true);
    expect(capability.mayReadAssessment(1, participants, draft)).toBe(false);
    expect(capability.mayReadAssessment(3, participants, draft)).toBe(false);
    expect(
      capability.mayReadAssessment(4, participants, {
        ...draft,
        submittedAt: "2026-11-01T00:00:00Z",
      })
    ).toBe(false);
    expect(
      capability.mayReadAssessment(1, participants, {
        ...draft,
        submittedAt: "2026-11-01T00:00:00Z",
      })
    ).toBe(true);
  });
  it("shares submitted assessments with each current participant only", () => {
    const participants = { employeeId: 1, reviewerEmployeeId: 2, approverEmployeeId: 3 };
    const submitted = {
      authorEmployeeId: 1,
      submittedAt: "2026-11-01T00:00:00Z",
      supersededAt: null,
    };
    for (const actorEmployeeId of [1, 2, 3]) {
      expect(capability.mayReadAssessment(actorEmployeeId, participants, submitted)).toBe(true);
    }
    expect(capability.mayReadAssessment(4, participants, submitted)).toBe(false);
    expect(capability.mayReadAssessment(1, participants, { ...submitted, submittedAt: null })).toBe(
      true
    );
    expect(capability.mayReadAssessment(2, participants, { ...submitted, submittedAt: null })).toBe(
      false
    );
  });
  it("removes reassigned reviewers' access even to their own assessments", () => {
    const participants = { employeeId: 1, reviewerEmployeeId: 4, approverEmployeeId: 3 };
    const formerReviewerDraft = { authorEmployeeId: 2, submittedAt: null, supersededAt: null };
    expect(capability.mayReadAssessment(2, participants, formerReviewerDraft)).toBe(false);
    expect(capability.mayReadAssessment(4, participants, formerReviewerDraft)).toBe(false);
    expect(
      capability.mayReadAssessment(2, participants, {
        ...formerReviewerDraft,
        submittedAt: "2026-11-01T00:00:00Z",
      })
    ).toBe(false);
  });
  it("withholds superseded assessments from every participant including the author", () => {
    const participants = { employeeId: 1, reviewerEmployeeId: 2, approverEmployeeId: 3 };
    const superseded = {
      authorEmployeeId: 2,
      submittedAt: null,
      supersededAt: "2026-11-01T00:00:00Z",
    };
    for (const actorEmployeeId of [1, 2, 3, 4]) {
      expect(capability.mayReadAssessment(actorEmployeeId, participants, superseded)).toBe(false);
      expect(
        capability.mayReadAssessment(actorEmployeeId, participants, {
          ...superseded,
          submittedAt: "2026-10-31T00:00:00Z",
        })
      ).toBe(false);
    }
  });
  it("requires justification for below-target approval", () => {
    const assessment = capability.assessReviewerAnswers(framework, [answer(1)]);
    expect(assessment.complete).toBe(true);
    expect(assessment.belowTargetCriterionIds).toEqual([501]);
    expect(capability.approvalAllowed(assessment, "  ")).toBe(false);
    expect(
      capability.approvalAllowed(assessment, "Accepted contextual evidence documented by the lead")
    ).toBe(true);
  });
  it("never treats an unassessed criterion as a justified target exception", () => {
    const assessment = capability.assessReviewerAnswers(framework, [answer(null)]);
    expect(assessment.complete).toBe(false);
    expect(assessment.missingCriterionIds).toEqual([501]);
    expect(assessment.belowTargetCriterionIds).toEqual([]);
    expect(capability.approvalAllowed(assessment, "Approve anyway")).toBe(false);
  });
  it("allows complete at-or-above-target ratings without an exception reason", () => {
    const atTarget = capability.assessReviewerAnswers(framework, [answer(2)]);
    expect(atTarget).toEqual({
      complete: true,
      missingCriterionIds: [],
      belowTargetCriterionIds: [],
      duplicateCriterionIds: [],
      unknownCriterionIds: [],
    });
    expect(capability.approvalAllowed(atTarget, "")).toBe(true);
    const lowerTarget = { ...framework, criteria: [{ ...framework.criteria[0]!, targetRank: 1 }] };
    const aboveTarget = capability.assessReviewerAnswers(lowerTarget, [answer(2)]);
    expect(aboveTarget.belowTargetCriterionIds).toEqual([]);
    expect(capability.approvalAllowed(aboveTarget, " \n\t")).toBe(true);
  });
  it("requires an exact snapshot scale rank for every reviewer criterion", () => {
    for (const rank of [null, -1, 0, 1.5, 3, Number.NaN, Number.POSITIVE_INFINITY]) {
      const assessment = capability.assessReviewerAnswers(framework, [answer(rank)]);
      expect(assessment.complete).toBe(false);
      expect(assessment.missingCriterionIds).toEqual([501]);
      expect(assessment.belowTargetCriterionIds).toEqual([]);
      expect(capability.approvalAllowed(assessment, "Documented exception")).toBe(false);
    }
    expect(capability.assessReviewerAnswers(framework, []).missingCriterionIds).toEqual([501]);
  });
  it("requires a nonempty framework and a valid answer for each criterion", () => {
    const multipleCriteria = {
      ...framework,
      criteria: [...framework.criteria, { ...framework.criteria[0]!, criterionId: 502 }],
    };
    const partial = capability.assessReviewerAnswers(multipleCriteria, [answer(1)]);
    expect(partial.missingCriterionIds).toEqual([502]);
    expect(partial.belowTargetCriterionIds).toEqual([501]);
    expect(capability.approvalAllowed(partial, "Documented exception")).toBe(false);
    const empty = capability.assessReviewerAnswers({ ...framework, criteria: [] }, []);
    expect(empty.complete).toBe(false);
    expect(capability.approvalAllowed(empty, "Documented exception")).toBe(false);
  });
  it("reports duplicate and unknown criterion IDs once and blocks justified approval", () => {
    const assessment = capability.assessReviewerAnswers(framework, [
      answer(2),
      answer(2),
      answer(1),
      { ...answer(2), criterionId: 999 },
      { ...answer(null), criterionId: 999 },
    ]);
    expect(assessment.duplicateCriterionIds).toEqual([501, 999]);
    expect(assessment.unknownCriterionIds).toEqual([999]);
    expect(assessment.missingCriterionIds).toEqual([]);
    expect(assessment.complete).toBe(false);
    expect(capability.approvalAllowed(assessment, "Documented exception")).toBe(false);
    expect(capability.assessReviewerAnswers(framework, [answer(null), answer(2)]).complete).toBe(
      false
    );
  });
  it("preserves reviewer ratings and reports gaps in framework order", () => {
    const multipleCriteria = {
      ...framework,
      criteria: [...framework.criteria, { ...framework.criteria[0]!, criterionId: 502 }],
    };
    const answers = [{ ...answer(1), criterionId: 502 }, answer(1)];
    const beforeFramework = structuredClone(multipleCriteria);
    const beforeAnswers = structuredClone(answers);
    const assessment = capability.assessReviewerAnswers(multipleCriteria, answers);
    expect(assessment.complete).toBe(true);
    expect(assessment.belowTargetCriterionIds).toEqual([501, 502]);
    expect(capability.approvalAllowed(assessment, " \n\t")).toBe(false);
    expect(capability.approvalAllowed(assessment, "Accepted contextual evidence")).toBe(true);
    expect(multipleCriteria).toEqual(beforeFramework);
    expect(answers).toEqual(beforeAnswers);
  });
  it("marks absent or incompatible criterion and scale evidence as not assessed", () => {
    const criterion = framework.criteria[0]!;
    const observation = { criterionId: 501, criterionRevision: 1, scaleVersionId: 1, rank: 2 };
    for (const incompatible of [
      null,
      { ...observation, criterionId: 502 },
      { ...observation, scaleVersionId: 2 },
      { ...observation, criterionRevision: 2 },
    ]) {
      expect(capability.criterionGap(criterion, 1, incompatible)).toEqual({
        state: "not_assessed",
        targetRank: 2,
        rank: null,
      });
    }
  });
  it("compares compatible criterion evidence without changing its recorded rank", () => {
    const criterion = framework.criteria[0]!;
    const observation = { criterionId: 501, criterionRevision: 1, scaleVersionId: 1, rank: 1 };
    const beforeCriterion = structuredClone(criterion);
    const beforeObservation = structuredClone(observation);
    expect(capability.criterionGap(criterion, 1, observation)).toEqual({
      state: "below_target",
      targetRank: 2,
      rank: 1,
    });
    expect(capability.criterionGap(criterion, 1, { ...observation, rank: 2 })).toEqual({
      state: "at_or_above_target",
      targetRank: 2,
      rank: 2,
    });
    expect(
      capability.criterionGap({ ...criterion, targetRank: 1 }, 1, { ...observation, rank: 2 })
    ).toEqual({
      state: "at_or_above_target",
      targetRank: 1,
      rank: 2,
    });
    expect(criterion).toEqual(beforeCriterion);
    expect(observation).toEqual(beforeObservation);
  });
  it("suppresses private aggregates below the minimum team size", () => {
    expect(capability.privateTeamAggregatesVisible(4)).toBe(false);
    expect(capability.privateTeamAggregatesVisible(5)).toBe(true);
  });
  it("rejects exception bindings when any subject role or requirement field differs", () => {
    const binding: capability.AssignmentExceptionBinding = {
      employeeId: 1,
      startingRoleId: 10,
      startingRoleRevision: 2,
      targetRoleId: 20,
      requiredCompetencyId: 101,
      requiredCompetencyRevision: 3,
    };
    const approved = { ...binding, state: "approved" };
    const mismatches: capability.AssignmentExceptionBinding[] = [
      { ...binding, employeeId: 2 },
      { ...binding, startingRoleId: 11 },
      { ...binding, startingRoleId: null },
      { ...binding, startingRoleRevision: 4 },
      { ...binding, targetRoleId: 21 },
      { ...binding, requiredCompetencyId: 102 },
      { ...binding, requiredCompetencyRevision: 5 },
    ];
    expect(capability.exceptionBindingMatches(approved, binding)).toBe(true);
    for (const current of mismatches) {
      expect(capability.exceptionBindingMatches(approved, current)).toBe(false);
    }
    expect(capability.exceptionBindingMatches({ ...approved, startingRoleId: null }, binding)).toBe(
      false
    );
  });
  it("requires approved exception state without mutating or consuming the binding", () => {
    const binding = {
      employeeId: 1,
      startingRoleId: null,
      startingRoleRevision: 1,
      targetRoleId: 20,
      requiredCompetencyId: 101,
      requiredCompetencyRevision: 1,
    };
    for (const state of [
      "pending",
      "declined",
      "withdrawn",
      "consumed",
      "invalidated",
      "unknown",
      "",
    ]) {
      expect(capability.exceptionBindingMatches({ ...binding, state }, binding)).toBe(false);
    }
    const approved = { ...binding, state: "approved" };
    const beforeBinding = structuredClone(binding);
    const beforeApproved = structuredClone(approved);
    expect(capability.exceptionBindingMatches(approved, binding)).toBe(true);
    expect(binding).toEqual(beforeBinding);
    expect(approved).toEqual(beforeApproved);
  });
});
