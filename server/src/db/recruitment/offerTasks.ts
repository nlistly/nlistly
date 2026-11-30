import { and, eq, ne, sql, type SQL } from "drizzle-orm";
import { offerEvents, offerReads, rarApplicants, rarRecruiters, rars } from "../schema.js";
/** Updates are personal work for the named hiring manager/recruiters, never all visible managers. */
export function offerResponsibilityPredicate(employeeId: number): SQL {
  return sql`(${rars.hiringManagerEmployeeId} = ${employeeId} or exists (select 1 from ${rarRecruiters} where ${and(eq(rarRecruiters.rarId, rars.id), eq(rarRecruiters.employeeId, employeeId))}))`;
}
export function offerUpdatesPredicate(employeeId: number): SQL {
  return sql`exists (select 1 from ${offerEvents} where ${and(eq(offerEvents.rarApplicantId, rarApplicants.id), ne(offerEvents.employeeId, employeeId))} and ${offerEvents.id} > coalesce((select ${offerReads.lastReadEventId} from ${offerReads} where ${and(eq(offerReads.rarApplicantId, rarApplicants.id), eq(offerReads.employeeId, employeeId))}), 0))`;
}
