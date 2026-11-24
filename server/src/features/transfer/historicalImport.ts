import { createHash } from "node:crypto";
import type {
  AssessmentAnswer,
  FrameworkSnapshot,
  HistoricalFileInput,
  HistoricalImportRequest,
  HistoricalInspection,
  HistoricalMapping,
} from "@nlistly/shared";
import { CapabilityError } from "../capability/capabilityError.js";
import {
  calendarDate,
  inputObject,
  invalidInput,
  plainText,
  positiveInteger,
} from "../capability/capabilityInput.js";
import { DEFAULT_HISTORICAL_COLUMNS } from "./historicalWorkbook.js";

export function historicalMapping(value: unknown): HistoricalMapping {
  const body = inputObject(value, ["columns", "criteria", "levels", "excludedCodes"]);
  const columns = inputObject(body.columns, Object.keys(DEFAULT_HISTORICAL_COLUMNS));
  if (
    Object.values(columns).some(
      (value) => typeof value !== "string" || !/^[A-Z]{1,2}$/.test(value)
    ) ||
    Object.keys(columns).length !== 7
  )
    return invalidInput();
  function mappings(value: unknown): HistoricalMapping["criteria"];
  function mappings(value: unknown, allowUnassessed: true): HistoricalMapping["levels"];
  function mappings(value: unknown, allowUnassessed = false) {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).length > 500
    )
      return invalidInput();
    return Object.fromEntries(
      Object.entries(value).map(([key, rank]) => [
        plainText(key, 200, true),
        rank === null
          ? null
          : allowUnassessed && rank === "unassessed"
            ? "unassessed"
            : positiveInteger(rank),
      ])
    );
  }
  if (!Array.isArray(body.excludedCodes) || body.excludedCodes.length > 500) return invalidInput();
  return {
    columns: columns as HistoricalMapping["columns"],
    criteria: mappings(body.criteria),
    levels: mappings(body.levels, true),
    excludedCodes: body.excludedCodes.map((code) => plainText(code, 200, true)),
  };
}
export function historicalBatchBody(value: unknown) {
  return inputObject(value, ["files", "backfill", "reaward", "token"]);
}
export function historicalRequest(value: unknown): HistoricalImportRequest {
  const body = historicalBatchBody(value);
  if (
    !Array.isArray(body.files) ||
    !body.files.length ||
    body.files.length > 10 ||
    !body.backfill ||
    typeof body.backfill !== "object" ||
    Array.isArray(body.backfill)
  )
    return invalidInput();
  let total = 0;
  const files = body.files.map((value: unknown): HistoricalFileInput => {
    const row = inputObject(value, [
      "filename",
      "content",
      "employeeId",
      "frameworkVersionId",
      "assessmentDate",
      "assessorEmployeeId",
      "assessorLabel",
      "qualificationConfirmed",
      "validityConfirmed",
      "mapping",
    ]);
    const content = workbookContent(row.content);
    total += content.length;
    if (total > 14 * 1024 * 1024) return invalidInput();
    const assessmentDate = calendarDate(row.assessmentDate);
    if (!assessmentDate) return invalidInput();
    if (
      typeof row.qualificationConfirmed !== "boolean" ||
      typeof row.validityConfirmed !== "boolean"
    )
      return invalidInput();
    return {
      filename: plainText(row.filename, 205, true),
      content: row.content as string,
      employeeId: positiveInteger(row.employeeId),
      frameworkVersionId: positiveInteger(row.frameworkVersionId),
      assessmentDate,
      assessorEmployeeId:
        row.assessorEmployeeId === null ? null : positiveInteger(row.assessorEmployeeId),
      assessorLabel: plainText(row.assessorLabel, 200),
      qualificationConfirmed: row.qualificationConfirmed,
      validityConfirmed: row.validityConfirmed,
      mapping: historicalMapping(row.mapping),
    };
  });
  const backfill = Object.fromEntries(
    Object.entries(body.backfill).map(([key, id]) => {
      positiveInteger(Number(key));
      return [key, id === null ? null : positiveInteger(id)];
    })
  );
  const employeeIds = [...new Set(files.map((file) => file.employeeId))];
  if (
    Object.keys(backfill).length !== employeeIds.length ||
    employeeIds.some((id) => !Object.hasOwn(backfill, String(id)))
  )
    return invalidInput();
  if (body.reaward === undefined) return { files, backfill };
  if (!body.reaward || typeof body.reaward !== "object" || Array.isArray(body.reaward))
    return invalidInput();
  const reaward = Object.fromEntries(
    Object.entries(body.reaward).map(([key, value]) => {
      const qualification = positiveInteger(value);
      if (!Object.hasOwn(backfill, key) || backfill[key] !== qualification) return invalidInput();
      return [key, qualification];
    })
  );
  return { files, backfill, reaward };
}
export function workbookContent(value: unknown): Buffer {
  if (
    typeof value !== "string" ||
    !value.length ||
    value.length > 7 * 1024 * 1024 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value) ||
    value.length % 4
  )
    return invalidInput();
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) return invalidInput();
  return bytes;
}
export function prepareHistoricalFile(
  inspection: HistoricalInspection,
  input: HistoricalFileInput,
  framework: FrameworkSnapshot
) {
  if (!input.qualificationConfirmed || !input.validityConfirmed)
    throw new CapabilityError(
      400,
      "confirmation_required",
      "Confirm the historical qualification, date and validity before importing."
    );
  const used = new Set<number>();
  const selfAnswers: AssessmentAnswer[] = [];
  const assessorAnswers: AssessmentAnswer[] = [];
  const sourceRows = inspection.rows.filter(
    (row) => !input.mapping.excludedCodes.includes(row.code)
  );
  for (const row of sourceRows) {
    const id = input.mapping.criteria[row.code];
    if (!id || !framework.criteria.some((criterion) => criterion.criterionId === id))
      throw new CapabilityError(
        400,
        "mapping_required",
        `Map criterion ${row.code} to the selected framework, or explicitly exclude it.`
      );
    if (used.has(id))
      throw new CapabilityError(
        400,
        "duplicate_criterion",
        "Each configured criterion may be mapped only once."
      );
    used.add(id);
    function answer(score: string | null, narrative: string): AssessmentAnswer {
      const mapped = score === null ? null : input.mapping.levels[score];
      const rank = mapped === "unassessed" ? null : mapped;
      if (
        score !== null &&
        mapped !== "unassessed" &&
        (rank === null ||
          rank === undefined ||
          !framework.levels.some((level) => level.rank === rank))
      )
        throw new CapabilityError(
          400,
          "level_mapping_required",
          `Map source score ${score} to a configured proficiency level.`
        );
      return { criterionId: id!, rank: rank ?? null, narrative, links: [] };
    }
    selfAnswers.push(answer(row.selfScore, row.evidence));
    assessorAnswers.push(answer(row.assessorScore, row.notes));
  }
  if (!used.size || ![...selfAnswers, ...assessorAnswers].some((answer) => answer.rank !== null))
    throw new CapabilityError(400, "empty_assessment", "Select at least one assessed criterion.");
  selfAnswers.sort((a, b) => a.criterionId - b.criterionId);
  assessorAnswers.sort((a, b) => a.criterionId - b.criterionId);
  const contentHash = createHash("sha256")
    .update(
      JSON.stringify({
        employeeId: input.employeeId,
        frameworkVersionId: input.frameworkVersionId,
        assessmentDate: input.assessmentDate,
        assessorEmployeeId: input.assessorEmployeeId,
        assessorLabel: input.assessorLabel,
        selfAnswers,
        assessorAnswers,
        sourceRows,
      })
    )
    .digest("hex");
  return { inspection, input, framework, selfAnswers, assessorAnswers, sourceRows, contentHash };
}
