import type {
  ApplicantInput,
  RarInput,
  RarOptions,
  WorkdayImportIssue,
  WorkdayImportPreview,
  WorkflowOptions,
} from "@nlistly/shared";
import {
  NEW_STATE,
  workdayDefaultFields,
  workdayFields,
  type WorkdayCsvInspection,
  type WorkdayField,
  type WorkdayImportOptions,
} from "@nlistly/shared";
import { parseCsv } from "../transfer/csv.js";
import { canonicalRequisitionKey } from "./requisitionIdentity.js";

export type WorkdayImportContext = {
  options: Pick<RarOptions, "roles" | "statuses"> & {
    locations: Array<{ id: number; name: string }>;
  };
  workflow: WorkflowOptions;
  existingRars: Array<{ id: number; req: string | null; input?: RarInput }>;
  existingApplicants: Array<{ rarId: number; firstName: string; lastName: string }>;
};

export type WorkdayRequisitionToCreate = { key: string; input: RarInput };
export type WorkdayApplicantToCreate = {
  requisitionKey: string;
  workflowStateId: number;
  input: ApplicantInput;
};
export type WorkdayImportPlan = {
  preview: WorkdayImportPreview;
  requisitions: WorkdayRequisitionToCreate[];
  applicants: WorkdayApplicantToCreate[];
};

const normal = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const clean = (value: string | undefined) => (value ?? "").trim();
const nameKey = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
/** Entity references retain punctuation and Unicode; label matching is not identity matching. */
export const workdayRequisitionKey = canonicalRequisitionKey;

const aliases = {
  req: [
    "requisition",
    "requisitionid",
    "jobrequisition",
    "jobrequisitionid",
    "requisitionnumber",
    "req",
    "reqid",
  ],
  role: ["role", "jobtitle", "jobprofile", "positiontitle", "requisitiontitle"],
  location: ["location", "joblocation", "primarylocation", "worklocation"],
  quantity: [
    "quantity",
    "headcount",
    "openings",
    "numberofopenings",
    "positions",
    "numberofpositions",
  ],
  link: ["link", "requisitionurl", "jobrequisitionurl", "postingurl", "careersiteurl"],
  why: ["why", "reason", "requisitionreason"],
  notes: ["notes", "requisitionnotes", "comments"],
  rarStatus: ["nlistlyrarstatus", "rarstatus"],
  firstName: ["candidatefirstname", "firstname", "givenname", "legalnamefirstname"],
  lastName: ["candidatelastname", "lastname", "familyname", "surname", "legalnamelastname"],
  applicantName: ["candidate", "candidatename", "fullname"],
  organisation: [
    "currentorganisation",
    "currentorganization",
    "currentemployer",
    "employer",
    "company",
  ],
  currentRole: [
    "currentrole",
    "currentjobtitle",
    "candidatecurrentrole",
    "candidatecurrentjobtitle",
  ],
  education: ["education", "highesteducation", "educationlevel", "qualifications"],
  workflowState: ["nlistlyworkflowstate", "workflowstate", "candidatestage", "candidatestatus"],
  defenceClearance: ["defenceclearance", "defenseclearance"],
  clearanceHeld: ["clearanceheld", "clearancelevel"],
  itarEligible: ["itareligible", "itar"],
  defenceExperience: ["defenceexperience", "defenseexperience"],
  suitability: ["suitability", "screeningoutcome"],
} as const;

type Field = WorkdayField;
const aliasLookup = new Map<string, Field>();
for (const [field, names] of Object.entries(aliases) as Array<[Field, readonly string[]]>) {
  for (const name of names) aliasLookup.set(normal(name), field);
}

export const WORKDAY_IMPORT_COLUMNS = [
  "Requisition ID",
  "Role",
  "Location",
  "Headcount",
  "Requisition URL",
  "Why",
  "Notes",
  "Nlistly RAR Status",
  "Candidate First Name",
  "Candidate Last Name",
  "Current Organisation",
  "Current Role",
  "Education",
  "Nlistly Workflow State",
  "Defence Clearance",
  "Clearance Held",
  "ITAR Eligible",
  "Defence Experience",
  "Suitability",
];

export function workdayTemplateCsv(): string {
  return `\uFEFF${WORKDAY_IMPORT_COLUMNS.join(",")}\r\nREQ-1001,Software Engineer,Adelaide,2,https://example.invalid/jobs/REQ-1001,Team growth,Imported from Workday,,Alex,Morgan,Example Industries,Developer,Bachelor of Engineering,New,No/None Stated,,No,None,no\r\nREQ-1002,Software Engineer,Adelaide,1,https://example.invalid/jobs/REQ-1002,Replacement,,,,,,,,,,,,,,\r\n`;
}

/** Validate untrusted mapping settings; row/column bounds are checked against the actual document. */
export function validateWorkdayOptions(value: unknown): WorkdayImportOptions | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some(
      (key) => !["mapping", "defaults", "excludedRows", "ownership"].includes(key)
    )
  )
    return;
  if (input.ownership !== undefined) {
    const ownership = input.ownership as Record<string, unknown>;
    if (
      !ownership ||
      typeof ownership !== "object" ||
      Array.isArray(ownership) ||
      Object.keys(ownership).some(
        (key) => !["orgUnitId", "hiringManagerEmployeeId", "recruiterEmployeeIds"].includes(key)
      ) ||
      !Number.isSafeInteger(ownership.orgUnitId) ||
      (ownership.orgUnitId as number) < 1 ||
      !Number.isSafeInteger(ownership.hiringManagerEmployeeId) ||
      (ownership.hiringManagerEmployeeId as number) < 1 ||
      !Array.isArray(ownership.recruiterEmployeeIds) ||
      !ownership.recruiterEmployeeIds.length ||
      ownership.recruiterEmployeeIds.length > 100 ||
      ownership.recruiterEmployeeIds.some((id) => !Number.isSafeInteger(id) || id < 1) ||
      new Set(ownership.recruiterEmployeeIds).size !== ownership.recruiterEmployeeIds.length
    )
      return;
  }
  const fields = new Set<string>(workdayFields.map((field) => field.key));
  if (input.mapping !== undefined) {
    if (!input.mapping || typeof input.mapping !== "object" || Array.isArray(input.mapping)) return;
    if (
      Object.entries(input.mapping).some(
        ([key, index]) =>
          !fields.has(key) ||
          (index !== null &&
            (!Number.isSafeInteger(index) || (index as number) < 0 || (index as number) > 255))
      )
    )
      return;
  }
  if (input.defaults !== undefined) {
    if (!input.defaults || typeof input.defaults !== "object" || Array.isArray(input.defaults))
      return;
    if (
      Object.entries(input.defaults).some(
        ([key, text]) =>
          !workdayDefaultFields.includes(key as WorkdayField) ||
          typeof text !== "string" ||
          text.length > 2000
      )
    )
      return;
  }
  if (
    input.excludedRows !== undefined &&
    (!Array.isArray(input.excludedRows) ||
      input.excludedRows.length > 5000 ||
      input.excludedRows.some((row) => !Number.isSafeInteger(row) || row < 2 || row > 5001) ||
      new Set(input.excludedRows).size !== input.excludedRows.length)
  )
    return;
  return {
    ...(input.ownership !== undefined
      ? { ownership: input.ownership as WorkdayImportOptions["ownership"] }
      : {}),
    ...(input.mapping !== undefined
      ? { mapping: input.mapping as WorkdayImportOptions["mapping"] }
      : {}),
    ...(input.defaults !== undefined
      ? { defaults: input.defaults as WorkdayImportOptions["defaults"] }
      : {}),
    ...(input.excludedRows !== undefined ? { excludedRows: input.excludedRows as number[] } : {}),
  };
}

export function inspectWorkdayCsv(csv: string): WorkdayCsvInspection {
  if (Buffer.byteLength(csv) > 5 * 1024 * 1024) throw new Error("The CSV is larger than 5 MB.");
  const table = parseCsv(csv, { preserveEmptyRows: true, maxRows: 5001, maxColumns: 256 });
  if (!table.length || !table[0]?.some((cell) => cell.trim()))
    throw new Error("The CSV is empty or has no header row.");
  if (table.length > 5001)
    throw new Error("The CSV has more than 5,000 data rows. Split it into smaller imports.");
  if (table[0].length > 256) throw new Error("The CSV has more than 256 columns.");
  const mapping: WorkdayCsvInspection["mapping"] = {};
  const warnings: string[] = [];
  table[0].forEach((header, index) => {
    const field = aliasLookup.get(normal(header));
    if (!field) return;
    if (mapping[field] !== undefined) {
      mapping[field] = null;
      warnings.push(`More than one column matches ${field}. Choose its source column explicitly.`);
    } else mapping[field] = index;
  });
  return {
    columns: table[0].map((label, index) => ({
      index,
      label: label.slice(0, 500),
      samples: [
        ...new Set(
          table
            .slice(1)
            .map((row) => row[index]?.trim())
            .filter((value): value is string => Boolean(value))
        ),
      ]
        .slice(0, 3)
        .map((value) => value.slice(0, 200)),
    })),
    mapping,
    rowCount: table.slice(1).filter((row) => row.some((cell) => cell.trim())).length,
    warnings,
  };
}

export function planWorkdayImport(
  csv: string,
  context: WorkdayImportContext,
  suppliedOptions?: WorkdayImportOptions
): WorkdayImportPlan {
  const settings =
    suppliedOptions === undefined ? undefined : validateWorkdayOptions(suppliedOptions);
  if (suppliedOptions !== undefined && !settings)
    return emptyPlan([{ row: 1, message: "Invalid column mapping, defaults or excluded rows." }]);
  if (Buffer.byteLength(csv) > 5 * 1024 * 1024)
    return emptyPlan([{ row: 1, message: "The CSV is larger than 5 MB." }]);
  const issues: WorkdayImportIssue[] = [];
  const issue = (row: number, message: string) => {
    if (issues.length < 100) issues.push({ row, message });
  };

  let table: string[][];
  try {
    table = parseCsv(csv, { preserveEmptyRows: true, maxRows: 5001, maxColumns: 256 });
  } catch (error) {
    return emptyPlan([
      { row: 1, message: error instanceof Error ? error.message : "The CSV could not be parsed." },
    ]);
  }
  if (table.length === 0) return emptyPlan([{ row: 1, message: "The CSV is empty." }]);
  if (table.length > 5001)
    return emptyPlan([
      { row: 1, message: "The CSV has more than 5,000 data rows. Split it into smaller imports." },
    ]);

  if (table[0]!.length > 256)
    return emptyPlan([{ row: 1, message: "The CSV has more than 256 columns." }]);
  const columns = new Map<Field, number>();
  if (settings?.mapping) {
    for (const [field, index] of Object.entries(settings.mapping) as Array<
      [Field, number | null]
    >) {
      if (index === null) continue;
      if (index >= table[0]!.length)
        issue(1, `The mapped ${field} column does not exist in this CSV.`);
      else columns.set(field, index);
    }
  } else {
    table[0]!.forEach((header, index) => {
      const field = aliasLookup.get(normal(header));
      if (!field) return;
      if (columns.has(field))
        issue(1, `The "${header}" column duplicates another recognised column.`);
      else columns.set(field, index);
    });
  }
  for (const [field, label] of [
    ["req", "Requisition ID"],
    ["role", "Role"],
    ["location", "Location"],
  ] as const) {
    if (!columns.has(field) && (field === "req" || !settings) && !settings?.defaults?.[field])
      issue(1, `The required ${label} column is missing.`);
  }

  const value = (row: string[], field: Field) =>
    clean(columns.has(field) ? row[columns.get(field)!] : undefined) ||
    clean(settings?.defaults?.[field]);
  const excludedRows = new Set(settings?.excludedRows ?? []);
  if ([...excludedRows].some((row) => row > table.length))
    issue(1, "An excluded row does not exist in this CSV.");
  const dataRows = table
    .slice(1)
    .map((cells, index) => ({ cells, row: index + 2 }))
    .filter(({ cells }) => cells.some((cell) => cell.trim()));
  if (!dataRows.some(({ row }) => !excludedRows.has(row)))
    issue(1, "Select at least one data row to import.");
  const defaultStatus =
    [...context.options.statuses]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .find((status) => status.stage === "start") ??
    [...context.options.statuses].sort((a, b) => a.sortOrder - b.sortOrder)[0];
  const defaultState =
    [...context.workflow.states]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .find((state) => state.name === NEW_STATE) ??
    [...context.workflow.states]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .find((state) => state.section === "entry") ??
    [...context.workflow.states].sort((a, b) => a.sortOrder - b.sortOrder)[0];
  if (!defaultStatus)
    issue(1, "No RAR status is configured. Ask an administrator to configure one first.");
  if (!defaultState)
    issue(
      1,
      "No applicant workflow state is configured. Ask an administrator to configure one first."
    );

  const existingRarIds = new Map<string, number[]>();
  for (const rar of context.existingRars) {
    const key = workdayRequisitionKey(rar.req ?? "");
    if (!key) continue;
    existingRarIds.set(key, [...(existingRarIds.get(key) ?? []), rar.id]);
  }
  const existingApplicationKeys = new Set(
    context.existingApplicants.map((applicant) =>
      JSON.stringify([applicant.rarId, nameKey(applicant.firstName), nameKey(applicant.lastName)])
    )
  );

  type RequisitionEntry = { key: string; row: number; input: RarInput; existingId?: number };
  const requisitions = new Map<string, RequisitionEntry>();
  const applicants = new Map<string, WorkdayApplicantToCreate & { row: number }>();

  for (let index = 1; index < table.length; index += 1) {
    const cells = table[index]!;
    const rowNumber = index + 1;
    if (excludedRows.has(rowNumber) || !cells.some((cell) => cell.trim())) continue;
    if (cells.slice(table[0]!.length).some((cell) => cell.trim())) {
      issue(
        rowNumber,
        "This row has more cells than the CSV header. Check quoting and column alignment."
      );
      continue;
    }
    const req = value(cells, "req");
    const key = workdayRequisitionKey(req);
    const roleName = value(cells, "role");
    const locationName = value(cells, "location");

    if (!key || req.length > 100 || key.length > 100) {
      issue(rowNumber, "Requisition ID is required and must be at most 100 characters.");
      continue;
    }
    const duplicateRarIds = existingRarIds.get(key) ?? [];
    if (duplicateRarIds.length > 1) {
      issue(
        rowNumber,
        `More than one existing RAR has REQ ${req}; resolve that duplicate before importing.`
      );
      continue;
    }

    const requestedStatus = value(cells, "rarStatus");
    const statusMatches = requestedStatus
      ? context.options.statuses.filter((option) => normal(option.name) === normal(requestedStatus))
      : [];
    if (requestedStatus && statusMatches.length !== 1) {
      issue(
        rowNumber,
        statusMatches.length === 0
          ? `RAR status "${requestedStatus}" does not match an existing nlistly status.`
          : `RAR status "${requestedStatus}" matches more than one nlistly status.`
      );
      continue;
    }
    const status = statusMatches[0] ?? defaultStatus;
    let entry = requisitions.get(key);
    const preserved = context.existingRars.find((rar) => rar.id === duplicateRarIds[0]);
    if (!entry && preserved?.input) {
      entry = { key, row: rowNumber, input: { ...preserved.input }, existingId: preserved.id };
      requisitions.set(key, entry);
    }
    if (!entry) {
      if (duplicateRarIds.length === 0 && !settings?.ownership) {
        issue(
          rowNumber,
          "Explicit department and named-owner ownership defaults are required for new RARs."
        );
        continue;
      }
      if (!roleName) {
        issue(rowNumber, `Role is required for requisition ${req}.`);
        continue;
      }
      if (!locationName) {
        issue(rowNumber, `Location is required for requisition ${req}.`);
        continue;
      }
      const roleMatches = context.options.roles.filter(
        (role) => normal(role.name) === normal(roleName) || normal(role.title) === normal(roleName)
      );
      if (roleMatches.length !== 1) {
        issue(
          rowNumber,
          roleMatches.length === 0
            ? `Role "${roleName}" does not match an existing nlistly role name or title.`
            : `Role "${roleName}" matches more than one nlistly role. Use the exact role name.`
        );
        continue;
      }
      const locationMatches = context.options.locations.filter(
        (location) => normal(location.name) === normal(locationName)
      );
      if (locationMatches.length !== 1) {
        issue(
          rowNumber,
          locationMatches.length === 0
            ? `Location "${locationName}" does not match an existing nlistly location.`
            : `Location "${locationName}" matches more than one nlistly location.`
        );
        continue;
      }
      const quantityText = value(cells, "quantity");
      const quantity = quantityText ? Number(quantityText) : 1;
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99) {
        issue(rowNumber, "Headcount must be a whole number from 1 to 99.");
        continue;
      }
      if (!status) continue;
      const link = value(cells, "link") || `Workday ${req}`;
      const why = value(cells, "why");
      const notes = value(cells, "notes");
      if (link.length > 500 || why.length > 1000 || notes.length > 2000) {
        issue(rowNumber, "Requisition URL, Why or Notes exceeds its nlistly field limit.");
        continue;
      }
      entry = {
        key,
        row: rowNumber,
        input: {
          ...(settings?.ownership ?? {}),
          req: key,
          link,
          roleId: roleMatches[0]!.id,
          locationId: locationMatches[0]!.id,
          quantity,
          statusId: status.id,
          why: why || null,
          notes: notes || null,
        },
        existingId: duplicateRarIds[0],
      };
      requisitions.set(key, entry);
    } else if (entry.existingId === undefined) {
      // Applicant rows repeat their requisition. If a supplied repeated field
      // disagrees, refuse the file rather than choosing whichever row was first.
      const repeatedRole = value(cells, "role");
      if (repeatedRole) {
        const role = context.options.roles.find((option) => option.id === entry!.input.roleId);
        if (
          normal(repeatedRole) !== normal(role?.name ?? "") &&
          normal(repeatedRole) !== normal(role?.title ?? "")
        ) {
          issue(rowNumber, `Role conflicts with requisition ${req} on row ${entry.row}.`);
          continue;
        }
      }
      const repeatedLocation = value(cells, "location");
      if (repeatedLocation) {
        const location = context.options.locations.find(
          (option) => option.id === entry!.input.locationId
        );
        if (normal(repeatedLocation) !== normal(location?.name ?? "")) {
          issue(rowNumber, `Location conflicts with requisition ${req} on row ${entry.row}.`);
          continue;
        }
      }
      const repeatedQuantity = value(cells, "quantity");
      if (repeatedQuantity && Number(repeatedQuantity) !== entry.input.quantity) {
        issue(rowNumber, `Headcount conflicts with requisition ${req} on row ${entry.row}.`);
        continue;
      }
      if (requestedStatus && status?.id !== entry.input.statusId) {
        issue(rowNumber, `RAR status conflicts with requisition ${req} on row ${entry.row}.`);
        continue;
      }
      let conflictingDetail = false;
      for (const [field, label] of [
        ["link", "Requisition URL"],
        ["why", "Why"],
        ["notes", "Notes"],
      ] as const) {
        const repeated = value(cells, field);
        if (repeated && repeated !== entry.input[field]) {
          issue(rowNumber, `${label} conflicts with requisition ${req} on row ${entry.row}.`);
          conflictingDetail = true;
        }
      }
      if (conflictingDetail) continue;
    }

    let firstName = value(cells, "firstName");
    let lastName = value(cells, "lastName");
    const fullName = value(cells, "applicantName");
    if (!firstName && !lastName && fullName) {
      const splitAt = fullName.lastIndexOf(" ");
      firstName = splitAt > 0 ? fullName.slice(0, splitAt) : fullName;
      lastName = splitAt > 0 ? fullName.slice(splitAt + 1) : "";
    }
    if (!firstName && !lastName) continue;
    if (!firstName || !lastName || firstName.length > 100 || lastName.length > 100) {
      issue(
        rowNumber,
        "Applicant first and last names are required and must be at most 100 characters each."
      );
      continue;
    }

    const requestedState = value(cells, "workflowState");
    const stateMatches = requestedState
      ? context.workflow.states.filter((option) => normal(option.name) === normal(requestedState))
      : [];
    if (requestedState && stateMatches.length !== 1) {
      issue(
        rowNumber,
        stateMatches.length === 0
          ? `Workflow state "${requestedState}" does not match an existing nlistly workflow state.`
          : `Workflow state "${requestedState}" matches more than one nlistly workflow state.`
      );
      continue;
    }
    const state = stateMatches[0] ?? defaultState;
    if (!state) continue;

    const clearance = value(cells, "defenceClearance") || "No/None Stated";
    const clearanceMatch = ["No/None Stated", "Previously Held", "Yes"].find(
      (option) => normal(option) === normal(clearance)
    );
    if (!clearanceMatch) {
      issue(rowNumber, "Defence Clearance must be No/None Stated, Previously Held or Yes.");
      continue;
    }
    const clearanceHeld = value(cells, "clearanceHeld");
    const needsLevel = clearanceMatch !== "No/None Stated";
    if (needsLevel && !["Baseline", "NV1", "NV2", "PV"].includes(clearanceHeld)) {
      issue(
        rowNumber,
        "Clearance Held must be Baseline, NV1, NV2 or PV when a defence clearance is stated."
      );
      continue;
    }
    const itarText = value(cells, "itarEligible");
    const itarEligible =
      !itarText || ["no", "false", "0", "noteligible"].includes(normal(itarText))
        ? false
        : ["yes", "true", "1", "eligible"].includes(normal(itarText))
          ? true
          : null;
    if (itarEligible === null) {
      issue(rowNumber, "ITAR Eligible must be Yes or No.");
      continue;
    }
    const experienceText = value(cells, "defenceExperience") || "None";
    const defenceExperience = ["None", "Some", "Experienced"].find(
      (option) => normal(option) === normal(experienceText)
    );
    if (!defenceExperience) {
      issue(rowNumber, "Defence Experience must be None, Some or Experienced.");
      continue;
    }
    const suitabilityText = (value(cells, "suitability") || "no").toLowerCase();
    if (!["no", "low", "medium", "high"].includes(suitabilityText)) {
      issue(rowNumber, "Suitability must be no, low, medium or high.");
      continue;
    }

    const candidateKey = JSON.stringify([key, nameKey(firstName), nameKey(lastName)]);
    const input: ApplicantInput = {
      firstName,
      lastName,
      currentOrganisation: value(cells, "organisation") || "Not provided",
      currentRole: value(cells, "currentRole") || "Not provided",
      education: value(cells, "education") || "Not provided",
      defenceClearance: clearanceMatch,
      clearanceHeld: needsLevel ? clearanceHeld : null,
      itarEligible,
      defenceExperience,
      suitability: suitabilityText,
    };
    if (input.currentOrganisation.length > 200 || input.currentRole.length > 200) {
      issue(rowNumber, "Current Organisation and Current Role must be at most 200 characters.");
      continue;
    }
    const previousApplicant = applicants.get(candidateKey);
    if (previousApplicant) {
      const conflictingPayload = (Object.keys(input) as Array<keyof ApplicantInput>).some(
        (field) =>
          field !== "firstName" &&
          field !== "lastName" &&
          input[field] !== previousApplicant.input[field]
      );
      if (conflictingPayload || state.id !== previousApplicant.workflowStateId) {
        issue(
          rowNumber,
          `Applicant details or workflow state conflict with row ${previousApplicant.row} for requisition ${req}.`
        );
      }
      continue;
    }
    applicants.set(candidateKey, {
      requisitionKey: key,
      workflowStateId: state.id,
      input,
      row: rowNumber,
    });
  }

  const requisitionCreates = [...requisitions.values()]
    .filter((entry) => entry.existingId === undefined)
    .map((entry) => ({ key: entry.key, input: entry.input }));
  const candidateCreates = [...applicants.values()]
    .filter((candidate) => {
      const entry = requisitions.get(candidate.requisitionKey);
      if (!entry) return false;
      if (entry.existingId === undefined) return true;
      return !existingApplicationKeys.has(
        JSON.stringify([
          entry.existingId,
          nameKey(candidate.input.firstName),
          nameKey(candidate.input.lastName),
        ])
      );
    })
    .map(({ row: _row, ...candidate }) => candidate);
  const preview: WorkdayImportPreview = {
    requisitions: requisitions.size,
    applicants: applicants.size,
    newRequisitions: requisitionCreates.length,
    existingRequisitions: requisitions.size - requisitionCreates.length,
    newApplicants: candidateCreates.length,
    existingApplicants: applicants.size - candidateCreates.length,
    issues,
    ...(settings
      ? {
          rows: {
            total: dataRows.length,
            included: dataRows.filter(({ row }) => !excludedRows.has(row)).length,
            excluded: dataRows.filter(({ row }) => excludedRows.has(row)).length,
          },
          rowResults: dataRows.map(({ cells, row }) => ({
            row,
            requisition: value(cells, "req"),
            applicant:
              [value(cells, "firstName"), value(cells, "lastName")].filter(Boolean).join(" ") ||
              value(cells, "applicantName"),
            excluded: excludedRows.has(row),
            issues: issues.filter((issue) => issue.row === row).map((issue) => issue.message),
          })),
        }
      : {}),
  };
  return { preview, requisitions: requisitionCreates, applicants: candidateCreates };
}

function emptyPlan(issues: WorkdayImportIssue[]): WorkdayImportPlan {
  return {
    preview: {
      requisitions: 0,
      applicants: 0,
      newRequisitions: 0,
      existingRequisitions: 0,
      newApplicants: 0,
      existingApplicants: 0,
      issues,
    },
    requisitions: [],
    applicants: [],
  };
}
