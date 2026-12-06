import { afterEach, expect, it, vi } from "vitest";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { seedEmailPostgresFixture } from "../../__tests__/fixtures/postgresql.fixture.js";
import { createInductionStore } from "../../db/induction/store.js";
import * as s from "../../db/schema.js";
import { createNotificationDomain } from "../domain.js";
import { createEmailScheduler, DIGEST_SELECTOR_KEY } from "../scheduler.js";
import { defaultEvent, defaultTemplate } from "../settings.js";
import { createEmailStore, createPostgresEmailDatabase } from "../store.js";
import type { SmtpMessage } from "../transport.js";
import { createEmailWorker, type LoadedEmailSettings } from "../worker.js";

vi.mock("../../db/index.js", () => ({
  get db() {
    throw new Error("Inject the owned database");
  },
}));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>> | undefined;
afterEach(async () => {
  await f?.cleanup();
});

it.skipIf(!url)(
  "dispatches a mixed overflow digest once using current private work and address",
  async () => {
    f = await createRecruitmentPostgresFixture(url!);
    const { database: db, pool } = f;
    await seedEmailPostgresFixture(db);
    await pool.query(`
    INSERT INTO org_units (id,name) VALUES (2,'Unrelated division');
    INSERT INTO employees (id,namecode,"firstName","lastName",email,"securityRole","orgUnitId") VALUES
      (10,'operator','Fictional','Operator','old@example.invalid','admin',1),
      (11,NULL,'Private','Starter',NULL,NULL,1),
      (12,'panel','Fictional','Panel','panel@example.invalid','user',2);
  `);
    const induction = createInductionStore(db);
    const category = await induction.saveCategory("operator", {
      name: "Fixture",
      sortOrder: 0,
      enabled: true,
    });
    await induction.saveTemplate("operator", {
      title: "Private task name",
      description: null,
      phase: "pre-induction",
      categoryId: category.id,
      enabled: true,
      targets: { roleIds: [], disciplineIds: [], teamIds: [] },
    });
    await pool.query(`
    INSERT INTO employees (id,"firstName","lastName","orgUnitId")
      SELECT 10000+i,'Private','Starter',1 FROM generate_series(1,5001) i;
    INSERT INTO induction_cohorts (id,name,"createdByEmployeeId","updatedByEmployeeId")
      VALUES (1,'Fictional bulk intake',10,10);
    INSERT INTO induction_members (id,"sourceEmployeeId","plannedOrgUnitId","createdByEmployeeId","cohortId")
      SELECT i,10000+i,1,10,1 FROM generate_series(1,5001) i;
    INSERT INTO induction_tasks ("inductionId","templateId","templateVersion","categoryId","categoryVersion","changedByEmployeeId")
      SELECT i.id,t.id,t.version,c.id,c.version,10 FROM induction_members i CROSS JOIN induction_templates t CROSS JOIN induction_categories c;
  `);
    expect(
      (
        await pool.query(
          'SELECT count(*)::int AS total, count(DISTINCT "sourceEmployeeId")::int AS employees FROM induction_members'
        )
      ).rows
    ).toEqual([{ total: 5001, employees: 5001 }]);
    await db.insert(s.payBands).values({ id: 1, name: "Fixture band" });
    await db.insert(s.disciplines).values({ id: 1, name: "Fixture discipline" });
    await db.insert(s.competencies).values({ id: 1, name: "Fixture competency", disciplineId: 1 });
    await db.insert(s.roles).values({
      id: 1,
      name: "Fixture role",
      title: "Fixture role",
      payBandId: 1,
      competencyId: 1,
    });
    await db.insert(s.locations).values({
      id: 1,
      name: "Fixture location",
      timeZone: "UTC",
      opensAt: "09:00:00",
      closesAt: "17:00:00",
    });
    await db.insert(s.locationRooms).values({ id: 1, locationId: 1, name: "Fixture room" });
    await db
      .insert(s.rarStatuses)
      .values({ id: 1, name: "Fixture open", sortOrder: 0, stage: "in_progress" });
    await db.insert(s.rars).values({
      id: 1,
      orgUnitId: 1,
      hiringManagerEmployeeId: 10,
      link: "FIXTURE-1",
      roleId: 1,
      quantity: 1,
      locationId: 1,
      statusId: 1,
      createdByEmployeeId: 10,
    });
    await db.insert(s.applicantProfiles).values(
      [1, 2].map((id) => ({
        id,
        firstName: "Private",
        lastName: "Applicant",
      }))
    );
    await db.insert(s.rarApplicants).values(
      [1, 2].map((id) => ({
        id,
        rarId: 1,
        applicantProfileId: id,
        workflowStateId: 1,
      }))
    );
    await db.insert(s.rarRecruiters).values({ rarId: 1, employeeId: 10 });
    await db.insert(s.interviews).values(
      [1, 2].map((id) => ({
        id,
        rarApplicantId: 1,
        roomId: 1,
        interviewTypeId: id,
        scheduledAt: new Date("2030-02-01T09:00:00Z"),
      }))
    );
    await db.insert(s.interviewPanelMembers).values([
      { id: 1, interviewId: 1, employeeId: 10 },
      { id: 2, interviewId: 2, employeeId: 12 },
    ]);

    let now = new Date("2030-01-01T09:00:00Z");
    const clock = () => now;
    const store = createEmailStore(createPostgresEmailDatabase(pool));
    const domain = createNotificationDomain(db, { clock });
    // Two applicants on one RAR are one task, and only its named recruiter receives it.
    expect(await domain.revalidateDigest(10, ["screen_cvs", "offer_updates"])).toMatchObject({
      total: 1,
      items: [{ path: "/rar/1" }],
    });
    expect(await domain.revalidateDigest(12, ["screen_cvs"])).toBeNull();
    const loadSettings = async (): Promise<LoadedEmailSettings> => ({
      timeZone: "UTC",
      events: (["induction_work", "panel_assigned"] as const).map((type) => ({
        ...defaultEvent(type),
        enabled: true,
        cadence: "digest",
      })),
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
      revalidateDigest: domain.revalidateDigest,
      transport: { send, close: () => undefined },
    });
    expect(await scheduler.tick(now)).toBe(2);
    expect(await scheduler.tick(now)).toBe(0);
    const { rows } = await pool.query("SELECT tasks FROM email_outbox ORDER BY recipient_id");
    expect(
      rows.map(({ tasks }) =>
        tasks.map((task: { type: string; key: string }) => [task.type, task.key])
      )
    ).toEqual([
      [
        ["induction_work", DIGEST_SELECTOR_KEY],
        ["panel_assigned", DIGEST_SELECTOR_KEY],
      ],
      [["panel_assigned", "2:2"]],
    ]);
    await pool.query(`
    UPDATE employees SET email='current@example.invalid' WHERE id=10;
    UPDATE induction_tasks SET state='done' WHERE "inductionId"=5001;
  `);
    expect(await worker.runOnce()).toBe(1);
    expect(await worker.runOnce()).toBe(1);
    expect(await worker.runOnce()).toBe(0);
    const first = send.mock.calls.find(
      ([message]) => message.to === "current@example.invalid"
    )?.[0];
    expect(first?.subject).toContain("5001 item(s)");
    expect(first?.text).toContain("4901 more item(s)");
    expect(first?.text).toMatch(/https:\/\/example\.invalid\/induction(?:\s|$)/);
    expect(first?.text).toContain("https://example.invalid/interviews");
    expect(first?.text.match(/https:\/\/example\.invalid\/induction\/\d+/g)).toHaveLength(100);
    expect(first?.text).not.toMatch(/Private|old@example|\/interviews\/2/);
    expect(
      send.mock.calls.find(([message]) => message.to === "panel@example.invalid")?.[0].text
    ).toContain("https://example.invalid/interviews/2");

    now = new Date("2030-01-02T09:00:00Z");
    expect(await scheduler.tick(now)).toBe(2);
    await induction.saveEmailPreference("operator", false);
    await pool.query("DELETE FROM interview_panel_members WHERE id=1");
    expect(await worker.runOnce()).toBe(1);
    expect(await worker.runOnce()).toBe(1);
    expect(send).toHaveBeenCalledTimes(3);
    expect(
      (
        await pool.query(
          "SELECT state,reason FROM email_outbox WHERE recipient_id=10 ORDER BY created_at DESC LIMIT 1"
        )
      ).rows
    ).toEqual([{ state: "cancelled", reason: "no_current_relevant_work" }]);
  },
  60_000
);
