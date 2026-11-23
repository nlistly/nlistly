import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import {
  ANALYTICS_LIMITATIONS,
  buildAnalyticsInsights,
  projectAnalyticsCriterion,
  protectCountPartition,
  type AnalyticsEvidenceCandidate,
  type CapabilityRoleAnalytics,
  type CapabilityTeamAnalytics,
} from "@nlistly/shared";
import type { db } from "../index.js";
import {
  capabilityCriteria,
  competencyAssessments,
  competencyFrameworkVersions,
  competencyReviews,
  employeeCompetencyAwards,
  employees,
  roles,
  roleCapabilitySettings,
} from "../schema.js";
import { readHistoricalObservations } from "../transfer/historicalObservations.js";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Internal reader: caller MUST authorise the line-managed team and pass its current
 * workforce from the SAME repeatable-read transaction. Four batched SELECTs,
 * including an empty cohort; no second connection or individual lookup API.
 */
export async function readTeamAnalytics(
  tx: Transaction,
  teamId: number,
  asAt: string,
  people: readonly { id: number; roleId: number | null }[]
): Promise<CapabilityTeamAnalytics> {
  const cohort = and(eq(employees.teamId, teamId), eq(employees.disabled, false));
  const bindings = await tx
    .selectDistinct({
      roleId: roles.id,
      name: roles.name,
      competencyId: roles.competencyId,
      benchmarkRevision: roleCapabilitySettings.analyticsBenchmarkRevision,
      settings: roleCapabilitySettings.analyticsBenchmarkSettings,
      frameworkId: competencyFrameworkVersions.id,
      revision: competencyFrameworkVersions.revision,
      state: competencyFrameworkVersions.state,
      snapshot: competencyFrameworkVersions.snapshot,
    })
    .from(roles)
    .innerJoin(employees, eq(employees.roleId, roles.id))
    .leftJoin(roleCapabilitySettings, eq(roleCapabilitySettings.roleId, roles.id))
    .leftJoin(
      competencyFrameworkVersions,
      and(
        eq(
          competencyFrameworkVersions.id,
          roleCapabilitySettings.analyticsBenchmarkFrameworkVersionId
        ),
        eq(competencyFrameworkVersions.competencyId, roles.competencyId)
      )
    )
    .where(cohort)
    .orderBy(asc(roles.id));
  // Whitelisted internal evidence fields only. Narrative/links are discarded
  // immediately and cannot enter any of the shared authorised DTO builders.
  const rows = await tx
    .select({
      employeeId: employees.id,
      reviewId: competencyReviews.id,
      reviewState: competencyReviews.state,
      reviewerEmployeeId: competencyReviews.reviewerEmployeeId,
      approverEmployeeId: competencyReviews.approverEmployeeId,
      approvedAt: competencyReviews.decidedAt,
      assessmentId: competencyAssessments.id,
      phase: competencyAssessments.phase,
      authorEmployeeId: competencyAssessments.authorEmployeeId,
      submittedAt: competencyAssessments.submittedAt,
      supersededAt: competencyAssessments.supersededAt,
      answers: competencyAssessments.answers,
      snapshot: competencyFrameworkVersions.snapshot,
      awardId: employeeCompetencyAwards.id,
      revokedAt: employeeCompetencyAwards.revokedAt,
    })
    .from(competencyAssessments)
    .innerJoin(competencyReviews, eq(competencyReviews.id, competencyAssessments.reviewId))
    .innerJoin(employees, eq(employees.id, competencyReviews.employeeId))
    .innerJoin(
      competencyFrameworkVersions,
      and(
        eq(competencyFrameworkVersions.id, competencyReviews.frameworkVersionId),
        eq(competencyFrameworkVersions.competencyId, competencyReviews.competencyId)
      )
    )
    .leftJoin(
      employeeCompetencyAwards,
      and(
        eq(employeeCompetencyAwards.reviewId, competencyReviews.id),
        eq(employeeCompetencyAwards.employeeId, employees.id),
        eq(employeeCompetencyAwards.competencyId, competencyReviews.competencyId)
      )
    )
    .where(
      and(
        cohort,
        inArray(competencyReviews.state, ["approved", "self_submitted", "reviewer_submitted"]),
        isNotNull(competencyAssessments.submittedAt),
        isNull(competencyAssessments.supersededAt)
      )
    );
  const candidates: AnalyticsEvidenceCandidate[] = rows.map((r) => ({
    employeeId: r.employeeId,
    reviewId: r.reviewId,
    assessmentId: r.assessmentId,
    reviewState: r.reviewState,
    reviewerEmployeeId: r.reviewerEmployeeId,
    approverEmployeeId: r.approverEmployeeId,
    phase: r.phase,
    authorEmployeeId: r.authorEmployeeId,
    submittedAt: r.submittedAt?.toISOString() ?? null,
    approvedAt: r.approvedAt?.toISOString() ?? null,
    supersededAt: r.supersededAt?.toISOString() ?? null,
    snapshot: r.snapshot,
    answers: r.answers.map((a) => ({ criterionId: a.criterionId, rank: a.rank })),
    award:
      r.awardId === null
        ? null
        : {
            id: r.awardId,
            employeeId: r.employeeId,
            competencyId: r.snapshot.competencyId,
            reviewId: r.reviewId,
            revokedAt: r.revokedAt?.toISOString() ?? null,
          },
  }));
  candidates.push(...(await readHistoricalObservations(tx, cohort!)));
  const catalogue = await tx
    .select({ id: capabilityCriteria.id, code: capabilityCriteria.code })
    .from(capabilityCriteria);
  const codes = new Map(catalogue.map((c) => [c.id, c.code]));
  const members = new Map<number, number[]>();
  for (const person of people)
    if (person.roleId !== null) {
      const ids = members.get(person.roleId) ?? [];
      ids.push(person.id);
      members.set(person.roleId, ids);
    }
  const roleCohorts: CapabilityRoleAnalytics[] = bindings.map((binding) => {
    const employeeIds = members.get(binding.roleId) ?? [];
    const base = {
      role: { id: binding.roleId, name: binding.name, competencyId: binding.competencyId },
      headcount: employeeIds.length,
      benchmarkRevision: binding.benchmarkRevision ?? 1,
    };
    if (
      !binding.frameworkId ||
      !binding.snapshot ||
      !binding.revision ||
      !binding.state ||
      binding.state === "draft"
    )
      return {
        ...base,
        state: "not_configured",
        framework: null,
        quality: { state: "not_configured" },
        criteria: [],
        insights: [],
        caveats: [
          "No role benchmark has been explicitly configured; no criterion demand or zero rating is inferred.",
        ],
      };
    const snapshot = binding.snapshot;
    const criteria = snapshot.criteria.map((criterion) => {
      const code = codes.get(criterion.criterionId);
      if (!code) throw new Error("Benchmark definition unavailable");
      return projectAnalyticsCriterion(
        snapshot,
        criterion,
        employeeIds,
        candidates,
        code,
        (binding.settings ?? []).find((s) => s.criterionId === criterion.criterionId) ?? null
      );
    });
    return {
      ...base,
      state: "configured",
      framework: {
        id: binding.frameworkId,
        revision: binding.revision,
        state: binding.state,
        snapshot,
      },
      criteria,
      quality: {
        state: "configured",
        denominator: "applicable_person_criterion_pairs",
        includedCriteria: snapshot.criteria.length,
        applicable: protectCountPartition(
          employeeIds.length,
          {
            population: {
              count: employeeIds.length * snapshot.criteria.length,
              contributors: employeeIds.length,
            },
          },
          "observations"
        ).population,
      },
      insights: buildAnalyticsInsights(criteria, {
        teamId,
        roleId: binding.roleId,
        benchmarkRevision: binding.benchmarkRevision ?? 1,
      }),
      caveats: [
        ...ANALYTICS_LIMITATIONS,
        ...(binding.state === "retired"
          ? [
              "Pinned framework is retired; the frozen benchmark has not been automatically advanced.",
            ]
          : []),
      ],
    };
  });
  return {
    scope: "fixed_current_role_benchmarks",
    asAt,
    roleless: {
      state: "not_configured",
      headcount: people.filter((p) => p.roleId === null).length,
    },
    roleCohorts,
    context: {
      cohortDefinition:
        "Disjoint current non-disabled role holders in this line-managed team, including workforce without an application-access role. No arbitrary subgroup or all-role criterion roll-up.",
      denominatorDefinition:
        "Every current role holder is applicable to every included criterion of that role's pinned framework. Person–criterion pairs are not headcount or qualification memberships. Applicable full-population denominators are protected independently and can be suppressed even when component metrics are banded.",
      evidenceDefinition:
        "Actual submitted current-reviewer answers from approved reviews linked to matching awards, or explicitly confirmed historical assessor ratings. Select the latest compatible criterion revision and scale by actual validation/historical date, with deterministic source identity tie-breaking. Historical validity is confirmed by the importer; original assessor identity can remain explicitly unverified. Latest revoked sources do not fall back. Self and pending reviewer evidence remain separate; import time is not evidence freshness.",
      ordering: [
        "Configured criticality: true, false, unset",
        "Guaranteed desired-depth shortfall beyond the released band upper bound",
        "Disclosed observed-gap band descending",
        "Disclosed evidence-completeness band ascending",
        "Stable criterion code and ID",
      ],
      limitations: [...ANALYTICS_LIMITATIONS],
    },
  };
}
