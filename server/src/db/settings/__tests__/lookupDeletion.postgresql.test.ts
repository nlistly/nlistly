import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { QueryResultRow as RowDataPacket } from "pg";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createEmployeeStore } from "../../people/employees.js";
import { createRarStore } from "../../recruitment/rars.js";
import { createApplicantStore } from "../../recruitment/applicants.js";
import { createAdminStore } from "../admin.js";
import * as s from "../../schema.js";
vi.mock("../../index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!url)("lookup deletion assurance on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let base: {
    band: number;
    competency: number;
    role: number;
    location: number;
    room: number;
    status: number;
    employee: number;
    application: number;
    type: number;
  };
  const id = async (query: PromiseLike<Array<{ id: number }>>) => Number((await query)[0].id);
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    const db = f.database;
    const band = await id(
      db.insert(s.payBands).values({ name: "Synthetic lookup band" }).returning()
    );
    const discipline = await id(
      db.insert(s.disciplines).values({ name: "Synthetic lookup discipline" }).returning()
    );
    const competency = await id(
      db
        .insert(s.competencies)
        .values({ name: "Synthetic lookup competency", disciplineId: discipline })
        .returning()
    );
    const role = await id(
      db
        .insert(s.roles)
        .values({
          name: "Synthetic base role",
          title: "Synthetic",
          competencyId: competency,
          payBandId: band,
        })
        .returning()
    );
    const location = await id(
      db.insert(s.locations).values({ name: "Synthetic base location" }).returning()
    );
    const room = await id(
      db
        .insert(s.locationRooms)
        .values({ name: "Synthetic base room", locationId: location })
        .returning()
    );
    const status = await id(
      db.insert(s.rarStatuses).values({ name: "Synthetic base status", sortOrder: 0 }).returning()
    );
    const employee = await id(
      db
        .insert(s.employees)
        .values({
          namecode: "lookup-admin",
          firstName: "Synthetic",
          lastName: "Admin",
          securityRole: "admin",
        })
        .returning()
    );
    const rar = await id(
      db
        .insert(s.rars)
        .values({
          link: "https://example.test/lookup-base",
          roleId: role,
          locationId: location,
          statusId: status,
          quantity: 1,
          createdByEmployeeId: employee,
        })
        .returning()
    );
    const profile = await id(
      db
        .insert(s.applicantProfiles)
        .values({ firstName: "Synthetic", lastName: "Candidate" })
        .returning()
    );
    const [state] = await db.select().from(s.workflowStates).limit(1);
    const application = await id(
      db
        .insert(s.rarApplicants)
        .values({ rarId: rar, applicantProfileId: profile, workflowStateId: state!.id })
        .returning()
    );
    const [type] = await db.select().from(s.interviewTypes).limit(1);
    base = {
      band,
      competency,
      role,
      location,
      room,
      status,
      employee,
      application,
      type: type!.id,
    };
  }, 120000);
  afterAll(async () => f?.cleanup());

  it("rejects nonexistent roles for question create before any write", async () => {
    const [unit] = await f.database.select().from(s.orgUnits).limit(1);
    await expect(
      createAdminStore(f.database).createQuestion(
        {
          orgUnitId: unit!.id,
          question: "Synthetic invalid role",
          interviewType: "technical",
          expectedAnswer: "",
          appliesToAllRoles: false,
          roleIds: [999999],
          weight: 1,
        },
        "lookup-admin"
      )
    ).rejects.toMatchObject({ status: 400, code: "invalid_role" });
  });

  it("validates lookup existence for direct RAR, employee, question and panel requirement mutations", async () => {
    const db = f.database,
      admin = createAdminStore(db),
      rarStore = createRarStore(db),
      people = createEmployeeStore(db);
    const [unit] = await db.select().from(s.orgUnits).limit(1);
    const input = {
      orgUnitId: unit!.id,
      hiringManagerEmployeeId: base.employee,
      recruiterEmployeeIds: [base.employee],
      roleId: base.role,
      locationId: base.location,
      statusId: base.status,
      quantity: 1,
      link: "https://example.test/lookups",
      why: null,
      notes: null,
      req: null,
    };
    const existing = (await rarStore.create(input, "lookup-admin")) as typeof s.rars.$inferSelect;
    const subject = await id(
      db
        .insert(s.employees)
        .values({ firstName: "Synthetic", lastName: "Subject", orgUnitId: unit!.id })
        .returning()
    );
    const employeeInput = {
      firstName: "Synthetic",
      lastName: "Subject",
      orgUnitId: unit!.id,
      teamId: null,
      roleId: null,
      locationId: 999999,
      namecode: null,
      email: null,
      phone: null,
      lineManagerId: null,
    };
    const requirement = await id(
      db
        .insert(s.interviewPanelRequirements)
        .values({ interviewTypeId: base.type, roleId: base.role, minCount: 1 })
        .returning()
    );
    const question = await id(
      db
        .insert(s.interviewQuestions)
        .values({
          question: "Synthetic editable question",
          interviewTypeId: base.type,
          employeeId: base.employee,
        })
        .returning()
    );
    const before = await persistedRows();
    for (const field of ["role", "location", "status"] as const) {
      await expect(
        rarStore.create({ ...input, [field + "Id"]: 999999 }, "lookup-admin")
      ).rejects.toMatchObject({ status: 400, code: `invalid_${field}` });
      await expect(
        rarStore.update(existing.id, { ...input, [field + "Id"]: 999999 }, "lookup-admin")
      ).rejects.toMatchObject({ status: 400, code: `invalid_${field}` });
    }
    await expect(people.create(employeeInput, "lookup-admin")).rejects.toMatchObject({
      status: 400,
      code: "invalid_location",
    });
    await expect(people.update(subject, employeeInput, "lookup-admin")).rejects.toMatchObject({
      status: 400,
      code: "invalid_location",
    });
    await expect(
      admin.createPanelRequirement(base.type, { roleId: 999999, minCount: 1 }, "lookup-admin")
    ).rejects.toMatchObject({ status: 400, code: "invalid_role" });
    await expect(
      admin.updatePanelRequirement(requirement, { roleId: 999999, minCount: 1 }, "lookup-admin")
    ).rejects.toMatchObject({ status: 400, code: "invalid_role" });
    await expect(
      admin.updateQuestion(
        question,
        {
          orgUnitId: unit!.id,
          question: "Synthetic",
          interviewType: "technical",
          expectedAnswer: "",
          appliesToAllRoles: false,
          roleIds: [999999],
          weight: 1,
        },
        "lookup-admin"
      )
    ).rejects.toMatchObject({ status: 400, code: "invalid_role" });
    expect(await persistedRows()).toEqual(before);
  });

  it("stores formatted REQs directly and rejects duplicates on create and update", async () => {
    const [unit] = await f.database.select().from(s.orgUnits).limit(1);
    const store = createRarStore(f.database);
    const input = {
      orgUnitId: unit!.id,
      hiringManagerEmployeeId: base.employee,
      recruiterEmployeeIds: [base.employee],
      roleId: base.role,
      locationId: base.location,
      statusId: base.status,
      quantity: 1,
      link: "https://example.test/req",
      why: null,
      notes: null,
      req: "  ReQ-Synthetic  ",
    };
    const first = (await store.create(input, "lookup-admin")) as typeof s.rars.$inferSelect;
    expect(first.req).toBe("req-synthetic");
    await expect(
      store.create({ ...input, req: "req-synthetic" }, "lookup-admin")
    ).rejects.toMatchObject({ status: 409, code: "duplicate_req" });
    const other = (await store.create(
      { ...input, req: "other-synthetic" },
      "lookup-admin"
    )) as typeof s.rars.$inferSelect;
    await expect(
      store.update(other.id, { ...input, req: "REQ-SYNTHETIC" }, "lookup-admin")
    ).rejects.toMatchObject({ status: 409, code: "duplicate_req" });
    expect(
      ((await store.update(first.id, input, "lookup-admin")) as typeof s.rars.$inferSelect).req
    ).toBe("req-synthetic");
    await store.create({ ...input, req: "   " }, "lookup-admin");
    await store.create({ ...input, req: "" }, "lookup-admin");
    await store.create({ ...input, req: null }, "lookup-admin");
    await store.create({ ...input, req: null }, "lookup-admin");
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION req_constraint_race_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Duplicate entry for key rars_req_unique', ERRCODE='23505', CONSTRAINT='rars_req_unique'; RETURN NEW; END $fixture$; CREATE TRIGGER req_constraint_race BEFORE INSERT ON rars FOR EACH ROW EXECUTE FUNCTION req_constraint_race_function()"
    );
    try {
      await expect(
        store.create({ ...input, req: "unseen-constraint-race" }, "lookup-admin")
      ).rejects.toMatchObject({ status: 409, code: "duplicate_req" });
    } finally {
      await f.pool.query("DROP TRIGGER req_constraint_race ON rars");
    }
  });

  it("keeps accent-distinct REQs editable while rejecting surrounding-whitespace variants", async () => {
    const store = createRarStore(f.database);
    const input = {
      orgUnitId: 1,
      hiringManagerEmployeeId: base.employee,
      recruiterEmployeeIds: [base.employee],
      roleId: base.role,
      locationId: base.location,
      statusId: base.status,
      quantity: 1,
      link: "https://example.test/unicode-req",
      why: null,
      notes: null,
      req: "REQ-E",
    };
    const plain = (await store.create(input, "lookup-admin")) as typeof s.rars.$inferSelect;
    const accented = (await store.create(
      { ...input, req: "REQ-É" },
      "lookup-admin"
    )) as typeof s.rars.$inferSelect;
    expect(
      (
        (await store.update(
          accented.id,
          { ...input, req: "REQ-É" },
          "lookup-admin"
        )) as typeof s.rars.$inferSelect
      ).req
    ).toBe("req-é");
    for (const req of [
      "\treq-e\n",
      "\u00a0REQ-E\u00a0",
      "\uFEFFREQ-E\uFEFF",
      "\u0085REQ-E\u0085",
    ]) {
      await expect(store.create({ ...input, req }, "lookup-admin")).rejects.toMatchObject({
        status: 409,
        code: "duplicate_req",
      });
      await expect(
        f.pool.query(
          'INSERT INTO rars (link,req,"roleId",quantity,"locationId","statusId","createdByEmployeeId") VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [input.link, req, base.role, 1, base.location, base.status, base.employee]
        )
      ).rejects.toMatchObject({ code: "23514" });
    }
    expect(
      ((await store.update(plain.id, input, "lookup-admin")) as typeof s.rars.$inferSelect).req
    ).toBe("req-e");
  });

  it("preserves adopted question and application interview evidence on refused deletion", async () => {
    const db = f.database;
    const question = await id(
      db
        .insert(s.interviewQuestions)
        .values({
          question: "Synthetic adopted question",
          interviewTypeId: base.type,
          employeeId: base.employee,
        })
        .returning()
    );
    const interview = await id(
      db
        .insert(s.interviews)
        .values({
          rarApplicantId: base.application,
          interviewTypeId: base.type,
          roomId: base.room,
          scheduledAt: new Date("2026-12-16T00:00:00Z"),
          durationMinutes: 60,
        })
        .returning()
    );
    await db
      .insert(s.interviewQuestionSnapshot)
      .values({ questionId: question, interviewId: interview })
      .returning();
    const before = await persistedRows();
    await expect(
      createAdminStore(db).removeQuestion(question, "lookup-admin")
    ).rejects.toMatchObject({ status: 409, code: "question_in_use" });
    await expect(
      createApplicantStore(db).remove(base.application, "lookup-admin")
    ).rejects.toMatchObject({ status: 409, code: "application_has_interviews" });
    expect(await persistedRows()).toEqual(before);
  });

  async function persistedRows() {
    const { rows: tables } = await f.pool.query(
      "SELECT table_name name FROM information_schema.tables WHERE current_database()=$1 AND table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name",
      [f.schemaName]
    );
    const result: Record<string, unknown[]> = {};
    for (const { name } of tables as Array<{ name: string }>) {
      if (!/^[a-zA-Z0-9_]+$/.test(name)) throw new Error("Unexpected owned table name");
      const { rows: rows } = await f.pool.query(`SELECT * FROM "${name}"`);
      result[name] = (JSON.parse(JSON.stringify(rows)) as unknown[]).sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b))
      );
    }
    return result;
  }

  it("rechecks entry state after waiting on a concurrently progressed application", async () => {
    const [entry] = await f.database
      .select()
      .from(s.workflowStates)
      .where(eq(s.workflowStates.section, "entry"))
      .limit(1);
    const [screened] = await f.database
      .select()
      .from(s.workflowStates)
      .where(eq(s.workflowStates.name, "Screened"))
      .limit(1);
    expect(entry).toBeDefined();
    expect(screened).toBeDefined();
    const profile = await id(
      f.database
        .insert(s.applicantProfiles)
        .values({ firstName: "Synthetic", lastName: "State race" })
        .returning()
    );
    const [original] = await f.database
      .select()
      .from(s.rarApplicants)
      .where(eq(s.rarApplicants.id, base.application));
    const application = await id(
      f.database
        .insert(s.rarApplicants)
        .values({ rarId: original!.rarId, applicantProfileId: profile, workflowStateId: entry!.id })
        .returning()
    );
    await f.database
      .insert(s.applicantNotes)
      .values({
        rarApplicantId: application,
        employeeId: base.employee,
        body: "Synthetic retained note",
      })
      .returning();
    const before = await f.database
      .select()
      .from(s.rarApplicants)
      .where(eq(s.rarApplicants.id, application));
    expect(before[0]!.workflowStateId).toBe(entry!.id);
    const writer = await f.pool.connect();
    let pending: Promise<unknown> | undefined;
    try {
      await writer.query("BEGIN");
      await writer.query('UPDATE rar_applicants SET "workflowStateId"=$1 WHERE id=$2', [
        screened!.id,
        application,
      ]);
      pending = createApplicantStore(f.database)
        .remove(application, "lookup-admin")
        .then(
          (value) => ({ value }),
          (error) => ({ error })
        );
      const deadline = Date.now() + 5000;
      let waiting = false;
      while (Date.now() < deadline) {
        const { rows: waiters } = await f.pool.query<RowDataPacket>(
          "SELECT COUNT(*) n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name ='rar_applicants'",
          [f.schemaName]
        );
        if (Number(waiters[0]!.n) > 0) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(waiting).toBe(true);
      await writer.query("COMMIT");
      expect(await pending).toMatchObject({
        error: { status: 409, code: "application_not_in_entry" },
      });
      expect(
        await f.database.select().from(s.rarApplicants).where(eq(s.rarApplicants.id, application))
      ).toEqual([expect.objectContaining({ workflowStateId: screened!.id })]);
      expect(
        await f.database
          .select()
          .from(s.applicantNotes)
          .where(eq(s.applicantNotes.rarApplicantId, application))
      ).toHaveLength(1);
      const audits = await f.database
        .select()
        .from(s.auditEvents)
        .where(eq(s.auditEvents.entityId, application));
      expect(
        audits.filter((row) => row.entityType === "rar_applicant" && row.action === "deleted")
      ).toEqual([]);
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
      await pending;
    }
  }, 15000);

  it("rechecks interviews after waiting on an application whose preflight was empty", async () => {
    const profile = await id(
      f.database
        .insert(s.applicantProfiles)
        .values({ firstName: "Synthetic", lastName: "Deletion race" })
        .returning()
    );
    const [original] = await f.database
      .select()
      .from(s.rarApplicants)
      .where(eq(s.rarApplicants.id, base.application));
    const application = await id(
      f.database
        .insert(s.rarApplicants)
        .values({
          rarId: original!.rarId,
          applicantProfileId: profile,
          workflowStateId: original!.workflowStateId,
        })
        .returning()
    );
    const { rows: preflight } = await f.pool.query<RowDataPacket>(
      'SELECT COUNT(*) n FROM interviews WHERE "rarApplicantId"=$1',
      [application]
    );
    expect(Number(preflight[0]!.n)).toBe(0);
    const writer = await f.pool.connect();
    let pending: Promise<unknown> | undefined;
    try {
      await writer.query("BEGIN");
      // An independent legal booking insertion holds the parent's FK share lock.
      await writer.query(
        'INSERT INTO interviews ("rarApplicantId","interviewTypeId","roomId","scheduledAt") VALUES ($1,$2,$3,$4)',
        [application, base.type, base.room, "2026-12-17 00:00:00"]
      );
      pending = createApplicantStore(f.database)
        .remove(application, "lookup-admin")
        .then(
          (value) => ({ value }),
          (error) => ({ error })
        );
      const deadline = Date.now() + 5000;
      let waiting = false;
      while (Date.now() < deadline) {
        const { rows: waiters } = await f.pool.query<RowDataPacket>(
          "SELECT COUNT(*) n FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name ='rar_applicants'",
          [f.schemaName]
        );
        if (Number(waiters[0]!.n) > 0) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(waiting).toBe(true);
      await writer.query("COMMIT");
      expect(await pending).toMatchObject({
        error: { status: 409, code: "application_has_interviews" },
      });
      expect(
        await f.database.select().from(s.rarApplicants).where(eq(s.rarApplicants.id, application))
      ).toHaveLength(1);
      const { rows: bookings } = await f.pool.query<RowDataPacket>(
        'SELECT COUNT(*) n FROM interviews WHERE "rarApplicantId"=$1',
        [application]
      );
      expect(Number(bookings[0]!.n)).toBe(1);
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
      await pending;
    }
  }, 15000);

  it.each(["role", "team", "location", "status"] as const)(
    "atomically deletes an unused %s, preserves it on audit failure, and reports missing rows",
    async (group) => {
      const db = f.database,
        store = createAdminStore(db);
      const table =
        group === "role"
          ? s.roles
          : group === "team"
            ? s.teams
            : group === "location"
              ? s.locations
              : s.rarStatuses;
      const target =
        group === "role"
          ? await id(
              db
                .insert(s.roles)
                .values({
                  name: `unused ${group}`,
                  title: "Synthetic",
                  competencyId: base.competency,
                  payBandId: base.band,
                })
                .returning()
            )
          : group === "team"
            ? await id(
                db
                  .insert(s.teams)
                  .values({ name: `unused ${group}` })
                  .returning()
              )
            : group === "location"
              ? await id(
                  db
                    .insert(s.locations)
                    .values({ name: `unused ${group}` })
                    .returning()
                )
              : await id(
                  db
                    .insert(s.rarStatuses)
                    .values({ name: `unused ${group}`, sortOrder: 0 })
                    .returning()
                );
      const remove =
        group === "role"
          ? store.removeRole
          : group === "team"
            ? store.removeTeam
            : group === "location"
              ? store.removeLocation
              : store.removeStatus;
      const before = await db.select().from(table).where(eq(table.id, target)),
        audits = await db.select().from(s.auditEvents);
      await f.pool.query(
        "CREATE OR REPLACE FUNCTION lookup_deletion_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic lookup audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER lookup_deletion_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION lookup_deletion_audit_fail_function()"
      );
      try {
        await expect(remove(target, "lookup-admin")).rejects.toMatchObject({
          cause: { message: "Synthetic lookup audit failure" },
        });
        expect(await db.select().from(table).where(eq(table.id, target))).toEqual(before);
        expect(await db.select().from(s.auditEvents)).toEqual(audits);
      } finally {
        await f.pool.query("DROP TRIGGER lookup_deletion_audit_fail ON audit_events");
      }
      expect(await remove(target, "lookup-admin")).toBe(true);
      expect(await db.select().from(table).where(eq(table.id, target))).toEqual([]);
      expect((await db.select().from(s.auditEvents)).slice(audits.length)).toMatchObject([
        { entityId: target, action: "deleted", changedBy: "lookup-admin" },
      ]);
      expect(await remove(target, "lookup-admin")).toBe(false);
    }
  );

  const usages = [
    "role RAR",
    "role employee",
    "role history",
    "role question",
    "role panel requirement",
    "role exception",
    "role target exception",
    "role mobility",
    "team employee",
    "team history",
    "location RAR",
    "location employee",
    "location room",
    "status RAR",
  ] as const;
  it.each(usages)(
    "refuses deletion of a lookup used by %s without touching its audit or references",
    async (usage) => {
      const db = f.database,
        store = createAdminStore(db);
      const group = usage.split(" ")[0];
      const table =
        group === "role"
          ? s.roles
          : group === "team"
            ? s.teams
            : group === "location"
              ? s.locations
              : s.rarStatuses;
      let target: number;
      if (group === "role")
        target = await id(
          db
            .insert(s.roles)
            .values({
              name: usage,
              title: "Synthetic",
              competencyId: base.competency,
              payBandId: base.band,
            })
            .returning()
        );
      else if (group === "team")
        target = await id(db.insert(s.teams).values({ name: usage }).returning());
      else if (group === "location")
        target = await id(db.insert(s.locations).values({ name: usage }).returning());
      else
        target = await id(
          db.insert(s.rarStatuses).values({ name: usage, sortOrder: 0 }).returning()
        );

      if (usage.endsWith("RAR"))
        await db
          .insert(s.rars)
          .values({
            link: "https://example.test/lookup",
            roleId: group === "role" ? target : base.role,
            locationId: group === "location" ? target : base.location,
            statusId: group === "status" ? target : base.status,
            quantity: 1,
            createdByEmployeeId: base.employee,
          })
          .returning();
      if (usage.endsWith("employee"))
        await db
          .insert(s.employees)
          .values({
            firstName: "Synthetic",
            lastName: usage,
            roleId: group === "role" ? target : null,
            teamId: group === "team" ? target : null,
            locationId: group === "location" ? target : null,
          })
          .returning();
      if (usage === "role history")
        await db
          .insert(s.employeeRoleHistory)
          .values({
            employeeId: base.employee,
            roleId: target,
            startedAt: new Date(),
            endedAt: new Date(),
            createdByEmployeeId: base.employee,
          })
          .returning();
      if (usage === "team history")
        await db
          .insert(s.employeeTeamHistory)
          .values({
            employeeId: base.employee,
            teamId: target,
            startedAt: new Date(),
            endedAt: new Date(),
            createdByEmployeeId: base.employee,
          })
          .returning();
      if (usage === "role question") {
        const question = await id(
          db
            .insert(s.interviewQuestions)
            .values({
              question: "Synthetic question",
              interviewTypeId: base.type,
              employeeId: base.employee,
            })
            .returning()
        );
        await db
          .insert(s.interviewQuestionRoles)
          .values({ roleId: target, questionId: question })
          .returning();
      }
      if (usage === "role panel requirement")
        await db
          .insert(s.interviewPanelRequirements)
          .values({ roleId: target, interviewTypeId: base.type, minCount: 1 })
          .returning();
      if (usage === "role exception")
        await db
          .insert(s.capabilityAssignmentExceptions)
          .values({
            employeeId: base.employee,
            startingRoleId: target,
            startingRoleRevision: 1,
            targetRoleId: base.role,
            requiredCompetencyId: base.competency,
            requiredCompetencyRevision: 1,
            requestedByEmployeeId: base.employee,
            requestedBySnapshot: "lookup-admin",
            requestReason: "Synthetic",
            createdByEmployeeId: base.employee,
          })
          .returning();
      if (usage === "role target exception")
        await db
          .insert(s.capabilityAssignmentExceptions)
          .values({
            employeeId: base.employee,
            startingRoleId: base.role,
            startingRoleRevision: 1,
            targetRoleId: target,
            requiredCompetencyId: base.competency,
            requiredCompetencyRevision: 1,
            requestedByEmployeeId: base.employee,
            requestedBySnapshot: "lookup-admin",
            requestReason: "Synthetic",
            createdByEmployeeId: base.employee,
          })
          .returning();
      if (usage === "role mobility")
        await db
          .insert(s.capabilityMobilityInterests)
          .values({
            employeeId: base.employee,
            roleId: target,
            message: "Synthetic",
            createdByEmployeeId: base.employee,
          })
          .returning();
      if (usage === "location room")
        await db
          .insert(s.locationRooms)
          .values({ locationId: target, name: "Synthetic room" })
          .returning();
      const before = await db.select().from(table).where(eq(table.id, target));
      const audits = await db.select().from(s.auditEvents);
      const remove =
        group === "role"
          ? store.removeRole
          : group === "team"
            ? store.removeTeam
            : group === "location"
              ? store.removeLocation
              : store.removeStatus;
      const persisted = await persistedRows();
      await expect(remove(target, "lookup-admin")).rejects.toMatchObject({
        status: 409,
        code: "lookup_in_use",
      });
      expect(await db.select().from(table).where(eq(table.id, target))).toEqual(before);
      expect(await db.select().from(s.auditEvents)).toEqual(audits);
      expect(await persistedRows()).toEqual(persisted);
    }
  );
});
