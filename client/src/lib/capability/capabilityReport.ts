import type {
  CapabilityAnalyticsCriterion,
  CapabilityAnalyticsInsight,
  CapabilityRoleAnalytics,
  CapabilityTeam,
  ProficiencyLevel,
} from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";
import { protectedCountText } from "./capabilityInsightCharts";
export const qualityStageLabels = {
  validated: "Validated comparable assessment evidence",
  awaiting_approval: "Reviewer submitted, awaiting approval",
  self_submitted: "Self submitted only",
  incompatible: "Not comparable to benchmark",
  revoked_source: "Revoked latest source",
  not_assessed: "Not assessed",
  availableEvidenceTotal: "Available evidence subtotal (excludes not assessed)",
};
export function criterionQualityLines(
  c: CapabilityAnalyticsCriterion,
  levels: ProficiencyLevel[] = []
): string[] {
  return [
    `${criterionLabel(c)} · Criterion revision ${c.criterionRevision} · Scale version ${c.scaleVersionId} · Target level ${levels.find((level) => level.rank === c.targetRank)?.label ?? "Unavailable level"}`,
    `Applicable criterion population: ${protectedCountText(c.quality.applicable)}`,
    ...Object.entries(qualityStageLabels).map(
      ([key, label]) =>
        `${label}: ${protectedCountText(c.quality.stages[key as keyof typeof qualityStageLabels])}`
    ),
    `Validation years: ${c.quality.validationYears.state === "calendar_years" ? c.quality.validationYears.years.join(", ") || "Not recorded" : protectedCountText(c.quality.validationYears)}`,
    `Recorded depth: ${protectedCountText(c.metrics.depth)} · Observed gaps: ${protectedCountText(c.metrics.observedGap)}`,
    `Above benchmark: ${protectedCountText(c.metrics.aboveBenchmark)} · Shared development needs: ${protectedCountText(c.metrics.sharedNeeds)}`,
    ...c.metrics.anchorSteps.map(
      (bin) =>
        `${bin.stepsBelow} anchor steps below this criterion target: ${protectedCountText(bin.count)}`
    ),
  ];
}
export const explanationLabels: Record<CapabilityAnalyticsInsight["explanation"], string> = {
  disclosure_protected: "Disclosure protected - no depth or gap conclusion is released",
  guaranteed_recorded_depth_shortfall:
    "Guaranteed recorded-depth shortfall - desired depth exceeds the disclosed band's upper endpoint",
  depth_shortfall_not_established: "Depth shortfall not established by the disclosed band",
  desired_depth_unconfigured: "Desired depth unconfigured",
};
export const nextActionLabels: Record<CapabilityAnalyticsInsight["permittedNextAction"], string> = {
  review_disclosure_guidance: "Review disclosure guidance; do not infer hidden values",
  cohort_learning_planning:
    "Cohort learning planning - discuss shared needs without editing private employee plans",
  review_benchmark_configuration:
    "Review benchmark configuration with an authorised settings administrator",
};
export function insightLines(insight: CapabilityAnalyticsInsight): string[] {
  const inputs = insight.allowedInputs;
  return [
    `${criterionLabel(insight)}: ${explanationLabels[insight.explanation]}`,
    `Criticality: ${inputs.critical === null ? "Unset" : inputs.critical ? "Critical" : "Not marked critical"} · Desired depth: ${inputs.desiredDepth ?? "Unset"}`,
    `Recorded depth: ${protectedCountText(inputs.depth)} · Observed gaps: ${protectedCountText(inputs.observedGap)} · Evidence completeness: ${protectedCountText(inputs.evidenceCompleteness)}`,
    `Team ${insight.scope.teamId} · Role ${insight.scope.roleId} · Analytics revision ${insight.benchmarkRevision}`,
    insight.evidenceDefinition,
    nextActionLabels[insight.permittedNextAction],
    ...insight.limitations,
  ];
}
export function reportScopeLines(
  team: CapabilityTeam,
  cohort: CapabilityRoleAnalytics | null,
  filterLabel: string
): string[] {
  return [
    `${team.team.name} · Team ${team.team.id} · Capability insight summary`,
    `As at ${team.asAt} (read time, not evidence freshness)`,
    `Selected fixed role: ${cohort?.role.name ?? "No role cohort selected"} · Filters: ${filterLabel}`,
    `Public coverage - whole current active team, not the selected private role cohort`,
    `Active employees: ${team.coverage.activeEmployees} · With a role: ${team.coverage.withRole} · Exact required qualification recognised: ${team.coverage.requiredQualificationRecognised} · Required qualification not recorded: ${team.coverage.requiredQualificationNotRecorded} · No role assigned: ${team.coverage.roleless}`,
    ...(cohort
      ? [
          `Public role headcount: ${cohort.headcount} employees (not a private person–criterion count)`,
          `Analytics revision ${cohort.benchmarkRevision} · ${cohort.state === "configured" ? `Pinned framework ${cohort.framework.id} · Framework revision ${cohort.framework.revision} · ${cohort.framework.snapshot.disciplineName} · ${cohort.framework.snapshot.competencyName}` : "Benchmark not configured"}`,
          ...(cohort.state === "configured"
            ? [
                `Applicable person–criterion pairs: ${protectedCountText(cohort.quality.applicable)} · ${cohort.quality.includedCriteria} benchmark criteria (fixed cohort denominator; criterion selection does not recompute it)`,
                ...(cohort.framework.state === "retired"
                  ? [
                      "Retired pinned framework retained - this benchmark has not silently advanced to latest",
                    ]
                  : []),
              ]
            : ["No criterion demand is invented for an unconfigured benchmark"]),
          ...cohort.caveats,
        ]
      : ["Select an available fixed role cohort to view criterion analytics"]),
    team.analytics.context.cohortDefinition,
    team.analytics.context.denominatorDefinition,
    team.analytics.context.evidenceDefinition,
    "Bands show intervals, not exact counts. Hidden cells and missing evidence are not zero; no exact private percentages are calculated.",
    "Qualification recognition does not establish all criterion targets. Missing evidence is not incompetence; action completion is not proficiency.",
    ...team.analytics.context.limitations,
  ];
}
