import type {
  CapabilityEmployeeChoice,
  HistoricalColumns,
  HistoricalEmployeeResult,
  HistoricalInspection,
  HistoricalMapping,
  HistoricalPreview,
} from "@nlistly/shared";

export type HistoricalAssessmentImportDraft = {
  key: number;
  file: File;
  filename: string;
  content: string;
  loading: boolean;
  error: string;
  inspection: HistoricalInspection | null;
  inspectSequence: number;
  inspectedColumns: string;
  mapping: HistoricalMapping;
  mappingChoices: Pick<HistoricalMapping, "criteria" | "levels">;
  mappingWarnings: string[];
  mappingConfirmed: boolean;
  employeeQuery: string;
  employeeChoices: CapabilityEmployeeChoice[];
  employeeId: number | null;
  matchingEmployee: boolean;
  employeeMatch: number;
  assessorQuery: string;
  assessorChoices: CapabilityEmployeeChoice[];
  assessorEmployeeId: number | null;
  matchingAssessor: boolean;
  assessorMatch: number;
  frameworkVersionId: number | null;
  assessmentDate: string;
  assessorLabel: string;
  qualificationConfirmed: boolean;
  validityConfirmed: boolean;
  profileId: number | null;
  profileName: string;
  profileMapping: HistoricalMapping | null;
};

type Draft = HistoricalAssessmentImportDraft;
type EditableDraftField =
  | "employeeId"
  | "assessmentDate"
  | "assessorLabel"
  | "assessorEmployeeId"
  | "qualificationConfirmed"
  | "validityConfirmed"
  | "mappingConfirmed"
  | "profileName";
type SelectOption = { title: string; value: number };

export type HistoricalAssessmentFileStep = 1 | 2 | 3;
export type HistoricalAssessmentStepErrors = Record<
  HistoricalAssessmentFileStep,
  readonly string[]
>;

export type HistoricalAssessmentReviewState = {
  drafts: readonly Draft[];
  fileValidation: Readonly<Record<number, HistoricalAssessmentStepErrors>>;
  results: readonly (HistoricalEmployeeResult & { name: string })[];
  active: Draft | null;
  frameworkOptions: readonly SelectOption[];
  writeLocked: boolean;
  profileError: string;
  profileNotice: string;
  canSaveProfile: boolean;
  profileSaving: boolean;
  profileNeedsRefresh: boolean;
  employeeGroups: readonly { id: number; name: string; qualifications: SelectOption[] }[];
  backfill: Readonly<Record<string, number | null>>;
  reaward: Readonly<Record<string, number>>;
  checkError: string;
  checking: boolean;
  validationErrors: readonly string[];
  preview: HistoricalPreview | null;
  canCheck: boolean;
  canImportChecked: boolean;
};

export type HistoricalAssessmentReviewActions = {
  removeFile: (key: number) => void;
  reinspect: (draft: Draft) => Promise<void>;
  changeFramework: (draft: Draft, id: number | null) => void;
  changeColumn: (draft: Draft, key: keyof HistoricalColumns, value: string | null) => void;
  validColumns: (draft: Draft) => boolean;
  profileChoices: (draft: Draft) => SelectOption[];
  applyProfile: (draft: Draft, id: number | null) => void;
  updateField: <K extends EditableDraftField>(draft: Draft, key: K, value: Draft[K]) => void;
  saveProfile: () => Promise<void>;
  refreshProfiles: () => Promise<void>;
  editEmployeeQuery: (draft: Draft, value: string | null) => void;
  matchIdentity: (draft: Draft, kind: "employee" | "assessor") => Promise<void>;
  editAssessorQuery: (draft: Draft, value: string | null) => void;
  updateCriterion: (draft: Draft, code: string, value: number | null) => void;
  criterionOptions: (draft: Draft) => SelectOption[];
  excludeCode: (draft: Draft, code: string, excluded: boolean) => void;
  updateLevel: (draft: Draft, score: string, value: number | "unassessed" | null) => void;
  levelOptions: (draft: Draft) => { title: string; value: number | "unassessed" }[];
  updateBackfill: (id: number, value: number | null) => void;
  updateReaward: (id: number, confirmed: boolean) => void;
  employeeName: (id: number) => string;
  qualificationName: (id: number) => string;
  qualificationAction: (action: string) => string;
  removeEmployee: (id: number) => void;
  checkImport: () => Promise<void>;
  openConfirmation: () => void;
};
