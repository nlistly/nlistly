import { createDepartmentScopeReviewBinding } from "../../../http/departmentScopeReview.js";
import { describe, expect, it } from "vitest";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import request from "supertest";
import { hasPermission, type Permission, type SecurityRole } from "@nlistly/shared";
import { organisationRoutes } from "../../../features/organisation/organisationRoutes.js";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { createOrganisationStore } from "../organisation.js";
import * as schema from "../../schema.js";

type Row = Record<string, unknown>;
type Joined = Record<string, Row>;
type Predicate = (row: Joined) => boolean;

function predicateFor(source: string, params: unknown[], rows: Record<string, Row[]>): Predicate {
  const tokens =
    source.match(
      /"[^"]+"|\$\d+|@>|::jsonb|[(),.=]|\b(?:and|or|in|exists|select|from|where|true|false|1)\b/gi
    ) ?? [];
  if (tokens.join("") !== source.replace(/\s+/g, ""))
    throw new Error(`Unsupported predicate: ${source}`);
  let position = 0;
  let parameter = 0;
  const take = (token: string) => tokens[position] === token && ++position > 0;
  const expectToken = (token: string) => {
    if (!take(token)) throw new Error(`Expected ${token} in ${source}`);
  };
  const identifier = () => {
    const token = tokens[position++];
    if (!token?.startsWith('"')) throw new Error(`Expected identifier in ${source}`);
    return token.slice(1, -1);
  };
  function value(): (row: Joined) => unknown {
    if (/^\$\d+$/.test(tokens[position] ?? "")) {
      const raw = params[Number(tokens[position++]!.slice(1)) - 1];
      parameter++;
      return () => raw;
    }
    const table = identifier();
    expectToken(".");
    const column = identifier();
    return (row) => row[table]?.[column];
  }
  function atom(): Predicate {
    if (take("(")) {
      const nested = expression();
      expectToken(")");
      return nested;
    }
    if (take("true")) return () => true;
    if (take("false")) return () => false;
    if (take("exists")) {
      expectToken("(");
      expectToken("select");
      expectToken("1");
      expectToken("from");
      const table = identifier();
      expectToken("where");
      const nested = expression();
      expectToken(")");
      if (!rows[table]) throw new Error(`Unexpected predicate table: ${table}`);
      return (row) => rows[table]!.some((entry) => nested({ ...row, [table]: entry }));
    }
    const left = value();
    if (take("@>")) {
      const encoded = value()({});
      expectToken("::jsonb");
      if (encoded !== JSON.stringify([{ role: "recruiter" }]))
        throw new Error("Unexpected specialist recruiter filter");
      return (row) => {
        const assignments = left(row);
        if (!Array.isArray(assignments)) throw new Error("Invalid specialist assignment fixture");
        return assignments.some((assignment) => assignment.role === "recruiter");
      };
    }
    if (take("=")) {
      const right = value();
      return (row) => left(row) != null && left(row) === right(row);
    }
    expectToken("in");
    expectToken("(");
    const choices = [value()];
    while (take(",")) choices.push(value());
    expectToken(")");
    return (row) => left(row) != null && choices.some((right) => left(row) === right(row));
  }
  function conjunction(): Predicate {
    const terms = [atom()];
    while (take("and")) terms.push(atom());
    return (row) => terms.every((term) => term(row));
  }
  function expression(): Predicate {
    const terms = [conjunction()];
    while (take("or")) terms.push(conjunction());
    return (row) => terms.some((term) => term(row));
  }
  const result = expression();
  if (position !== tokens.length || parameter !== params.length)
    throw new Error(`Unconsumed predicate/parameters: ${source}`);
  return result;
}

/** Real Drizzle/pg query generation with an injected driver only. No real
 * SQL service/engine, configured connection, or claim of PostgreSQL isolation proof. */
function fixture() {
  const people = [
    [1, "chief", "Chief", "One", "manager", 0, null, 1],
    [2, null, "Inactive", "Connector", null, 1, 1, 1],
    [3, "report", "Report", "Three", "user", 0, 2, 2],
    [4, "other", "Other", "Four", "recruiter", 0, null, 3],
    [5, "admin", "Admin", "Five", "admin", 0, null, 3],
    [6, "hiring", "Hiring", "Six", "manager", 0, null, 2],
    [7, "co", "Co", "Seven", "recruiter", 0, null, 3],
    [8, "disabled", "Disabled", "Eight", "manager", 1, null, 2],
    [9, "roleless", "Roleless", "Nine", null, 0, null, 2],
    [10, "user", "User", "Ten", "user", 0, null, 2],
    [11, "unrelated", "Unrelated", "Eleven", "manager", 0, null, 3],
  ];
  const rows: Record<string, Row[]> = {
    employees: people.map(
      ([id, namecode, firstName, lastName, securityRole, disabled, lineManagerId, orgUnitId]) => ({
        id,
        namecode,
        firstName,
        lastName,
        securityRole,
        specialistAssignments: [],
        disabled: Boolean(disabled),
        lineManagerId,
        orgUnitId,
        email: "private@example.test",
      })
    ),
    org_units: [
      { id: 1, name: "SDG", parentId: null },
      { id: 2, name: "R&D", parentId: 1 },
      { id: 3, name: "IT", parentId: null },
    ],
    employee_org_scope_grants: [],
    rars: [
      { id: 20, orgUnitId: 2, hiringManagerEmployeeId: 6, notes: "private notes" },
      { id: 21, orgUnitId: 3, hiringManagerEmployeeId: 11 },
      { id: 22, orgUnitId: 3, hiringManagerEmployeeId: 1 },
    ],
    rar_recruiters: [
      [20, 4],
      [20, 7],
      [20, 8],
      [20, 9],
      [20, 10],
      [21, 7],
    ].map(([rarId, employeeId]) => ({ rarId, employeeId })),
  };
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client = {
    async query(config: string | { text: string; rowMode?: string }, params: unknown[] = []) {
      const text = typeof config === "string" ? config : config.text;
      calls.push({ sql: text, params });
      if (/^select /i.test(text)) {
        const [projection, ...rest] = text.split(" from ");
        const from = rest.join(" from ");
        const table = from.match(/^"([^"]+)"/)?.[1];
        if (!table || !rows[table]) throw new Error(`Unexpected SELECT: ${text}`);
        const where = from.split(" where ").slice(1).join(" where ").split(" order by ")[0];
        const matches = where ? predicateFor(where, params, rows) : () => true;
        const columns = [...projection!.matchAll(/"[^"]+"\."([^"]+)"|"([^"]+)"/g)].map(
          (match) => match[1] ?? match[2]!
        );
        const data = rows[table]!.filter((row) => matches({ [table]: row }));
        return {
          rows: data.map((row) => columns.map((column) => row[column])),
          rowCount: data.length,
        };
      }
      if (!/^(?:begin isolation level repeatable read read only|commit|rollback)$/.test(text)) {
        throw new Error(`Unexpected options command: ${text}`);
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const database = drizzle(client as unknown as Pool, { schema });
  return { store: createOrganisationStore(database), calls, rows };
}

function optionsApp(
  store: ReturnType<typeof createOrganisationStore>,
  username: string,
  role: SecurityRole
) {
  const app = express();
  const authenticate: RequestHandler = (req, _res, next) => {
    req.user = { uid: username };
    next();
  };
  const authorize =
    (permission: Permission): RequestHandler =>
    (_req, res, next) => {
      if (!hasPermission(role, permission)) {
        res.sendStatus(403);
        return;
      }
      next();
    };
  app.use(
    "/api",
    organisationRoutes(
      store,
      authenticate,
      authorize,
      () => username,
      createDepartmentScopeReviewBinding(
        "fixture-signing-secret",
        () => username,
        async () => undefined
      )
    )
  );
  const errors: ErrorRequestHandler = (error, _req, res, _next) =>
    res.status(error.status ?? 500).json({ code: error.code });
  app.use(errors);
  return app;
}

describe("contextual organisation options", () => {
  it("enforces the mounted HTTP boundary using real store authority rather than a permissive options stub", async () => {
    const { store, calls } = fixture();
    const recruiter = optionsApp(store, "other", "recruiter");
    await request(recruiter).get("/api/organisation/options?employeeId=4").expect(403);
    expect(calls).toEqual([]);
    const result = await request(recruiter).get("/api/organisation/options?rarId=20").expect(200);
    expect(result.body.units.map((unit: { id: number }) => unit.id)).toEqual([2]);
    expect(result.body.employees.map((person: { id: number }) => person.id)).toEqual([4, 6, 7]);
    await request(recruiter).get("/api/organisation/options?rarId=21").expect(404);
    const manager = optionsApp(store, "chief", "manager");
    const employee = await request(manager)
      .get("/api/organisation/options?employeeId=3")
      .expect(200);
    expect(employee.body.units).toEqual([{ id: 2, name: "R&D", parentId: 1 }]);
    await request(manager).get("/api/organisation/options?employeeId=6").expect(404);
    // Route permission/session snapshots cannot override current DB authority.
    await request(optionsApp(store, "other", "manager"))
      .get("/api/organisation/options?employeeId=4")
      .expect(403);
  });
  it("preserves uncontextualised explicit grants, reporting owner choices and active eligibility", async () => {
    const { store, rows } = fixture();
    await expect(store.options("report")).rejects.toMatchObject({ status: 403 });
    expect(await store.options("chief")).toEqual({
      units: [],
      employees: [
        {
          id: 1,
          namecode: "chief",
          firstName: "Chief",
          lastName: "One",
          orgUnitId: 1,
          canRecruit: true,
          canReview: true,
        },
      ],
    });
    rows.employee_org_scope_grants!.push({
      employeeId: 1,
      orgUnitId: 3,
      includeDescendants: false,
    });
    const options = await store.options("chief");
    expect(options.units.map((unit) => unit.id)).toEqual([3]);
    expect(options.employees.map((person) => person.id)).toEqual([1, 4, 5, 7, 11]);
    expect(options.employees.find((person) => person.id === 4)).toMatchObject({
      canRecruit: true,
      canReview: false,
    });
    expect((await store.options("admin")).units.map((unit) => unit.id)).toEqual([1, 2, 3]);
  });

  it("adds only the current RAR department and active eligible bound owners for a named recruiter", async () => {
    const { store, calls } = fixture();
    const result = await store.options("other", { rarId: 20 });
    expect(result).toEqual({
      units: [{ id: 2, name: "R&D", parentId: 1 }],
      employees: [
        {
          id: 4,
          namecode: "other",
          firstName: "Other",
          lastName: "Four",
          orgUnitId: 3,
          canRecruit: true,
          canReview: false,
        },
        {
          id: 6,
          namecode: "hiring",
          firstName: "Hiring",
          lastName: "Six",
          orgUnitId: 2,
          canRecruit: true,
          canReview: true,
        },
        {
          id: 7,
          namecode: "co",
          firstName: "Co",
          lastName: "Seven",
          orgUnitId: 3,
          canRecruit: true,
          canReview: false,
        },
      ],
    });
    const context = calls.find((call) => /from "rars" where/.test(call.sql));
    expect(context?.sql).toMatch(
      /"rars"."id" = \$\d+.*"rars"."hiringManagerEmployeeId" in.*exists .*"rar_recruiters"/s
    );
    expect(context?.params).toEqual([20, 4, 4]);
    expect(context?.sql).not.toMatch(/notes|why|createdBy/);
    const owners = calls.find((call) => /select .*"firstName".*from "employees"/.test(call.sql));
    expect(owners?.sql).toMatch(
      /where .*"employees"."disabled" = \$\d+.*exists .*"rar_recruiters"/s
    );
    expect(owners?.params).toContain(20);
    expect(
      calls.filter((call) => call.sql === "begin isolation level repeatable read read only")
    ).toHaveLength(1);
    expect(await store.scope("other")).toEqual({
      actorEmployeeId: 4,
      baseRole: "recruiter",
      specialistAssignments: [],
      isAdministrator: false,
      employeeIds: [4],
      orgUnitIds: [],
    });
    expect((await store.options("other")).employees.map((person) => person.id)).toEqual([4]);
    expect((await store.options("other")).units).toEqual([]);
  });

  it("fails closed on real action, identity and direct-record scope denials without reading picker candidates", async () => {
    const { store, calls } = fixture();
    for (const [username, context, status] of [
      ["other", { employeeId: 4 }, 403],
      ["report", { rarId: 20 }, 403],
      ["chief", { employeeId: 6 }, 404],
      ["chief", { employeeId: 999 }, 404],
      ["other", { rarId: 21 }, 404],
      ["other", { rarId: 999 }, 404],
      ["admin", { rarId: 999 }, 404],
      ["disabled", { rarId: 20 }, 403],
      ["roleless", { employeeId: 9 }, 403],
      ["missing", { rarId: 20 }, 403],
    ] as const) {
      calls.length = 0;
      await expect(store.options(username, context)).rejects.toMatchObject({ status });
      expect(calls.at(-1)?.sql).toBe("rollback");
      expect(calls.some((call) => /select .*"firstName".*from "employees"/.test(call.sql))).toBe(
        false
      );
      for (const call of calls.filter((call) => /from "org_units"/.test(call.sql)))
        expect(call.sql).not.toMatch(/ where /);
    }
  });

  it("retains reporting and explicit-grant choices without promoting contextual departments to grants", async () => {
    const { store, rows } = fixture();
    expect((await store.options("chief", { rarId: 22 })).units.map((unit) => unit.id)).toEqual([3]);
    expect(
      (await store.options("chief", { rarId: 22 })).employees.map((person) => person.id)
    ).toEqual([1]);
    rows.employee_org_scope_grants!.push({
      employeeId: 1,
      orgUnitId: 3,
      includeDescendants: false,
    });
    expect((await store.options("chief", { employeeId: 3 })).units.map((unit) => unit.id)).toEqual([
      2, 3,
    ]);
    expect((await store.options("chief", { employeeId: 4 })).units.map((unit) => unit.id)).toEqual([
      3,
    ]);
    expect(
      (await store.options("chief", { employeeId: 3 })).employees.map((person) => person.id)
    ).toEqual([1, 4, 5, 7, 11]);
    expect((await store.scope("chief")).orgUnitIds).toEqual([3]);
    rows.employee_org_scope_grants = [];
    await expect(store.options("chief", { employeeId: 4 })).rejects.toMatchObject({ status: 404 });
    expect((await store.scope("chief")).orgUnitIds).toEqual([]);
  });

  it("requires active role-eligible current bindings and revokes contextual values on the next snapshot", async () => {
    const { store, rows } = fixture();
    rows.employees!.find((person) => person.id === 6)!.securityRole = "recruiter";
    expect(
      (await store.options("other", { rarId: 20 })).employees.map((person) => person.id)
    ).toEqual([4, 7]);
    rows.rars![0]!.hiringManagerEmployeeId = null;
    rows.employees!.find((person) => person.id === 7)!.disabled = true;
    expect(
      (await store.options("other", { rarId: 20 })).employees.map((person) => person.id)
    ).toEqual([4]);
    rows.rar_recruiters = rows.rar_recruiters!.filter(
      (binding) => binding.rarId !== 20 || binding.employeeId !== 4
    );
    await expect(store.options("other", { rarId: 20 })).rejects.toMatchObject({ status: 404 });
    rows.employees![0]!.securityRole = "recruiter";
    await expect(store.options("chief", { employeeId: 3 })).rejects.toMatchObject({ status: 403 });
  });

  it("rejects malformed runtime contexts instead of silently treating them as no context", async () => {
    const { store } = fixture();
    const invalid: unknown[] = [
      null,
      false,
      0,
      "",
      {},
      [],
      { employeeId: 3, rarId: 20 },
      { employeeId: 3, extra: true },
      { unknown: 3 },
      ...[
        0,
        -1,
        1.5,
        NaN,
        Infinity,
        4294967296,
        Number.MAX_SAFE_INTEGER + 1,
        "3",
        undefined,
      ].flatMap((value) => [{ employeeId: value }, { rarId: value }]),
    ];
    for (const context of invalid)
      await expect(
        store.options("chief", context as Parameters<typeof store.options>[1])
      ).rejects.toMatchObject({ status: 400, code: "invalid_organisation_input" });
  });

  it("adds only a reporting-visible employee's current department without granting its peers or department", async () => {
    const { store, calls } = fixture();
    const result = await store.options("chief", { employeeId: 3 });
    expect(result).toEqual({
      units: [{ id: 2, name: "R&D", parentId: 1 }],
      employees: [
        {
          id: 1,
          namecode: "chief",
          firstName: "Chief",
          lastName: "One",
          orgUnitId: 1,
          canRecruit: true,
          canReview: true,
        },
      ],
    });
    expect(calls.slice(0, 1).map((call) => call.sql)).toEqual([
      "begin isolation level repeatable read read only",
    ]);
    expect(calls.at(-1)?.sql).toBe("commit");
    expect(
      calls.filter((call) => call.sql === "begin isolation level repeatable read read only")
    ).toHaveLength(1);
    const context = calls.find(
      (call) => /from "employees" where/.test(call.sql) && call.params[0] === 3
    );
    expect(context?.sql).toMatch(/"employees"."id" = \$\d+.*"employees"."id" in/s);
    const owners = calls.find((call) => /select .*"firstName".*from "employees"/.test(call.sql));
    expect(owners?.sql).toMatch(
      /where .*"employees"."disabled" = \$\d+.*"employees"."securityRole" in.*"employees"."id" in/s
    );
    expect(owners?.sql).not.toMatch(/email|notes/);
    expect(await store.scope("chief")).toMatchObject({ employeeIds: [1, 2, 3], orgUnitIds: [] });
    expect((await store.options("chief")).units).toEqual([]);
  });
});
