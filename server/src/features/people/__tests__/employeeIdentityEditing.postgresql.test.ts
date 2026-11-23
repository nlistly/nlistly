import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { EmployeeInput } from "@nlistly/shared";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createEmployeeStore } from "../../../db/people/employees.js";

vi.mock("../../../db/index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
const input: EmployeeInput = {
  firstName: "Edited",
  lastName: "Employee",
  orgUnitId: 1,
  namecode: "subject",
  email: "subject@example.test",
  teamId: null,
  roleId: null,
  locationId: null,
};
describe.skipIf(!url)("employee identity editing on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let store: ReturnType<typeof createEmployeeStore>;
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    store = createEmployeeStore(f.database);
    await f.pool.query(
      "INSERT INTO employees (id, \"orgUnitId\", \"firstName\", \"lastName\", namecode, email, \"securityRole\") VALUES (41, 1, 'Manager', 'Actor', 'manager', 'manager@example.test', 'manager'), (42, 1, 'Admin', 'Actor', 'admin', 'admin@example.test', 'admin'), (7, 1, 'Original', 'Employee', 'subject', 'subject@example.test', 'user')"
    );
    await f.pool.query(
      'INSERT INTO employee_org_scope_grants ("employeeId", "orgUnitId", "includeDescendants") VALUES (41, 1, true)'
    );
  }, 120000);
  afterAll(async () => {
    await f?.cleanup();
  });
  const snapshot = async () => {
    const results = [];
    for (const table of [
      "employees",
      "employee_team_history",
      "employee_role_history",
      "capability_assignment_exceptions",
      "audit_events",
    ]) {
      const { rows: rows } = await f.pool.query(`SELECT * FROM ${table} ORDER BY id`);
      results.push(rows);
    }
    return results;
  };
  it.each([
    { namecode: "other" },
    { namecode: null },
    { email: "other@example.test" },
    { email: null },
  ])("rejects manager identity delta %j with complete persisted rollback", async (change) => {
    const before = await snapshot();
    await expect(store.update(7, { ...input, ...change }, "manager")).rejects.toMatchObject({
      status: 403,
      code: "employee_identity_edit_denied",
    });
    expect(await snapshot()).toEqual(before);
  });
  it("persists manager ordinary edits and preserves omitted email", async () => {
    const { email: _email, ...withoutEmail } = input;
    await expect(store.update(7, withoutEmail, "manager")).resolves.toMatchObject({
      firstName: "Edited",
      email: input.email,
    });
    const { rows: rows } = await f.pool.query(
      'SELECT "firstName", namecode, email FROM employees WHERE id = 7'
    );
    expect(rows).toEqual([{ firstName: "Edited", namecode: input.namecode, email: input.email }]);
  });
  it("persists administrator identity changes and clearing with atomic audit", async () => {
    await expect(
      store.update(7, { ...input, namecode: "renamed", email: "renamed@example.test" }, "admin")
    ).resolves.toMatchObject({ namecode: "renamed", email: "renamed@example.test" });
    await expect(
      store.update(7, { ...input, namecode: null, email: null }, "admin")
    ).resolves.toMatchObject({ namecode: null, email: null });
    const { rows: rows } = await f.pool.query("SELECT namecode, email FROM employees WHERE id = 7");
    expect(rows).toEqual([{ namecode: null, email: null }]);
    const { rows: audits } = await f.pool.query(
      'SELECT "changedByEmployeeId" FROM audit_events WHERE "entityType" = \'employee\' AND "entityId" = 7 AND action = \'updated\' ORDER BY id'
    );
    expect(audits).toEqual([
      { changedByEmployeeId: 41 },
      { changedByEmployeeId: 42 },
      { changedByEmployeeId: 42 },
    ]);
  });
  it("rechecks a demoted administrator after an actual authority-lock wait", async () => {
    await f.pool.query(
      'INSERT INTO employee_org_scope_grants ("employeeId", "orgUnitId", "includeDescendants") VALUES (42, 1, true)'
    );
    const before = await snapshot();
    const revoker = await f.pool.connect();
    let pending: Promise<unknown> | undefined;
    try {
      await revoker.query("BEGIN");
      await revoker.query("SELECT id FROM organisation_control WHERE id = 1 FOR UPDATE");
      await revoker.query("UPDATE employees SET \"securityRole\" = 'manager' WHERE id = 42");
      pending = store.update(7, input, "admin");
      const outcome = pending.then(
        (value) => ({ value }),
        (error) => ({ error })
      );
      let waiting = false;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && !waiting) {
        const { rows: rows } = await f.pool.query<import("pg").QueryResultRow>(
          "SELECT 1 FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name = 'organisation_control'",
          [f.schemaName]
        );
        waiting = rows.length > 0;
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(waiting).toBe(true);
      await revoker.query("COMMIT");
      expect(await outcome).toMatchObject({
        error: { status: 403, code: "employee_identity_edit_denied" },
      });
      const after = await snapshot();
      const expected = structuredClone(before);
      (expected[0] as Array<{ id: number; securityRole: string }>).find(
        (row) => row.id === 42
      )!.securityRole = "manager";
      expect(after).toEqual(expected);
      await f.pool.query("UPDATE employees SET \"securityRole\" = 'admin' WHERE id = 42");
    } finally {
      await revoker.query("ROLLBACK");
      revoker.release();
      await pending?.catch(() => undefined);
    }
  }, 10000);
  it.each(["manager", "admin"])("retains %s creation identity fields", async (actor) => {
    await expect(
      store.create(
        { ...input, namecode: `created-${actor}`, email: `created-${actor}@example.test` },
        actor
      )
    ).resolves.toMatchObject({
      namecode: `created-${actor}`,
      email: `created-${actor}@example.test`,
    });
    const { rows: rows } = await f.pool.query(
      "SELECT namecode, email FROM employees WHERE namecode = $1",
      [`created-${actor}`]
    );
    expect(rows).toEqual([
      { namecode: `created-${actor}`, email: `created-${actor}@example.test` },
    ]);
  });
});
