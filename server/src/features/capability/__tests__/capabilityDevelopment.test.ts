import request from "supertest";
import { execFileSync } from "node:child_process";
import type { QueryResultRow as RowDataPacket } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
import { and, eq } from "drizzle-orm";
import {
  capabilityEmployeeSkills,
  capabilitySkillCategories,
  capabilitySkillItems,
} from "../../../db/schema.js";
vi.mock("../../../db/index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("capability development on real PostgreSQL and authenticated HTTP", () => {
  let f: Awaited<ReturnType<typeof createReviewFixture>>;
  beforeAll(async () => {
    f = await createReviewFixture(url!, { prepareLeadDraft: true });
  }, 30000);
  afterAll(async () => f?.cleanup());
  async function waitForEmployeeWaiters(minimum: number) {
    let count = 0;
    for (let attempt = 0; attempt < 150 && count < minimum; attempt++) {
      const { rows: rows } = await f.pool.query<RowDataPacket>(
        "SELECT COUNT(*) AS n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name ='employees'",
        [f.schemaName]
      );
      count = Number(rows[0]!.n);
      if (count < minimum) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(count).toBeGreaterThanOrEqual(minimum);
  }
  it("uses the same shared skill for held, interested and unlisted development without changing declarations or recognition", async () => {
    const subject = await f.agent("subject");
    const [{ id: categoryId }] = await f.database
      .insert(capabilitySkillCategories)
      .values({ name: "Programming languages", createdByEmployeeId: 4 })
      .returning();
    const before = await f.database.select().from(capabilityEmployeeSkills);
    const [{ id: skillItemId }] = await f.database
      .insert(capabilitySkillItems)
      .values({
        categoryId,
        name: "C++",
        description: "Synthetic shared skill definition",
        createdByEmployeeId: 4,
      })
      .returning();
    for (const relationship of [null, "interest", "skill"] as const) {
      await f.database
        .delete(capabilityEmployeeSkills)
        .where(
          and(
            eq(capabilityEmployeeSkills.employeeId, 1),
            eq(capabilityEmployeeSkills.itemId, skillItemId)
          )
        );
      if (relationship)
        await f.database.insert(capabilityEmployeeSkills).values({
          employeeId: 1,
          itemId: skillItemId,
          relationship,
        });
      await f.database
        .update(capabilitySkillItems)
        .set({ active: true })
        .where(eq(capabilitySkillItems.id, skillItemId));
      const declarations = await f.database.select().from(capabilityEmployeeSkills);
      const input = {
        careerTargetId: null,
        criterionId: null,
        reviewId: null,
        skillItemId,
        title: `Private ${relationship ?? "unlisted"} action`,
        description: "Private skill practice",
        dueDate: null,
      };
      const action = (await subject.post("/api/capability/actions").send(input).expect(201)).body;
      expect(action).toMatchObject({ employeeId: 1, skillItemId, state: "planned", version: 1 });
      for (const username of ["reviewer", "lead", "manager", "admin"]) {
        const client = await f.agent(username);
        expect(
          (await client.get("/api/capability/me?employeeId=1").expect(200)).body.actions
        ).not.toContainEqual(action);
        await client
          .patch(`/api/capability/actions/${action.id}`)
          .send({ state: "completed", version: 1 })
          .expect(404);
      }
      await f.database
        .update(capabilitySkillItems)
        .set({ active: false })
        .where(eq(capabilitySkillItems.id, skillItemId));
      await subject.post("/api/capability/actions").send(input).expect(409);
      for (const replacement of [null, skillItemId])
        await subject
          .patch(`/api/capability/actions/${action.id}`)
          .send({ skillItemId: replacement, version: 1 })
          .expect(400);
      const completed = (
        await subject
          .patch(`/api/capability/actions/${action.id}`)
          .send({ state: "completed", version: 1 })
          .expect(200)
      ).body;
      expect(completed).toMatchObject({ skillItemId, state: "completed", version: 2 });
      expect((await subject.get("/api/capability/me").expect(200)).body.actions).toContainEqual(
        completed
      );
      expect(await f.database.select().from(capabilityEmployeeSkills)).toEqual(declarations);
    }
    await f.database
      .delete(capabilityEmployeeSkills)
      .where(
        and(
          eq(capabilityEmployeeSkills.employeeId, 1),
          eq(capabilityEmployeeSkills.itemId, skillItemId)
        )
      );
    expect(await f.database.select().from(capabilityEmployeeSkills)).toEqual(before);
    const me = (await subject.get("/api/capability/me").expect(200)).body;
    expect(me.activeAwards).toEqual([]);
    expect(me.primaryCompetencyId).toBeNull();
    const { rows: audits } = await f.pool.query(
      "SELECT details FROM audit_events WHERE \"entityType\"='capability_action'"
    );
    expect(audits).toHaveLength(6);
    expect(audits.every((row) => typeof row.details.skillItemId === "number")).toBe(true);
    expect(JSON.stringify(audits)).not.toMatch(/Private|description|title/);
  });
  it("does not transfer a waiting private development command to an employee reusing the account name", async () => {
    const subject = await f.agent("subject");
    const before = {
      actions: (await f.pool.query("SELECT * FROM capability_development_actions ORDER BY id"))
        .rows,
      audits: (await f.pool.query("SELECT * FROM audit_events ORDER BY id")).rows,
    };
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    const pending = subject
      .post("/api/capability/actions")
      .send({
        careerTargetId: null,
        criterionId: null,
        reviewId: null,
        skillItemId: null,
        title: "Do not transfer this private draft",
        description: "Owned fictional identity-reuse regression",
        dueDate: null,
      })
      .then((result) => result);
    try {
      try {
        await waitForEmployeeWaiters(1);
        await blocker.query("UPDATE employees SET namecode='former-subject' WHERE id=1");
        await blocker.query("UPDATE employees SET namecode='subject' WHERE id=5");
      } finally {
        await blocker.query("COMMIT");
        blocker.release();
      }
      expect((await pending).status).toBe(403);
      expect({
        actions: (await f.pool.query("SELECT * FROM capability_development_actions ORDER BY id"))
          .rows,
        audits: (await f.pool.query("SELECT * FROM audit_events ORDER BY id")).rows,
      }).toEqual(before);
    } finally {
      await pending.catch(() => undefined);
      await f.pool.query("UPDATE employees SET namecode='replacement' WHERE id=5");
      await f.pool.query("UPDATE employees SET namecode='subject' WHERE id=1");
    }
  });
  it.each(["category", "item", "category_drift"])(
    "rechecks catalogue %s after an observed category-lock wait",
    async (change) => {
      const subject = await f.agent("subject");
      const categories = await f.database
        .insert(capabilitySkillCategories)
        .values([
          { name: `Lock wait ${change}`, createdByEmployeeId: 4 },
          { name: `Replacement ${change}`, createdByEmployeeId: 4 },
        ])
        .returning();
      const categoryId = categories[0]!.id;
      const [{ id: skillItemId }] = await f.database
        .insert(capabilitySkillItems)
        .values({
          categoryId,
          name: `Lock wait ${change}`,
          description: "Synthetic",
          createdByEmployeeId: 4,
        })
        .returning();
      const blocker = await f.pool.connect();
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM employees WHERE id=4 FOR UPDATE");
      await blocker.query("SELECT id FROM capability_skill_categories WHERE id=$1 FOR UPDATE", [
        categoryId,
      ]);
      const pending = subject
        .post("/api/capability/actions")
        .send({
          careerTargetId: null,
          criterionId: null,
          reviewId: null,
          skillItemId,
          title: `Must not persist ${change}`,
          description: "Private wait draft",
          dueDate: null,
        })
        .then((result) => result);
      try {
        let waiters = 0;
        for (let attempt = 0; attempt < 150 && !waiters; attempt++) {
          const result = await f.pool.query(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=$1 AND wait_event_type='Lock' AND cardinality(pg_blocking_pids(pid))>0 AND query LIKE '%from \"capability_skill_categories\"%for share%'",
            [f.schemaName]
          );
          waiters = result.rows[0].n;
          if (!waiters) await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(waiters).toBe(1);
        if (change === "category")
          await blocker.query("UPDATE capability_skill_categories SET active=false WHERE id=$1", [
            categoryId,
          ]);
        else if (change === "item")
          await blocker.query("UPDATE capability_skill_items SET active=false WHERE id=$1", [
            skillItemId,
          ]);
        else {
          await blocker.query("SELECT id FROM capability_skill_categories WHERE id=$1 FOR UPDATE", [
            categories[1]!.id,
          ]);
          await blocker.query('UPDATE capability_skill_items SET "categoryId"=$1 WHERE id=$2', [
            categories[1]!.id,
            skillItemId,
          ]);
        }
      } finally {
        await blocker.query("COMMIT");
        blocker.release();
      }
      const result = await pending;
      expect(result.status).toBe(409);
      expect(result.body.code).toBe(
        change === "category_drift" ? "catalogue_changed" : "skill_archived"
      );
      expect(
        (
          await f.pool.query(
            'SELECT id FROM capability_development_actions WHERE "skillItemId"=$1',
            [skillItemId]
          )
        ).rows
      ).toEqual([]);
    }
  );
  it("atomically rolls back skill-linked action create and completion when their metadata audit fails", async () => {
    const subject = await f.agent("subject");
    const [{ id: categoryId }] = await f.database
      .insert(capabilitySkillCategories)
      .values({ name: "Skill rollback", createdByEmployeeId: 4 })
      .returning();
    const [{ id: skillItemId }] = await f.database
      .insert(capabilitySkillItems)
      .values({
        categoryId,
        name: "Rollback interest",
        description: "Synthetic",
        createdByEmployeeId: 4,
      })
      .returning();
    const input = {
      careerTargetId: null,
      criterionId: null,
      reviewId: null,
      skillItemId,
      title: "Preserve skill action",
      description: "Private text excluded from audit",
      dueDate: null,
    };
    const action = (await subject.post("/api/capability/actions").send(input).expect(201)).body;
    const read = async () => {
      const rows: Record<string, unknown> = {};
      for (const table of [
        "capability_development_actions",
        "capability_skill_categories",
        "capability_skill_items",
        "capability_employee_skills",
        "employee_competency_awards",
        "competency_reviews",
        "competency_assessments",
        "audit_events",
      ])
        rows[table] = (await f.pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows;
      rows.primary = (await f.pool.query('SELECT "competencyId" FROM employees WHERE id=1')).rows;
      return rows;
    };
    const before = await read();
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION fixture_skill_audit_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.\"entityType\"='capability_action' THEN RAISE EXCEPTION USING MESSAGE='private skill audit failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_skill_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fixture_skill_audit_function()"
    );
    try {
      await subject
        .post("/api/capability/actions")
        .send({ ...input, title: "Must roll back skill create" })
        .expect(500);
      expect(await read()).toEqual(before);
      await subject
        .patch(`/api/capability/actions/${action.id}`)
        .send({ state: "completed", version: 1 })
        .expect(500);
      expect(await read()).toEqual(before);
    } finally {
      await f.pool.query("DROP TRIGGER fixture_skill_audit ON audit_events");
    }
    expect((await subject.get("/api/capability/me").expect(200)).body.actions).toContainEqual(
      action
    );
  });
  it("creates own career targets without duplicate active target records", async () => {
    const framework = await f.target();
    const subject = await f.agent("subject");
    const value = { competencyId: framework.competencyId, targetDate: "2027-02-28" };
    const created = (await subject.post("/api/capability/targets").send(value).expect(201)).body;
    expect(created).toMatchObject({
      employeeId: 1,
      competencyId: framework.competencyId,
      targetDate: value.targetDate,
      state: "active",
      version: 1,
    });
    await subject
      .post("/api/capability/targets")
      .send(value)
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("target_exists"));
    const archived = (
      await subject
        .patch(`/api/capability/targets/${created.id}`)
        .send({ state: "archived", targetDate: null, version: 1 })
        .expect(200)
    ).body;
    await subject.post("/api/capability/targets").send(value).expect(409);
    await subject
      .patch(`/api/capability/targets/${created.id}`)
      .send({ state: "active", targetDate: value.targetDate, version: 1 })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("stale_version"));
    const active = (
      await subject
        .patch(`/api/capability/targets/${created.id}`)
        .send({ state: "active", targetDate: value.targetDate, version: archived.version })
        .expect(200)
    ).body;
    expect(active.id).toBe(created.id);
    expect(active.version).toBe(3);

    const me = (await subject.get("/api/capability/me").expect(200)).body;
    expect(me.targets).toContainEqual(
      expect.objectContaining({
        ...active,
        expectations: {
          state: "configured",
          framework: expect.objectContaining({ id: framework.id, snapshot: framework.snapshot }),
        },
      })
    );
    expect(me).toMatchObject({
      employeeId: 1,
      activeAwards: [],
      primaryCompetencyId: null,
      reviews: [],
    });
    expect(Number.isFinite(Date.parse(me.asAt))).toBe(true);
    const { rows: rows } = await f.pool.query<RowDataPacket>(
      'SELECT id FROM capability_career_targets WHERE "employeeId"=1 AND "competencyId"=$1',
      [framework.competencyId]
    );
    expect(rows).toEqual([{ id: created.id }]);
    for (const username of ["reviewer", "lead", "admin", "manager"])
      await (
        await f.agent(username)
      )
        .patch(`/api/capability/targets/${created.id}`)
        .send({ state: "archived", targetDate: null, version: 3 })
        .expect(404);
    for (const bad of [
      { ...value, employeeId: 5 },
      { ...value, competencyId: "101" },
      { ...value, targetDate: "2027-02-29" },
    ])
      await subject.post("/api/capability/targets").send(bad).expect(400);
    for (const id of ["01", "1x", "1e2", "0", "-1"])
      await subject
        .patch(`/api/capability/targets/${id}`)
        .send({ state: "active", targetDate: null, version: 3 })
        .expect(400);
    await f.pool.query(
      "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (9901,'Unconfigured target',10)"
    );
    const empty = (
      await subject
        .post("/api/capability/targets")
        .send({ competencyId: 9901, targetDate: null })
        .expect(201)
    ).body;
    expect((await subject.get("/api/capability/me")).body.targets).toContainEqual(
      expect.objectContaining({
        id: empty.id,
        expectations: { state: "not_configured", framework: null },
      })
    );
    const concurrent = await f.target();
    const results = await Promise.all([
      subject
        .post("/api/capability/targets")
        .send({ competencyId: concurrent.competencyId, targetDate: null }),
      (await f.agent("subject"))
        .post("/api/capability/targets")
        .send({ competencyId: concurrent.competencyId, targetDate: null }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    await request(f.app("subject")).get("/api/capability/me").expect(401);
  });
  it("shows not assessed when criterion evidence is not comparable", async () => {
    const subject = await f.agent("subject");
    const reviewer = await f.agent("reviewer");
    const lead = await f.agent("lead");
    const old = await f.reviewerSubmitted(1);
    const rejected = await lead
      .post(`/api/capability/reviews/${old.id}/decision`)
      .send({
        decision: "reject",
        reason: "Historical observation, not recognition",
        version: old.version,
      })
      .expect(200);
    const framework = await f.target();
    const target = (
      await subject
        .post("/api/capability/targets")
        .send({ competencyId: framework.competencyId, targetDate: null })
        .expect(201)
    ).body;
    const targetFromMe = async () =>
      (await subject.get("/api/capability/me").expect(200)).body.targets.find(
        (t: { id: number }) => t.id === target.id
      );
    let projected = await targetFromMe();
    expect(projected.gaps).toEqual([
      {
        criterionId: f.criterion.id,
        gap: { state: "below_target", targetRank: 2, rank: 1 },
        reviewerObservation: {
          phase: "approver",
          rank: 1,
          reviewId: old.id,
          reviewState: "rejected",
          submittedAt: rejected.body.decidedAt,
        },
        selfObservation: expect.objectContaining({
          phase: "self",
          rank: 1,
          reviewId: old.id,
          reviewState: "rejected",
        }),
      },
    ]);
    const draft = await f.selfSubmitted(framework.competencyId);
    await reviewer
      .put(`/api/capability/reviews/${draft.id}/reviewer`)
      .send({ version: draft.version, answers: f.answers(2, "Private draft MUST NOT feed gaps") })
      .expect(200);
    expect((await targetFromMe()).gaps[0].reviewerObservation.reviewId).toBe(old.id);
    const recent = await f.reviewerSubmitted(2);
    await subject
      .post(`/api/capability/reviews/${recent.id}/withdraw`)
      .send({ version: recent.version })
      .expect(200);
    projected = await targetFromMe();
    expect(projected.gaps[0]).toMatchObject({
      gap: { state: "below_target", rank: 1 },
      reviewerObservation: { phase: "approver", reviewId: old.id, reviewState: "rejected" },
    });
    await f.pool.query(
      "UPDATE competency_assessments SET answers=$1 WHERE \"reviewId\"=$2 AND phase='reviewer'",
      [JSON.stringify(f.answers(99)), recent.id]
    );
    expect((await targetFromMe()).gaps[0].reviewerObservation.reviewId).toBe(old.id);
    await f.frameworks.updateCriterion(
      f.criterion.id,
      {
        code: "synthetic",
        name: "Changed definition",
        description: "Changed anchors",
        scaleVersionId: f.scale.id,
        anchors: [
          { rank: 1, text: "Changed supported" },
          { rank: 2, text: "Changed independent" },
        ],
        version: f.criterion.version,
      },
      "lead"
    );
    const changed = await f.target();
    const changedTarget = (
      await subject
        .post("/api/capability/targets")
        .send({ competencyId: changed.competencyId, targetDate: null })
        .expect(201)
    ).body;
    const me = (await subject.get("/api/capability/me").expect(200)).body;
    expect(me.targets.find((t: { id: number }) => t.id === changedTarget.id).gaps).toEqual([
      {
        criterionId: f.criterion.id,
        gap: { state: "not_assessed", rank: null, targetRank: 2 },
        reviewerObservation: null,
        selfObservation: null,
      },
    ]);
    expect(me.activeAwards).toEqual([]);
    expect(me.primaryCompetencyId).toBeNull();
    expect(JSON.stringify(me)).not.toMatch(
      /Private draft MUST|narrative|answers|decisionReason|readyPercentage/
    );
    await f.frameworks.createFramework(
      changed.competencyId,
      { scaleVersionId: f.scale.id, criteria: [{ criterionId: f.criterion.id, targetRank: 1 }] },
      "lead"
    );
    expect(
      (await subject.get("/api/capability/me")).body.targets.find(
        (t: { id: number }) => t.id === changedTarget.id
      ).expectations.framework.id
    ).toBe(changed.id);
    await f.frameworks.retireFramework(changed.id, { version: changed.version }, "lead");
    expect(
      (await subject.get("/api/capability/me")).body.targets.find(
        (t: { id: number }) => t.id === changedTarget.id
      )
    ).toMatchObject({ expectations: { state: "not_configured", framework: null }, gaps: [] });
    const other = (
      await (await f.agent("reviewer")).get("/api/capability/me?employeeId=1").expect(200)
    ).body;
    expect(other).toMatchObject({ employeeId: 2, targets: [], reviews: [] });
  });
  it("keeps personal development actions owner-private", async () => {
    const subject = await f.agent("subject");
    const framework = await f.target();
    const target = (
      await subject
        .post("/api/capability/targets")
        .send({ competencyId: framework.competencyId, targetDate: null })
        .expect(201)
    ).body;
    const input = {
      careerTargetId: target.id,
      criterionId: f.criterion.id,
      reviewId: null,
      title: "  Private action sentinel  ",
      description: "Private development text",
      dueDate: "2027-06-01",
    };
    let action = (await subject.post("/api/capability/actions").send(input).expect(201)).body;
    expect(action).toMatchObject({
      employeeId: 1,
      proposedByEmployeeId: 1,
      reviewId: null,
      state: "planned",
      completedAt: null,
      version: 1,
      title: input.title.trim(),
    });
    const standalone = (
      await subject
        .post("/api/capability/actions")
        .send({ ...input, careerTargetId: null })
        .expect(201)
    ).body;
    expect(standalone.criterionId).toBe(f.criterion.id);
    for (const username of ["reviewer", "lead", "admin", "manager", "replacement"]) {
      const client = await f.agent(username);
      expect(
        JSON.stringify((await client.get("/api/capability/me?employeeId=1").expect(200)).body)
      ).not.toContain("Private action sentinel");
      await client
        .patch(`/api/capability/actions/${action.id}`)
        .send({ title: "Intrusion", state: "completed", version: 1 })
        .expect(404);
      await client.post("/api/capability/actions").send(input).expect(404);
    }
    for (const extra of [
      { employeeId: 5 },
      { proposedByEmployeeId: 2 },
      { state: "completed" },
      { title: " " },
      { title: "x".repeat(201) },
      { description: "x".repeat(4001) },
      { dueDate: "2027-02-29" },
    ])
      await subject
        .post("/api/capability/actions")
        .send({ ...input, ...extra })
        .expect(400);
    const privateCriterion = await f.frameworks.createCriterion(
      10,
      {
        code: "unpublished",
        name: "Private lead criterion",
        description: "Private draft",
        scaleVersionId: f.scale.id,
        anchors: [
          { rank: 1, text: "One" },
          { rank: 2, text: "Two" },
        ],
      },
      "lead"
    );
    await subject
      .post("/api/capability/actions")
      .send({ ...input, careerTargetId: null, criterionId: privateCriterion.id })
      .expect(404);
    await subject
      .patch(`/api/capability/targets/${target.id}`)
      .send({ state: "archived", targetDate: null, version: target.version })
      .expect(200);
    await subject.post("/api/capability/actions").send(input).expect(409);
    for (const state of ["in_progress", "completed", "planned", "completed", "cancelled"]) {
      action = (
        await subject
          .patch(`/api/capability/actions/${action.id}`)
          .send({ state, title: "Private action sentinel edited", version: action.version })
          .expect(200)
      ).body;
      expect(action.completedAt === null).toBe(state !== "completed");
      expect(action.careerTargetId).toBe(target.id);
    }
    await subject
      .patch(`/api/capability/actions/${action.id}`)
      .send({ state: "planned", version: action.version })
      .expect(409);
    await subject
      .patch(`/api/capability/actions/${standalone.id}`)
      .send({ title: "Stale overwrite", version: 99 })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("stale_version"));
    await subject
      .patch(`/api/capability/actions/${standalone.id}`)
      .send({ careerTargetId: null, version: 1 })
      .expect(400);
    expect((await subject.get("/api/capability/me")).body.actions).toContainEqual(action);
    const { rows: audits } = await f.pool.query<RowDataPacket>(
      "SELECT details FROM audit_events WHERE \"entityType\"='capability_action'"
    );
    expect(JSON.stringify(audits)).not.toMatch(/Private action|development text|title|description/);
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION fixture_action_audit_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.\"entityType\"='capability_action' THEN RAISE EXCEPTION USING MESSAGE='private action audit failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_action_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fixture_action_audit_function()"
    );
    try {
      await subject
        .post("/api/capability/actions")
        .send({ ...input, careerTargetId: null, title: "Must roll back" })
        .expect(500)
        .expect(({ body }) => expect(JSON.stringify(body)).not.toContain("private action"));
      const { rows: rows } = await f.pool.query<RowDataPacket>(
        "SELECT id FROM capability_development_actions WHERE title='Must roll back'"
      );
      expect(rows).toEqual([]);
    } finally {
      await f.pool.query("DROP TRIGGER fixture_action_audit ON audit_events");
    }
  });
  it("lets an assigned reviewer propose but not complete an employee action", async () => {
    const subject = await f.agent("subject");
    const reviewer = await f.agent("reviewer");
    const review = await f.selfSubmitted();
    const input = {
      careerTargetId: null,
      criterionId: f.criterion.id,
      reviewId: review.id,
      title: "Review-scoped proposal",
      description: "Proposed practice",
      dueDate: null,
    };
    const action = (await reviewer.post("/api/capability/actions").send(input).expect(201)).body;
    expect(action).toMatchObject({
      employeeId: 1,
      proposedByEmployeeId: 2,
      reviewId: review.id,
      state: "proposed",
      completedAt: null,
      version: 1,
    });
    expect((await subject.get("/api/capability/me")).body.actions).toContainEqual(action);
    for (const username of ["subject", "lead", "admin", "manager", "replacement"])
      await (await f.agent(username)).post("/api/capability/actions").send(input).expect(404);
    for (const state of ["completed", "in_progress", "cancelled"])
      await subject
        .patch(`/api/capability/actions/${action.id}`)
        .send({ state, version: 1 })
        .expect(409);
    await reviewer
      .patch(`/api/capability/actions/${action.id}`)
      .send({ state: "completed", title: "Reviewer overwrite", version: 1 })
      .expect(404);
    for (const extra of [
      { criterionId: null },
      { criterionId: 999999 },
      { careerTargetId: 999999 },
      { skillItemId: 999999 },
    ])
      await reviewer
        .post("/api/capability/actions")
        .send({ ...input, ...extra })
        .expect(404);
    const privateTarget = (
      await subject
        .post("/api/capability/targets")
        .send({ competencyId: review.competencyId, targetDate: null })
        .expect(201)
    ).body;
    await reviewer
      .post("/api/capability/actions")
      .send({ ...input, careerTargetId: privateTarget.id })
      .expect(404);
    const before = await f.pool.query(
      'SELECT * FROM competency_assessments WHERE "reviewId"=$1 ORDER BY id',
      [review.id]
    );
    const accepted = (
      await subject
        .patch(`/api/capability/actions/${action.id}`)
        .send({ state: "planned", title: "Owner accepted practice", version: 1 })
        .expect(200)
    ).body;
    await subject
      .patch(`/api/capability/actions/${action.id}`)
      .send({ state: "proposed", version: accepted.version })
      .expect(409);
    const completed = (
      await subject
        .patch(`/api/capability/actions/${action.id}`)
        .send({ state: "completed", version: accepted.version })
        .expect(200)
    ).body;
    expect(completed.completedAt).not.toBeNull();
    expect(completed.proposedByEmployeeId).toBe(2);
    expect(
      (
        await f.pool.query('SELECT * FROM competency_assessments WHERE "reviewId"=$1 ORDER BY id', [
          review.id,
        ])
      ).rows
    ).toEqual(before.rows);
    const me = (await subject.get("/api/capability/me")).body;
    expect(me.activeAwards).toEqual([]);
    expect(me.primaryCompetencyId).toBeNull();
    const declined = (await reviewer.post("/api/capability/actions").send(input).expect(201)).body;
    await subject
      .patch(`/api/capability/actions/${declined.id}`)
      .send({ state: "declined", version: 1 })
      .expect(200);
    await subject
      .patch(`/api/capability/actions/${declined.id}`)
      .send({ state: "planned", version: 2 })
      .expect(409);
    const draftFramework = await f.target();
    const draft = (
      await subject
        .post("/api/capability/reviews")
        .send({ competencyId: draftFramework.competencyId })
        .expect(201)
    ).body;
    await reviewer
      .post("/api/capability/actions")
      .send({ ...input, reviewId: draft.id })
      .expect(409);
    await subject
      .post(`/api/capability/reviews/${review.id}/withdraw`)
      .send({ version: review.version })
      .expect(200);
    await reviewer.post("/api/capability/actions").send(input).expect(409);
  });
  it("exposes review-linked actions only to that review participants", async () => {
    const subject = await f.agent("subject");
    const reviewer = await f.agent("reviewer");
    const lead = await f.agent("lead");
    const review = await f.selfSubmitted();
    const path = `/api/capability/reviews/${review.id}/actions`;
    const input = {
      careerTargetId: null,
      criterionId: f.criterion.id,
      reviewId: review.id,
      title: "Shared review action sentinel",
      description: "Shared only with current participants",
      dueDate: null,
    };
    const action = (await reviewer.post("/api/capability/actions").send(input).expect(201)).body;
    await subject
      .post("/api/capability/actions")
      .send({ ...input, reviewId: null, title: "Owner-only hidden action sentinel" })
      .expect(201);
    for (const client of [subject, reviewer, lead]) await client.get(path).expect(200, [action]);
    expect(Object.keys(action).sort()).toEqual(
      [
        "id",
        "employeeId",
        "careerTargetId",
        "criterionId",
        "reviewId",
        "skillItemId",
        "proposedByEmployeeId",
        "title",
        "description",
        "dueDate",
        "state",
        "completedAt",
        "version",
      ].sort()
    );
    await f.pool.query("INSERT INTO teams (id,name) VALUES (51,'Scoped fixture team')");
    await f.pool.query('UPDATE employees SET "teamId"=51,"lineManagerId"=6 WHERE id=8');
    await f.appointments.replaceMobilityCoordinators(
      [{ employeeId: 5, departmentIds: [1] }],
      "admin"
    );
    for (const username of ["manager", "admin", "replacement"])
      await (await f.agent(username)).get(`${path}?employeeId=1`).expect(404);
    const other = await f.selfSubmitted();
    await reviewer.get(`/api/capability/reviews/${other.id}/actions`).expect(200, []);
    const replacement = await f.agent("replacement");
    const reassigned = (
      await lead
        .post(`/api/capability/reviews/${review.id}/reassign`)
        .send({ reviewerEmployeeId: 5, reason: "New review assignment", version: review.version })
        .expect(200)
    ).body;
    await reviewer.get(path).expect(404);
    await reviewer.post("/api/capability/actions").send(input).expect(404);
    await replacement.get(path).expect(200, [action]);
    const ownReviewer = (await reviewer.get("/api/capability/me").expect(200)).body;
    expect(ownReviewer.actions).toEqual([]);
    await subject
      .post(`/api/capability/reviews/${review.id}/withdraw`)
      .send({ version: reassigned.version })
      .expect(200);
    for (const client of [subject, replacement, lead]) await client.get(path).expect(200, [action]);
    await replacement.post("/api/capability/actions").send(input).expect(409);
    await reviewer.get(path).expect(404);
    for (const id of ["01", "0", "-2", "1x"])
      await subject.get(`/api/capability/reviews/${id}/actions`).expect(400);
    await request(f.app("subject")).get(path).expect(401);
  });
  it("rolls back target and action content versions completion and audits together", async () => {
    const subject = await f.agent("subject");
    const reviewer = await f.agent("reviewer");
    const framework = await f.target();
    const review = await f.selfSubmitted();
    const target = (
      await subject
        .post("/api/capability/targets")
        .send({ competencyId: framework.competencyId, targetDate: null })
        .expect(201)
    ).body;
    const input = {
      careerTargetId: null,
      criterionId: null,
      reviewId: null,
      title: "Keep original owner text",
      description: "Keep original description",
      dueDate: null,
    };
    const action = (await subject.post("/api/capability/actions").send(input).expect(201)).body;
    const another = await f.target();
    const read = async () => {
      const rows: Record<string, unknown> = {};
      for (const table of [
        "capability_career_targets",
        "capability_development_actions",
        "competency_reviews",
        "competency_assessments",
        "employee_competency_awards",
        "audit_events",
      ])
        rows[table] = (await f.pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows;
      rows.primary = (await f.pool.query('SELECT "competencyId" FROM employees WHERE id=1')).rows;
      return rows;
    };
    const before = await read();
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION fixture_development_audit_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.\"entityType\" IN ('capability_target','capability_action') THEN RAISE EXCEPTION USING MESSAGE='private audit failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_development_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fixture_development_audit_function()"
    );
    try {
      await subject
        .post("/api/capability/targets")
        .send({ competencyId: another.competencyId, targetDate: null })
        .expect(500);
      expect(await read()).toEqual(before);
      await subject
        .patch(`/api/capability/targets/${target.id}`)
        .send({ state: "archived", targetDate: "2027-10-12", version: 1 })
        .expect(500);
      expect(await read()).toEqual(before);
      await subject
        .post("/api/capability/actions")
        .send({ ...input, title: "Failed entered title" })
        .expect(500);
      expect(await read()).toEqual(before);
      await reviewer
        .post("/api/capability/actions")
        .send({ ...input, reviewId: review.id, criterionId: f.criterion.id })
        .expect(500);
      expect(await read()).toEqual(before);
      await subject
        .patch(`/api/capability/actions/${action.id}`)
        .send({
          state: "completed",
          title: "Failed entered title",
          description: "Failed entered description",
          version: 1,
        })
        .expect(500);
      expect(await read()).toEqual(before);
    } finally {
      await f.pool.query("DROP TRIGGER fixture_development_audit ON audit_events");
    }
    expect((await subject.get("/api/capability/me")).body.actions).toContainEqual(action);
    await subject
      .patch(`/api/capability/actions/${action.id}`)
      .send({ state: "completed", title: "Retry entered title", version: 1 })
      .expect(200);
  });
  it("serialises concurrent owner updates and preserves the stale writer text", async () => {
    const subject = await f.agent("subject");
    const second = await f.agent("subject");
    const action = (
      await subject
        .post("/api/capability/actions")
        .send({
          careerTargetId: null,
          criterionId: null,
          reviewId: null,
          title: "Initial",
          description: "Initial description",
          dueDate: null,
        })
        .expect(201)
    ).body;
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    const first = subject
      .patch(`/api/capability/actions/${action.id}`)
      .send({ version: 1, title: "First entered text", state: "completed" })
      .then((r) => r);
    const other = second
      .patch(`/api/capability/actions/${action.id}`)
      .send({ version: 1, title: "Second entered text", state: "in_progress" })
      .then((r) => r);
    try {
      await waitForEmployeeWaiters(2);
    } finally {
      await blocker.query("COMMIT");
      blocker.release();
    }
    const results = await Promise.all([first, other]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results.find((r) => r.status === 200)!;
    expect(results.find((r) => r.status === 409)!.body.code).toBe("stale_version");
    expect((await subject.get("/api/capability/me")).body.actions).toContainEqual(winner.body);
    const { rows: audits } = await f.pool.query<RowDataPacket>(
      "SELECT details FROM audit_events WHERE \"entityType\"='capability_action' AND \"entityId\"=$1 AND action='action_updated'",
      [action.id]
    );
    expect(audits).toHaveLength(1);
  });
  it("rechecks assignment after real lock waits for both linked reads and proposals", async () => {
    const subject = await f.agent("subject");
    const reviewer = await f.agent("reviewer");
    const lead = await f.agent("lead");
    const review = await f.selfSubmitted();
    const path = `/api/capability/reviews/${review.id}/actions`;
    const input = {
      careerTargetId: null,
      criterionId: f.criterion.id,
      reviewId: review.id,
      title: "Retained proposal",
      description: "Retained private proposal",
      dueDate: null,
    };
    const action = (await reviewer.post("/api/capability/actions").send(input).expect(201)).body;
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=5 FOR UPDATE");
    const reassignment = lead
      .post(`/api/capability/reviews/${review.id}/reassign`)
      .send({ version: review.version, reviewerEmployeeId: 5, reason: "In-flight reassignment" })
      .then((r) => r);
    let read: Promise<request.Response> | undefined;
    let proposal: Promise<request.Response> | undefined;
    try {
      await waitForEmployeeWaiters(1);
      read = reviewer.get(path).then((r) => r);
      proposal = (await f.agent("reviewer"))
        .post("/api/capability/actions")
        .send({ ...input, title: "Must not persist after reassignment" })
        .then((r) => r);
      await waitForEmployeeWaiters(3);
    } finally {
      await blocker.query("COMMIT");
      blocker.release();
    }
    expect((await reassignment).status).toBe(200);
    expect((await read!).status).toBe(404);
    expect((await proposal!).status).toBe(404);
    await (await f.agent("replacement")).get(path).expect(200, [action]);
    const { rows: rows } = await f.pool.query<RowDataPacket>(
      'SELECT id FROM capability_development_actions WHERE "reviewId"=$1',
      [review.id]
    );
    expect(rows).toEqual([{ id: action.id }]);
    expect((await subject.get("/api/capability/me")).body.actions).toContainEqual(action);
  });
  it("refreshes own data using one repeatable read snapshot across a concurrent commit", async () => {
    const subject = await f.agent("subject");
    const framework = await f.target();
    const target = (
      await subject
        .post("/api/capability/targets")
        .send({ competencyId: framework.competencyId, targetDate: null })
        .expect(201)
    ).body;
    const action = (
      await subject
        .post("/api/capability/actions")
        .send({
          careerTargetId: target.id,
          criterionId: null,
          reviewId: null,
          title: "Before snapshot",
          description: "Snapshot test",
          dueDate: null,
        })
        .expect(201)
    ).body;
    const ownedUrl = new URL(url!);
    ownedUrl.pathname = `/${f.schemaName}`;
    let committed = false;
    // The logger gates timing only. Every read and the independent concurrent
    // transaction execute on real PostgreSQL; no result or driver call is mocked.
    const database = f.snapshotDatabase(f.pool, (query) => {
      if (committed || !query.includes('from "capability_career_targets"')) return;
      committed = true;
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
        import { Client } from 'pg';
        const connection = new Client({ connectionString: process.argv[1] }); await connection.connect();
        try {
          await connection.query("BEGIN");
          await connection.query("UPDATE capability_career_targets SET \\"targetDate\\"=$1,version=version+1 WHERE id=$2", ['2027-12-01', Number(process.argv[2])]);
          await connection.query("UPDATE capability_development_actions SET title=$1,version=version+1 WHERE id=$2", ['After snapshot', Number(process.argv[3])]);
          await connection.query("COMMIT");
        } finally { await connection.end(); }
      `,
          ownedUrl.toString(),
          String(target.id),
          String(action.id),
        ],
        { cwd: process.cwd(), stdio: "pipe", timeout: 10000 }
      );
    });
    const client = request.agent(f.app("subject", undefined, { database }));
    await client
      .post("/api/auth/login")
      .send({ username: "subject", password: "fixture" })
      .expect(200);
    const snapshot = (await client.get("/api/capability/me").expect(200)).body;
    expect(committed).toBe(true);
    expect(snapshot.targets.find((t: { id: number }) => t.id === target.id)).toMatchObject({
      version: 1,
      targetDate: null,
    });
    expect(snapshot.actions).toContainEqual(action);
    const refreshed = (await client.get("/api/capability/me").expect(200)).body;
    expect(refreshed.targets.find((t: { id: number }) => t.id === target.id)).toMatchObject({
      version: 2,
      targetDate: "2027-12-01",
    });
    expect(refreshed.actions.find((a: { id: number }) => a.id === action.id)).toMatchObject({
      version: 2,
      title: "After snapshot",
    });
  });
  it("refreshes exact awards and primary independently of submitted gaps and completed actions", async () => {
    const subject = await f.agent("subject");
    const lead = await f.agent("lead");
    const reviewer = await f.agent("reviewer");
    const review = await f.reviewerSubmitted(1);
    const target = (
      await subject
        .post("/api/capability/targets")
        .send({ competencyId: review.competencyId, targetDate: null })
        .expect(201)
    ).body;
    const proposal = (
      await reviewer
        .post("/api/capability/actions")
        .send({
          careerTargetId: null,
          criterionId: f.criterion.id,
          reviewId: review.id,
          title: "Completion is not an award",
          description: "No qualification effect",
          dueDate: null,
        })
        .expect(201)
    ).body;
    await subject
      .patch(`/api/capability/actions/${proposal.id}`)
      .send({ version: 1, state: "planned" })
      .expect(200);
    await subject
      .patch(`/api/capability/actions/${proposal.id}`)
      .send({ version: 2, state: "completed" })
      .expect(200);
    const approved = (
      await lead
        .post(`/api/capability/reviews/${review.id}/decision`)
        .send({
          decision: "approve",
          reason: "Explicit below-target discretion",
          makePrimary: true,
          version: review.version,
        })
        .expect(200)
    ).body;
    let me = (await subject.get("/api/capability/me").expect(200)).body;
    expect(me.activeAwards).toContainEqual(approved.award);
    expect(me.primaryCompetencyId).toBe(review.competencyId);
    expect(me.targets.find((t: { id: number }) => t.id === target.id).gaps[0]).toMatchObject({
      gap: { state: "below_target", rank: 1 },
      reviewerObservation: { reviewId: review.id, reviewState: "approved" },
    });
    await lead
      .post(`/api/capability/awards/${approved.award.id}/revoke`)
      .send({
        version: approved.award.version,
        reason: "Explicit revocation",
        replacementAwardId: null,
      })
      .expect(200);
    me = (await subject.get("/api/capability/me").expect(200)).body;
    expect(me.activeAwards).toEqual([]);
    expect(me.primaryCompetencyId).toBeNull();
    expect(
      me.targets.find((t: { id: number }) => t.id === target.id).gaps[0].reviewerObservation
        .reviewId
    ).toBe(review.id);
    expect(me.reviews).toContainEqual(
      expect.objectContaining({ id: review.id, state: "approved" })
    );
    expect(JSON.stringify(me)).not.toContain("Explicit below-target discretion");
  });
  it("does not substitute self or another employee scores and rejects incompatible scales", async () => {
    const subject = await f.agent("subject");
    const reviewer = await f.agent("reviewer");
    const criterion = await f.frameworks.createCriterion(
      10,
      {
        code: "separate",
        name: "Separate published criterion",
        description: "Different identity",
        scaleVersionId: f.scale.id,
        anchors: [
          { rank: 1, text: "Supported" },
          { rank: 2, text: "Independent" },
        ],
      },
      "lead"
    );
    const base = await f.target();
    const draft = await f.frameworks.createFramework(
      base.competencyId,
      { scaleVersionId: f.scale.id, criteria: [{ criterionId: criterion.id, targetRank: 2 }] },
      "lead"
    );
    const framework = await f.frameworks.publishFramework(
      draft.id,
      { version: draft.version },
      "lead"
    );
    const target = (
      await subject
        .post("/api/capability/targets")
        .send({ competencyId: base.competencyId, targetDate: null })
        .expect(201)
    ).body;
    const review = (
      await subject
        .post("/api/capability/reviews")
        .send({ competencyId: base.competencyId })
        .expect(201)
    ).body;
    const answers = [
      { criterionId: criterion.id, rank: 2, narrative: "Separate synthetic evidence", links: [] },
    ];
    const saved = (
      await subject
        .put(`/api/capability/reviews/${review.id}/self`)
        .send({ version: review.version, answers })
        .expect(200)
    ).body;
    const submitted = (
      await subject
        .post(`/api/capability/reviews/${review.id}/self/submit`)
        .send({ version: saved.version })
        .expect(200)
    ).body;
    const {
      rows: [insert],
    } = await f.pool.query<import("pg").QueryResultRow>(
      'INSERT INTO competency_reviews ("employeeId","competencyId","frameworkVersionId","reviewerEmployeeId","approverEmployeeId",state,"createdByEmployeeId") VALUES (5,$1,$2,2,3,\'reviewer_submitted\',1) RETURNING id',
      [base.competencyId, framework.id]
    );
    await f.pool.query(
      'INSERT INTO competency_assessments ("reviewId",phase,"authorEmployeeId",answers,"submittedAt","createdByEmployeeId") VALUES ($1,\'reviewer\',2,$2,CURRENT_TIMESTAMP,1)',
      [insert.id, JSON.stringify(answers)]
    );
    const ownTarget = async () =>
      (await subject.get("/api/capability/me").expect(200)).body.targets.find(
        (t: { id: number }) => t.id === target.id
      );
    expect((await ownTarget()).gaps[0]).toMatchObject({
      gap: { state: "not_assessed", rank: null },
      reviewerObservation: null,
      selfObservation: { phase: "self", rank: 2, reviewId: review.id },
    });
    const reviewerSaved = (
      await reviewer
        .put(`/api/capability/reviews/${review.id}/reviewer`)
        .send({ version: submitted.version, answers: [{ ...answers[0], rank: 1 }] })
        .expect(200)
    ).body;
    await reviewer
      .post(`/api/capability/reviews/${review.id}/reviewer/submit`)
      .send({ version: reviewerSaved.version })
      .expect(200);
    expect((await ownTarget()).gaps[0]).toMatchObject({
      gap: { state: "below_target", rank: 1 },
      reviewerObservation: { reviewId: review.id },
    });
    // Fixture-only incompatible source scale, isolating that comparison from
    // criterion identity/revision. Never mutate published snapshots in an API.
    const targetBase = await f.target();
    const targetDraft = await f.frameworks.createFramework(
      targetBase.competencyId,
      { scaleVersionId: f.scale.id, criteria: [{ criterionId: criterion.id, targetRank: 2 }] },
      "lead"
    );
    const targetFramework = await f.frameworks.publishFramework(
      targetDraft.id,
      { version: targetDraft.version },
      "lead"
    );
    await f.pool.query("UPDATE competency_framework_versions SET snapshot=$1 WHERE id=$2", [
      JSON.stringify({ ...framework.snapshot, scaleVersionId: f.scale.id + 10000 }),
      framework.id,
    ]);
    const separate = (
      await subject
        .post("/api/capability/targets")
        .send({ competencyId: targetBase.competencyId, targetDate: null })
        .expect(201)
    ).body;
    expect(
      (await subject.get("/api/capability/me")).body.targets.find(
        (t: { id: number }) => t.id === separate.id
      )
    ).toMatchObject({
      expectations: { framework: { id: targetFramework.id } },
      gaps: [
        {
          criterionId: criterion.id,
          gap: { state: "not_assessed", rank: null },
          reviewerObservation: null,
          selfObservation: null,
        },
      ],
    });
  });
  it("rejects malformed action mutations and rechecks an actor disabled while waiting", async () => {
    const subject = await f.agent("subject");
    const input = {
      careerTargetId: null,
      criterionId: null,
      reviewId: null,
      title: "Preserve on failure",
      description: "Original",
      dueDate: null,
    };
    const action = (await subject.post("/api/capability/actions").send(input).expect(201)).body;
    for (const value of [
      { version: 1 },
      { version: "1", title: "No" },
      { version: 0, title: "No" },
      { version: 1, state: ["completed"] },
      { version: 1, state: "__proto__" },
      { version: 1, completedAt: "2027-01-01" },
      { version: 1, employeeId: 5 },
      { version: 1, proposedByEmployeeId: 2 },
      { version: 1, reviewId: 999 },
      { version: 1, dueDate: "2027-01-01T00:00:00Z" },
      { version: 1, title: "x".repeat(201) },
    ])
      await subject.patch(`/api/capability/actions/${action.id}`).send(value).expect(400);
    for (const username of ["roleless", "disabled"]) {
      const client = await f.agent(username);
      await client.get("/api/capability/me").expect(403);
      await client.post("/api/capability/actions").send(input).expect(403);
      await client
        .patch(`/api/capability/actions/${action.id}`)
        .send({ version: 1, state: "completed" })
        .expect(403);
    }
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    const pending = subject
      .patch(`/api/capability/actions/${action.id}`)
      .send({ version: 1, state: "completed", title: "Must not apply" })
      .then((r) => r);
    try {
      await waitForEmployeeWaiters(1);
      await blocker.query("UPDATE employees SET disabled=true WHERE id=1");
    } finally {
      await blocker.query("COMMIT");
      blocker.release();
    }
    try {
      expect((await pending).status).toBe(403);
    } finally {
      await f.pool.query("UPDATE employees SET disabled=false WHERE id=1");
    }
    expect((await subject.get("/api/capability/me")).body.actions).toContainEqual(action);
  });
  it("does not present a legacy primary pointer as recognised without an active exact award", async () => {
    const framework = await f.target();
    const subject = await f.agent("subject");
    await f.pool.query('UPDATE employees SET "competencyId"=$1 WHERE id=1', [
      framework.competencyId,
    ]);
    try {
      const me = (await subject.get("/api/capability/me").expect(200)).body;
      expect(me.activeAwards).toEqual([]);
      expect(me.primaryCompetencyId).toBeNull();
      const { rows: rows } = await f.pool.query<RowDataPacket>(
        'SELECT "competencyId" FROM employees WHERE id=1'
      );
      expect(rows[0]!.competencyId).toBe(framework.competencyId);
    } finally {
      await f.pool.query('UPDATE employees SET "competencyId"=NULL WHERE id=1');
    }
  });
});
