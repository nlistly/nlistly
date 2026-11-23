export const workdayFields = [
  { key: "req", label: "Requisition ID", required: true },
  { key: "role", label: "Role", required: true },
  { key: "location", label: "Location", required: true },
  { key: "quantity", label: "Headcount", required: false },
  { key: "link", label: "RAR", required: false },
  { key: "why", label: "Why", required: false },
  { key: "notes", label: "Requisition notes", required: false },
  { key: "rarStatus", label: "RAR status", required: false },
  { key: "firstName", label: "Applicant first name", required: false },
  { key: "lastName", label: "Applicant last name", required: false },
  { key: "applicantName", label: "Applicant full name", required: false },
  { key: "organisation", label: "Current organisation", required: false },
  { key: "currentRole", label: "Current role", required: false },
  { key: "education", label: "Education", required: false },
  { key: "workflowState", label: "Applicant workflow state", required: false },
  { key: "defenceClearance", label: "Defence clearance", required: false },
  { key: "clearanceHeld", label: "Clearance held", required: false },
  { key: "itarEligible", label: "ITAR eligible", required: false },
  { key: "defenceExperience", label: "Defence experience", required: false },
  { key: "suitability", label: "Suitability", required: false },
] as const;
export type WorkdayField = (typeof workdayFields)[number]["key"];
export const workdayDefaultFields = workdayFields
  .map((field) => field.key)
  .filter((key) => !["req", "firstName", "lastName", "applicantName"].includes(key));
export type WorkdayImportOptions = {
  /** Numeric responsibility defaults for new RARs, never inferred from CSV display names. */
  ownership?: {
    orgUnitId: number;
    hiringManagerEmployeeId: number;
    recruiterEmployeeIds: number[];
  };
  mapping?: Partial<Record<WorkdayField, number | null>>;
  /** Fill missing cells only. To replace an unknown source value, unmap that column explicitly. */
  defaults?: Partial<Record<WorkdayField, string>>;
  /** One-based spreadsheet data rows, never silently inferred from validation failures. */
  excludedRows?: number[];
};
export type WorkdayCsvInspection = {
  columns: Array<{ index: number; label: string; samples: string[] }>;
  mapping: Partial<Record<WorkdayField, number | null>>;
  rowCount: number;
  warnings: string[];
};
export type WorkdayImportRow = {
  row: number;
  requisition: string;
  applicant: string;
  excluded: boolean;
  issues: string[];
};
