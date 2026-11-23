import {
  buildAnalyticsInsights,
  type CapabilityAnalyticsCriterion,
  type CapabilityRoleAnalytics,
  type ProtectedCount,
} from "@nlistly/shared";
import { copy, framework, teamSnapshot } from "./helpers";
export const hidden: Extract<ProtectedCount, { state: "suppressed" }> = {
  state: "suppressed",
  reason: "complementary",
};
export const band = (lower: number): ProtectedCount => ({
  state: "band",
  lower,
  upper: lower + 4,
  unit: "employees",
});
export function analyticsCriterion(): CapabilityAnalyticsCriterion {
  return {
    criterionId: 30,
    code: "DEL",
    name: "Delivery <script> & long criterion name",
    criterionRevision: 1,
    scaleVersionId: 20,
    targetRank: 2,
    critical: true,
    desiredDepth: 20,
    quality: {
      applicable: hidden,
      stages: {
        validated: band(15),
        awaiting_approval: band(5),
        self_submitted: band(5),
        incompatible: band(5),
        revoked_source: band(5),
        not_assessed: band(5),
        availableEvidenceTotal: band(35),
      },
      validationYears: { state: "calendar_years", years: [2025, 2026] },
    },
    metrics: {
      validated: band(15),
      depth: band(10),
      observedGap: band(5),
      aboveBenchmark: band(5),
      sharedNeeds: band(5),
      anchorSteps: [{ stepsBelow: 1, count: band(5) }],
    },
  };
}
export function cohort(protectedData = false): CapabilityRoleAnalytics {
  const criterion = analyticsCriterion();
  if (protectedData) {
    criterion.quality.applicable = hidden;
    criterion.quality.validationYears = hidden;
    for (const key of Object.keys(criterion.quality.stages) as Array<
      keyof typeof criterion.quality.stages
    >)
      criterion.quality.stages[key] = hidden;
    criterion.metrics = {
      validated: hidden,
      depth: hidden,
      observedGap: hidden,
      aboveBenchmark: hidden,
      sharedNeeds: hidden,
      anchorSteps: [{ stepsBelow: 1, count: hidden }],
    };
  }
  return {
    state: "configured",
    role: { id: 1, name: "ENG-1", competencyId: 10 },
    headcount: 40,
    benchmarkRevision: 3,
    framework: { id: 40, revision: 2, state: "retired", snapshot: copy(framework) },
    quality: {
      state: "configured",
      denominator: "applicable_person_criterion_pairs",
      includedCriteria: 1,
      applicable: hidden,
    },
    criteria: [criterion],
    insights: buildAnalyticsInsights([criterion], { teamId: 7, roleId: 1, benchmarkRevision: 3 }),
    caveats: ["Recorded evidence is not capacity."],
  };
}
export function analyticalTeam(protectedData = false) {
  const team = copy(teamSnapshot);
  team.analytics.roleCohorts = [
    cohort(protectedData),
    ...team.analytics.roleCohorts.map((c) => ({
      ...c,
      role: { ...c.role, id: 2, name: "Unconfigured role" },
    })),
  ];
  team.analytics.roleCohorts[1]!.headcount = 6;
  team.coverage = {
    activeEmployees: 47,
    withRole: 46,
    requiredQualificationRecognised: 18,
    requiredQualificationNotRecorded: 28,
    roleless: 1,
  };
  team.matrix.employees = Array.from({ length: 47 }, (_, index) => ({
    id: index + 1,
    firstName: "Employee",
    lastName: String(index + 1),
    role:
      index < 46
        ? {
            id: index < 40 ? 1 : 2,
            name: index < 40 ? "ENG-1" : "Unconfigured role",
            title: "Software role",
            competencyId: 10,
          }
        : null,
    activeCompetencyIds: index < 18 ? [10] : [],
  }));
  return team;
}
