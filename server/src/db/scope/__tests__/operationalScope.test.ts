import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import {
  operationalEmployeePredicate,
  operationalRarPredicate,
  operationalApplicationPredicate,
  operationalProfilePredicate,
  withOperationalScope,
  currentOperationalScope,
} from "../operationalScope.js";

const scope = {
  actorEmployeeId: 7,
  isAdministrator: false,
  employeeIds: [7, 8, 9],
  orgUnitIds: [3, 4],
};
const render = (value: ReturnType<typeof sql>) => new PgDialect().sqlToQuery(value);
describe("operational SQL scope", () => {
  it("makes applicant identities readable without department grants or RAR ownership", () =>
    withOperationalScope({ ...scope, employeeIds: [7], orgUnitIds: [] }, () => {
      expect(render(operationalProfilePredicate()).sql).toBe("true");
      expect(render(operationalProfilePredicate()).params).toEqual([]);
    }));
  it("fails closed without an explicitly bound scope", () => {
    expect(render(operationalEmployeePredicate()).sql).toContain("false");
    expect(currentOperationalScope()).toBeUndefined();
  });
  it("keeps independent request scopes and binds employee and delegated-unit IDs", async () => {
    await Promise.all([
      withOperationalScope(scope, async () => {
        await Promise.resolve();
        const query = render(operationalEmployeePredicate());
        expect(query.params).toEqual([7, 8, 9, 3, 4]);
      }),
      withOperationalScope({ ...scope, employeeIds: [88], orgUnitIds: [] }, async () => {
        await Promise.resolve();
        expect(render(operationalEmployeePredicate()).params).toEqual([88]);
      }),
    ]);
    expect(currentOperationalScope()).toBeUndefined();
  });
  it("anchors recruitment scope to explicit RAR owners, not createdBy or a whole department inferred from recruiters", () =>
    withOperationalScope(scope, () => {
      const query = render(operationalRarPredicate());
      expect(query.sql).toContain("hiringManagerEmployeeId");
      expect(query.sql).toContain("rar_recruiters");
      expect(query.sql).not.toContain("createdBy");
      expect(render(operationalApplicationPredicate()).sql).toContain("rarId");
    }));
  it("keeps application UPDATE/DELETE predicates free of a self-select target-table subquery", () =>
    withOperationalScope(scope, () => {
      expect(render(operationalApplicationPredicate()).sql).not.toContain("from rar_applicants");
    }));
  it("protects a shared profile write from any unauthorised linked application", () =>
    withOperationalScope(scope, () => {
      expect(render(operationalProfilePredicate(undefined, true)).sql).toContain("not exists");
    }));
});
