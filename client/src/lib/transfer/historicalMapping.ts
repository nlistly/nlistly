import type {
  FrameworkSnapshot,
  HistoricalColumns,
  HistoricalImportContext,
  HistoricalMapping,
  HistoricalSourceRow,
} from "@nlistly/shared";

export function defaultHistoricalColumns(): HistoricalColumns {
  return {
    area: "A",
    code: "B",
    title: "C",
    selfScore: "E",
    evidence: "F",
    assessorScore: "G",
    notes: "H",
  };
}

// Compare valid criterion codes case-insensitively without changing literal worksheet keys.
const comparableCode = (code: string) =>
  /^[A-Za-z0-9_-]{1,50}$/.test(code) ? code.toLowerCase() : code;

export function historicalCriterionChoices(
  framework: FrameworkSnapshot,
  criteria: HistoricalImportContext["criteria"]
) {
  const pinned = new Set(framework.criteria.map((criterion) => criterion.criterionId));
  return [
    ...framework.criteria.map((criterion) => ({
      criterionId: criterion.criterionId,
      code: criterion.code,
      name: criterion.name,
      outside: false,
    })),
    ...criteria
      .filter(
        (criterion) =>
          !pinned.has(criterion.id) &&
          criterion.disciplineId === framework.disciplineId &&
          criterion.scaleVersionId === framework.scaleVersionId &&
          !criterion.archivedAt
      )
      .map((criterion) => ({
        criterionId: criterion.id,
        code: criterion.code,
        name: criterion.name,
        outside: true,
      })),
  ];
}

/** Suggestions are not confirmation; immutable framework membership is authoritative. */
export function suggestHistoricalMapping(
  rows: HistoricalSourceRow[],
  framework: FrameworkSnapshot,
  criteria: HistoricalImportContext["criteria"],
  previous?: HistoricalMapping,
  profile?: HistoricalMapping
): { mapping: HistoricalMapping; warnings: string[] } {
  // Current-row edits win, but a projection must not erase unseen saved source keys.
  const savedCriteria = { ...profile?.criteria, ...previous?.criteria };
  const savedLevels = { ...profile?.levels, ...previous?.levels };
  const mapping: HistoricalMapping = {
    columns: { ...(previous?.columns ?? profile?.columns ?? defaultHistoricalColumns()) },
    criteria: Object.create(null) as Record<string, number | null>,
    levels: Object.create(null) as HistoricalMapping["levels"],
    excludedCodes: [...(previous?.excludedCodes ?? profile?.excludedCodes ?? [])],
  };
  const warnings: string[] = [];
  const choices = historicalCriterionChoices(framework, criteria);
  const allowed = new Set(choices.map((criterion) => criterion.criterionId));
  const catalogue = criteria.filter(
    (criterion) => criterion.disciplineId === framework.disciplineId
  );
  const catalogueCodes = new Set(catalogue.map((criterion) => comparableCode(criterion.code)));
  const available = catalogue.filter((criterion) => allowed.has(criterion.id));
  const excluded = new Set(mapping.excludedCodes);
  const sourceCounts = new Map<string, number>();
  for (const code of new Set(rows.map((row) => row.code))) {
    if (excluded.has(code)) continue;
    const key = comparableCode(code);
    sourceCounts.set(key, (sourceCounts.get(key) ?? 0) + 1);
  }
  for (const row of rows) {
    if (Object.hasOwn(mapping.criteria, row.code)) continue;
    const key = comparableCode(row.code);
    const matches = available.filter((criterion) => comparableCode(criterion.code) === key);
    const exact = matches.filter((criterion) => criterion.code === row.code);
    const codes = exact.length ? exact : matches;
    const caseConflict = !exact.length && codes.length > 0 && (sourceCounts.get(key) ?? 0) > 1;
    const titles = choices.filter((criterion) => criterion.name === row.title);
    const suggested =
      codes.length === 1 && !caseConflict
        ? codes[0]!.id
        : codes.length === 0 && titles.length === 1
          ? titles[0]!.criterionId
          : null;
    const saved = Object.hasOwn(savedCriteria, row.code)
      ? (savedCriteria[row.code] ?? null)
      : suggested;
    const id = saved !== null && !allowed.has(saved) ? null : saved;
    mapping.criteria[row.code] = id;
    if (id === null) {
      if (saved !== null) {
        warnings.push(
          `${row.code}: saved criterion is not compatible with the selected discipline and scale.`
        );
      } else if (caseConflict) {
        warnings.push(
          `${row.code}: multiple included source codes differ only by case. Map the intended row or exclude the duplicate.`
        );
      } else if (!codes.length && catalogueCodes.has(key)) {
        warnings.push(
          `${row.code}: this code is in the catalogue but not compatible with the selected discipline and scale.`
        );
      } else {
        warnings.push(
          `${row.code}: no unique criterion match; choose a pinned criterion or exclude this code.`
        );
      }
    } else if (
      codes.length === 1 &&
      choices.find((criterion) => criterion.criterionId === id)?.name !== row.title
    ) {
      warnings.push(
        `${row.code}: source title differs from the pinned criterion; review this mapping.`
      );
    }
  }
  const ranks = new Set(framework.levels.map((level) => level.rank));
  for (const score of new Set(
    rows
      .flatMap((row) => [row.selfScore, row.assessorScore])
      .filter((value): value is string => value !== null && value !== "")
  )) {
    const matches = framework.levels.filter((level) => level.label === score);
    const saved = Object.hasOwn(savedLevels, score)
      ? (savedLevels[score] ?? null)
      : matches.length === 1
        ? matches[0]!.rank
        : null;
    mapping.levels[score] =
      saved === "unassessed" || (saved !== null && ranks.has(saved)) ? saved : null;
    if (saved !== null && saved !== "unassessed" && !ranks.has(saved))
      warnings.push(`${score}: saved level is not in the pinned scale.`);
    if (mapping.levels[score] === null)
      warnings.push(
        `Source score ${score}: choose a configured level explicitly; numeric ranks are not source scores.`
      );
  }
  return { mapping, warnings };
}
