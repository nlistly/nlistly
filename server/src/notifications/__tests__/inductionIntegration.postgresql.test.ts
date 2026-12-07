import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { createInductionStore } from "../../db/induction/store.js";
import { createOfferStore } from "../../db/recruitment/offers.js";
import * as schema from "../../db/schema.js";
import { countInductionWork } from "../../db/induction/notificationTasks.js";
import { createPushStore } from "../../push/store.js";
import { createPushWorker } from "../../push/worker.js";
import { createNotificationDomain, createPushTaskDomain } from "../domain.js";
import { createEmailStore, createPostgresEmailDatabase } from "../store.js";
import { createEmailScheduler } from "../scheduler.js";
import { defaultEvent, defaultTemplate } from "../settings.js";
import { createEmailWorker, type LoadedEmailSettings } from "../worker.js";
import type { SmtpMessage } from "../transport.js";

vi.mock("../../db/index.js", () => ({
  get db() {
    throw new Error("Inject the owned database");
  },
}));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
const username = "operator";
const selection = ["induction_work"] as const;

describe.skipIf(!url)("actual induction writes and captured pushes", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  beforeEach(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    await f.pool.query(`
      INSERT INTO employees (id,namecode,"firstName","lastName","securityRole","orgUnitId") VALUES
        (10,'operator','Fictional','Operator','admin',1),
        (11,NULL,'Fictional','Starter',NULL,1),
        (12,'coordinator','Fictional','Unscoped','induction',1);
      INSERT INTO induction_cohorts (id,name,"plannedInductionStartDate","createdByEmployeeId","updatedByEmployeeId")
        VALUES (1,'Fictional cohort','2030-01-01',10,10);
    `);
    const core = createInductionStore(f.database);
    const category = await core.saveCategory(username, {
      name: "Fictional",
      sortOrder: 0,
      enabled: true,
    });
    await core.saveTemplate(username, template(category.id));
  }, 60_000);
  afterEach(async () => {
    if (f) await f.cleanup();
  });

  function template(categoryId: number) {
    return {
      title: "Private fixture task",
      description: null,
      phase: "post-induction" as const,
      categoryId,
      enabled: true,
      targets: { roleIds: [], disciplineIds: [], teamIds: [] },
    };
  }
  function push() {
    const domain = createPushTaskDomain(f.database);
    const store = createPushStore(createPostgresEmailDatabase(f.pool), domain.readInductionWork);
    const now = new Date();
    const binding = { hash: "a".repeat(64), expiresAt: new Date(+now + 3600_000) };
    const pair = createECDH("prime256v1");
    pair.generateKeys();
    const browser = {
      endpoint: "https://fcm.googleapis.com/fcm/send/induction-fixture",
      keys: {
        p256dh: pair.getPublicKey().toString("base64url"),
        auth: randomBytes(16).toString("base64url"),
      },
    };
    const subscribe = (person = username) =>
      store.subscribe(
        person,
        person === username ? binding : { ...binding, hash: "b".repeat(64) },
        person === username ? browser : { ...browser, endpoint: `${browser.endpoint}-coordinator` },
        [...selection],
        now
      );
    const send = vi.fn(async () => undefined);
    const worker = createPushWorker({
      store,
      domain,
      transport: { send },
      isSessionActive: async () => true,
    });
    return { domain, store, binding, browser, now, subscribe, send, worker };
  }
  const input = () => ({ employeeId: 11, cohortId: 1 });
  const deliveries = async () =>
    (
      await f.pool.query<{ id: string; task_key: string; state: string }>(
        "SELECT id,task_key,state FROM push_deliveries WHERE event_type='induction_work' ORDER BY task_key"
      )
    ).rows;

  it("enqueues recurring digest refs, excludes opt-out at dispatch and uses the current work address", async () => {
    const core = createInductionStore(f.database);
    const run = await core.manual(username, input());
    await f.pool.query(`UPDATE employees SET email='original@example.invalid' WHERE id=10`);
    let now = new Date("2030-01-01T09:00:00Z");
    const clock = () => now;
    const store = createEmailStore(createPostgresEmailDatabase(f.pool));
    const domain = createNotificationDomain(f.database, { clock });
    const loadSettings = async (): Promise<LoadedEmailSettings> => ({
      timeZone: "UTC",
      events: [{ ...defaultEvent("induction_work"), enabled: true }],
      template: { ...defaultTemplate(), digest: { cadence: "daily", time: "09:00", weekday: 1 } },
    });
    const scheduler = createEmailScheduler({
      mode: "live",
      store,
      loadSettings,
      readTasks: domain.readTasks,
    });
    const send = vi.fn(async (_message: SmtpMessage) => ({ state: "accepted" as const }));
    const worker = createEmailWorker({
      mode: "live",
      store,
      loadSettings,
      clock,
      appUrl: "https://example.invalid",
      revalidate: domain.revalidate,
      transport: { send, close: () => undefined },
    });
    expect(await scheduler.tick(now)).toBe(1);
    expect(await scheduler.tick(now)).toBe(0);
    await core.saveEmailPreference(username, false);
    await worker.runOnce();
    expect(send).not.toHaveBeenCalled();
    expect(await countInductionWork(f.database, 10)).toBe(1);
    await core.saveEmailPreference(username, true);
    for (const day of ["02", "03"]) {
      now = new Date(`2030-01-${day}T09:00:00Z`);
      expect(await scheduler.tick(now)).toBe(1);
      await f.pool.query("UPDATE employees SET email=$1 WHERE id=10", [
        `current-${day}@example.invalid`,
      ]);
      await worker.runOnce();
      const message = send.mock.lastCall![0];
      expect(message.to).toBe(`current-${day}@example.invalid`);
      expect(message.text).toContain(`Outstanding induction work — Induction #${run.id}`);
      expect(message.text).toContain(`https://example.invalid/induction/${run.id}`);
      expect(message.text).not.toMatch(/Private fixture task|Fictional Starter|original@example/i);
    }
    expect(send).toHaveBeenCalledTimes(2);
    expect((await f.pool.query("SELECT DISTINCT event_type FROM email_outbox")).rows).toEqual([
      { event_type: "digest" },
    ]);
  });

  it("serializes overlapping activation, repeated consent save and manual creation into one captured push", async () => {
    const { subscribe, worker, send } = push();
    const core = createInductionStore(f.database);
    const data = input();
    const [run] = await Promise.all([core.manual(username, data), subscribe(), subscribe()]);
    await expect(core.manual(username, data)).rejects.toThrow();
    const readback = await deliveries();
    expect(readback).toHaveLength(1);
    expect(readback[0]!.task_key).toMatch(new RegExp(`^${run.id}:1:`));
    await worker.scan();
    expect(await worker.runOnce()).toBe(1);
    expect(await worker.runOnce()).toBe(0);
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.anything(), readback[0]!.id);
    expect((await deliveries())[0]?.state).toBe("accepted");
  });

  it("captures one push for a confirmed accepted offer and none on an identical retry", async () => {
    const { subscribe, worker, send } = push();
    await subscribe();
    const db = f.database;
    await db.insert(schema.employees).values({
      id: 13,
      namecode: "offer-recorder",
      firstName: "Fixture",
      lastName: "Recruiter",
      securityRole: "recruiter",
    });
    const [band] = await db.insert(schema.payBands).values({ name: "Fixture band" }).returning();
    const [discipline] = await db
      .insert(schema.disciplines)
      .values({ name: "Fixture discipline" })
      .returning();
    const [competency] = await db
      .insert(schema.competencies)
      .values({ name: "Fixture competency", disciplineId: discipline!.id })
      .returning();
    const [role] = await db
      .insert(schema.roles)
      .values({
        name: "Fixture role",
        title: "Fixture role",
        payBandId: band!.id,
        competencyId: competency!.id,
      })
      .returning();
    const [location] = await db
      .insert(schema.locations)
      .values({ name: "Fixture site" })
      .returning();
    const [status] = await db
      .insert(schema.rarStatuses)
      .values({ name: "Fixture status", stage: "in_progress", sortOrder: 1 })
      .returning();
    const [profile] = await db
      .insert(schema.applicantProfiles)
      .values({ firstName: "Private", lastName: "Recruitment Profile" })
      .returning();
    const [offer] = await db
      .select()
      .from(schema.workflowStates)
      .where(eq(schema.workflowStates.name, "Offer"));
    const [rar] = await db
      .insert(schema.rars)
      .values({
        link: "fixture",
        roleId: role!.id,
        locationId: location!.id,
        statusId: status!.id,
        quantity: 1,
        orgUnitId: 1,
        createdByEmployeeId: 10,
        hiringManagerEmployeeId: 10,
      })
      .returning();
    await db.insert(schema.rarRecruiters).values({ rarId: rar!.id, employeeId: 13 });
    const [application] = await db
      .insert(schema.rarApplicants)
      .values({ rarId: rar!.id, applicantProfileId: profile!.id, workflowStateId: offer!.id })
      .returning();
    const offers = createOfferStore(db);
    const command = {
      kind: "accepted",
      body: "",
      requestId: randomUUID(),
      plannedEmploymentStartDate: "2024-02-29",
    } as const;
    await offers.record(application!.id, command, "offer-recorder");
    await offers.record(application!.id, command, "offer-recorder");
    const runs = await db
      .select()
      .from(schema.inductions)
      .where(eq(schema.inductions.sourceApplicationId, application!.id));
    expect(runs).toHaveLength(1);
    const rows = await deliveries();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.task_key).toMatch(new RegExp(`^${runs[0]!.id}:1:`));
    expect(await worker.runOnce()).toBe(1);
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ employeeId: 10 }),
      rows[0]!.id
    );
    expect(await worker.runOnce()).toBe(0);
  });

  it("rolls manual intake back on a real receipt insert failure", async () => {
    await push().subscribe();
    await f.pool.query(`
      CREATE FUNCTION reject_induction_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'owned fixture receipt failure'; END $$;
      CREATE TRIGGER reject_induction_receipt BEFORE INSERT ON induction_push_receipts
        FOR EACH ROW EXECUTE FUNCTION reject_induction_receipt();
    `);
    const core = createInductionStore(f.database);
    const data = input();
    try {
      await expect(core.manual(username, data)).rejects.toThrow(
        /insert into "induction_push_receipts"/i
      );
      expect((await f.pool.query("SELECT * FROM induction_members")).rows).toEqual([]);
      expect((await f.pool.query("SELECT * FROM induction_tasks")).rows).toEqual([]);
      expect(await deliveries()).toEqual([]);
    } finally {
      await f.pool.query(
        "DROP TRIGGER reject_induction_receipt ON induction_push_receipts; DROP FUNCTION reject_induction_receipt()"
      );
    }
    await core.manual(username, data);
    expect(await deliveries()).toHaveLength(1);
  });

  it("never queues on scope gain, task additions or reopen, and returns work without reviving the accepted ref", async () => {
    const { subscribe, worker, send, domain, store, binding, browser, now } = push();
    const core = createInductionStore(f.database);
    await subscribe();
    await subscribe("coordinator");
    let run = await core.manual(username, input());
    const task = run.tasksByPhase["post-induction"][0]!;
    const [initial] = await deliveries();
    const ref = { type: "induction_work", recipientId: 10, key: initial!.task_key } as const;
    expect(await worker.runOnce()).toBe(1);
    expect(await store.deliveryForSession(username, binding, initial!.id, now)).not.toBeNull();
    expect(await domain.revalidate(ref)).toEqual({ path: `/induction/${run.id}` });
    run = await core.task(username, run.id, task.id, {
      expectedRevision: run.revision,
      state: "done",
    });
    expect(await countInductionWork(f.database, 10)).toBe(0);
    run = await core.task(username, run.id, task.id, {
      expectedRevision: run.revision,
      state: "pending",
    });
    expect(await domain.revalidate(ref)).toBeNull();
    expect(await countInductionWork(f.database, 10)).toBe(1);
    await f.pool.query(`UPDATE employees SET "securityRole"='admin' WHERE id=12`);
    expect(await countInductionWork(f.database, 12)).toBe(1);
    await core.close(username, run.id, run.revision, "cancelled", "Fixture postponement");
    const reopen = await core.previewReopen(username, run.id);
    await core.confirmReopen(username, run.id, reopen.previewToken, "Fixture resumption");
    await core.saveTemplate(username, {
      ...template(task.categoryId),
      title: "Another private fixture task",
      phase: "pre-induction",
    });
    expect((await core.detail(username, run.id)).tasksByPhase["pre-induction"]).toHaveLength(1);
    await worker.scan();
    expect(await worker.runOnce()).toBe(0);
    expect(send).toHaveBeenCalledOnce();
    expect(await deliveries()).toEqual([{ ...initial, state: "accepted" }]);
    await store.subscribe(username, binding, browser, [], now);
    await subscribe();
    await subscribe();
    expect(await store.deliveryForSession(username, binding, initial!.id, now)).toBeNull();
    expect(await worker.runOnce()).toBe(1);
    expect(await worker.runOnce()).toBe(0);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
