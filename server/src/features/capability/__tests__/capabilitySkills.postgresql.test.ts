import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createCapabilitySkillsStore } from "../../../db/capability/capabilitySkills.js";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
import { createCapabilityPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import request from "supertest";
import { createApp } from "../../../http/app.js";
import { createEmployeeStore } from "../../../db/people/employees.js";
import { createOrganisationStore } from "../../../db/organisation/organisation.js";
import { createCapabilityAppointmentStore } from "../../../db/capability/capabilityAppointments.js";
import { readDatabaseSnapshot } from "../../../db/readSnapshot.js";
import { postgresSnapshotRows } from "../../../__tests__/fixtures/postgresFixture.js";
import type { Pool } from "pg";
import { capabilitySkillCategories, capabilitySkillItems, employees } from "../../../db/schema.js";

const url = process.env.POSTGRES_TEST_DATABASE_URL;
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function fixture() {
  const f = await createCapabilityPostgresFixture(url!);
  cleanups.push(f.cleanup);
  await f.database.insert(employees).values([
    {
      id: 1,
      firstName: "Synthetic",
      lastName: "Subject",
      namecode: "subject",
      securityRole: "user",
      orgUnitId: 1,
    },
    {
      id: 2,
      firstName: "Synthetic",
      lastName: "Parent",
      namecode: "parent",
      securityRole: "user",
      orgUnitId: 1,
    },
    {
      id: 3,
      firstName: "Synthetic",
      lastName: "Ancestor",
      namecode: "ancestor",
      securityRole: "recruiter",
      orgUnitId: 1,
    },
    {
      id: 4,
      firstName: "Synthetic",
      lastName: "Admin",
      namecode: "admin",
      securityRole: "admin",
      orgUnitId: 1,
    },
    {
      id: 5,
      firstName: "Synthetic",
      lastName: "Unrelated",
      namecode: "unrelated",
      securityRole: "manager",
      orgUnitId: 1,
    },
    {
      id: 6,
      firstName: "Synthetic",
      lastName: "Disabled",
      namecode: "disabled",
      securityRole: "user",
      disabled: true,
      orgUnitId: 1,
    },
    {
      id: 7,
      firstName: "Synthetic",
      lastName: "Roleless",
      namecode: "roleless",
      securityRole: null,
      orgUnitId: 1,
    },
    {
      id: 8,
      firstName: "Synthetic",
      lastName: "Descendant",
      namecode: "descendant",
      securityRole: "user",
      orgUnitId: 1,
    },
    {
      id: 9,
      firstName: "Synthetic",
      lastName: "Café",
      namecode: "café",
      securityRole: "user",
      orgUnitId: 1,
    },
  ]);
  await f.pool.query('UPDATE employees SET "lineManagerId"=2 WHERE id=1');
  await f.pool.query('UPDATE employees SET "lineManagerId"=3 WHERE id=2');
  await f.pool.query('UPDATE employees SET "lineManagerId"=3 WHERE id IN (6,7)');
  await f.pool.query('UPDATE employees SET "lineManagerId"=6 WHERE id=8');
  const [category] = await f.database
    .insert(capabilitySkillCategories)
    .values({ name: "Programming languages", createdByEmployeeId: 4 })
    .returning();
  const [item] = await f.database
    .insert(capabilitySkillItems)
    .values({
      categoryId: category!.id,
      name: "C++",
      description: "Plain catalogue description",
      createdByEmployeeId: 4,
    })
    .returning();
  async function agent(username: string, database = f.database) {
    const app = createApp({
      organisationStore: createOrganisationStore(database),
      employeeStore: createEmployeeStore(database),
      capabilityAppointmentStore: createCapabilityAppointmentStore(database),
      capabilitySkillsStore: createCapabilitySkillsStore(database),
      databaseCheck: async () => true,
      authenticate: (req, _res, next) =>
        req.logIn({ uid: username, authorizedByGroupSearch: true }, (error) =>
          next(error ?? undefined)
        ),
    });
    const client = request.agent(app);
    await client.post("/api/auth/login").send({ username, password: "fixture" }).expect(200);
    return client;
  }
  return {
    ...f,
    store: createCapabilitySkillsStore(f.database),
    category: category!,
    item: item!,
    agent,
  };
}

async function waitForLock(pool: Pool, blocker: number, relation: string, count = 1) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const result = await pool.query<{ pid: number }>(
      "WITH RECURSIVE chain(pid) AS (SELECT $1::integer UNION SELECT waiting.pid FROM pg_stat_activity waiting JOIN chain parent ON parent.pid=ANY(pg_blocking_pids(waiting.pid)) WHERE waiting.datname=current_database()) SELECT waiting.pid FROM pg_stat_activity waiting JOIN chain USING(pid) WHERE waiting.pid<>$1 AND waiting.datname=current_database() AND waiting.wait_event_type='Lock' AND waiting.query LIKE $2",
      [blocker, `%from "${relation}"%for update%`]
    );
    if (result.rows.length >= count) return result.rows.map((row) => row.pid);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Expected owned-database lock waiter was not observed");
}
async function snapshot(pool: Pool) {
  const result: Record<string, Record<string, unknown>[]> = {};
  for (const table of [
    "employees",
    "capability_skill_categories",
    "capability_skill_items",
    "capability_employee_skills",
    "capability_skill_requests",
    "audit_events",
  ])
    result[table] = postgresSnapshotRows(await pool.query(`SELECT * FROM "${table}" ORDER BY id`));
  return result;
}

describe.skipIf(!url)("Capability skills on owned PostgreSQL 18", () => {
  it("uses the same C++ catalogue ID for different employees' explicit relationships without implicit moves", async () => {
    const f = await fixture();
    const skilled = await f.store.addItem(f.item.id, { relationship: "skill" }, "SuBjEcT");
    const interested = await f.store.addItem(f.item.id, { relationship: "interest" }, "parent");
    expect(skilled.entries).toEqual([
      {
        id: expect.any(Number),
        itemId: f.item.id,
        relationship: "skill",
        addedAt: expect.any(String),
      },
    ]);
    expect(interested.entries).toEqual([
      {
        id: expect.any(Number),
        itemId: f.item.id,
        relationship: "interest",
        addedAt: expect.any(String),
      },
    ]);
    expect(await f.store.addItem(f.item.id, { relationship: "skill" }, "subject")).toEqual(skilled);
    const before = await snapshot(f.pool);
    await expect(
      f.store.addItem(f.item.id, { relationship: "interest" }, "subject")
    ).rejects.toMatchObject({ status: 409, code: "skill_relationship_conflict" });
    expect(await snapshot(f.pool)).toEqual(before);
    expect(await f.store.profile(1, "subject")).toEqual(skilled);
    expect(await f.store.profile(2, "parent")).toEqual(interested);
    expect(
      (
        await f.pool.query(
          'SELECT "employeeId","itemId" FROM capability_employee_skills ORDER BY "employeeId"'
        )
      ).rows
    ).toEqual([
      { employeeId: 1, itemId: f.item.id },
      { employeeId: 2, itemId: f.item.id },
    ]);
    expect(
      (await f.pool.query("SELECT * FROM audit_events WHERE action='skill_added' ORDER BY id")).rows
    ).toMatchObject([
      {
        changedBy: "SuBjEcT",
        changedByEmployeeId: 1,
        details: {
          employeeId: 1,
          itemId: f.item.id,
          relationship: "skill",
          entryId: skilled.entries[0]!.id,
        },
      },
      {
        changedBy: "parent",
        changedByEmployeeId: 2,
        details: {
          employeeId: 2,
          itemId: f.item.id,
          relationship: "interest",
          entryId: interested.entries[0]!.id,
        },
      },
    ]);
  });

  it("denies retired HTTP moves without mutation and keeps stale deletes from removing a re-added declaration", async () => {
    const f = await fixture();
    const subject = await f.agent("subject");
    const initial = await f.store.addItem(f.item.id, { relationship: "interest" }, "subject");
    const originalId = initial.entries[0]!.id;
    const before = await snapshot(f.pool);
    for (const relationship of ["skill", "interest"]) {
      await subject
        .put(`/api/capability/skills/me/entries/${originalId}`)
        .send({ relationship })
        .expect("Cache-Control", "no-store")
        .expect(404);
    }
    await subject
      .put(`/api/capability/skills/me/items/${f.item.id}`)
      .send({ relationship: "skill" })
      .expect(409);
    expect(await snapshot(f.pool)).toEqual(before);
    await subject.delete(`/api/capability/skills/me/entries/${originalId}`).expect(200);
    const replacement = await f.store.addItem(f.item.id, { relationship: "interest" }, "subject");
    expect(replacement.entries[0]!.id).not.toBe(originalId);
    await subject.delete(`/api/capability/skills/me/entries/${originalId}`).expect(404);
    await subject.get("/api/capability/skills/profiles/1").expect(200, replacement);
  });

  it("keeps deletion owner-only and requires both catalogue parents active for fresh additions without blocking archived removal", async () => {
    const f = await fixture();
    const profile = await f.store.addItem(f.item.id, { relationship: "interest" }, "subject");
    const entryId = profile.entries[0]!.id;
    const before = await snapshot(f.pool);
    for (const username of ["parent", "ancestor", "admin", "unrelated"])
      await expect(f.store.removeEntry(entryId, username)).rejects.toMatchObject({
        status: 404,
        code: "not_found",
      });
    for (const body of [
      undefined,
      null,
      [],
      {},
      { relationship: "language" },
      { relationship: "skill", employeeId: 2 },
      { relationship: "skill", itemId: f.item.id },
    ])
      await expect(async () => f.store.addItem(f.item.id, body, "subject")).rejects.toMatchObject({
        status: 400,
      });
    expect(await snapshot(f.pool)).toEqual(before);
    await f.pool.query("UPDATE capability_skill_categories SET active=false WHERE id=$1", [
      f.category.id,
    ]);
    await expect(
      f.store.addItem(f.item.id, { relationship: "skill" }, "parent")
    ).rejects.toMatchObject({ status: 409, code: "item_unavailable" });
    expect(await f.store.addItem(f.item.id, { relationship: "interest" }, "subject")).toEqual(
      profile
    );
    await f.pool.query("UPDATE capability_skill_categories SET active=true WHERE id=$1", [
      f.category.id,
    ]);
    await f.pool.query("UPDATE capability_skill_items SET active=false WHERE id=$1", [f.item.id]);
    await expect(
      f.store.addItem(f.item.id, { relationship: "skill" }, "parent")
    ).rejects.toMatchObject({ status: 409, code: "item_unavailable" });
    expect(await f.store.profile(1, "subject")).toEqual(profile);
    expect((await f.store.removeEntry(entryId, "subject")).entries).toEqual([]);
    expect(
      (await f.pool.query("SELECT * FROM audit_events WHERE action='skill_relationship_changed'"))
        .rows
    ).toEqual([]);
  });

  it("rolls a failed deletion read-back back to the exact original association without replaying the delete", async () => {
    const f = await fixture();
    const profile = await f.store.addItem(f.item.id, { relationship: "interest" }, "subject");
    const before = await snapshot(f.pool);
    let deletes = 0;
    let inserts = 0;
    const database = f.snapshotDatabase(f.pool, (text) => {
      if (/^delete from "capability_employee_skills"/i.test(text)) deletes++;
      if (/^insert into "capability_employee_skills"/i.test(text)) inserts++;
      if (/^select .*from "capability_employee_skills".*order by/i.test(text))
        throw new Error("skills delete read-back probe");
    });
    await expect(
      createCapabilitySkillsStore(database).removeEntry(profile.entries[0]!.id, "subject")
    ).rejects.toMatchObject({ cause: { message: "skills delete read-back probe" } });
    expect({ deletes, inserts }).toEqual({ deletes: 1, inserts: 0 });
    expect(await snapshot(f.pool)).toEqual(before);
  });

  it("serializes an owned deletion ahead of a queued stale deletion on the actor before catalogue locks", async () => {
    const f = await fixture();
    const profile = await f.store.addItem(f.item.id, { relationship: "interest" }, "subject");
    const entryId = profile.entries[0]!.id;
    const blocker = await f.pool.connect();
    const operations: Array<Promise<unknown>> = [];
    try {
      await blocker.query("BEGIN");
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() pid")).rows[0]!
        .pid;
      await blocker.query("SELECT id FROM capability_skill_categories WHERE id=$1 FOR UPDATE", [
        f.category.id,
      ]);
      const move = f.store.removeEntry(entryId, "subject");
      operations.push(move.catch((error: unknown) => error));
      await waitForLock(f.pool, pid, "capability_skill_categories");
      const staleDelete = f.store.removeEntry(entryId, "subject").then(
        (value) => ({ value }),
        (error: unknown) => ({ error })
      );
      operations.push(staleDelete);
      await waitForLock(f.pool, pid, "employees");
      await blocker.query("COMMIT");
      const moved = await move;
      expect(await staleDelete).toMatchObject({ error: { status: 404, code: "not_found" } });
      expect(await f.store.profile(1, "subject")).toEqual(moved);
      expect(moved.entries).toEqual([]);
      expect(
        (await f.pool.query("SELECT * FROM audit_events WHERE action='skill_removed'")).rows
      ).toHaveLength(1);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.all(operations);
    }
  });

  it.each(["capability_skill_categories", "capability_skill_items"] as const)(
    "rechecks fresh-add availability after waiting on %s",
    async (table) => {
      const f = await fixture();
      const profile = await f.store.addItem(f.item.id, { relationship: "interest" }, "subject");
      const before = await snapshot(f.pool);
      const blocker = await f.pool.connect();
      let operation: Promise<unknown> | undefined;
      const id = table === "capability_skill_categories" ? f.category.id : f.item.id;
      try {
        await blocker.query("BEGIN");
        const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() pid")).rows[0]!
          .pid;
        await blocker.query(`SELECT id FROM "${table}" WHERE id=$1 FOR UPDATE`, [id]);
        operation = f.store.addItem(f.item.id, { relationship: "skill" }, "parent").then(
          (value) => ({ value }),
          (error: unknown) => ({ error })
        );
        await waitForLock(f.pool, pid, table);
        await blocker.query(`UPDATE "${table}" SET active=false WHERE id=$1`, [id]);
        await blocker.query("COMMIT");
        expect(await operation).toMatchObject({ error: { status: 409, code: "item_unavailable" } });
        expect(await f.store.profile(1, "subject")).toEqual(profile);
        const after = await snapshot(f.pool);
        expect(after).toEqual({
          ...before,
          [table]: before[table]!.map((row) => (row.id === id ? { ...row, active: false } : row)),
        });
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await operation;
      }
    }
  );

  it("refuses category drift after an addition waits instead of acquiring a late parent lock", async () => {
    const f = await fixture();
    const second = await f.store.createCategory({ name: "Second category", active: true }, "admin");
    const profile = await f.store.addItem(f.item.id, { relationship: "interest" }, "subject");
    const before = await snapshot(f.pool);
    const blocker = await f.pool.connect();
    let operation: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() pid")).rows[0]!
        .pid;
      await blocker.query("SELECT id FROM capability_skill_categories WHERE id=$1 FOR UPDATE", [
        f.category.id,
      ]);
      operation = f.store.addItem(f.item.id, { relationship: "skill" }, "parent").then(
        (value) => ({ value }),
        (error: unknown) => ({ error })
      );
      await waitForLock(f.pool, pid, "capability_skill_categories");
      await blocker.query('UPDATE capability_skill_items SET "categoryId"=$1 WHERE id=$2', [
        second.id,
        f.item.id,
      ]);
      await blocker.query("COMMIT");
      expect(await operation).toMatchObject({ error: { status: 409, code: "catalogue_changed" } });
      expect(await f.store.profile(1, "subject")).toEqual(profile);
      const after = await snapshot(f.pool);
      expect(after).toEqual({
        ...before,
        capability_skill_items: before.capability_skill_items!.map((row) =>
          row.id === f.item.id ? { ...row, categoryId: second.id } : row
        ),
      });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await operation;
    }
  });

  it("supports a reasonless request for the first missing entry before any catalogue category exists", async () => {
    const f = await fixture();
    await f.pool.query("DELETE FROM capability_skill_items");
    await f.pool.query("DELETE FROM capability_skill_categories");
    const subject = await f.agent("subject");
    await subject
      .get("/api/capability/skills/catalogue")
      .expect(200, { categories: [], items: [] });
    const created = (
      await subject
        .post("/api/capability/skills/requests")
        .send({ categoryId: null, name: "First entry" })
        .expect(201)
    ).body;
    expect(created).toMatchObject({
      employeeId: 1,
      categoryId: null,
      state: "pending",
      itemId: null,
      version: 1,
    });
    expect(await f.store.requests("subject")).toEqual([created]);
    expect((await f.store.profile(1, "subject")).entries).toEqual([]);
    expect(created.reason).toBe("");
    expect(
      (await f.pool.query("SELECT reason FROM capability_skill_requests WHERE id=$1", [created.id]))
        .rows
    ).toEqual([{ reason: "" }]);
  });

  it("does not turn private review participation into profile authority or include private evidence", async () => {
    const f = await createReviewFixture(url!);
    cleanups.push(f.cleanup);
    await f.selfSubmitted();
    await f.pool.query(
      'INSERT INTO capability_development_actions ("employeeId","proposedByEmployeeId","createdByEmployeeId",title,description) VALUES (1,1,1,\'Private action title\',\'Private action narrative\')'
    );
    const lead = await f.agent("lead");
    const reviewer = await f.agent("reviewer");
    const subject = await f.agent("subject");
    await lead.get("/api/capability/skills/profiles/1").expect(404);
    const expected = { employeeId: 1, name: "Synthetic Subject", canEdit: false, entries: [] };
    await reviewer.get("/api/capability/skills/profiles/1").expect(200, expected);
    await subject
      .get("/api/capability/skills/profiles/1")
      .expect(200, { ...expected, canEdit: true });
    const people = (await reviewer.get("/api/capability/skills/people").expect(200)).body;
    expect(people).toEqual([
      { id: 1, name: "Synthetic Subject", entries: [] },
      { id: 2, name: "Synthetic Reviewer", entries: [] },
    ]);
  });

  it("rechecks category availability after approval waits and retains the original pending request", async () => {
    const f = await fixture();
    const pending = await f.store.requestItem(
      { categoryId: null, name: "Waiting approval", reason: "" },
      "subject"
    );
    const blocker = await f.pool.connect();
    let operation: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() pid")).rows[0]!
        .pid;
      await blocker.query("SELECT id FROM capability_skill_categories WHERE id=$1 FOR UPDATE", [
        f.category.id,
      ]);
      operation = f.store
        .decideRequest(
          pending.id,
          {
            version: 1,
            decision: "approve",
            itemId: null,
            categoryId: f.category.id,
            name: "Waiting approval",
            description: "",
          },
          "admin"
        )
        .then(
          (value) => ({ value }),
          (error: unknown) => ({ error })
        );
      await waitForLock(f.pool, pid, "capability_skill_categories");
      await blocker.query("UPDATE capability_skill_categories SET active=false WHERE id=$1", [
        f.category.id,
      ]);
      await blocker.query("COMMIT");
      expect(await operation).toMatchObject({ error: { status: 409, code: "item_unavailable" } });
      expect(await f.store.requests("subject")).toEqual([pending]);
      expect((await f.store.catalogue("subject")).items).toHaveLength(1);
      expect(
        (await f.pool.query("SELECT * FROM audit_events WHERE action='skill_request_decided'")).rows
      ).toEqual([]);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await operation;
    }
  });

  it("shares actor, graph, catalogue and profile reads in the caller's single read-only snapshot", async () => {
    const f = await fixture();
    const queries: string[] = [];
    const database = f.snapshotDatabase(f.pool, (text) => queries.push(text));
    const store = createCapabilitySkillsStore(database);
    await readDatabaseSnapshot(database, async () => {
      expect((await store.catalogue("subject")).items[0]!.name).toBe("C++");
      await f.pool.query('UPDATE employees SET "lineManagerId"=5 WHERE id=1');
      await f.pool.query(
        "UPDATE capability_skill_items SET name='Changed concurrently' WHERE id=$1",
        [f.item.id]
      );
      await f.pool.query(
        'INSERT INTO capability_employee_skills ("employeeId","itemId") VALUES (1,$1)',
        [f.item.id]
      );
      expect((await store.profile(1, "ancestor")).entries).toEqual([]);
      expect((await store.people("ancestor")).find((person) => person.id === 1)!.entries).toEqual(
        []
      );
      expect((await store.catalogue("subject")).items[0]!.name).toBe("C++");
      expect(await store.requests("subject")).toEqual([]);
      expect((await store.administration("admin")).items[0]!.name).toBe("C++");
    });
    expect(queries.filter((text) => /^begin/i.test(text))).toEqual([
      "begin isolation level repeatable read read only",
    ]);
    await expect(store.profile(1, "ancestor")).rejects.toMatchObject({ status: 404 });
    expect((await store.profile(1, "subject")).entries).toHaveLength(1);
  });

  it("serializes idempotent own additions and concurrent duplicate pending requests on the actor", async () => {
    const f = await fixture();
    const blocker = await f.pool.connect();
    const operations: Array<Promise<unknown>> = [];
    try {
      await blocker.query("BEGIN");
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() pid")).rows[0]!
        .pid;
      await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
      const adds = [
        f.store.addItem(f.item.id, { relationship: "skill" }, "subject"),
        f.store.addItem(f.item.id, { relationship: "skill" }, "subject"),
      ];
      operations.push(...adds.map((op) => op.catch((error: unknown) => error)));
      expect(await waitForLock(f.pool, pid, "employees", 2)).toHaveLength(2);
      await blocker.query("COMMIT");
      const results = await Promise.all(adds);
      expect(results[1]).toEqual(results[0]);
      expect((await f.pool.query("SELECT * FROM capability_employee_skills")).rows).toHaveLength(1);
      expect(
        (await f.pool.query("SELECT * FROM audit_events WHERE action='skill_added'")).rows
      ).toHaveLength(1);
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
      const requestBody = {
        categoryId: null,
        name: "Concurrent request",
        reason: "",
      };
      const requests = [
        f.store.requestItem(requestBody, "subject"),
        f.store.requestItem({ ...requestBody, name: "CONCURRENT REQUEST" }, "subject"),
      ].map((op) =>
        op.then(
          (value) => ({ value }),
          (error: unknown) => ({ error })
        )
      );
      operations.push(...requests);
      expect(await waitForLock(f.pool, pid, "employees", 2)).toHaveLength(2);
      await blocker.query("COMMIT");
      const decisions = await Promise.all(requests);
      expect(decisions.filter((result) => "value" in result)).toHaveLength(1);
      expect(decisions.filter((result) => "error" in result)).toMatchObject([
        { error: { status: 409, code: "duplicate_skill_entry" } },
      ]);
      expect(await f.store.requests("subject")).toHaveLength(1);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.all(operations);
    }
  });

  it("allows only one concurrent approval and rolls back a losing create-and-approve item", async () => {
    const f = await fixture();
    await f.database.insert(employees).values({
      id: 10,
      firstName: "Other",
      lastName: "Administrator",
      namecode: "otheradmin",
      securityRole: "admin",
      orgUnitId: 1,
    });
    const pending = await f.store.requestItem(
      { categoryId: null, name: "Language alias", reason: "" },
      "subject"
    );
    const blocker = await f.pool.connect();
    const operations: Array<Promise<unknown>> = [];
    try {
      await blocker.query("BEGIN");
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() pid")).rows[0]!
        .pid;
      await blocker.query("SELECT id FROM capability_skill_categories WHERE id=$1 FOR UPDATE", [
        f.category.id,
      ]);
      const approvals = [
        f.store.decideRequest(
          pending.id,
          { version: 1, decision: "approve", itemId: f.item.id },
          "admin"
        ),
        f.store.decideRequest(
          pending.id,
          {
            version: 1,
            decision: "approve",
            itemId: null,
            categoryId: f.category.id,
            name: "New language",
            description: "",
          },
          "otheradmin"
        ),
      ].map((op) =>
        op.then(
          (value) => ({ value }),
          (error: unknown) => ({ error })
        )
      );
      operations.push(...approvals);
      expect(await waitForLock(f.pool, pid, "capability_skill_categories", 2)).toHaveLength(2);
      await blocker.query("COMMIT");
      const results = await Promise.all(approvals);
      expect(results.filter((result) => "value" in result)).toHaveLength(1);
      expect(results.filter((result) => "error" in result)).toMatchObject([
        { error: { status: 409, code: "stale_version" } },
      ]);
      const [decided] = await f.store.requests("subject");
      expect(decided).toMatchObject({ state: "approved", version: 2 });
      const items = (await f.store.catalogue("subject")).items;
      expect(items).toHaveLength(decided!.itemId === f.item.id ? 1 : 2);
      expect(
        (await f.pool.query("SELECT * FROM audit_events WHERE action='skill_request_decided'")).rows
      ).toHaveLength(1);
      expect((await f.store.profile(1, "subject")).entries).toEqual([]);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.all(operations);
    }
  });

  it("locks old and new category parents before an item move and refuses category drift after waiting", async () => {
    const f = await fixture();
    await f.database.insert(employees).values({
      id: 10,
      firstName: "Other",
      lastName: "Administrator",
      namecode: "otheradmin",
      securityRole: "admin",
      orgUnitId: 1,
    });
    const second = await f.store.createCategory({ name: "Second", active: true }, "admin");
    const third = await f.store.createCategory({ name: "Third", active: true }, "admin");
    const blocker = await f.pool.connect();
    const operations: Array<Promise<unknown>> = [];
    try {
      await blocker.query("BEGIN");
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() pid")).rows[0]!
        .pid;
      await blocker.query("SELECT id FROM capability_skill_categories WHERE id=$1 FOR UPDATE", [
        f.category.id,
      ]);
      const body = {
        name: "C++",
        description: "",
        active: true,
        version: 1,
      };
      const moves = [
        f.store.updateItem(f.item.id, { ...body, categoryId: second.id }, "admin"),
        f.store.updateItem(f.item.id, { ...body, categoryId: third.id }, "otheradmin"),
      ].map((op) =>
        op.then(
          (value) => ({ value }),
          (error: unknown) => ({ error })
        )
      );
      operations.push(...moves);
      expect(await waitForLock(f.pool, pid, "capability_skill_categories", 2)).toHaveLength(2);
      await blocker.query("COMMIT");
      const results = await Promise.all(moves);
      expect(results.filter((result) => "value" in result)).toHaveLength(1);
      expect(results.filter((result) => "error" in result)).toMatchObject([
        { error: { status: 409, code: "catalogue_changed" } },
      ]);
      const [item] = (await f.store.catalogue("subject")).items;
      expect(item!.version).toBe(2);
      expect([second.id, third.id]).toContain(item!.categoryId);
      expect(
        (await f.pool.query("SELECT * FROM audit_events WHERE action='skill_item_updated'")).rows
      ).toHaveLength(1);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.all(operations);
    }
  });

  it("rolls back a failed canonical read-back without replaying its write transaction", async () => {
    const f = await fixture();
    const before = await snapshot(f.pool);
    let inserts = 0;
    const database = f.snapshotDatabase(f.pool, (text) => {
      if (/^insert into "capability_skill_requests"/i.test(text)) inserts++;
      if (/^select .*from "capability_skill_requests"/i.test(text))
        throw new Error("skills read-back probe");
    });
    const store = createCapabilitySkillsStore(database);
    await expect(
      store.requestItem({ categoryId: null, name: "Read-back probe", reason: "" }, "subject")
    ).rejects.toMatchObject({ cause: { message: "skills read-back probe" } });
    expect(inserts).toBe(1);
    expect(await snapshot(f.pool)).toEqual(before);
  });

  it("rolls every business row and audit back when a real audit insertion fails", async () => {
    const f = await fixture();
    const profile = await f.store.addItem(f.item.id, { relationship: "skill" }, "subject");
    const pending = await f.store.requestItem(
      { categoryId: null, name: "Rollback entry", reason: "" },
      "subject"
    );
    const before = await snapshot(f.pool);
    await f.pool.query(
      "CREATE FUNCTION skills_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='skills audit rollback probe'; END $fixture$; CREATE TRIGGER skills_audit_failure BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION skills_audit_failure()"
    );
    const commands = [
      () => f.store.addItem(f.item.id, { relationship: "skill" }, "parent"),
      () => f.store.removeEntry(profile.entries[0]!.id, "subject"),
      () => f.store.createCategory({ name: "Rolled back", active: true }, "admin"),
      () =>
        f.store.updateItem(
          f.item.id,
          {
            categoryId: f.category.id,
            name: "Changed name",
            description: "",
            active: true,
            version: 1,
          },
          "admin"
        ),
      () =>
        f.store.requestItem(
          { categoryId: null, name: "Rolled back request", reason: "" },
          "subject"
        ),
      () =>
        f.store.decideRequest(
          pending.id,
          {
            version: 1,
            decision: "approve",
            itemId: null,
            categoryId: f.category.id,
            name: "Rolled back approval",
            description: "",
          },
          "admin"
        ),
    ];
    for (const command of commands) {
      await expect(command()).rejects.toMatchObject({
        cause: { code: "P0001", message: "skills audit rollback probe" },
      });
      expect(await snapshot(f.pool)).toEqual(before);
    }
  });

  it("rechecks the locked actor after a concurrent account disable instead of using the pre-wait identity", async () => {
    const f = await fixture();
    const blocker = await f.pool.connect();
    let operation: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() pid")).rows[0]!
        .pid;
      await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
      operation = f.store.addItem(f.item.id, { relationship: "skill" }, "subject").then(
        (value) => ({ value }),
        (error: unknown) => ({ error })
      );
      expect(await waitForLock(f.pool, pid, "employees")).toHaveLength(1);
      await blocker.query("UPDATE employees SET disabled=true WHERE id=1");
      await blocker.query("COMMIT");
      expect(await operation).toMatchObject({
        error: { status: 403, code: "capability_access_denied" },
      });
      expect((await f.pool.query("SELECT * FROM capability_employee_skills")).rows).toEqual([]);
      expect((await f.pool.query("SELECT * FROM audit_events")).rows).toEqual([]);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await operation;
    }
  });

  it("does not transfer queued own-write ownership to a different employee reusing the account name", async () => {
    const f = await fixture();
    const blocker = await f.pool.connect();
    let operation: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() pid")).rows[0]!
        .pid;
      await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
      operation = f.store.addItem(f.item.id, { relationship: "skill" }, "subject").then(
        (value) => ({ value }),
        (error: unknown) => ({ error })
      );
      await waitForLock(f.pool, pid, "employees");
      await blocker.query("UPDATE employees SET namecode='renamed' WHERE id=1");
      await blocker.query(
        "INSERT INTO employees (id,\"firstName\",\"lastName\",namecode,\"securityRole\",\"orgUnitId\") VALUES (10,'New','Account owner','subject','user',1)"
      );
      await blocker.query("COMMIT");
      expect(await operation).toMatchObject({
        error: { status: 403, code: "capability_access_denied" },
      });
      expect((await f.pool.query("SELECT * FROM capability_employee_skills")).rows).toEqual([]);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await operation;
    }
  });

  it("rejects post-wait administrator downgrades before any catalogue write", async () => {
    const f = await fixture();
    const blocker = await f.pool.connect();
    let operation: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() pid")).rows[0]!
        .pid;
      await blocker.query("SELECT id FROM employees WHERE id=4 FOR UPDATE");
      operation = f.store.createCategory({ name: "Not authorised", active: true }, "admin").then(
        (value) => ({ value }),
        (error: unknown) => ({ error })
      );
      await waitForLock(f.pool, pid, "employees");
      await blocker.query("UPDATE employees SET \"securityRole\"='user' WHERE id=4");
      await blocker.query("COMMIT");
      expect(await operation).toMatchObject({
        error: { status: 403, code: "settings_access_denied" },
      });
      expect((await f.store.catalogue("subject")).categories).toHaveLength(1);
      expect((await f.pool.query("SELECT * FROM audit_events")).rows).toEqual([]);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await operation;
    }
  });

  it("exercises authenticated mounted HTTP persistence, private denials and uncached errors", async () => {
    const f = await fixture();
    const subject = await f.agent("SuBjEcT");
    const parent = await f.agent("parent");
    const admin = await f.agent("admin");
    await subject.get("/api/capability/skills/catalogue").expect(200);
    const added = (
      await subject
        .put(`/api/capability/skills/me/items/${f.item.id}`)
        .send({ relationship: "skill" })
        .expect(200)
    ).body;
    await parent.get("/api/capability/skills/profiles/1").expect(200, { ...added, canEdit: false });
    await admin
      .get("/api/capability/skills/profiles/1")
      .expect("Cache-Control", "no-store")
      .expect(404, { code: "not_found", error: "Record not found" });
    await parent.delete(`/api/capability/skills/me/entries/${added.entries[0].id}`).expect(404);
    await subject
      .put(`/api/capability/skills/me/items/${f.item.id}`)
      .send({ employeeId: 4 })
      .expect(400);
    const pending = (
      await subject
        .post("/api/capability/skills/requests")
        .send({
          categoryId: null,
          name: "Negotiation",
          reason: "Owner-only request",
        })
        .expect(201)
    ).body;
    await parent.get("/api/capability/skills/requests").expect(200, []);
    await parent.get("/api/capability/skills/admin").expect(403);
    const category = (
      await admin
        .post("/api/capability/skills/admin/categories")
        .send({ name: "People", active: true })
        .expect(201)
    ).body;
    const approved = (
      await admin
        .post(`/api/capability/skills/admin/requests/${pending.id}/decision`)
        .send({
          version: 1,
          decision: "approve",
          itemId: null,
          categoryId: category.id,
          name: "Negotiation",
          description: "",
        })
        .expect(200)
    ).body;
    const history = (await admin.get("/api/capability/skills/admin").expect(200)).body;
    expect(history.requests).toEqual([approved]);
    expect((await subject.get("/api/capability/skills/requests").expect(200)).body).toEqual([
      approved,
    ]);
    expect((await subject.get("/api/capability/skills/profiles/1").expect(200)).body).toEqual(
      added
    );
    await admin
      .post(`/api/capability/skills/admin/requests/${pending.id}/decision`)
      .send({ version: 1, decision: "approve", itemId: approved.itemId })
      .expect(409);
    for (const username of ["roleless", "disabled", "unmatched", " subject", "cafe"]) {
      const denied = await f.agent(username);
      await denied
        .get("/api/capability/skills/catalogue")
        .expect("Cache-Control", "no-store")
        .expect(403);
      await denied
        .put(`/api/capability/skills/me/items/${f.item.id}`)
        .send({ relationship: "skill" })
        .expect("Cache-Control", "no-store")
        .expect(403);
    }
    await subject
      .delete(`/api/capability/skills/me/entries/${added.entries[0].id}`)
      .expect(200, { ...added, entries: [] });
    expect((await f.store.profile(1, "subject")).entries).toEqual([]);
  });

  it("decides shared-catalogue requests once with explicit rejection reasons and no automatic declarations", async () => {
    const f = await fixture();
    const pending = await f.store.requestItem(
      { categoryId: null, name: "Coaching", reason: "Sensitive request context" },
      "subject"
    );
    for (const username of ["subject", "parent", "ancestor", "unrelated"])
      await expect(
        f.store.decideRequest(
          pending.id,
          { version: 1, decision: "reject", decisionReason: "No" },
          username
        )
      ).rejects.toMatchObject({ status: 403 });
    for (const reason of [undefined, "", "  ", "x".repeat(4001)])
      await expect(
        f.store.decideRequest(
          pending.id,
          { version: 1, decision: "reject", decisionReason: reason },
          "admin"
        )
      ).rejects.toMatchObject({ status: 400 });
    await expect(
      f.store.decideRequest(
        pending.id,
        { version: 2, decision: "reject", decisionReason: "No" },
        "admin"
      )
    ).rejects.toMatchObject({ status: 409, code: "stale_version" });
    const rejected = await f.store.decideRequest(
      pending.id,
      { version: 1, decision: "reject", decisionReason: "Not a catalogue entry" },
      "admin"
    );
    expect(rejected).toMatchObject({
      state: "rejected",
      decisionReason: "Not a catalogue entry",
      itemId: null,
      version: 2,
      decidedAt: expect.any(String),
    });
    await expect(
      f.store.decideRequest(
        pending.id,
        { version: 2, decision: "reject", decisionReason: "No" },
        "admin"
      )
    ).rejects.toMatchObject({ status: 409 });
    const replacement = await f.store.requestItem(
      { categoryId: null, name: "Coaching", reason: "" },
      "subject"
    );
    const approved = await f.store.decideRequest(
      replacement.id,
      {
        version: 1,
        decision: "approve",
        itemId: null,
        categoryId: f.category.id,
        name: "Coaching",
        description: "Approved plain text",
      },
      "admin"
    );
    expect(approved).toMatchObject({
      state: "approved",
      itemId: expect.any(Number),
      decisionReason: "",
      version: 2,
    });
    expect((await f.store.catalogue("subject")).items).toContainEqual({
      id: approved.itemId,
      categoryId: f.category.id,
      name: "Coaching",
      description: "Approved plain text",
      active: true,
      version: 1,
    });
    const merge = await f.store.requestItem(
      { categoryId: null, name: "C++ alias", reason: "" },
      "parent"
    );
    const merged = await f.store.decideRequest(
      merge.id,
      { version: 1, decision: "approve", itemId: f.item.id, decisionReason: "Same concept" },
      "admin"
    );
    expect(merged.itemId).toBe(f.item.id);
    expect((await f.store.catalogue("subject")).items).toHaveLength(2);
    expect((await f.store.profile(1, "subject")).entries).toEqual([]);
    expect((await f.store.profile(2, "parent")).entries).toEqual([]);
    expect((await f.store.requests("subject")).map((request) => request.state)).toEqual([
      "rejected",
      "approved",
    ]);
    const text = JSON.stringify((await f.pool.query("SELECT details FROM audit_events")).rows);
    for (const sensitive of [
      "Sensitive request context",
      "Not a catalogue entry",
      "Approved plain text",
      "Same concept",
      "Coaching",
    ])
      expect(text).not.toContain(sensitive);
  });

  it("keeps missing-entry requests owner-only except settings review and prevents case-only duplicates", async () => {
    const f = await fixture();
    const body = {
      categoryId: null,
      name: " Facilitation ",
      reason: "Private rationale",
    };
    const created = await f.store.requestItem(body, "subject");
    expect(created).toEqual({
      id: expect.any(Number),
      employeeId: 1,
      employeeName: "Synthetic Subject",
      categoryId: null,
      name: "Facilitation",
      reason: "Private rationale",
      state: "pending",
      itemId: null,
      decisionReason: null,
      createdAt: expect.any(String),
      supersededByRequestId: null,
      decidedAt: null,
      version: 1,
    });
    expect(await f.store.requests("subject")).toEqual([created]);
    for (const username of ["parent", "ancestor", "admin", "unrelated"])
      expect(await f.store.requests(username)).toEqual([]);
    expect((await f.store.administration("admin")).requests).toEqual([created]);
    for (const username of ["subject", "parent", "ancestor", "unrelated"])
      await expect(f.store.administration(username)).rejects.toMatchObject({ status: 403 });
    await expect(
      f.store.requestItem({ ...body, name: "FACILITATION" }, "subject")
    ).rejects.toMatchObject({ status: 409, code: "duplicate_skill_entry" });
    expect(
      (await f.store.requestItem({ ...body, name: "Facilitation" }, "parent")).employeeId
    ).toBe(2);
    await expect(f.store.requestItem({ ...body, name: "c++" }, "subject")).rejects.toMatchObject({
      status: 409,
      code: "catalogue_item_exists",
    });
    for (const value of [
      { ...body, employeeId: 4 },
      { ...body, categoryId: 0 },
      { ...body, categoryId: 999 },
      { ...body, categoryId: undefined },
      { ...body, kind: "hobby" },
      { ...body, reason: "x".repeat(4001) },
      { ...body, name: " " },
    ])
      await expect(f.store.requestItem(value, "subject")).rejects.toMatchObject({ status: 400 });
    await f.database
      .update(capabilitySkillCategories)
      .set({ active: false })
      .where(eq(capabilitySkillCategories.id, f.category.id));
    await expect(
      f.store.requestItem({ ...body, name: "Unavailable", categoryId: f.category.id }, "subject")
    ).rejects.toMatchObject({ status: 409 });
    expect((await f.store.profile(1, "subject")).entries).toEqual([]);
    expect(
      JSON.stringify((await f.pool.query("SELECT details FROM audit_events")).rows)
    ).not.toContain("Private rationale");
  });

  it("uses global case/accent-insensitive catalogue names and per-owner pending names irrespective of category", async () => {
    const f = await fixture();
    const second = await f.store.createCategory({ name: "People", active: true }, "admin");
    const itemBody = {
      categoryId: f.category.id,
      name: "Résilience",
      description: "",
      active: true,
    };
    await f.store.createItem(itemBody, "admin");
    const before = await snapshot(f.pool);
    await expect(
      f.store.createItem({ ...itemBody, categoryId: second.id, name: "RESILIENCE" }, "admin")
    ).rejects.toMatchObject({ status: 409, code: "duplicate_skill_entry" });
    await expect(
      f.store.updateItem(
        f.item.id,
        { ...itemBody, categoryId: second.id, name: "RESILIENCE", version: 1 },
        "admin"
      )
    ).rejects.toMatchObject({ status: 409, code: "duplicate_skill_entry" });
    await expect(
      f.store.requestItem({ categoryId: second.id, name: "resilience", reason: "" }, "subject")
    ).rejects.toMatchObject({ status: 409, code: "catalogue_item_exists" });
    expect(await snapshot(f.pool)).toEqual(before);
    const pending = await f.store.requestItem(
      { categoryId: null, name: "Développer", reason: "" },
      "subject"
    );
    await expect(
      f.store.requestItem({ categoryId: second.id, name: "DEVELOPPER", reason: "" }, "subject")
    ).rejects.toMatchObject({ status: 409, code: "duplicate_skill_entry" });
    expect(await f.store.requests("subject")).toEqual([pending]);
    expect(
      (
        await f.store.requestItem(
          { categoryId: second.id, name: "DEVELOPPER", reason: "" },
          "parent"
        )
      ).employeeId
    ).toBe(2);
    expect((await f.store.profile(1, "subject")).entries).toEqual([]);
  });

  it("retains superseded request history for owner and settings review but never decides it or exposes it to managers", async () => {
    const f = await fixture();
    const pending = await f.store.requestItem(
      { categoryId: null, name: "Retained duplicate", reason: "Primary private reason" },
      "subject"
    );
    const retainedId = (
      await f.pool.query<{ id: number }>(
        `INSERT INTO capability_skill_requests ("employeeId",name,reason,state,"supersededByRequestId") VALUES (1,$1,$2,'superseded',$3) RETURNING id`,
        ["Retained duplicate", "Retained private reason", pending.id]
      )
    ).rows[0]!.id;
    const before = await snapshot(f.pool);
    const history = await f.store.requests("subject");
    expect(history).toHaveLength(2);
    expect(history[1]).toEqual({
      id: retainedId,
      employeeId: 1,
      employeeName: "Synthetic Subject",
      categoryId: null,
      name: "Retained duplicate",
      reason: "Retained private reason",
      state: "superseded",
      itemId: null,
      supersededByRequestId: pending.id,
      decisionReason: null,
      createdAt: expect.any(String),
      decidedAt: null,
      version: 1,
    });
    expect((await f.store.administration("admin")).requests).toEqual(history);
    for (const username of ["parent", "ancestor", "unrelated", "admin"])
      expect(await f.store.requests(username)).toEqual([]);
    const admin = await f.agent("admin");
    for (const decision of [
      { version: 1, decision: "reject", decisionReason: "No" },
      { version: 1, decision: "approve", itemId: f.item.id },
      {
        version: 1,
        decision: "approve",
        itemId: null,
        categoryId: f.category.id,
        name: "Never created",
        description: "",
      },
    ])
      await admin
        .post(`/api/capability/skills/admin/requests/${retainedId}/decision`)
        .send(decision)
        .expect("Cache-Control", "no-store")
        .expect(409, { code: "request_decided", error: "This request has already been decided" });
    expect(await snapshot(f.pool)).toEqual(before);
  });

  it("rejects retired kind fields through authenticated HTTP without changing catalogue, requests, declarations or audits", async () => {
    const f = await fixture();
    const subject = await f.agent("subject");
    const admin = await f.agent("admin");
    const before = await snapshot(f.pool);
    const category = { name: "Programming languages", active: true };
    const item = { categoryId: f.category.id, name: "C++", description: "", active: true };
    for (const kind of ["skill", "interest", "language"]) {
      await subject
        .post("/api/capability/skills/requests")
        .send({ categoryId: null, name: "New request", reason: "", kind })
        .expect("Cache-Control", "no-store")
        .expect(400);
      await admin
        .post("/api/capability/skills/admin/categories")
        .send({ ...category, kind })
        .expect(400);
      await admin
        .put(`/api/capability/skills/admin/categories/${f.category.id}`)
        .send({ ...category, version: 1, kind })
        .expect(400);
      await admin
        .post("/api/capability/skills/admin/items")
        .send({ ...item, kind })
        .expect(400);
      await admin
        .put(`/api/capability/skills/admin/items/${f.item.id}`)
        .send({ ...item, version: 1, kind })
        .expect(400);
    }
    expect(await snapshot(f.pool)).toEqual(before);
  });

  it("restricts versioned retained vocabulary maintenance to current settings administrators", async () => {
    const f = await fixture();
    const input = { name: "People", active: true };
    for (const username of [
      "subject",
      "parent",
      "ancestor",
      "unrelated",
      "roleless",
      "disabled",
      "unmatched",
    ])
      await expect(f.store.createCategory(input, username)).rejects.toMatchObject({ status: 403 });
    const category = await f.store.createCategory(input, "admin");
    expect(category).toEqual({ id: expect.any(Number), ...input, version: 1 });
    await expect(
      f.store.createCategory({ ...input, name: "PEOPLE" }, "admin")
    ).rejects.toMatchObject({ status: 409, code: "duplicate_skill_entry" });
    const updated = await f.store.updateCategory(
      category.id,
      { name: "People renamed", active: false, version: 1 },
      "admin"
    );
    expect(updated.version).toBe(2);
    await expect(
      f.store.updateCategory(category.id, { name: "Overwrite", active: true, version: 1 }, "admin")
    ).rejects.toMatchObject({ status: 409, code: "stale_version" });
    const itemBody = {
      categoryId: f.category.id,
      name: "Mentoring",
      description: "User-authored description",
      active: true,
    };
    const item = await f.store.createItem(itemBody, "admin");
    expect(item).toEqual({ id: expect.any(Number), ...itemBody, version: 1 });
    await expect(
      f.store.createItem({ ...itemBody, name: "MENTORING" }, "admin")
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      f.store.createItem(
        { ...itemBody, categoryId: category.id, name: "Inactive category" },
        "admin"
      )
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      f.store.updateItem(item.id, { ...itemBody, kind: "skill", version: 1 }, "admin")
    ).rejects.toMatchObject({ status: 400, code: "invalid_input" });
    const archived = await f.store.updateItem(
      item.id,
      { ...itemBody, active: false, version: 1 },
      "admin"
    );
    expect(archived).toEqual({ ...item, active: false, version: 2 });
    expect((await f.store.catalogue("subject")).items).toContainEqual(archived);
    await expect(
      f.store.addItem(item.id, { relationship: "skill" }, "subject")
    ).rejects.toMatchObject({ status: 409 });
    for (const body of [
      { ...itemBody, owner: 1 },
      { ...itemBody, active: false },
      { ...itemBody, categoryId: "1" },
      { ...itemBody, categoryId: 999 },
      { ...itemBody, kind: "hobby" },
      { ...itemBody, name: "x".repeat(151) },
      { ...itemBody, description: "x".repeat(4001) },
    ])
      await expect(f.store.createItem(body, "admin")).rejects.toMatchObject({ status: 400 });
    const auditText = JSON.stringify((await f.pool.query("SELECT details FROM audit_events")).rows);
    expect(auditText).not.toContain("User-authored description");
    expect(auditText).not.toContain("Mentoring");
    expect(auditText).not.toContain("People renamed");
  });

  it("atomically maintains only the caller's own declarations with stale-entry-safe removal", async () => {
    const f = await fixture();
    const profile = await f.store.addItem(f.item.id, { relationship: "skill" }, "SuBjEcT");
    expect(profile.employeeId).toBe(1);
    expect(profile.entries).toHaveLength(1);
    const entryId = profile.entries[0]!.id;
    expect(await f.store.addItem(f.item.id, { relationship: "skill" }, "subject")).toEqual(profile);
    expect((await f.pool.query("SELECT * FROM audit_events")).rows).toMatchObject([
      {
        action: "skill_added",
        changedBy: "SuBjEcT",
        changedByEmployeeId: 1,
        details: { employeeId: 1, itemId: f.item.id, entryId },
      },
    ]);
    await expect(f.store.removeEntry(entryId, "admin")).rejects.toMatchObject({ status: 404 });
    await expect(f.store.removeEntry(entryId, "parent")).rejects.toMatchObject({ status: 404 });
    for (const username of ["disabled", "roleless", "unmatched", " subject", "cafe"])
      await expect(
        f.store.addItem(f.item.id, { relationship: "skill" }, username)
      ).rejects.toMatchObject({ status: 403 });
    await f.database
      .update(capabilitySkillCategories)
      .set({ active: false })
      .where(eq(capabilitySkillCategories.id, f.category.id));
    expect(await f.store.addItem(f.item.id, { relationship: "skill" }, "subject")).toEqual(profile);
    await expect(
      f.store.addItem(f.item.id, { relationship: "skill" }, "parent")
    ).rejects.toMatchObject({
      status: 409,
      code: "item_unavailable",
    });
    expect((await f.store.profile(1, "ancestor")).entries).toEqual(profile.entries);
    expect((await f.store.removeEntry(entryId, "subject")).entries).toEqual([]);
    await f.database
      .update(capabilitySkillCategories)
      .set({ active: true })
      .where(eq(capabilitySkillCategories.id, f.category.id));
    const replacement = await f.store.addItem(f.item.id, { relationship: "skill" }, "subject");
    expect(replacement.entries[0]!.id).not.toBe(entryId);
    await expect(f.store.removeEntry(entryId, "subject")).rejects.toMatchObject({ status: 404 });
    expect(await f.store.profile(1, "subject")).toEqual(replacement);
  });

  it("discloses only own and actual reporting descendants across all ancestor tiers", async () => {
    const f = await fixture();
    await f.pool.query(
      `INSERT INTO capability_employee_skills ("employeeId","itemId",relationship) VALUES (1,$1,'skill'),(8,$1,'interest')`,
      [f.item.id]
    );
    await f.pool.query(
      'INSERT INTO employee_org_scope_grants ("employeeId","orgUnitId","includeDescendants") VALUES (5,1,true)'
    );
    await f.pool.query(
      "INSERT INTO disciplines (name,\"leadEmployeeId\") VALUES ('Unrelated discipline',5)"
    );
    await f.pool.query("INSERT INTO teams (id,name,\"orgUnitId\") VALUES (10,'Same team',1)");
    await f.pool.query('UPDATE employees SET "teamId"=10 WHERE id IN (1,5)');
    expect(await f.store.people("ancestor")).toEqual([
      { id: 1, name: "Synthetic Subject", entries: [{ itemId: f.item.id, relationship: "skill" }] },
      { id: 2, name: "Synthetic Parent", entries: [] },
      { id: 3, name: "Synthetic Ancestor", entries: [] },
      {
        id: 8,
        name: "Synthetic Descendant",
        entries: [{ itemId: f.item.id, relationship: "interest" }],
      },
    ]);
    expect((await f.store.people("parent")).map((person) => person.id)).toEqual([1, 2]);
    expect((await f.store.people("admin")).map((person) => person.id)).toEqual([4]);
    expect((await f.store.profile(1, "subject")).canEdit).toBe(true);
    const profile = await f.store.profile(1, "parent");
    expect(profile).toEqual({
      employeeId: 1,
      name: "Synthetic Subject",
      canEdit: false,
      entries: [
        {
          id: expect.any(Number),
          itemId: f.item.id,
          relationship: "skill",
          addedAt: expect.any(String),
        },
      ],
    });
    for (const [id, username] of [
      [1, "admin"],
      [1, "unrelated"],
      [6, "ancestor"],
      [7, "ancestor"],
      [999, "ancestor"],
    ] as const)
      await expect(f.store.profile(id, username)).rejects.toMatchObject({ status: 404 });
    await f.pool.query('UPDATE employees SET "lineManagerId"=1 WHERE id=3');
    await expect(f.store.people("ancestor")).rejects.toMatchObject({
      status: 409,
      code: "organisation_hierarchy_invalid",
    });
    await expect(f.store.profile(1, "ancestor")).rejects.toMatchObject({
      status: 409,
      code: "organisation_hierarchy_invalid",
    });
  });

  it("reads a minimal complete catalogue from a repeatable-read read-only snapshot", async () => {
    const f = await fixture();
    const queries: string[] = [];
    const store = createCapabilitySkillsStore(
      f.snapshotDatabase(f.pool, (text) => queries.push(text))
    );
    expect(await store.catalogue("SuBjEcT")).toEqual({
      categories: [{ id: f.category.id, name: "Programming languages", active: true, version: 1 }],
      items: [
        {
          id: f.item.id,
          categoryId: f.category.id,
          name: "C++",
          description: "Plain catalogue description",
          active: true,
          version: 1,
        },
      ],
    });
    expect(queries.filter((text) => /begin/i.test(text))).toEqual([
      "begin isolation level repeatable read read only",
    ]);
    await f.database
      .update(capabilitySkillItems)
      .set({ active: false })
      .where(eq(capabilitySkillItems.id, f.item.id));
    expect((await store.catalogue("subject")).items[0]!.active).toBe(false);
    for (const username of ["disabled", "roleless", "unmatched", " subject", "cafe"])
      await expect(store.catalogue(username)).rejects.toMatchObject({
        status: 403,
        code: "capability_access_denied",
      });
  });
});
