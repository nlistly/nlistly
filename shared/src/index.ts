import type { DepartmentScopeReview, OrgScopeGrantInput } from "./organisation/organisation.js";
import type { GraduateEnrolmentItem, GraduatePlacementReminder } from "./graduates/graduates.js";
export * from "./recruitment/scheduling.js";
export * from "./capability/capability.js";
export * from "./capability/capabilityLabels.js";
export * from "./capability/capabilitySkills.js";
export * from "./capability/capabilityAnalytics.js";
export * from "./transfer/historicalCapability.js";
export * from "./organisation/organisation.js";
export * from "./platform/notifications.js";
export * from "./platform/push.js";
export * from "./recruitment/interviewJob.js";
export * from "./recruitment/interviewChat.js";
export * from "./organisation/teams.js";
export * from "./platform/installation.js";
export * from "./platform/navigation.js";
export * from "./platform/auditHistory.js";
export * from "./settings/feedback.js";
export * from "./settings/adminHomeActions.js";
export * from "./transfer/employeeImport.js";

export type HealthResponse = {
  status: "ok" | "degraded";
  api: "connected";
  service: "nlistly-api";
  database: "connected" | "unavailable";
};

export type HomeActionContext = "visible" | "mine";
export {
  capabilityHomeActions,
  capabilityHomeDestination,
  type CapabilityHomeCounts,
} from "./capability/capabilityHomeActions.js";

/** Stable queue identity shared by counters and `/api/home-actions/:id/items`. */
export type HomeAction = {
  id: string;
  label: string;
  icon: string;
  count: number;
  minRole: SecurityRole;
};

export type HomeActionsResponse = {
  /** The caller's security role, or "none" when they hold no role at all. */
  role: string;
  actions: HomeAction[];
};

export type HomeActionApplicantItem = {
  id: number;
  rarReq: string | null;
  roleName: string | null;
  statusName: string | null;
  /** Stored status colour; absent only on older API payloads. */
  statusColor?: string | null;
  applicantCount: number;
};

export type HomeActionInterviewItem = {
  id: number;
  applicantId: number;
  firstName: string | null;
  lastName: string | null;
  rarReq: string | null;
  roleName: string | null;
  interviewType: string | null;
  scheduledAt: string;
  locationName: string | null;
  roomName: string | null;
  mineUnpublished: boolean;
};

export type HomeActionScheduleItem = {
  applicantId: number;
  rarId: number;
  firstName: string | null;
  lastName: string | null;
  rarReq: string | null;
  roleName: string | null;
  workflowStateName: string | null;
};

export type HomeActionInductionItem = {
  id: number;
  starterName: string;
  plannedEmploymentStartDate: string | null;
  plannedInductionStartDate: string | null;
  pendingCount: number;
  taskTitles: string[];
};
export type HomeActionItemsResponse =
  | { kind: "graduate-enrolment"; items: GraduateEnrolmentItem[] }
  | {
      kind: "graduate-rotation-placement" | "graduate-upcoming-rotations";
      items: GraduatePlacementReminder[];
    }
  | { kind: "induction"; items: HomeActionInductionItem[] }
  | { kind: "applicant"; items: HomeActionApplicantItem[] }
  | { kind: "interview"; items: HomeActionInterviewItem[] }
  | { kind: "schedule"; items: HomeActionScheduleItem[] };

export type SecurityRole = "user" | "induction" | "graduate" | "recruiter" | "manager" | "admin";

export type Permission =
  | "view:teams"
  | "manage:teams"
  | "import:workday"
  | "import:employees"
  | "import:historical-assessments"
  | "export:data"
  | "view:capability"
  | "view:org"
  | "view:settings"
  /** Reporting access is independent of applicant mutation authority. */
  | "view:reports"
  | "manage:settings"
  | "manage:question-bank"
  | "manage:interviews"
  | "manage:graduates"
  | "manage:induction"
  | "manage:people"
  | "manage:rar"
  | "manage:applicants"
  | "manage:offer-outcomes"
  | "manage:security"
  | "manage:review-decisions"
  | "delete:people"
  /** Administrator-only deletion; managers may disable instead. */
  | "delete:questions";

const baseUser: Permission[] = ["view:capability", "view:org", "view:teams"];
const baseRecruiter: Permission[] = [
  ...baseUser,
  "manage:rar",
  "manage:applicants",
  "manage:interviews",
  "view:reports",
  "import:workday",
];
const baseManager: Permission[] = [
  ...baseRecruiter,
  "manage:people",
  "manage:question-bank",
  "manage:review-decisions",
  "manage:teams",
  "manage:induction",
  "manage:graduates",
];
const baseAdmin: Permission[] = [
  ...baseManager,
  "manage:offer-outcomes",
  "view:settings",
  "manage:settings",
  "manage:security",
  "delete:people",
  "delete:questions",
  "import:historical-assessments",
  "export:data",
  "import:employees",
];

export const rolePermissions: Record<SecurityRole, Permission[]> = {
  user: baseUser,
  graduate: [...baseUser, "manage:graduates"],
  induction: [...baseUser, "manage:induction"],
  recruiter: [...baseRecruiter, "manage:offer-outcomes"],
  manager: baseManager,
  admin: baseAdmin,
};

/** Canonical role list in display order. Action grants must use the permission matrix. */
export const roleOrder: SecurityRole[] = [
  "user",
  "graduate",
  "induction",
  "recruiter",
  "manager",
  "admin",
];

export function isSecurityRole(value: unknown): value is SecurityRole {
  return roleOrder.some((role) => role === value);
}

/** Tier ceiling for employee edits; scope and self-edit checks are separate. */
export function canEditEmployee(
  actor: SecurityRole | null,
  targetRole: SecurityRole | null
): boolean {
  if (!hasPermission(actor, "manage:people")) return false;
  if (actor === "admin") return true;
  return targetRole === "user" || targetRole === null;
}

/** Missing or unknown roles grant no permissions. */
export function hasPermission(
  role: SecurityRole | undefined | null,
  permission: Permission
): boolean {
  return isSecurityRole(role) && rolePermissions[role].includes(permission);
}

export const baseSecurityRoles = ["user", "manager", "admin"] as const;
export type BaseSecurityRole = (typeof baseSecurityRoles)[number];
export const specialistRoles = ["recruiter", "graduate", "induction"] as const;
export type SpecialistRole = (typeof specialistRoles)[number];
export type SpecialistAssignment = {
  role: SpecialistRole;
  scope: "organisation" | "departments" | "legacy";
  departmentIds: number[];
};

export function specialistForPermission(permission: Permission): SpecialistRole | undefined {
  if (permission === "manage:offer-outcomes") return "recruiter";
  if (permission === "manage:graduates") return "graduate";
  if (permission === "manage:induction") return "induction";
  if (
    permission !== "view:capability" &&
    permission !== "view:org" &&
    permission !== "view:teams" &&
    baseRecruiter.includes(permission)
  )
    return "recruiter";
  return undefined;
}

export function hasAccessPermission(
  role: SecurityRole | null | undefined,
  permission: Permission,
  assignments: readonly SpecialistAssignment[] = []
): boolean {
  const specialist = specialistForPermission(permission);
  return (
    isSecurityRole(role) &&
    (hasPermission(role, permission) ||
      (specialist !== undefined &&
        assignments.some((assignment) => assignment.role === specialist)))
  );
}

/** Canonicalize set ordering without mutating the editor draft or stored assignments. */
export function canonicalSpecialistAssignments(
  assignments: readonly SpecialistAssignment[]
): SpecialistAssignment[] {
  return assignments
    .map(({ role, scope, departmentIds }) => ({
      role,
      scope,
      departmentIds: [...departmentIds].sort((a, b) => a - b),
    }))
    .sort((a, b) => specialistRoles.indexOf(a.role) - specialistRoles.indexOf(b.role));
}

export type SecurityAccessSnapshot = {
  securityRole: BaseSecurityRole | null;
  specialistAssignments: SpecialistAssignment[];
};

export type DisciplineLeadExpectation = {
  disciplineId: number;
  leadEmployeeId: number | null;
};

export type DisciplineLeadOption = DisciplineLeadExpectation & {
  name: string;
  leadName: string | null;
};

export type DisciplineLeadUpdate = {
  /** Previously viewed lead IDs for the union of the employee's current and proposed disciplines. */
  expected: DisciplineLeadExpectation[];
  selected: number[];
};

/** Exact department IDs for this appointment. An empty selection removes it. */
export type MobilityCoordinatorUpdate = { expected: number[]; selected: number[] };

export type DepartmentScopesUpdate = {
  review: DepartmentScopeReview;
  expected: OrgScopeGrantInput[];
  selected: OrgScopeGrantInput[];
};

export type SecurityAccessUpdate = {
  /** Omit to preserve ordinary department grants, even when revoking base access. */
  departmentScopes?: DepartmentScopesUpdate;
  /** Omit to leave this appointment untouched, even when revoking base access. */
  mobilityCoordinator?: MobilityCoordinatorUpdate;
  /** Omit to leave canonical discipline appointments untouched, even when revoking base access. */
  disciplineLead?: DisciplineLeadUpdate;
  /** Omit to keep current assignments unless base access is revoked. */
  specialistAssignments?: SpecialistAssignment[];
  expected: SecurityAccessSnapshot;
};

export type SecurityRoleInput = {
  /** Null revokes: the person keeps their record and loses every permission. */
  securityRole: BaseSecurityRole | null;
} & SecurityAccessUpdate;

export const vuetiwatchThemeNames = [
  "classic",
  "paper",
  "slate",
  "graphite",
  "atlas",
  "atlasDark",
  "atlasSepia",
  "calm",
  "lux",
  "soft",
  "candy",
  "clay",
  "morph",
  "sketchy",
  "brutalist",
  "liquidGlass",
  "darkGlass",
  "aurora",
  "neon",
] as const;
export type VuetiwatchThemeName = (typeof vuetiwatchThemeNames)[number];

export type ThemeScheme = "corporate" | VuetiwatchThemeName;

export type ThemeMode = "system" | "light" | "dark";

export type ThemePreferenceInput = {
  scheme: ThemeScheme;
  mode: ThemeMode;
};

/** Session projection returned by `/api/auth/me` and `/api/auth/login`. */
export type AuthenticatedUser = {
  username: string;
  displayName?: string;
  role: SecurityRole | null;
  specialistAssignments?: SpecialistAssignment[];
  employeeId: number | null;
  firstName: string | null;
  lastName: string | null;
  preferredScheme: ThemeScheme | null;
  preferredMode: ThemeMode | null;
};

export type Rar = {
  id: number;
  isGraduate?: boolean;
  orgUnitId?: number;
  orgUnitName?: string;
  hiringManagerEmployeeId?: number | null;
  hiringManagerName?: string | null;
  recruiterEmployeeIds?: number[];
  recruiterNames?: string[];
  link: string;
  req: string | null;
  roleId: number;
  quantity: number;
  locationId: number;
  statusId: number;
  why: string | null;
  notes: string | null;
  roleName: string | null;
  locationName: string | null;
  statusName: string | null;
  /** Stored status colour; absent only on older API payloads. */
  statusColor?: string | null;
  statusStage: "start" | "end" | "in_progress" | null;
  createdAt: string;
  updatedAt: string;
  createdByEmployeeId: number;
};

export type RarInput = Omit<
  Rar,
  | "id"
  | "createdAt"
  | "updatedAt"
  | "createdByEmployeeId"
  | "roleName"
  | "locationName"
  | "statusName"
  | "statusColor"
  | "statusStage"
  | "orgUnitName"
  | "hiringManagerName"
  | "recruiterNames"
>;

export type RarStatusStage = "start" | "end" | "in_progress";

export const CLOSED_RAR_STAGE: RarStatusStage = "end";

export type Location = {
  id: number;
  name: string;
  timeZone: string;
  /** "HH:MM:SS" wall clock in `timeZone`. */
  opensAt: string;
  /** "HH:MM:SS" wall clock in `timeZone`. */
  closesAt: string;
  rooms: LocationRoom[];
};

export type LocationRoom = {
  id: number;
  name: string;
};

export type InterviewTypeOption = {
  id: number;
  name: string;
  durationMinutes: number;
  /** Minimum counts by job-role ID, not application security tier. */
  panelRequirements: PanelRequirement[];
};

export type PanelRequirement = {
  id: number;
  roleId: number;
  roleName: string | null;
  minCount: number;
};

export type PanelRequirementInput = {
  roleId: number;
  minCount: number;
};

export type RoomInput = {
  name: string;
};

export type RarOptions = {
  requisitionLinks?: import("./recruitment/requisitionLinks.js").RequisitionLinkTemplates;
  roles: Array<{ id: number; name: string; title: string }>;
  locations: Array<Location>;
  statuses: Array<{
    id: number;
    name: string;
    sortOrder: number;
    stage: RarStatusStage;
    color?: string;
  }>;
};

export type AdminData = {
  roles: Array<{
    id: number;
    name: string;
    title: string;
    payBandId: number;
    payBandName: string | null;
    competencyId: number;
    competencyName: string | null;
    disciplineId: number | null;
    disciplineName: string | null;
  }>;
  locations: Location[];
  statuses: RarOptions["statuses"];
  teams: Array<{ id: number; name: string; orgUnitId?: number; orgUnitName?: string }>;
  questions: InterviewQuestion[];
  interviewTypes: InterviewTypeOption[];
  disciplines: Discipline[];
  competencies: Competency[];
  payBands: PayBand[];
};

export type RoleInput = {
  name: string;
  title: string;
  payBandId: number;
  competencyId: number;
};
/** Name edits cannot reset hours or zone; those use `LocationHoursInput`. */
export type LocationInput = { name: string };

export type LocationHoursInput = {
  timeZone: string;
  opensAt: string;
  closesAt: string;
};
export type StatusInput = Omit<AdminData["statuses"][number], "id">;
export type TeamInput = Omit<AdminData["teams"][number], "id" | "orgUnitName">;

/** One RAR application; the recruitment person is a separate ApplicantProfile. */
export type Applicant = {
  id: number;
  rarId: number;
  applicantProfileId: number;
  workflowStateId: number;
  firstName: string | null;
  lastName: string | null;
  currentOrganisation: string | null;
  currentRole: string | null;
  education: string | null;
  defenceClearance: string | null;
  clearanceHeld: string | null;
  itarEligible: boolean | null;
  defenceExperience: string | null;
  suitability: string | null;
  workflowStateName: string | null;
  rarReq: string | null;
  rarLink: string | null;
};

export type ApplicantInput = {
  /** Attach an existing recruitment identity instead of creating a new one. */
  applicantProfileId?: number;
  firstName: string;
  lastName: string;
  currentOrganisation: string;
  currentRole: string;
  education: string;
  defenceClearance: string;
  clearanceHeld: string | null;
  itarEligible: boolean;
  defenceExperience: string;
  suitability: string;
};

export type ApplicantUpdateInput = Omit<ApplicantInput, "applicantProfileId">;

/** A recruitment identity, distinct from the applications made against RARs. */
export type ApplicantProfileInput = { firstName: string; lastName: string };
export type ApplicantProfile = ApplicantProfileInput & {
  availableForEmployeeLink?: boolean;
  id: number;
  employeeId: number | null;
  employeeName: string | null;
  applicationCount: number;
};
export type ApplicantProfileDetail = ApplicantProfile & { applications: Applicant[] };
/** Explicit, manager-authorized employment link; neither branch grants access. */
export type ApplicantProfileEmployeeLinkInput =
  | { employeeId: number; employee?: never; requireActiveEmployee?: true }
  | { employee: EmployeeInput; employeeId?: never; requireActiveEmployee?: never };

export type ApplicantHistoryEvent = {
  id: number;
  action: "created" | "updated" | "workflow_state_changed" | "deleted";
  changedBy: string;
  changedAt: string;
  details: {
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    [key: string]: unknown;
  };
};

/** Application-scoped conversation, separate from private scored interview notes.
 * Only the author may edit or delete a message, including for administrators.
 */
export type ApplicantNote = {
  id: number;
  applicantId: number;
  body: string;
  /** The employee who authored this note; ownership survives account renames. */
  employeeId: number;
  authorName: string;
  createdAt: string;
  /** When the note was last edited; null when it has never been edited. */
  editedAt: string | null;
};

export type ApplicantNoteInput = { body: string };

/** A discipline, derived from the relevant role requirement or held competency. */
export type Discipline = {
  id: number;
  name: string;
};

export type PayBand = { id: number; name: string };
export type PayBandInput = { name: string };

export type Competency = {
  id: number;
  name: string;
  disciplineId: number;
  disciplineName: string | null;
};

export type DisciplineInput = {
  name: string;
};

export type CompetencyInput = {
  name: string;
  disciplineId: number;
};

export const APPLICANT_NOTE_MAX_LENGTH = 2000;

export type WorkflowStateSection = "entry" | "active" | "rejected";

export type WorkflowOptions = {
  states: Array<{ id: number; name: string; sortOrder: number; section: WorkflowStateSection }>;
};

export type EmployeeSummary = {
  id: number;
  firstName: string;
  lastName: string;
  namecode: string | null;
};

export type Employee = {
  specialistAssignments?: SpecialistAssignment[] | null;
  id: number;
  orgUnitId?: number;
  orgUnitName?: string;
  namecode: string | null;
  /** Explicit work address for calendar attendees; never inferred from namecode. */
  email?: string | null;
  firstName: string;
  lastName: string;
  teamId: number | null;
  roleId: number | null;
  /** Optional for compatibility with older read clients; current server emits null when unset. */
  lineManagerId?: number | null;
  competencyId: number | null;
  competencyName: string | null;
  locationId: number | null;
  teamName: string | null;
  roleName: string | null;
  locationName: string | null;
  securityRole: SecurityRole | null;
  disabled: boolean;
};

export type EmployeeInput = {
  namecode: string | null;
  /** Omission preserves the department; creation must resolve an authorised unit. */
  orgUnitId?: number;
  /** Omission preserves the stored address; null clears it. */
  email?: string | null;
  firstName: string;
  lastName: string;
  teamId: number | null;
  roleId: number | null;
  /** Omission preserves the reporting line; explicit null clears it. */
  lineManagerId?: number | null;

  locationId: number | null;
};

export type EmployeeOptions = {
  teams: Array<{ id: number; name: string; orgUnitId?: number; orgUnitName?: string }>;
  roles: Array<{ id: number; name: string }>;
  locations: Array<{ id: number; name: string }>;
  competencies: Competency[];
};

export type AvailabilitySlot = {
  id: number;
  weekday: number;
  startTime: string;
  /** "HH:MM:SS" wall clock in the person's zone. Exclusive: 12:00 is free. */
  endTime: string;
};

/** Zone and hours derive from employee location; null uses the application fallback. */
export type EmployeeAvailability = {
  employeeId: number;
  timeZone: string | null;
  businessHours: { opensAt: string; closesAt: string } | null;
  slots: AvailabilitySlot[];
};

export type AvailabilitySlotInput = {
  weekday: number;
  startTime: string;
  endTime: string;
};

/** Replace the complete week; omitted slots are removed and zone is location-derived. */
export type AvailabilityInput = {
  slots: AvailabilitySlotInput[];
};

export type PanelSuggestion = {
  employeeId: number;
  firstName: string | null;
  lastName: string | null;
  namecode: string | null;
  roleName: string | null;
  timeZone: string | null;
  reasons: string[];
};

export type SlotSuggestion = {
  scheduledAt: string;
  durationMinutes: number;
  roomId: number;
  roomName: string | null;
  warnings: string[];
};

/** Read-only suggestions; booking requires separate confirmation. */
export type InterviewSuggestions = {
  locationId: number;
  durationMinutes: number;
  days: number;
  panel: PanelSuggestion[];
  slots: SlotSuggestion[];
  bestEffort: boolean;
  notes: string[];
};

export type CalendarPanelist = {
  employeeId: number;
  firstName: string | null;
  lastName: string | null;
  namecode: string | null;
  roleName: string | null;
  timeZone: string | null;
  /** The most recent interview they sat on, or null for never. */
  lastServedAt: string | null;
  servicesInWindow: number;
  reasons: string[];
};

export type CalendarBlock = {
  start: string;
  hour: string;
  count: number;
  applicantBusy: boolean;
  busyRoomIds: number[];
  panelists: CalendarPanelist[];
};

export type CalendarDay = {
  date: string;
  weekday: number;
  blocks: CalendarBlock[];
};

/** Read-only scheduling calendar; selections use the ordinary booking routes. */
export type AvailabilityCalendar = {
  locationId: number;
  locationName: string;
  timeZone: string;
  durationMinutes: number;
  weekStart: string;
  weekEnd: string;
  hours: string[];
  days: CalendarDay[];
  rooms: Array<{ id: number; name: string }>;
  notes: string[];
};

export type EmployeeHistoryEntry = {
  type: "created" | "updated" | "deleted" | "team_changed" | "role_changed";
  occurredAt: string;
  description: string;
  changedBy: string | null;
  changedByEmployeeId: number | null;
  details: string[];
};

export type InterviewInput = {
  scheduledAt: string;
  locationId: number;
  /** rooms.id; must belong to locationId and be free for the full interval. */
  roomId: number;
  panelMemberIds: number[];
};

/** Duration is snapshotted from the type on scheduling, not supplied by callers. */
export type InterviewDuration = {
  durationMinutes: number;
};

export type Interview = {
  id: number;
  rarApplicantId: number;
  interviewType: "technical" | "soft-skills";
  scheduledAt: string;
  /** The interview's own duration, snapshotted from its type at scheduling. */
  durationMinutes: number;
  locationId: number;
  locationName: string | null;
  roomId: number;
  roomName: string | null;
  panelMembers: PanelMemberInfo[];
  /** Review was explicitly opened with submissions outstanding; not publication. */
  reviewOpened?: boolean;
  reviewDecided?: boolean;
};

/** Panel-picker identity plus the history used for fairness hints. */
export type EmployeeSearch = EmployeeSummary & {
  /** The most recent interview they sat on, or null for never. */
  lastServedAt: string | null;
  servicesInWindow: number;
  timeZone: string | null;
};

export type PanelMemberInfo = EmployeeSummary & {
  finalSummary: string | null;
  published: boolean;
};

export type InterviewWithPanelMemberInfo = Interview & {
  applicantFirstName: string | null;
  applicantLastName: string | null;
  rarReq: string | null;
  rarId: number;
  roleName: string | null;
  panelMemberNames: string;
  publishedCount: number;
  isComplete: boolean;
};

export type InterviewHistoryEntry = InterviewWithPanelMemberInfo;

export type InterviewType = "technical" | "soft-skills";

export type PublishNotesInput = {
  summary: string | null;
};

export type InterviewQuestion = {
  id: number;
  orgUnitId?: number;
  orgUnitName?: string;
  question: string;
  interviewType: InterviewType;
  expectedAnswer: string | null;
  appliesToAllRoles: boolean;
  weight: number;
  roleIds: number[];
  roleNames: string[];
  sortOrder: number;
  /** Disabling prevents future adoption; existing snapshots keep the question. */
  active: boolean;
};

export type InterviewQuestionInput = {
  orgUnitId?: number;
  question: string;
  interviewType: InterviewType;
  expectedAnswer: string | null;
  appliesToAllRoles: boolean;
  weight: number;
  roleIds: number[];
};

export type InterviewQuestionWithNote = InterviewQuestion & {
  note: string | null;
  rating: number | null;
  skipped: boolean;
};

export type InterviewQuestionAnswer = {
  id: number;
  panelMemberId: number;
  questionId: number;
  notes: string;
  rating: number | null;
  skipped: boolean;
  createdAt: string;
};

export type QuestionAnswerInput = {
  notes: string;
  rating: number | null;
  skipped: boolean;
};

export type ReviewDecision = "proceed" | "not_proceed";

export type ReviewDecisionInput = {
  decision: ReviewDecision;
  note?: string | null;
};

/** A panel member as shown on the review page (identity + submission state). */
export type ReviewPanelMember = EmployeeSummary & {
  employeeId: number;
  panelMemberId: number;
  submitted: boolean;
  finalSummary: string | null;
};

export type ReviewQuestion = {
  questionId: number;
  question: string;
  weight: number;
  sortOrder: number;
  answers: ReviewQuestionAnswer[];
};

export type ReviewQuestionAnswer = {
  panelMemberId: number;
  rating: number | null;
  skipped: boolean;
  notes: string;
};

export type ReviewDecisionRecord = {
  decision: ReviewDecision;
  note: string | null;
  employeeId: number;
  decidedByName: string;
  decidedAt: string;
};

/** Audited permission to review an incomplete panel without disclosing its drafts. */
export type InterviewReviewOverride = {
  employeeId: number;
  openedByName: string;
  openedAt: string;
  reason: string;
  bypassedPanelMemberIds: number[];
};

export type InterviewReview = {
  applicantId: number;
  applicantFirstName: string | null;
  applicantLastName: string | null;
  rarId: number;
  rarReq: string | null;
  roleName: string | null;
  interview: {
    id: number;
    scheduledAt: string;
    locationName: string | null;
    roomName: string | null;
  };
  workflowStateId: number;
  workflowStateName: string | null;
  questions: ReviewQuestion[];
  panelMembers: ReviewPanelMember[];
  submittedCount: number;
  panelSize: number;
  allSubmitted: boolean;
  /** Explicit readiness override; never changes actual submission counts or draft privacy. */
  reviewOverride?: InterviewReviewOverride | null;
  decision: ReviewDecisionRecord | null;
};

/** Mean non-skipped panel ratings (0–5); null means unrated or no interview, not zero. */
export type ApplicantRoundScores = {
  technicalAverage: number | null;
  softSkillsAverage: number | null;
};

export type RoundQuestionScore = {
  questionId: number;
  question: string;
  weight: number;
  average: number | null;
  ratedCount: number;
  skippedCount: number;
};

export type RoundScoreBreakdown = {
  average: number | null;
  ratedCount: number;
  skippedCount: number;
  panelSize: number;
  questions: RoundQuestionScore[];
};

export type ApplicantWithScores = Applicant &
  ApplicantRoundScores & {
    offerStatus?: "pending" | "negotiating";
    unreadOfferUpdates?: boolean;
    hasOfferHistory?: boolean;
    rounds: {
      technical: RoundScoreBreakdown | null;
      "soft-skills": RoundScoreBreakdown | null;
    };
  };

export type FinalAssessmentResponse = {
  applicants: ApplicantWithScores[];
};

/** Named transition targets are resolved at runtime, never by seed IDs. */
export const FINAL_ASSESSMENT_STATE = "Final assessment";
export * from "./recruitment/offers.js";
export { isCalendarDate } from "./calendarDate.js";
export const OFFER_STATE = "Offer";
export const HIRED_STATE = "Hired";
export const NEW_STATE = "New";
export const SCREENED_STATE = "Screened";
export const TECHNICAL_INTERVIEW_STATE = "Technical interview";
export const REJECTED_TECHNICAL_STATE = "Rejected - Technical interview";
export const REJECTED_SOFT_SKILLS_STATE = "Rejected - Soft-skills interview";
export const REJECTED_SCREENED_STATE = "Rejected - Screened";

/** Board-only transitions by source name; absent sources have no allowed targets.
 * Renaming a named state stops it matching, as with other pipeline name rules.
 */
export const boardDragTransitions: Record<string, string[]> = {
  [NEW_STATE]: [SCREENED_STATE, TECHNICAL_INTERVIEW_STATE, REJECTED_SCREENED_STATE],
  [SCREENED_STATE]: [NEW_STATE, TECHNICAL_INTERVIEW_STATE, REJECTED_SCREENED_STATE],
  [REJECTED_SCREENED_STATE]: [NEW_STATE, SCREENED_STATE],
};

export function canDragBetween(
  fromStateName: string | null | undefined,
  toStateName: string | null | undefined
): boolean {
  if (!fromStateName || !toStateName) return false;
  return (boardDragTransitions[fromStateName] ?? []).includes(toStateName);
}

export type InterviewReviewType = "technical" | "soft-skills";

export type InterviewReviewStage = {
  type: InterviewReviewType;
  interviewLabel: string;
  reviewLabel: string;
  proceedLabel: string;
  nextRoundLabel: string;
  notePlaceholder: string;
  proceedTarget: string;
  rejectTarget: string;
};

export const interviewReviewStages: Record<InterviewReviewType, InterviewReviewStage> = {
  technical: {
    type: "technical",
    interviewLabel: "Technical interview",
    reviewLabel: "Technical interview review",
    proceedLabel: "Proceed to soft-skills interview",
    nextRoundLabel: "soft-skills interview round",
    notePlaceholder: "e.g. Both panelists recommend moving to soft-skills.",
    proceedTarget: "Soft-skills interview",
    rejectTarget: REJECTED_TECHNICAL_STATE,
  },
  "soft-skills": {
    type: "soft-skills",
    interviewLabel: "Soft-skills interview",
    reviewLabel: "Soft-skills interview review",
    proceedLabel: "Proceed to final assessment",
    nextRoundLabel: "final-assessment round",
    notePlaceholder: "e.g. Strong soft-skills fit - recommend final assessment.",
    proceedTarget: "Final assessment",
    rejectTarget: REJECTED_SOFT_SKILLS_STATE,
  },
};

export function isInterviewReviewType(value: unknown): value is InterviewReviewType {
  return value === "technical" || value === "soft-skills";
}

/** Report buckets follow structural stage/section fields; only hired uses a name.
 * Durations use recorded creation/audit timestamps, in days.
 */
export type ReportRarStatusRow = {
  statusId: number;
  statusName: string;
  stage: RarStatusStage;
  rarCount: number;
  requestedQuantity: number;
};

export type ReportRarAgeingRow = {
  rarId: number;
  req: string | null;
  roleName: string | null;
  locationName: string | null;
  statusName: string | null;
  requestedQuantity: number;
  applicantCount: number;
  daysOpen: number;
};

export type ReportFunnelRow = {
  stateId: number;
  stateName: string;
  section: WorkflowStateSection;
  sortOrder: number;
  currentCount: number;
  share: number;
};

/** Age in the current state from the latest transition or creation audit.
 * Applications without audit history are excluded, including from applicantCount.
 */
export type ReportStageDurationRow = {
  stateId: number;
  stateName: string;
  section: WorkflowStateSection;
  sortOrder: number;
  applicantCount: number;
  averageDays: number;
  medianDays: number;
  longestDays: number;
};

export type ReportLocationRow = {
  locationId: number;
  locationName: string;
  openRarCount: number;
  requestedQuantity: number;
  applicantCount: number;
};

export type PipelineReport = {
  generatedAt: string;
  totals: {
    rars: number;
    openRars: number;
    openRequestedQuantity: number;
    applicants: number;
    activeApplicants: number;
    hired: number;
    rejected: number;
  };
  rarStatuses: ReportRarStatusRow[];
  rarAgeing: ReportRarAgeingRow[];
  funnel: ReportFunnelRow[];
  stageDurations: ReportStageDurationRow[];
  locations: ReportLocationRow[];
};

export type WorkdayImportIssue = {
  row: number;
  message: string;
};

export type WorkdayImportSummary = {
  requisitions: number;
  applicants: number;
  newRequisitions: number;
  existingRequisitions: number;
  newApplicants: number;
  existingApplicants: number;
};

export type WorkdayImportPreview = WorkdayImportSummary & {
  issues: WorkdayImportIssue[];
  rows?: { total: number; included: number; excluded: number };
  rowResults?: import("./recruitment/workday.js").WorkdayImportRow[];
};

export * from "./recruitment/requisitionLinks.js";
export * from "./recruitment/interviewCalendar.js";
export * from "./recruitment/workday.js";
export * from "./induction/induction.js";
export * from "./graduates/graduates.js";
