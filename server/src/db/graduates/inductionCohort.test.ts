import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { graduates, inductions } from "../schema.js";
import { graduateCohortAssignmentRecorded, graduateInductionMatch } from "./inductionCohort.js";

const db = drizzle.mock();

it("correlates the durable assignment guard to the graduate, not the audit row ID", () => {
  const query = db
    .select({ recorded: graduateCohortAssignmentRecorded(graduates.id) })
    .from(graduates)
    .for("update")
    .toSQL();
  expect(query.sql).toContain('"entityId" = "graduates"."id"');
  expect(query.params).toEqual(["induction_cohort_assigned"]);
});

it("matches an exact application or an explicit employee identity and excludes cancelled runs", () => {
  const query = db
    .select({ lifecycle: inductions.lifecycle })
    .from(inductions)
    .where(graduateInductionMatch(sql`${17}`, sql`${null}`))
    .toSQL();
  expect(query.sql).toContain('"induction_members"."sourceApplicationId" = $2');
  expect(query.sql).toContain('"induction_members"."sourceEmployeeId" = $3');
  expect(query.sql).toContain('select p."employeeId"');
  expect(query.params).toEqual(["cancelled", 17, null, null]);
});
