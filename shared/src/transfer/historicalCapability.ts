import type {
  AssessmentAnswer,
  CriterionSnapshot,
  FrameworkSnapshot,
} from "../capability/capability.js";

export type HistoricalCriterionSnapshot = Omit<CriterionSnapshot, "targetRank">;

export type HistoricalColumns = {
  area: string;
  code: string;
  title: string;
  selfScore: string;
  evidence: string;
  assessorScore: string;
  notes: string;
};
export type HistoricalSourceRow = {
  row: number;
  area: string;
  code: string;
  title: string;
  selfScore: string | null;
  evidence: string;
  assessorScore: string | null;
  notes: string;
  /** Server-pinned definition for evidence outside the qualification targets. */
  mappedCriterion?: HistoricalCriterionSnapshot;
};
export type HistoricalInspection = {
  filename: string;
  fileHash: string;
  namecode: string | null;
  suggestedDate: string | null;
  suggestedQualification: string | null;
  suggestedAssessor: string | null;
  rows: HistoricalSourceRow[];
  warnings: string[];
};
export type HistoricalMapping = {
  columns: HistoricalColumns;
  criteria: Record<string, number | null>;
  levels: Record<string, number | "unassessed" | null>;
  excludedCodes: string[];
};
export type HistoricalFileInput = {
  filename: string;
  content: string;
  employeeId: number;
  frameworkVersionId: number;
  assessmentDate: string;
  assessorEmployeeId: number | null;
  assessorLabel: string;
  qualificationConfirmed: boolean;
  validityConfirmed: boolean;
  mapping: HistoricalMapping;
};
export type HistoricalImportRequest = {
  files: HistoricalFileInput[];
  backfill: Record<string, number | null>;
  reaward?: Record<string, number>;
};
export type HistoricalFilePreview = {
  filename: string;
  employeeId: number;
  competencyId: number;
  assessmentDate: string;
  status: "new" | "duplicate" | "supplement" | "invalid";
  contentHash: string;
  errors: string[];
  warnings: string[];
  criteria: number;
};
export type HistoricalEmployeeResult = {
  employeeId: number;
  status: "imported" | "invalid";
  imported: number;
  skipped: number;
  supplemented?: number;
  qualification: "set" | "unchanged" | "revoked_conflict" | "reawarded" | "reconciled";
  errors: string[];
};
export type HistoricalPreview = {
  files: HistoricalFilePreview[];
  employees: HistoricalEmployeeResult[];
  token: string;
};
export type HistoricalImportContext = {
  canImport: boolean;
  disciplines: Array<{ id: number; name: string }>;
  frameworks: Array<{ id: number; revision: number; snapshot: FrameworkSnapshot }>;
  criteria: Array<{
    id: number;
    code: string;
    name: string;
    disciplineId: number;
    scaleVersionId: number;
    archivedAt?: string | null;
  }>;
  profiles: Array<{
    id: number;
    name: string;
    disciplineId: number;
    version: number;
    mapping: HistoricalMapping;
  }>;
};
export type HistoricalAssessmentSummary = {
  id: number;
  employeeId: number;
  employeeName: string;
  competencyId: number;
  competencyName: string;
  disciplineName: string;
  assessmentDate: string;
  assessorName: string;
  assessorVerified: boolean;
  importedAt: string;
};
export type HistoricalAssessmentDetail = HistoricalAssessmentSummary & {
  frameworkVersionId: number;
  framework: FrameworkSnapshot;
  sourceFilename: string;
  sourceQualification: string | null;
  selfAnswers: AssessmentAnswer[];
  assessorAnswers: AssessmentAnswer[];
  sourceRows: HistoricalSourceRow[];
};
