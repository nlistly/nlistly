import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { createOrganisationStore, loadOrganisationScope } from "../organisation.js";
import * as schema from "../../schema.js";

function driverFixture() {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const rows: Record<string, Array<Record<string, unknown>>> = {
    employees: [
      {
        id: 9,
        namecode: "actor",
        securityRole: "admin",
        disabled: false,
        lineManagerId: null,
        orgUnitId: 1,
      },
    ],
    org_units: [{ id: 1, name: "SDG", parentId: null }],
    organisation_control: [{ id: 1, timeZone: "Australia/Adelaide", revision: 1 }],
    employee_org_scope_grants: [],
  };
  let onControlLock: (() => void) | undefined;
  const client = {
    async query(config: string | { text: string; rowMode?: string }, params: unknown[] = []) {
      const text = typeof config === "string" ? config : config.text;
      calls.push({ sql: text, params });
      if (/^select /i.test(text)) {
        const table = text.match(/ from "([^"]+)"/)?.[1];
        if (!table || !rows[table])
          throw new Error(`Unexpected SELECT in injected driver: ${text}`);
        if (table === "organisation_control" && /for update$/.test(text)) onControlLock?.();
        const columns = [
          ...text.split(" from ")[0]!.matchAll(/"(?:[^"]+)"\."([^"]+)"|"([^"]+)"/g),
        ].map((match) => match[1] ?? match[2]!);
        const data = rows[table]!.filter(
          (row) =>
            !/ where /.test(text) ||
            row[table === "employee_org_scope_grants" ? "employeeId" : "id"] === params[0]
        );
        return {
          rows: data.map((row) => columns.map((column) => row[column])),
          rowCount: data.length,
        };
      }
      if (!/^(?:begin|commit|rollback|insert into|update )/.test(text))
        throw new Error(`Unexpected command: ${text}`);
      return { rows: [{ id: 2 }], rowCount: 1 };
    },
  };
  return {
    calls,
    rows,
    database: drizzle(client as unknown as Pool, { schema }),
    afterControlWait: (action: () => void) => {
      onControlLock = action;
    },
  };
}

describe("organisation SQL/transaction contract", () => {
  it("uses explicit repeatable-read/read-only for snapshots without invalid combined snapshot syntax", async () => {
    const fixture = driverFixture();
    expect(await createOrganisationStore(fixture.database).scope("actor")).toMatchObject({
      actorEmployeeId: 9,
      isAdministrator: true,
    });
    expect(fixture.calls.slice(0, 1).map((call) => call.sql)).toEqual([
      "begin isolation level repeatable read read only",
    ]);
    expect(fixture.calls.at(-1)?.sql).toBe("commit");
    expect(fixture.calls.some((call) => /for update|consistent snapshot/.test(call.sql))).toBe(
      false
    );
  });

  it("returns the reviewed grants, hierarchy and revision inside one read-only snapshot", async () => {
    const fixture = driverFixture();
    fixture.rows.employee_org_scope_grants!.push({
      employeeId: 9,
      orgUnitId: 1,
      includeDescendants: true,
    });
    expect(await createOrganisationStore(fixture.database).scopeReview(9, "actor")).toEqual({
      employeeId: 9,
      grants: fixture.rows.employee_org_scope_grants,
      units: fixture.rows.org_units,
      authority: { actorEmployeeId: 9, revision: 1 },
    });
    const sql = fixture.calls.map((call) => call.sql);
    expect(sql.filter((statement) => /^(?:begin|commit|rollback)/.test(statement))).toEqual([
      "begin isolation level repeatable read read only",
      "commit",
    ]);
    expect(sql.at(-1)).toBe("commit");
    for (const table of ["employee_org_scope_grants", "org_units", "organisation_control"])
      expect(sql.slice(1, -1).some((statement) => statement.includes(`from "${table}"`))).toBe(
        true
      );
  });

  it("generates singleton-first then primary-key-ordered graph locks on writes", async () => {
    const fixture = driverFixture();
    await fixture.database.transaction((tx) => loadOrganisationScope(tx, "actor", { lock: true }), {
      isolationLevel: "read committed",
    });
    const locks = fixture.calls.filter((call) => /for update$/.test(call.sql));
    expect(locks[0]?.sql).toMatch(
      /from "organisation_control" where "organisation_control"."id" = \$\d+ for update$/
    );
    expect(locks[0]?.params).toEqual([1]);
    expect(locks[1]?.sql).toMatch(/from "employees" order by "employees"."id" asc for update$/);
  });

  it("rechecks a revoked administrator after the singleton wait and rolls back without a data write", async () => {
    const fixture = driverFixture();
    fixture.afterControlWait(() => {
      fixture.rows.employees![0]!.securityRole = "manager";
    });
    await expect(
      createOrganisationStore(fixture.database).replaceGrants(10, [], "actor", [], {
        actorEmployeeId: 9,
        revision: 1,
      })
    ).rejects.toMatchObject({ status: 403 });
    expect(fixture.calls.slice(0, 1).map((call) => call.sql)).toEqual([
      "begin isolation level read committed read write",
    ]);
    expect(fixture.calls.at(-1)?.sql).toBe("rollback");
    expect(
      fixture.calls.some((call) => /^(?:insert into|update |delete from)/.test(call.sql))
    ).toBe(false);
  });
});
