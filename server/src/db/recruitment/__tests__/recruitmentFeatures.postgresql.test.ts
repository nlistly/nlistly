import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withOperationalScope } from "../../scope/operationalScope.js";
import { loadOrganisationScope } from "../../organisation/organisation.js";
import { count, eq, getTableName, isTable } from "drizzle-orm";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createDataTransferStore } from "../../transfer/dataTransfer.js";
import { createRequisitionLinkSettingsStore } from "../../settings/requisitionSettings.js";
import { createInterviewCalendarStore } from "../interviewCalendar.js";
import { createApplicantStore } from "../applicants.js";
import { createEmployeeStore } from "../../people/employees.js";
import * as schema from "../../schema.js";
vi.mock("../../index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!url)("recruitment feature acceptance on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let ids: {
    role: number;
    location: number;
    room: number;
    status: number;
    recruiter: number;
    manager: number;
    admin: number;
    panel: number;
    other: number;
  };
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    const db = f.database;
    const insert = async (result: PromiseLike<Array<{ id: number }>>) =>
      Number((await result)[0].id);
    const band = await insert(
      db.insert(schema.payBands).values({ name: "Synthetic band" }).returning()
    );
    const discipline = await insert(
      db.insert(schema.disciplines).values({ name: "Synthetic engineering" }).returning()
    );
    const competency = await insert(
      db
        .insert(schema.competencies)
        .values({ name: "Synthetic engineering I", disciplineId: discipline })
        .returning()
    );
    const role = await insert(
      db
        .insert(schema.roles)
        .values({
          name: "Synthetic engineer",
          title: "Synthetic software engineer",
          payBandId: band,
          competencyId: competency,
        })
        .returning()
    );
    const location = await insert(
      db
        .insert(schema.locations)
        .values({
          name: "Synthetic Adelaide office",
          timeZone: "Australia/Adelaide",
          opensAt: "09:00:00",
          closesAt: "17:00:00",
        })
        .returning()
    );
    const room = await insert(
      db
        .insert(schema.locationRooms)
        .values({ name: "Synthetic room A", locationId: location })
        .returning()
    );
    const status = await insert(
      db
        .insert(schema.rarStatuses)
        .values({ name: "Synthetic planned", stage: "start", sortOrder: 0 })
        .returning()
    );
    if (!(await db.select().from(schema.workflowStates)).length)
      await db
        .insert(schema.workflowStates)
        .values({ name: "New", section: "entry", sortOrder: 0 })
        .returning();
    const admin = await insert(
      db
        .insert(schema.employees)
        .values({
          firstName: "Avery",
          lastName: "Admin",
          namecode: "fixture-admin",
          securityRole: "admin",
          email: "avery@example.test",
        })
        .returning()
    );
    const panel = await insert(
      db
        .insert(schema.employees)
        .values({
          firstName: "Alex",
          lastName: "Panel",
          namecode: "fixture-panel",
          securityRole: "user",
          email: "alex@example.test",
        })
        .returning()
    );
    const other = await insert(
      db
        .insert(schema.employees)
        .values({
          firstName: "Sam",
          lastName: "Unassigned",
          namecode: "fixture-other",
          securityRole: "user",
        })
        .returning()
    );
    const recruiter = await insert(
      db
        .insert(schema.employees)
        .values({
          firstName: "Riley",
          lastName: "Recruiter",
          namecode: "fixture-recruiter",
          securityRole: "recruiter",
          disabled: false,
          orgUnitId: 1,
        })
        .returning()
    );
    const manager = await insert(
      db
        .insert(schema.employees)
        .values({
          firstName: "Morgan",
          lastName: "Manager",
          namecode: "fixture-manager",
          securityRole: "manager",
          disabled: false,
          orgUnitId: 1,
        })
        .returning()
    );
    for (const employeeId of [recruiter, manager])
      await db
        .insert(schema.employeeOrgScopeGrants)
        .values({ employeeId, orgUnitId: 1, includeDescendants: false })
        .returning();
    ids = { role, location, room, status, recruiter, manager, admin, panel, other };
  }, 120000);
  afterAll(async () => f?.cleanup());
  const csv = (req: string) => `Ref,Given,Family\n${req},Taylor,Applicant`;
  const options = () => ({
    ownership: {
      orgUnitId: 1,
      hiringManagerEmployeeId: ids.manager,
      recruiterEmployeeIds: [ids.recruiter],
    },
    mapping: { req: 0, firstName: 1, lastName: 2 },
    defaults: { role: "Synthetic engineer", location: "Synthetic Adelaide office" },
    excludedRows: [],
  });
  async function totals() {
    const output: Record<string, number> = {};
    for (const [name, table] of Object.entries({
      rars: schema.rars,
      profiles: schema.applicantProfiles,
      applications: schema.rarApplicants,
      employees: schema.employees,
      audits: schema.auditEvents,
    }))
      output[name] = (await f.database.select({ n: count() }).from(table))[0]!.n;
    return output;
  }
  it.each(["admin", "manager", "recruiter", "user", null] as const)(
    "denies an administrator assigning their own %s security role without changing the employee or audit",
    async (securityRole) => {
      const db = f.database;
      const before = await db
        .select()
        .from(schema.employees)
        .where(eq(schema.employees.id, ids.admin));
      const audits = await db.select().from(schema.auditEvents);
      try {
        await expect(
          createEmployeeStore(db).setSecurityRole(ids.admin, securityRole, "FIXTURE-ADMIN")
        ).rejects.toMatchObject({ status: 403, code: "employee_edit_denied" });
        expect(
          await db.select().from(schema.employees).where(eq(schema.employees.id, ids.admin))
        ).toEqual(before);
        expect(await db.select().from(schema.auditEvents)).toEqual(audits);
      } finally {
        // Keep a failing regression from locking later fixture checks out.
        await db
          .update(schema.employees)
          .set({ securityRole: "admin" })
          .where(eq(schema.employees.id, ids.admin));
      }
    }
  );
  it("lets an administrator assign and revoke another employee without changing workforce assignments", async () => {
    const db = f.database;
    const store = createEmployeeStore(db);
    const [before] = await db
      .select()
      .from(schema.employees)
      .where(eq(schema.employees.id, ids.other));
    const rolesBefore = await db.select().from(schema.employeeRoleHistory);
    const teamsBefore = await db.select().from(schema.employeeTeamHistory);
    const auditsBefore = await db.select().from(schema.auditEvents);
    try {
      expect(await store.setSecurityRole(ids.other, "recruiter", "fixture-admin")).toMatchObject({
        securityRole: "recruiter",
      });
      expect(await store.setSecurityRole(ids.other, null, "fixture-admin")).toMatchObject({
        securityRole: null,
      });
      const [after] = await db
        .select()
        .from(schema.employees)
        .where(eq(schema.employees.id, ids.other));
      expect(after).toEqual({ ...before, securityRole: null });
      expect(await db.select().from(schema.employeeRoleHistory)).toEqual(rolesBefore);
      expect(await db.select().from(schema.employeeTeamHistory)).toEqual(teamsBefore);
      const auditsAfter = await db.select().from(schema.auditEvents);
      expect(
        auditsAfter.slice(auditsBefore.length).map((audit) => ({
          action: audit.action,
          changedBy: audit.changedBy,
          details: audit.details,
        }))
      ).toEqual([
        {
          action: "security_role_changed",
          changedBy: "fixture-admin",
          details: { before: "user", after: "recruiter" },
        },
        {
          action: "security_role_changed",
          changedBy: "fixture-admin",
          details: { before: "recruiter", after: null },
        },
      ]);
    } finally {
      await db
        .update(schema.employees)
        .set({ securityRole: before!.securityRole })
        .where(eq(schema.employees.id, ids.other));
    }
  });
  it("persists versioned settings, rejects concurrent stale saves and rolls back on audit failure", async () => {
    const store = createRequisitionLinkSettingsStore(f.database);
    await f.pool.query(
      "INSERT INTO general_settings (\"key\", \"value\", version) VALUES ('synthetic.other', jsonb_build_object('enabled', true), 4)"
    );
    const { rows: unrelated } = await f.pool.query(
      "SELECT * FROM general_settings WHERE \"key\" = 'synthetic.other'"
    );
    const before = await store.get();
    const input = {
      ...before,
      rar: "https://rar.example.test/{#RAR}",
      req: "https://req.example.test/?id={#REQ}",
    };
    const race = await Promise.all([
      store.update(input, "fixture-admin"),
      store.update(input, "fixture-admin"),
    ]);
    expect(race.map((result) => result.status).sort()).toEqual(["stale", "updated"]);
    const current = await store.get();
    expect(current).toMatchObject({ rar: input.rar, req: input.req, version: before.version + 1 });
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION recruitment_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER recruitment_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION recruitment_audit_fail_function()"
    );
    try {
      await expect(store.update({ ...current, rar: null }, "fixture-admin")).rejects.toMatchObject({
        cause: { message: "Synthetic audit failure" },
      });
      expect(await store.get()).toEqual(current);
    } finally {
      await f.pool.query("DROP TRIGGER recruitment_audit_fail ON audit_events");
    }
    expect(
      (await f.pool.query("SELECT * FROM general_settings WHERE \"key\" = 'synthetic.other'")).rows
    ).toEqual(unrelated);
    const { rows: stored } = await f.pool.query(
      'SELECT "value", version FROM general_settings WHERE "key" = \'requisition_links\''
    );
    expect(stored).toEqual([
      { value: { rar: input.rar, req: input.req }, version: current.version },
    ]);
  });
  it("validates all selected rows atomically, imports explicit exclusions, and reruns without workforce changes", async () => {
    const store = createDataTransferStore(f.database);
    const before = await totals();
    const text = `${csv("MAPPED-1")}\n,Sam,MissingReference`;
    const invalid = await store.importWorkday(text, "fixture-recruiter", options());
    expect(invalid.status).toBe("invalid");
    expect(await totals()).toEqual(before);
    const selected = { ...options(), excludedRows: [3] };
    const imported = await store.importWorkday(text, "fixture-recruiter", selected);
    expect(imported).toMatchObject({
      status: "imported",
      summary: { newRequisitions: 1, newApplicants: 1 },
    });
    expect(await store.importWorkday(text, "fixture-recruiter", selected)).toMatchObject({
      status: "imported",
      summary: { newRequisitions: 0, newApplicants: 0 },
    });
    expect((await totals()).employees).toBe(before.employees);
  });
  it("serializes simultaneous imports so a requisition and application are created only once", async () => {
    const store = createDataTransferStore(f.database);
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION recruitment_slow_insert_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN PERFORM pg_sleep(0.15); RETURN NEW; END $fixture$; CREATE TRIGGER recruitment_slow_insert BEFORE INSERT ON rars FOR EACH ROW EXECUTE FUNCTION recruitment_slow_insert_function()"
    );
    try {
      const results = await Promise.all([
        store.importWorkday(csv("RACE-1"), "fixture-recruiter", options()),
        store.importWorkday(csv("RACE-1"), "fixture-recruiter", options()),
      ]);
      expect(results.every((result) => result.status === "imported")).toBe(true);
      expect(
        results.reduce(
          (sum, result) =>
            sum + (result.status === "imported" ? result.summary.newRequisitions : 0),
          0
        )
      ).toBe(1);
      expect(
        results.reduce(
          (sum, result) => sum + (result.status === "imported" ? result.summary.newApplicants : 0),
          0
        )
      ).toBe(1);
      expect(
        await f.database.select().from(schema.rars).where(eq(schema.rars.req, "race-1"))
      ).toHaveLength(1);
    } finally {
      await f.pool.query("DROP TRIGGER recruitment_slow_insert ON rars");
    }
  });
  it.each([
    ["LITERAL-1", "LITERAL1"],
    ["招聘-1", "遴選-1"],
  ])(
    "keeps distinct literal references %s and %s separate and idempotent",
    async (first, second) => {
      const store = createDataTransferStore(f.database);
      const text = `${csv(first)}\n${second},Taylor,Applicant`;
      const before = await totals();
      expect(await store.importWorkday(text, "fixture-recruiter", options())).toMatchObject({
        status: "imported",
        summary: { newRequisitions: 2, newApplicants: 2 },
      });
      expect(await store.importWorkday(text, "fixture-recruiter", options())).toMatchObject({
        status: "imported",
        summary: { newRequisitions: 0, newApplicants: 0 },
      });
      const after = await totals();
      expect(after.rars).toBe(before.rars! + 2);
      expect(after.applications).toBe(before.applications! + 2);
      expect(after.employees).toBe(before.employees);
      expect(
        (await f.database.select().from(schema.rars))
          .filter((row) => row.req === first.toLowerCase() || row.req === second.toLowerCase())
          .map((row) => row.req)
          .sort()
      ).toEqual([first.toLowerCase(), second.toLowerCase()].sort());
    }
  );
  it("rechecks current recruitment authority within the import transaction", async () => {
    const before = await totals();
    await expect(
      createDataTransferStore(f.database).importWorkday(csv("DENIED-1"), "fixture-other", options())
    ).rejects.toMatchObject({ status: 403 });
    expect(await totals()).toEqual(before);
  });
  it("rolls back the whole import when audit persistence fails", async () => {
    const before = await totals();
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION recruitment_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER recruitment_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION recruitment_audit_fail_function()"
    );
    try {
      await expect(
        createDataTransferStore(f.database).importWorkday(
          csv("ROLLBACK-1"),
          "fixture-recruiter",
          options()
        )
      ).rejects.toMatchObject({ cause: { message: "Synthetic audit failure" } });
      expect(await totals()).toEqual(before);
    } finally {
      await f.pool.query("DROP TRIGGER recruitment_audit_fail ON audit_events");
    }
  });
  it("reads calendar-only data for schedulers and the assigned panel, never an unrelated user", async () => {
    const db = f.database;
    const [application] = await db.select().from(schema.rarApplicants).limit(1);
    const [type] = await db
      .select()
      .from(schema.interviewTypes)
      .where(eq(schema.interviewTypes.name, "technical"));
    const [created] = await db
      .insert(schema.interviews)
      .values({
        rarApplicantId: application!.id,
        interviewTypeId: type!.id,
        roomId: ids.room,
        durationMinutes: 90,
        scheduledAt: new Date("2026-12-01T22:30:00Z"),
      })
      .returning();
    const id = Number(created.id);
    await db
      .insert(schema.interviewPanelMembers)
      .values({
        interviewId: id,
        employeeId: ids.panel,
        finalSummary: "Private unpublished summary",
      })
      .returning();
    const store = createInterviewCalendarStore(db);
    const booking = await store.get(id, "fixture-panel");
    expect(booking).toMatchObject({
      id,
      durationMinutes: 90,
      scheduledAt: "2026-12-01T22:30:00.000Z",
      panel: [{ email: "alex@example.test" }],
    });
    expect(JSON.stringify(booking)).not.toContain("Private unpublished summary");
    expect(await store.get(id, "fixture-other")).toBeUndefined();
    expect(await store.get(id, "fixture-admin")).toEqual(booking);
    await db
      .update(schema.employees)
      .set({ email: "alex.updated@example.test" })
      .where(eq(schema.employees.id, ids.panel));
    expect(await store.workEmail("fixture-panel")).toEqual({ email: "alex.updated@example.test" });
    expect((await store.get(id, "fixture-panel"))?.panel[0]?.email).toBe(
      "alex.updated@example.test"
    );
    await db
      .update(schema.employees)
      .set({ email: null })
      .where(eq(schema.employees.id, ids.panel));
    expect(await store.workEmail("fixture-panel")).toEqual({ email: null });
  });
  it("excludes unpublished and historical out-of-snapshot ratings from final assessment", async () => {
    const db = f.database;
    await createDataTransferStore(db).importWorkday(
      csv("SCORE-SAFE-1"),
      "fixture-recruiter",
      options()
    );
    const [rar] = await db.select().from(schema.rars).where(eq(schema.rars.req, "score-safe-1"));
    const [application] = await db
      .select()
      .from(schema.rarApplicants)
      .where(eq(schema.rarApplicants.rarId, rar!.id));
    const [type] = await db
      .select()
      .from(schema.interviewTypes)
      .where(eq(schema.interviewTypes.name, "technical"));
    const [booking] = await db
      .insert(schema.interviews)
      .values({
        rarApplicantId: application!.id,
        interviewTypeId: type!.id,
        roomId: ids.room,
        durationMinutes: 60,
        scheduledAt: new Date("2026-12-05T01:00:00Z"),
      })
      .returning();
    const interviewId = Number(booking.id);
    const [member] = await db
      .insert(schema.interviewPanelMembers)
      .values({ interviewId, employeeId: ids.panel, published: false })
      .returning();
    const [adopted] = await db
      .insert(schema.interviewQuestions)
      .values({ question: "Adopted question", interviewTypeId: type!.id, employeeId: ids.admin })
      .returning();
    const [foreign] = await db
      .insert(schema.interviewQuestions)
      .values({
        question: "Unadopted historical question",
        interviewTypeId: type!.id,
        employeeId: ids.admin,
      })
      .returning();
    await db
      .insert(schema.interviewQuestionSnapshot)
      .values({ interviewId, questionId: Number(adopted.id) })
      .returning();
    await db
      .insert(schema.interviewQuestionAnswers)
      .values([
        {
          panelMemberId: Number(member.id),
          questionId: Number(adopted.id),
          notes: "Draft rating",
          rating: 5,
          skipped: false,
        },
        {
          panelMemberId: Number(member.id),
          questionId: Number(foreign.id),
          notes: "Historical malformed rating",
          rating: 0,
          skipped: false,
        },
      ])
      .returning();
    const store = createApplicantStore(db);
    expect(
      (
        await withOperationalScope(await loadOrganisationScope(db, "fixture-manager"), () =>
          store.finalAssessment(rar!.id)
        )
      )[0]?.technicalAverage
    ).toBeNull();
    await db
      .update(schema.interviewPanelMembers)
      .set({ published: true })
      .where(eq(schema.interviewPanelMembers.id, Number(member.id)));
    const result = await withOperationalScope(
      await loadOrganisationScope(db, "fixture-manager"),
      () => store.finalAssessment(rar!.id)
    );
    expect(result[0]?.technicalAverage).toBe(5);
    expect(JSON.stringify(result)).not.toContain("Unadopted historical question");
  });
  it("includes every current table and the new email/revision columns in the backup inventory", async () => {
    const datasets = await createDataTransferStore(f.database).exportAll();
    expect(datasets.map((data) => data.filename).sort()).toEqual(
      Object.values(schema)
        .filter(isTable)
        .map((table) => `${getTableName(table)}.csv`)
        .sort()
    );
    expect(datasets.find((data) => data.filename === "employees.csv")?.columns).toContain("email");
    expect(datasets.find((data) => data.filename === "interviews.csv")?.columns).toContain(
      "calendarRevision"
    );
  });
});
