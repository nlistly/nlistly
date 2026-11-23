import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { QueryResultRow as RowDataPacket } from "pg";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createEmployeeStore } from "../employees.js";
import * as s from "../../schema.js";
vi.mock("../../index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!url)("workforce transactional assurance on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let ids: { admin: number; manager: number; user: number; custodian: number };
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    const add = async (namecode: string, securityRole: "admin" | "manager" | "user") =>
      Number(
        (
          await f.database
            .insert(s.employees)
            .values({ namecode, securityRole, firstName: "Synthetic", lastName: namecode })
            .returning()
        )[0].id
      );
    ids = {
      admin: await add("assurance-admin", "admin"),
      manager: await add("assurance-manager", "manager"),
      user: await add("assurance-user", "user"),
      custodian: await add("assurance-custodian", "admin"),
    };
    // This fixture tests role ceilings, not absent operational authority.
    await f.database
      .insert(s.employeeOrgScopeGrants)
      .values({ employeeId: ids.manager, orgUnitId: 1, includeDescendants: true })
      .returning();
  }, 120000);
  afterAll(async () => f?.cleanup());
  beforeEach(async () => {
    for (const [id, securityRole] of [
      [ids.admin, "admin"],
      [ids.manager, "manager"],
      [ids.user, "user"],
      [ids.custodian, "admin"],
    ] as const) {
      await f.database
        .update(s.employees)
        .set({ securityRole, disabled: false })
        .where(eq(s.employees.id, id));
    }
  });
  const employee = async (id: number) =>
    (await f.database.select().from(s.employees).where(eq(s.employees.id, id)))[0]!;
  const audits = () => f.database.select().from(s.auditEvents);

  function gatedCommit() {
    let reached!: () => void, release!: () => void;
    const holding = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    type Database = typeof f.database;
    const database = new Proxy(f.database, {
      get(target, key) {
        if (key === "transaction")
          return (
            callback: Parameters<Database["transaction"]>[0],
            options?: Parameters<Database["transaction"]>[1]
          ) =>
            target.transaction(async (tx) => {
              const result = await callback(tx);
              reached();
              await gate;
              return result;
            }, options);
        const value: unknown = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return { database, holding, release };
  }

  async function waitForEmployeeWaiter() {
    for (let attempt = 0; attempt < 100; attempt++) {
      const { rows: rows } = await f.pool.query<RowDataPacket>(
        "SELECT 1 FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name ='organisation_control' LIMIT 1",
        [f.schemaName]
      );
      if (rows.length) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("No actual owned-schema organisation-authority lock waiter observed");
  }

  it.each(["target promotion", "actor demotion", "admin revocation"] as const)(
    "rechecks authority after a real PostgreSQL wait: %s",
    async (kind) => {
      const gate = gatedCommit();
      const changes = createEmployeeStore(gate.database);
      const actorId =
        kind === "target promotion"
          ? ids.user
          : kind === "actor demotion"
            ? ids.manager
            : ids.admin;
      const nextRole = kind === "target promotion" ? "recruiter" : "user";
      const changing = changes.setSecurityRole(
        actorId,
        nextRole,
        kind === "admin revocation" ? "assurance-custodian" : "assurance-admin"
      );
      await Promise.race([gate.holding, changing]);
      const store = createEmployeeStore(f.database);
      const mutation =
        kind === "admin revocation"
          ? store.setSecurityRole(ids.user, "admin", "assurance-admin")
          : store.setDisabled(ids.user, true, "assurance-manager");
      const result = mutation.then(
        (value) => ({ value, error: undefined }),
        (error) => ({ value: undefined, error: error as { status: number } })
      );
      try {
        await waitForEmployeeWaiter();
      } finally {
        gate.release();
      }
      await changing;
      expect((await employee(actorId)).securityRole).toBe(nextRole);
      expect((await result).error).toMatchObject({ status: 403 });
      expect(await employee(ids.user)).toMatchObject({
        securityRole: kind === "target promotion" ? "recruiter" : "user",
        disabled: false,
      });
    }
  );

  it("commits authorized toggles and role changes with exactly one audit each", async () => {
    const store = createEmployeeStore(f.database),
      before = (await audits()).length;
    expect(await store.setDisabled(ids.user, true, "assurance-manager")).toMatchObject({
      disabled: true,
    });
    expect(await store.setDisabled(ids.user, false, "assurance-admin")).toMatchObject({
      disabled: false,
    });
    expect(await store.setSecurityRole(ids.user, "manager", "assurance-admin")).toMatchObject({
      securityRole: "manager",
    });
    expect((await audits()).slice(before).map((row) => row.action)).toEqual([
      "disabled",
      "enabled",
      "security_role_changed",
    ]);
  });

  it("does not trust disabled, missing or collation-only actor identities", async () => {
    const store = createEmployeeStore(f.database),
      before = await employee(ids.user),
      beforeAudits = await audits();
    for (const actor of ["missing-actor", "assurance-admín"]) {
      await expect(store.setSecurityRole(ids.user, "admin", actor)).rejects.toMatchObject({
        status: 403,
      });
      await expect(store.setDisabled(ids.user, true, actor)).rejects.toMatchObject({ status: 403 });
    }
    await f.database
      .update(s.employees)
      .set({ disabled: true })
      .where(eq(s.employees.id, ids.admin));
    await expect(store.setSecurityRole(ids.user, "admin", "assurance-admin")).rejects.toMatchObject(
      { status: 403 }
    );
    await expect(store.setDisabled(ids.user, true, "assurance-admin")).rejects.toMatchObject({
      status: 403,
    });
    expect(await employee(ids.user)).toEqual(before);
    expect(await audits()).toEqual(beforeAudits);
  });

  it("lets managers toggle roleless employees and administrators toggle privileged employees, never themselves", async () => {
    const store = createEmployeeStore(f.database);
    await f.database
      .update(s.employees)
      .set({ securityRole: null })
      .where(eq(s.employees.id, ids.user));
    expect(await store.setDisabled(ids.user, true, "assurance-manager")).toMatchObject({
      disabled: true,
      securityRole: null,
    });
    expect(await store.setDisabled(ids.manager, true, "assurance-admin")).toMatchObject({
      disabled: true,
    });
    for (const disabled of [true, false])
      await expect(store.setDisabled(ids.admin, disabled, "assurance-admin")).rejects.toMatchObject(
        { status: 403 }
      );
    await expect(store.setDisabled(ids.admin, false, "assurance-manager")).rejects.toMatchObject({
      status: 403,
    });
    await expect(store.setDisabled(2147483647, true, "assurance-admin")).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      store.setSecurityRole(2147483647, "user", "assurance-admin")
    ).rejects.toMatchObject({ status: 404 });
  });

  it("refuses self toggles, unprivileged actors and manager edits of privileged targets", async () => {
    const store = createEmployeeStore(f.database),
      beforeAudits = await audits();
    for (const [target, actor] of [
      [ids.manager, "assurance-manager"],
      [ids.admin, "assurance-manager"],
      [ids.user, "assurance-user"],
      [ids.manager, "assurance-user"],
    ] as const) {
      const before = await employee(target);
      await expect(store.setDisabled(target, true, actor)).rejects.toMatchObject({ status: 403 });
      expect(await employee(target)).toEqual(before);
    }
    expect(await audits()).toEqual(beforeAudits);
  });

  it("rolls back a disabled-state toggle if its audit fails", async () => {
    const before = await employee(ids.user),
      beforeAudits = await audits();
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION workforce_disabled_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic toggle audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER workforce_disabled_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION workforce_disabled_audit_fail_function()"
    );
    try {
      await expect(
        createEmployeeStore(f.database).setDisabled(ids.user, true, "assurance-manager")
      ).rejects.toThrow();
      expect(await employee(ids.user)).toEqual(before);
      expect(await audits()).toEqual(beforeAudits);
    } finally {
      await f.pool.query("DROP TRIGGER workforce_disabled_audit_fail ON audit_events");
    }
  });

  it("requires the current administrator before granting or revoking security roles", async () => {
    const before = await employee(ids.user),
      beforeAudits = await audits();
    await expect(
      createEmployeeStore(f.database).setSecurityRole(ids.user, "admin", "assurance-manager")
    ).rejects.toMatchObject({ status: 403 });
    expect(await employee(ids.user)).toEqual(before);
    expect(await audits()).toEqual(beforeAudits);
  });

  it("rolls back both grants and revocations if the role audit fails", async () => {
    const store = createEmployeeStore(f.database);
    for (const beforeRole of ["user", "recruiter"] as const) {
      await f.database
        .update(s.employees)
        .set({ securityRole: beforeRole })
        .where(eq(s.employees.id, ids.user));
      const before = await employee(ids.user),
        beforeAudits = await audits();
      await f.pool.query(
        "CREATE OR REPLACE FUNCTION workforce_role_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.action = 'security_role_changed' THEN RAISE EXCEPTION USING MESSAGE='Synthetic role audit failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER workforce_role_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION workforce_role_audit_fail_function()"
      );
      try {
        await expect(
          store.setSecurityRole(
            ids.user,
            beforeRole === "user" ? "recruiter" : null,
            "assurance-admin"
          )
        ).rejects.toThrow();
        expect(await employee(ids.user)).toEqual(before);
        expect(await audits()).toEqual(beforeAudits);
      } finally {
        await f.pool.query("DROP TRIGGER workforce_role_audit_fail ON audit_events");
      }
    }
  });
});
