import request from "supertest";
import type { QueryResultRow as RowDataPacket } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
vi.mock("../../../db/index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("capability reviews on real PostgreSQL and authenticated HTTP", () => {
  let f: Awaited<ReturnType<typeof createReviewFixture>>;
  beforeAll(async () => {
    f = await createReviewFixture(url!, { peopleEditorScope: true, prepareLeadDraft: true });
  }, 30000);
  afterAll(async () => f?.cleanup());

  it("starts an own review with the actual line manager and discipline lead", async () => {
    const framework = await f.target();
    const subject = await f.agent("subject");
    await request(f.app("subject"))
      .post("/api/capability/reviews")
      .send({ competencyId: framework.competencyId })
      .expect(401);
    const review = (
      await subject
        .post("/api/capability/reviews")
        .send({ competencyId: framework.competencyId })
        .expect(201)
    ).body;
    expect(review).toMatchObject({
      employeeId: 1,
      reviewerEmployeeId: 2,
      approverEmployeeId: 3,
      frameworkVersionId: framework.id,
      state: "draft",
      version: 1,
      framework: { id: framework.id, revision: framework.revision, snapshot: framework.snapshot },
      subject: { id: 1, firstName: "Synthetic", lastName: "Subject" },
      routingBlockers: [],
    });
    await subject
      .post("/api/capability/reviews")
      .send({ competencyId: framework.competencyId })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("active_review_exists"));
    await subject
      .post("/api/capability/reviews")
      .send({ competencyId: framework.competencyId, employeeId: 5 })
      .expect(400);
    await subject
      .post("/api/capability/reviews")
      .send({ competencyId: framework.competencyId, reviewerEmployeeId: 5 })
      .expect(400);
    const { rows: persisted } = await f.pool.query(
      'SELECT "employeeId","reviewerEmployeeId","approverEmployeeId","frameworkVersionId" FROM competency_reviews WHERE id=$1',
      [review.id]
    );
    expect(persisted).toEqual([
      {
        employeeId: 1,
        reviewerEmployeeId: 2,
        approverEmployeeId: 3,
        frameworkVersionId: framework.id,
      },
    ]);
    await subject.get(`/api/capability/reviews/${review.id}`).expect(200, review);
    const summaries = (await subject.get("/api/capability/reviews").expect(200)).body;
    expect(summaries).toContainEqual(
      expect.objectContaining({
        id: review.id,
        nextActor: "subject",
        competencyName: framework.snapshot.competencyName,
      })
    );
    expect(JSON.stringify(summaries)).not.toMatch(/answers|narrative|assessments|decisionReason/);
    for (const username of ["admin", "manager", "replacement"])
      await (await f.agent(username)).get(`/api/capability/reviews/${review.id}`).expect(404);
    const parallelTarget = await f.target();
    const results = await Promise.all([
      subject.post("/api/capability/reviews").send({ competencyId: parallelTarget.competencyId }),
      (await f.agent("subject"))
        .post("/api/capability/reviews")
        .send({ competencyId: parallelTarget.competencyId }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    await f.pool.query(
      "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (999,'No framework',10)"
    );
    await subject
      .post("/api/capability/reviews")
      .send({ competencyId: 999 })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("framework_not_published"));
  });
  it("reports missing or conflicted routing without assigning a fallback", async () => {
    const subject = await f.agent("subject");
    try {
      for (const [manager, lead, expected] of [
        [null, null, ["line_manager_missing", "discipline_lead_missing"]],
        [7, 8, ["line_manager_unavailable", "discipline_lead_unavailable"]],
        [2, 2, ["participant_conflict"]],
        [2, 1, ["participant_conflict"]],
      ] as const) {
        const framework = await f.target();
        await f.pool.query('UPDATE employees SET "lineManagerId"=$1 WHERE id=1', [manager]);
        await f.pool.query('UPDATE disciplines SET "leadEmployeeId"=$1 WHERE id=10', [lead]);
        const review = (
          await subject
            .post("/api/capability/reviews")
            .send({ competencyId: framework.competencyId })
            .expect(201)
        ).body;
        expect(review).toMatchObject({
          state: "draft",
          reviewerEmployeeId: manager,
          approverEmployeeId: lead,
          routingBlockers: expected,
          nextActor: "routing",
        });
        await f.pool.query('UPDATE disciplines SET "leadEmployeeId"=3 WHERE id=10');
      }
      const framework = await f.target();
      await f.pool.query('UPDATE employees SET "lineManagerId"=2 WHERE id=1');
      const review = (
        await subject
          .post("/api/capability/reviews")
          .send({ competencyId: framework.competencyId })
          .expect(201)
      ).body;
      await f.pool.query(
        'UPDATE competency_reviews SET "reviewerEmployeeId"="employeeId" WHERE id=$1',
        [review.id]
      );
      expect(
        (await subject.get(`/api/capability/reviews/${review.id}`).expect(200)).body.routingBlockers
      ).toEqual(["participant_conflict"]);
      await subject
        .post(`/api/capability/reviews/${review.id}/self/submit`)
        .send({ version: review.version })
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("routing_blocked"));
    } finally {
      await f.pool.query('UPDATE employees SET "lineManagerId"=2 WHERE id=1');
      await f.pool.query('UPDATE disciplines SET "leadEmployeeId"=3 WHERE id=10');
    }
  });
  it("saves a private self draft without exposing it to the reviewer", async () => {
    const target = await f.target();
    const subject = await f.agent("subject");
    const reviewer = await f.agent("reviewer");
    const initial = (
      await subject
        .post("/api/capability/reviews")
        .send({ competencyId: target.competencyId })
        .expect(201)
    ).body;
    const path = `/api/capability/reviews/${initial.id}`;
    const answers = f.answers(null, "Private self draft sentinel");
    const saved = (await subject.put(`${path}/self`).send({ version: 1, answers }).expect(200))
      .body;
    expect(saved).toMatchObject({
      version: 2,
      selfAssessment: { authorEmployeeId: 1, version: 1, answers, submittedAt: null },
    });
    await subject
      .put(`${path}/self`)
      .send({ version: 1, answers: f.answers(2, "Do not overwrite") })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("stale_version"));
    expect((await subject.get(path).expect(200)).body.selfAssessment.answers).toEqual(answers);
    for (const client of [reviewer, await f.agent("lead")]) {
      const visible = (await client.get(path).expect(200)).body;
      expect(visible.selfAssessment).toBeNull();
      expect(JSON.stringify(visible)).not.toContain("Private self draft sentinel");
      await client.put(`${path}/self`).send({ version: 2, answers }).expect(404);
    }
    for (const bad of [
      [...answers, ...answers],
      [{ ...answers[0], criterionId: 99999 }],
      [{ ...answers[0], rank: 99 }],
      [{ ...answers[0], authorEmployeeId: 2 }],
    ]) {
      await subject.put(`${path}/self`).send({ version: 2, answers: bad }).expect(400);
    }
    await subject.put(`${path}/self`).send({ version: 2, answers, employeeId: 5 }).expect(400);
    expect(
      JSON.stringify((await reviewer.get("/api/capability/reviews").expect(200)).body)
    ).not.toContain("Private self draft sentinel");
    const empty = (await subject.put(`${path}/self`).send({ version: 2, answers: [] }).expect(200))
      .body;
    expect(empty.selfAssessment).toMatchObject({ version: 2, answers: [] });
  });
  it("submits a complete self assessment exactly once", async () => {
    const target = await f.target();
    const subject = await f.agent("subject");
    const review = (
      await subject
        .post("/api/capability/reviews")
        .send({ competencyId: target.competencyId })
        .expect(201)
    ).body;
    const path = `/api/capability/reviews/${review.id}`;
    await subject.post(`${path}/self/submit`).send({ version: 1 }).expect(400);
    let version = 1;
    for (const answers of [[], f.answers(null), f.answers(1, " ")]) {
      version = (await subject.put(`${path}/self`).send({ version, answers }).expect(200)).body
        .version;
      await subject.post(`${path}/self/submit`).send({ version }).expect(400);
    }
    const saved = (
      await subject
        .put(`${path}/self`)
        .send({ version, answers: f.answers(1) })
        .expect(200)
    ).body;
    for (const [column, id] of [
      ["disabled", 2],
      ["disabled", 3],
    ] as const) {
      await f.pool.query(`UPDATE employees SET ${column}=true WHERE id=$1`, [id]);
      await subject
        .post(`${path}/self/submit`)
        .send({ version: saved.version })
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("routing_blocked"));
      await f.pool.query(`UPDATE employees SET ${column}=false WHERE id=$1`, [id]);
    }
    await subject
      .post(`${path}/self/submit`)
      .send({ version: saved.version, answers: f.answers(2) })
      .expect(400);
    const results = await Promise.all([
      subject.post(`${path}/self/submit`).send({ version: saved.version }),
      (await f.agent("subject")).post(`${path}/self/submit`).send({ version: saved.version }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const submitted = (await subject.get(path).expect(200)).body;
    expect(submitted).toMatchObject({
      state: "self_submitted",
      selfAssessment: { answers: f.answers(1) },
    });
    expect(submitted.selfAssessment.submittedAt).toBeTruthy();
    await subject
      .put(`${path}/self`)
      .send({ version: submitted.version, answers: f.answers(2) })
      .expect(409);
    await subject.post(`${path}/self/submit`).send({ version: submitted.version }).expect(409);
    expect((await (await f.agent("reviewer")).get(path).expect(200)).body.selfAssessment).toEqual(
      submitted.selfAssessment
    );
    const { rows: rows } = await f.pool.query(
      'SELECT answers,"submittedAt" FROM competency_assessments WHERE "reviewId"=$1 AND phase=\'self\'',
      [review.id]
    );
    expect(rows).toHaveLength(1);
  });
  it("keeps a reviewer draft private from the employee", async () => {
    const review = await f.selfSubmitted();
    const reviewer = await f.agent("reviewer");
    const path = `/api/capability/reviews/${review.id}`;
    const answers = f.answers(null, "Private reviewer draft sentinel");
    const saved = (
      await reviewer.put(`${path}/reviewer`).send({ version: review.version, answers }).expect(200)
    ).body;
    expect(saved.reviewerAssessment).toMatchObject({
      authorEmployeeId: 2,
      answers,
      submittedAt: null,
    });
    for (const username of ["subject", "lead"]) {
      const client = await f.agent(username);
      const visible = (await client.get(path).expect(200)).body;
      expect(visible.reviewerAssessment).toBeNull();
      expect(JSON.stringify(visible)).not.toContain("Private reviewer draft sentinel");
      await client.put(`${path}/reviewer`).send({ version: saved.version, answers }).expect(404);
    }
    await (
      await f.agent("admin")
    )
      .put(`${path}/reviewer`)
      .send({ version: saved.version, answers })
      .expect(404);
    await reviewer
      .put(`${path}/reviewer`)
      .send({ version: saved.version, answers, authorEmployeeId: 5 })
      .expect(400);
    await reviewer
      .put(`${path}/reviewer`)
      .send({ version: review.version, answers: [] })
      .expect(409);
    const target = await f.target();
    const draft = (
      await (
        await f.agent("subject")
      )
        .post("/api/capability/reviews")
        .send({ competencyId: target.competencyId })
        .expect(201)
    ).body;
    await reviewer
      .put(`/api/capability/reviews/${draft.id}/reviewer`)
      .send({ version: draft.version, answers })
      .expect(409);
  });
  it("allows lead reassignment only before reviewer submission", async () => {
    const review = await f.selfSubmitted();
    const lead = await f.agent("lead");
    const reviewer = await f.agent("reviewer");
    const path = `/api/capability/reviews/${review.id}`;
    const saved = (
      await reviewer
        .put(`${path}/reviewer`)
        .send({ version: review.version, answers: f.answers(1, "Former reviewer private draft") })
        .expect(200)
    ).body;
    await f.pool.query('UPDATE employees SET "lineManagerId"=5 WHERE id=1');
    expect((await lead.get(path).expect(200)).body.reviewerEmployeeId).toBe(2);
    await f.pool.query('UPDATE employees SET "lineManagerId"=2 WHERE id=1');
    for (const reviewerEmployeeId of [1, 3, 7, 8, 999999])
      await lead
        .post(`${path}/reassign`)
        .send({ version: saved.version, reviewerEmployeeId, reason: "Routing correction" })
        .expect(409);
    await lead
      .post(`${path}/reassign`)
      .send({ version: saved.version, reviewerEmployeeId: 5, reason: " " })
      .expect(400);
    await (
      await f.agent("admin")
    )
      .post(`${path}/reassign`)
      .send({ version: saved.version, reviewerEmployeeId: 5, reason: "No bypass" })
      .expect(404);
    const changed = (
      await lead
        .post(`${path}/reassign`)
        .send({
          version: saved.version,
          reviewerEmployeeId: 5,
          reason: "Explicit routing correction",
        })
        .expect(200)
    ).body;
    expect(changed).toMatchObject({
      reviewerEmployeeId: 5,
      version: saved.version + 1,
      reviewerAssessment: null,
    });
    const { rows: routingAudit } = await f.pool.query<RowDataPacket>(
      'SELECT "entityType",details FROM audit_events WHERE "entityType"=\'competency_review\' AND "entityId"=$1 AND action=\'reviewer_reassigned\'',
      [review.id]
    );
    expect(routingAudit).toMatchObject([
      { entityType: "competency_review", details: { reason: "Explicit routing correction" } },
    ]);
    const history = await (await f.agent("manager")).get("/api/employees/1/history").expect(200);
    expect(JSON.stringify(history.body)).not.toContain("Explicit routing correction");
    expect(
      JSON.stringify((await lead.get("/api/capability/reviews").expect(200)).body)
    ).not.toContain("Explicit routing correction");
    await reviewer.get(path).expect(404);
    await reviewer
      .put(`${path}/reviewer`)
      .send({ version: changed.version, answers: f.answers(2) })
      .expect(404);
    const replacement = (await (await f.agent("replacement")).get(path).expect(200)).body;
    expect(replacement.reviewerAssessment).toMatchObject({
      authorEmployeeId: 5,
      answers: [],
      submittedAt: null,
    });
    expect(JSON.stringify(replacement)).not.toContain("Former reviewer private draft");
    const { rows: attempts } = await f.pool.query(
      'SELECT "authorEmployeeId",attempt,answers,"supersededAt","createdByEmployeeId" FROM competency_assessments WHERE "reviewId"=$1 AND phase=\'reviewer\' ORDER BY attempt',
      [review.id]
    );
    expect(attempts).toMatchObject([
      {
        authorEmployeeId: 2,
        attempt: 1,
        createdByEmployeeId: 2,
        answers: f.answers(1, "Former reviewer private draft"),
        supersededAt: expect.any(Date),
      },
      { authorEmployeeId: 5, attempt: 2, createdByEmployeeId: 3, answers: [], supersededAt: null },
    ]);
    const conflictedTarget = await f.target();
    await f.appointments.replaceDisciplineLead(10, 2, "admin");
    const conflicted = (
      await (
        await f.agent("subject")
      )
        .post("/api/capability/reviews")
        .send({ competencyId: conflictedTarget.competencyId })
        .expect(201)
    ).body;
    try {
      await reviewer
        .post(`/api/capability/reviews/${conflicted.id}/reassign`)
        .send({
          version: conflicted.version,
          reviewerEmployeeId: 5,
          reason: "Cannot bypass conflicted appointment",
        })
        .expect(409);
    } finally {
      await f.appointments.replaceDisciplineLead(10, 3, "admin");
    }
  });
  it("freezes a submitted reviewer assessment", async () => {
    const review = await f.selfSubmitted();
    const reviewer = await f.agent("reviewer");
    const path = `/api/capability/reviews/${review.id}`;
    let version = review.version;
    for (const answers of [[], f.answers(null), f.answers(1, "")]) {
      version = (await reviewer.put(`${path}/reviewer`).send({ version, answers }).expect(200)).body
        .version;
      await reviewer.post(`${path}/reviewer/submit`).send({ version }).expect(400);
    }
    for (const answers of [
      [...f.answers(1), ...f.answers(1)],
      [{ ...f.answers(1)[0], criterionId: 999999 }],
    ])
      await reviewer.put(`${path}/reviewer`).send({ version, answers }).expect(400);
    const saved = (
      await reviewer
        .put(`${path}/reviewer`)
        .send({ version, answers: f.answers(1) })
        .expect(200)
    ).body;
    await f.pool.query("UPDATE employees SET disabled=true WHERE id=1");
    try {
      await reviewer
        .post(`${path}/reviewer/submit`)
        .send({ version: saved.version })
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("routing_blocked"));
    } finally {
      await f.pool.query("UPDATE employees SET disabled=false WHERE id=1");
    }
    const submitted = (
      await reviewer.post(`${path}/reviewer/submit`).send({ version: saved.version }).expect(200)
    ).body;
    expect(submitted).toMatchObject({
      state: "reviewer_submitted",
      reviewerAssessment: {
        authorEmployeeId: 2,
        answers: f.answers(1),
        submittedAt: expect.any(String),
      },
    });
    const { rows: before } = await f.pool.query(
      'SELECT * FROM competency_assessments WHERE "reviewId"=$1',
      [review.id]
    );
    await reviewer.post(`${path}/reviewer/submit`).send({ version: saved.version }).expect(409);
    await reviewer
      .put(`${path}/reviewer`)
      .send({ version: submitted.version, answers: f.answers(2) })
      .expect(409);
    await (
      await f.agent("lead")
    )
      .post(`${path}/reassign`)
      .send({ version: submitted.version, reviewerEmployeeId: 5, reason: "Too late" })
      .expect(409);
    const { rows: after } = await f.pool.query(
      'SELECT * FROM competency_assessments WHERE "reviewId"=$1',
      [review.id]
    );
    expect(after).toEqual(before);
    for (const username of ["subject", "lead"])
      expect(
        (await (await f.agent(username)).get(path).expect(200)).body.reviewerAssessment
      ).toEqual(submitted.reviewerAssessment);
    await f.appointments.replaceDisciplineLead(10, 5, "admin");
    try {
      await (await f.agent("lead")).get(path).expect(404);
      expect((await (await f.agent("replacement")).get(path).expect(200)).body).toMatchObject({
        approverEmployeeId: 5,
        version: submitted.version + 1,
        reviewerAssessment: submitted.reviewerAssessment,
      });
    } finally {
      await f.appointments.replaceDisciplineLead(10, 3, "admin");
    }
  });
  it("allows justified approval below target without changing the ratings", async () => {
    const review = await f.reviewerSubmitted();
    const lead = await f.agent("lead");
    const path = `/api/capability/reviews/${review.id}`;
    const payload = {
      decision: "approve",
      reason: "Private contextual justification sentinel",
      makePrimary: false,
      version: review.version,
    };
    await lead
      .post(`${path}/decision`)
      .send({ ...payload, reason: " " })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("justification_required"));
    await lead
      .post(`${path}/decision`)
      .send({ decision: "approve", reason: payload.reason, version: review.version })
      .expect(400);
    await lead
      .post(`${path}/decision`)
      .send({ ...payload, belowTargetCriterionIds: [] })
      .expect(400);
    for (const username of ["admin", "manager", "subject", "reviewer"])
      await (await f.agent(username)).post(`${path}/decision`).send(payload).expect(404);
    await f.pool.query('UPDATE employees SET "securityRole"=NULL WHERE id=2');
    try {
      await lead.post(`${path}/decision`).send(payload).expect(409);
    } finally {
      await f.pool.query("UPDATE employees SET \"securityRole\"='user' WHERE id=2");
    }
    const approved = (await lead.post(`${path}/decision`).send(payload).expect(200)).body;
    expect(approved).toMatchObject({
      state: "approved",
      decisionReason: payload.reason,
      belowTargetCriterionIds: [f.criterion.id],
      reviewerAssessment: review.reviewerAssessment,
      award: {
        competencyId: review.competencyId,
        reviewId: review.id,
        awardedByEmployeeId: 3,
        primary: true,
      },
      primaryCompetencyId: review.competencyId,
    });
    expect((await (await f.agent("subject")).get(path).expect(200)).body).toEqual(approved);
    const { rows: awards } = await f.pool.query(
      'SELECT "competencyId","reviewId" FROM employee_competency_awards WHERE "reviewId"=$1',
      [review.id]
    );
    expect(awards).toEqual([{ competencyId: review.competencyId, reviewId: review.id }]);
    const { rows: audits } = await f.pool.query(
      'SELECT details FROM audit_events WHERE "entityType"=\'competency_review\' AND "entityId"=$1',
      [review.id]
    );
    expect(JSON.stringify(audits)).not.toMatch(
      /Private contextual|Synthetic private evidence|answers|narrative|links/
    );
    expect(
      JSON.stringify((await lead.get("/api/capability/reviews").expect(200)).body)
    ).not.toContain(payload.reason);
  });
  it("withdraws or rejects without reopening a submitted assessment", async () => {
    const subject = await f.agent("subject");
    const reviewer = await f.agent("reviewer");
    const lead = await f.agent("lead");
    const draftTarget = await f.target();
    const draft = (
      await subject
        .post("/api/capability/reviews")
        .send({ competencyId: draftTarget.competencyId })
        .expect(201)
    ).body;
    for (const review of [draft, await f.selfSubmitted(), await f.reviewerSubmitted()]) {
      const path = `/api/capability/reviews/${review.id}`;
      const { rows: before } = await f.pool.query(
        'SELECT * FROM competency_assessments WHERE "reviewId"=$1',
        [review.id]
      );
      await reviewer.post(`${path}/withdraw`).send({ version: review.version }).expect(404);
      const terminal = (
        await subject.post(`${path}/withdraw`).send({ version: review.version }).expect(200)
      ).body;
      expect(terminal.state).toBe("withdrawn");
      await subject.post(`${path}/withdraw`).send({ version: terminal.version }).expect(409);
      await subject
        .put(`${path}/self`)
        .send({ version: terminal.version, answers: f.answers(2) })
        .expect(409);
      await reviewer
        .put(`${path}/reviewer`)
        .send({ version: terminal.version, answers: f.answers(2) })
        .expect(409);
      await lead
        .post(`${path}/reassign`)
        .send({ version: terminal.version, reviewerEmployeeId: 5, reason: "Too late" })
        .expect(409);
      await lead
        .post(`${path}/decision`)
        .send({
          version: terminal.version,
          decision: "approve",
          reason: "No reopen",
          makePrimary: false,
        })
        .expect(409);
      const { rows: after } = await f.pool.query(
        'SELECT * FROM competency_assessments WHERE "reviewId"=$1',
        [review.id]
      );
      expect(after).toEqual(before);
      await subject
        .post("/api/capability/reviews")
        .send({ competencyId: review.competencyId })
        .expect(201);
    }
    const review = await f.reviewerSubmitted();
    const path = `/api/capability/reviews/${review.id}`;
    await lead
      .post(`${path}/decision`)
      .send({ decision: ["reject"], reason: "Do not coerce a decision", version: review.version })
      .expect(400);
    await lead
      .post(`${path}/decision`)
      .send({ decision: "reject", reason: " ", version: review.version })
      .expect(400);
    const rejected = (
      await lead
        .post(`${path}/decision`)
        .send({
          decision: "reject",
          reason: "Specific synthetic rejection",
          version: review.version,
        })
        .expect(200)
    ).body;
    expect(rejected).toMatchObject({
      state: "rejected",
      decisionReason: "Specific synthetic rejection",
      award: null,
      reviewerAssessment: review.reviewerAssessment,
      selfAssessment: review.selfAssessment,
    });
    await lead
      .post(`${path}/decision`)
      .send({
        decision: "approve",
        reason: "Cannot reopen",
        makePrimary: false,
        version: rejected.version,
      })
      .expect(409);
    const { rows: awards } = await f.pool.query(
      'SELECT id FROM employee_competency_awards WHERE "reviewId"=$1',
      [review.id]
    );
    expect(awards).toEqual([]);
    await f.appointments.replaceDisciplineLead(10, 5, "admin");
    try {
      await (await f.agent("replacement")).get(path).expect(404);
      expect((await lead.get(path).expect(200)).body).toEqual(rejected);
    } finally {
      await f.appointments.replaceDisciplineLead(10, 3, "admin");
    }
    await subject
      .post("/api/capability/reviews")
      .send({ competencyId: review.competencyId })
      .expect(201);
  });
  it("refuses a review for a qualification already held", async () => {
    const review = await f.reviewerSubmitted(2);
    const subject = await f.agent("subject");
    const lead = await f.agent("lead");
    const approved = (
      await lead
        .post(`/api/capability/reviews/${review.id}/decision`)
        .send({ decision: "approve", reason: "", makePrimary: true, version: review.version })
        .expect(200)
    ).body;
    await subject
      .post("/api/capability/reviews")
      .send({ competencyId: review.competencyId })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("already_recognised"));
    const different = await f.target();
    await subject
      .post("/api/capability/reviews")
      .send({ competencyId: different.competencyId })
      .expect(201);
    const replacement = approved.activeAwards.find(
      (a: { id: number }) => a.id !== approved.award.id
    );
    await lead
      .post(`/api/capability/awards/${approved.award.id}/revoke`)
      .send({
        version: approved.award.version,
        reason: "Explicit reassessment prerequisite",
        replacementAwardId: replacement?.id ?? null,
      })
      .expect(200);
    const fresh = (
      await subject
        .post("/api/capability/reviews")
        .send({ competencyId: review.competencyId })
        .expect(201)
    ).body;
    expect(fresh).toMatchObject({
      state: "draft",
      frameworkVersionId: review.frameworkVersionId,
      assessments: [],
    });
    expect(fresh.id).not.toBe(review.id);
    expect(
      (await subject.get(`/api/capability/reviews/${review.id}`).expect(200)).body
    ).toMatchObject({
      state: "approved",
      reviewerAssessment: review.reviewerAssessment,
      award: { id: approved.award.id, revokedAt: expect.any(String) },
    });
  });
  it("pins the latest publication transactionally and never falls back after retirement", async () => {
    const first = await f.target();
    const subject = await f.agent("subject");
    const selection = {
      scaleVersionId: f.scale.id,
      criteria: [{ criterionId: f.criterion.id, targetRank: 1 }],
    };
    const next = await f.frameworks.createFramework(first.competencyId, selection, "lead");
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    const pending = subject
      .post("/api/capability/reviews")
      .send({ competencyId: first.competencyId })
      .then((r) => r);
    let published: Awaited<ReturnType<typeof f.frameworks.publishFramework>>;
    try {
      let waiters = 0;
      for (let attempt = 0; attempt < 100 && !waiters; attempt++) {
        const { rows: rows } = await f.pool.query<RowDataPacket>(
          "SELECT COUNT(*) AS n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name ='employees'",
          [f.schemaName]
        );
        waiters = Number(rows[0]!.n);
        if (!waiters) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      published = await f.frameworks.publishFramework(next.id, { version: next.version }, "lead");
      expect(waiters).toBeGreaterThan(0);
    } finally {
      await blocker.query("COMMIT");
      blocker.release();
    }
    const response = await pending;
    expect(response.status).toBe(201);
    const review = response.body;
    expect(review.framework).toEqual({
      id: published.id,
      revision: 2,
      snapshot: published.snapshot,
    });
    await f.frameworks.retireFramework(published.id, { version: published.version }, "lead");
    await subject
      .post(`/api/capability/reviews/${review.id}/withdraw`)
      .send({ version: review.version })
      .expect(200);
    await subject
      .post("/api/capability/reviews")
      .send({ competencyId: first.competencyId })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("framework_not_published"));
    expect(
      (await subject.get(`/api/capability/reviews/${review.id}`).expect(200)).body.framework
    ).toEqual(review.framework);
  });
  it("blocks conflicted submission until an appointment change and explicit routing repair", async () => {
    const framework = await f.target();
    const subject = await f.agent("subject");
    const lead = await f.agent("lead");
    await f.pool.query('UPDATE employees SET "lineManagerId"=NULL WHERE id=1');
    const review = (
      await subject
        .post("/api/capability/reviews")
        .send({ competencyId: framework.competencyId })
        .expect(201)
    ).body;
    await f.pool.query('UPDATE employees SET "lineManagerId"=2 WHERE id=1');
    const path = `/api/capability/reviews/${review.id}`;
    const saved = (
      await subject
        .put(`${path}/self`)
        .send({ version: review.version, answers: f.answers() })
        .expect(200)
    ).body;
    await subject
      .post(`${path}/self/submit`)
      .send({ version: saved.version })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("routing_blocked"));
    const routed = (
      await lead
        .post(`${path}/reassign`)
        .send({
          version: saved.version,
          reviewerEmployeeId: 2,
          reason: "Explicit repair of missing reviewer",
        })
        .expect(200)
    ).body;
    await f.appointments.replaceDisciplineLead(10, 2, "admin");
    const conflicted = (await subject.get(path).expect(200)).body;
    await subject.post(`${path}/self/submit`).send({ version: conflicted.version }).expect(409);
    await f.appointments.replaceDisciplineLead(10, 3, "admin");
    const repaired = (await subject.get(path).expect(200)).body;
    expect(repaired.version).toBe(routed.version + 2);
    await subject.post(`${path}/self/submit`).send({ version: repaired.version }).expect(200);
  });
  it("denies line managers coordinators and administrators private guessed review IDs", async () => {
    const review = await f.selfSubmitted();
    const path = `/api/capability/reviews/${review.id}`;
    await f.pool.query("INSERT INTO teams (id,name) VALUES (10,'Synthetic team')");
    await f.pool.query('UPDATE employees SET "teamId"=10,"lineManagerId"=6 WHERE id=8');
    await f.appointments.replaceMobilityCoordinators(
      [{ employeeId: 5, departmentIds: [1] }],
      "admin"
    );
    for (const username of ["admin", "manager", "replacement"]) {
      const client = await f.agent(username);
      await client.get(path).expect(404);
      expect(
        (await client.get("/api/capability/reviews").expect(200)).body.some(
          (r: { id: number }) => r.id === review.id
        )
      ).toBe(false);
      for (const endpoint of ["/context", "/directory", "/catalogue"])
        expect(
          JSON.stringify((await client.get(`/api/capability${endpoint}`).expect(200)).body)
        ).not.toMatch(/Synthetic private evidence|answers|narrative/);
    }
    for (const malformed of ["01", "1x", "1.0", "9007199254740992"])
      await (await f.agent("subject")).get(`/api/capability/reviews/${malformed}`).expect(400);
  });
  it("rolls back review drafts submissions reassignment withdrawal and rejection when audit fails", async () => {
    const subject = await f.agent("subject");
    const reviewer = await f.agent("reviewer");
    const lead = await f.agent("lead");
    const framework = await f.target();
    const self = await f.selfSubmitted();
    const final = await f.reviewerSubmitted();
    const draft = (
      await subject
        .post("/api/capability/reviews")
        .send({ competencyId: framework.competencyId })
        .expect(201)
    ).body;
    const saved = (
      await subject
        .put(`/api/capability/reviews/${draft.id}/self`)
        .send({ version: draft.version, answers: f.answers() })
        .expect(200)
    ).body;
    const reviewerReady = await f.selfSubmitted();
    const reviewerSaved = (
      await reviewer
        .put(`/api/capability/reviews/${reviewerReady.id}/reviewer`)
        .send({ version: reviewerReady.version, answers: f.answers() })
        .expect(200)
    ).body;
    const newTarget = await f.target();
    const read = async () => {
      const rows: Record<string, unknown> = {};
      for (const table of [
        "competency_reviews",
        "competency_assessments",
        "employee_competency_awards",
        "audit_events",
      ])
        rows[table] = (await f.pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows;
      return rows;
    };
    const before = await read();
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION fixture_review_audit_failure_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='synthetic review audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_review_audit_failure BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fixture_review_audit_failure_function()"
    );
    try {
      await subject
        .post("/api/capability/reviews")
        .send({ competencyId: newTarget.competencyId })
        .expect(500);
      await subject
        .put(`/api/capability/reviews/${draft.id}/self`)
        .send({ version: saved.version, answers: [] })
        .expect(500);
      await subject
        .post(`/api/capability/reviews/${draft.id}/self/submit`)
        .send({ version: saved.version })
        .expect(500);
      await reviewer
        .put(`/api/capability/reviews/${self.id}/reviewer`)
        .send({ version: self.version, answers: f.answers() })
        .expect(500);
      await reviewer
        .post(`/api/capability/reviews/${reviewerReady.id}/reviewer/submit`)
        .send({ version: reviewerSaved.version })
        .expect(500);
      await lead
        .post(`/api/capability/reviews/${self.id}/reassign`)
        .send({ version: self.version, reviewerEmployeeId: 5, reason: "Synthetic reassignment" })
        .expect(500);
      await subject
        .post(`/api/capability/reviews/${self.id}/withdraw`)
        .send({ version: self.version })
        .expect(500);
      await lead
        .post(`/api/capability/reviews/${final.id}/decision`)
        .send({ version: final.version, decision: "reject", reason: "Synthetic rejection" })
        .expect(500);
      expect(await read()).toEqual(before);
    } finally {
      await f.pool.query("DROP TRIGGER fixture_review_audit_failure ON audit_events");
    }
  });
  it("aborts changed routing without acquiring a late participant lock", async () => {
    const framework = await f.target();
    const subject = await f.agent("subject");
    const review = (
      await subject
        .post("/api/capability/reviews")
        .send({ competencyId: framework.competencyId })
        .expect(201)
    ).body;
    const path = `/api/capability/reviews/${review.id}`;
    const saved = (
      await subject
        .put(`${path}/self`)
        .send({ version: review.version, answers: f.answers() })
        .expect(200)
    ).body;
    const blocker = await f.pool.connect();
    const lateParticipant = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    const pending = subject
      .post(`${path}/self/submit`)
      .send({ version: saved.version })
      .then((r) => r);
    try {
      let waiters = 0;
      for (let attempt = 0; attempt < 100 && !waiters; attempt++) {
        const { rows: rows } = await f.pool.query<RowDataPacket>(
          "SELECT COUNT(*) AS n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name ='employees'",
          [f.schemaName]
        );
        waiters = Number(rows[0]!.n);
        if (!waiters) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(waiters).toBeGreaterThan(0);
      await f.appointments.replaceDisciplineLead(10, 5, "admin");
      await lateParticipant.query("BEGIN");
      await lateParticipant.query("SELECT id FROM employees WHERE id=5 FOR UPDATE");
      await blocker.query("COMMIT");
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const response = await Promise.race([
          pending,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error("Review attempted a late participant lock")),
              2000
            );
          }),
        ]);
        expect(response.status).toBe(409);
        expect(response.body.code).toBe("routing_changed");
      } finally {
        clearTimeout(timer);
      }
      expect((await subject.get(path).expect(200)).body).toMatchObject({
        state: "draft",
        approverEmployeeId: 5,
        version: saved.version + 1,
      });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await lateParticipant.query("ROLLBACK");
      lateParticipant.release();
      await pending;
      await f.appointments.replaceDisciplineLead(10, 3, "admin");
    }
  }, 30000);
  it("checks exact held recognition under the shared subject lock", async () => {
    const review = await f.reviewerSubmitted(2);
    const subject = await f.agent("subject");
    const lead = await f.agent("lead");
    await lead
      .post(`/api/capability/reviews/${review.id}/decision`)
      .send({ decision: "approve", reason: "", makePrimary: false, version: review.version })
      .expect(200);
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    const pending = subject
      .post("/api/capability/reviews")
      .send({ competencyId: review.competencyId })
      .then((r) => r);
    let waiters = 0;
    try {
      for (let attempt = 0; attempt < 100 && !waiters; attempt++) {
        const { rows: rows } = await f.pool.query<RowDataPacket>(
          "SELECT COUNT(*) AS n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name ='employees'",
          [f.schemaName]
        );
        waiters = Number(rows[0]!.n);
        if (!waiters) await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      await blocker.query("COMMIT");
      blocker.release();
    }
    const response = await pending;
    expect(waiters).toBeGreaterThan(0);
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("already_recognised");
  }, 30000);
});
