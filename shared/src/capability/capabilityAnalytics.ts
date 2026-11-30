import type {
  AnalyticsBenchmarkSetting,
  AssessmentPhase,
  CapabilityFramework,
  CriterionSnapshot,
  FrameworkSnapshot,
  ReviewState,
} from "./capability.js";
import type { HistoricalCriterionSnapshot } from "../transfer/historicalCapability.js";

export type CapabilityBenchmarkInput = {
  frameworkVersionId: number | null;
  settings: AnalyticsBenchmarkSetting[];
  version: number;
};
export type CapabilityBenchmarkConfiguration = {
  roleId: number;
  competencyId: number;
  version: number;
  settings: AnalyticsBenchmarkSetting[];
  availablePublished: CapabilityFramework[];
} & (
  | { state: "not_configured"; framework: null }
  | { state: "configured"; framework: CapabilityFramework }
);

/** Internal fold input, NEVER an authorised team DTO. */
export type AnalyticsObservationCandidate = {
  source?: "review";
  employeeId: number;
  reviewId: number;
  assessmentId: number;
  reviewState: ReviewState;
  phase: AssessmentPhase;
  authorEmployeeId: number;
  reviewerEmployeeId: number | null;
  approverEmployeeId?: number | null;
  submittedAt: string | null;
  approvedAt: string | null;
  supersededAt: string | null;
  award: {
    id: number;
    employeeId: number;
    competencyId: number;
    reviewId: number | null;
    revokedAt: string | null;
  } | null;
  snapshot: FrameworkSnapshot;
  answers: Array<{ criterionId: number; rank: number | null }>;
};
/** Import-confirmed source validity is distinct from verified assessor identity. */
export type AnalyticsHistoricalObservationCandidate = {
  source: "historical";
  historicalAssessmentId: number;
  employeeId: number;
  assessmentDate: string;
  phase: AssessmentPhase;
  confirmed: boolean;
  revoked: boolean;
  snapshot: Omit<FrameworkSnapshot, "criteria"> & { criteria: HistoricalCriterionSnapshot[] };
  answers: Array<{ criterionId: number; rank: number | null }>;
};
export type AnalyticsEvidenceCandidate =
  AnalyticsObservationCandidate | AnalyticsHistoricalObservationCandidate;
export type AnalyticsEvidenceState =
  | "validated"
  | "awaiting_approval"
  | "self_submitted"
  | "incompatible"
  | "revoked_source"
  | "not_assessed";
export type AnalyticsSelectedObservation =
  | {
      state: "validated";
      source: "review" | "historical";
      rank: number;
      anchorStepsBelow: number;
      reviewId: number | null;
      historicalAssessmentId?: number;
      assessmentId: number;
      awardId: number | null;
      evidenceAt: string;
      approvedAt: string | null;
      submittedAt: string | null;
      criterionRevision: number;
      scaleVersionId: number;
    }
  | { state: Exclude<AnalyticsEvidenceState, "validated"> };
export function selectAnalyticsObservation(
  benchmark: FrameworkSnapshot,
  criterion: CriterionSnapshot,
  candidates: readonly AnalyticsEvidenceCandidate[]
): AnalyticsSelectedObservation {
  const instant = (value: string | null) => (value === null ? NaN : Date.parse(value));
  // Final assessment evidence replaces the entire manager review before criterion matching. Do not backfill missing answers from it.
  const finalReviews = new Set(
    candidates
      .filter(
        (c): c is AnalyticsObservationCandidate =>
          c.source !== "historical" &&
          c.reviewState === "approved" &&
          c.phase === "approver" &&
          c.authorEmployeeId === c.approverEmployeeId &&
          c.supersededAt === null &&
          Number.isFinite(instant(c.submittedAt))
      )
      .map((c) => c.reviewId)
  );
  const eligible = candidates.filter((c) =>
    c.source === "historical"
      ? c.confirmed &&
        /^\d{4}-\d{2}-\d{2}$/.test(c.assessmentDate) &&
        Number.isFinite(instant(c.assessmentDate))
      : c.supersededAt === null &&
        Number.isFinite(instant(c.submittedAt)) &&
        (c.phase === "self"
          ? c.authorEmployeeId === c.employeeId
          : c.phase === "reviewer"
            ? c.authorEmployeeId === c.reviewerEmployeeId
            : c.authorEmployeeId === c.approverEmployeeId) &&
        (c.reviewState === "approved"
          ? (c.phase === "approver" || (c.phase === "reviewer" && !finalReviews.has(c.reviewId))) &&
            c.award !== null &&
            c.award.reviewId === c.reviewId &&
            c.award.employeeId === c.employeeId &&
            c.award.competencyId === c.snapshot.competencyId &&
            Number.isFinite(instant(c.approvedAt)) &&
            instant(c.approvedAt) >= instant(c.submittedAt)
          : c.phase !== "approver" &&
            (c.reviewState === "self_submitted" || c.reviewState === "reviewer_submitted"))
  );
  const compatible = (c: AnalyticsEvidenceCandidate) => {
    const source = c.snapshot.criteria.find((s) => s.criterionId === criterion.criterionId);
    const answers = c.answers.filter((a) => a.criterionId === criterion.criterionId);
    const rank = answers[0]?.rank;
    const anchors = (value: Pick<CriterionSnapshot, "anchors">) =>
      [...value.anchors].sort((a, b) => a.rank - b.rank);
    return (
      source !== undefined &&
      source.criterionRevision === criterion.criterionRevision &&
      c.snapshot.scaleVersionId === benchmark.scaleVersionId &&
      JSON.stringify(anchors(source)) === JSON.stringify(anchors(criterion)) &&
      answers.length === 1 &&
      typeof rank === "number" &&
      Number.isSafeInteger(rank) &&
      benchmark.levels.some((l) => l.rank === rank) &&
      c.snapshot.levels.some((l) => l.rank === rank) &&
      criterion.anchors.some((a) => a.rank === rank) &&
      benchmark.levels.some((l) => l.rank === criterion.targetRank)
    );
  };
  const comparable = eligible.filter(compatible);
  const evidenceAt = (c: AnalyticsEvidenceCandidate) =>
    c.source === "historical" ? c.assessmentDate : c.approvedAt!;
  const identity = (c: AnalyticsEvidenceCandidate) =>
    c.source === "historical" ? c.historicalAssessmentId : c.reviewId;
  const assessmentIdentity = (c: AnalyticsEvidenceCandidate) =>
    c.source === "historical" ? c.historicalAssessmentId : c.assessmentId;
  const approved = comparable
    .filter((c) =>
      c.source === "historical" ? c.phase === "reviewer" : c.reviewState === "approved"
    )
    .sort(
      (a, b) =>
        instant(evidenceAt(b)) - instant(evidenceAt(a)) ||
        Number(b.source !== "historical") - Number(a.source !== "historical") ||
        identity(b) - identity(a) ||
        assessmentIdentity(b) - assessmentIdentity(a)
    )[0];
  if (approved) {
    if (approved.source === "historical" ? approved.revoked : approved.award!.revokedAt !== null)
      return { state: "revoked_source" };
    const rank = approved.answers.find((a) => a.criterionId === criterion.criterionId)!.rank!;
    const ranks = benchmark.levels.map((level) => level.rank).sort((a, b) => a - b);
    const common = {
      state: "validated" as const,
      rank,
      anchorStepsBelow: Math.max(0, ranks.indexOf(criterion.targetRank) - ranks.indexOf(rank)),
      evidenceAt: evidenceAt(approved),
      criterionRevision: criterion.criterionRevision,
      scaleVersionId: benchmark.scaleVersionId,
    };
    return approved.source === "historical"
      ? {
          ...common,
          source: "historical",
          reviewId: null,
          historicalAssessmentId: approved.historicalAssessmentId,
          assessmentId: approved.historicalAssessmentId,
          awardId: null,
          approvedAt: null,
          submittedAt: null,
        }
      : {
          ...common,
          source: "review",
          reviewId: approved.reviewId,
          assessmentId: approved.assessmentId,
          awardId: approved.award!.id,
          approvedAt: approved.approvedAt!,
          submittedAt: approved.submittedAt!,
        };
  }
  if (
    comparable.some(
      (c) =>
        c.source !== "historical" &&
        c.phase === "reviewer" &&
        c.reviewState === "reviewer_submitted"
    )
  )
    return { state: "awaiting_approval" };
  if (comparable.some((c) => c.phase === "self")) return { state: "self_submitted" };
  return {
    state: eligible.some((c) =>
      c.snapshot.criteria.some((s) => s.criterionId === criterion.criterionId)
    )
      ? "incompatible"
      : "not_assessed",
  };
}

export type ProtectedCount =
  | {
      state: "band";
      lower: number;
      upper: number;
      unit: "employees" | "observations" | "reviews" | "actions";
    }
  | { state: "suppressed"; reason: "small_cohort" | "small_cell" | "complementary" };
export type PrivateCountCell = { count: number; contributors: number };
export type CapabilityAnalyticsCriterion = {
  criterionId: number;
  code: string;
  name: string;
  criterionRevision: number;
  scaleVersionId: number;
  targetRank: number;
  critical: boolean | null;
  desiredDepth: number | null;
  quality: {
    applicable: ProtectedCount;
    stages: Record<AnalyticsEvidenceState | "availableEvidenceTotal", ProtectedCount>;
    validationYears:
      | { state: "calendar_years"; years: number[] }
      | Extract<ProtectedCount, { state: "suppressed" }>;
  };
  metrics: {
    validated: ProtectedCount;
    depth: ProtectedCount;
    observedGap: ProtectedCount;
    aboveBenchmark: ProtectedCount;
    sharedNeeds: ProtectedCount;
    anchorSteps: Array<{ stepsBelow: number; count: ProtectedCount }>;
  };
};

export type CapabilityAnalyticsInsight = {
  criterionId: number;
  code: string;
  name: string;
  scope: { teamId: number; roleId: number };
  benchmarkRevision: number;
  criticality: "critical" | "not_marked_critical" | "unconfigured";
  explanation:
    | "disclosure_protected"
    | "guaranteed_recorded_depth_shortfall"
    | "depth_shortfall_not_established"
    | "desired_depth_unconfigured";
  allowedInputs: {
    critical: boolean | null;
    desiredDepth: number | null;
    depth: ProtectedCount;
    observedGap: ProtectedCount;
    evidenceCompleteness: ProtectedCount;
  };
  evidenceDefinition: string;
  limitations: string[];
  permittedNextAction:
    "review_disclosure_guidance" | "cohort_learning_planning" | "review_benchmark_configuration";
};
export type CapabilityRoleAnalytics = {
  role: { id: number; name: string; competencyId: number };
  headcount: number;
  benchmarkRevision: number;
  criteria: CapabilityAnalyticsCriterion[];
  insights: CapabilityAnalyticsInsight[];
  caveats: string[];
} & (
  | { state: "not_configured"; framework: null; quality: { state: "not_configured" } }
  | {
      state: "configured";
      framework: Pick<CapabilityFramework, "id" | "revision" | "state" | "snapshot">;
      quality: {
        state: "configured";
        denominator: "applicable_person_criterion_pairs";
        includedCriteria: number;
        applicable: ProtectedCount;
      };
    }
);
export type CapabilityTeamAnalytics = {
  scope: "fixed_current_role_benchmarks";
  asAt: string;
  roleless: { state: "not_configured"; headcount: number };
  roleCohorts: CapabilityRoleAnalytics[];
  context: {
    cohortDefinition: string;
    denominatorDefinition: string;
    evidenceDefinition: string;
    ordering: string[];
    limitations: string[];
  };
};
export const ANALYTICS_LIMITATIONS = [
  "Recorded compatible approved final-lead (or legacy reviewer) or confirmed historical assessor evidence is not current capacity, utilisation, mentoring willingness or promotion eligibility.",
  "Missing evidence is not a zero rating. Action completion does not certify proficiency.",
  "Validation years are coarsened disclosure-safe context, not an expiry policy; asAt is the read time, not evidence freshness.",
  "Fixed cohorts and complementary suppression reduce inference risk, not guarantee anonymity; organisational knowledge and changing snapshots remain limitations.",
  "Qualification recognition and private measured proficiency are separate; no source-review or individual-score drill-down is authorised.",
];
/** Accept ONLY the already-projected DTO. No raw-count ordering is possible. */
export function buildAnalyticsInsights(
  criteria: readonly CapabilityAnalyticsCriterion[],
  context: { teamId: number; roleId: number; benchmarkRevision: number }
): CapabilityAnalyticsInsight[] {
  const shortfall = (c: CapabilityAnalyticsCriterion) =>
    c.desiredDepth !== null &&
    c.metrics.depth.state === "band" &&
    c.desiredDepth > c.metrics.depth.upper;
  const criticality = (c: CapabilityAnalyticsCriterion) =>
    c.critical === true ? 0 : c.critical === false ? 1 : 2;
  const gap = (c: CapabilityAnalyticsCriterion) =>
    c.metrics.observedGap.state === "band" ? c.metrics.observedGap.lower : -1;
  const completeness = (c: CapabilityAnalyticsCriterion) =>
    c.quality.stages.validated.state === "band" ? c.quality.stages.validated.lower : Infinity;
  return [...criteria]
    .sort(
      (a, b) =>
        criticality(a) - criticality(b) ||
        Number(shortfall(b)) - Number(shortfall(a)) ||
        gap(b) - gap(a) ||
        (completeness(a) < completeness(b) ? -1 : completeness(a) > completeness(b) ? 1 : 0) ||
        (a.code < b.code ? -1 : a.code > b.code ? 1 : 0) ||
        a.criterionId - b.criterionId
    )
    .map((c) => {
      const protectedMetric =
        c.metrics.depth.state === "suppressed" ||
        c.metrics.observedGap.state === "suppressed" ||
        c.quality.stages.validated.state === "suppressed";
      return {
        criterionId: c.criterionId,
        code: c.code,
        name: c.name,
        scope: { teamId: context.teamId, roleId: context.roleId },
        benchmarkRevision: context.benchmarkRevision,
        criticality:
          c.critical === true
            ? "critical"
            : c.critical === false
              ? "not_marked_critical"
              : "unconfigured",
        explanation: protectedMetric
          ? "disclosure_protected"
          : c.desiredDepth === null
            ? "desired_depth_unconfigured"
            : shortfall(c)
              ? "guaranteed_recorded_depth_shortfall"
              : "depth_shortfall_not_established",
        allowedInputs: {
          critical: c.critical,
          desiredDepth: c.desiredDepth,
          depth: c.metrics.depth,
          observedGap: c.metrics.observedGap,
          evidenceCompleteness: c.quality.stages.validated,
        },
        evidenceDefinition:
          "One latest comparable approved final-lead (or legacy reviewer) or confirmed historical assessor observation per current role holder and criterion, using actual validation/historical dates; revoked latest sources are unavailable, never replaced by older active sources.",
        limitations: [...ANALYTICS_LIMITATIONS],
        permittedNextAction: protectedMetric
          ? "review_disclosure_guidance"
          : c.desiredDepth === null
            ? "review_benchmark_configuration"
            : "cohort_learning_planning",
      };
    });
}

/** Fold a server-chosen fixed role cohort. No input IDs/provenance survive. The
 * linked stages, rank bins, subtotals and derived metrics are one partition;
 * one failed cell suppresses every related card, including its provenance.
 */
export function projectAnalyticsCriterion(
  snapshot: FrameworkSnapshot,
  criterion: CriterionSnapshot,
  employeeIds: readonly number[],
  candidates: readonly AnalyticsEvidenceCandidate[],
  code: string,
  setting: AnalyticsBenchmarkSetting | null
): CapabilityAnalyticsCriterion {
  const ids = [...new Set(employeeIds)];
  const byEmployee = new Map<number, AnalyticsEvidenceCandidate[]>();
  for (const row of candidates) {
    const rows = byEmployee.get(row.employeeId) ?? [];
    rows.push(row);
    byEmployee.set(row.employeeId, rows);
  }
  const observations = ids.map((id) =>
    selectAnalyticsObservation(snapshot, criterion, byEmployee.get(id) ?? [])
  );
  const cell = (count: number): PrivateCountCell => ({ count, contributors: count });
  const states: AnalyticsEvidenceState[] = [
    "validated",
    "awaiting_approval",
    "self_submitted",
    "incompatible",
    "revoked_source",
    "not_assessed",
  ];
  const cells: Record<string, PrivateCountCell> = Object.fromEntries(
    states.map((state) => [state, cell(observations.filter((o) => o.state === state).length)])
  );
  const validated = observations.filter(
    (o): o is Extract<AnalyticsSelectedObservation, { state: "validated" }> =>
      o.state === "validated"
  );
  cells.availableEvidenceTotal = cell(
    observations.filter((o) => o.state !== "not_assessed").length
  );
  cells.depth = cell(validated.filter((o) => o.rank >= criterion.targetRank).length);
  cells.observedGap = cell(validated.filter((o) => o.rank < criterion.targetRank).length);
  cells.aboveBenchmark = cell(validated.filter((o) => o.rank > criterion.targetRank).length);
  cells.sharedNeeds = cells.observedGap!;
  const ranks = [...snapshot.levels].sort((a, b) => a.rank - b.rank);
  for (const level of ranks)
    cells[`rank_${level.rank}`] = cell(validated.filter((o) => o.rank === level.rank).length);
  const projected = protectCountPartition(ids.length, cells, "employees");
  const stages = Object.fromEntries(
    [...states, "availableEvidenceTotal"].map((state) => [state, projected[state]!])
  ) as CapabilityAnalyticsCriterion["quality"]["stages"];
  const years = [...new Set(validated.map((o) => new Date(o.evidenceAt).getUTCFullYear()))].sort(
    (a, b) => a - b
  );
  const yearCells = Object.fromEntries(
    years.map((year) => [
      String(year),
      cell(validated.filter((o) => new Date(o.evidenceAt).getUTCFullYear() === year).length),
    ])
  );
  const yearProjection = protectCountPartition(
    ids.length,
    { ...yearCells, total: cell(validated.length) },
    "employees"
  );
  const validationYears: CapabilityAnalyticsCriterion["quality"]["validationYears"] =
    projected.validated!.state === "suppressed"
      ? projected.validated!
      : yearProjection.total!.state === "suppressed"
        ? yearProjection.total!
        : { state: "calendar_years", years };
  return {
    criterionId: criterion.criterionId,
    code,
    name: criterion.name,
    criterionRevision: criterion.criterionRevision,
    scaleVersionId: snapshot.scaleVersionId,
    targetRank: criterion.targetRank,
    critical: setting?.critical ?? null,
    desiredDepth: setting?.desiredDepth ?? null,
    quality: {
      applicable: protectCountPartition(
        ids.length,
        { population: cell(ids.length) },
        "observations"
      ).population,
      stages,
      validationYears,
    },
    metrics: {
      validated: projected.validated!,
      depth: projected.depth!,
      observedGap: projected.observedGap!,
      aboveBenchmark: projected.aboveBenchmark!,
      sharedNeeds: projected.sharedNeeds!,
      anchorSteps: ranks
        .filter((l) => l.rank < criterion.targetRank)
        .map((l) => ({
          stepsBelow:
            ranks.findIndex((r) => r.rank === criterion.targetRank) -
            ranks.findIndex((r) => r.rank === l.rank),
          count: projected[`rank_${l.rank}`]!,
        })),
    },
  };
}
/** Server-side only: callers supply a fixed authorised cohort and ALL related
 * cells, including derived totals/denominators. Never serialise input cells.
 * Complements count cohort employees who did not contribute to that cell;
 * overlapping record states do not make other-state contributors a complement.
 */
export function protectCountPartition<K extends string>(
  cohort: number,
  cells: Record<K, PrivateCountCell>,
  unit: Extract<ProtectedCount, { state: "band" }>["unit"]
): Record<K, ProtectedCount> {
  const values = Object.values(cells) as PrivateCountCell[];
  const valid =
    Number.isSafeInteger(cohort) &&
    cohort >= 0 &&
    values.every(
      (c) =>
        Number.isSafeInteger(c.count) &&
        Number.isSafeInteger(c.contributors) &&
        c.count >= c.contributors &&
        c.contributors >= 0 &&
        c.contributors <= cohort
    );
  const reason = !valid
    ? "small_cell"
    : cohort < 5
      ? "small_cohort"
      : values.some((c) => c.contributors < 5)
        ? "small_cell"
        : values.some((c) => cohort - c.contributors < 5)
          ? "complementary"
          : null;
  return Object.fromEntries(
    (Object.entries(cells) as Array<[K, PrivateCountCell]>).map(([key, c]) => {
      const lower = Math.floor(c.count / 5) * 5;
      return [
        key,
        reason ? { state: "suppressed", reason } : { state: "band", lower, upper: lower + 4, unit },
      ];
    })
  ) as Record<K, ProtectedCount>;
}
