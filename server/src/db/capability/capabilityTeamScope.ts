import { asc, eq } from "drizzle-orm";
import { db } from "../index.js";
import { employees, teams } from "../schema.js";
import { loadOrganisationScope } from "../organisation/organisation.js";
import { operationalTeamPredicate, withOperationalScope } from "../scope/operationalScope.js";

type Database = typeof db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Read authority only: preserve full current-team cohorts and their existing
 * suppression. This never authorises raw assessments, drafts or participant
 * changes. Self-membership alone still does not grant a whole team. */
export async function currentLineManagedTeams(connection: Transaction, employeeId: number) {
  const [actor] = await connection
    .select({ namecode: employees.namecode })
    .from(employees)
    .where(eq(employees.id, employeeId));
  if (!actor?.namecode) return [];
  const scope = await loadOrganisationScope(connection, actor.namecode);
  return withOperationalScope(scope, () =>
    connection
      .select({ id: teams.id, name: teams.name })
      .from(teams)
      .where(operationalTeamPredicate())
      .orderBy(asc(teams.id))
  );
}
