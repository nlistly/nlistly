import { and, eq, type SQL } from "drizzle-orm";
import type { AnalyticsHistoricalObservationCandidate } from "@nlistly/shared";
import type { db } from "../index.js";
import {
  competencyFrameworkVersions,
  employeeCompetencyAwards,
  employees,
  historicalCompetencyAssessments,
} from "../schema.js";
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
/** Internal rank-only batch on the caller's already-authorised snapshot. Scope
 * must be supplied; this is not an individual-evidence HTTP permission. */
export async function readHistoricalObservations(
  connection: Tx,
  scope: SQL
): Promise<AnalyticsHistoricalObservationCandidate[]> {
  const rows = await connection
    .select({
      id: historicalCompetencyAssessments.id,
      employeeId: historicalCompetencyAssessments.employeeId,
      assessmentDate: historicalCompetencyAssessments.assessmentDate,
      selfAnswers: historicalCompetencyAssessments.selfAnswers,
      assessorAnswers: historicalCompetencyAssessments.assessorAnswers,
      sourceRows: historicalCompetencyAssessments.sourceRows,
      snapshot: competencyFrameworkVersions.snapshot,
      revokedAt: employeeCompetencyAwards.revokedAt,
    })
    .from(historicalCompetencyAssessments)
    .innerJoin(employees, eq(employees.id, historicalCompetencyAssessments.employeeId))
    .innerJoin(
      competencyFrameworkVersions,
      eq(competencyFrameworkVersions.id, historicalCompetencyAssessments.frameworkVersionId)
    )
    .leftJoin(
      employeeCompetencyAwards,
      and(
        eq(employeeCompetencyAwards.employeeId, historicalCompetencyAssessments.employeeId),
        eq(employeeCompetencyAwards.competencyId, historicalCompetencyAssessments.competencyId)
      )
    )
    .where(scope);
  const unique = new Map<number, { row: (typeof rows)[number]; revoked: boolean }>();
  for (const row of rows)
    unique.set(row.id, { row, revoked: !!row.revokedAt || (unique.get(row.id)?.revoked ?? false) });
  return [...unique.values()].flatMap(({ row, revoked }) =>
    (["self", "reviewer"] as const).map((phase) => ({
      source: "historical" as const,
      historicalAssessmentId: row.id,
      employeeId: row.employeeId,
      assessmentDate: row.assessmentDate,
      phase,
      confirmed: true,
      revoked,
      snapshot: {
        ...row.snapshot,
        criteria: [
          ...row.snapshot.criteria,
          ...row.sourceRows.flatMap((source) =>
            source.mappedCriterion &&
            !row.snapshot.criteria.some(
              (criterion) => criterion.criterionId === source.mappedCriterion!.criterionId
            )
              ? [source.mappedCriterion]
              : []
          ),
        ],
      },
      answers: (phase === "self" ? row.selfAnswers : row.assessorAnswers).map((answer) => ({
        criterionId: answer.criterionId,
        rank: answer.rank,
      })),
    }))
  );
}
