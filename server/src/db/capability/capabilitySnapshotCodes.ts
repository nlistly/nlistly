import { inArray } from "drizzle-orm";
import type { FrameworkSnapshot } from "@nlistly/shared";
import type { db } from "../index.js";
import { capabilityCriteria } from "../schema.js";

type Database = typeof db;
type Reader = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Display-only copies of already-authorised snapshots. Include archived definitions:
 * codes are immutable identities, while names and revisions remain pinned. */
export async function enrichFrameworkSnapshots(
  connection: Reader,
  snapshots: readonly FrameworkSnapshot[]
): Promise<FrameworkSnapshot[]> {
  const ids = [...new Set(snapshots.flatMap((s) => s.criteria.map((c) => c.criterionId)))];
  const definitions = ids.length
    ? await connection
        .select({ id: capabilityCriteria.id, code: capabilityCriteria.code })
        .from(capabilityCriteria)
        .where(inArray(capabilityCriteria.id, ids))
    : [];
  const codes = new Map(definitions.map((row) => [row.id, row.code]));
  return snapshots.map((snapshot) => ({
    ...snapshot,
    criteria: snapshot.criteria.map(({ code: _code, ...criterion }) => {
      const code = codes.get(criterion.criterionId);
      return code ? { ...criterion, code } : criterion;
    }),
  }));
}
