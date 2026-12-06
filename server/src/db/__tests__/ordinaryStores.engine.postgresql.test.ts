import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { fileURLToPath } from "node:url";
import { createPostgresqlFixture } from "../../__tests__/fixtures/postgresqlFixture.js";
import { createApplicantProfileStore } from "../recruitment/applicantProfiles.js";
import { createTeamStore } from "../organisation/teams.js";
import { createAdminStore } from "../settings/admin.js";
import { createEmployeeStore } from "../people/employees.js";
import { createRarStore } from "../recruitment/rars.js";
import { createApplicantStore } from "../recruitment/applicants.js";
import { createApplicantNoteStore } from "../recruitment/applicantNotes.js";
import { createInterviewStore } from "../recruitment/interviews.js";
import { createInterviewChatStore } from "../recruitment/interviewChat.js";
import { createInterviewCalendarStore } from "../recruitment/interviewCalendar.js";
import { createInterviewJobStore } from "../recruitment/interviewJob.js";
import { createDataTransferStore } from "../transfer/dataTransfer.js";
import { createReportStore } from "../recruitment/reports.js";
import { createHomeActionStore } from "../recruitment/homeActions.js";
import { createRequisitionLinkSettingsStore } from "../settings/requisitionSettings.js";
import { createMenuSettingsStore } from "../settings/menuSettings.js";
import { defaultMenuSettings } from "@nlistly/shared";
import { randomUUID } from "node:crypto";
import { withOperationalScope } from "../scope/operationalScope.js";
import * as schema from "../schema.js";
import type { db } from "../index.js";

const state = vi.hoisted(() => ({ database: undefined as typeof db | undefined }));
vi.mock("../index.js", () => ({
  get db() {
    return state.database;
  },
}));
const explicit = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!explicit)("ordinary stores on owned PostgreSQL 18", () => {
  let fixture: Awaited<ReturnType<typeof createPostgresqlFixture>>;
  let database: typeof db;
  let managerId: number;
  let unitId: number;
  beforeEach(async () => {
    fixture = await createPostgresqlFixture(explicit!);
    database = drizzle(fixture.pool, { schema }) as typeof db;
    state.database = database;
    await migrate(database, {
      migrationsFolder: fileURLToPath(new URL("../../../drizzle-postgresql", import.meta.url)),
    });
    const [unit] = await database
      .insert(schema.orgUnits)
      .values({ name: "Synthetic department" })
      .returning({ id: schema.orgUnits.id });
    unitId = unit.id;
    await database.insert(schema.organisationControl).values({ id: 1 });
    const [manager] = await database
      .insert(schema.employees)
      .values({
        firstName: "Synthetic",
        lastName: "Manager",
        namecode: "synthetic-manager",
        orgUnitId: unitId,
        securityRole: "manager",
      })
      .returning({ id: schema.employees.id });
    managerId = manager.id;
    await database.insert(schema.employees).values({
      firstName: "Synthetic",
      lastName: "Admin",
      namecode: "synthetic-admin",
      orgUnitId: unitId,
      securityRole: "admin",
    });
  }, 120000);
  afterEach(async () => {
    await fixture?.close();
  }, 30000);

  it("does not initialize mutable settings for a stale first-save version", async () => {
    expect(
      await createRequisitionLinkSettingsStore(database).update(
        { rar: null, req: null, version: 9 },
        "synthetic-admin"
      )
    ).toEqual({ status: "stale" });
    expect(await database.select().from(schema.generalSettings)).toEqual([]);
    expect(await database.select().from(schema.auditEvents)).toEqual([]);
  });

  it("initializes a missing settings singleton once and retains optimistic CAS across independent administrators", async () => {
    await database
      .update(schema.employees)
      .set({ securityRole: "admin" })
      .where(eq(schema.employees.id, managerId));
    const settings = createRequisitionLinkSettingsStore(database);
    expect(await settings.get()).toEqual({ rar: null, req: null, version: 1 });
    const input = {
      rar: "https://example.test/rar/{#RAR}",
      req: "https://example.test/req/{#REQ}",
      version: 1,
    };
    const raced = await Promise.all([
      settings.update(input, "synthetic-admin"),
      settings.update(input, "synthetic-manager"),
    ]);
    expect(raced.map((result) => result.status).sort()).toEqual(["stale", "updated"]);
    expect(await settings.get()).toEqual({ ...input, version: 2 });
    expect(await database.select().from(schema.generalSettings)).toHaveLength(1);
    expect(await database.select().from(schema.auditEvents)).toMatchObject([
      {
        entityType: "requisition_links",
        action: "updated",
        details: { before: { rar: null, req: null, version: 1 }, after: { ...input, version: 2 } },
      },
    ]);
  });

  it("persists shared menu order, groups and disabled state with concurrent-save protection and audit", async () => {
    await database
      .update(schema.employees)
      .set({ securityRole: "admin" })
      .where(eq(schema.employees.id, managerId));
    const store = createMenuSettingsStore(database);
    expect(await store.get()).toEqual(defaultMenuSettings());
    const input = defaultMenuSettings();
    input.nodes.find((n) => n.id === "home")!.enabled = false;
    input.nodes.find((n) => n.id === "employees")!.parentId = "group-settings";
    Object.assign(
      input.nodes.find((n) => n.kind === "group")!,
      { icon: "mdi-star-outline", expanded: true }
    );
    input.nodes.reverse();
    const results = await Promise.all([
      store.update(input, "synthetic-admin"),
      store.update(input, "synthetic-manager"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["stale", "updated"]);
    expect(await createMenuSettingsStore(database).get()).toEqual({ ...input, version: 2 });
    expect(await database.select().from(schema.generalSettings)).toMatchObject([
      { key: "main_menu", value: { nodes: input.nodes }, version: 2 },
    ]);
    expect(await database.select().from(schema.auditEvents)).toMatchObject([
      {
        entityType: "main_menu",
        details: { before: defaultMenuSettings(), after: { ...input, version: 2 } },
      },
    ]);
    await database
      .update(schema.employees)
      .set({ securityRole: "manager" })
      .where(eq(schema.employees.id, managerId));
    expect(await store.update({ ...input, version: 2 }, "synthetic-manager")).toEqual({
      status: "forbidden",
    });
    expect(await store.get()).toEqual({ ...input, version: 2 });
  });

  it("does not initialize menu configuration for stale or forbidden first writes", async () => {
    const store = createMenuSettingsStore(database);
    expect(await store.update({ ...defaultMenuSettings(), version: 9 }, "synthetic-admin")).toEqual(
      { status: "stale" }
    );
    expect(await store.update(defaultMenuSettings(), "synthetic-manager")).toEqual({
      status: "forbidden",
    });
    expect(await database.select().from(schema.generalSettings)).toEqual([]);
    expect(await database.select().from(schema.auditEvents)).toEqual([]);
  });

  it("returns numeric Home counts rather than PostgreSQL int8 strings", async () => {
    const scope = {
      actorEmployeeId: managerId,
      employeeIds: [managerId],
      orgUnitIds: [],
      isAdministrator: false,
    };
    const home = await withOperationalScope(scope, () =>
      createHomeActionStore().compute(managerId, "manager", new Date("2030-11-20T02:00:00Z"))
    );
    expect(home.actions).toHaveLength(8);
    expect(home.actions.map((action) => action.count)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });

  async function recruitment() {
    const admin = createAdminStore(database);
    const band = await admin.createPayBand({ name: "Synthetic band" }, "synthetic-admin");
    const discipline = await admin.createDiscipline(
      { name: "Synthetic discipline" },
      "synthetic-admin"
    );
    if (band.status !== "ok" || discipline.status !== "ok")
      throw new Error("Synthetic classification setup failed");
    const competency = await admin.createCompetency(
      { name: "Synthetic qualification", disciplineId: discipline.record.id },
      "synthetic-admin"
    );
    if (competency.status !== "ok") throw new Error("Synthetic competency setup failed");
    const role = (await admin.createRole(
      {
        name: "Synthetic role",
        title: "Synthetic engineer",
        payBandId: band.record.id,
        competencyId: competency.record.id,
      },
      "synthetic-admin"
    )) as { id: number };
    const location = (await admin.createLocation(
      { name: "Synthetic office" },
      "synthetic-admin"
    )) as { id: number };
    const status = (await admin.createStatus(
      { name: "Synthetic open", color: "blue", sortOrder: 1, stage: "start" },
      "synthetic-admin"
    )) as { id: number };
    const team = await createTeamStore(database).create(
      { name: "Synthetic team", orgUnitId: unitId },
      "synthetic-admin"
    );
    const staffInput = {
      namecode: "synthetic-panel",
      email: "panel@example.test",
      firstName: "Synthetic",
      lastName: "Panel",
      orgUnitId: unitId,
      roleId: null,
      teamId: team.id,
      locationId: location.id,
    };
    const staff = (await createEmployeeStore(database).create(
      staffInput,
      "synthetic-admin"
    )) as typeof schema.employees.$inferSelect;
    expect(staff!.securityRole).toBeNull();
    await createEmployeeStore(database).update(
      staff!.id,
      { ...staffInput, roleId: role.id },
      "synthetic-admin"
    );
    await createEmployeeStore(database).setSecurityRole(staff!.id, "user", "synthetic-admin");
    const rar = (await createRarStore(database).create(
      {
        orgUnitId: unitId,
        hiringManagerEmployeeId: managerId,
        recruiterEmployeeIds: [managerId],
        roleId: role.id,
        locationId: location.id,
        statusId: status.id,
        quantity: 1,
        req: " \ufeffREQ-É\u0085 ",
        link: "https://example.test/req",
        notes: null,
        why: null,
      },
      "synthetic-admin"
    )) as typeof schema.rars.$inferSelect;
    const profile = await createApplicantProfileStore(database).create(
      { firstName: "Synthetic", lastName: "Applicant" },
      "synthetic-admin"
    );
    const applicant = (await createApplicantStore(database).create(
      rar!.id,
      {
        applicantProfileId: profile.id,
        firstName: profile.firstName,
        lastName: profile.lastName,
        currentOrganisation: "Original employer",
        currentRole: "Original role",
        education: "Synthetic",
        defenceClearance: "None",
        clearanceHeld: null,
        itarEligible: false,
        defenceExperience: "None",
        suitability: "Synthetic",
      },
      "synthetic-admin"
    )) as typeof schema.rarApplicants.$inferSelect;
    const room = await admin.createRoom(location.id, { name: "Synthetic room" }, "synthetic-admin");
    if (room.status !== "ok") throw new Error("Synthetic room setup failed");
    const question = (await admin.createQuestion(
      {
        orgUnitId: unitId,
        question: "Synthetic question?",
        interviewType: "technical",
        expectedAnswer: "Synthetic answer",
        appliesToAllRoles: true,
        roleIds: [],
        weight: 2,
      },
      "synthetic-admin"
    )) as { id: number };
    return {
      role,
      location,
      status,
      staff: staff!,
      rar: rar!,
      profile,
      applicant,
      room: room.room as { id: number },
      question,
    };
  }

  it("persists native ordinary-store identities, interview evidence, scheduling conflicts and private chat", async () => {
    const r = await recruitment();
    const scope = {
      actorEmployeeId: managerId,
      employeeIds: [managerId, r.staff.id],
      orgUnitIds: [unitId],
      isAdministrator: true,
    };
    expect(r.rar.req).toBe("req-é");
    for (const row of [
      r.role,
      r.location,
      r.status,
      r.staff,
      r.rar,
      r.profile,
      r.applicant,
      r.question,
    ])
      expect(typeof row.id).toBe("number");
    const note = await createApplicantNoteStore(database).create(
      r.applicant.id,
      "Private recruitment note",
      "synthetic-manager"
    );
    expect(note).toMatchObject({
      applicantId: r.applicant.id,
      employeeId: managerId,
      body: "Private recruitment note",
    });
    const notes = await withOperationalScope(scope, () =>
      createApplicantNoteStore(database).list(r.applicant.id)
    );
    expect(notes).toHaveLength(1);
    expect(typeof note!.id).toBe("number");
    const interviews = createInterviewStore(database);
    const input = {
      scheduledAt: "2030-11-20T03:00:00.000Z",
      locationId: r.location.id,
      roomId: r.room.id,
      panelMemberIds: [r.staff.id],
    };
    const booking = await interviews.create(r.applicant.id, "technical", input, "synthetic-admin");
    expect(typeof booking!.id).toBe("number");
    const [member] = await database
      .select()
      .from(schema.interviewPanelMembers)
      .where(eq(schema.interviewPanelMembers.interviewId, booking!.id));
    expect(
      await interviews.upsertQuestionAnswer(
        member!.id,
        r.question.id,
        { notes: "Private panel answer", rating: 4, skipped: false },
        "synthetic-panel"
      )
    ).toBe("saved");
    expect(
      await interviews.upsertQuestionAnswer(
        member!.id,
        r.question.id,
        { notes: "Updated private answer", rating: 1, skipped: true },
        "synthetic-panel"
      )
    ).toBe("saved");
    expect(await database.select().from(schema.interviewQuestionAnswers)).toMatchObject([
      {
        panelMemberId: member!.id,
        questionId: r.question.id,
        notes: "Updated private answer",
        rating: null,
        skipped: true,
      },
    ]);
    const chat = createInterviewChatStore(database);
    const message = await chat.send(booking!.id, "synthetic-panel", {
      body: "Private chat",
      clientMessageId: randomUUID(),
    });
    expect(message).toMatchObject({
      interviewId: booking!.id,
      employeeId: r.staff.id,
      body: "Private chat",
    });
    expect(typeof message!.id).toBe("number");
    expect(await chat.list(booking!.id, "synthetic-manager", 0)).toBeUndefined();
    expect(
      await createInterviewJobStore(database).get(booking!.id, "synthetic-panel")
    ).toMatchObject({ req: "req-é", roleName: "Synthetic role" });
    expect(
      await createInterviewCalendarStore(database).get(booking!.id, "synthetic-panel")
    ).toMatchObject({
      id: booking!.id,
      scheduledAt: input.scheduledAt,
      panel: [{ employeeId: r.staff.id }],
    });
    const conflicts = await withOperationalScope(scope, () =>
      interviews.findConflicts({
        applicantId: r.applicant.id,
        start: new Date("2030-11-20T03:15:00Z"),
        durationMinutes: 30,
        panelMemberIds: [r.staff.id],
        roomId: r.room.id,
      })
    );
    expect(conflicts).toMatchObject({
      applicantBooked: true,
      room: { interviewId: booking!.id },
      panel: [{ employeeId: r.staff.id, interviewId: booking!.id }],
    });
    const clear = await withOperationalScope(scope, () =>
      interviews.findConflicts({
        applicantId: r.applicant.id,
        start: new Date("2030-11-20T04:00:00Z"),
        durationMinutes: 30,
        panelMemberIds: [r.staff.id],
        roomId: r.room.id,
      })
    );
    expect(clear).toEqual({ applicantBooked: false, room: null, panel: [] });
    expect(
      await interviews.updateFinalSummary(
        booking!.id,
        r.staff.id,
        "Private draft",
        "synthetic-panel"
      )
    ).toBe(true);
    expect(
      await interviews.publishNotes(
        booking!.id,
        r.staff.id,
        "Final private summary",
        "synthetic-panel"
      )
    ).toBe(true);
    expect(
      await interviews.publishNotes(
        booking!.id,
        r.staff.id,
        "Must not overwrite",
        "synthetic-panel"
      )
    ).toBe(false);
    expect(
      await interviews.updateFinalSummary(
        booking!.id,
        r.staff.id,
        "Must not overwrite",
        "synthetic-panel"
      )
    ).toBe(false);
    expect(
      (
        await database
          .select()
          .from(schema.interviewPanelMembers)
          .where(eq(schema.interviewPanelMembers.id, member!.id))
      )[0]
    ).toMatchObject({ finalSummary: "Final private summary", published: true });
    await expect(
      chat.send(booking!.id, "synthetic-panel", {
        body: "Too late",
        clientMessageId: randomUUID(),
      })
    ).rejects.toMatchObject({ code: "chat_read_only" });
    expect(
      (await withOperationalScope(scope, () => createRarStore(database).list()))[0]
    ).toMatchObject({ recruiterEmployeeIds: [managerId], responsibilityNeedsAssignment: false });
    expect(
      await withOperationalScope(scope, () =>
        createReportStore().pipeline(new Date("2030-11-20T02:00:00Z"))
      )
    ).toMatchObject({ totals: { rars: 1, applicants: 1 } });
    await withOperationalScope(scope, () =>
      createHomeActionStore().compute(managerId, "admin", new Date("2030-11-20T02:00:00Z"))
    );
    const exported = await createDataTransferStore(database).exportSensitive("synthetic-admin");
    expect(typeof exported.auditId).toBe("number");
    expect(
      exported.datasets.find((dataset) => dataset.filename === "interview_chat_messages.csv")?.rows
    ).toMatchObject([{ id: message!.id }]);
  });

  it("imports and reimports distinct canonical REQs without creating employees or duplicate identities", async () => {
    const r = await recruitment();
    const employeesBefore = await database.select().from(schema.employees);
    const transfer = createDataTransferStore(database);
    const options = {
      ownership: {
        orgUnitId: unitId,
        hiringManagerEmployeeId: managerId,
        recruiterEmployeeIds: [managerId],
      },
    };
    const csv =
      "Requisition ID,Role,Location,Candidate First Name,Candidate Last Name\nREQ-E,Synthetic role,Synthetic office,First,Import\nREQ-É,Synthetic role,Synthetic office,Second,Import";
    expect(await transfer.importWorkday(csv, "synthetic-admin", options)).toMatchObject({
      status: "imported",
      summary: { newRequisitions: 1, existingRequisitions: 1, newApplicants: 2 },
    });
    const before = {
      profiles: await database.select().from(schema.applicantProfiles),
      applications: await database.select().from(schema.rarApplicants),
      audits: await database.select().from(schema.auditEvents),
    };
    expect(await transfer.importWorkday(csv, "synthetic-admin", options)).toMatchObject({
      status: "imported",
      summary: { newRequisitions: 0, newApplicants: 0, existingApplicants: 2 },
    });
    expect(await database.select().from(schema.applicantProfiles)).toEqual(before.profiles);
    expect(await database.select().from(schema.rarApplicants)).toEqual(before.applications);
    expect(await database.select().from(schema.auditEvents)).toEqual(before.audits);
    expect(await database.select().from(schema.employees)).toEqual(employeesBefore);
    expect((await database.select().from(schema.rars)).map((row) => row.req).sort()).toEqual([
      "req-e",
      "req-é",
    ]);
    expect(r.rar.req).toBe("req-é");
  });

  it("keeps interview dependencies and audits atomic when a PostgreSQL audit trigger rejects", async () => {
    const r = await recruitment();
    const snapshot = async () => ({
      interviews: await database.select().from(schema.interviews),
      panel: await database.select().from(schema.interviewPanelMembers),
      questions: await database.select().from(schema.interviewQuestionSnapshot),
      audit: await database.select().from(schema.auditEvents),
      outbox: await database.select().from(schema.emailOutbox),
    });
    const before = await snapshot();
    await fixture.pool.query(
      "CREATE FUNCTION ordinary_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.\"entityType\"='interview' AND NEW.action='scheduled' THEN RAISE EXCEPTION 'Synthetic ordinary audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER ordinary_fail_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION ordinary_fail_audit()"
    );
    try {
      await expect(
        createInterviewStore(database).create(
          r.applicant.id,
          "technical",
          {
            scheduledAt: "2030-11-20T03:00:00.000Z",
            locationId: r.location.id,
            roomId: r.room.id,
            panelMemberIds: [r.staff.id],
          },
          "synthetic-admin"
        )
      ).rejects.toMatchObject({
        cause: { code: "P0001", message: "Synthetic ordinary audit failure" },
      });
      expect(await snapshot()).toEqual(before);
    } finally {
      await fixture.pool.query(
        "DROP TRIGGER ordinary_fail_audit ON audit_events; DROP FUNCTION ordinary_fail_audit()"
      );
    }
  });

  it("serializes duplicate-round bookings with actual PostgreSQL authority and room waiters", async () => {
    const r = await recruitment();
    const blocker = await fixture.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM rooms WHERE id=$1 FOR UPDATE", [r.room.id]);
    const input = {
      scheduledAt: "2030-11-20T03:00:00.000Z",
      locationId: r.location.id,
      roomId: r.room.id,
      panelMemberIds: [r.staff.id],
    };
    const store = createInterviewStore(database);
    const race = Promise.allSettled([
      store.create(r.applicant.id, "technical", input, "synthetic-admin"),
      store.create(r.applicant.id, "technical", input, "synthetic-admin"),
    ]);
    try {
      const until = Date.now() + 5000;
      let found = false;
      while (Date.now() < until) {
        const waiters = await fixture.pool.query(
          "SELECT query FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>pg_backend_pid()"
        );
        if (
          waiters.rows.length >= 2 &&
          waiters.rows.some((row) => /from \"rooms\"/.test(row.query)) &&
          waiters.rows.some((row) => /organisation_control/.test(row.query))
        ) {
          found = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      expect(found).toBe(true);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    const results = await race;
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "interview_exists", status: 409 },
    });
    expect(await database.select().from(schema.interviews)).toHaveLength(1);
    expect(await database.select().from(schema.interviewPanelMembers)).toHaveLength(1);
    expect(await database.select().from(schema.interviewQuestionSnapshot)).toHaveLength(1);
    expect(
      (await database.select().from(schema.auditEvents)).filter(
        (row) => row.entityType === "interview" && row.action === "scheduled"
      )
    ).toHaveLength(1);
  });

  async function authorityWaiter(blockerPid: number) {
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      const result = await fixture.pool.query(
        "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1 = ANY(pg_blocking_pids(pid)) AND query LIKE '%organisation_control%'",
        [blockerPid]
      );
      if (result.rows.length) return;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw new Error("No actual owned PostgreSQL organisation-control waiter");
  }

  async function queryWaiter(blockerPid: number, fragment: string) {
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      const result = await fixture.pool.query(
        "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1 = ANY(pg_blocking_pids(pid)) AND position($2 in query)>0",
        [blockerPid, fragment]
      );
      if (result.rows.length) return Number(result.rows[0]!.pid);
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw new Error(`No actual owned PostgreSQL waiter for ${fragment}`);
  }

  it("protects an empty lookup reference set with the locked parent and native PostgreSQL FK enforcement", async () => {
    const [location] = await database
      .insert(schema.locations)
      .values({ name: "Synthetic locked office" })
      .returning({ id: schema.locations.id });
    const blocker = await fixture.pool.connect();
    const writer = await fixture.pool.connect();
    await fixture.pool.query(
      "CREATE FUNCTION ordinary_gate_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.\"entityType\"='location' AND NEW.action='deleted' THEN PERFORM pg_advisory_xact_lock(773031,101); END IF; RETURN NEW; END $$; CREATE TRIGGER ordinary_gate_delete BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION ordinary_gate_delete()"
    );
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock(773031,101)");
    const blockerPid = Number((await blocker.query("SELECT pg_backend_pid() pid")).rows[0]!.pid);
    const deletion = createAdminStore(database).removeLocation(location.id, "synthetic-admin");
    const deleting = deletion.then(
      (value) => ({ value }),
      (error) => ({ error })
    );
    let writing: Promise<{ error?: unknown; value?: unknown }> | undefined;
    try {
      const deletingPid = await queryWaiter(blockerPid, 'insert into "audit_events"');
      writing = writer
        .query('INSERT INTO rooms ("locationId",name) VALUES ($1,$2)', [location.id, "Late room"])
        .then(
          (value) => ({ value }),
          (error) => ({ error })
        );
      await queryWaiter(deletingPid, "INSERT INTO rooms");
      await blocker.query("COMMIT");
      expect(await deleting).toEqual({ value: true });
      expect(await writing).toMatchObject({ error: { code: "23503" } });
      expect(
        await database.select().from(schema.locations).where(eq(schema.locations.id, location.id))
      ).toEqual([]);
      expect(await database.select().from(schema.locationRooms)).toEqual([]);
      expect(await database.select().from(schema.auditEvents)).toMatchObject([
        { entityType: "location", entityId: location.id, action: "deleted" },
      ]);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await deleting;
      await writing;
      writer.release();
      await fixture.pool.query(
        "DROP TRIGGER ordinary_gate_delete ON audit_events; DROP FUNCTION ordinary_gate_delete()"
      );
    }
  });

  it("retains a newly committed team-history reference after an actual authority-prefix wait under READ COMMITTED", async () => {
    await database
      .insert(schema.employeeOrgScopeGrants)
      .values({ employeeId: managerId, orgUnitId: unitId, includeDescendants: true });
    const [team] = await database
      .insert(schema.teams)
      .values({ name: "Synthetic retained team", orgUnitId: unitId })
      .returning({ id: schema.teams.id });
    const writer = await fixture.pool.connect();
    await writer.query("BEGIN");
    const pid = Number((await writer.query("SELECT pg_backend_pid() pid")).rows[0]!.pid);
    await writer.query(
      'INSERT INTO employee_team_history ("employeeId","teamId","startedAt","createdByEmployeeId") VALUES ($1,$2,now(),$1)',
      [managerId, team.id]
    );
    const deleting = createTeamStore(database)
      .remove(team.id, "synthetic-manager")
      .then(
        (value) => ({ value }),
        (error) => ({ error })
      );
    try {
      await queryWaiter(pid, 'from "employees"');
      await writer.query("COMMIT");
      expect(await deleting).toMatchObject({ error: { status: 409, code: "team_in_use" } });
      expect(
        await database.select().from(schema.teams).where(eq(schema.teams.id, team.id))
      ).toHaveLength(1);
      expect(await database.select().from(schema.employeeTeamHistory)).toMatchObject([
        { teamId: team.id, employeeId: managerId },
      ]);
      expect(await database.select().from(schema.auditEvents)).toEqual([]);
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
      await deleting;
    }
  });

  it.each(["team update", "team remove", "lookup remove"])(
    "%s rechecks committed authority after a real control-row wait",
    async (operation) => {
      await database
        .insert(schema.employeeOrgScopeGrants)
        .values({ employeeId: managerId, orgUnitId: unitId, includeDescendants: true });
      const [team] = await database
        .insert(schema.teams)
        .values({ name: "Synthetic team", orgUnitId: unitId })
        .returning({ id: schema.teams.id });
      const [location] = await database
        .insert(schema.locations)
        .values({ name: "Synthetic office" })
        .returning({ id: schema.locations.id });
      if (operation === "lookup remove")
        await database
          .update(schema.employees)
          .set({ securityRole: "admin" })
          .where(eq(schema.employees.id, managerId));
      const blocker = await fixture.pool.connect();
      await blocker.query("BEGIN");
      const pid = Number((await blocker.query("SELECT pg_backend_pid() pid")).rows[0]!.pid);
      await blocker.query("SELECT id FROM organisation_control WHERE id=1 FOR UPDATE");
      const action =
        operation === "team update"
          ? createTeamStore(database).update(
              team.id,
              { name: "Changed", orgUnitId: unitId },
              "synthetic-manager"
            )
          : operation === "team remove"
            ? createTeamStore(database).remove(team.id, "synthetic-manager")
            : createAdminStore(database).removeLocation(location.id, "synthetic-manager");
      const settled = action.then(
        (value) => ({ value }),
        (error) => ({ error })
      );
      try {
        await authorityWaiter(pid);
        await blocker.query("UPDATE employees SET \"securityRole\"='user' WHERE id=$1", [
          managerId,
        ]);
        await blocker.query("COMMIT");
        expect(await settled).toMatchObject({ error: { status: 403 } });
        expect(
          (await database.select().from(schema.teams).where(eq(schema.teams.id, team.id)))[0]!.name
        ).toBe("Synthetic team");
        expect(
          await database.select().from(schema.locations).where(eq(schema.locations.id, location.id))
        ).toHaveLength(1);
        expect(await database.select().from(schema.auditEvents)).toEqual([]);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await settled;
      }
    }
  );

  it("groups the authorized employee identity behind scoped profile counts without exposing private links", async () => {
    const [profile] = await database
      .insert(schema.applicantProfiles)
      .values({ firstName: "Synthetic", lastName: "Applicant", employeeId: managerId })
      .returning({ id: schema.applicantProfiles.id });
    const ownScope = {
      actorEmployeeId: managerId,
      employeeIds: [managerId],
      orgUnitIds: [],
      isAdministrator: false,
    };
    const store = createApplicantProfileStore(database);
    expect(await withOperationalScope(ownScope, () => store.list())).toMatchObject([
      {
        id: profile.id,
        employeeId: managerId,
        employeeName: "Synthetic Manager",
        applicationCount: 0,
      },
    ]);
    expect(
      await withOperationalScope({ ...ownScope, employeeIds: [] }, () => store.list())
    ).toMatchObject([{ id: profile.id, employeeId: null, employeeName: null }]);
    expect(
      (
        await database
          .select()
          .from(schema.applicantProfiles)
          .where(eq(schema.applicantProfiles.id, profile.id))
      )[0]!.employeeId
    ).toBe(managerId);
  });
});
