import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadOrganisationScope } from "../../organisation/organisation.js";
import { withOperationalScope } from "../../scope/operationalScope.js";
import { asc, eq } from "drizzle-orm";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createApplicantStore } from "../applicants.js";
import * as s from "../../schema.js";
vi.mock("../../index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!url)("workflow transactional assurance on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let ids: {
    rar: number;
    valid: number;
    second: number;
    foreign: number;
    start: number;
    next: number;
  };
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    const db = f.database;
    const id = async (query: PromiseLike<Array<{ id: number }>>) => Number((await query)[0].id);
    const actor = await id(
      db
        .insert(s.employees)
        .values({
          firstName: "Synthetic",
          lastName: "Recruiter",
          namecode: "synthetic",
          securityRole: "recruiter",
          disabled: false,
          orgUnitId: 1,
        })
        .returning()
    );
    await db
      .insert(s.employeeOrgScopeGrants)
      .values({ employeeId: actor, orgUnitId: 1, includeDescendants: false })
      .returning();
    const discipline = await id(
      db.insert(s.disciplines).values({ name: "Synthetic workflow discipline" }).returning()
    );
    const competency = await id(
      db
        .insert(s.competencies)
        .values({ name: "Synthetic workflow competency", disciplineId: discipline })
        .returning()
    );
    const band = await id(
      db.insert(s.payBands).values({ name: "Synthetic workflow band" }).returning()
    );
    const role = await id(
      db
        .insert(s.roles)
        .values({
          name: "Synthetic workflow role",
          title: "Synthetic",
          competencyId: competency,
          payBandId: band,
        })
        .returning()
    );
    const location = await id(
      db.insert(s.locations).values({ name: "Synthetic workflow location" }).returning()
    );
    const status = await id(
      db
        .insert(s.rarStatuses)
        .values({ name: "Synthetic workflow status", sortOrder: 1 })
        .returning()
    );
    const rar = await id(
      db
        .insert(s.rars)
        .values({
          roleId: role,
          locationId: location,
          statusId: status,
          link: "https://example.test/1",
          quantity: 1,
          createdByEmployeeId: actor,
        })
        .returning()
    );
    const other = await id(
      db
        .insert(s.rars)
        .values({
          roleId: role,
          locationId: location,
          statusId: status,
          link: "https://example.test/2",
          quantity: 1,
          createdByEmployeeId: actor,
        })
        .returning()
    );
    const states = await db
      .select()
      .from(s.workflowStates)
      .orderBy(asc(s.workflowStates.sortOrder));
    const add = async (rarId: number, lastName: string) => {
      const profile = await id(
        db.insert(s.applicantProfiles).values({ firstName: "Synthetic", lastName }).returning()
      );
      return id(
        db
          .insert(s.rarApplicants)
          .values({ rarId, applicantProfileId: profile, workflowStateId: states[0]!.id })
          .returning()
      );
    };
    ids = {
      rar,
      valid: await add(rar, "One"),
      second: await add(rar, "Two"),
      foreign: await add(other, "Other"),
      start: states[0]!.id,
      next: states[1]!.id,
    };
  }, 120000);
  afterAll(async () => f?.cleanup());
  beforeEach(async () => {
    for (const id of [ids.valid, ids.second, ids.foreign])
      await f.database
        .update(s.rarApplicants)
        .set({ workflowStateId: ids.start })
        .where(eq(s.rarApplicants.id, id));
  });
  const snapshot = async () => ({
    rows: await f.database.select().from(s.rarApplicants).orderBy(asc(s.rarApplicants.id)),
    audits: await f.database.select().from(s.auditEvents).orderBy(asc(s.auditEvents.id)),
  });

  it("rejects an unknown workflow state without hiding the application or writing an audit", async () => {
    const store = createApplicantStore(f.database),
      before = await snapshot();
    await expect(
      store.changeWorkflowState(ids.valid, 2147483647, "synthetic")
    ).rejects.toMatchObject({ status: 400, code: "workflow_state_not_found" });
    expect(await snapshot()).toEqual(before);
    expect(
      await withOperationalScope(await loadOrganisationScope(f.database, "synthetic"), () =>
        store.get(ids.valid)
      )
    ).toMatchObject({ id: ids.valid, workflowStateId: ids.start });
  });

  it("rejects a bulk unknown state, missing members and a missing RAR without any write", async () => {
    const store = createApplicantStore(f.database),
      before = await snapshot();
    await expect(
      store.changeWorkflowStateBulk(ids.rar, [ids.valid, ids.second], 2147483647, "synthetic")
    ).rejects.toMatchObject({ status: 400, code: "workflow_state_not_found" });
    expect(
      await store.changeWorkflowStateBulk(ids.rar, [ids.valid, 2147483647], ids.next, "synthetic")
    ).toEqual({ changed: [], notOnRar: [2147483647] });
    expect(
      await store.changeWorkflowStateBulk(2147483647, [ids.valid], ids.next, "synthetic")
    ).toBeUndefined();
    expect(await store.changeWorkflowState(2147483647, ids.next, "synthetic")).toBeUndefined();
    expect(await snapshot()).toEqual(before);
  });

  it("rolls back a single move when its audit fails", async () => {
    const before = await snapshot();
    await f.pool.query(
      "CREATE OR REPLACE FUNCTION workflow_single_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic workflow audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER workflow_single_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION workflow_single_audit_fail_function()"
    );
    try {
      await expect(
        createApplicantStore(f.database).changeWorkflowState(ids.valid, ids.next, "synthetic")
      ).rejects.toMatchObject({ cause: { message: "Synthetic workflow audit failure" } });
      expect(await snapshot()).toEqual(before);
    } finally {
      await f.pool.query("DROP TRIGGER workflow_single_audit_fail ON audit_events");
    }
  });

  it("rolls back every bulk row and audit if a later audit fails", async () => {
    const before = await snapshot();
    await f.pool.query(
      `CREATE OR REPLACE FUNCTION workflow_later_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.action='workflow_state_changed' AND NEW."entityId"=${ids.second} THEN RAISE EXCEPTION USING MESSAGE='Synthetic later workflow audit failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER workflow_later_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION workflow_later_audit_fail_function()`
    );
    try {
      await expect(
        createApplicantStore(f.database).changeWorkflowStateBulk(
          ids.rar,
          [ids.valid, ids.second],
          ids.next,
          "synthetic"
        )
      ).rejects.toMatchObject({ cause: { message: "Synthetic later workflow audit failure" } });
      expect(await snapshot()).toEqual(before);
    } finally {
      await f.pool.query("DROP TRIGGER workflow_later_audit_fail ON audit_events");
    }
  });

  it("rejects the entire bulk request before any write when one member belongs to another RAR", async () => {
    const before = await snapshot();
    expect(
      await createApplicantStore(f.database).changeWorkflowStateBulk(
        ids.rar,
        [ids.valid, ids.foreign],
        ids.next,
        "synthetic"
      )
    ).toEqual({ changed: [], notOnRar: [ids.foreign] });
    expect(await snapshot()).toEqual(before);
  });

  it("commits every valid bulk row and one audit per distinct application", async () => {
    const store = createApplicantStore(f.database),
      before = await snapshot();
    expect(
      await store.changeWorkflowStateBulk(
        ids.rar,
        [ids.second, ids.valid, ids.second],
        ids.next,
        "synthetic"
      )
    ).toEqual({ changed: [ids.second, ids.valid], notOnRar: [] });
    const after = await snapshot();
    expect(
      after.rows.filter((row) => row.rarId === ids.rar).map((row) => row.workflowStateId)
    ).toEqual([ids.next, ids.next]);
    expect(after.rows.find((row) => row.id === ids.foreign)?.workflowStateId).toBe(ids.start);
    expect(
      after.audits
        .slice(before.audits.length)
        .map((row) => ({ id: row.entityId, action: row.action, details: row.details }))
    ).toEqual(
      [ids.second, ids.valid].map((id) => ({
        id,
        action: "workflow_state_changed",
        details: { before: { workflowState: "New" }, after: { workflowState: "Screened" } },
      }))
    );
  });
});
