import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
import { createHistoricalCapabilityStore } from "../../../db/transfer/historicalCapability.js";
import { historicalWorkbook } from "../../../__tests__/fixtures/historicalWorkbookFixture.js";
import { DEFAULT_HISTORICAL_COLUMNS, inspectHistoricalWorkbook } from "../historicalWorkbook.js";
import request from "supertest";
import ExcelJS from "exceljs";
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
  it.each(["duplicate", "supplement"])(
    "records missing formal recognition for an existing profile qualification on a confirmed %s import",
    async (mode) => {
      const { store, frame, data } = await batchFor();
      await f.pool.query('UPDATE employees SET "competencyId"=$1 WHERE id=1', [
        frame.snapshot.competencyId,
      ]);
      data.backfill["1"] = null;
      const originalPreview = await store.preview(data, "lead");
      expect((await store.importBatch(data, originalPreview.token, "lead"))[0]).toMatchObject({
        imported: 1,
        qualification: "unchanged",
      });
      const original = await store.get((await store.list("subject"))[0]!.id, "subject");
      expect(
        (await f.pool.query('SELECT id FROM employee_competency_awards WHERE "employeeId"=1')).rows
      ).toEqual([]);
      const profile = (await f.pool.query("SELECT * FROM employees WHERE id=1")).rows[0];
      if (mode === "supplement") {
        const criterion = await f.frameworks.createCriterion(
          10,
          {
            code: "SE06",
            name: "Outside target evidence",
            description: "Retained independently of recognition",
            scaleVersionId: f.scale.id,
            anchors: [
              { rank: 1, text: "Supported" },
              { rank: 2, text: "Independent" },
            ],
          },
          "lead"
        );
        data.files[0]!.mapping.criteria.SE06 = criterion.id;
        data.files[0]!.mapping.levels["1"] = 1;
        data.files[0]!.mapping.excludedCodes = [];
      }
      data.backfill["1"] = frame.snapshot.competencyId;
      const preview = await store.preview(data, "lead");
      expect(preview.files[0]!.status).toBe(mode);
      expect(preview.employees[0]).toMatchObject({
        qualification: "reconciled",
        status: "imported",
      });
      expect((await store.importBatch(data, preview.token, "lead"))[0]).toMatchObject({
        qualification: "reconciled",
        imported: 0,
        status: "imported",
      });
      const subject = await f.agent("subject");
      const me = (await subject.get("/api/capability/me").expect(200)).body;
      expect(me.primaryCompetencyId).toBe(frame.snapshot.competencyId);
      expect(me.activeAwards).toEqual([
        expect.objectContaining({
          competencyId: frame.snapshot.competencyId,
          historicalAssessmentId: original.id,
          primary: true,
        }),
      ]);
      expect((await f.pool.query("SELECT * FROM employees WHERE id=1")).rows[0]).toEqual(profile);
      const retained = await store.get(original.id, "subject");
      expect(
        retained.assessorAnswers.filter((answer) =>
          original.assessorAnswers.some((old) => old.criterionId === answer.criterionId)
        )
      ).toEqual(original.assessorAnswers);
      const awards = (
        await f.pool.query(
          'SELECT * FROM employee_competency_awards WHERE "employeeId"=1 ORDER BY id'
        )
      ).rows;
      const repeat = await store.preview(data, "lead");
      expect((await store.importBatch(data, repeat.token, "lead"))[0]).toMatchObject({
        qualification: "unchanged",
        imported: 0,
        skipped: 1,
      });
      expect(
        (
          await f.pool.query(
            'SELECT * FROM employee_competency_awards WHERE "employeeId"=1 ORDER BY id'
          )
        ).rows
      ).toEqual(awards);
    }
  );

  it("does not turn a stale revoked profile qualification back into an active award", async () => {
    const { store, data, frame } = await batchFor();
    const first = await store.preview(data, "lead");
    await store.importBatch(data, first.token, "lead");
    await f.pool.query(
      'UPDATE employee_competency_awards SET "revokedAt"=CURRENT_TIMESTAMP,"revokedByEmployeeId"=3,"revocationReason"=\'Explicit revocation\',version=version+1 WHERE "employeeId"=1'
    );
    const before = (
      await f.pool.query('SELECT * FROM employee_competency_awards WHERE "employeeId"=1')
    ).rows;
    expect(
      (await f.pool.query('SELECT "competencyId" FROM employees WHERE id=1')).rows[0].competencyId
    ).toBe(frame.snapshot.competencyId);
    const preview = await store.preview(data, "lead");
    expect(preview.employees[0]!.qualification).not.toBe("reconciled");
    expect((await store.importBatch(data, preview.token, "lead"))[0]).toMatchObject({
      qualification: "unchanged",
      imported: 0,
    });
    expect(
      (await f.pool.query('SELECT * FROM employee_competency_awards WHERE "employeeId"=1')).rows
    ).toEqual(before);
  });

  it("rechecks the profile qualification after preview instead of reconciling an obsolete primary", async () => {
    const { store, data, frame } = await batchFor();
    const other = await f.target();
    await f.pool.query('UPDATE employees SET "competencyId"=$1 WHERE id=1', [
      frame.snapshot.competencyId,
    ]);
    data.backfill["1"] = null;
    const first = await store.preview(data, "lead");
    await store.importBatch(data, first.token, "lead");
    data.backfill["1"] = frame.snapshot.competencyId;
    const preview = await store.preview(data, "lead");
    expect(preview.employees[0]!.qualification).toBe("reconciled");
    await f.pool.query('UPDATE employees SET "competencyId"=$1 WHERE id=1', [other.competencyId]);
    expect((await store.importBatch(data, preview.token, "lead"))[0]).toMatchObject({
      qualification: "unchanged",
      imported: 0,
    });
    expect(
      (await f.pool.query('SELECT id FROM employee_competency_awards WHERE "employeeId"=1')).rows
    ).toEqual([]);
    expect(
      (await f.pool.query('SELECT "competencyId" FROM employees WHERE id=1')).rows[0].competencyId
    ).toBe(other.competencyId);
  });

  it("rolls back a recognition reconciliation when its audit fails", async () => {
    const { store, data, frame } = await batchFor();
    await f.pool.query('UPDATE employees SET "competencyId"=$1 WHERE id=1', [
      frame.snapshot.competencyId,
    ]);
    data.backfill["1"] = null;
    const first = await store.preview(data, "lead");
    await store.importBatch(data, first.token, "lead");
    data.backfill["1"] = frame.snapshot.competencyId;
    const before: unknown[] = [];
    for (const table of [
      "employees",
      "historical_competency_assessments",
      "employee_competency_awards",
      "audit_events",
    ])
      before.push((await f.pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows);
    await f.pool.query(
      "CREATE FUNCTION fail_reconciliation_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='historical_qualification_reconciled' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$"
    );
    await f.pool.query(
      "CREATE TRIGGER fail_reconciliation_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fail_reconciliation_audit()"
    );
    try {
      const preview = await store.preview(data, "lead");
      expect((await store.importBatch(data, preview.token, "lead"))[0]).toMatchObject({
        status: "invalid",
        imported: 0,
      });
      const after: unknown[] = [];
      for (const table of [
        "employees",
        "historical_competency_assessments",
        "employee_competency_awards",
        "audit_events",
      ])
        after.push((await f.pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows);
      expect(after).toEqual(before);
    } finally {
      await f.pool.query(
        "DROP TRIGGER fail_reconciliation_audit ON audit_events; DROP FUNCTION fail_reconciliation_audit()"
      );
    }
  });

  it("creates only one missing award under concurrent reconciliation imports", async () => {
    const { store, data, frame } = await batchFor();
    await f.pool.query('UPDATE employees SET "competencyId"=$1 WHERE id=1', [
      frame.snapshot.competencyId,
    ]);
    data.backfill["1"] = null;
    const first = await store.preview(data, "lead");
    await store.importBatch(data, first.token, "lead");
    data.backfill["1"] = frame.snapshot.competencyId;
    const other = createHistoricalCapabilityStore(f.database);
    const left = await store.preview(data, "lead");
    const right = await other.preview(data, "lead");
    const results = await Promise.all([
      store.importBatch(data, left.token, "lead"),
      other.importBatch(data, right.token, "lead"),
    ]);
    expect(
      results
        .flat()
        .map((result) => result.qualification)
        .sort()
    ).toEqual(["reconciled", "unchanged"]);
    expect(
      (
        await f.pool.query(
          'SELECT id FROM employee_competency_awards WHERE "employeeId"=1 AND "revokedAt" IS NULL'
        )
      ).rows
    ).toHaveLength(1);
    expect(await store.list("subject")).toHaveLength(1);
  });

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
  it.each([
    { selfScore: null, zeroMapping: "unassessed" as const, selfRank: null },
    { selfScore: 0, zeroMapping: "unassessed" as const, selfRank: null },
    { selfScore: 0, zeroMapping: 1, selfRank: 1 },
  ])(
    "uses the positive assessor score for development when self is $selfScore mapped to $zeroMapping",
    async ({ selfScore, zeroMapping, selfRank }) => {
      const { data, frame } = await batchFor();
      const book = new ExcelJS.Workbook();
      await book.xlsx.load((await historicalWorkbook()) as unknown as ExcelJS.Buffer);
      const sheet = book.getWorksheet("Competency Evaluation")!;
      sheet.getCell("E3").value = selfScore;
      sheet.getCell("G3").value = 2;
      const content = Buffer.from(await book.xlsx.writeBuffer());
      data.files[0]!.content = content.toString("base64");
      data.files[0]!.mapping.levels["0"] = zeroMapping;
      const inspection = await inspectHistoricalWorkbook(data.files[0]!.filename, content);
      expect(inspection.rows[0]).toMatchObject({
        selfScore: selfScore === null ? null : "0",
        assessorScore: "2",
      });
      const lead = await f.agent("lead");
      const preview = (
        await lead.post("/api/data-transfer/historical/preview").send(data).expect(200)
      ).body;
      const imported = await lead
        .post("/api/data-transfer/historical/import")
        .send({ ...data, token: preview.token })
        .expect(200);
      expect(JSON.stringify(imported.body)).toContain('"imported":1');
      const records = await createHistoricalCapabilityStore(f.database).list("subject");
      const retained = await createHistoricalCapabilityStore(f.database).get(
        records[0]!.id,
        "subject"
      );
      expect(retained.selfAnswers[0]!.rank).toBe(selfRank);
      expect(retained.assessorAnswers[0]!.rank).toBe(2);
      const higher = await f.target();
      const subject = await f.agent("subject");
      const target = (
        await subject
          .post("/api/capability/targets")
          .send({ competencyId: higher.competencyId, targetDate: null })
          .expect(201)
      ).body;
      const me = (await subject.get("/api/capability/me").expect(200)).body;
      const gap = me.targets.find((entry: { id: number }) => entry.id === target.id).gaps[0];
      expect(gap).toMatchObject({
        gap: { state: "at_or_above_target", targetRank: 2, rank: 2 },
        reviewerObservation: {
          source: "historical",
          phase: "reviewer",
          rank: 2,
          historicalAssessmentId: records[0]!.id,
        },
      });
      expect(gap.selfObservation?.rank ?? null).toBe(selfRank);
      expect(me.activeAwards[0].competencyId).toBe(frame.snapshot.competencyId);
    }
  );

  it.each([false, true])(
    "retains PM3_3 outside SwSER targets for SwMGR development (existing import: %s)",
    async (existingImport) => {
      const { store, data, frame } = await batchFor();
      const criterion = await f.frameworks.createCriterion(
        10,
        {
          code: "PM3_3",
          name: "Project objectives",
          description: "Clarify scope",
          scaleVersionId: f.scale.id,
          anchors: [
            { rank: 1, text: "Supported objectives" },
            { rank: 2, text: "Independent objectives" },
          ],
        },
        "lead"
      );
      const higher = await f.target();
      const draft = await f.frameworks.createFramework(
        higher.competencyId,
        { scaleVersionId: f.scale.id, criteria: [{ criterionId: criterion.id, targetRank: 2 }] },
        "lead"
      );
      await f.frameworks.publishFramework(draft.id, { version: draft.version }, "lead");
      const book = new ExcelJS.Workbook();
      await book.xlsx.load((await historicalWorkbook()) as unknown as ExcelJS.Buffer);
      const sheet = book.getWorksheet("Competency Evaluation")!;
      sheet.getCell("B4").value = "PM3_3";
      sheet.getCell("C4").value = "Project objectives";
      sheet.getCell("E4").value = 0;
      sheet.getCell("G4").value = 1;
      data.files[0]!.content = Buffer.from(await book.xlsx.writeBuffer()).toString("base64");
      data.files[0]!.mapping.levels = { "0": "unassessed", "1": 1, "2": 2 };
      data.files[0]!.mapping.excludedCodes = ["PM3_3"];
      let original: Awaited<ReturnType<typeof store.get>> | undefined;
      if (existingImport) {
        const preview = await store.preview(data, "lead");
        expect((await store.importBatch(data, preview.token, "lead"))[0]).toMatchObject({
          imported: 1,
        });
        original = await store.get((await store.list("subject"))[0]!.id, "subject");
      }
      const beforeAwards = (
        await f.pool.query("SELECT * FROM employee_competency_awards ORDER BY id")
      ).rows;
      data.files[0]!.mapping.excludedCodes = [];
      data.files[0]!.mapping.criteria.PM3_3 = criterion.id;
      if (original) {
        const changedScore = structuredClone(data);
        changedScore.files[0]!.mapping.levels["2"] = 1;
        expect((await store.preview(changedScore, "lead")).files[0]!.status).toBe("invalid");
        const changedIdentity = structuredClone(data);
        changedIdentity.files[0]!.assessorLabel = "Changed provenance";
        expect((await store.preview(changedIdentity, "lead")).files[0]!.status).toBe("invalid");
        const changedWorkbook = structuredClone(data);
        sheet.getCell("H4").value = "Changed source workbook";
        changedWorkbook.files[0]!.content = Buffer.from(await book.xlsx.writeBuffer()).toString(
          "base64"
        );
        expect((await store.preview(changedWorkbook, "lead")).files[0]!.status).toBe("invalid");
        expect(await store.get(original.id, "subject")).toEqual(original);
        await f.pool.query(
          "CREATE FUNCTION fail_supplement_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='historical_evidence_supplemented' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$"
        );
        await f.pool.query(
          "CREATE TRIGGER fail_supplement_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fail_supplement_audit()"
        );
        try {
          const blocked = await store.preview(data, "lead");
          expect((await store.importBatch(data, blocked.token, "lead"))[0]).toMatchObject({
            status: "invalid",
            imported: 0,
          });
          expect(await store.get(original.id, "subject")).toEqual(original);
          expect(
            (await f.pool.query("SELECT * FROM employee_competency_awards ORDER BY id")).rows
          ).toEqual(beforeAwards);
        } finally {
          await f.pool.query(
            "DROP TRIGGER fail_supplement_audit ON audit_events; DROP FUNCTION fail_supplement_audit()"
          );
        }
      }
      const preview = await store.preview(data, "lead");
      expect(preview.files[0]).toMatchObject({
        status: existingImport ? "supplement" : "new",
        errors: [],
        criteria: 2,
      });
      const result = (await store.importBatch(data, preview.token, "lead"))[0]!;
      expect(result).toMatchObject(
        existingImport
          ? { status: "imported", imported: 0, supplemented: 1, qualification: "unchanged" }
          : { status: "imported", imported: 1, qualification: "set" }
      );
      const records = await store.list("subject");
      expect(records).toHaveLength(1);
      const retained = await store.get(records[0]!.id, "subject");
      expect(
        retained.assessorAnswers.find((answer) => answer.criterionId === criterion.id)?.rank
      ).toBe(1);
      expect(
        retained.sourceRows.find((row) => row.code === "PM3_3")?.mappedCriterion
      ).toMatchObject({ criterionId: criterion.id, criterionRevision: 1 });
      expect(retained.framework.criteria.some((row) => row.criterionId === criterion.id)).toBe(
        false
      );
      if (original) {
        expect(
          retained.selfAnswers.filter((answer) => answer.criterionId !== criterion.id)
        ).toEqual(original.selfAnswers);
        expect(
          retained.assessorAnswers.filter((answer) => answer.criterionId !== criterion.id)
        ).toEqual(original.assessorAnswers);
        expect(
          (await f.pool.query("SELECT * FROM employee_competency_awards ORDER BY id")).rows
        ).toEqual(beforeAwards);
      }
      const development = createCapabilityDevelopmentStore(f.database);
      const target = await development.createTarget(
        { competencyId: higher.competencyId, targetDate: null },
        "subject"
      );
      const gap = (await development.me("subject")).targets.find((entry) => entry.id === target.id)!
        .gaps[0]!;
      expect(gap).toMatchObject({
        gap: { state: "below_target", rank: 1, targetRank: 2 },
        reviewerObservation: { source: "historical", phase: "reviewer", rank: 1 },
        selfObservation: null,
      });
      const repeat = await store.preview(data, "lead");
      expect((await store.importBatch(data, repeat.token, "lead"))[0]).toMatchObject({
        imported: 0,
        skipped: 1,
      });
      data.files[0]!.mapping.excludedCodes = ["PM3_3"];
      const oldRepeat = await store.preview(data, "lead");
      expect((await store.importBatch(data, oldRepeat.token, "lead"))[0]).toMatchObject({
        imported: 0,
        skipped: 1,
      });
      expect((await store.get(retained.id, "subject")).assessorAnswers).toEqual(
        retained.assessorAnswers
      );
      expect((await store.list("subject"))[0]!.competencyId).toBe(frame.snapshot.competencyId);
    }
  );

  it("rechecks the pinned extra criterion definition after preview without writing obsolete evidence", async () => {
    const { store, data } = await batchFor();
    const definition = {
      code: "SE06",
      name: "Extra evidence",
      description: "Original meaning",
      scaleVersionId: f.scale.id,
      anchors: [
        { rank: 1, text: "Supported" },
        { rank: 2, text: "Independent" },
      ],
    };
    const criterion = await f.frameworks.createCriterion(10, definition, "lead");
    data.files[0]!.mapping.criteria.SE06 = criterion.id;
    data.files[0]!.mapping.excludedCodes = [];
    data.files[0]!.mapping.levels["1"] = 1;
    const preview = await store.preview(data, "lead");
    expect(preview.files[0]!.status).toBe("new");
    await f.frameworks.updateCriterion(
      criterion.id,
      { ...definition, description: "Revised meaning", version: criterion.version },
      "lead"
    );
    expect((await store.importBatch(data, preview.token, "lead"))[0]).toMatchObject({
      status: "invalid",
      imported: 0,
    });
    expect(await store.list("subject")).toEqual([]);
    expect((await f.pool.query("SELECT id FROM employee_competency_awards")).rows).toEqual([]);
  });

  it.each(["foreign discipline", "different scale", "archived"])(
    "rejects %s extra criterion evidence",
    async (guard) => {
      const { store, data } = await batchFor();
      let scaleId = f.scale.id;
      if (guard === "different scale") {
        const scale = await f.frameworks.createScale(
          {
            levels: [
              { rank: 1, label: "Different" },
              { rank: 2, label: "Advanced" },
            ],
          },
          "admin"
        );
        scaleId = (await f.frameworks.publishScale(scale.id, { version: scale.version }, "admin"))
          .id;
      }
      const criterion = await f.frameworks.createCriterion(
        guard === "foreign discipline" ? 20 : 10,
        {
          code: "SE06",
          name: "Extra evidence",
          description: "Guarded meaning",
          scaleVersionId: scaleId,
          anchors: [
            { rank: 1, text: "Supported" },
            { rank: 2, text: "Independent" },
          ],
        },
        guard === "foreign discipline" ? "replacement" : "lead"
      );
      if (guard === "archived")
        await f.frameworks.archiveCriterion(criterion.id, { version: criterion.version }, "lead");
      data.files[0]!.mapping.criteria.SE06 = criterion.id;
      data.files[0]!.mapping.excludedCodes = [];
      data.files[0]!.mapping.levels["1"] = 1;
      const preview = await store.preview(data, "lead");
      expect(preview.files[0]!.status).toBe("invalid");
      expect((await store.importBatch(data, preview.token, "lead"))[0]).toMatchObject({
        status: "invalid",
        imported: 0,
      });
      expect(await store.list("subject")).toEqual([]);
    }
  );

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
  it("uses actual historical criterion scores across qualifications, including evidence-only updates without a new award", async () => {
    const { store, data, frame } = await batchFor();
    const draft = await f.frameworks.createFramework(
      frame.snapshot.competencyId,
      { scaleVersionId: f.scale.id, criteria: [{ criterionId: f.criterion.id, targetRank: 1 }] },
      "lead"
    );
    const lower = await f.frameworks.publishFramework(draft.id, { version: draft.version }, "lead");
    data.files[0]!.frameworkVersionId = lower.id;
    const preview = await store.preview(data, "lead");
    expect((await store.importBatch(data, preview.token, "lead"))[0]).toMatchObject({
      imported: 1,
      qualification: "set",
    });
    const record = (await store.list("subject"))[0]!;
    const retained = await store.get(record.id, "subject");
    expect(retained.assessorAnswers[0]!.rank).toBe(2);
    expect(retained.framework.criteria[0]!.targetRank).toBe(1);
    const higher = await f.target();
    const development = createCapabilityDevelopmentStore(f.database);
    const target = await development.createTarget(
      { competencyId: higher.competencyId, targetDate: null },
      "subject"
    );
    const pending = await f.reviewerSubmitted(1, higher.competencyId);
    const gap = async () =>
      (await development.me("subject")).targets.find((entry) => entry.id === target.id)!.gaps[0]!;
    expect(await gap()).toMatchObject({
      gap: { state: "at_or_above_target", targetRank: 2, rank: 2 },
      reviewerObservation: { source: "historical", historicalAssessmentId: record.id, rank: 2 },
    });
    const awards = (
      await f.pool.query(
        'SELECT * FROM employee_competency_awards WHERE "employeeId"=1 ORDER BY id'
      )
    ).rows;
    data.files[0]!.assessmentDate = "2024-06-30";
    data.files[0]!.mapping.levels["2"] = 1;
    data.backfill["1"] = null;
    const update = await store.preview(data, "lead");
    expect((await store.importBatch(data, update.token, "lead"))[0]).toMatchObject({
      imported: 1,
      qualification: "unchanged",
    });
    expect(
      (
        await f.pool.query(
          'SELECT * FROM employee_competency_awards WHERE "employeeId"=1 ORDER BY id'
        )
      ).rows
    ).toEqual(awards);
    expect(await gap()).toMatchObject({
      gap: { state: "below_target", targetRank: 2, rank: 1 },
      reviewerObservation: { source: "historical", observedAt: "2024-06-30", rank: 1 },
    });
    const repeat = await store.preview(data, "lead");
    expect((await store.importBatch(data, repeat.token, "lead"))[0]).toMatchObject({
      imported: 0,
      skipped: 1,
    });
    expect((await gap()).reviewerObservation).toMatchObject({ observedAt: "2024-06-30", rank: 1 });
    expect(
      (await (await f.agent("lead")).get(`/api/capability/reviews/${pending.id}`).expect(200)).body
        .approverAssessment.submittedAt
    ).toBeNull();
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
