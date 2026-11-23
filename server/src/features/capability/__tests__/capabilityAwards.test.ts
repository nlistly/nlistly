import type { QueryResultRow as RowDataPacket } from "pg";
import { qualificationReadiness } from "@nlistly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
vi.mock("../../../db/index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("capability award transactions on real PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createReviewFixture>>;
  beforeAll(async () => {
    f = await createReviewFixture(url!, { prepareLeadDraft: true });
  }, 30000);
  afterAll(async () => f?.cleanup());
  async function snapshot() {
    const rows: Record<string, unknown> = {};
    for (const table of [
      "employees",
      "competency_reviews",
      "competency_assessments",
      "employee_competency_awards",
      "audit_events",
    ])
      rows[table] = (await f.pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows;
    return rows;
  }
  it("rolls back award primary decision and audit together", async () => {
    const review = await f.reviewerSubmitted();
    const lead = await f.agent("lead");
    const path = `/api/capability/reviews/${review.id}/decision`;
    const payload = {
      decision: "approve",
      reason: "Synthetic justification",
      makePrimary: true,
      version: review.version,
    };
    for (const table of ["audit_events", "employee_competency_awards"]) {
      const before = await snapshot();
      await f.pool.query(
        `CREATE OR REPLACE FUNCTION fixture_award_failure_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='synthetic storage failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_award_failure BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION fixture_award_failure_function()`
      );
      try {
        const failed = await lead.post(path).send(payload).expect(500);
        expect(JSON.stringify(failed.body)).not.toMatch(
          /synthetic storage failure|INSERT|Synthetic justification/
        );
        expect(await snapshot()).toEqual(before);
      } finally {
        await f.pool.query(`DROP TRIGGER fixture_award_failure ON ${table}`);
      }
    }
    const blocker = await f.pool.connect();
    const otherLead = await f.agent("lead");
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    let pending: Promise<unknown[]> | undefined;
    try {
      pending = Promise.all([
        lead
          .post(path)
          .send(payload)
          .then((r) => r),
        otherLead
          .post(path)
          .send(payload)
          .then((r) => r),
      ]);
      let waiters = 0;
      for (let attempt = 0; attempt < 100 && waiters < 2; attempt++) {
        const { rows: rows } = await f.pool.query<RowDataPacket>(
          "SELECT COUNT(DISTINCT waiting.pid) AS n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name ='employees'",
          [f.schemaName]
        );
        waiters = Number(rows[0]!.n);
        if (waiters < 2) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await blocker.query("COMMIT");
      const results = (await pending) as Array<{ status: number }>;
      expect(waiters).toBe(2);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const { rows: awards } = await f.pool.query(
        'SELECT "competencyId","reviewId" FROM employee_competency_awards WHERE "reviewId"=$1',
        [review.id]
      );
      expect(awards).toEqual([{ competencyId: review.competencyId, reviewId: review.id }]);
      const { rows: decisions } = await f.pool.query(
        "SELECT id FROM audit_events WHERE \"entityType\"='competency_review' AND \"entityId\"=$1 AND action='review_approved'",
        [review.id]
      );
      expect(decisions).toHaveLength(1);
      expect(
        (await lead.get(`/api/capability/reviews/${review.id}`).expect(200)).body
      ).toMatchObject({ state: "approved", primaryCompetencyId: review.competencyId });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await pending;
    }
  }, 30000);
  it("keeps earlier awards and lets the lead choose primary at award time", async () => {
    const lead = await f.agent("lead");
    const { rows: before } = await f.pool.query<RowDataPacket>(
      'SELECT id,"competencyId" FROM employee_competency_awards WHERE "employeeId"=1 AND "revokedAt" IS NULL'
    );
    const { rows: employee } = await f.pool.query<RowDataPacket>(
      'SELECT "competencyId" FROM employees WHERE id=1'
    );
    let primary = employee[0]!.competencyId as number | null;
    const awarded: number[] = before.map((a) => Number(a.competencyId));
    for (const makePrimary of [false, false, true]) {
      const review = await f.reviewerSubmitted(2);
      const path = `/api/capability/reviews/${review.id}/decision`;
      await lead
        .post(path)
        .send({ version: review.version, decision: "approve", reason: "" })
        .expect(400);
      const approved = (
        await lead
          .post(path)
          .send({ version: review.version, decision: "approve", reason: "", makePrimary })
          .expect(200)
      ).body;
      if (!awarded.length || makePrimary) primary = review.competencyId;
      awarded.push(review.competencyId);
      expect(approved.primaryCompetencyId).toBe(primary);
      expect(
        approved.activeAwards.map((a: { competencyId: number }) => a.competencyId).sort()
      ).toEqual([...awarded].sort());
      expect(approved.activeAwards.filter((a: { primary: boolean }) => a.primary)).toHaveLength(1);
      for (const competencyId of awarded)
        expect(qualificationReadiness(competencyId, approved.activeAwards).state).toBe(
          "recognised"
        );
      expect(qualificationReadiness(999999, approved.activeAwards).state).toBe("not_recorded");
    }
    const directory = (
      await (await f.agent("subject")).get("/api/capability/directory").expect(200)
    ).body;
    const subject = directory.find((entry: { id: number }) => entry.id === 1);
    expect(subject.awards).toHaveLength(awarded.length);
    expect(subject.awards.filter((a: { primary: boolean }) => a.primary)).toHaveLength(1);
    const { rows: after } = await f.pool.query<RowDataPacket>(
      'SELECT id,"competencyId" FROM employee_competency_awards WHERE "employeeId"=1 AND "revokedAt" IS NULL'
    );
    for (const previous of before) expect(after).toContainEqual(previous);
  });
  it("revokes an award with an active replacement primary", async () => {
    const lead = await f.agent("lead");
    const otherLead = await f.agent("replacement");
    async function approve(makePrimary: boolean) {
      const r = await f.reviewerSubmitted(2);
      return (
        await lead
          .post(`/api/capability/reviews/${r.id}/decision`)
          .send({ decision: "approve", reason: "", makePrimary, version: r.version })
          .expect(200)
      ).body;
    }
    const primary = await approve(true);
    const secondary = await approve(false);
    await f.pool.query(
      "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (900,'Cross-discipline fixture',20)"
    );
    const criterion = await f.frameworks.createCriterion(
      20,
      {
        code: "cross",
        name: "Cross fixture",
        description: "Synthetic",
        scaleVersionId: f.scale.id,
        anchors: [
          { rank: 1, text: "One" },
          { rank: 2, text: "Two" },
        ],
      },
      "replacement"
    );
    const draft = await f.frameworks.createFramework(
      900,
      { scaleVersionId: f.scale.id, criteria: [{ criterionId: criterion.id, targetRank: 2 }] },
      "replacement"
    );
    await f.frameworks.publishFramework(draft.id, { version: draft.version }, "replacement");
    const subject = await f.agent("subject");
    const reviewer = await f.agent("reviewer");
    let cross = (
      await subject.post("/api/capability/reviews").send({ competencyId: 900 }).expect(201)
    ).body;
    const crossPath = `/api/capability/reviews/${cross.id}`;
    const answers = [
      { criterionId: criterion.id, rank: 2, narrative: "Cross fixture evidence", links: [] },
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
      await otherLead
        .put(`${crossPath}/approver`)
        .send({ version: cross.version, answers })
        .expect(200)
    ).body;
    cross = (
      await otherLead
        .post(`${crossPath}/decision`)
        .send({ decision: "approve", reason: "", makePrimary: false, version: cross.version })
        .expect(200)
    ).body;
    const award = primary.award;
    const path = `/api/capability/awards/${award.id}/revoke`;
    const payload = {
      version: award.version,
      reason: "Explicit synthetic revocation",
      replacementAwardId: cross.award.id,
    };
    await (await f.agent("admin")).post(path).send(payload).expect(404);
    await otherLead.post(path).send(payload).expect(404);
    await lead
      .post(path)
      .send({ ...payload, reason: " " })
      .expect(400);
    for (const replacementAwardId of [null, award.id, 999999])
      await lead
        .post(path)
        .send({ ...payload, replacementAwardId })
        .expect(409);
    const before = await snapshot();
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION fixture_revoke_failure_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='synthetic revoke audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_revoke_failure BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fixture_revoke_failure_function()"
    );
    try {
      await lead.post(path).send(payload).expect(500);
      expect(await snapshot()).toEqual(before);
    } finally {
      await f.pool.query("DROP TRIGGER fixture_revoke_failure ON audit_events");
    }
    const revoked = (await lead.post(path).send(payload).expect(200)).body;
    expect(revoked).toMatchObject({
      award: {
        id: award.id,
        reviewId: award.reviewId,
        awardedAt: award.awardedAt,
        awardedByEmployeeId: award.awardedByEmployeeId,
        revokedAt: expect.any(String),
        version: 2,
      },
      primaryCompetencyId: 900,
    });
    expect(qualificationReadiness(award.competencyId, revoked.activeAwards).state).toBe(
      "not_recorded"
    );
    expect(qualificationReadiness(secondary.award.competencyId, revoked.activeAwards).state).toBe(
      "recognised"
    );
    await lead.post(path).send(payload).expect(409);
    const secondaryPath = `/api/capability/awards/${secondary.award.id}/revoke`;
    await lead
      .post(secondaryPath)
      .send({ version: 1, reason: "Nonprimary", replacementAwardId: cross.award.id })
      .expect(409);
    await lead
      .post(secondaryPath)
      .send({ version: 1, reason: "Nonprimary", replacementAwardId: null })
      .expect(200)
      .expect(({ body }) => expect(body.primaryCompetencyId).toBe(900));
    // Revoke every remaining nonprimary, then the last primary may only clear.
    const { rows: remaining } = await f.pool.query<RowDataPacket>(
      'SELECT id,"competencyId",version FROM employee_competency_awards WHERE "employeeId"=1 AND "revokedAt" IS NULL'
    );
    for (const a of remaining.filter((a) => a.competencyId !== 900))
      await lead
        .post(`/api/capability/awards/${a.id}/revoke`)
        .send({ version: a.version, reason: "Explicit cleanup", replacementAwardId: null })
        .expect(200);
    await otherLead
      .post(`/api/capability/awards/${cross.award.id}/revoke`)
      .send({ version: 1, reason: "Last recognition explicitly revoked", replacementAwardId: null })
      .expect(200)
      .expect(({ body }) => {
        expect(body.primaryCompetencyId).toBeNull();
        expect(body.activeAwards).toEqual([]);
      });
  });
  it("uses current revocation authority without granting terminal review access", async () => {
    const lead = await f.agent("lead");
    async function approved(makePrimary: boolean) {
      const review = await f.reviewerSubmitted(2);
      return (
        await lead
          .post(`/api/capability/reviews/${review.id}/decision`)
          .send({ decision: "approve", reason: "", makePrimary, version: review.version })
          .expect(200)
      ).body;
    }
    const primary = await approved(true);
    const replacement = await approved(false);
    const expiredSource = await approved(false);
    await lead
      .post(`/api/capability/awards/${expiredSource.award.id}/revoke`)
      .send({ version: 1, reason: "Explicit, not expiry", replacementAwardId: null })
      .expect(200);
    const framework = await f.target();
    const otherSubject = await f.agent("manager");
    const reviewer = await f.agent("reviewer");
    await f.pool.query('UPDATE employees SET "lineManagerId"=2 WHERE id=6');
    let other = (
      await otherSubject
        .post("/api/capability/reviews")
        .send({ competencyId: framework.competencyId })
        .expect(201)
    ).body;
    const otherPath = `/api/capability/reviews/${other.id}`;
    other = (
      await otherSubject
        .put(`${otherPath}/self`)
        .send({ version: other.version, answers: f.answers(2) })
        .expect(200)
    ).body;
    other = (
      await otherSubject
        .post(`${otherPath}/self/submit`)
        .send({ version: other.version })
        .expect(200)
    ).body;
    other = (
      await reviewer
        .put(`${otherPath}/reviewer`)
        .send({ version: other.version, answers: f.answers(2) })
        .expect(200)
    ).body;
    other = (
      await reviewer
        .post(`${otherPath}/reviewer/submit`)
        .send({ version: other.version })
        .expect(200)
    ).body;
    other = (
      await lead
        .put(`${otherPath}/approver`)
        .send({ version: other.version, answers: f.answers(2) })
        .expect(200)
    ).body;
    other = (
      await lead
        .post(`${otherPath}/decision`)
        .send({ decision: "approve", reason: "", makePrimary: false, version: other.version })
        .expect(200)
    ).body;
    const path = `/api/capability/awards/${primary.award.id}/revoke`;
    for (const replacementAwardId of [expiredSource.award.id, other.award.id])
      await lead
        .post(path)
        .send({ version: 1, reason: "Invalid replacement", replacementAwardId })
        .expect(409);
    await f.appointments.replaceDisciplineLead(10, 5, "admin");
    try {
      const newLead = await f.agent("replacement");
      await newLead.get(`/api/capability/reviews/${primary.id}`).expect(404);
      await lead
        .post(path)
        .send({ version: 1, reason: "Old appointment", replacementAwardId: replacement.award.id })
        .expect(404);
      await newLead
        .post(path)
        .send({
          version: 1,
          reason: "Current lead explicit revocation",
          replacementAwardId: replacement.award.id,
        })
        .expect(200);
      await newLead.get(`/api/capability/reviews/${primary.id}`).expect(404);
      expect(
        (await lead.get(`/api/capability/reviews/${primary.id}`).expect(200)).body
          .reviewerAssessment
      ).toEqual(primary.reviewerAssessment);
    } finally {
      await f.appointments.replaceDisciplineLead(10, 3, "admin");
    }
  });
  it("does not let a justification replace missing submitted reviewer ratings", async () => {
    const review = await f.reviewerSubmitted();
    const lead = await f.agent("lead");
    await f.pool.query(
      "UPDATE competency_assessments SET answers=jsonb_build_array() WHERE \"reviewId\"=$1 AND phase='reviewer'",
      [review.id]
    );
    await lead
      .post(`/api/capability/reviews/${review.id}/decision`)
      .send({
        decision: "approve",
        reason: "Justification cannot replace ratings",
        makePrimary: false,
        version: review.version,
      })
      .expect(400);
    const { rows: awards } = await f.pool.query(
      'SELECT id FROM employee_competency_awards WHERE "reviewId"=$1',
      [review.id]
    );
    expect(awards).toEqual([]);
    expect((await lead.get(`/api/capability/reviews/${review.id}`).expect(200)).body.state).toBe(
      "reviewer_submitted"
    );
  });
});
