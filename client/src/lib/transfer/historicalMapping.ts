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
  const allowed = new Set(framework.criteria.map((criterion) => criterion.criterionId));
  const available = criteria.filter(
    (criterion) => allowed.has(criterion.id) && criterion.disciplineId === framework.disciplineId
  );
  for (const row of rows) {
    if (Object.hasOwn(mapping.criteria, row.code)) continue;
    const codes = available.filter((criterion) => criterion.code === row.code);
    const titles = framework.criteria.filter((criterion) => criterion.name === row.title);
    const suggested =
      codes.length === 1
        ? codes[0]!.id
        : codes.length === 0 && titles.length === 1
          ? titles[0]!.criterionId
          : null;
    const saved = Object.hasOwn(savedCriteria, row.code)
      ? (savedCriteria[row.code] ?? null)
      : suggested;
    const id = saved !== null && !allowed.has(saved) ? null : saved;
    if (saved !== null && id === null)
      warnings.push(`${row.code}: saved criterion is not in the pinned framework.`);
    mapping.criteria[row.code] = id;
    if (id === null)
      warnings.push(
        `${row.code}: no unique exact criterion match; choose a pinned criterion or exclude this code.`
      );
    else if (
      codes.length === 1 &&
      framework.criteria.find((criterion) => criterion.criterionId === id)?.name !== row.title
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
