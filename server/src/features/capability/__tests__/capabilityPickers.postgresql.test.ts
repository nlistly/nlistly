import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CapabilityReviewDetail } from "@nlistly/shared";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
vi.mock("../../../db/index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!url)(
  "purpose-bound Capability pickers on owned PostgreSQL and authenticated app",
  () => {
    let f: Awaited<ReturnType<typeof createReviewFixture>>;
    beforeAll(async () => {
      f = await createReviewFixture(url!, { prepareLeadDraft: true });
      await f.pool.query(
        "INSERT INTO employees (id,\"firstName\",\"lastName\",namecode,\"securityRole\",\"orgUnitId\") VALUES (9,'Synthetic','Unknown','unknown','unsupported',1)"
      );
    }, 60000);
    afterAll(async () => f?.cleanup());
    async function snapshot() {
      const result: Record<string, unknown> = {};
      for (const table of [
        "employees",
        "disciplines",
        "capability_mobility_coordinators",
        "competency_reviews",
        "competency_assessments",
        "employee_competency_awards",
        "audit_events",
      ])
        result[table] = (await f.pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows;
      return result;
    }
    async function draft() {
      return (
        await (
          await f.agent("subject")
        )
          .post("/api/capability/reviews")
          .send({ competencyId: (await f.target()).competencyId })
          .expect(201)
      ).body as CapabilityReviewDetail;
    }
    it("finds and assigns an unrelated eligible reviewer without widening the ordinary directory", async () => {
      const review = await draft();
      const lead = await f.agent("lead");
      const path = `/api/capability/reviews/${review.id}`;
      expect(
        (await lead.get("/api/capability/directory").expect(200)).body.map(
          (p: { id: number }) => p.id
        )
      ).not.toContain(5);
      const before = await snapshot();
      expect((await lead.get(`${path}/eligible-reviewers?q=Synthetic`).expect(200)).body).toEqual([
        { id: 4, name: "Synthetic Admin" },
        { id: 6, name: "Synthetic Manager" },
        { id: 5, name: "Synthetic Replacement" },
      ]);
      expect(await snapshot()).toEqual(before);
      await request(f.app("lead")).get(`${path}/eligible-reviewers?q=Replacement`).expect(401);
      for (const actor of ["subject", "reviewer", "admin", "replacement", "manager"])
        await (await f.agent(actor)).get(`${path}/eligible-reviewers?q=Synthetic`).expect(404);
      for (const query of ["", "q=x", `q=${"x".repeat(81)}`, "q=aa&q=bb", "q=aa&employeeId=1"])
        await lead.get(`${path}/eligible-reviewers?${query}`).expect(400);
      expect(
        (await lead.get(`${path}/eligible-reviewers?q=Synthetic%20Replacement`).expect(200)).body
      ).toEqual([{ id: 5, name: "Synthetic Replacement" }]);
      expect((await lead.get(`${path}/eligible-reviewers?q=%25_`).expect(200)).body).toEqual([]);
      await f.pool.query("UPDATE employees SET disabled=true WHERE id=5");
      try {
        const stale = await snapshot();
        await lead
          .post(`${path}/reassign`)
          .send({
            reviewerEmployeeId: 5,
            reason: "Selection is not a lasting grant",
            version: review.version,
          })
          .expect(409);
        expect(await snapshot()).toEqual(stale);
      } finally {
        await f.pool.query("UPDATE employees SET disabled=false WHERE id=5");
      }
      const assigned = (
        await lead
          .post(`${path}/reassign`)
          .send({
            reviewerEmployeeId: 5,
            reason: "Outside ordinary personnel scope",
            version: review.version,
          })
          .expect(200)
      ).body;
      expect(assigned.reviewerEmployeeId).toBe(5);
      expect((await lead.get(path).expect(200)).body.reviewerEmployeeId).toBe(5);
      expect((await lead.get(`${path}/eligible-reviewers?q=Replacement`).expect(200)).body).toEqual(
        []
      );
      await (await f.agent("reviewer")).get(path).expect(404);
      const { rows: persisted } = await f.pool.query(
        'SELECT "reviewerEmployeeId" FROM competency_reviews WHERE id=$1',
        [review.id]
      );
      expect(persisted).toEqual([{ reviewerEmployeeId: 5 }]);
    });
    it("bounds search and denies stale routing, lead conflicts and any submitted reviewer attempt", async () => {
      const review = await draft();
      const lead = await f.agent("lead");
      const path = `/api/capability/reviews/${review.id}`;
      for (let id = 100; id < 125; id++)
        await f.pool.query(
          'INSERT INTO employees (id,"firstName","lastName",namecode,"securityRole","orgUnitId") VALUES ($1,\'Bounded\',$2,$3, \'user\',1)',
          [id, `Candidate ${id}`, `bounded${id}`]
        );
      expect(
        (await lead.get(`${path}/eligible-reviewers?q=Bounded`).expect(200)).body
      ).toHaveLength(20);
      await f.pool.query('UPDATE disciplines SET "leadEmployeeId"=5 WHERE id=10');
      try {
        await lead.get(`${path}/eligible-reviewers?q=Bounded`).expect(404);
        await (
          await f.agent("replacement")
        )
          .get(`${path}/eligible-reviewers?q=Bounded`)
          .expect(404);
        const before = await snapshot();
        await lead
          .post(`${path}/reassign`)
          .send({ reviewerEmployeeId: 5, reason: "Obsolete lead", version: review.version })
          .expect(404);
        expect(await snapshot()).toEqual(before);
      } finally {
        await f.pool.query('UPDATE disciplines SET "leadEmployeeId"=3 WHERE id=10');
      }
      await f.pool.query('UPDATE competency_reviews SET "reviewerEmployeeId"=3 WHERE id=$1', [
        review.id,
      ]);
      await lead
        .get(`${path}/eligible-reviewers?q=Bounded`)
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("routing_blocked"));
      await f.pool.query('UPDATE competency_reviews SET "reviewerEmployeeId"=2 WHERE id=$1', [
        review.id,
      ]);
      await f.pool.query(
        'INSERT INTO competency_assessments ("reviewId",phase,"authorEmployeeId",attempt,"submittedAt","supersededAt","createdByEmployeeId") VALUES ($1,\'reviewer\',2,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,2)',
        [review.id]
      );
      await lead
        .get(`${path}/eligible-reviewers?q=Bounded`)
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("assessment_frozen"));
      const before = await snapshot();
      await lead
        .post(`${path}/reassign`)
        .send({
          reviewerEmployeeId: 5,
          reason: "No historical submission bypass",
          version: review.version,
        })
        .expect(409);
      expect(await snapshot()).toEqual(before);
      await f.pool.query("UPDATE competency_reviews SET state='withdrawn' WHERE id=$1", [
        review.id,
      ]);
      await lead
        .get(`${path}/eligible-reviewers?q=Bounded`)
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("invalid_state"));
    });
    it("projects eligible appointment identities only and refuses both stale selections without partial writes", async () => {
      const admin = await f.agent("admin");
      const lead = await f.agent("lead");
      const before = await snapshot();
      const candidates = (await admin.get("/api/capability/appointments/candidates").expect(200))
        .body as Array<{ id: number; name: string }>;
      expect(candidates.find((p) => p.id === 5)).toEqual({ id: 5, name: "Synthetic Replacement" });
      expect(candidates.some((p) => [7, 8, 9].includes(p.id))).toBe(false);
      expect(candidates.every((p) => Object.keys(p).sort().join(",") === "id,name")).toBe(true);
      expect(await snapshot()).toEqual(before);
      await lead.get("/api/capability/appointments/candidates").expect(403);
      await admin.get("/api/capability/appointments/candidates?all=true").expect(400);
      await f.pool.query("UPDATE employees SET disabled=true WHERE id=5");
      try {
        const stale = await snapshot();
        await admin
          .put("/api/capability/appointments/disciplines/20")
          .send({ employeeId: 5, expectedLeadEmployeeId: null })
          .expect(409);
        await admin
          .patch("/api/employees/5/security-role")
          .send({
            securityRole: "user",
            expected: { securityRole: "user", specialistAssignments: [] },
            mobilityCoordinator: { expected: [], selected: [1] },
          })
          .expect(409)
          .expect(({ body }) => expect(body.code).toBe("invalid_appointment"));
        expect(await snapshot()).toEqual(stale);
      } finally {
        await f.pool.query("UPDATE employees SET disabled=false WHERE id=5");
      }
      await f.pool.query("UPDATE employees SET \"securityRole\"='user' WHERE id=4");
      try {
        await admin.get("/api/capability/appointments/candidates").expect(403);
      } finally {
        await f.pool.query("UPDATE employees SET \"securityRole\"='admin' WHERE id=4");
      }
    });
    it("loads cross-discipline replacement facts for the exact active award without terminal review access", async () => {
      const lead = await f.agent("lead");
      const other = await f.agent("replacement");
      const review = await f.reviewerSubmitted(2);
      const primary = (
        await lead
          .post(`/api/capability/reviews/${review.id}/decision`)
          .send({ version: review.version, decision: "approve", reason: "", makePrimary: true })
          .expect(200)
      ).body as CapabilityReviewDetail;
      await f.pool.query(
        "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (900,'Other qualification',20)"
      );
      const criterion = await f.frameworks.createCriterion(
        20,
        {
          code: "picker-cross",
          name: "Cross criterion",
          description: "Synthetic only",
          scaleVersionId: f.scale.id,
          anchors: [
            { rank: 1, text: "Supported" },
            { rank: 2, text: "Independent" },
          ],
        },
        "replacement"
      );
      const framework = await f.frameworks.createFramework(
        900,
        { scaleVersionId: f.scale.id, criteria: [{ criterionId: criterion.id, targetRank: 2 }] },
        "replacement"
      );
      await f.frameworks.publishFramework(
        framework.id,
        { version: framework.version },
        "replacement"
      );
      const subject = await f.agent("subject");
      const reviewer = await f.agent("reviewer");
      let cross = (
        await subject.post("/api/capability/reviews").send({ competencyId: 900 }).expect(201)
      ).body as CapabilityReviewDetail;
      const crossPath = `/api/capability/reviews/${cross.id}`;
      const answers = [
        { criterionId: criterion.id, rank: 2, narrative: "PRIVATE_CROSS_EVIDENCE", links: [] },
      ];
      cross = (
        await subject.put(`${crossPath}/self`).send({ version: cross.version, answers }).expect(200)
      ).body;
      cross = (
        await subject.post(`${crossPath}/self/submit`).send({ version: cross.version }).expect(200)
      ).body;
      cross = (
        await reviewer
          .put(`${crossPath}/reviewer`)
          .send({ version: cross.version, answers })
          .expect(200)
      ).body;
      cross = (
        await reviewer
          .post(`${crossPath}/reviewer/submit`)
          .send({ version: cross.version })
          .expect(200)
      ).body;
      cross = (
        await other
          .put(`${crossPath}/approver`)
          .send({ version: cross.version, answers })
          .expect(200)
      ).body;
      cross = (
        await other
          .post(`${crossPath}/decision`)
          .send({ version: cross.version, decision: "approve", reason: "", makePrimary: false })
          .expect(200)
      ).body;
      await f.appointments.replaceDisciplineLead(10, 6, "admin");
      try {
        const current = await f.agent("manager");
        const award = primary.award!;
        const path = `/api/capability/awards/${award.id}/revocation-context?version=${award.version}`;
        await current.get(`/api/capability/reviews/${primary.id}`).expect(404);
        const before = await snapshot();
        const context = (await current.get(path).expect(200)).body;
        expect(context).toEqual({
          awardId: award.id,
          version: award.version,
          primary: true,
          replacements: [
            {
              id: cross.award!.id,
              competencyName: "Other qualification",
              disciplineName: "Other discipline",
            },
          ],
        });
        expect(await snapshot()).toEqual(before);
        expect(JSON.stringify(context)).not.toMatch(
          /PRIVATE_|employeeId|reviewId|assessment|securityRole/
        );
        for (const actor of ["lead", "replacement", "admin", "subject"])
          await (await f.agent(actor)).get(path).expect(404);
        await current
          .get(`/api/capability/awards/${award.id}/revocation-context?version=999`)
          .expect(409);
        await current.get(path + "&employeeId=5").expect(400);
        await current
          .post(`/api/capability/awards/${award.id}/revoke`)
          .send({
            version: award.version,
            reason: "Explicit cross-discipline replacement",
            replacementAwardId: cross.award!.id,
          })
          .expect(200);
        await current.get(path).expect(409);
        expect(
          (
            await other
              .get(`/api/capability/awards/${cross.award!.id}/revocation-context?version=1`)
              .expect(200)
          ).body
        ).toMatchObject({ primary: true, replacements: [] });
        const { rows: stored } = await f.pool.query(
          'SELECT "competencyId" FROM employees WHERE id=1'
        );
        expect(stored).toEqual([{ competencyId: 900 }]);
      } finally {
        await f.appointments.replaceDisciplineLead(10, 3, "admin");
      }
    }, 30000);
  }
);
