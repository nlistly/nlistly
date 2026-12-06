import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { inductions, inductionTasks } from "../../db/inductionSchema.js";
import { recordInductionCreation } from "../../db/induction/creationNotifications.js";
import { countInductionWork } from "../../db/induction/notificationTasks.js";
import { createPushStore } from "../../push/store.js";
import { createPushWorker } from "../../push/worker.js";
import { createNotificationDomain, createPushTaskDomain } from "../domain.js";
import { createPostgresEmailDatabase } from "../store.js";

const url = process.env.POSTGRES_TEST_DATABASE_URL;
type Fixture = Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;

describe.skipIf(!url)("induction notifications on PostgreSQL", () => {
  let f: Fixture;
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    await f.pool.query(`
      INSERT INTO employees (id,namecode,"firstName","lastName","securityRole",email) VALUES
        (10,'operator','Fictional','Operator','admin','operator@example.invalid'),
        (11,'recruiter','Fictional','Recruiter','recruiter','recruiter@example.invalid'),
        (12,'coordinator','Fictional','Unscoped','induction','coordinator@example.invalid');
      INSERT INTO induction_categories (id,name) VALUES (1,'Fictional');
      INSERT INTO induction_category_versions ("categoryId",version,name,"sortOrder",enabled,"createdByEmployeeId")
        VALUES (1,1,'Fictional',0,true,10);
      INSERT INTO induction_templates (id,title,phase,"categoryId") VALUES (1,'Private task','post-induction',1);
      INSERT INTO induction_template_versions ("templateId",version,title,phase,"categoryId",enabled,"createdByEmployeeId")
        VALUES (1,1,'Private task','post-induction',1,true,10);
    `);
  }, 60_000);
  afterAll(async () => {
    if (f) await f.cleanup();
  });

  const add = (pending: boolean, capture = false) =>
    f.database.transaction(async (tx) => {
      const [run] = await tx
        .insert(inductions)
        .values({
          sourceEmployeeId: 11,
          orgUnitId: 1,
          createdByEmployeeId: 10,
        })
        .returning({ id: inductions.id });
      if (pending)
        await tx.insert(inductionTasks).values({
          inductionId: run!.id,
          templateId: 1,
          templateVersion: 1,
          categoryId: 1,
          categoryVersion: 1,
          changedByEmployeeId: 10,
        });
      if (capture) await recordInductionCreation(tx, run!.id);
      return run!.id;
    });

  it("counts runs, uses pending work outside the active phase, and prunes opt-outs without hiding Home", async () => {
    await add(false);
    const id = await add(true);
    const domain = createNotificationDomain(f.database);
    const task = { type: "induction_work", key: String(id), recipientId: 10 } as const;
    expect(await countInductionWork(f.database, 10)).toBe(1);
    expect(await countInductionWork(f.database, 11)).toBe(0);
    expect(await countInductionWork(f.database, 12)).toBe(0);
    expect(await domain.readTasks("induction_work")).toEqual([task]);
    expect((await domain.revalidate(task))?.item).toEqual({
      title: `Outstanding induction work — Induction #${id}`,
      path: `/induction/${id}`,
    });
    await f.pool.query(
      'INSERT INTO induction_email_preferences ("employeeId",enabled) VALUES (10,false)'
    );
    expect(await domain.revalidate(task)).toBeNull();
    expect(await countInductionWork(f.database, 10)).toBe(1);
    await f.pool.query("DELETE FROM induction_email_preferences;");
    await f.pool.query("UPDATE induction_tasks SET state = 'done' WHERE \"inductionId\"=$1", [id]);
    expect(await countInductionWork(f.database, 10)).toBe(0);
    expect(await domain.readTasks("induction_work")).toEqual([]);
  });

  it("captures creation and one catch-up, but an old delivery is suppressed when its work episode ends", async () => {
    const catchupId = await add(true);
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
    await store.subscribe("operator", binding, browser, ["induction_work"], now);
    await store.subscribe("operator", binding, browser, ["induction_work"], now);
    const created = await add(true, true);
    await add(false, true);
    const noCreation = await add(true);
    const send = vi.fn(async () => undefined);
    const worker = createPushWorker({
      store,
      domain,
      transport: { send },
      isSessionActive: async () => true,
    });
    await worker.scan();
    const refs = await f.pool.query<{ id: string; task_key: string }>(
      "SELECT id,task_key FROM push_deliveries WHERE event_type='induction_work' ORDER BY task_key"
    );
    expect(refs.rows.map((row) => Number(row.task_key.split(":")[0]))).toEqual([
      catchupId,
      created,
    ]);
    expect(refs.rows.some((row) => row.task_key.startsWith(`${noCreation}:`))).toBe(false);
    await f.pool.query('UPDATE induction_members SET "workRevision" = 2 WHERE id=$1', [catchupId]);
    await worker.runOnce();
    await worker.runOnce();
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.anything(), refs.rows[1]!.id);
    await worker.scan();
    expect(await worker.runOnce()).toBe(0);
  });
});
