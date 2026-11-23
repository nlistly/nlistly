import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
import request from "supertest";
import type { RequestHandler } from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createCapabilityPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createRoleClassificationStore } from "../../../db/settings/roleClassification.js";
vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
import { createApp } from "../../../http/app.js";
import type { AdminStore } from "../../../db/settings/admin.js";
import type { EmployeeStore } from "../../../db/people/employees.js";

const authenticate: RequestHandler = (req, _res, next) => {
  req.logIn({ uid: "test-admin", authorizedByGroupSearch: true }, (error) =>
    next(error ?? undefined)
  );
};
async function agent(
  role: "admin" | "manager" | "recruiter" | "user",
  adminStore: Partial<AdminStore>
) {
  const client = request.agent(
    createApp({
      organisationStore: delegatedSdgScopeFixture(),
      authenticate,
      roleLookup: async () => role,
      adminStore: adminStore as AdminStore,
      employeeStore: { findByNamecode: async () => undefined } as unknown as EmployeeStore,
    })
  );
  await client
    .post("/api/auth/login")
    .send({ username: "test-admin", password: "test" })
    .expect(200);
  return client;
}

describe("pay band settings", () => {
  it("renames a pay band", async () => {
    const updatePayBand = vi.fn(async () => ({
      status: "ok" as const,
      record: { id: 9, name: "P6" },
    }));
    const client = await agent("admin", { updatePayBand });
    await client
      .patch("/api/admin/pay-bands/9")
      .send({ name: " P6 " })
      .expect(200, { id: 9, name: "P6" });
    expect(updatePayBand).toHaveBeenCalledWith(9, { name: "P6" }, "test-admin");
  });
  it("deletes unused pay bands but refuses linked roles and employees", async () => {
    const removePayBand = vi
      .fn()
      .mockResolvedValueOnce({ status: "in_use", roleCount: 2, personCount: 3 })
      .mockResolvedValueOnce({ status: "ok" })
      .mockResolvedValueOnce({ status: "not_found" });
    const client = await agent("admin", { removePayBand });
    const blocked = await client.delete("/api/admin/pay-bands/9").expect(409);
    expect(blocked.body.error).toContain("2 roles and 3 employees");
    await client.delete("/api/admin/pay-bands/10").expect(204);
    await client.delete("/api/admin/pay-bands/10").expect(404);
    for (const id of ["0", "-1", "1oops", "1.5"])
      await client.delete(`/api/admin/pay-bands/${id}`).expect(400);
    expect(removePayBand).toHaveBeenCalledTimes(3);
  });
  it.each(["manager", "recruiter", "user"] as const)(
    "keeps pay band settings admin-only for %s",
    async (role) => {
      const write = vi.fn();
      const client = await agent(role, {
        createPayBand: write,
        updatePayBand: write,
        removePayBand: write,
      });
      await client.post("/api/admin/pay-bands").send({ name: "P5" }).expect(403);
      await client.patch("/api/admin/pay-bands/9").send({ name: "P5" }).expect(403);
      await client.delete("/api/admin/pay-bands/9").expect(403);
      expect(write).not.toHaveBeenCalled();
    }
  );
  it("requires authentication for pay band writes", async () => {
    await request(createApp()).post("/api/admin/pay-bands").send({ name: "P5" }).expect(401);
  });
  it.each(["", "   ", "x".repeat(51), null, 5])(
    "rejects invalid pay band names %s",
    async (name) => {
      const write = vi.fn();
      const client = await agent("admin", { createPayBand: write, updatePayBand: write });
      await client.post("/api/admin/pay-bands").send({ name }).expect(400);
      await client.patch("/api/admin/pay-bands/9").send({ name }).expect(400);
      expect(write).not.toHaveBeenCalled();
    }
  );
  it("reports duplicate names and unknown pay band edits", async () => {
    const client = await agent("admin", {
      createPayBand: async () => ({ status: "duplicate" }),
      updatePayBand: vi
        .fn()
        .mockResolvedValueOnce({ status: "duplicate" })
        .mockResolvedValueOnce({ status: "not_found" }),
    });
    await client.post("/api/admin/pay-bands").send({ name: "P1" }).expect(409);
    await client.patch("/api/admin/pay-bands/9").send({ name: "P1" }).expect(409);
    await client.patch("/api/admin/pay-bands/99").send({ name: "P1" }).expect(404);
  });
  it("creates a named pay band for an administrator", async () => {
    const createPayBand = vi.fn(async () => ({
      status: "ok" as const,
      record: { id: 9, name: "P5" },
    }));
    const client = await agent("admin", { createPayBand });
    await client
      .post("/api/admin/pay-bands")
      .send({ name: " P5 " })
      .expect(201, { id: 9, name: "P5" });
    expect(createPayBand).toHaveBeenCalledWith({ name: "P5" }, "test-admin");
  });
});

describe("discipline settings", () => {
  it.each(["manager", "recruiter", "user"] as const)(
    "does not grant settings authority to %s",
    async (role) => {
      const write = vi.fn();
      const client = await agent(role, {
        createDiscipline: write,
        updateDiscipline: write,
        removeDiscipline: write,
        createCompetency: write,
        updateCompetency: write,
        removeCompetency: write,
      });
      for (const entity of ["disciplines", "competencies"]) {
        await client
          .post(`/api/admin/${entity}`)
          .send({ name: "Systems", disciplineId: 1 })
          .expect(403);
        await client
          .patch(`/api/admin/${entity}/1`)
          .send({ name: "Systems", disciplineId: 1 })
          .expect(403);
        await client.delete(`/api/admin/${entity}/1`).expect(403);
      }
      expect(write).not.toHaveBeenCalled();
    }
  );
  it("requires authentication", async () => {
    await request(createApp()).post("/api/admin/disciplines").send({ name: "Systems" }).expect(401);
  });
  it.each(["disciplines", "competencies"])(
    "creates and renames %s and validates input",
    async (entity) => {
      const create = vi.fn(async () => ({
        status: "ok" as const,
        record: { id: 9, name: "Systems" },
      }));
      const update = vi.fn(async () => ({
        status: "ok" as const,
        record: { id: 9, name: "Systems renamed" },
      }));
      const client = await agent("admin", {
        createDiscipline: create,
        updateDiscipline: update,
        createCompetency: create,
        updateCompetency: update,
      });
      const fields = entity === "competencies" ? { disciplineId: 2 } : {};
      await client
        .post(`/api/admin/${entity}`)
        .send({ name: " Systems ", ...fields })
        .expect(201, { id: 9, name: "Systems" });
      expect(create).toHaveBeenCalledWith({ name: "Systems", ...fields }, "test-admin");
      await client
        .patch(`/api/admin/${entity}/9`)
        .send({ name: "Systems renamed", ...fields })
        .expect(200);
      expect(update).toHaveBeenCalledWith(9, { name: "Systems renamed", ...fields }, "test-admin");
      for (const name of ["", "   ", "x".repeat(101), null, 3]) {
        await client
          .post(`/api/admin/${entity}`)
          .send({ name, ...fields })
          .expect(400);
      }
      await client
        .patch(`/api/admin/${entity}/bad`)
        .send({ name: "Systems", ...fields })
        .expect(400);
      expect(create).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledTimes(1);
    }
  );
  it.each([null, 0, -1, 1.5, "1"])(
    "rejects invalid competency discipline %s",
    async (disciplineId) => {
      const createCompetency = vi.fn();
      const client = await agent("admin", { createCompetency });
      await client
        .post("/api/admin/competencies")
        .send({ name: "Engineering", disciplineId })
        .expect(400);
      expect(createCompetency).not.toHaveBeenCalled();
    }
  );
  it.each([
    ["duplicate", 409],
    ["no_discipline", 400],
    ["not_found", 404],
  ] as const)("reports competency write outcome %s", async (status, expected) => {
    const client = await agent("admin", { updateCompetency: async () => ({ status }) });
    await client
      .patch("/api/admin/competencies/9")
      .send({ name: "Engineering", disciplineId: 1 })
      .expect(expected);
  });
  it("refuses deletion of an in-use competency", async () => {
    const client = await agent("admin", {
      removeCompetency: async () => ({ status: "in_use", roleCount: 3, personCount: 4 }),
    });
    const response = await client.delete("/api/admin/competencies/1").expect(409);
    expect(response.body.error).toContain("3 roles and 4 employees");
  });
  it.each(["disciplines", "competencies"])(
    "deletes an unused %s and handles missing/invalid IDs",
    async (entity) => {
      const remove = vi
        .fn()
        .mockResolvedValueOnce({ status: "ok" })
        .mockResolvedValueOnce({ status: "not_found" });
      const client = await agent("admin", { removeDiscipline: remove, removeCompetency: remove });
      await client.delete(`/api/admin/${entity}/9`).expect(204);
      await client.delete(`/api/admin/${entity}/9`).expect(404);
      await client.delete(`/api/admin/${entity}/1oops`).expect(400);
      expect(remove).toHaveBeenCalledTimes(2);
    }
  );
  it("refuses deletion of an in-use discipline with all dependency counts", async () => {
    const removeDiscipline = vi.fn(async () => ({
      status: "in_use" as const,
      competencyCount: 2,
      roleCount: 3,
      personCount: 4,
    }));
    const client = await agent("admin", { removeDiscipline });
    const response = await client.delete("/api/admin/disciplines/1");
    expect(response.status).toBe(409);
    expect(response.body.error).toContain("2 competencies");
    expect(response.body.error).toContain("3 roles");
    expect(response.body.error).toContain("4 employees");
    expect(removeDiscipline).toHaveBeenCalledWith(1, "test-admin");
  });
});

describe.skipIf(!process.env.POSTGRES_TEST_DATABASE_URL)(
  "capability classification dependencies on PostgreSQL",
  () => {
    let fixture: Awaited<ReturnType<typeof createCapabilityPostgresFixture>>;
    beforeAll(async () => {
      fixture = await createCapabilityPostgresFixture(process.env.POSTGRES_TEST_DATABASE_URL!);
      await fixture.pool.query(
        "INSERT INTO employees (id,\"firstName\",\"lastName\",namecode,\"securityRole\") VALUES (1,'Fixture','Admin','test-admin','admin')"
      );
      await fixture.pool.query(
        "INSERT INTO disciplines (id,name) VALUES (10,'History'),(20,'Unused'),(30,'Criterion only')"
      );
      await fixture.pool.query(
        "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (101,'Framework',10),(102,'Target',10),(103,'Exception',10),(104,'Role',10),(105,'Review',10),(106,'Award',10),(107,'Unused',10)"
      );
      await fixture.pool.query(
        "INSERT INTO capability_scale_versions (id,revision,state,levels,\"createdByEmployeeId\") VALUES (1,1,'published',jsonb_build_array(),1)"
      );
      await fixture.pool.query(
        "INSERT INTO capability_criteria (id,\"disciplineId\",code,name,description,\"scaleVersionId\",anchors,\"createdByEmployeeId\") VALUES (1,30,'criterion','Criterion','Definition',1,jsonb_build_array(),1)"
      );
      await fixture.pool.query(
        'INSERT INTO capability_development_actions ("employeeId","criterionId","proposedByEmployeeId",title,description,"createdByEmployeeId") VALUES (1,1,1,\'Action\',\'Description\',1)'
      );
      await fixture.pool.query(
        "INSERT INTO competency_framework_versions (id,\"competencyId\",revision,state,snapshot,\"createdByEmployeeId\") VALUES (1,101,1,'published',jsonb_build_object('disciplineId',10,'criteria',jsonb_build_array(jsonb_build_object('criterionId',1))),1),(2,105,1,'published',jsonb_build_object('disciplineId',10),1),(3,106,1,'published',jsonb_build_object('disciplineId',10),1)"
      );
      await fixture.pool.query(
        'INSERT INTO capability_career_targets ("employeeId","competencyId","createdByEmployeeId") VALUES (1,102,1)'
      );
      await fixture.pool.query("INSERT INTO pay_bands (id,name) VALUES (1,'Fixture')");
      await fixture.pool.query(
        "INSERT INTO roles (id,name,title,\"payBandId\",\"competencyId\") VALUES (1,'Fixture','Fixture',1,104)"
      );
      await fixture.pool.query(
        'INSERT INTO capability_assignment_exceptions ("employeeId","startingRoleRevision","targetRoleId","requiredCompetencyId","requiredCompetencyRevision","requestedBySnapshot","requestedByEmployeeId","requestReason","createdByEmployeeId") VALUES (1,1,1,103,1,\'test-admin\',1,\'Reason\',1)'
      );
      await fixture.pool.query(
        'INSERT INTO competency_reviews (id,"employeeId","competencyId","frameworkVersionId","createdByEmployeeId") VALUES (1,1,105,2,1),(2,1,106,3,1)'
      );
      await fixture.pool.query(
        'INSERT INTO employee_competency_awards ("employeeId","competencyId","reviewId","awardedAt","awardedByEmployeeId","createdByEmployeeId") VALUES (1,106,2,CURRENT_TIMESTAMP,1,1)'
      );
    }, 30000);
    afterAll(async () => fixture?.cleanup());
    it("refuses deleting or reparenting a competency with capability history", async () => {
      const store = createRoleClassificationStore(fixture.database);
      const client = await agent("admin", store);
      for (const id of [101, 102, 103, 105, 106]) {
        await client
          .patch(`/api/admin/competencies/${id}`)
          .send({ name: "Moved", disciplineId: 20 })
          .expect(409)
          .expect(({ body }) => expect(body.code).toBe("capability_history"));
        await client
          .delete(`/api/admin/competencies/${id}`)
          .expect(409)
          .expect(({ body }) => expect(body.code).toBe("capability_history"));
      }
      await client
        .delete("/api/admin/disciplines/30")
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("capability_history"));
      await client
        .patch("/api/admin/competencies/101")
        .send({ name: "Legitimate rename", disciplineId: 10 })
        .expect(200);
      await client
        .patch("/api/admin/competencies/107")
        .send({ name: "Moved unused", disciplineId: 20 })
        .expect(200);
      await client.delete("/api/admin/competencies/107").expect(204);
      await client.delete("/api/admin/disciplines/20").expect(204);
      const { rows: rows } = await fixture.pool.query(
        'SELECT id,"disciplineId" FROM competencies WHERE id IN (101,102,103,105,106) ORDER BY id'
      );
      expect(rows).toEqual([101, 102, 103, 105, 106].map((id) => ({ id, disciplineId: 10 })));
      const { rows: holders } = await fixture.pool.query(
        'SELECT "competencyId" FROM employees WHERE id=1'
      );
      expect(holders).toEqual([{ competencyId: null }]);
    });
  }
);

describe("roles use competency IDs, not caller-supplied classification labels", () => {
  const input = { name: "Engineer", title: "Engineer", payBandId: 2, competencyId: 5 };
  it("creates and updates with an existing competency and no duplicated discipline", async () => {
    const createRole = vi.fn(async () => ({ id: 9, ...input }));
    const updateRole = vi.fn(async () => ({ id: 9, ...input }));
    const client = await agent("admin", {
      createRole,
      updateRole,
      findPayBand: async () => ({ id: 2, name: "P1" }),
      findCompetency: async () => ({ id: 5, disciplineId: 2 }),
    });
    await client
      .post("/api/admin/roles")
      .send({ ...input, disciplineName: "Untrusted", competencyName: "Untrusted" })
      .expect(201);
    await client.patch("/api/admin/roles/9").send(input).expect(200);
    expect(createRole).toHaveBeenCalledWith(input, "test-admin");
    expect(updateRole).toHaveBeenCalledWith(9, input, "test-admin");
  });
  it("rejects a missing competency without writing", async () => {
    const createRole = vi.fn();
    const updateRole = vi.fn();
    const client = await agent("admin", {
      createRole,
      updateRole,
      findPayBand: async () => ({ id: 2, name: "P1" }),
      findCompetency: async () => undefined,
    });
    await client.post("/api/admin/roles").send(input).expect(400);
    await client.patch("/api/admin/roles/9").send(input).expect(400);
    expect(createRole).not.toHaveBeenCalled();
    expect(updateRole).not.toHaveBeenCalled();
  });
  it.each([null, 0, -1, 1.5, "5"])("rejects invalid competency ID %s", async (competencyId) => {
    const createRole = vi.fn();
    const client = await agent("admin", { createRole });
    await client
      .post("/api/admin/roles")
      .send({ ...input, competencyId })
      .expect(400);
    expect(createRole).not.toHaveBeenCalled();
  });
  it("rejects a nonexistent pay band on create and edit without writing", async () => {
    const createRole = vi.fn();
    const updateRole = vi.fn();
    const client = await agent("admin", {
      createRole,
      updateRole,
      findPayBand: async () => undefined,
      findCompetency: async () => ({ id: 5, disciplineId: 2 }),
    });
    for (const method of ["POST", "PATCH"]) {
      const operation =
        method === "POST" ? client.post("/api/admin/roles") : client.patch("/api/admin/roles/9");
      const response = await operation.send(input).expect(400);
      expect(response.body.error).toContain("existing pay band");
    }
    expect(createRole).not.toHaveBeenCalled();
    expect(updateRole).not.toHaveBeenCalled();
  });
  it.each([null, 0, -1, 1.5, "2"])("rejects invalid pay band IDs %s", async (payBandId) => {
    const createRole = vi.fn();
    const client = await agent("admin", { createRole });
    await client
      .post("/api/admin/roles")
      .send({ ...input, payBandId })
      .expect(400);
    expect(createRole).not.toHaveBeenCalled();
  });
});
