import type { SecurityRole } from "../index.js";
import type { CapabilityTeamAnalytics, ProtectedCount } from "./capabilityAnalytics.js";

export type CapabilityActor = { employeeId: number; username: string; securityRole: SecurityRole };
/** Minimal identity for a command-specific eligibility reader, not a personnel record. */
export type CapabilityEmployeeChoice = { id: number; name: string };
/** Purpose-bound recognition picker; never includes private review provenance. */
export type CapabilityRevocationContext = {
  awardId: number;
  version: number;
  primary: boolean;
  replacements: Array<{ id: number; competencyName: string; disciplineName: string }>;
};
export type CapabilityTeamSummary = { id: number; name: string };
export type CapabilityQualification = {
  id: number;
  name: string;
  disciplineId: number;
  disciplineName: string;
};
export type CapabilityMobilityRole = {
  id: number;
  name: string;
  title: string;
  requiredQualification: CapabilityQualification;
  readiness: QualificationReadiness;
  expectations: CapabilityTargetExpectations;
};
export type CapabilityMobilityInterest = {
  id: number;
  subject: CapabilityParticipant;
  role: Omit<CapabilityMobilityRole, "expectations">;
  message: string;
  coordinatorNote: string | null;
  state: MobilityInterestState;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  version: number;
};
export type CapabilityMobilityInterestInput = { roleId: number; message: string };
export type CapabilityMobilityCoordinatorInput = { note: string; version: number };
export type CapabilityMobilityWithdrawInput = { version: number };
export type CapabilityTeam = {
  team: CapabilityTeamSummary;
  asAt: string;
  analytics: CapabilityTeamAnalytics;
  coverage: {
    activeEmployees: number;
    withRole: number;
    requiredQualificationRecognised: number;
    requiredQualificationNotRecorded: number;
    roleless: number;
  };
  workflow: {
    period: "all_time";
    cohort: "current_active_team";
    reviews: Record<ReviewState | "total", ProtectedCount>;
    actions: Record<DevelopmentActionState | "total" | "acceptedTotal", ProtectedCount>;
  };
  matrix: {
    qualifications: CapabilityQualification[];
    employees: Array<{
      id: number;
      firstName: string;
      lastName: string;
      role: { id: number; name: string; title: string; competencyId: number } | null;
      activeCompetencyIds: number[];
    }>;
  };
};

export type ProficiencyLevel = { rank: number; label: string };
export type CapabilityDefinitionState = "draft" | "published" | "retired";
export type ReviewState =
  "draft" | "self_submitted" | "reviewer_submitted" | "approved" | "rejected" | "withdrawn";
export type AssessmentPhase = "self" | "reviewer" | "approver";
export type CareerTargetState = "active" | "archived";
export type DevelopmentActionState =
  "proposed" | "planned" | "in_progress" | "completed" | "declined" | "cancelled";
export type AssignmentExceptionState =
  "pending" | "approved" | "declined" | "withdrawn" | "consumed" | "invalidated";
export type MobilityInterestState = "submitted" | "acknowledged" | "closed" | "withdrawn";
export type AnalyticsBenchmarkSetting = {
  criterionId: number;
  critical: boolean | null;
  desiredDepth: number | null;
};
export type CriterionSnapshot = {
  /** Display-only immutable catalogue identity; not part of persisted snapshots. */
  code?: string;
  criterionId: number;
  criterionRevision: number;
  name: string;
  description: string;
  anchors: Array<{ rank: number; text: string }>;
  targetRank: number;
};
export type FrameworkSnapshot = {
  competencyId: number;
  competencyName: string;
  disciplineId: number;
  disciplineName: string;
  scaleVersionId: number;
  levels: ProficiencyLevel[];
  criteria: CriterionSnapshot[];
};
export type AssessmentAnswer = {
  criterionId: number;
  rank: number | null;
  narrative: string;
  links: string[];
};

export type ReviewParticipants = {
  employeeId: number;
  reviewerEmployeeId: number | null;
  approverEmployeeId: number | null;
};

/** Safe server projections, not storage rows. Omitted assessments are private. */
export type CapabilityAssessment = {
  id: number;
  reviewId: number;
  phase: AssessmentPhase;
  authorEmployeeId: number;
  version: number;
  answers: AssessmentAnswer[];
  submittedAt: string | null;
  supersededAt: string | null;
};
export type CapabilityReview = ReviewParticipants & {
  id: number;
  competencyId: number;
  frameworkVersionId: number;
  state: ReviewState;
  version: number;
  assessments: CapabilityAssessment[];
};
export type ReviewRoutingBlocker =
  | "line_manager_missing"
  | "line_manager_unavailable"
  | "discipline_lead_missing"
  | "discipline_lead_unavailable"
  | "participant_conflict"
  | "subject_unavailable";
export type CapabilityParticipant = { id: number; firstName: string; lastName: string };
/** Queues contain metadata only, never assessments or private decision content. */
export type CapabilityReviewSummary = ReviewParticipants & {
  id: number;
  competencyId: number;
  frameworkVersionId: number;
  state: ReviewState;
  version: number;
  subject: CapabilityParticipant;
  reviewer: CapabilityParticipant | null;
  approver: CapabilityParticipant | null;
  competencyName: string;
  disciplineId: number;
  disciplineName: string;
  nextActor: "subject" | "reviewer" | "approver" | "routing" | null;
  routingBlockers: ReviewRoutingBlocker[];
};
export type CapabilityAward = {
  id: number;
  employeeId: number;
  competencyId: number;
  reviewId: number | null;
  historicalAssessmentId?: number | null;
  awardedAt: string;
  awardedByEmployeeId: number;
  revokedAt: string | null;
  version: number;
  primary: boolean;
};
export type CapabilityReviewDetail = CapabilityReview &
  CapabilityReviewSummary & {
    framework: { id: number; revision: number; snapshot: FrameworkSnapshot };
    selfAssessment: CapabilityAssessment | null;
    reviewerAssessment: CapabilityAssessment | null;
    approverAssessment: CapabilityAssessment | null;
    selfSubmittedAt: string | null;
    reviewerSubmittedAt: string | null;
    decidedAt: string | null;
    decisionReason: string | null;
    belowTargetCriterionIds: number[];
    award: CapabilityAward | null;
    activeAwards: CapabilityAward[];
    primaryCompetencyId: number | null;
  };
export type CapabilityCareerTarget = {
  id: number;
  employeeId: number;
  competencyId: number;
  targetDate: string | null;
  state: CareerTargetState;
  version: number;
};
export type CapabilityTargetExpectations =
  | { state: "not_configured"; framework: null }
  | {
      state: "configured";
      framework: {
        id: number;
        revision: number;
        snapshot: FrameworkSnapshot;
        publishedAt: string | null;
      };
    };
export type CapabilityPersonalObservation =
  | {
      source?: "review";
      phase: AssessmentPhase;
      rank: number;
      reviewId: number;
      reviewState: ReviewState;
      submittedAt: string;
    }
  | {
      source: "historical";
      phase: AssessmentPhase;
      rank: number;
      reviewId: null;
      reviewState: null;
      submittedAt: null;
      observedAt: string;
      historicalAssessmentId: number;
    };
export type CapabilityPersonalGap = {
  criterionId: number;
  gap: CriterionGap;
  reviewerObservation: CapabilityPersonalObservation | null;
  selfObservation: CapabilityPersonalObservation | null;
};
export type CapabilityDevelopmentAction = {
  id: number;
  employeeId: number;
  careerTargetId: number | null;
  criterionId: number | null;
  reviewId: number | null;
  /** Alternative catalogue context. Canonical server reads always include null or an ID. */
  skillItemId?: number | null;
  proposedByEmployeeId: number;
  title: string;
  description: string;
  dueDate: string | null;
  state: DevelopmentActionState;
  completedAt: string | null;
  version: number;
};
/** One consistent own-data snapshot. Recognition is not a gap/readiness score. */
export type CapabilityDevelopment = {
  employeeId: number;
  asAt: string;
  activeAwards: CapabilityAward[];
  primaryCompetencyId: number | null;
  targets: Array<
    CapabilityCareerTarget & {
      expectations: CapabilityTargetExpectations;
      gaps: CapabilityPersonalGap[];
    }
  >;
  reviews: CapabilityReviewSummary[];
  actions: CapabilityDevelopmentAction[];
};
export type CapabilityAppointments = {
  disciplineLeads: Array<{ disciplineId: number; employeeId: number | null }>;
  /** Derived, not editable: active direct reports' teams and their app-enabled line managers. */
  teamLeads: ReadonlyArray<{ teamId: number; employeeId: number }>;
  mobilityCoordinatorIds: number[];
};
export type CapabilityContext = {
  employeeId: number;
  employee: { id: number; firstName: string; lastName: string; lineManagerId: number | null };
  hasDirectReports: boolean;
  disciplineIds: number[];
  teamIds: number[];
  mobilityCoordinator: boolean;
  canManageSettings: boolean;
  routingBlockers: Array<{
    code:
      | "scale_missing"
      | "line_manager_missing"
      | "line_manager_unavailable"
      | "discipline_lead_missing"
      | "discipline_lead_unavailable"
      | "participant_conflict";
    disciplineId?: number;
  }>;
};
export type CapabilityScale = {
  id: number;
  revision: number;
  state: CapabilityDefinitionState;
  levels: ProficiencyLevel[];
  version: number;
  publishedAt: string | null;
};
export type CapabilityFramework = {
  id: number;
  competencyId: number;
  revision: number;
  state: CapabilityDefinitionState;
  snapshot: FrameworkSnapshot;
  version: number;
  publishedAt: string | null;
};
export type CapabilityCriterion = {
  id: number;
  disciplineId: number;
  code: string;
  name: string;
  description: string;
  scaleVersionId: number;
  anchors: Array<{ rank: number; text: string }>;
  revision: number;
  version: number;
  archivedAt: string | null;
};
export type CapabilityAssignmentException = AssignmentExceptionBinding & {
  id: number;
  requestedByEmployeeId: number | null;
  requestedByName: string | null;
  requestReason: string;
  state: AssignmentExceptionState;
  decidedByEmployeeId: number | null;
  decidedByName: string | null;
  decisionReason: string | null;
  approvedAt: string | null;
  consumedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
};
export type CapabilityCatalogue = {
  disciplines: Array<{ id: number; name: string }>;
  competencies: Array<{
    id: number;
    name: string;
    disciplineId: number;
    framework: {
      id: number;
      revision: number;
      scaleVersionId: number;
      publishedAt: string | null;
    } | null;
  }>;
  scale: CapabilityScale | null;
  roles: Array<{ id: number; name: string; title: string; competencyId: number }>;
};
export type CapabilityDirectoryEntry = {
  id: number;
  firstName: string;
  lastName: string;
  team: { id: number; name: string } | null;
  role: { id: number; name: string; title: string } | null;
  awards: Array<{
    id: number;
    competencyId: number;
    competencyName: string;
    disciplineId: number;
    disciplineName: string;
    primary: boolean;
    version: number;
  }>;
};

export function distinctReviewParticipants(participants: ReviewParticipants): boolean {
  const { employeeId, reviewerEmployeeId, approverEmployeeId } = participants;
  return (
    reviewerEmployeeId !== null &&
    approverEmployeeId !== null &&
    employeeId !== reviewerEmployeeId &&
    employeeId !== approverEmployeeId &&
    reviewerEmployeeId !== approverEmployeeId
  );
}

/** Assessment visibility follows current assignments, never security roles. */
export function mayReadAssessment(
  actorEmployeeId: number,
  participants: ReviewParticipants,
  assessment: { authorEmployeeId: number; submittedAt: string | null; supersededAt: string | null }
): boolean {
  const assigned =
    actorEmployeeId === participants.employeeId ||
    actorEmployeeId === participants.reviewerEmployeeId ||
    actorEmployeeId === participants.approverEmployeeId;
  if (!assigned || assessment.supersededAt !== null) return false;
  return assessment.submittedAt !== null || actorEmployeeId === assessment.authorEmployeeId;
}

/** Callers supply the effective active cohort, after applying permitted filters. */
export function privateTeamAggregatesVisible(activeEmployeeCount: number): boolean {
  return activeEmployeeCount >= 5;
}

/** Exact qualification recognition is independent of proficiency rank. */
export type ActiveAward = { competencyId: number; revokedAt: string | null };
export type QualificationReadiness =
  | { state: "no_requirement"; requiredCompetencyId: null }
  | { state: "recognised" | "not_recorded"; requiredCompetencyId: number };

export function qualificationReadiness(
  requiredCompetencyId: number | null,
  awards: readonly ActiveAward[]
): QualificationReadiness {
  if (requiredCompetencyId === null) return { state: "no_requirement", requiredCompetencyId: null };
  return {
    state: awards.some(
      (award) => award.competencyId === requiredCompetencyId && award.revokedAt === null
    )
      ? "recognised"
      : "not_recorded",
    requiredCompetencyId,
  };
}

export type ApprovalAssessment = {
  complete: boolean;
  missingCriterionIds: number[];
  belowTargetCriterionIds: number[];
  duplicateCriterionIds: number[];
  unknownCriterionIds: number[];
};

/** Keep observed gaps separate from completeness and the lead's award discretion. */
export function assessReviewerAnswers(
  framework: FrameworkSnapshot,
  answers: readonly AssessmentAnswer[]
): ApprovalAssessment {
  const allowedRanks = new Set(framework.levels.map((level) => level.rank));
  const expectedIds = new Set(framework.criteria.map((criterion) => criterion.criterionId));
  const seen = new Set<number>();
  const duplicates = new Set<number>();
  for (const answer of answers) {
    if (seen.has(answer.criterionId)) duplicates.add(answer.criterionId);
    seen.add(answer.criterionId);
  }
  const unknown = [...seen].filter((id) => !expectedIds.has(id));
  const missing: number[] = [];
  const below: number[] = [];
  for (const criterion of framework.criteria) {
    const answer = answers.find((item) => item.criterionId === criterion.criterionId);
    if (!answer || answer.rank === null || !allowedRanks.has(answer.rank)) {
      missing.push(criterion.criterionId);
    } else if (answer.rank < criterion.targetRank) {
      below.push(criterion.criterionId);
    }
  }
  return {
    complete:
      framework.criteria.length > 0 &&
      missing.length === 0 &&
      duplicates.size === 0 &&
      unknown.length === 0,
    missingCriterionIds: missing,
    belowTargetCriterionIds: below,
    duplicateCriterionIds: [...duplicates],
    unknownCriterionIds: unknown,
  };
}

/** Decision policy only; callers must independently authorise the current lead. */
export function approvalAllowed(assessment: ApprovalAssessment, justification: string): boolean {
  return (
    assessment.complete &&
    (assessment.belowTargetCriterionIds.length === 0 || justification.trim().length > 0)
  );
}

export type CriterionObservation = {
  criterionId: number;
  criterionRevision: number;
  scaleVersionId: number;
  rank: number;
};
export type CriterionGap =
  | { state: "not_assessed"; targetRank: number; rank: null }
  | { state: "below_target" | "at_or_above_target"; targetRank: number; rank: number };

/** Numeric ranks are comparable only within the same criterion and scale revisions. */
export function criterionGap(
  criterion: CriterionSnapshot,
  scaleVersionId: number,
  observation: CriterionObservation | null
): CriterionGap {
  if (
    !observation ||
    observation.criterionId !== criterion.criterionId ||
    observation.criterionRevision !== criterion.criterionRevision ||
    observation.scaleVersionId !== scaleVersionId
  ) {
    return { state: "not_assessed", targetRank: criterion.targetRank, rank: null };
  }
  return {
    state: observation.rank >= criterion.targetRank ? "at_or_above_target" : "below_target",
    targetRank: criterion.targetRank,
    rank: observation.rank,
  };
}

export type AssignmentExceptionBinding = {
  employeeId: number;
  startingRoleId: number | null;
  startingRoleRevision: number;
  targetRoleId: number;
  requiredCompetencyId: number;
  requiredCompetencyRevision: number;
};

/** Match policy only; consumption must be atomic with the role assignment. */
export function exceptionBindingMatches(
  approved: AssignmentExceptionBinding & { state: string },
  current: AssignmentExceptionBinding
): boolean {
  return (
    approved.state === "approved" &&
    approved.employeeId === current.employeeId &&
    approved.startingRoleId === current.startingRoleId &&
    approved.startingRoleRevision === current.startingRoleRevision &&
    approved.targetRoleId === current.targetRoleId &&
    approved.requiredCompetencyId === current.requiredCompetencyId &&
    approved.requiredCompetencyRevision === current.requiredCompetencyRevision
  );
}
