import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CapabilityReviewDetail } from "@nlistly/shared";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";

vi.mock("../../../db/index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!url)("discipline lead final assessments on owned PostgreSQL and HTTP", () => {
  let f: Awaited<ReturnType<typeof createReviewFixture>>;
  beforeAll(async () => {
    f = await createReviewFixture(url!);
  }, 30000);
  afterAll(async () => f?.cleanup());

  it.each(["approve", "reject"] as const)(
    "keeps actual lead ratings as the cross-qualification baseline after %s despite a newer manager submission",
    async (decision) => {
      const lower = await f.target();
      const draft = await f.frameworks.createFramework(
        lower.competencyId,
        { scaleVersionId: f.scale.id, criteria: [{ criterionId: f.criterion.id, targetRank: 1 }] },
        "lead"
      );
      await f.frameworks.publishFramework(draft.id, { version: draft.version }, "lead");
      const initial: CapabilityReviewDetail = await f.reviewerSubmitted(1, lower.competencyId);
      const lead = await f.agent("lead");
      const path = `/api/capability/reviews/${initial.id}`;
      const saved = (
        await lead
          .put(`${path}/approver`)
          .send({
            version: initial.version,
            answers: f.answers(2, "Actual above-target lead score"),
          })
          .expect(200)
      ).body;
      const completed = (
        await lead
          .post(`${path}/decision`)
          .send({
            version: saved.version,
            decision,
            reason:
              decision === "reject"
                ? "Qualification not awarded; retain observed criterion proficiency"
                : "",
            makePrimary: false,
          })
          .expect(200)
      ).body;
      expect(completed.approverAssessment.answers[0].rank).toBe(2);
      expect(Boolean(completed.award)).toBe(decision === "approve");
      await f.pool.query(
        'UPDATE competency_assessments SET "submittedAt"=$1 WHERE "reviewId"=$2 AND phase=\'approver\'',
        ["2024-06-01T12:00:00Z", initial.id]
      );
      const higher = await f.target();
      const subject = await f.agent("subject");
      const target = (
        await subject
          .post("/api/capability/targets")
          .send({ competencyId: higher.competencyId, targetDate: null })
          .expect(201)
      ).body;
      const pending: CapabilityReviewDetail = await f.reviewerSubmitted(1, higher.competencyId);
      await f.pool.query(
        'UPDATE competency_assessments SET "submittedAt"=$1 WHERE "reviewId"=$2 AND phase=\'reviewer\'',
        ["2025-06-01T12:00:00Z", pending.id]
      );
      const me = (await subject.get("/api/capability/me").expect(200)).body;
      expect(
        me.targets.find((entry: { id: number }) => entry.id === target.id).gaps[0]
      ).toMatchObject({
        gap: { state: "at_or_above_target", targetRank: 2, rank: 2 },
        reviewerObservation: {
          phase: "approver",
          rank: 2,
          reviewId: initial.id,
          reviewState: decision === "approve" ? "approved" : "rejected",
        },
      });
    }
  );

  it("retains the manager evidence basis for reviews approved before final lead scoring existed", async () => {
    const legacy: CapabilityReviewDetail = await f.reviewerSubmitted(1);
    await f.pool.query(
      'UPDATE competency_reviews SET state=\'approved\', "decidedAt"=now(), "decidedByEmployeeId"=3 WHERE id=$1',
      [legacy.id]
    );
    await f.pool.query(
      'INSERT INTO employee_competency_awards ("employeeId","competencyId","reviewId","awardedByEmployeeId","createdByEmployeeId","awardedAt") VALUES (1,$1,$2,3,3,now())',
      [legacy.competencyId, legacy.id]
    );
    const subject = await f.agent("subject");
    const target = (
      await subject
        .post("/api/capability/targets")
        .send({ competencyId: legacy.competencyId, targetDate: null })
        .expect(201)
    ).body;
    const me = (await subject.get("/api/capability/me").expect(200)).body;
    expect(
      me.targets.find((entry: { id: number }) => entry.id === target.id).gaps[0].reviewerObservation
    ).toMatchObject({ phase: "reviewer", rank: 1, reviewId: legacy.id });
    const retained = (await subject.get(`/api/capability/reviews/${legacy.id}`).expect(200)).body;
    expect(retained.approverAssessment).toBeNull();
    expect(retained.reviewerAssessment).toEqual(legacy.reviewerAssessment);
  });

  it("requires justification from the lead's below-target ratings even when the manager rated at target", async () => {
    const initial: CapabilityReviewDetail = await f.reviewerSubmitted(2);
    const lead = await f.agent("lead");
    const path = `/api/capability/reviews/${initial.id}`;
    const draft = (
      await lead
        .put(`${path}/approver`)
        .send({
          version: initial.version,
          answers: f.answers(1, "Lead observed a shortfall"),
        })
        .expect(200)
    ).body as CapabilityReviewDetail;
    await lead
      .post(`${path}/decision`)
      .send({
        version: draft.version,
        decision: "approve",
        reason: "",
        makePrimary: false,
      })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("justification_required"));
    expect((await lead.get(path).expect(200)).body).toEqual(draft);
    const approved = (
      await lead
        .post(`${path}/decision`)
        .send({
          version: draft.version,
          decision: "approve",
          reason: "Recognised with a development plan",
          makePrimary: false,
        })
        .expect(200)
    ).body as CapabilityReviewDetail;
    expect(approved.belowTargetCriterionIds).toEqual([f.criterion.id]);
    expect(approved.approverAssessment?.answers[0]?.rank).toBe(1);
    expect(approved.reviewerAssessment?.answers[0]?.rank).toBe(2);
  });

  it("freezes an independently scored rejected assessment without awarding the qualification", async () => {
    const initial: CapabilityReviewDetail = await f.reviewerSubmitted(2);
    const lead = await f.agent("lead");
    const path = `/api/capability/reviews/${initial.id}`;
    const draft = (
      await lead
        .put(`${path}/approver`)
        .send({
          version: initial.version,
          answers: f.answers(1, "Lead's final comments"),
        })
        .expect(200)
    ).body as CapabilityReviewDetail;
    const rejected = (
      await lead
        .post(`${path}/decision`)
        .send({
          version: draft.version,
          decision: "reject",
          reason: "Further demonstrated practice needed",
        })
        .expect(200)
    ).body as CapabilityReviewDetail;
    expect(rejected).toMatchObject({
      state: "rejected",
      award: null,
      approverAssessment: {
        submittedAt: rejected.decidedAt,
        answers: f.answers(1, "Lead's final comments"),
      },
    });
    expect(
      (
        await f.pool.query('SELECT id FROM employee_competency_awards WHERE "reviewId"=$1', [
          initial.id,
        ])
      ).rows
    ).toEqual([]);
    expect(
      (await (await f.agent("subject")).get(path).expect(200)).body.approverAssessment
    ).toEqual(rejected.approverAssessment);
  });

  it("rolls back the frozen assessment, award, primary recognition and audit if final auditing fails", async () => {
    const initial: CapabilityReviewDetail = await f.reviewerSubmitted(2);
    const lead = await f.agent("lead");
    const path = `/api/capability/reviews/${initial.id}`;
    const draft = (
      await lead
        .put(`${path}/approver`)
        .send({
          version: initial.version,
          answers: f.answers(2, "Rollback lead evidence"),
        })
        .expect(200)
    ).body as CapabilityReviewDetail;
    const snapshot = async () =>
      Promise.all([
        f.pool.query("SELECT * FROM competency_reviews WHERE id=$1", [initial.id]),
        f.pool.query('SELECT * FROM competency_assessments WHERE "reviewId"=$1 ORDER BY id', [
          initial.id,
        ]),
        f.pool.query('SELECT * FROM employee_competency_awards WHERE "employeeId"=1 ORDER BY id'),
        f.pool.query('SELECT "competencyId" FROM employees WHERE id=1'),
        f.pool.query("SELECT * FROM audit_events ORDER BY id"),
      ]).then((results) => results.map((result) => result.rows));
    const before = await snapshot();
    await f.pool.query(
      `CREATE FUNCTION fail_final_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='review_approved' THEN RAISE EXCEPTION 'synthetic final audit failure'; END IF; RETURN NEW; END $$`
    );
    await f.pool.query(
      "CREATE TRIGGER fail_final_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fail_final_audit()"
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await lead
        .post(`${path}/decision`)
        .send({
          version: draft.version,
          decision: "approve",
          reason: "",
          makePrimary: true,
        })
        .expect(500);
      expect(await snapshot()).toEqual(before);
      expect((await lead.get(path).expect(200)).body).toEqual(draft);
    } finally {
      log.mockRestore();
      await f.pool.query("DROP TRIGGER fail_final_audit ON audit_events");
      await f.pool.query("DROP FUNCTION fail_final_audit()");
    }
  });

  it("permits only one concurrent lead draft writer at the expected review version", async () => {
    const review: CapabilityReviewDetail = await f.reviewerSubmitted(2);
    const first = await f.agent("lead");
    const second = await f.agent("lead");
    const path = `/api/capability/reviews/${review.id}`;
    const results = await Promise.all([
      first
        .put(`${path}/approver`)
        .send({ version: review.version, answers: f.answers(1, "First independent draft") }),
      second
        .put(`${path}/approver`)
        .send({ version: review.version, answers: f.answers(2, "Second independent draft") }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const winner = results.find((result) => result.status === 200)!.body as CapabilityReviewDetail;
    expect((await first.get(path).expect(200)).body).toEqual(winner);
    expect(
      (
        await f.pool.query(
          'SELECT id FROM competency_assessments WHERE "reviewId"=$1 AND phase=\'approver\' AND "supersededAt" IS NULL',
          [review.id]
        )
      ).rows
    ).toHaveLength(1);
  });

  it("uses submitted lead ratings for personal gaps but never exposes or uses a lead draft", async () => {
    const initial: CapabilityReviewDetail = await f.reviewerSubmitted(1);
    const lead = await f.agent("lead");
    const subject = await f.agent("subject");
    const path = `/api/capability/reviews/${initial.id}`;
    const target = (
      await subject
        .post("/api/capability/targets")
        .send({
          competencyId: initial.competencyId,
          targetDate: null,
        })
        .expect(201)
    ).body;
    const gap = async () => {
      const me = (await subject.get("/api/capability/me").expect(200)).body;
      return me.targets.find((entry: { id: number }) => entry.id === target.id).gaps[0];
    };
    const baseline = (await gap()).reviewerObservation;
    expect(baseline).toMatchObject({ rank: 1 });
    const draft = (
      await lead
        .put(`${path}/approver`)
        .send({
          answers: f.answers(2, "Final lead practice"),
          version: initial.version,
        })
        .expect(200)
    ).body as CapabilityReviewDetail;
    expect((await gap()).reviewerObservation).toEqual(baseline);
    await lead
      .post(`${path}/decision`)
      .send({
        decision: "approve",
        reason: "",
        makePrimary: true,
        version: draft.version,
      })
      .expect(200);
    expect((await gap()).reviewerObservation).toMatchObject({
      phase: "approver",
      rank: 2,
      reviewId: initial.id,
    });
    expect((await gap()).gap).toMatchObject({ state: "at_or_above_target" });
  });

  it("supersedes an outgoing lead's private draft and lets the newly appointed lead start fresh", async () => {
    const initial: CapabilityReviewDetail = await f.reviewerSubmitted();
    const lead = await f.agent("lead");
    const path = `/api/capability/reviews/${initial.id}`;
    const draft = (
      await lead
        .put(`${path}/approver`)
        .send({
          version: initial.version,
          answers: f.answers(1, "Outgoing lead private draft"),
        })
        .expect(200)
    ).body as CapabilityReviewDetail;
    try {
      await f.appointments.replaceDisciplineLead(10, 5, "admin");
      await lead.get(path).expect(404);
      await lead.put(`${path}/approver`).send({ version: draft.version, answers: [] }).expect(404);
      const replacement = await f.agent("replacement");
      const rebound = (await replacement.get(path).expect(200)).body as CapabilityReviewDetail;
      expect(rebound).toMatchObject({
        approverEmployeeId: 5,
        approverAssessment: null,
        version: draft.version + 1,
      });
      expect(JSON.stringify(rebound)).not.toContain("Outgoing lead private draft");
      const fresh = (
        await replacement
          .put(`${path}/approver`)
          .send({
            version: rebound.version,
            answers: f.answers(2, "New lead's independent draft"),
          })
          .expect(200)
      ).body as CapabilityReviewDetail;
      expect(fresh.approverAssessment?.authorEmployeeId).toBe(5);
      const stored = (
        await f.pool.query(
          'SELECT attempt, "authorEmployeeId", "supersededAt" FROM competency_assessments WHERE "reviewId"=$1 AND phase=\'approver\' ORDER BY attempt',
          [initial.id]
        )
      ).rows;
      expect(stored).toHaveLength(2);
      expect(stored[0]).toMatchObject({
        attempt: 1,
        authorEmployeeId: 3,
        supersededAt: expect.any(Date),
      });
      expect(stored[1]).toMatchObject({ attempt: 2, authorEmployeeId: 5, supersededAt: null });
    } finally {
      await f.appointments.replaceDisciplineLead(10, 3, "admin");
    }
  });

  it("requires a saved complete lead assessment before a final decision", async () => {
    const review: CapabilityReviewDetail = await f.reviewerSubmitted(2);
    const lead = await f.agent("lead");
    const path = `/api/capability/reviews/${review.id}`;
    await lead
      .post(`${path}/decision`)
      .send({
        decision: "approve",
        reason: "",
        makePrimary: true,
        version: review.version,
      })
      .expect(409);
    const draft = (
      await lead
        .put(`${path}/approver`)
        .send({
          answers: f.answers(null, "Not yet rated"),
          version: review.version,
        })
        .expect(200)
    ).body as CapabilityReviewDetail;
    await lead
      .post(`${path}/decision`)
      .send({
        decision: "approve",
        reason: "",
        makePrimary: true,
        version: draft.version,
      })
      .expect(400);
    expect((await lead.get(path).expect(200)).body).toEqual(draft);
    expect(
      (
        await f.pool.query('SELECT id FROM employee_competency_awards WHERE "reviewId"=$1', [
          review.id,
        ])
      ).rows
    ).toEqual([]);
  });

  it("submits the lead's independent ratings with the award and preserves the earlier assessments", async () => {
    const initial: CapabilityReviewDetail = await f.reviewerSubmitted(1);
    const lead = await f.agent("lead");
    const path = `/api/capability/reviews/${initial.id}`;
    const answers = f.answers(2, "Lead observed independent practice");
    const draft = (
      await lead.put(`${path}/approver`).send({ answers, version: initial.version }).expect(200)
    ).body as CapabilityReviewDetail;
    const decided = (
      await lead
        .post(`${path}/decision`)
        .send({
          decision: "approve",
          reason: "",
          makePrimary: true,
          version: draft.version,
        })
        .expect(200)
    ).body as CapabilityReviewDetail;
    expect(decided).toMatchObject({
      state: "approved",
      version: draft.version + 1,
      belowTargetCriterionIds: [],
      approverAssessment: { answers, version: 2, submittedAt: decided.decidedAt },
      award: { reviewId: initial.id },
    });
    expect(decided.approverAssessment?.submittedAt).toBeTruthy();
    expect(decided.selfAssessment).toEqual(initial.selfAssessment);
    expect(decided.reviewerAssessment).toEqual(initial.reviewerAssessment);
    for (const username of ["subject", "reviewer", "lead"])
      expect(
        (await (await f.agent(username)).get(path).expect(200)).body.approverAssessment
      ).toEqual(decided.approverAssessment);
    await lead
      .put(`${path}/approver`)
      .send({ answers: f.answers(1), version: decided.version })
      .expect(409);
    expect((await lead.get(path).expect(200)).body).toEqual(decided);
    expect(
      (
        await f.pool.query(
          'SELECT answers, "submittedAt" FROM competency_assessments WHERE "reviewId"=$1 AND phase=\'approver\'',
          [initial.id]
        )
      ).rows[0]
    ).toMatchObject({ answers, submittedAt: new Date(decided.decidedAt!) });
  });

  it("saves a versioned lead-only partial draft without changing submitted evidence", async () => {
    const review: CapabilityReviewDetail = await f.reviewerSubmitted();
    const lead = await f.agent("lead");
    const path = `/api/capability/reviews/${review.id}`;
    const answers = f.answers(null, "Private lead draft sentinel");
    const saved = (
      await lead.put(`${path}/approver`).send({ version: review.version, answers }).expect(200)
    ).body as CapabilityReviewDetail;
    expect(saved).toMatchObject({
      state: "reviewer_submitted",
      version: review.version + 1,
      approverAssessment: { phase: "approver", authorEmployeeId: 3, answers, submittedAt: null },
    });
    expect(saved.selfAssessment).toEqual(review.selfAssessment);
    expect(saved.reviewerAssessment).toEqual(review.reviewerAssessment);
    expect((await lead.get(path).expect(200)).body).toEqual(saved);
    for (const username of ["subject", "reviewer"]) {
      const client = await f.agent(username);
      const visible = (await client.get(path).expect(200)).body;
      expect(visible.approverAssessment).toBeNull();
      expect(JSON.stringify(visible)).not.toContain("Private lead draft sentinel");
      await client.put(`${path}/approver`).send({ version: saved.version, answers }).expect(404);
    }
    for (const username of ["admin", "manager", "replacement"])
      await (
        await f.agent(username)
      )
        .put(`${path}/approver`)
        .send({ version: saved.version, answers })
        .expect(404);
    await lead.put(`${path}/approver`).send({ version: review.version, answers: [] }).expect(409);
    expect((await lead.get(path).expect(200)).body).toEqual(saved);
    const stored = await f.pool.query(
      'SELECT phase, answers, "submittedAt" FROM competency_assessments WHERE "reviewId"=$1 ORDER BY phase',
      [review.id]
    );
    expect(stored.rows).toHaveLength(3);
    expect(stored.rows.find((row) => row.phase === "approver")).toMatchObject({
      answers,
      submittedAt: null,
    });
  });
});
