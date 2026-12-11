import { eq } from "drizzle-orm";
import type { db } from "../index.js";
import { competencyFrameworkVersions, historicalCompetencyAssessments } from "../schema.js";
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
/** Rank evidence for the signed-in employee's personal development targets. */
export async function readHistoricalObservations(connection: Tx, employeeId: number) {
  const rows = await connection
    .select({
      id: historicalCompetencyAssessments.id,
      assessmentDate: historicalCompetencyAssessments.assessmentDate,
      selfAnswers: historicalCompetencyAssessments.selfAnswers,
      assessorAnswers: historicalCompetencyAssessments.assessorAnswers,
      sourceRows: historicalCompetencyAssessments.sourceRows,
      snapshot: competencyFrameworkVersions.snapshot,
    })
    .from(historicalCompetencyAssessments)
    .innerJoin(
      competencyFrameworkVersions,
      eq(competencyFrameworkVersions.id, historicalCompetencyAssessments.frameworkVersionId)
    )
    .where(eq(historicalCompetencyAssessments.employeeId, employeeId));
  return rows.flatMap((row) =>
    (["self", "reviewer"] as const).map((phase) => ({
      historicalAssessmentId: row.id,
      assessmentDate: row.assessmentDate,
      phase,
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
