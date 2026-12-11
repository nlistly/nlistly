import { describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/pg-proxy";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { getTableColumns, sql } from "drizzle-orm";
import { interviewQuestions } from "../schema.js";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  operationalApplicationPredicate,
  operationalApplicationRarPredicate,
  operationalInterviewPredicate,
  operationalPanelIdentityPredicate,
  operationalProfilePredicate,
  operationalTeamPredicate,
  withOperationalScope,
} from "../scope/operationalScope.js";
import {
  reviewResultsPredicate,
  upcomingPredicate,
  publishNotesPredicate,
} from "../recruitment/notificationTasks.js";
import type { db as productionDatabase } from "../index.js";
import { createRoleClassificationStore } from "../settings/roleClassification.js";
import { createTeamStore } from "../organisation/teams.js";
import { createOrganisationStore } from "../organisation/organisation.js";
import { createRarStore } from "../recruitment/rars.js";
import { createApplicantProfileStore } from "../recruitment/applicantProfiles.js";
import { createInterviewStore } from "../recruitment/interviews.js";
import { createAdminStore } from "../settings/admin.js";
import type { RarInput } from "@nlistly/shared";

vi.mock("../index.js", () => ({ db: {} }));

/** Real PostgreSQL Drizzle query/result mapping, scripted transport only.
 * No pool, environment file, configured host or claimed engine-lock evidence. */
function scriptedDatabase(respond: (text: string, params: unknown[]) => unknown[][]) {
  const statements: { text: string; params: unknown[] }[] = [];
  const database = drizzle(async (text, params) => {
    statements.push({ text, params });
    return { rows: respond(text, params) };
  });
  Object.assign(database, {
    transaction: async (action: (tx: unknown) => Promise<unknown>) => action(database),
  });
  return { database: database as unknown as typeof productionDatabase, statements };
}

describe("ordinary stores PostgreSQL persistence", () => {
  it("decodes the PostgreSQL bigint next-question order before binding its insertion", async () => {
    const record: Record<string, unknown> = {
      id: "91",
      orgUnitId: "1",
      question: "Synthetic order",
      interviewTypeId: "1",
      expectedAnswer: null,
      appliesToAllRoles: true,
      weight: 1,
      sortOrder: "12",
      employeeId: "7",
      active: true,
    };
    const fixture = scriptedDatabase((text, params) => {
      const root = /\bfrom "([^"]+)"/.exec(text)?.[1];
      if (root === "organisation_control") return [[1]];
      if (root === "employees")
        return text.includes("order by")
          ? [[7, "synthetic-admin", "admin", "[]", false, null, 1]]
          : [["admin", false]];
      if (root === "org_units") return [[1, "Synthetic", null]];
      if (root === "employee_org_scope_grants" || root === "interview_question_roles") return [];
      if (root === "interview_types")
        return text.startsWith('select "name"') ? [["technical"]] : [[1]];
      if (root === "interview_questions")
        return text.includes("max(")
          ? [["12"]]
          : [Object.keys(getTableColumns(interviewQuestions)).map((key) => record[key] ?? null)];
      if (text.startsWith('insert into "interview_questions"')) {
        expect(params).toContain(12);
        expect(params).not.toContain("12");
        return [[91]];
      }
      if (text.startsWith('insert into "audit_events"')) return [];
      throw new Error(`Unexpected statement: ${text}`);
    });
    await expect(
      createAdminStore(fixture.database).createQuestion(
        {
          orgUnitId: 1,
          question: "Synthetic order",
          interviewType: "technical",
          expectedAnswer: null,
          appliesToAllRoles: true,
          roleIds: [],
          weight: 1,
        },
        "synthetic-admin"
      )
    ).resolves.toMatchObject({ id: 91, sortOrder: 12 });
  });
  it.each(["publishNotes", "updateFinalSummary"] as const)(
    "%s derives success from returned PostgreSQL member rows, preserving the one-way guard",
    async (method) => {
      const fixture = scriptedDatabase((text) => {
        const root = /\bfrom "([^"]+)"/.exec(text)?.[1];
        if (root === "organisation_control") return [[1]];
        if (root === "employees")
          return text.includes("order by")
            ? [[7, "synthetic-admin", "admin", "[]", false, null, 1]]
            : [["admin", false]];
        if (root === "org_units") return [[1, "Synthetic", null]];
        if (root === "employee_org_scope_grants") return [];
        if (root === "interviews") return [[11]];
        if (root === "interview_panel_members") return [[5, false]];
        if (root === "interview_review_decisions") return [];
        if (text.startsWith('update "interview_panel_members"'))
          return text.includes('returning "id"') ? [[5]] : [];
        throw new Error(`Unexpected statement: ${text}`);
      });
      await expect(
        createInterviewStore(fixture.database)[method](11, 7, "Private summary", "synthetic-admin")
      ).resolves.toBe(true);
      const write = fixture.statements.find((query) =>
        query.text.startsWith('update "interview_panel_members"')
      )!;
      expect(write.text).toContain('"interview_panel_members"."published" =');
      expect(write.text).toContain('returning "id"');
      expect(write.params).toContain(false);
    }
  );
  it.each([false, true])(
    "upserts only the adopted panel/question pair using a targeted PostgreSQL conflict (skipped=%s)",
    async (skipped) => {
      const fixture = scriptedDatabase((text) => {
        const root = /\bfrom "([^"]+)"/.exec(text)?.[1];
        if (root === "organisation_control") return [[1]];
        if (root === "employees")
          return text.includes("order by")
            ? [[7, "synthetic-admin", "admin", "[]", false, null, 1]]
            : [["admin", false]];
        if (root === "org_units") return [[1, "Synthetic", null]];
        if (root === "employee_org_scope_grants") return [];
        if (root === "interviews") return [[11]];
        if (root === "interview_panel_members")
          return text.includes("for update") ? [[5, false]] : [[11]];
        if (root === "interview_review_decisions") return [];
        if (root === "interview_question_snapshot") return [[9]];
        if (text.startsWith('insert into "interview_question_answers"')) return [];
        throw new Error(`Unexpected statement: ${text}`);
      });
      await expect(
        createInterviewStore(fixture.database).upsertQuestionAnswer(
          5,
          9,
          { notes: "Private answer", rating: 4, skipped },
          "synthetic-admin"
        )
      ).resolves.toBe("saved");
      const write = fixture.statements.find((query) =>
        query.text.startsWith('insert into "interview_question_answers"')
      )!;
      expect(write.text).toContain('on conflict ("panelMemberId","questionId") do update set');
      expect(write.params).toContain(skipped ? null : 4);
      expect(
        fixture.statements.find((query) => query.text.includes('from "interviews"'))?.text
      ).toContain("for update");
      expect(
        fixture.statements.find((query) =>
          query.text.includes('from "interview_question_snapshot"')
        )?.params
      ).toEqual([11, 9]);
    }
  );
  it("maps a raced PostgreSQL unique employee link to conflict after rollback", async () => {
    const database = {
      transaction: vi
        .fn()
        .mockRejectedValue({ cause: { code: "23505", constraint: "applicants_employee_unique" } }),
    } as unknown as typeof productionDatabase;
    await expect(
      createApplicantProfileStore(database).createOrLinkEmployee(
        7,
        { employeeId: 9 },
        "synthetic-admin"
      )
    ).resolves.toEqual({ status: "conflict" });
  });
  it.each([
    {
      label: "team unique",
      error: { code: "23505" },
      expected: { status: 409, code: "team_name_conflict" },
      invoke: (db: typeof productionDatabase) =>
        createTeamStore(db).create({ name: "Synthetic", orgUnitId: 1 }, "synthetic-admin"),
    },
    {
      label: "organisation unique",
      error: { code: "23505" },
      expected: { status: 409, code: "org_unit_name_conflict" },
      invoke: (db: typeof productionDatabase) =>
        createOrganisationStore(db).createUnit(
          { name: "Synthetic", parentId: null },
          "synthetic-admin"
        ),
    },
    {
      label: "organisation reference",
      error: { code: "23503" },
      expected: { status: 409, code: "org_unit_in_use" },
      invoke: (db: typeof productionDatabase) =>
        createOrganisationStore(db).removeUnit(7, "synthetic-admin"),
    },
    {
      label: "organisation restrictive reference",
      error: { code: "23001" },
      expected: { status: 409, code: "org_unit_in_use" },
      invoke: (db: typeof productionDatabase) =>
        createOrganisationStore(db).removeUnit(7, "synthetic-admin"),
    },
    {
      label: "team reference",
      error: { code: "23503" },
      expected: { status: 409, code: "team_in_use" },
      invoke: (db: typeof productionDatabase) => createTeamStore(db).remove(7, "synthetic-admin"),
    },
    {
      label: "team restrictive reference",
      error: { code: "23001" },
      expected: { status: 409, code: "team_in_use" },
      invoke: (db: typeof productionDatabase) => createTeamStore(db).remove(7, "synthetic-admin"),
    },
    {
      label: "lookup reference",
      error: { code: "23503" },
      expected: { status: 409, code: "lookup_in_use" },
      invoke: (db: typeof productionDatabase) =>
        createAdminStore(db).removeLocation(7, "synthetic-admin"),
    },
    {
      label: "lookup restrictive reference",
      error: { code: "23001" },
      expected: { status: 409, code: "lookup_in_use" },
      invoke: (db: typeof productionDatabase) =>
        createAdminStore(db).removeLocation(7, "synthetic-admin"),
    },
    {
      label: "canonical REQ unique",
      error: { code: "23505", constraint: "rars_req_unique" },
      expected: { status: 409, code: "duplicate_req" },
      invoke: (db: typeof productionDatabase) =>
        createRarStore(db).create({} as RarInput, "synthetic-admin"),
    },
  ])(
    "maps wrapped PostgreSQL $label errors to the existing safe conflict",
    async ({ error, expected, invoke }) => {
      const database = {
        transaction: vi.fn().mockRejectedValue({ cause: error }),
      } as unknown as typeof productionDatabase;
      await expect(invoke(database)).rejects.toMatchObject(expected);
    }
  );
  it("does not relabel an unrelated PostgreSQL unique constraint as a REQ collision", async () => {
    const error = {
      cause: {
        code: "23505",
        constraint: "rars_other_unique",
        detail: "Key (notes)=(rars_req_unique) already exists",
      },
    };
    const database = {
      transaction: vi.fn().mockRejectedValue(error),
    } as unknown as typeof productionDatabase;
    await expect(createRarStore(database).create({} as RarInput, "synthetic-admin")).rejects.toBe(
      error
    );
  });
  function readStore(name: string): string {
    const folder =
      name === "admin" || name === "roleClassification"
        ? "settings"
        : name === "organisation" || name === "teams"
          ? "organisation"
          : name === "employees"
            ? "people"
            : name === "dataTransfer"
              ? "transfer"
              : "recruitment";
    return readFileSync(new URL(`../${folder}/${name}.ts`, import.meta.url), "utf8");
  }
  it.each(["admin", "homeActions", "interviews", "rars", "roleClassification", "suggestions"])(
    "%s raw SQL uses PostgreSQL operators and quoted physical identifiers",
    (name) => {
      const source = readStore(name);
      const ast = ts.createSourceFile(`${name}.ts`, source, ts.ScriptTarget.Latest, true);
      function visit(node: ts.Node) {
        if (ts.isTaggedTemplateExpression(node) && /^sql(?:<|$)/.test(node.tag.getText(ast))) {
          const fragments = ts.isNoSubstitutionTemplateLiteral(node.template)
            ? [node.template.text]
            : [
                node.template.head.text,
                ...node.template.templateSpans.map((span) => span.literal.text),
              ];
          for (const fragment of fragments) {
            expect(fragment).not.toMatch(/\b\w+\.[a-z]\w*[A-Z]\w*\b/);
            expect(fragment).not.toMatch(
              /\b(?:date_add|JSON_EXTRACT|json_arrayagg|json_array|binary)\b/i
            );
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(ast);
    }
  );
  it.each([
    ["application", () => operationalApplicationPredicate(sql`42`)],
    ["application RAR", () => operationalApplicationRarPredicate()],
    ["interview", () => operationalInterviewPredicate(undefined, true)],
    ["panel identity", () => operationalPanelIdentityPredicate(sql`42`)],
    ["profile write", () => operationalProfilePredicate(undefined, true)],
    ["team", () => operationalTeamPredicate()],
    ["review tasks", reviewResultsPredicate],
    ["upcoming tasks", () => upcomingPredicate(7, new Date("2026-11-01T00:00:00Z"))],
    ["unpublished tasks", () => publishNotesPredicate(7, new Date("2026-11-01T00:00:00Z"))],
  ] as const)(
    "%s predicates quote physical camelCase columns on PostgreSQL",
    (_label, predicate) => {
      const query = withOperationalScope(
        { actorEmployeeId: 7, employeeIds: [7, 9], orgUnitIds: [2], isAdministrator: false },
        () => new PgDialect().sqlToQuery(predicate())
      );
      expect(query.sql).not.toMatch(/\b\w+\.[a-z]\w*[A-Z]\w*\b/);
      expect(query.sql).not.toContain("`");
    }
  );
  it.each(["admin", "employees", "organisation"])("%s uses PostgreSQL metadata types", (name) => {
    expect(readStore(name)).not.toContain("drizzle-orm/mysql-core");
  });
  it.each([
    "admin",
    "applicantNotes",
    "applicantProfiles",
    "applicants",
    "dataTransfer",
    "employees",
    "interviewChat",
    "interviews",
    "organisation",
    "rars",
    "teams",
  ])("%s obtains generated identities from RETURNING, never a MySQL command header", (name) => {
    const source = readStore(name);
    expect(source).not.toMatch(/\binsertId\b|\$returningId\b/);
    const ast = ts.createSourceFile(`${name}.ts`, source, ts.ScriptTarget.Latest, true);
    let checked = 0;
    function visit(node: ts.Node) {
      if (
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        /^await\s+\w+\s*\.\s*insert\(/.test(node.initializer.getText(ast))
      ) {
        expect(node.initializer.getText(ast)).toMatch(/\.returning\(\{\s*id:\s*\w+\.id\s*\}\)/);
        checked++;
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
    expect(checked).toBeGreaterThan(0);
  });
  it.each([
    { method: "createPayBand", table: "pay_bands", input: { name: "Synthetic band" } },
    { method: "createDiscipline", table: "disciplines", input: { name: "Synthetic discipline" } },
    {
      method: "createCompetency",
      table: "competencies",
      input: { name: "Synthetic competency", disciplineId: 4 },
    },
  ] as const)(
    "$method uses the actual returned primary key in its record and audit",
    async ({ method, table, input }) => {
      const fixture = scriptedDatabase((text, params) => {
        if (
          text.startsWith("select ") &&
          text.includes('from "disciplines"') &&
          text.includes("for update")
        )
          return [[4, "Parent"]];
        if (text.startsWith("select ")) return [];
        if (text.startsWith(`insert into "${table}"`))
          return text.includes('returning "id"') ? [[73]] : [];
        if (text.startsWith('insert into "audit_events"')) {
          expect(params).toContain(73);
          return [];
        }
        throw new Error(`Unexpected statement: ${text}`);
      });
      const store = createRoleClassificationStore(fixture.database);
      const invoke = store[method] as (value: typeof input, username: string) => Promise<unknown>;
      await expect(invoke(input, "synthetic-admin")).resolves.toEqual({
        status: "ok",
        record: { id: 73, ...input },
      });
      expect(
        fixture.statements.filter((query) => query.text.startsWith(`insert into "${table}"`))
      ).toHaveLength(1);
    }
  );
});
