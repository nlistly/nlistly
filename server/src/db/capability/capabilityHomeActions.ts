import { sql, type SQL } from "drizzle-orm";
import { hasPermission, roleOrder, type CapabilityHomeCounts } from "@nlistly/shared";
import { db } from "../index.js";
import {
  capabilityCareerTargets,
  capabilityDevelopmentActions,
  capabilityMobilityCoordinatorDepartments,
  capabilityMobilityInterests,
  competencies,
  competencyReviews,
  disciplines,
  employees,
  organisationControl,
} from "../schema.js";

export type CapabilityHomeReader = (employeeId: number, now: Date) => Promise<CapabilityHomeCounts>;
const emptyCounts = (): CapabilityHomeCounts => ({
  overdue: 0,
  dueSoon: 0,
  proposals: 0,
  selfAssessments: 0,
  reviews: 0,
  decisions: 0,
  interests: 0,
});
const enabledRoles = roleOrder.filter((role) => hasPermission(role, "view:capability"));

/** One count-only SQL statement: no private answers, action wording or interest messages are loaded. */
export function createCapabilityHomeReader(database: typeof db = db): CapabilityHomeReader {
  return async (employeeId, now) => {
    // Dates are civil dates in the organisation's configured zone, including across DST.
    const today = sql`(${now.toISOString()}::timestamptz at time zone coalesce((select ${organisationControl.timeZone} from ${organisationControl} where ${organisationControl.id} = 1), 'UTC'))::date`;
    const activeParticipant = (id: SQL) =>
      sql`exists (select 1 from ${employees} where ${employees.id} = ${id} and ${employees.disabled} = false and ${employees.securityRole} in ${enabledRoles})`;
    const ready = sql`${competencyReviews.reviewerEmployeeId} is not null and ${competencyReviews.approverEmployeeId} is not null
      and ${competencyReviews.employeeId} <> ${competencyReviews.reviewerEmployeeId}
      and ${competencyReviews.employeeId} <> ${competencyReviews.approverEmployeeId}
      and ${competencyReviews.reviewerEmployeeId} <> ${competencyReviews.approverEmployeeId}
      and ${activeParticipant(sql`${competencyReviews.employeeId}`)}
      and ${activeParticipant(sql`${competencyReviews.reviewerEmployeeId}`)}
      and ${activeParticipant(sql`${competencyReviews.approverEmployeeId}`)}`;
    const datedCount = (overdue: boolean) => {
      const datePredicate = (date: SQL) =>
        overdue ? sql`${date} < ${today}` : sql`${date} >= ${today} and ${date} <= ${today} + 30`;
      return sql`(
        (select count(*) from ${capabilityDevelopmentActions} where ${capabilityDevelopmentActions.employeeId} = ${employeeId} and ${capabilityDevelopmentActions.state} in ('planned', 'in_progress') and ${datePredicate(sql`${capabilityDevelopmentActions.dueDate}`)})
        + (select count(*) from ${capabilityCareerTargets} where ${capabilityCareerTargets.employeeId} = ${employeeId} and ${capabilityCareerTargets.state} = 'active' and ${datePredicate(sql`${capabilityCareerTargets.targetDate}`)})
      )`;
    };
    // Execute preserves correlated table qualifiers inside the scalar subqueries;
    // Drizzle's select-field rewriting would strip them and make joins ambiguous.
    const result = await database.execute<CapabilityHomeCounts>(sql`select
      ${datedCount(true)} as "overdue", ${datedCount(false)} as "dueSoon",
      (select count(*) from ${capabilityDevelopmentActions} where ${capabilityDevelopmentActions.employeeId} = ${employeeId} and ${capabilityDevelopmentActions.state} = 'proposed') as "proposals",
      (select count(*) from ${competencyReviews} where ${competencyReviews.employeeId} = ${employeeId} and ${competencyReviews.state} = 'draft' and ${ready}) as "selfAssessments",
      (select count(*) from ${competencyReviews} where ${competencyReviews.reviewerEmployeeId} = ${employeeId} and ${competencyReviews.state} = 'self_submitted' and ${ready}) as "reviews",
      (select count(*) from ${competencyReviews} where ${competencyReviews.approverEmployeeId} = ${employeeId} and ${competencyReviews.state} = 'reviewer_submitted' and ${ready}
        and exists (select 1 from ${competencies} join ${disciplines} on ${disciplines.id} = ${competencies.disciplineId} where ${competencies.id} = ${competencyReviews.competencyId} and ${disciplines.leadEmployeeId} = ${employeeId})) as "decisions",
      (select count(*) from ${capabilityMobilityInterests}
        join ${employees} on ${employees.id} = ${capabilityMobilityInterests.employeeId}
        join ${capabilityMobilityCoordinatorDepartments} on ${capabilityMobilityCoordinatorDepartments.orgUnitId} = ${employees.orgUnitId}
        where ${capabilityMobilityInterests.state} = 'submitted'
          and ${capabilityMobilityCoordinatorDepartments.employeeId} = ${employeeId}) as "interests"
      from ${employees} where ${employees.id} = ${employeeId} and ${employees.disabled} = false and ${employees.securityRole} in ${enabledRoles}
        and ${employees.namecode} is not null and ${employees.namecode} <> ''`);
    const counts = emptyCounts();
    const row = result.rows[0];
    if (row)
      for (const key of Object.keys(counts) as Array<keyof CapabilityHomeCounts>)
        counts[key] = Number(row[key]);
    return counts;
  };
}
