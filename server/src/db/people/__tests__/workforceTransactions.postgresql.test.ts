import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { QueryResultRow as RowDataPacket } from "pg";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createCapabilityAppointmentStore } from "../../capability/capabilityAppointments.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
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
      // The public access writer supplies a checked base-role snapshot. Without one,
      // the direct store call may first wait on the roster mutex for a possible restore.
      const priorRole =
        kind === "admin revocation" ? "admin" : kind === "actor demotion" ? "manager" : "user";
      // The demoted manager already has an ordinary grant. Review it without changing it
      // so the test still exercises post-wait authority rather than review validation.
      const scope =
        kind === "actor demotion"
          ? await createOrganisationStore(f.database).scopeReview(actorId, "assurance-admin")
          : undefined;
      const grants = scope?.grants.map(({ orgUnitId, includeDescendants }) => ({
        orgUnitId,
        includeDescendants,
      }));
      const changing = changes.setSecurityRole(
        actorId,
        nextRole,
        kind === "admin revocation" ? "assurance-custodian" : "assurance-admin",
        {
          expected: { securityRole: priorRole, specialistAssignments: [] },
          ...(scope && grants
            ? {
                departmentScopes: {
                  review: { ...scope.authority, binding: "a".repeat(43) },
                  expected: grants,
                  selected: grants,
                },
              }
            : {}),
        }
      );
      await Promise.race([gate.holding, changing]);
      const store = createEmployeeStore(f.database);
      const mutation =
        kind === "admin revocation"
          ? store.setSecurityRole(ids.user, "admin", "assurance-admin", {
              expected: { securityRole: "user", specialistAssignments: [] },
            })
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

  it("changes a discipline lead with employee access and rejects a stale incumbent", async () => {
    const store = createEmployeeStore(f.database);
    const [subject] = await f.database
      .insert(s.employees)
      .values({
        namecode: "assurance-discipline-target",
        firstName: "Discipline",
        lastName: "Target",
        securityRole: "user",
      })
      .returning();
    const [discipline] = await f.database
      .insert(s.disciplines)
      .values({ name: "Employee access appointment", leadEmployeeId: ids.manager })
      .returning();
    const loadLead = async () =>
      (await store.listDisciplineLeadOptions()).find((row) => row.disciplineId === discipline.id);
    const update = {
      expected: { securityRole: "user" as const, specialistAssignments: [] },
      specialistAssignments: [
        { role: "graduate" as const, scope: "organisation" as const, departmentIds: [] },
      ],
      disciplineLead: {
        expected: [{ disciplineId: discipline.id, leadEmployeeId: ids.manager }],
        selected: [discipline.id],
      },
    };
    const count = (await audits()).length;
    await expect(
      store.setSecurityRole(subject.id, "user", "assurance-admin", update)
    ).resolves.toMatchObject({ specialistAssignments: update.specialistAssignments });
    expect(await loadLead()).toMatchObject({ leadEmployeeId: subject.id });
    expect((await audits()).slice(count).map(({ action }) => action)).toEqual([
      "discipline_lead_changed",
      "security_role_changed",
    ]);

    const beforeStale = await audits();
    await expect(
      store.setSecurityRole(subject.id, "manager", "assurance-admin", {
        ...update,
        expected: { ...update.expected, specialistAssignments: update.specialistAssignments },
      })
    ).rejects.toMatchObject({ status: 409, code: "discipline_lead_conflict" });
    expect(await employee(subject.id)).toMatchObject({ securityRole: "user" });
    expect(await audits()).toEqual(beforeStale);
  });

  it("atomically compares and writes base, specialist, appointment and ordinary grants", async () => {
    const store = createEmployeeStore(f.database);
    const organisation = createOrganisationStore(f.database);
    const [subject] = await f.database
      .insert(s.employees)
      .values({
        namecode: "assurance-department-target",
        firstName: "Department",
        lastName: "Target",
        securityRole: "user",
      })
      .returning();
    const [child] = await f.database
      .insert(s.orgUnits)
      .values({
        name: "Access scope child",
        parentId: 1,
      })
      .returning();
    const [discipline] = await f.database
      .insert(s.disciplines)
      .values({
        name: "Combined access appointment",
        leadEmployeeId: ids.manager,
      })
      .returning();
    const root = { orgUnitId: 1, includeDescendants: true };
    const leaf = { orgUnitId: child.id, includeDescendants: false };
    const actor = "assurance-admin";
    const id = subject.id;
    const grants = () => organisation.grants(id, actor);
    const revision = async () =>
      (await f.database.select().from(s.organisationControl))[0].revision;
    const loadLead = async () =>
      (await store.listDisciplineLeadOptions()).find(
        (option) => option.disciplineId === discipline.id
      )?.leadEmployeeId;
    const initialRevision = await revision();
    const initialAudits = await audits();

    const review = {
      actorEmployeeId: ids.admin,
      revision: initialRevision,
      binding: "a".repeat(43),
    };
    const command = {
      expected: { securityRole: "user" as const, specialistAssignments: [] },
      specialistAssignments: [
        { role: "recruiter" as const, scope: "departments" as const, departmentIds: [child.id] },
      ],
      disciplineLead: {
        expected: [{ disciplineId: discipline.id, leadEmployeeId: ids.manager }],
        selected: [discipline.id],
      },
      departmentScopes: { expected: [], selected: [leaf, root], review },
    };
    await expect(
      store.setSecurityRole(id, "manager", "assurance-manager", command)
    ).rejects.toMatchObject({ status: 403 });
    await expect(store.setSecurityRole(ids.admin, "manager", actor, command)).rejects.toMatchObject(
      { status: 403 }
    );
    await expect(
      store.setSecurityRole(id, "manager", actor, {
        ...command,
        departmentScopes: { expected: [root], selected: [leaf], review },
      })
    ).rejects.toMatchObject({ status: 409, code: "org_scopes_conflict" });
    expect(await employee(id)).toEqual(subject);
    expect(await loadLead()).toBe(ids.manager);
    expect(await grants()).toEqual({ employeeId: id, grants: [] });
    expect(await revision()).toBe(initialRevision);
    expect(await audits()).toEqual(initialAudits);

    await f.pool.query(
      "CREATE FUNCTION workforce_scope_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.action = 'org_scopes_replaced' THEN RAISE EXCEPTION USING MESSAGE='Synthetic scope audit failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER workforce_scope_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION workforce_scope_audit_fail_function()"
    );
    try {
      await expect(store.setSecurityRole(id, "manager", actor, command)).rejects.toThrow();
      expect(await employee(id)).toEqual(subject);
      expect(await loadLead()).toBe(ids.manager);
      expect(await grants()).toEqual({ employeeId: id, grants: [] });
      expect(await revision()).toBe(initialRevision);
      expect(await audits()).toEqual(initialAudits);
    } finally {
      await f.pool.query(
        "DROP TRIGGER workforce_scope_audit_fail ON audit_events; DROP FUNCTION workforce_scope_audit_fail_function()"
      );
    }

    const response = {
      employeeId: id,
      grants: [root, leaf].map((grant) => ({ employeeId: id, ...grant })),
    };
    await expect(store.setSecurityRole(id, "manager", actor, command)).resolves.toMatchObject({
      securityRole: "manager",
      specialistAssignments: command.specialistAssignments,
    });
    expect(await loadLead()).toBe(id);
    expect(await grants()).toEqual(response);
    expect(await revision()).toBe(initialRevision + 1);
    const combinedAudits = (await audits()).slice(initialAudits.length);
    expect(combinedAudits.map(({ action }) => action)).toEqual([
      "discipline_lead_changed",
      "security_role_changed",
      "org_scopes_replaced",
    ]);
    expect(combinedAudits[2]).toMatchObject({
      entityType: "employee",
      entityId: id,
      changedBy: actor,
      changedByEmployeeId: ids.admin,
      details: { before: [], after: response.grants },
    });

    const expected = {
      securityRole: "manager" as const,
      specialistAssignments: command.specialistAssignments,
    };
    await expect(organisation.replaceGrants(id, [], actor, [], review)).rejects.toMatchObject({
      status: 409,
      code: "org_scopes_conflict",
    });
    const tuples = () =>
      f.pool
        .query(
          'SELECT ctid::text, xmin::text FROM employee_org_scope_grants WHERE "employeeId"=$1 ORDER BY "orgUnitId"',
          [id]
        )
        .then(({ rows }) => rows);
    const unchanged = await tuples();
    await store.setSecurityRole(id, "manager", actor, {
      expected,
      departmentScopes: {
        expected: [leaf, root],
        selected: [root, leaf],
        review: { ...review, revision: initialRevision + 1 },
      },
    });
    expect(await tuples()).toEqual(unchanged);
    expect(await revision()).toBe(initialRevision + 1);
    expect((await audits()).slice(initialAudits.length)).toEqual(combinedAudits);

    await store.setSecurityRole(id, null, actor, { expected });
    expect(await grants()).toEqual(response);
    await expect(organisation.scope(subject.namecode!)).rejects.toMatchObject({ status: 403 });
    await f.database.update(s.employees).set({ disabled: true }).where(eq(s.employees.id, id));
    const beforeRevoke = (await audits()).length;
    await store.setSecurityRole(id, null, actor, {
      expected: { securityRole: null, specialistAssignments: [] },
      departmentScopes: {
        expected: [root, leaf],
        selected: [],
        review: { ...review, revision: initialRevision + 1 },
      },
    });
    expect(await grants()).toEqual({ employeeId: id, grants: [] });
    expect(await revision()).toBe(initialRevision + 2);
    expect((await audits()).slice(beforeRevoke)).toEqual([
      expect.objectContaining({
        action: "org_scopes_replaced",
        details: { before: response.grants, after: [] },
      }),
    ]);
  });

  it("queues employee-scoped CAS at the roster mutex before any authority/employee lock", async () => {
    let announce!: (pid: number) => void;
    let release!: () => void;
    const locked = new Promise<number>((resolve) => {
      announce = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    type Database = typeof f.database;
    const gatedDatabase = new Proxy(f.database, {
      get(target, key) {
        if (key === "transaction") {
          return (
            callback: Parameters<Database["transaction"]>[0],
            options?: Parameters<Database["transaction"]>[1]
          ) =>
            target.transaction(async (tx) => {
              const wrapped = new Proxy(tx, {
                get(inner, property) {
                  if (property === "execute")
                    return async (query: Parameters<typeof tx.execute>[0]) => {
                      const result = await inner.execute(query);
                      const pid = await inner.execute<{ pid: number }>(
                        sql`select pg_backend_pid() as pid`
                      );
                      announce(pid.rows[0]!.pid);
                      await gate;
                      return result;
                    };
                  const value: unknown = Reflect.get(inner, property);
                  return typeof value === "function" ? value.bind(inner) : value;
                },
              });
              return callback(wrapped);
            }, options);
        }
        const value: unknown = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const roster = createCapabilityAppointmentStore(f.database);
    await roster.replaceMobilityCoordinators([], "assurance-admin");
    const replacement = createCapabilityAppointmentStore(gatedDatabase).replaceMobilityCoordinators(
      [{ employeeId: ids.user, departmentIds: [1] }],
      "assurance-custodian"
    );
    let membership: Promise<unknown> | undefined;
    try {
      const pid = await Promise.race([
        locked,
        replacement.then(() => {
          throw new Error("Trusted replacement did not take the roster mutex");
        }),
      ]);
      membership = createEmployeeStore(f.database)
        .setSecurityRole(ids.user, "manager", "assurance-admin", {
          expected: { securityRole: "user", specialistAssignments: [] },
          mobilityCoordinator: { expected: [], selected: [1] },
        })
        .then(
          (value) => ({ value }),
          (error: unknown) => ({ error })
        );
      let waiter: { holds_authority: boolean } | undefined;
      for (let attempt = 0; attempt < 100 && !waiter; attempt++) {
        const { rows } = await f.pool.query<{ holds_authority: boolean }>(
          `
          SELECT EXISTS (
            SELECT 1 FROM pg_locks l WHERE l.pid = w.pid AND l.granted
              AND l.relation IN ('employees'::regclass, 'organisation_control'::regclass)
          ) AS holds_authority
          FROM pg_stat_activity w
          JOIN pg_locks m ON m.pid = w.pid AND m.locktype = 'advisory' AND NOT m.granted
            AND m.classid = 730031 AND m.objid = 2 AND m.objsubid = 2
          WHERE w.datname = $1 AND $2::integer = ANY(pg_blocking_pids(w.pid))
        `,
          [f.schemaName, pid]
        );
        waiter = rows[0];
        if (!waiter) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(waiter).toEqual({ holds_authority: false });
    } finally {
      release();
      await replacement;
      await membership;
    }
    expect(await membership).toMatchObject({
      error: { status: 409, code: "mobility_coordinator_conflict" },
    });
    expect(await employee(ids.user)).toMatchObject({ securityRole: "user" });
    expect(await f.database.select().from(s.capabilityMobilityCoordinators)).toMatchObject([
      { employeeId: ids.user, createdByEmployeeId: ids.custodian },
    ]);
  }, 10000);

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
