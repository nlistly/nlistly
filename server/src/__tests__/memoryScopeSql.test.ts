import { describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql, type SQLWrapper } from "drizzle-orm";
import type { OrgScopeSnapshot } from "@nlistly/shared";
import {
  operationalInterviewPredicate,
  operationalPanelIdentityPredicate,
  operationalRarPredicate,
  withOperationalScope,
} from "../db/scope/operationalScope.js";
import { interviews } from "../db/schema.js";
import { memorySql } from "./fixtures/memoryScopeSql.js";

vi.mock("../db/index.js", () => ({ db: {} }));

const scope: OrgScopeSnapshot = {
  actorEmployeeId: 42,
  isAdministrator: false,
  employeeIds: [42],
  orgUnitIds: [1],
};
const dialect = new PgDialect();
type FixtureRows = Record<string, Record<string, unknown>[]>;
const identityRows = (): FixtureRows => ({
  interviews: [{ id: 12, rarApplicantId: 8 }],
  rar_applicants: [{ id: 8, applicantProfileId: 10, rarId: 20 }],
  applicants: [{ id: 10, employeeId: 42 }],
});
const identityQuery = (id: SQLWrapper = interviews.id, employeeId = scope.actorEmployeeId) =>
  dialect.sqlToQuery(
    withOperationalScope(scope, () => operationalPanelIdentityPredicate(id, employeeId))
  );

function authority(rar: Record<string, unknown>, recruiters: Record<string, unknown>[] = []) {
  const query = dialect.sqlToQuery(withOperationalScope(scope, () => operationalRarPredicate()));
  return memorySql(query.sql, query.params, { rars: rar }, { rar_recruiters: recruiters }, scope);
}

describe("hermetic scope SQL interpreter (not PostgreSQL acceptance)", () => {
  it("evaluates the real total-boolean RAR predicate for an explicitly granted department", () => {
    expect(authority({ id: 10, orgUnitId: 1, hiringManagerEmployeeId: null })).toBe(true);
  });

  it("requires the exact named recruiter when department and manager authority are absent", () => {
    const rar = { id: 10, orgUnitId: 2, hiringManagerEmployeeId: null };
    expect(authority(rar)).toBe(false);
    expect(authority(rar, [{ rarId: 10, employeeId: 43 }])).toBe(false);
    expect(authority(rar, [{ rarId: 11, employeeId: 42 }])).toBe(false);
    expect(authority(rar, [{ rarId: 10, employeeId: 42 }])).toBe(true);
  });

  it("uses the recruiter query's bound recipient and RAR operands rather than the ambient actor", () => {
    const query = dialect.sqlToQuery(withOperationalScope(scope, () => operationalRarPredicate()));
    const expression = query.sql;
    expect(query.params).toEqual([1, 42, 42]);
    const rows = { rar_recruiters: [{ rarId: 10, employeeId: 43 }] };
    const joined = { rars: { id: 10, orgUnitId: 2, hiringManagerEmployeeId: null } };
    expect(memorySql(expression, [1, 42, 42], joined, rows, scope)).toBe(false);
    expect(memorySql(expression, [1, 42, 43], joined, rows, scope)).toBe(true);
    expect(
      memorySql(expression, [1, 42, 43], { rars: { ...joined.rars, id: 11 } }, rows, scope)
    ).toBe(false);
  });

  it("excludes the candidate's explicitly linked employee using the real correlated panel identity predicate", () => {
    const query = dialect.sqlToQuery(
      withOperationalScope(scope, () => operationalPanelIdentityPredicate(interviews.id))
    );
    expect(
      memorySql(
        query.sql,
        query.params,
        { interviews: { id: 12 } },
        {
          interviews: [{ id: 12, rarApplicantId: 8 }],
          rar_applicants: [{ id: 8, applicantProfileId: 10 }],
          applicants: [{ id: 10, employeeId: 42 }],
        },
        scope
      )
    ).toBe(false);
  });

  describe("exact panel identity correlation regression controls", () => {
    it.each([null, 43])(
      "allows another candidate linked to employee %s without excluding retained recruitment history",
      (employeeId) => {
        const rows = identityRows();
        rows.applicants![0]!.employeeId = employeeId;
        rows.applicants!.push({ id: 99, employeeId: 42 });
        const query = identityQuery();
        expect(memorySql(query.sql, query.params, { interviews: { id: 12 } }, rows, scope)).toBe(
          true
        );
      }
    );

    it("does not infer an employee link from coincident IDs or names", () => {
      const rows = identityRows();
      rows.rar_applicants![0]!.applicantProfileId = 42;
      rows.applicants![0] = { id: 42, employeeId: null, firstName: "Alex", lastName: "Panel" };
      rows.employees = [{ id: 42, firstName: "Alex", lastName: "Panel" }];
      const query = identityQuery();
      expect(memorySql(query.sql, query.params, { interviews: { id: 12 } }, rows, scope)).toBe(
        true
      );
    });

    it("binds the employee operand instead of substituting the ambient actor", () => {
      const rows = identityRows();
      rows.applicants![0]!.employeeId = 43;
      for (const employeeId of [42, 43, 0]) {
        const query = identityQuery(interviews.id, employeeId);
        expect(query.params).toEqual([employeeId]);
        expect(memorySql(query.sql, query.params, { interviews: { id: 12 } }, rows, scope)).toBe(
          employeeId !== 43
        );
      }
    });

    it("correlates the supplied interview operand instead of an unrelated joined or first fixture row", () => {
      const rows = identityRows();
      rows.interviews!.unshift({ id: 13, rarApplicantId: 9 });
      rows.rar_applicants!.push({ id: 9, applicantProfileId: 11 });
      rows.applicants!.push({ id: 11, employeeId: 43 });
      for (const id of [12, 13, 999]) {
        const query = identityQuery(sql`${id}`, 42);
        expect(query.params).toEqual([id, 42]);
        expect(memorySql(query.sql, query.params, { interviews: { id: 13 } }, rows, scope)).toBe(
          id !== 12
        );
      }
      const query = identityQuery();
      expect(memorySql(query.sql, query.params, { interviews: { id: 13 } }, rows, scope)).toBe(
        true
      );
      expect(memorySql(query.sql, query.params, {}, rows, scope)).toBe(true);
    });

    it.each(["interviews", "rar_applicants", "applicants"])(
      "does not invent a link across a missing, empty or mismatched %s relation",
      (table) => {
        const query = identityQuery();
        for (const state of ["missing", "empty", "mismatched"]) {
          const rows = identityRows();
          if (state === "missing") delete rows[table];
          else if (state === "empty") rows[table] = [];
          else rows[table]![0]!.id = 999;
          expect(memorySql(query.sql, query.params, { interviews: { id: 12 } }, rows, scope)).toBe(
            true
          );
        }
      }
    );

    it.each([
      ["interviews", "rarApplicantId"],
      ["rar_applicants", "applicantProfileId"],
      ["applicants", "employeeId"],
    ])("does not join through a NULL or absent %s.%s", (table, column) => {
      const query = identityQuery();
      for (const value of [null, undefined]) {
        const rows = identityRows();
        rows[table]![0]![column] = value;
        expect(memorySql(query.sql, query.params, { interviews: { id: 12 } }, rows, scope)).toBe(
          true
        );
      }
    });

    describe.each<{ name: string; rows: FixtureRows }>([
      { name: "missing rows", rows: {} },
      { name: "empty rows", rows: { interviews: [], rar_applicants: [], applicants: [] } },
      {
        name: "wrong interview",
        rows: { ...identityRows(), interviews: [{ id: 13, rarApplicantId: 8 }] },
      },
      { name: "matching rows", rows: identityRows() },
    ])("rejects unsupported identity grammar with $name", ({ rows }) => {
      it.each([
        [
          "interview operand",
          'ospi.id = "interviews"."id"',
          "ospi.id = unmodelled_scope_predicate()",
        ],
        [
          "employee operand",
          'ospp."employeeId" = $1',
          "ospp.employeeId = unmodelled_scope_predicate()",
        ],
        [
          "extra EXISTS",
          'ospp."employeeId" = $1',
          'ospp."employeeId" = $1 and exists (select 1 from unmodelled)',
        ],
        ["extra LIMIT", 'ospp."employeeId" = $1', 'ospp."employeeId" = $1 limit 1'],
        ["altered application join", 'ospa.id = ospi."rarApplicantId"', "ospa.id = ospi.id"],
        ["inferred identity", 'ospp."employeeId" = $1', "ospp.id = $1"],
      ])(
        "rejects %s under NOT and COALESCE irrespective of fixture contents",
        (_name, before, after) => {
          const query = identityQuery();
          expect(query.sql).toContain(before);
          const expression = query.sql.replace(before, after);
          for (const wrapped of [
            expression,
            `coalesce(${expression}, false)`,
            `not coalesce(${expression}, false)`,
          ]) {
            expect(() =>
              memorySql(wrapped, query.params, { interviews: { id: 12 } }, rows, scope)
            ).toThrow(/Unsupported test SQL (operand|subquery)/);
          }
        }
      );
    });
  });

  describe("real management OR guarded panel authority", () => {
    const bookingRows = (): FixtureRows => ({
      ...identityRows(),
      rars: [{ id: 20, orgUnitId: 2, hiringManagerEmployeeId: null }],
      interview_panel_members: [{ interviewId: 12, employeeId: 42 }],
    });
    const visible = (rows: FixtureRows, actorScope = scope, allowPanel = true) => {
      const query = dialect.sqlToQuery(
        withOperationalScope(actorScope, () =>
          operationalInterviewPredicate(interviews.id, allowPanel)
        )
      );
      return memorySql(query.sql, query.params, { interviews: { id: 12 } }, rows, actorScope);
    };

    it("denies own-candidate membership as the only source of authority", () => {
      expect(visible(bookingRows())).toBe(false);
    });
    it.each([null, 43])(
      "allows a legitimate other-candidate panel linked to employee %s",
      (employeeId) => {
        const rows = bookingRows();
        rows.applicants![0]!.employeeId = employeeId;
        expect(visible(rows)).toBe(true);
        expect(visible(rows, scope, false)).toBe(false);
        rows.interview_panel_members![0]!.employeeId = 43;
        expect(visible(rows)).toBe(false);
      }
    );
    it.each(["unit", "hiring manager", "assigned recruiter", "administrator"])(
      "preserves independent %s management even for an invalid self-membership",
      (source) => {
        const rows = bookingRows();
        const actorScope = { ...scope, isAdministrator: source === "administrator" };
        if (source === "unit") rows.rars![0]!.orgUnitId = 1;
        if (source === "hiring manager") rows.rars![0]!.hiringManagerEmployeeId = 42;
        if (source === "assigned recruiter") rows.rar_recruiters = [{ rarId: 20, employeeId: 42 }];
        expect(visible(rows, actorScope)).toBe(true);
        expect(visible(rows, actorScope, false)).toBe(true);
        const identity = dialect.sqlToQuery(
          withOperationalScope(actorScope, () => operationalPanelIdentityPredicate(interviews.id))
        );
        expect(
          memorySql(identity.sql, identity.params, { interviews: { id: 12 } }, rows, actorScope)
        ).toBe(false);
      }
    );
  });

  it("preserves NULL-to-false authority and its negation", () => {
    expect(memorySql("coalesce(null, false)", [], {}, {}, scope)).toBe(false);
    expect(memorySql("not coalesce(null, false)", [], {}, {}, scope)).toBe(true);
  });

  it.each([
    [false, 42, "Own draft"],
    [false, 43, null],
    [true, 43, "Own draft"],
  ])(
    "evaluates the panel summary CASE before its inner OR (%s, %s)",
    (published, employeeId, expected) => {
      expect(
        memorySql(
          'case when "interview_panel_members"."published" = true or "interview_panel_members"."employeeId" = ? then "interview_panel_members"."finalSummary" else null end',
          [42],
          { interview_panel_members: { published, employeeId, finalSummary: "Own draft" } },
          {},
          scope
        )
      ).toBe(expected);
    }
  );

  it("still rejects unknown functions and subqueries inside the wrapper", () => {
    expect(() =>
      memorySql("coalesce(unmodelled_scope_predicate(), false)", [], {}, {}, scope)
    ).toThrow("Unsupported test SQL operand");
    expect(() =>
      memorySql("coalesce(exists (select 1 from unmodelled), false)", [], {}, {}, scope)
    ).toThrow("Unsupported test SQL subquery");
  });

  describe.each<{ name: string; rows: FixtureRows }>([
    { name: "missing table", rows: {} },
    { name: "empty table", rows: { rar_recruiters: [] } },
    { name: "wrong RAR", rows: { rar_recruiters: [{ rarId: 11, employeeId: 42 }] } },
    { name: "matching RAR", rows: { rar_recruiters: [{ rarId: 10, employeeId: 42 }] } },
  ])("recruiter operand rejection with $name", ({ rows }) => {
    describe.each(["plain", "COALESCE", "NOT COALESCE"])("%s wrapper", (wrapper) => {
      it.each([
        ["unknown employee function", '"rars"."id"', "unmodelled_scope_predicate()"],
        ["unknown RAR function", "unmodelled_scope_predicate()", "?"],
        ["appended unsupported EXISTS", '"rars"."id"', "? and exists (select 1 from unmodelled)"],
      ])("rejects %s before iterating rows", (_name, rar, employee) => {
        const expression = `exists (select 1 from \`rar_recruiters\` where (\`rar_recruiters\`.\`rarId\` = ${rar} and \`rar_recruiters\`.\`employeeId\` = ${employee}))`;
        const wrapped =
          wrapper === "plain"
            ? expression
            : `${wrapper === "NOT COALESCE" ? "not " : ""}coalesce(${expression}, false)`;
        expect(() => memorySql(wrapped, [42], { rars: { id: 10 } }, rows, scope)).toThrow(
          "Unsupported test SQL operand"
        );
      });
    });
  });

  it("models the booking eligibility BINARY role check without case or padding folding", () => {
    const roles = ["user", "recruiter", "manager", "admin"];
    for (const role of [...roles, null, "USER", "user ", "supervisor"]) {
      expect(
        memorySql(
          'binary "employees"."securityRole" in (?, ?, ?, ?)',
          roles,
          { employees: { securityRole: role } },
          {},
          scope
        )
      ).toBe(role !== null && roles.includes(role));
    }
  });
});
