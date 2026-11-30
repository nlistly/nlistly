import { sql } from "drizzle-orm";
import type { AdminHomeCounts } from "@nlistly/shared";
import { db } from "../index.js";
import { employees, userFeedback, capabilitySkillRequests } from "../schema.js";

export type AdminHomeReader = (employeeId: number) => Promise<AdminHomeCounts | null>;

/** Count only; feedback stays pending while retained in its existing inbox. */
export function createAdminHomeReader(database: typeof db = db): AdminHomeReader {
  return async (employeeId) => {
    const result = await database.execute<AdminHomeCounts>(sql`select
      (select count(*) from ${userFeedback}) as "feedback",
      (select count(*) from ${capabilitySkillRequests} where ${capabilitySkillRequests.state} = 'pending') as "skillRequests"
      from ${employees} where ${employees.id} = ${employeeId}
        and ${employees.securityRole} = 'admin' and ${employees.disabled} = false
        and ${employees.namecode} is not null and ${employees.namecode} <> ''`);
    const row = result.rows[0];
    return row
      ? { feedback: Number(row.feedback), skillRequests: Number(row.skillRequests) }
      : null;
  };
}
