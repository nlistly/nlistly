import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { capabilityDevelopmentRoutes } from "../capabilityDevelopmentRoutes.js";
import { CapabilityError } from "../capabilityError.js";
import { createCapabilityDevelopmentStore } from "../../../db/capability/capabilityDevelopment.js";
import { capabilityDevelopmentActions } from "../../../db/schema.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import type { db } from "../../../db/index.js";

vi.mock("../../../db/index.js", () => ({ db: undefined }));

const input = {
  careerTargetId: null,
  criterionId: null,
  reviewId: null,
  title: "Private learning action",
  description: "Private practice notes",
  dueDate: null,
};
function fixture() {
  const memory = memoryDatabase({
    capability_skill_categories: [{ id: 100, name: "Software", active: true, version: 1 }],
    capability_skill_items: [
      {
        id: 200,
        categoryId: 100,
        name: "TypeScript",
        description: "",
        active: true,
        version: 1,
      },
    ],
    employees: ["owner", "reviewer", "lead", "manager", "admin", "disabled", "roleless"].map(
      (name, index) => ({
        id: index + 1,
        namecode: name,
        firstName: "Synthetic",
        lastName: name,
        securityRole: name === "roleless" ? null : name === "admin" ? "admin" : "user",
        disabled: name === "disabled",
        competencyId: null,
        lineManagerId: index === 0 ? 4 : null,
      })
    ),
  });
  const insert = memory.database.insert.bind(memory.database);
  vi.spyOn(memory.database, "insert").mockImplementation((table) => {
    const writer = insert(table);
    return table === capabilityDevelopmentActions
      ? {
          values(value) {
            const defaults = { version: 1, completedAt: null };
            return writer.values(
              Array.isArray(value)
                ? value.map((row) => ({ ...defaults, ...row }))
                : { ...defaults, ...value }
            );
          },
        }
      : writer;
  });
  const store = createCapabilityDevelopmentStore(memory.database as unknown as typeof db);
  function app(username = "owner") {
    const app = express();
    app.use(express.json());
    app.use(
      "/api/capability",
      capabilityDevelopmentRoutes(store, () => username)
    );
    app.use(
      (
        error: unknown,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction
      ) => {
        if (error instanceof CapabilityError)
          res.status(error.status).json({ code: error.code, error: error.message });
        else res.status(500).json({ error: "Unexpected fixture failure" });
      }
    );
    return app;
  }
  return { ...memory, store, app };
}

describe("development action catalogue context through the real store and HTTP router", () => {
  it.each(["item", "category", "missing"])(
    "rejects a new action for an unavailable catalogue %s",
    async (unavailable) => {
      const f = fixture();
      if (unavailable === "item") f.rows.capability_skill_items![0]!.active = false;
      if (unavailable === "category") f.rows.capability_skill_categories![0]!.active = false;
      const result = await request(f.app())
        .post("/api/capability/actions")
        .send({ ...input, skillItemId: unavailable === "missing" ? 999 : 200 })
        .expect(unavailable === "missing" ? 404 : 409);
      expect(result.body.code).toBe(unavailable === "missing" ? "not_found" : "skill_archived");
      expect(f.operations.some((op) => ["insert", "update", "delete"].includes(op.kind))).toBe(
        false
      );
    }
  );
  it.each(["200", 0, -1, 1.5, true, [], {}, 4294967296].map((skillItemId) => ({ skillItemId })))(
    "rejects malformed literal skill ID $skillItemId",
    async ({ skillItemId }) => {
      const f = fixture();
      await request(f.app())
        .post("/api/capability/actions")
        .send({ ...input, skillItemId })
        .expect(400);
      expect(f.operations).toEqual([]);
    }
  );
  it("keeps skill context exclusive from competency and review context, without probing those resources", async () => {
    const f = fixture();
    for (const extra of [
      { careerTargetId: 60 },
      { criterionId: 30 },
      { careerTargetId: 60, criterionId: 30 },
    ])
      await request(f.app())
        .post("/api/capability/actions")
        .send({ ...input, ...extra, skillItemId: 200 })
        .expect(400);
    await request(f.app("reviewer"))
      .post("/api/capability/actions")
      .send({ ...input, reviewId: 50, criterionId: 30, skillItemId: 200 })
      .expect(404);
    expect(f.operations).toEqual([]);
    await request(f.app())
      .post("/api/capability/actions")
      .send({ ...input, skillItemId: null })
      .expect(201);
    expect(f.operations.some((op) => op.table.startsWith("capability_skill_"))).toBe(false);
  });
  it("keeps personal skill actions owner-private and rejects association changes on PATCH", async () => {
    const f = fixture();
    const created = (
      await request(f.app())
        .post("/api/capability/actions")
        .send({ ...input, skillItemId: 200 })
        .expect(201)
    ).body;
    for (const username of ["reviewer", "lead", "manager", "admin"]) {
      const result = (
        await request(f.app(username)).get("/api/capability/me?employeeId=1").expect(200)
      ).body;
      expect(result.actions).toEqual([]);
      expect(JSON.stringify(result)).not.toMatch(/Private|skillItemId/);
      await request(f.app(username))
        .patch(`/api/capability/actions/${created.id}`)
        .send({ state: "completed", version: 1 })
        .expect(404);
    }
    for (const skillItemId of [null, 200, 201])
      await request(f.app())
        .patch(`/api/capability/actions/${created.id}`)
        .send({ skillItemId, version: 1 })
        .expect(400);
    for (const username of ["disabled", "roleless"])
      await request(f.app(username))
        .post("/api/capability/actions")
        .send({ ...input, skillItemId: 200 })
        .expect(403);
    expect((await request(f.app()).get("/api/capability/me").expect(200)).body.actions).toEqual([
      created,
    ]);
  });
  it("preserves review-criterion proposals with explicit null skill context and never includes personal skill actions in review reads", async () => {
    const f = fixture();
    f.rows.competency_framework_versions = [
      { id: 40, snapshot: { criteria: [{ criterionId: 30 }] } },
    ];
    f.rows.competency_reviews = [
      {
        id: 50,
        employeeId: 1,
        reviewerEmployeeId: 2,
        approverEmployeeId: 3,
        frameworkVersionId: 40,
        competencyId: 10,
        state: "self_submitted",
        version: 5,
      },
    ];
    const proposed = (
      await request(f.app("reviewer"))
        .post("/api/capability/actions")
        .send({ ...input, skillItemId: null, criterionId: 30, reviewId: 50 })
        .expect(201)
    ).body;
    expect(proposed).toMatchObject({
      employeeId: 1,
      proposedByEmployeeId: 2,
      skillItemId: null,
      criterionId: 30,
      reviewId: 50,
      state: "proposed",
    });
    const own = (
      await request(f.app())
        .post("/api/capability/actions")
        .send({ ...input, skillItemId: 200 })
        .expect(201)
    ).body;
    for (const username of ["owner", "reviewer", "lead"])
      await request(f.app(username))
        .get("/api/capability/reviews/50/actions")
        .expect(200, [proposed]);
    await request(f.app("manager")).get("/api/capability/reviews/50/actions").expect(404);
    const before = structuredClone(f.rows);
    for (const skillItemId of [200, 999])
      await request(f.app("reviewer"))
        .post("/api/capability/actions")
        .send({ ...input, skillItemId, criterionId: 30, reviewId: 50 })
        .expect(404);
    expect(f.rows).toEqual(before);
    await request(f.app("reviewer"))
      .patch(`/api/capability/actions/${own.id}`)
      .send({ state: "completed", version: 1 })
      .expect(404);
  });
  it("rolls back skill action create and completion when metadata audit fails", async () => {
    const f = fixture();
    await f.store.me("owner");
    f.rows.audit_events = [];
    f.rows.capability_development_actions = [];
    const empty = structuredClone(f.rows);
    f.failInsertsInto("audit_events");
    await expect(f.store.createAction({ ...input, skillItemId: 200 }, "owner")).rejects.toThrow(
      "simulated storage failure"
    );
    expect(f.rows).toEqual(empty);
    f.failInsertsInto("");
    const created = await f.store.createAction({ ...input, skillItemId: 200 }, "owner");
    const before = structuredClone(f.rows);
    f.failInsertsInto("audit_events");
    await expect(
      f.store.updateAction(
        created.id,
        {
          title: input.title,
          description: input.description,
          dueDate: null,
          state: "completed",
          version: 1,
        },
        "owner"
      )
    ).rejects.toThrow("simulated storage failure");
    expect(f.rows).toEqual(before);
  });
  it.each(["skill", "interest"])(
    "retains archived links and the employee's %s relationship on completion without changing assessments",
    async (relationship) => {
      const f = fixture();
      f.rows.capability_employee_skills = [
        { id: 400, employeeId: 1, itemId: 200, relationship },
        {
          id: 401,
          employeeId: 2,
          itemId: 200,
          relationship: relationship === "skill" ? "interest" : "skill",
        },
      ];
      const created = (
        await request(f.app())
          .post("/api/capability/actions")
          .send({ ...input, skillItemId: 200 })
          .expect(201)
      ).body;
      f.rows.capability_skill_items![0]!.active = false;
      const untouched = structuredClone({
        employees: f.rows.employees,
        items: f.rows.capability_skill_items,
        categories: f.rows.capability_skill_categories,
        declarations: f.rows.capability_employee_skills,
      });
      const completed = (
        await request(f.app())
          .patch(`/api/capability/actions/${created.id}`)
          .send({
            title: input.title,
            description: input.description,
            dueDate: null,
            state: "completed",
            version: 1,
          })
          .expect(200)
      ).body;
      expect(completed).toMatchObject({ skillItemId: 200, state: "completed", version: 2 });
      expect(Number.isFinite(Date.parse(completed.completedAt))).toBe(true);
      expect((await request(f.app()).get("/api/capability/me").expect(200)).body.actions).toEqual([
        completed,
      ]);
      expect(f.rows.audit_events!.at(-1)).toMatchObject({
        action: "action_updated",
        details: {
          employeeId: 1,
          skillItemId: 200,
          beforeState: "planned",
          state: "completed",
          version: 2,
        },
      });
      expect({
        employees: f.rows.employees,
        items: f.rows.capability_skill_items,
        categories: f.rows.capability_skill_categories,
        declarations: f.rows.capability_employee_skills,
      }).toEqual(untouched);
      expect(
        f.operations
          .filter((op) => ["insert", "update", "delete"].includes(op.kind))
          .map((op) => op.table)
      ).toEqual([
        "capability_development_actions",
        "audit_events",
        "capability_development_actions",
        "audit_events",
      ]);
    }
  );
  it("creates owner-only skill context and metadata audit without granting self-reported skills", async () => {
    const f = fixture();
    const created = await request(f.app())
      .post("/api/capability/actions")
      .send({ ...input, skillItemId: 200 })
      .expect(201);
    expect(created.body).toMatchObject({
      employeeId: 1,
      skillItemId: 200,
      careerTargetId: null,
      criterionId: null,
      reviewId: null,
      proposedByEmployeeId: 1,
      state: "planned",
      completedAt: null,
      version: 1,
    });
    expect((await request(f.app()).get("/api/capability/me").expect(200)).body.actions).toEqual([
      created.body,
    ]);
    expect(f.operations.filter((op) => op.kind === "lock").map((op) => [op.table, op.sql])).toEqual(
      [
        ["employees", "update"],
        ["capability_skill_categories", "share"],
        ["capability_skill_items", "share"],
      ]
    );
    expect(f.rows.audit_events).toEqual([
      expect.objectContaining({
        entityType: "capability_action",
        action: "action_created",
        changedByEmployeeId: 1,
        details: {
          employeeId: 1,
          careerTargetId: null,
          criterionId: null,
          reviewId: null,
          skillItemId: 200,
          state: "planned",
          version: 1,
        },
      }),
    ]);
    expect(JSON.stringify(f.rows.audit_events)).not.toMatch(/Private|title|description/);
    expect(f.operations.filter((op) => op.kind === "insert").map((op) => op.table)).toEqual([
      "capability_development_actions",
      "audit_events",
    ]);
  });
  it("canonically emits null skill context when an older client omits the field", async () => {
    const f = fixture();
    const created = await request(f.app()).post("/api/capability/actions").send(input).expect(201);
    expect(created.body).toMatchObject({
      employeeId: 1,
      careerTargetId: null,
      criterionId: null,
      reviewId: null,
      skillItemId: null,
      state: "planned",
      version: 1,
    });
    expect(f.rows[getTableName(capabilityDevelopmentActions)]![0]!.skillItemId).toBeNull();
    expect((await request(f.app()).get("/api/capability/me").expect(200)).body.actions).toEqual([
      created.body,
    ]);
  });
});
