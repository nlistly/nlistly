import { describe, expect, it, vi } from "vitest";
import { createCapabilityReviewStore } from "../capabilityReviews.js";
import { createCapabilityDevelopmentStore } from "../capabilityDevelopment.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import type { db } from "../../index.js";

vi.mock("../../index.js", () => ({ db: undefined }));

function fixture(size: number) {
  const reviews = Array.from({ length: size }, (_, index) => ({
    id: index + 1,
    employeeId: 1,
    reviewerEmployeeId: 2,
    approverEmployeeId: 3,
    competencyId: 10,
    frameworkVersionId: 11,
    version: index + 1,
    state: "draft",
    decisionReason: "PRIVATE_DECISION",
    belowTargetCriterionIds: [99],
  }));
  const people = [
    "subject",
    "reviewer",
    "approver",
    "admin",
    "unrelated",
    "disabled",
    "roleless",
  ].map((name, index) => ({
    id: index + 1,
    namecode: name,
    firstName: "Synthetic",
    lastName: name,
    securityRole: name === "admin" ? "admin" : name === "roleless" ? null : "user",
    disabled: name === "disabled",
    competencyId: null,
  }));
  const memory = memoryDatabase({
    employees: people,
    competency_reviews: reviews,
    competency_framework_versions: [
      {
        id: 11,
        state: "retired",
        snapshot: {
          competencyName: "Pinned qualification",
          disciplineId: 12,
          disciplineName: "Historical discipline",
        },
      },
    ],
    competency_assessments: [{ reviewId: 999, answers: [{ narrative: "PRIVATE_ASSESSMENT" }] }],
  });
  return {
    ...memory,
    store: createCapabilityReviewStore(memory.database as unknown as typeof db),
    reviews,
  };
}

describe("batched capability review metadata", () => {
  it.each(["subject", "reviewer", "approver", "admin", "unrelated"])(
    "keeps %s visibility participant-only",
    async (username) => {
      const f = fixture(2);
      f.rows.competency_reviews!.push({
        ...f.reviews[0],
        id: 99,
        employeeId: 5,
        reviewerEmployeeId: null,
        approverEmployeeId: null,
      });
      const rows = await f.store.listReviews(username);
      expect(rows.map((row) => row.id)).toEqual(
        username === "unrelated" ? [99] : username === "admin" ? [] : [1, 2]
      );
      expect(JSON.stringify(rows)).not.toMatch(
        /PRIVATE_|decisionReason|answers|assessments|belowTargetCriterionIds/
      );
    }
  );

  it("keeps pinned historical labels and the whitelisted summary fields", async () => {
    const f = fixture(1);
    expect(await f.store.listReviews("subject")).toEqual([
      {
        id: 1,
        employeeId: 1,
        reviewerEmployeeId: 2,
        approverEmployeeId: 3,
        competencyId: 10,
        frameworkVersionId: 11,
        version: 1,
        state: "draft",
        subject: { id: 1, firstName: "Synthetic", lastName: "subject" },
        reviewer: { id: 2, firstName: "Synthetic", lastName: "reviewer" },
        approver: { id: 3, firstName: "Synthetic", lastName: "approver" },
        competencyName: "Pinned qualification",
        disciplineId: 12,
        disciplineName: "Historical discipline",
        routingBlockers: [],
        nextActor: "subject",
      },
    ]);
  });

  it.each([
    [null, null, "draft", ["line_manager_missing", "discipline_lead_missing"], "routing"],
    [6, 7, "draft", ["line_manager_unavailable", "discipline_lead_unavailable"], "routing"],
    [99, 3, "draft", ["line_manager_unavailable"], "routing"],
    [2, 2, "draft", ["participant_conflict"], "routing"],
    [1, 3, "draft", ["participant_conflict"], "routing"],
    [2, 3, "self_submitted", [], "reviewer"],
    [2, 3, "reviewer_submitted", [], "approver"],
    [6, 7, "approved", [], null],
  ] as const)(
    "preserves routing for reviewer %s, approver %s and state %s",
    async (reviewer, approver, state, blockers, nextActor) => {
      const f = fixture(1);
      Object.assign(f.rows.competency_reviews![0]!, {
        reviewerEmployeeId: reviewer,
        approverEmployeeId: approver,
        state,
      });
      const [row] = await f.store.listReviews("subject");
      expect(row).toMatchObject({ routingBlockers: blockers, nextActor });
      expect(row!.reviewer?.id ?? null).toBe(reviewer === 99 ? null : reviewer);
      expect(row!.approver?.id ?? null).toBe(approver);
    }
  );

  it("fails closed when a pinned framework is missing", async () => {
    const f = fixture(1);
    f.rows.competency_framework_versions!.length = 0;
    await expect(f.store.listReviews("subject")).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
  });

  it("also batches the shared own-development review summaries", async () => {
    const f = fixture(25);
    const select = vi.spyOn(f.database, "select");
    const development = createCapabilityDevelopmentStore(f.database as unknown as typeof db);
    const result = await development.me("subject");
    expect(select).toHaveBeenCalledTimes(10);
    expect(result).toMatchObject({
      employeeId: 1,
      targets: [],
      actions: [],
      activeAwards: [],
      primaryCompetencyId: null,
    });
    expect(result.reviews).toEqual(await f.store.listReviews("subject"));
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_|decisionReason|answers|assessments/);
  });
});
