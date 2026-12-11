import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { fileURLToPath } from "node:url";
import type { HistoricalImportRequest } from "@nlistly/shared";
import { createPostgresqlFixture } from "../../../__tests__/fixtures/postgresqlFixture.js";
import { historicalWorkbook } from "../../../__tests__/fixtures/historicalWorkbookFixture.js";
import { DEFAULT_HISTORICAL_COLUMNS } from "../../../features/transfer/historicalWorkbook.js";
import { createCapabilityFrameworkStore } from "../capabilityFrameworks.js";
import { createCapabilityReviewStore } from "../capabilityReviews.js";
import { createCapabilityAppointmentStore } from "../capabilityAppointments.js";
import { createCapabilityCatalogueStore } from "../capabilityCatalogue.js";
import { createCapabilityDevelopmentStore } from "../capabilityDevelopment.js";
import { createCapabilityMobilityStore } from "../capabilityMobility.js";
import { createCapabilityExceptionStore } from "../capabilityExceptions.js";
import { createEmployeeStore } from "../../people/employees.js";
import { createHistoricalCapabilityStore } from "../../transfer/historicalCapability.js";
import * as schema from "../../schema.js";
import type { db } from "../../index.js";

vi.mock("../../index.js", () => ({ db: undefined }));
const explicitUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const levels = [
  { rank: 1, label: "Developing" },
  { rank: 2, label: "Practising" },
];

describe.skipIf(!explicitUrl)("capability persistence on owned PostgreSQL 18", () => {
  let f: Awaited<ReturnType<typeof createPostgresqlFixture>>;
  let database: typeof db;
  beforeEach(async () => {
    f = await createPostgresqlFixture(explicitUrl!);
    database = drizzle(f.pool, { schema }) as typeof db;
    await migrate(database, {
      migrationsFolder: fileURLToPath(new URL("../../../../drizzle-postgresql", import.meta.url)),
    });
    const version = Number(
      (await f.pool.query("SHOW server_version_num")).rows[0]!.server_version_num
    );
    expect(version).toBeGreaterThanOrEqual(180000);
    expect(version).toBeLessThan(190000);
    await database.insert(schema.orgUnits).values({ id: 1, name: "Synthetic department" });
    await database.insert(schema.organisationControl).values({ id: 1 });
    await database.insert(schema.employees).values(
      ["subject", "reviewer", "lead", "admin", "adminb", "replacement", "outsider"].map(
        (namecode, index) => ({
          id: index + 1,
          firstName: "Synthetic",
          lastName: namecode,
          namecode,
          orgUnitId: 1,
          securityRole: namecode.startsWith("admin") ? ("admin" as const) : ("user" as const),
        })
      )
    );
    await database
      .update(schema.employees)
      .set({ lineManagerId: 2 })
      .where(eq(schema.employees.id, 1));
    await database
      .insert(schema.disciplines)
      .values({ id: 1, name: "Software", leadEmployeeId: 3 });
    await database.insert(schema.competencies).values([
      { id: 1, name: "Engineer I", disciplineId: 1 },
      { id: 2, name: "Engineer II", disciplineId: 1 },
    ]);
    await database.insert(schema.payBands).values({ id: 1, name: "Synthetic band" });
    await database.insert(schema.roles).values([
      { id: 1, name: "Exact lower", title: "Exact lower", competencyId: 1, payBandId: 1 },
      { id: 2, name: "Exact higher", title: "Exact higher", competencyId: 2, payBandId: 1 },
    ]);
  }, 120000);
  afterEach(async () => {
    await f?.close();
  }, 30000);

  async function waiters(count: number, kind?: "advisory") {
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      const rows = await f.pool.query(
        "SELECT count(*) n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock' AND ($1::text IS NULL OR wait_event=$1)",
        [kind ?? null]
      );
      if (Number(rows.rows[0]!.n) >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Did not observe ${count} owned PostgreSQL lock waiters`);
  }
  async function snapshot() {
    const result: Record<string, unknown> = {};
    for (const table of [
      "employees",
      "competency_reviews",
      "competency_assessments",
      "employee_competency_awards",
      "historical_competency_assessments",
      "employee_role_history",
      "employee_team_history",
      "audit_events",
    ])
      result[table] = (await f.pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows;
    return result;
  }
  async function repeatableReadSessions() {
    const sessions = await Promise.all(Array.from({ length: 6 }, () => f.pool.connect()));
    try {
      for (const client of sessions) {
        await client.query("SET default_transaction_isolation='repeatable read'");
        expect(
          (await client.query("SHOW default_transaction_isolation")).rows[0]!
            .default_transaction_isolation
        ).toBe("repeatable read");
      }
    } finally {
      sessions.forEach((client) => client.release());
    }
  }
  async function framework(competencyId = 1) {
    const store = createCapabilityFrameworkStore(database);
    let scale = await store.currentScale("lead");
    if (!scale) {
      scale = await store.createScale({ levels }, "admin");
      scale = await store.publishScale(scale.id, { version: scale.version }, "admin");
    }
    const existing = await store.listCriteria(1, "lead");
    const criterion =
      existing[0] ??
      (await store.createCriterion(
        1,
        {
          code: "EF01",
          name: "Analytic thinking",
          description: "Synthetic criterion",
          scaleVersionId: scale.id,
          anchors: levels.map((level) => ({ rank: level.rank, text: level.label })),
        },
        "lead"
      ));
    const draft = await store.createFramework(
      competencyId,
      { scaleVersionId: scale.id, criteria: [{ criterionId: criterion.id, targetRank: 2 }] },
      "lead"
    );
    return store.publishFramework(draft.id, { version: draft.version }, "lead");
  }
  async function submitted(competencyId = 1) {
    const reviews = createCapabilityReviewStore(database);
    let review = await reviews.createReview({ competencyId }, "subject");
    const answers = review.framework.snapshot.criteria.map((criterion) => ({
      criterionId: criterion.criterionId,
      rank: 1,
      narrative: "PRIVATE_EVIDENCE",
      links: [],
    }));
    review = await reviews.saveSelf(review.id, { answers, version: review.version }, "subject");
    expect((await reviews.getReview(review.id, "lead")).selfAssessment).toBeNull();
    review = await reviews.submitSelf(review.id, { version: review.version }, "subject");
    review = await reviews.saveReviewer(
      review.id,
      { answers, version: review.version },
      "reviewer"
    );
    expect((await reviews.getReview(review.id, "subject")).reviewerAssessment).toBeNull();
    review = await reviews.submitReviewer(review.id, { version: review.version }, "reviewer");
    return reviews.saveApprover(review.id, { answers, version: review.version }, "lead");
  }

  it("serializes first scale revisions across independent administrators even with repeatable-read session defaults", async () => {
    // Pool defaults may change, but the writer must choose its own fresh-snapshot contract.
    await repeatableReadSessions();
    const store = createCapabilityFrameworkStore(database);
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock(730031,1)");
    const pending = [
      store.createScale({ levels }, "admin"),
      store.createScale({ levels }, "adminb"),
    ];
    const settled = Promise.allSettled(pending);
    try {
      await waiters(2, "advisory");
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    const results = await settled;
    expect(results.every((result) => result.status === "fulfilled")).toBe(true);
    const rows = await database.select().from(schema.capabilityScaleVersions);
    expect(rows.map((row) => row.revision).sort()).toEqual([1, 2]);
    expect(rows.every((row) => typeof row.id === "number")).toBe(true);
    const audits = await database.select().from(schema.auditEvents);
    expect(audits.map((audit) => audit.entityId).sort()).toEqual(rows.map((row) => row.id).sort());
  });

  it("allocates a first framework under stable parent locks with a fresh post-wait revision read", async () => {
    const frame = await framework(1);
    await repeatableReadSessions();
    const store = createCapabilityFrameworkStore(database);
    const input = {
      scaleVersionId: frame.snapshot.scaleVersionId,
      criteria: frame.snapshot.criteria.map((criterion) => ({
        criterionId: criterion.criterionId,
        targetRank: criterion.targetRank,
      })),
    };
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=3 FOR UPDATE");
    const creating = Promise.allSettled([
      store.createFramework(2, input, "lead"),
      store.createFramework(2, input, "lead"),
    ]);
    try {
      await waiters(2);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    const results = await creating;
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "draft_exists" },
    });
    expect(
      await database
        .select()
        .from(schema.competencyFrameworkVersions)
        .where(eq(schema.competencyFrameworkVersions.competencyId, 2))
    ).toMatchObject([{ revision: 1, state: "draft" }]);
  });

  it("keeps approval private, exact, optimistic and atomic with awards/primary/audit rollback", async () => {
    await framework(1);
    await framework(2);
    const reviews = createCapabilityReviewStore(database);
    const higher = await submitted(2);
    for (const username of ["admin", "outsider"])
      await expect(reviews.getReview(higher.id, username)).rejects.toMatchObject({ status: 404 });
    await expect(
      reviews.decideReview(
        higher.id,
        { decision: "approve", reason: "", makePrimary: true, version: higher.version },
        "lead"
      )
    ).rejects.toMatchObject({ code: "justification_required" });
    const decision = {
      decision: "approve",
      reason: "Actual below-target evidence retained",
      makePrimary: true,
      version: higher.version,
    };
    const before = await snapshot();
    await f.pool.query(
      "CREATE FUNCTION capability_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='review_approved' THEN RAISE EXCEPTION 'owned synthetic audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER capability_fail_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION capability_fail_audit()"
    );
    try {
      await expect(reviews.decideReview(higher.id, decision, "lead")).rejects.toBeDefined();
      expect(await snapshot()).toEqual(before);
    } finally {
      await f.pool.query(
        "DROP TRIGGER capability_fail_audit ON audit_events; DROP FUNCTION capability_fail_audit()"
      );
    }
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM employees WHERE id=1 FOR UPDATE");
    const race = Promise.allSettled([
      reviews.decideReview(higher.id, decision, "lead"),
      reviews.decideReview(higher.id, decision, "lead"),
    ]);
    try {
      await waiters(2);
    } finally {
      await blocker.query("COMMIT");
      blocker.release();
    }
    const results = await race;
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "stale_version" },
    });
    expect(await database.select().from(schema.employeeCompetencyAwards)).toHaveLength(1);
    expect(
      (await database.select().from(schema.auditEvents)).filter(
        (row) => row.action === "review_approved"
      )
    ).toHaveLength(1);
    const mobility = createCapabilityMobilityStore(database);
    expect(
      (await mobility.listRoles("subject")).map((role) => [role.id, role.readiness.state])
    ).toEqual([
      [1, "not_recorded"],
      [2, "recognised"],
    ]);
    const lower = await submitted(1);
    const lowerApproved = await reviews.decideReview(
      lower.id,
      {
        decision: "approve",
        reason: "Exact additional qualification",
        makePrimary: false,
        version: lower.version,
      },
      "lead"
    );
    expect(lowerApproved.primaryCompetencyId).toBe(2);
    expect(lowerApproved.activeAwards.map((award) => award.competencyId).sort()).toEqual([1, 2]);
    await expect(reviews.createReview({ competencyId: 1 }, "subject")).rejects.toMatchObject({
      code: "already_recognised",
    });
    const higherAward = lowerApproved.activeAwards.find((award) => award.competencyId === 2)!;
    const lowerAward = lowerApproved.activeAwards.find((award) => award.competencyId === 1)!;
    await expect(
      reviews.revokeAward(
        higherAward.id,
        { version: higherAward.version, reason: "Replacement required", replacementAwardId: null },
        "lead"
      )
    ).rejects.toMatchObject({ code: "replacement_required" });
    const revoked = await reviews.revokeAward(
      higherAward.id,
      {
        version: higherAward.version,
        reason: "Explicit revocation",
        replacementAwardId: lowerAward.id,
      },
      "lead"
    );
    expect(revoked.primaryCompetencyId).toBe(1);
    expect((await mobility.listRoles("subject")).map((role) => role.readiness.state)).toEqual([
      "recognised",
      "not_recorded",
    ]);
    const directory = await createCapabilityCatalogueStore(database).leadAwards(1, "lead");
    expect(directory).toMatchObject([{ id: 1, awards: [{ competencyId: 1, primary: true }] }]);
    expect(JSON.stringify(directory)).not.toContain("PRIVATE_EVIDENCE");
  });

  it("rebinds only open approvers without locking joined competency rows", async () => {
    await framework();
    const reviews = createCapabilityReviewStore(database);
    const review = await reviews.createReview({ competencyId: 1 }, "subject");
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM competencies WHERE id=1 FOR UPDATE");
    const replacing = createCapabilityAppointmentStore(database).replaceDisciplineLead(
      1,
      6,
      "admin"
    );
    const settled = replacing.then(
      () => "completed",
      (error) => {
        throw error;
      }
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      expect(
        await Promise.race([
          settled,
          new Promise((resolve) => {
            timer = setTimeout(() => resolve("blocked on joined competency"), 1200);
          }),
        ])
      ).toBe("completed");
    } finally {
      if (timer) clearTimeout(timer);
      await blocker.query("ROLLBACK");
      blocker.release();
      await replacing;
    }
    await expect(reviews.getReview(review.id, "lead")).rejects.toMatchObject({ status: 404 });
    expect(await reviews.getReview(review.id, "replacement")).toMatchObject({
      approverEmployeeId: 6,
      version: review.version + 1,
    });
    expect(
      (await database.select().from(schema.employees).where(eq(schema.employees.id, 6)))[0]!
        .securityRole
    ).toBe("user");
  });

  it("retains scoped lead exception decisions and atomically invalidates bindings with ordinary role history without recognition", async () => {
    const exceptions = createCapabilityExceptionStore(database);
    const request = await exceptions.createException(
      { employeeId: 1, targetRoleId: 1, reason: "Synthetic missing exact qualification" },
      "admin"
    );
    expect(typeof request.id).toBe("number");
    for (const username of ["admin", "reviewer"])
      await expect(
        exceptions.decideException(
          request.id,
          { decision: "approve", reason: "No appointment bypass", version: request.version },
          username
        )
      ).rejects.toMatchObject({ status: 404 });
    const approved = await exceptions.decideException(
      request.id,
      {
        decision: "approve",
        reason: "Bound legacy approval is not an award",
        version: request.version,
      },
      "lead"
    );
    await expect(
      exceptions.decideException(
        request.id,
        { decision: "approve", reason: "Stale retry", version: request.version },
        "lead"
      )
    ).rejects.toMatchObject({ code: "stale_version" });
    const people = createEmployeeStore(database);
    const payload = {
      firstName: "Synthetic",
      lastName: "subject",
      namecode: "subject",
      orgUnitId: 1,
      roleId: 1,
      teamId: null,
      locationId: null,
    };
    const before = await snapshot();
    const exceptionsBefore = await database.select().from(schema.capabilityAssignmentExceptions);
    await f.pool.query(
      "CREATE FUNCTION capability_fail_employee_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.\"entityType\"='employee' THEN RAISE EXCEPTION 'owned synthetic employee audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER capability_fail_employee_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION capability_fail_employee_audit()"
    );
    try {
      await expect(people.update(1, payload, "admin")).rejects.toBeDefined();
      expect(await snapshot()).toEqual(before);
      expect(await database.select().from(schema.capabilityAssignmentExceptions)).toEqual(
        exceptionsBefore
      );
    } finally {
      await f.pool.query(
        "DROP TRIGGER capability_fail_employee_audit ON audit_events; DROP FUNCTION capability_fail_employee_audit()"
      );
    }
    await people.update(1, payload, "admin");
    expect(
      await database.select().from(schema.employees).where(eq(schema.employees.id, 1))
    ).toMatchObject([{ roleId: 1, roleAssignmentRevision: 2, competencyId: null }]);
    expect(await database.select().from(schema.capabilityAssignmentExceptions)).toMatchObject([
      { id: approved.id, state: "invalidated", version: approved.version + 1, consumedAt: null },
    ]);
    expect(await database.select().from(schema.employeeRoleHistory)).toMatchObject([
      { employeeId: 1, roleId: 1, endedAt: null },
    ]);
    expect(await database.select().from(schema.employeeCompetencyAwards)).toEqual([]);
    await people.update(1, payload, "admin");
    expect(await database.select().from(schema.employeeRoleHistory)).toHaveLength(1);
  });

  it("serializes whole mobility-coordinator replacements when the roster is initially empty", async () => {
    const store = createCapabilityAppointmentStore(database);
    const blocker = await f.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock(730031,2)");
    const operations = Promise.allSettled([
      store.replaceMobilityCoordinators([{ employeeId: 3, departmentIds: [1] }], "admin"),
      store.replaceMobilityCoordinators([{ employeeId: 6, departmentIds: [1] }], "adminb"),
    ]);
    try {
      await waiters(2, "advisory");
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await operations;
    }
    expect((await operations).every((result) => result.status === "fulfilled")).toBe(true);
    const roster = await database.select().from(schema.capabilityMobilityCoordinators);
    expect(roster).toHaveLength(1);
    expect([3, 6]).toContain(roster[0]!.employeeId);
    expect(
      (await database.select().from(schema.auditEvents)).filter(
        (row) => row.action === "mobility_coordinators_changed"
      )
    ).toHaveLength(3);
  });

  it("persists native development and mobility identities without widening owner/participant/coordinator privacy", async () => {
    const frame = await framework();
    const development = createCapabilityDevelopmentStore(database);
    const target = await development.createTarget(
      { competencyId: 1, targetDate: "2027-01-01" },
      "subject"
    );
    const action = await development.createAction(
      {
        careerTargetId: target.id,
        criterionId: frame.snapshot.criteria[0]!.criterionId,
        reviewId: null,
        title: "PRIVATE_ACTION",
        description: "Private owner development",
        dueDate: "2026-12-31",
      },
      "subject"
    );
    expect(typeof action.id).toBe("number");
    expect(action.dueDate).toBe("2026-12-31");
    expect((await development.me("admin")).actions).toEqual([]);
    await expect(
      development.updateAction(
        action.id,
        { state: "completed", version: action.version },
        "reviewer"
      )
    ).rejects.toMatchObject({ status: 404 });
    const completed = await development.updateAction(
      action.id,
      { state: "completed", version: action.version },
      "subject"
    );
    expect(completed).toMatchObject({ state: "completed", version: action.version + 1 });
    await expect(
      development.updateAction(action.id, { state: "planned", version: action.version }, "subject")
    ).rejects.toMatchObject({ code: "stale_version" });
    const review = await submitted();
    const proposed = await development.createAction(
      {
        careerTargetId: null,
        criterionId: frame.snapshot.criteria[0]!.criterionId,
        reviewId: review.id,
        title: "SHARED_REVIEW_ACTION",
        description: "Review-linked proposal",
        dueDate: null,
      },
      "reviewer"
    );
    expect(typeof proposed.id).toBe("number");
    for (const username of ["subject", "reviewer", "lead"])
      expect(
        (await development.listReviewActions(review.id, username)).map((row) => row.id)
      ).toEqual([proposed.id]);
    await expect(development.listReviewActions(review.id, "admin")).rejects.toMatchObject({
      status: 404,
    });
    expect(
      JSON.stringify(await development.listReviewActions(review.id, "reviewer"))
    ).not.toContain("PRIVATE_ACTION");
    const mobility = createCapabilityMobilityStore(database);
    const interest = await mobility.createInterest(
      { roleId: 1, message: "PRIVATE_INTEREST" },
      "subject"
    );
    expect(typeof interest.id).toBe("number");
    expect(await mobility.listInterests("reviewer")).toEqual([]);
    await expect(mobility.listInterests("lead", "inbox")).rejects.toMatchObject({ status: 404 });
    await createCapabilityAppointmentStore(database).replaceMobilityCoordinators(
      [{ employeeId: 6, departmentIds: [1] }],
      "admin"
    );
    expect((await mobility.listInterests("replacement", "inbox")).map((row) => row.id)).toEqual([
      interest.id,
    ]);
    const acknowledged = await mobility.acknowledgeInterest(
      interest.id,
      { version: interest.version, note: "Private coordination" },
      "replacement"
    );
    expect(acknowledged).toMatchObject({ state: "acknowledged", version: interest.version + 1 });
    await expect(
      mobility.closeInterest(
        interest.id,
        { version: interest.version, note: "Stale close" },
        "replacement"
      )
    ).rejects.toMatchObject({ code: "stale_version" });
    await mobility.closeInterest(
      interest.id,
      { version: acknowledged.version, note: "Closed by appointed coordinator" },
      "replacement"
    );
    expect(await database.select().from(schema.employeeCompetencyAwards)).toEqual([]);
    expect(await database.select().from(schema.employeeRoleHistory)).toEqual([]);
    expect(
      (await database.select().from(schema.employees).where(eq(schema.employees.id, 1)))[0]!
        .competencyId
    ).toBeNull();
  });

  it("re-awards revoked historical recognition only with confirmation and a new assessment", async () => {
    const frame = await framework();
    const store = createHistoricalCapabilityStore(database);
    const data: HistoricalImportRequest = {
      backfill: { "1": 1 },
      files: [
        {
          filename: "subject.xlsx",
          content: (await historicalWorkbook()).toString("base64"),
          employeeId: 1,
          frameworkVersionId: frame.id,
          assessmentDate: "2024-05-31",
          assessorEmployeeId: 2,
          assessorLabel: "",
          qualificationConfirmed: true,
          validityConfirmed: true,
          mapping: {
            columns: DEFAULT_HISTORICAL_COLUMNS,
            criteria: { EF01: frame.snapshot.criteria[0]!.criterionId },
            levels: { "0": 1, "2": 2 },
            excludedCodes: ["SE06"],
          },
        },
      ],
    };
    const initial = await store.preview(data, "lead");
    await store.importBatch(data, initial.token, "lead");
    const [original] = await database.select().from(schema.employeeCompetencyAwards);
    await createCapabilityReviewStore(database).revokeAward(
      original!.id,
      {
        version: original!.version,
        reason: "Historical qualification revoked",
        replacementAwardId: null,
      },
      "lead"
    );
    const [revoked] = await database.select().from(schema.employeeCompetencyAwards);
    const duplicate = { ...data, reaward: { "1": 1 } };
    const duplicatePreview = await store.preview(duplicate, "lead");
    expect(duplicatePreview.employees[0]).toMatchObject({
      status: "invalid",
      qualification: "revoked_conflict",
    });
    expect(await store.importBatch(duplicate, duplicatePreview.token, "lead")).toMatchObject([
      { status: "invalid", imported: 0 },
    ]);
    const next = { ...data, files: [{ ...data.files[0]!, assessmentDate: "2024-06-30" }] };
    const unconfirmed = await store.preview(next, "lead");
    expect(unconfirmed.employees[0]!.qualification).toBe("revoked_conflict");
    const confirmed = { ...next, reaward: { "1": 1 } };
    await expect(store.importBatch(confirmed, unconfirmed.token, "lead")).rejects.toThrow();
    const checked = await store.preview(confirmed, "lead");
    expect(checked.employees[0]).toMatchObject({ status: "imported", qualification: "reawarded" });
    const beforeFailure = await snapshot();
    await f.pool.query(
      "CREATE FUNCTION fail_reaward_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='historical_qualification_reawarded' THEN RAISE EXCEPTION 'owned synthetic audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_reaward_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fail_reaward_audit()"
    );
    try {
      expect(await store.importBatch(confirmed, checked.token, "lead")).toMatchObject([
        { status: "invalid" },
      ]);
      expect(await snapshot()).toEqual(beforeFailure);
    } finally {
      await f.pool.query(
        "DROP TRIGGER fail_reaward_audit ON audit_events; DROP FUNCTION fail_reaward_audit()"
      );
    }
    expect(await store.importBatch(confirmed, checked.token, "lead")).toMatchObject([
      { status: "imported", imported: 1, qualification: "reawarded" },
    ]);
    const awards = await database.select().from(schema.employeeCompetencyAwards);
    expect(awards).toHaveLength(2);
    expect(awards.find((row) => row.id === original!.id)).toEqual(revoked);
    const active = awards.find((row) => !row.revokedAt)!;
    expect(active.historicalAssessmentId).not.toBe(original!.historicalAssessmentId);
    expect(active.reviewId).toBeNull();
    expect(
      (await database.select().from(schema.employees).where(eq(schema.employees.id, 1)))[0]!
        .competencyId
    ).toBe(1);
    expect(
      (await createCapabilityCatalogueStore(database).leadAwards(1, "lead")).find(
        (row) => row.id === 1
      )!.awards
    ).toMatchObject([{ id: active.id, competencyId: 1, primary: true }]);
    expect(await database.select().from(schema.competencyReviews)).toEqual([]);
    const retry = await store.preview(confirmed, "lead");
    expect(await store.importBatch(confirmed, retry.token, "lead")).toMatchObject([
      { imported: 0, skipped: 1, qualification: "unchanged" },
    ]);
    expect(await database.select().from(schema.employeeCompetencyAwards)).toHaveLength(2);
    const later = {
      ...confirmed,
      files: [{ ...confirmed.files[0]!, assessmentDate: "2024-07-31" }],
    };
    const beforeRevocation = await store.preview(later, "lead");
    await createCapabilityReviewStore(database).revokeAward(
      active.id,
      { version: active.version, reason: "New revocation after preview", replacementAwardId: null },
      "lead"
    );
    const revokedState = await snapshot();
    expect(await store.importBatch(later, beforeRevocation.token, "lead")).toMatchObject([
      { status: "invalid" },
    ]);
    expect(await snapshot()).toEqual(revokedState);
    const fresh = await store.preview(later, "lead");
    expect(await store.importBatch(later, fresh.token, "lead")).toMatchObject([
      { qualification: "reawarded", imported: 1 },
    ]);
  });

  it("uses native JSONB historical summaries and fill-only imported recognition without inventing a review", async () => {
    const frame = await framework();
    const store = createHistoricalCapabilityStore(database);
    const data: HistoricalImportRequest = {
      backfill: { "1": 1 },
      files: [
        {
          filename: "subject-20240531.xlsx",
          content: (await historicalWorkbook()).toString("base64"),
          employeeId: 1,
          frameworkVersionId: frame.id,
          assessmentDate: "2024-05-31",
          assessorEmployeeId: 2,
          assessorLabel: "",
          qualificationConfirmed: true,
          validityConfirmed: true,
          mapping: {
            columns: DEFAULT_HISTORICAL_COLUMNS,
            criteria: { EF01: frame.snapshot.criteria[0]!.criterionId },
            levels: { "0": 1, "2": 2 },
            excludedCodes: ["SE06"],
          },
        },
      ],
    };
    const preview = await store.preview(data, "lead");
    expect(preview.files[0]!.status).toBe("new");
    expect(await store.importBatch(data, preview.token, "lead")).toMatchObject([
      { status: "imported", imported: 1, qualification: "set" },
    ]);
    const [record] = await store.list("subject");
    expect(record).toMatchObject({
      competencyName: "Engineer I",
      disciplineName: "Software",
      assessmentDate: "2024-05-31",
      assessorVerified: true,
    });
    expect(typeof record!.id).toBe("number");
    for (const username of ["subject", "reviewer", "lead"])
      expect((await store.get(record!.id, username)).id).toBe(record!.id);
    for (const username of ["admin", "outsider"])
      await expect(store.get(record!.id, username)).rejects.toMatchObject({ status: 404 });
    expect(await store.list("admin")).toEqual([]);
    const next = await store.preview(data, "lead");
    expect(await store.importBatch(data, next.token, "lead")).toMatchObject([
      { imported: 0, skipped: 1, qualification: "unchanged" },
    ]);
    expect(await database.select().from(schema.competencyReviews)).toEqual([]);
    expect(await database.select().from(schema.employeeCompetencyAwards)).toMatchObject([
      { reviewId: null, historicalAssessmentId: record!.id },
    ]);
    const development = createCapabilityDevelopmentStore(database);
    const target = await development.createTarget({ competencyId: 1, targetDate: null }, "subject");
    expect(typeof target.id).toBe("number");
    const own = await development.me("subject");
    expect(own.targets[0]!.gaps[0]!.reviewerObservation).toMatchObject({
      source: "historical",
      rank: 2,
      historicalAssessmentId: record!.id,
    });
    await createCapabilityAppointmentStore(database).replaceDisciplineLead(1, 6, "admin");
    await expect(store.get(record!.id, "lead")).rejects.toMatchObject({ status: 404 });
    expect((await store.get(record!.id, "replacement")).id).toBe(record!.id);
  });
});
