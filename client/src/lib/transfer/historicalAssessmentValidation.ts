import type {
  FrameworkSnapshot,
  HistoricalColumns,
  HistoricalImportContext,
} from "@nlistly/shared";
import type {
  HistoricalAssessmentImportDraft,
  HistoricalAssessmentStepErrors,
} from "@/components/transfer/historicalAssessmentReview";
import { historicalCriterionChoices } from "./historicalMapping";

export function historicalColumnsValid(columns: HistoricalColumns): boolean {
  return Object.values(columns).every((column) => /^[A-Z]{1,2}$/.test(column));
}

/** The wizard and the final batch check must enforce the same draft rules. */
export function historicalAssessmentStepErrors(
  draft: HistoricalAssessmentImportDraft,
  framework: FrameworkSnapshot | undefined,
  criteria: HistoricalImportContext["criteria"]
): HistoricalAssessmentStepErrors {
  const source: string[] = [];
  const people: string[] = [];
  const scores: string[] = [];
  if (!draft.inspection || draft.loading) source.push("Finish inspection and identity matching.");
  if (!framework) source.push("Select an authorised pinned framework.");
  if (
    !historicalColumnsValid(draft.mapping.columns) ||
    draft.inspectedColumns !== JSON.stringify(draft.mapping.columns)
  )
    source.push("Re-inspect the selected source columns.");
  if (draft.matchingEmployee || draft.matchingAssessor)
    people.push("Finish inspection and identity matching.");
  if (!draft.employeeChoices.some((choice) => choice.id === draft.employeeId))
    people.push("Select an exact matched employee.");
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(draft.assessmentDate) ||
    !Number.isFinite(Date.parse(draft.assessmentDate)) ||
    new Date(draft.assessmentDate).toISOString().slice(0, 10) !== draft.assessmentDate
  )
    people.push("Enter a valid historical assessment date.");
  if (!draft.qualificationConfirmed || !draft.validityConfirmed)
    people.push("Confirm the historical qualification, date and source validity.");
  if (
    draft.assessorEmployeeId !== null &&
    !draft.assessorChoices.some((choice) => choice.id === draft.assessorEmployeeId)
  )
    people.push("Select a matched original assessor, or clear it to retain unverified text.");
  if (!draft.mappingConfirmed) scores.push("Confirm the criterion, score and exclusion mapping.");
  if (framework && draft.inspection) {
    const allowed = new Set(
      historicalCriterionChoices(framework, criteria).map((criterion) => criterion.criterionId)
    );
    const included = draft.inspection.rows.filter(
      (row) => !draft.mapping.excludedCodes.includes(row.code)
    );
    if (!included.length) scores.push("Include at least one assessed criterion.");
    for (const row of included) {
      const id = draft.mapping.criteria[row.code];
      if (id == null || !allowed.has(id))
        scores.push(`Map ${row.code} to a compatible criterion or explicitly exclude it.`);
      for (const score of [row.selfScore, row.assessorScore]) {
        if (
          score !== null &&
          draft.mapping.levels[score] !== "unassessed" &&
          !framework.levels.some((level) => level.rank === draft.mapping.levels[score])
        )
          scores.push(`Map source score ${score} to a configured level.`);
      }
    }
  }
  return { 1: [...new Set(source)], 2: [...new Set(people)], 3: [...new Set(scores)] };
}
