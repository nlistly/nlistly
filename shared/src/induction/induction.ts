export const INDUCTION_PHASES = ["pre-induction", "in-induction", "post-induction"] as const;
export type InductionPhase = (typeof INDUCTION_PHASES)[number];
export const inductionPhaseLabels: Record<InductionPhase, string> = {
  "pre-induction": "Pre-induction",
  "in-induction": "In-induction",
  "post-induction": "Post-induction",
};
export type InductionLifecycle = "open" | "completed" | "cancelled";
export type InductionTaskState = "pending" | "done" | "not_applicable";
export const INDUCTION_NOTE_MAX_LENGTH = 2000;
export const INDUCTION_REASON_MAX_LENGTH = 2000;
export type InductionRef = { id: number; name: string };
export type InductionPage<T> = { items: T[]; total: number };
export type InductionProgress = { pending: number; done: number; notApplicable: number };
export type InductionTargets = { roleIds: number[]; disciplineIds: number[]; teamIds: number[] };
export type InductionDateSource = "cohort" | "unset";
export type InductionDates = {
  plannedEmploymentStartDate: string | null;
  plannedInductionStartDate: string | null;
  inductionDateSource: InductionDateSource;
};
export type InductionSource =
  | {
      kind: "recruitment";
      applicationId: number;
      rarId?: number;
      rarLink?: string | null;
      recruitmentHref: string | null;
      applicantProfileId?: number;
    }
  | { kind: "manual"; employeeId: number };
export type InductionSummary = {
  id: number;
  revision: number;
  starterName: string;
  source: InductionSource;
  lifecycle: InductionLifecycle;
  activePhase: InductionPhase;
  dates: InductionDates;
  orgUnit: InductionRef;
  role: InductionRef | null;
  discipline: InductionRef | null;
  team: InductionRef | null;
  cohort: InductionRef | null;
  progress: InductionProgress;
  phaseProgress: Record<InductionPhase, InductionProgress>;
};
export type InductionTaskSnapshot = {
  templateId: number;
  templateVersion: number;
  categoryId: number;
  categoryVersion: number;
  categoryName: string;
  categorySortOrder: number;
  phase: InductionPhase;
  title: string;
  description: string | null;
};
export type InductionTask = InductionTaskSnapshot & {
  id: number;
  state: InductionTaskState;
  superseded: boolean;
  reason: string | null;
  changedAt: string;
  changedBy: InductionRef;
};
export type InductionNote = {
  id: number;
  author: InductionRef;
  body: string;
  createdAt: string;
  editedAt: string | null;
  canEdit: boolean;
  canDelete: boolean;
};
export type InductionHistoryAction =
  | "created"
  | "planning_changed"
  | "dates_changed"
  | "cohort_changed"
  | "phase_changed"
  | "task_changed"
  | "tasks_added"
  | "note_added"
  | "note_edited"
  | "note_deleted"
  | "completed"
  | "cancelled"
  | "reopened";
export type InductionHistoryEntry = {
  id: number;
  action: InductionHistoryAction;
  actor: InductionRef;
  createdAt: string;
  summary: string;
};
export type InductionCompletionBlocker =
  | "post_phase_required"
  | "induction_date_required"
  | "employment_date_required"
  | "team_required"
  | "pending_tasks";
export type InductionCapabilities = {
  canEditPlanning: boolean;
  canChangeRoleDepartment: boolean;
  canMovePhase: boolean;
  canComplete: boolean;
  canCancel: boolean;
  canReopen: boolean;
  canAddNote: boolean;
  completionBlockers: InductionCompletionBlocker[];
  requiresEmptyChecklistReason: boolean;
};
export type InductionDetail = InductionSummary & {
  tasksByPhase: Record<InductionPhase, InductionTask[]>;
  notes: InductionNote[];
  history: InductionHistoryEntry[];
  capabilities: InductionCapabilities;
};
export type InductionListQuery = {
  q?: string;
  lifecycle?: InductionLifecycle;
  phase?: InductionPhase;
  source?: "recruitment" | "manual";
  orgUnitId?: number;
  teamId?: number;
  cohortId?: number | null;
  offset?: number;
  limit?: number;
};
export type InductionManualEmployeeOption = {
  id: number;
  name: string;
  orgUnit: InductionRef;
  role: InductionRef | null;
  team: InductionRef | null;
};
export type InductionCohortOption = InductionRef & { plannedInductionStartDate: string | null };
export type InductionCohort = InductionCohortOption & {
  revision: number;
  scopedMemberCount: number;
};
export type InductionManualInput = {
  employeeId: number;
  cohortId: number;
  plannedEmploymentStartDate?: string | null;
};
export type InductionPlacementInput = {
  plannedEmploymentStartDate?: string | null;
  orgUnitId: number;
  roleId: number | null;
  teamId: number | null;
};
export type InductionPlacementOptions = {
  orgUnits: InductionRef[];
  roles: InductionRef[];
  teams: Array<InductionRef & { orgUnitId: number }>;
};
export type InductionPlacementPreview = {
  previewToken: string;
  placement: InductionPlacementInput;
  add: InductionTaskSnapshot[];
  restore: InductionTask[];
  supersede: InductionTask[];
};
export type InductionReopenPreview = {
  previewToken: string;
  add: InductionTaskSnapshot[];
  dates: InductionDates;
};
export type InductionDatesInput = {
  expectedRevision: number;
  plannedEmploymentStartDate?: string | null;
};
export type InductionCohortInput = { expectedRevision: number; cohortId: number | null };
export type InductionPhaseInput = { expectedRevision: number; to: InductionPhase; reason?: string };
export type InductionTaskInput = {
  expectedRevision: number;
  state: InductionTaskState;
  reason?: string;
};
export type InductionCategory = {
  id: number;
  version: number;
  name: string;
  sortOrder: number;
  enabled: boolean;
};
export type InductionCategoryInput = Omit<InductionCategory, "id" | "version">;
export type InductionTemplate = {
  id: number;
  version: number;
  title: string;
  description: string | null;
  phase: InductionPhase;
  categoryId: number;
  enabled: boolean;
  targets: InductionTargets;
};
export type InductionTemplateInput = Omit<InductionTemplate, "id" | "version">;
export type InductionAdminCohort = InductionCohortOption & { revision: number };
export type InductionAdminCohortInput = { name: string; plannedInductionStartDate: string | null };
export type InductionAdminSettings = {
  categories: InductionCategory[];
  templates: InductionTemplate[];
  cohorts: InductionAdminCohort[];
  options: {
    roles: InductionRef[];
    disciplines: InductionRef[];
    teams: Array<InductionRef & { orgUnitId: number }>;
  };
};
export type InductionEmailPreference = { enabled: boolean };
export type InductionHomeItem = {
  inductionId: number;
  starterName: string;
  orgUnitName: string;
  cohortName: string | null;
  activePhase: InductionPhase;
  pendingCount: number;
  plannedInductionStartDate: string | null;
};
