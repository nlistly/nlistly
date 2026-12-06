import { and, asc, count, eq, sql } from "drizzle-orm";
import type { OrganisationConnection } from "../organisation/organisation.js";
import { applicantProfiles, rarApplicants, employees } from "../schema.js";
import type { HomeActionInductionItem } from "@nlistly/shared";
import {
  inductionTasks as tasks,
  inductionTemplateVersions as versions,
  inductionCohorts as cohorts,
  inductions,
} from "../inductionSchema.js";
import {
  inductionOutstandingPredicate,
  inductionScopePredicate,
  loadInductionOperator,
} from "./scope.js";

type ReadConnection = Parameters<typeof loadInductionOperator>[0] &
  Pick<OrganisationConnection, "select">;

export async function listInductionWork(db: ReadConnection, employeeId: number, id?: number) {
  const operator = await loadInductionOperator(db, employeeId);
  if (!operator) return [];
  return db
    .select({ id: inductions.id, workRevision: inductions.workRevision })
    .from(inductions)
    .where(
      and(
        inductionScopePredicate(operator),
        inductionOutstandingPredicate(),
        id === undefined ? undefined : eq(inductions.id, id)
      )
    )
    .orderBy(asc(inductions.id));
}

export async function listHomeInductionItems(
  db: ReadConnection,
  employeeId: number
): Promise<HomeActionInductionItem[]> {
  const operator = await loadInductionOperator(db, employeeId);
  if (!operator) return [];
  return db
    .select({
      id: inductions.id,
      starterName: sql<string>`concat(coalesce(${employees.firstName},${applicantProfiles.firstName}), ' ', coalesce(${employees.lastName},${applicantProfiles.lastName}))`,
      plannedEmploymentStartDate: inductions.plannedEmploymentStartDate,
      plannedInductionStartDate: cohorts.plannedInductionStartDate,
      pendingCount: count(),
      taskTitles: sql<string[]>`(array_agg(${versions.title} order by ${tasks.id}))[1:3]`,
    })
    .from(inductions)
    .innerJoin(
      tasks,
      and(
        eq(tasks.inductionId, inductions.id),
        eq(tasks.state, "pending"),
        eq(tasks.superseded, false)
      )
    )
    .innerJoin(
      versions,
      and(eq(versions.templateId, tasks.templateId), eq(versions.version, tasks.templateVersion))
    )
    .leftJoin(cohorts, eq(cohorts.id, inductions.cohortId))
    .leftJoin(employees, eq(employees.id, inductions.sourceEmployeeId))
    .leftJoin(rarApplicants, eq(rarApplicants.id, inductions.sourceApplicationId))
    .leftJoin(applicantProfiles, eq(applicantProfiles.id, rarApplicants.applicantProfileId))
    .where(and(inductionScopePredicate(operator), eq(inductions.lifecycle, "open")))
    .groupBy(inductions.id, cohorts.id, employees.id, applicantProfiles.id)
    .orderBy(inductions.id);
}

export async function countInductionWork(db: ReadConnection, employeeId: number): Promise<number> {
  const operator = await loadInductionOperator(db, employeeId);
  if (!operator) return 0;
  const [result] = await db
    .select({ total: count() })
    .from(inductions)
    .where(and(inductionScopePredicate(operator), inductionOutstandingPredicate()));
  return result?.total ?? 0;
}
export async function sampleInductionWork(db: ReadConnection, employeeId: number, limit: number) {
  const operator = await loadInductionOperator(db, employeeId);
  if (!operator) return [];
  return db
    .select({ id: inductions.id, total: sql<number>`count(*) over ()`.mapWith(Number) })
    .from(inductions)
    .where(and(inductionScopePredicate(operator), inductionOutstandingPredicate()))
    .orderBy(asc(inductions.id))
    .limit(limit);
}
