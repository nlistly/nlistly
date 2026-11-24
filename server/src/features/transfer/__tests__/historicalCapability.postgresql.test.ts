import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
import { createHistoricalCapabilityStore } from "../../../db/transfer/historicalCapability.js";
import { historicalWorkbook } from "../../../__tests__/fixtures/historicalWorkbookFixture.js";
import { DEFAULT_HISTORICAL_COLUMNS } from "../historicalWorkbook.js";
import request from "supertest";
import { createCapabilityDevelopmentStore } from "../../../db/capability/capabilityDevelopment.js";
import { readHistoricalObservations } from "../../../db/transfer/historicalObservations.js";
import { employeeCompetencyAwards, employees } from "../../../db/schema.js";
import { eq } from "drizzle-orm";
import type { QueryResultRow as RowDataPacket } from "pg";
import type { HistoricalImportRequest, HistoricalPreview } from "@nlistly/shared";
vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("historical imports on real PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createReviewFixture>>;
  beforeEach(async () => {
    f = await createReviewFixture(url!, { prepareLeadDraft: true });
    await f.target();
  }, 120000);
  afterEach(async () => f?.cleanup());
  async function batchFor(employeeId = 1) {
    const store = createHistoricalCapabilityStore(f.database);
    const frame = (await store.context("lead")).frameworks[0]!;
    const data: HistoricalImportRequest = {
      backfill: { [employeeId]: frame.snapshot.competencyId },
      files: [
        {
          filename: `employee${employeeId} - 20240530.xlsx`,
          content: (await historicalWorkbook()).toString("base64"),
          employeeId,
          frameworkVersionId: frame.id,
          assessmentDate: "2024-05-31",
          assessorEmployeeId: 2,
          assessorLabel: "",
          qualificationConfirmed: true,
          validityConfirmed: true,
          mapping: {
            columns: DEFAULT_HISTORICAL_COLUMNS,
            criteria: { EF01: frame.snapshot.criteria[0]!.criterionId },
            levels: { "0": 1, "2": frame.snapshot.levels.at(-1)!.rank },
            excludedCodes: ["SE06"],
          },
        },
      ],
    };
    return { store, frame, data };
  }
  async function waiters(count: number) {
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      const { rows: rows } = await f.pool.query<RowDataPacket>(
        "SELECT count(DISTINCT waiting.pid) count FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0",
        [f.schemaName]
      );
      if (Number(rows[0]!.count) >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("Expected owned-engine lock waiters were not observed");
  }
  it.each(["revoked appointment", "disabled identity", "roleless identity"])(
    "fails closed after preview on a %s without historical, recognition or audit writes",
    async (change) => {
      const { store, data } = await batchFor();
      const preview = await store.preview(data, "lead");
      if (change === "revoked appointment")
        await f.pool.query('UPDATE disciplines SET "leadEmployeeId"=5 WHERE id=10');
      else if (change === "disabled identity")
        await f.pool.query("UPDATE employees SET disabled=true WHERE namecode='lead'");
      else await f.pool.query("UPDATE employees SET \"securityRole\"=NULL WHERE namecode='lead'");
      const before: unknown[] = [];
      for (const table of [
        "historical_competency_assessments",
        "employee_competency_awards",
        "audit_events",
        "employees",
      ])
        before.push((await f.pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows);
      expect((await store.importBatch(data, preview.token, "lead"))[0]).toMatchObject({
        status: "invalid",
        imported: 0,
        qualification: "unchanged",
      });
      const after: unknown[] = [];
      for (const table of [
        "historical_competency_assessments",
        "employee_competency_awards",
        "audit_events",
        "employees",
      ])
        after.push((await f.pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows);
      expect(after).toEqual(before);
    }
  );
  it("imports a historical source without a fake review and grants fill-only recognition, idempotently", async () => {
    const store = createHistoricalCapabilityStore(f.database);
    const context = await store.context("lead");
    const framework = context.frameworks[0]!;
    const code = framework.snapshot.criteria[0]!.criterionId;
    const content = (await historicalWorkbook()).toString("base64");
    const data: HistoricalImportRequest = {
      backfill: { "1": framework.snapshot.competencyId },
      files: [
        {
          filename: "subject - 20240530.xlsx",
          content,
          employeeId: 1,
          frameworkVersionId: framework.id,
          assessmentDate: "2024-05-31",
          assessorEmployeeId: 2,
          assessorLabel: "",
          qualificationConfirmed: true,
          validityConfirmed: true,
          mapping: {
            columns: DEFAULT_HISTORICAL_COLUMNS,
            criteria: { EF01: code },
            levels: { "0": 1, "2": framework.snapshot.levels.at(-1)!.rank },
            excludedCodes: ["SE06"],
          },
        },
      ],
    };
    const preview = await store.preview(data, "lead");
    expect(preview.files[0]?.status).toBe("new");
    const result = await store.importBatch(data, preview.token, "lead");
    expect(result[0]).toMatchObject({ status: "imported", imported: 1, qualification: "set" });
    const next = await store.preview(data, "lead");
    expect(next.files[0]?.status).toBe("duplicate");
    expect((await store.importBatch(data, next.token, "lead"))[0]).toMatchObject({
      imported: 0,
      skipped: 1,
      qualification: "unchanged",
    });
    const records = await store.list("subject");
    expect(records).toHaveLength(1);
    expect(await store.get(records[0]!.id, "subject")).toMatchObject({
      selfAnswers: [{ rank: 1 }],
      assessmentDate: "2024-05-31",
    });
    expect(await store.list("admin")).toEqual([]);
    const { rows: awards } = await f.pool.query(
      'SELECT "reviewId","historicalAssessmentId" FROM employee_competency_awards WHERE "employeeId"=1'
    );
    expect(awards).toEqual([{ reviewId: null, historicalAssessmentId: records[0]!.id }]);
    const development = createCapabilityDevelopmentStore(f.database);
    await development.createTarget(
      { competencyId: framework.snapshot.competencyId, targetDate: null },
      "subject"
    );
    const own = await development.me("subject");
    expect(own.targets[0]?.gaps[0]?.reviewerObservation).toMatchObject({
      source: "historical",
      rank: 2,
      reviewId: null,
      historicalAssessmentId: records[0]!.id,
      observedAt: "2024-05-31",
    });
  });
  it("requires a historical backfill choice when recognition is missing, but preserves already recorded qualifications", async () => {
    const { store, data, frame } = await batchFor();
    data.backfill["1"] = null;
    const empty = await store.preview(data, "lead");
    expect(empty.employees[0]).toMatchObject({ status: "invalid" });
    expect((await store.importBatch(data, empty.token, "lead"))[0]?.status).toBe("invalid");
    expect(await store.list("subject")).toEqual([]);
    const review = await f.reviewerSubmitted(2, frame.snapshot.competencyId);
    const lead = await f.agent("lead");
    await lead
      .post(`/api/capability/reviews/${review.id}/decision`)
      .send({ decision: "approve", reason: "", makePrimary: true, version: review.version })
      .expect(200);
    const qualified = await store.preview(data, "lead");
    expect(qualified.employees[0]).toMatchObject({
      status: "imported",
      qualification: "unchanged",
    });
    expect((await store.importBatch(data, qualified.token, "lead"))[0]).toMatchObject({
      status: "imported",
      qualification: "unchanged",
      imported: 1,
    });
    const { rows: awards } = await f.pool.query<RowDataPacket>(
      'SELECT "reviewId","historicalAssessmentId" FROM employee_competency_awards WHERE "employeeId"=1'
    );
    expect(awards).toEqual([{ reviewId: review.id, historicalAssessmentId: null }]);
  });
  it("preserves an existing nonprimary award and a different primary while retaining historical evidence", async () => {
    const { store, data, frame } = await batchFor();
    const other = await f.target();
    const lead = await f.agent("lead");
    for (const competencyId of [frame.snapshot.competencyId, other.competencyId]) {
      const review = await f.reviewerSubmitted(2, competencyId);
      await lead
        .post(`/api/capability/reviews/${review.id}/decision`)
        .send({ decision: "approve", reason: "", makePrimary: true, version: review.version })
        .expect(200);
    }
    const { rows: before } = await f.pool.query(
      'SELECT * FROM employee_competency_awards WHERE "employeeId"=1 ORDER BY id'
    );
    const preview = await store.preview(data, "lead");
    expect((await store.importBatch(data, preview.token, "lead"))[0]).toMatchObject({
      imported: 1,
      qualification: "unchanged",
    });
    expect(
      (
        await f.pool.query(
          'SELECT * FROM employee_competency_awards WHERE "employeeId"=1 ORDER BY id'
        )
      ).rows
    ).toEqual(before);
    expect(
      (await f.pool.query<RowDataPacket>('SELECT "competencyId" FROM employees WHERE id=1')).rows
    ).toEqual([{ competencyId: other.competencyId }]);
    const observations = await f.database.transaction(
      (tx) => readHistoricalObservations(tx, eq(employees.id, 1)),
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
    expect(observations).toMatchObject([
      { source: "historical", phase: "self", assessmentDate: "2024-05-31" },
      { source: "historical", phase: "reviewer", confirmed: true, assessmentDate: "2024-05-31" },
    ]);
  });
  it("physically rejects missing, double, mismatched and duplicate historical award sources", async () => {
    const { store, data, frame } = await batchFor();
    const review = await f.selfSubmitted(frame.snapshot.competencyId);
    const other = await f.target();
    const preview = await store.preview(data, "lead");
    await store.importBatch(data, preview.token, "lead");
    const { rows: rows } = await f.pool.query<RowDataPacket>(
      'SELECT * FROM employee_competency_awards WHERE "employeeId"=1 ORDER BY id'
    );
    const award = rows[0]!;
    await expect(
      f.pool.query(
        'UPDATE employee_competency_awards SET "historicalAssessmentId"=NULL WHERE id=$1',
        [award.id]
      )
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      f.pool.query('UPDATE employee_competency_awards SET "reviewId"=$1 WHERE id=$2', [
        review.id,
        award.id,
      ])
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      f.pool.query('UPDATE employee_competency_awards SET "employeeId"=6 WHERE id=$1', [award.id])
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      f.pool.query('UPDATE employee_competency_awards SET "competencyId"=$1 WHERE id=$2', [
        other.competencyId,
        award.id,
      ])
    ).rejects.toMatchObject({ code: "23503" });
    // A revoked duplicate avoids the independent active-award unique key.
    await expect(
      f.pool.query(
        'INSERT INTO employee_competency_awards ("employeeId","competencyId","historicalAssessmentId","awardedAt","awardedByEmployeeId","revokedAt","revokedByEmployeeId","revocationReason","createdByEmployeeId") VALUES (1,$1,$2,CURRENT_TIMESTAMP,3,CURRENT_TIMESTAMP,3,\'Synthetic duplicate\',3)',
        [frame.snapshot.competencyId, award.historicalAssessmentId]
      )
    ).rejects.toMatchObject({ code: "23505" });
    expect(
      (
        await f.pool.query(
          'SELECT * FROM employee_competency_awards WHERE "employeeId"=1 ORDER BY id'
        )
      ).rows
    ).toEqual(rows);
  });
  it("mounts historical APIs for a baseline-user appointed lead without granting a manager import authority", async () => {
    const lead = request.agent(f.app("lead"));
    await lead.post("/api/auth/login").send({ username: "lead", password: "fixture" }).expect(200);
    expect(
      (await lead.get("/api/data-transfer/historical/context").expect(200)).body.canImport
    ).toBe(true);
    const manager = request.agent(f.app("manager"));
    await manager
      .post("/api/auth/login")
      .send({ username: "manager", password: "fixture" })
      .expect(200);
    expect(
      (await manager.get("/api/data-transfer/historical/context").expect(200)).body.canImport
    ).toBe(false);
    await manager
      .post("/api/data-transfer/historical/inspect")
      .send({ filename: "TEST.xlsx", content: (await historicalWorkbook()).toString("base64") })
      .expect(403);
    await request(f.app("lead")).get("/api/data-transfer/historical/records").expect(401);
  });
  it("imports the checked re-award selection through the mounted API", async () => {
    const { store, data, frame } = await batchFor();
    const lead = await f.agent("lead");
    const endpoint = "/api/data-transfer/historical";
    const check = async (batch: HistoricalImportRequest) =>
      (await lead.post(`${endpoint}/preview`).send(batch).expect(200)).body as HistoricalPreview;
    const submit = (batch: HistoricalImportRequest, token?: string) =>
      lead.post(`${endpoint}/import`).send({ ...batch, token });
    const awards = () =>
      f.database.select().from(employeeCompetencyAwards).orderBy(employeeCompetencyAwards.id);
    const competencyId = frame.snapshot.competencyId;
    const consent = { ...data, reaward: { "1": competencyId } };

    // The UI can include consent even when no qualification has previously been revoked.
    const first = await check(consent);
    expect(first.employees).toMatchObject([{ status: "imported", qualification: "set" }]);
    const imported = await submit(consent, first.token);
    expect({ status: imported.status, body: imported.body }).toMatchObject({
      status: 200,
      body: [{ employeeId: 1, imported: 1, qualification: "set" }],
    });
    const [original] = await awards();
    expect(original).toBeDefined();
    await lead
      .post(`/api/capability/awards/${original!.id}/revoke`)
      .send({
        version: original!.version,
        reason: "Synthetic revocation",
        replacementAwardId: null,
      })
      .expect(200);
    const revoked = await awards();

    const next = { ...data, files: [{ ...data.files[0]!, assessmentDate: "2024-06-30" }] };
    const evidenceOnly = await check(next);
    expect(evidenceOnly.employees).toMatchObject([{ qualification: "revoked_conflict" }]);
    const reaward = { ...next, reaward: consent.reaward };
    const checked = await check(reaward);
    expect(checked.employees).toMatchObject([{ status: "imported", qualification: "reawarded" }]);
    await submit(reaward)
      .expect(409)
      .expect(({ body }) => {
        expect(body.code).toBe("preview_required");
      });
    await submit(reaward, evidenceOnly.token)
      .expect(409)
      .expect(({ body }) => {
        expect(body.code).toBe("preview_changed");
      });
    await submit({ ...reaward, reaward: { "1": competencyId + 1 } }, checked.token).expect(400);
    const unknownField = { ...reaward, unexpected: true };
    await submit(unknownField, checked.token).expect(400);
    expect(await awards()).toEqual(revoked);
    expect(await store.list("subject")).toHaveLength(1);

    await submit(reaward, checked.token).expect(200, [
      {
        employeeId: 1,
        status: "imported",
        imported: 1,
        skipped: 0,
        qualification: "reawarded",
        errors: [],
      },
    ]);
    const records = await store.list("subject");
    expect(records).toHaveLength(2);
    expect(await awards()).toEqual([
      ...revoked,
      expect.objectContaining({
        competencyId,
        revokedAt: null,
        reviewId: null,
        historicalAssessmentId: records.find((record) => record.assessmentDate === "2024-06-30")!
          .id,
      }),
    ]);
  });
  it("reads historical list metadata without loading assessment narratives or full framework snapshots", async () => {
    const { store, data } = await batchFor();
    const preview = await store.preview(data, "lead");
    await store.importBatch(data, preview.token, "lead");
    const queries: string[] = [];
    const database = f.snapshotDatabase(f.pool, (query) => queries.push(query));
    const subject = request.agent(f.app("subject", undefined, { database }));
    await subject
      .post("/api/auth/login")
      .send({ username: "subject", password: "fixture" })
      .expect(200);
    queries.length = 0;
    const response = await subject.get("/api/data-transfer/historical/records").expect(200);
    expect(response.body).toHaveLength(1);
    expect(response.body[0]).toMatchObject({
      employeeId: 1,
      assessmentDate: "2024-05-31",
      competencyName: "Synthetic qualification 101",
    });
    const projection = queries.find(
      (query) => query.startsWith("select") && query.includes("historical_competency_assessments")
    );
    expect(projection).toBeDefined();
    expect(projection).not.toMatch(/selfAnswers|assessorAnswers|sourceRows|fileHash|contentHash/);
    expect(projection).toContain("->>");
  });
  it("uses the historical ACL, transfers current-lead access, and never grants an importer administrator evidence access", async () => {
    const { store, data } = await batchFor();
    const preview = await store.preview(data, "admin");
    await store.importBatch(data, preview.token, "admin");
    const [record] = await store.list("subject");
    for (const name of ["subject", "reviewer", "lead"])
      expect((await store.get(record!.id, name)).id).toBe(record!.id);
    for (const name of ["admin", "manager", "replacement"])
      await expect(store.get(record!.id, name)).rejects.toMatchObject({ status: 404 });
    await f.pool.query('UPDATE disciplines SET "leadEmployeeId"=5 WHERE id=10');
    await expect(store.get(record!.id, "lead")).rejects.toMatchObject({ status: 404 });
    expect((await store.get(record!.id, "replacement")).id).toBe(record!.id);
  });
  it("blocks changed same-date history and stale previews without changing existing evidence", async () => {
    const { store, data } = await batchFor();
    const preview = await store.preview(data, "lead");
    await expect(
      store.importBatch(
        { ...data, files: [{ ...data.files[0]!, assessorLabel: "Changed" }] },
        preview.token,
        "lead"
      )
    ).rejects.toMatchObject({ code: "preview_changed" });
    await store.importBatch(data, preview.token, "lead");
    const changed = { ...data, files: [{ ...data.files[0]!, assessorLabel: "Changed" }] };
    const next = await store.preview(changed, "lead");
    expect(next.files[0]?.status).toBe("invalid");
    expect((await store.importBatch(changed, next.token, "lead"))[0]?.status).toBe("invalid");
    expect(await store.list("subject")).toHaveLength(1);
  });
  it("rolls back all employee writes when the metadata audit fails and keeps other employees independent", async () => {
    const { store, data, frame } = await batchFor();
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION historical_failure_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.action='historical_imported' AND ((NEW.details->>'employeeId')::integer)=1 THEN RAISE EXCEPTION USING MESSAGE='owned synthetic audit failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER historical_failure BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION historical_failure_function()"
    );
    const mixed: HistoricalImportRequest = {
      files: [
        ...data.files,
        { ...data.files[0]!, employeeId: 6, filename: "manager - 20240530.xlsx" },
      ],
      backfill: { "1": frame.snapshot.competencyId, "6": frame.snapshot.competencyId },
    };
    try {
      const preview = await store.preview(mixed, "lead");
      const result = await store.importBatch(mixed, preview.token, "lead");
      expect(result).toMatchObject([
        { employeeId: 1, status: "invalid", imported: 0 },
        { employeeId: 6, status: "imported", imported: 1, qualification: "set" },
      ]);
      expect(await store.list("subject")).toEqual([]);
      expect(
        (await f.pool.query<RowDataPacket>('SELECT "competencyId" FROM employees WHERE id=1'))
          .rows[0]!.competencyId
      ).toBeNull();
      expect(
        (
          await f.pool.query<RowDataPacket>(
            'SELECT id FROM employee_competency_awards WHERE "employeeId"=1'
          )
        ).rows
      ).toEqual([]);
    } finally {
      await f.pool.query("DROP TRIGGER historical_failure ON audit_events");
    }
  });
  it("retains unverified assessor text without granting an invented identity and supplies rank-only analytics", async () => {
    const { store, data } = await batchFor();
    data.files[0]!.assessorEmployeeId = null;
    data.files[0]!.assessorLabel = "Unverified legacy assessor";
    const preview = await store.preview(data, "lead");
    await store.importBatch(data, preview.token, "lead");
    const [record] = await store.list("subject");
    expect(record).toMatchObject({
      assessorVerified: false,
      assessorName: "Unverified legacy assessor",
    });
    expect(await store.list("reviewer")).toEqual([]);
    const observations = await f.database.transaction(
      (tx) => readHistoricalObservations(tx, eq(employees.id, 1)),
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
    expect(observations).toMatchObject([
      { source: "historical", phase: "self", assessmentDate: "2024-05-31", answers: [{ rank: 1 }] },
      { source: "historical", phase: "reviewer", answers: [{ rank: 2 }] },
    ]);
    expect(JSON.stringify(observations)).not.toMatch(/narrative|Original evidence|Historical note/);
  });
  it("preserves a concurrent real modern award after an import preview and never revives its later revocation", async () => {
    const { store, data, frame } = await batchFor();
    const review = await f.reviewerSubmitted(2, frame.snapshot.competencyId);
    const preview = await store.preview(data, "lead");
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM disciplines WHERE id=10 FOR UPDATE");
    const lead = await f.agent("lead");
    let approval: Promise<request.Response> | undefined;
    let importing: Promise<Awaited<ReturnType<typeof store.importBatch>>> | undefined;
    try {
      approval = lead
        .post(`/api/capability/reviews/${review.id}/decision`)
        .send({ decision: "approve", reason: "", makePrimary: true, version: review.version })
        .then((response) => response);
      await waiters(1);
      importing = store.importBatch(data, preview.token, "lead");
      await waiters(2);
    } finally {
      await blocker.query("COMMIT");
      blocker.release();
    }
    expect((await approval!).status).toBe(200);
    expect((await importing!)[0]).toMatchObject({ imported: 1, qualification: "unchanged" });
    const { rows: awards } = await f.pool.query<RowDataPacket>(
      'SELECT id,version,"historicalAssessmentId" FROM employee_competency_awards WHERE "employeeId"=1'
    );
    expect(awards).toHaveLength(1);
    expect(awards[0]!.historicalAssessmentId).toBeNull();
    await lead
      .post(`/api/capability/awards/${awards[0]!.id}/revoke`)
      .send({
        version: awards[0]!.version,
        reason: "Synthetic revocation",
        replacementAwardId: null,
      })
      .expect(200);
    const again = await store.preview(data, "lead");
    expect(again.employees[0]?.qualification).toBe("revoked_conflict");
    expect((await store.importBatch(data, again.token, "lead"))[0]?.qualification).toBe(
      "revoked_conflict"
    );
    expect(
      (
        await f.pool.query<RowDataPacket>(
          'SELECT id FROM employee_competency_awards WHERE "employeeId"=1 AND "revokedAt" IS NULL'
        )
      ).rows
    ).toEqual([]);
  }, 30000);
});
