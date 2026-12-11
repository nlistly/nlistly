import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { GraduateCommand } from "@nlistly/shared";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { createGraduateStore } from "./store.js";
import { createApplicantProfileStore } from "../recruitment/applicantProfiles.js";
import { createRarStore } from "../recruitment/rars.js";
import { loadOrganisationScope } from "../organisation/organisation.js";
import { withOperationalScope } from "../scope/operationalScope.js";
import { createOfferStore } from "../recruitment/offers.js";
import * as s from "../schema.js";

const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("graduate workflow on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  beforeEach(async () => {
    f = await createRecruitmentPostgresFixture(url!);
  }, 120_000);
  afterEach(async () => f?.cleanup());

  it("serializes replacements, rejects stale acknowledgements and assigns by the pinned department", async () => {
    const db = f.database;
    const [other] = await db
      .insert(s.orgUnits)
      .values({ name: "Operations", parentId: 1 })
      .returning();
    const [, , employee, lead] = await db
      .insert(s.employees)
      .values([
        { firstName: "Programme", lastName: "Admin", namecode: "admin", securityRole: "admin" },
        {
          firstName: "Programme",
          lastName: "Coordinator",
          namecode: "coord",
          securityRole: "graduate",
          orgUnitId: other.id,
        },
        { firstName: "Programme", lastName: "Graduate" },
        { firstName: "Programme", lastName: "Lead" },
      ])
      .returning();
    const store = createGraduateStore(db);
    const template = {
      orgUnitId: 1,
      enabled: true,
      name: "Initial",
      steps: [{ title: "First", months: 6 }],
    };
    const create = { kind: "template", template, expectedActive: null } as const;
    const initial = await store.run("admin", create);
    const foreign = await store.run("admin", {
      ...create,
      template: { ...template, orgUnitId: other.id },
    });
    await expect(store.run("admin", create)).rejects.toMatchObject({
      code: "graduate_active_template_changed",
    });
    await expect(
      store.run("admin", { ...create, expectedActive: { id: initial, revision: 2 } })
    ).rejects.toMatchObject({ code: "graduate_active_template_changed" });
    const replace = { ...create, expectedActive: { id: initial, revision: 1 } };
    const results = await Promise.allSettled(
      ["Replacement A", "Replacement B"].map((name) =>
        store.run("admin", { ...replace, template: { ...template, name } })
      )
    );
    const winners = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : []
    );
    expect(winners).toHaveLength(1);
    const [winner] = winners;
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "graduate_active_template_changed" },
    });
    const workspace = await store.workspace("admin");
    expect(
      workspace.templates
        .filter((item) => item.enabled)
        .map((item) => item.id)
        .sort()
    ).toEqual([foreign, winner].sort());
    expect(workspace.templates.find((item) => item.id === initial)).toMatchObject({
      enabled: false,
      revision: 2,
    });
    const reactivate = { kind: "template", id: initial, revision: 2, template } as const;
    await expect(store.run("admin", reactivate)).rejects.toMatchObject({
      code: "graduate_active_template_changed",
    });
    await expect(
      store.run("admin", { ...reactivate, template: { ...template, orgUnitId: other.id } })
    ).rejects.toMatchObject({ code: "graduate_template_department_fixed" });
    await expect(
      store.run("admin", { ...reactivate, expectedActive: { id: winner, revision: 1 } })
    ).resolves.toBe(initial);
    await expect(db.insert(s.graduateTemplates).values(template)).rejects.toMatchObject({
      cause: { code: "23505" },
    });
    await expect(
      db.insert(s.graduateTemplates).values({ ...template, orgUnitId: null })
    ).rejects.toMatchObject({ cause: { code: "23514" } });

    const id = await store.run("coord", { kind: "enrol", employeeId: employee.id });
    await db
      .update(s.employees)
      .set({ orgUnitId: other.id })
      .where(eq(s.employees.id, employee.id));
    const plan = {
      kind: "plan",
      id,
      templateId: initial,
      revision: 3,
      rotations: [
        {
          teamId: null,
          orgUnitId: null,
          leadId: lead.id,
          outsideDepartment: true,
          startsOn: "2028-01-01",
          endsOn: "2028-07-01",
        },
      ],
    } as const;
    for (const [templateId, revision] of [
      [foreign, 1],
      [winner, 1],
      [initial, 2],
    ])
      await expect(
        store.run("coord", {
          ...plan,
          rotations: [...plan.rotations],
          templateId: templateId!,
          revision: revision!,
        })
      ).rejects.toMatchObject({ code: "graduate_template_changed" });
    await expect(store.run("coord", { ...plan, rotations: [...plan.rotations] })).resolves.toBe(id);
    expect((await store.workspace("coord")).graduates.find((row) => row.id === id)).toMatchObject({
      programmeOrgUnitId: 1,
      templateName: "Initial",
    });
  }, 30_000);

  it("preserves accepted offers and induction and recovers from colliding enrolments", async () => {
    const db = f.database;
    const [actor] = await db
      .insert(s.employees)
      .values({
        firstName: "Graduate",
        lastName: "Admin",
        namecode: "grad-admin",
        securityRole: "admin",
      })
      .returning();
    const [band] = await db.insert(s.payBands).values({ name: "Graduate band" }).returning();
    const [discipline] = await db
      .insert(s.disciplines)
      .values({ name: "Graduate discipline" })
      .returning();
    const [competency] = await db
      .insert(s.competencies)
      .values({ name: "Graduate competency", disciplineId: discipline.id })
      .returning();
    const [role] = await db
      .insert(s.roles)
      .values({
        name: "Engineer",
        title: "Engineer",
        payBandId: band.id,
        competencyId: competency.id,
      })
      .returning();
    const [location] = await db.insert(s.locations).values({ name: "Graduate site" }).returning();
    const [status] = await db
      .insert(s.rarStatuses)
      .values({ name: "Graduate status", stage: "in_progress", sortOrder: 1 })
      .returning();
    const [offer] = await db
      .select()
      .from(s.workflowStates)
      .where(eq(s.workflowStates.name, "Offer"));
    const rars = createRarStore(db);
    const scope = await loadOrganisationScope(db, "grad-admin");
    async function application(flagged: boolean, edit = false, profileId?: number) {
      const input = {
        link: "Test RAR",
        req: null,
        why: null,
        notes: null,
        quantity: 1,
        roleId: role.id,
        locationId: location.id,
        statusId: status.id,
        orgUnitId: 1,
        hiringManagerEmployeeId: actor.id,
        recruiterEmployeeIds: [actor.id],
      };
      const rar = (await rars.create(
        { ...input, isGraduate: edit ? !flagged : flagged },
        "grad-admin"
      )) as { id: number; isGraduate: boolean };
      expect(rar.isGraduate).toBe(edit ? !flagged : flagged);
      if (edit)
        expect(
          await rars.update(rar.id, { ...input, isGraduate: flagged }, "grad-admin")
        ).toMatchObject({ isGraduate: flagged });
      expect(await rars.update(rar.id, input, "grad-admin")).toMatchObject({ isGraduate: flagged });
      const rows = await withOperationalScope(scope, () => rars.list());
      expect(rows).toContainEqual(expect.objectContaining({ id: rar.id, isGraduate: flagged }));
      const [profile] =
        profileId === undefined
          ? await db
              .insert(s.applicantProfiles)
              .values({ firstName: actor.firstName, lastName: actor.lastName })
              .returning()
          : [{ id: profileId }];
      const [row] = await db
        .insert(s.rarApplicants)
        .values({ applicantProfileId: profile.id, rarId: rar.id, workflowStateId: offer.id })
        .returning();
      return row;
    }
    const flagged = await application(true, true);
    const ordinary = await application(false, true);
    const failing = await application(true);
    const store = createOfferStore(db);
    const acceptance = {
      kind: "accepted",
      body: "",
      requestId: randomUUID(),
      plannedEmploymentStartDate: "2024-02-29",
    } as const;
    await store.record(flagged.id, acceptance, "grad-admin");
    await store.record(flagged.id, acceptance, "grad-admin");
    await store.record(ordinary.id, { ...acceptance, requestId: randomUUID() }, "grad-admin");
    expect(await db.select().from(s.graduates)).toMatchObject([
      { sourceApplicationId: flagged.id, sourceEmployeeId: null, workforceEmployeeId: null },
    ]);
    expect(await db.select().from(s.inductions)).toHaveLength(2);
    await f.pool.query(`CREATE FUNCTION fail_graduate_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW."entityType" = 'graduate' THEN RAISE EXCEPTION 'synthetic graduate failure'; END IF;
      RETURN NEW; END; $$`);
    await f.pool.query(`CREATE TRIGGER fail_graduate_audit BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION fail_graduate_audit()`);
    await expect(
      store.record(failing.id, { ...acceptance, requestId: randomUUID() }, "grad-admin")
    ).rejects.toMatchObject({ cause: { message: "synthetic graduate failure" } });
    expect(await db.select().from(s.graduates)).toHaveLength(1);
    expect(await db.select().from(s.inductions)).toHaveLength(2);
    expect(
      await db.select().from(s.offerEvents).where(eq(s.offerEvents.rarApplicantId, failing.id))
    ).toEqual([]);
    expect(
      (await db.select().from(s.rarApplicants).where(eq(s.rarApplicants.id, failing.id)))[0]
        ?.workflowStateId
    ).toBe(offer.id);
    await f.pool.query("DROP TRIGGER fail_graduate_audit ON audit_events");
    await f.pool.query("DROP FUNCTION fail_graduate_audit()");

    const [team] = await db.insert(s.teams).values({ name: "Test team", orgUnitId: 1 }).returning();
    const [lead] = await db
      .insert(s.employees)
      .values({ firstName: "Team", lastName: "Lead", teamId: team.id })
      .returning();
    const programme = createGraduateStore(db);
    const source = (await programme.workspace("grad-admin")).graduates[0]!;
    expect(source.inductionCohortName).toBeNull();
    const [intakeCohort] = await db
      .insert(s.inductionCohorts)
      .values({
        name: "Recruitment cohort",
        createdByEmployeeId: actor.id,
        updatedByEmployeeId: actor.id,
      })
      .returning();
    const command = {
      kind: "assign-induction-cohort",
      id: source.id,
      inductionCohortId: intakeCohort.id,
    } as const;
    const [original] = await db
      .select()
      .from(s.inductions)
      .where(eq(s.inductions.sourceApplicationId, flagged.id));
    const checklist = () =>
      db
        .select()
        .from(s.inductionTasks)
        .where(eq(s.inductionTasks.inductionId, original.id))
        .orderBy(s.inductionTasks.id);
    const originalChecklist = await checklist();
    expect(source).toMatchObject({ employeeId: null, inductionCohortAssignment: "available" });
    const { listHomeGraduateEnrolments } = await import("./read.js");
    const homeScope = await loadOrganisationScope(db, "grad-admin");
    const enrolmentNeeds = async () =>
      (await withOperationalScope(homeScope, () => listHomeGraduateEnrolments(db, actor.id))).find(
        (row) => row.graduateId === source.id
      )?.needs;
    expect(await enrolmentNeeds()).toEqual(["employee-link", "programme", "induction"]);
    await expect(programme.run("grad-admin", command)).resolves.toBe(source.id);
    await expect(programme.run("grad-admin", command)).resolves.toBe(source.id);
    expect(
      await db.select().from(s.inductions).where(eq(s.inductions.sourceApplicationId, flagged.id))
    ).toEqual([{ ...original, cohortId: intakeCohort.id, revision: original.revision + 1 }]);
    expect(await checklist()).toEqual(originalChecklist);
    expect(
      await db.select().from(s.auditEvents).where(eq(s.auditEvents.action, "cohort_changed"))
    ).toMatchObject([
      {
        entityType: "induction",
        entityId: original.id,
        changedByEmployeeId: actor.id,
        details: { before: { cohortId: null }, after: { cohortId: intakeCohort.id } },
      },
    ]);
    expect((await programme.workspace("grad-admin")).graduates[0]?.inductionCohortName).toBe(
      "Recruitment cohort"
    );
    expect(source).toMatchObject({
      sourceRarLink: "Test RAR",
      sourceApplicationId: flagged.id,
      programmeOrgUnitId: 1,
    });
    const id = source.id;
    const templateId = await programme.run("grad-admin", {
      kind: "template",
      expectedActive: null,
      template: {
        orgUnitId: 1,
        name: "Programme",
        enabled: true,
        steps: [{ title: "Rotation", months: 6 }],
      },
    });
    await programme.run("grad-admin", {
      kind: "plan",
      id,
      templateId,
      revision: 1,
      rotations: [
        {
          teamId: team.id,
          orgUnitId: 1,
          leadId: lead.id,
          startsOn: "2027-01-01",
          endsOn: "2027-07-01",
        },
      ],
    });
    expect(await enrolmentNeeds()).toEqual(["employee-link"]);
    const rotation = (await programme.workspace("grad-admin")).graduates[0]!.rotations[0]!;
    const start = () => programme.run("grad-admin", { kind: "start", id, rotationId: rotation.id });
    // The profile has the exact same name as the employee, but no stored link.
    await expect(start()).rejects.toMatchObject({ code: "graduate_employee_link_required" });
    const manual = await programme.run("grad-admin", { kind: "enrol", employeeId: actor.id });
    const { teamId, orgUnitId, leadId, startsOn, endsOn } = rotation;
    const planManual = {
      kind: "plan",
      id: manual,
      templateId,
      revision: 1,
      rotations: [{ teamId, orgUnitId, leadId, startsOn, endsOn }],
    } satisfies GraduateCommand;
    await programme.run("grad-admin", planManual);
    await expect(
      createApplicantProfileStore(db).createOrLinkEmployee(
        flagged.applicantProfileId,
        { employeeId: actor.id },
        "grad-admin"
      )
    ).resolves.toMatchObject({ status: "linked" });
    expect(await enrolmentNeeds()).toBeUndefined();
    await expect(start()).rejects.toMatchObject({ code: "graduate_already_enrolled" });
    const withdraw = {
      kind: "withdraw",
      id: manual,
      reason: "Keep the accepted-offer enrolment",
    } as const;
    const before = await programme.workspace("grad-admin");
    const offers = await db.select().from(s.offerEvents);
    const inductions = await db.select().from(s.inductions);
    await programme.run("grad-admin", withdraw);
    const after = await programme.workspace("grad-admin");
    expect(after.graduates.find((row) => row.id === manual)).toMatchObject({
      ...before.graduates.find((row) => row.id === manual),
      withdrawal: { at: expect.any(String), reason: withdraw.reason },
    });
    expect(await db.select().from(s.offerEvents)).toEqual(offers);
    expect(await db.select().from(s.inductions)).toEqual(inductions);
    expect(await db.select().from(s.auditEvents)).toContainEqual(
      expect.objectContaining({
        entityType: "graduate",
        entityId: manual,
        action: "withdrawn",
        changedByEmployeeId: actor.id,
        details: { reason: withdraw.reason },
      })
    );
    await expect(programme.run("grad-admin", withdraw)).rejects.toMatchObject({
      code: "graduate_withdrawn",
    });
    await expect(programme.run("grad-admin", planManual)).rejects.toMatchObject({
      code: "graduate_withdrawn",
    });
    expect(after.graduates.find((row) => row.id === id)).toMatchObject({
      employeeId: actor.id,
    });
    await start();
    await expect(programme.run("grad-admin", { ...withdraw, id })).rejects.toMatchObject({
      code: "graduate_already_started",
    });

    const secondApplication = await application(true, false, flagged.applicantProfileId);
    await store.record(
      secondApplication.id,
      { ...acceptance, requestId: randomUUID() },
      "grad-admin"
    );
    const duplicate = (await programme.workspace("grad-admin")).graduates.find(
      (row) => row.sourceApplicationId === secondApplication.id
    )!;
    expect(duplicate.employeeId).toBe(actor.id);
    await programme.run("grad-admin", { ...planManual, id: duplicate.id });
    const duplicateRotation = (await programme.workspace("grad-admin")).graduates.find(
      (row) => row.id === duplicate.id
    )!.rotations[0]!;
    await expect(
      programme.run("grad-admin", {
        kind: "start",
        id: duplicate.id,
        rotationId: duplicateRotation.id,
      })
    ).rejects.toMatchObject({ code: "graduate_already_enrolled" });
    const duplicateOffer = await db
      .select()
      .from(s.offerEvents)
      .where(eq(s.offerEvents.rarApplicantId, secondApplication.id));
    const duplicateInduction = await db
      .select()
      .from(s.inductions)
      .where(eq(s.inductions.sourceApplicationId, secondApplication.id));
    expect(duplicateOffer).toHaveLength(1);
    expect(duplicateInduction).toHaveLength(1);
    await programme.run("grad-admin", { ...withdraw, id: duplicate.id });
    expect(
      await db
        .select()
        .from(s.offerEvents)
        .where(eq(s.offerEvents.rarApplicantId, secondApplication.id))
    ).toEqual(duplicateOffer);
    expect(
      await db
        .select()
        .from(s.inductions)
        .where(eq(s.inductions.sourceApplicationId, secondApplication.id))
    ).toEqual(duplicateInduction);
    await programme.run("grad-admin", { kind: "complete", id, rotationId: rotation.id });
    expect(
      (await programme.workspace("grad-admin")).graduates.find((row) => row.id === id)?.rotations[0]
    ).toMatchObject({ completedAt: expect.any(String) });
    const [activated] = await db.select().from(s.graduates).where(eq(s.graduates.id, id));
    expect(activated).toMatchObject({ workforceEmployeeId: actor.id });
    const [linkedStarter] = await db
      .insert(s.employees)
      .values({
        firstName: "Linked",
        lastName: "Starter",
      })
      .returning();
    const [linkedProfile] = await db
      .insert(s.applicantProfiles)
      .values({
        firstName: "Applicant",
        lastName: "Starter",
        employeeId: linkedStarter.id,
      })
      .returning();
    const linkedApplication = await application(false, false, linkedProfile.id);
    const legacyApplication = await application(true);
    const cancelledApplication = await application(true);
    const recruitmentGraduates = await db
      .insert(s.graduates)
      .values(
        [legacyApplication, cancelledApplication].map((row) => ({
          sourceApplicationId: row.id,
          programmeOrgUnitId: 1,
          createdByEmployeeId: actor.id,
        }))
      )
      .returning();
    const [linkedRun, cancelledRun] = await db
      .insert(s.inductions)
      .values([
        { sourceApplicationId: linkedApplication.id, orgUnitId: 1, createdByEmployeeId: actor.id },
        {
          sourceApplicationId: cancelledApplication.id,
          orgUnitId: 1,
          createdByEmployeeId: actor.id,
          lifecycle: "cancelled",
          closedAt: new Date(),
          closedByEmployeeId: actor.id,
          closeReason: "Cancelled",
        },
      ])
      .returning();
    const manualLinked = await programme.run("grad-admin", {
      kind: "enrol",
      employeeId: linkedStarter.id,
    });
    const snapshot = await programme.workspace("grad-admin");
    expect(
      snapshot.graduates.find((row) => row.id === manualLinked)?.inductionCohortAssignment
    ).toBe("available");
    await programme.run("grad-admin", { ...command, id: manualLinked });
    expect(await db.select().from(s.inductions).where(eq(s.inductions.id, linkedRun.id))).toEqual([
      { ...linkedRun, cohortId: intakeCohort.id, revision: linkedRun.revision + 1 },
    ]);
    expect(
      await db
        .select()
        .from(s.inductions)
        .where(eq(s.inductions.sourceEmployeeId, linkedStarter.id))
    ).toEqual([]);
    for (const graduate of recruitmentGraduates) {
      expect(
        snapshot.graduates.find((row) => row.id === graduate.id)?.inductionCohortAssignment
      ).toBe("recruitment-unavailable");
      await expect(
        programme.run("grad-admin", { ...command, id: graduate.id })
      ).rejects.toMatchObject({
        code: "graduate_induction_unavailable",
      });
    }
    expect(
      await db.select().from(s.inductions).where(eq(s.inductions.id, cancelledRun.id))
    ).toEqual([cancelledRun]);
    expect(
      await db
        .select()
        .from(s.inductions)
        .where(eq(s.inductions.sourceApplicationId, legacyApplication.id))
    ).toEqual([]);
  });
  it("lets a coordinator enrol an active employee with ordinary induction but no duplicate", async () => {
    const db = f.database;
    const [actor, employee, existing] = await db
      .insert(s.employees)
      .values([
        {
          firstName: "Graduate",
          lastName: "Coordinator",
          namecode: "coord",
          securityRole: "graduate",
        },
        { firstName: "Manual", lastName: "Starter" },
        { firstName: "Already", lastName: "Inducting" },
      ])
      .returning();
    const [cohort] = await db
      .insert(s.inductionCohorts)
      .values({
        name: "Cohort",
        createdByEmployeeId: actor.id,
        updatedByEmployeeId: actor.id,
      })
      .returning();
    await db.insert(s.inductions).values({
      sourceEmployeeId: existing.id,
      orgUnitId: 1,
      cohortId: cohort.id,
      createdByEmployeeId: actor.id,
    });
    const store = createGraduateStore(db);
    const id = await store.run("coord", {
      kind: "enrol",
      employeeId: employee.id,
      inductionCohortId: cohort.id,
    });
    expect(await db.select().from(s.graduates)).toMatchObject([
      { id, sourceEmployeeId: employee.id },
    ]);
    expect(
      await db.select().from(s.inductions).where(eq(s.inductions.sourceEmployeeId, employee.id))
    ).toMatchObject([{ cohortId: cohort.id, activePhase: "pre-induction" }]);
    await expect(
      store.run("coord", { kind: "enrol", employeeId: employee.id })
    ).rejects.toMatchObject({ code: "graduate_already_enrolled" });
    expect((await store.workspace("coord")).graduates).toMatchObject([
      { id, inductionCohortName: "Cohort" },
    ]);
    await expect(
      store.run("coord", { kind: "enrol", employeeId: existing.id, inductionCohortId: cohort.id })
    ).rejects.toMatchObject({ code: "employee_has_open_induction" });
    expect(await db.select().from(s.graduates)).toHaveLength(1);
    await store.run("coord", { kind: "withdraw", id, reason: "Incorrect programme intake" });
    const reenrolled = await store.run("coord", { kind: "enrol", employeeId: employee.id });
    expect(reenrolled).not.toBe(id);
    expect(await db.select().from(s.graduates)).toHaveLength(2);
    expect(
      await db.select().from(s.inductions).where(eq(s.inductions.sourceEmployeeId, employee.id))
    ).toMatchObject([{ cohortId: cohort.id, activePhase: "pre-induction" }]);
  });
  it("assigns manual graduates once, reusing direct open runs and refusing closed or withdrawn records", async () => {
    const db = f.database;
    const [actor, fresh, direct, historic, withdrawn, inactive] = await db
      .insert(s.employees)
      .values([
        {
          firstName: "Graduate",
          lastName: "Coordinator",
          namecode: "coord",
          securityRole: "graduate",
        },
        ...["Fresh", "Direct", "Historic", "Withdrawn", "Inactive"].map((firstName) => ({
          firstName,
          lastName: "Starter",
        })),
      ])
      .returning();
    const [one, two] = await db
      .insert(s.inductionCohorts)
      .values(
        ["First", "Second"].map((name) => ({
          name,
          createdByEmployeeId: actor.id,
          updatedByEmployeeId: actor.id,
        }))
      )
      .returning();
    const store = createGraduateStore(db);
    const [freshId, directId, historicId, withdrawnId, inactiveId] = await Promise.all(
      [fresh, direct, historic, withdrawn, inactive].map((employee) =>
        store.run("coord", { kind: "enrol", employeeId: employee.id })
      )
    );
    await store.run("coord", { kind: "withdraw", id: withdrawnId, reason: "Left" });
    await db.update(s.employees).set({ disabled: true }).where(eq(s.employees.id, inactive.id));
    const [directRun, historicRun] = await db
      .insert(s.inductions)
      .values([
        {
          orgUnitId: 1,
          sourceEmployeeId: direct.id,
          createdByEmployeeId: actor.id,
          plannedEmploymentStartDate: "2027-02-01",
        },
        {
          orgUnitId: 1,
          sourceEmployeeId: historic.id,
          createdByEmployeeId: actor.id,
          lifecycle: "completed",
          closedAt: new Date(),
          closedByEmployeeId: actor.id,
        },
      ])
      .returning();
    const summary = new Map(
      (await store.workspace("coord")).graduates.map((row) => [
        row.id,
        row.inductionCohortAssignment,
      ])
    );
    expect(
      [freshId, directId, historicId, withdrawnId, inactiveId].map((id) => summary.get(id))
    ).toEqual(["available", "available", "closed", "withdrawn", "inactive-employee"]);
    const { listHomeGraduateEnrolments } = await import("./read.js");
    const scope = await loadOrganisationScope(db, "coord");
    const home = () => withOperationalScope(scope, () => listHomeGraduateEnrolments(db, actor.id));
    expect(await listHomeGraduateEnrolments(db, actor.id)).toEqual([]);
    expect(await home()).toEqual(
      [
        { graduateId: freshId, graduateName: "Fresh Starter", needs: ["programme", "induction"] },
        { graduateId: directId, graduateName: "Direct Starter", needs: ["programme", "induction"] },
        { graduateId: historicId, graduateName: "Historic Starter", needs: ["programme"] },
      ].sort((left, right) => left.graduateId - right.graduateId)
    );
    const assign = (id: number, inductionCohortId = one.id) =>
      store.run("coord", { kind: "assign-induction-cohort", id, inductionCohortId });
    await expect(assign(historicId)).rejects.toMatchObject({ code: "graduate_induction_closed" });
    await expect(assign(withdrawnId)).rejects.toMatchObject({ code: "graduate_withdrawn" });
    await expect(assign(inactiveId)).rejects.toMatchObject({
      code: "graduate_induction_inactive_employee",
    });
    await expect(assign(freshId, 4294967295)).rejects.toMatchObject({
      code: "induction_cohort_not_found",
    });
    const competing = await Promise.allSettled([assign(freshId), assign(freshId, two.id)]);
    expect(competing.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(competing.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "graduate_induction_cohort_assigned" },
    });
    const [created] = await db
      .select()
      .from(s.inductions)
      .where(eq(s.inductions.sourceEmployeeId, fresh.id));
    expect(created).toMatchObject({ revision: 1, activePhase: "pre-induction", lifecycle: "open" });
    await expect(assign(freshId, created.cohortId!)).resolves.toBe(freshId);
    await assign(directId);
    expect((await home()).map((row) => row.needs)).toEqual([
      ["programme"],
      ["programme"],
      ["programme"],
    ]);
    await expect(assign(directId, two.id)).rejects.toMatchObject({
      code: "graduate_induction_cohort_assigned",
    });
    expect(await db.select().from(s.inductions).orderBy(s.inductions.id)).toEqual([
      { ...directRun, cohortId: one.id, revision: directRun.revision + 1 },
      historicRun,
      created,
    ]);
    // A later induction-only cancellation must not make a replay create a second starter.
    await db
      .update(s.inductions)
      .set({
        lifecycle: "cancelled",
        closedAt: new Date(),
        closedByEmployeeId: actor.id,
        closeReason: "Cancelled",
      })
      .where(eq(s.inductions.id, created.id));
    expect(
      (await store.workspace("coord")).graduates.find((row) => row.id === freshId)
        ?.inductionCohortAssignment
    ).toBe("previously-assigned");
    await expect(assign(freshId, created.cohortId!)).rejects.toMatchObject({
      code: "graduate_induction_cohort_previously_assigned",
    });
    expect((await home()).find((row) => row.graduateId === freshId)?.needs).toEqual(["programme"]);
    await db.update(s.employees).set({ securityRole: "user" }).where(eq(s.employees.id, actor.id));
    expect(await home()).toEqual([]);
    expect(await db.select().from(s.inductions)).toHaveLength(3);
  });

  it("allows different teams in the same department but rejects using the same team twice", async () => {
    const db = f.database;
    const [first, second] = await db
      .insert(s.teams)
      .values([
        { name: "Design", orgUnitId: 1 },
        { name: "Delivery", orgUnitId: 1 },
      ])
      .returning();
    const [employee, lead1, lead2] = await db
      .insert(s.employees)
      .values([
        { firstName: "Graduate", lastName: "Admin", namecode: "grad-admin", securityRole: "admin" },
        { firstName: "Design", lastName: "Lead", teamId: first.id },
        { firstName: "Delivery", lastName: "Lead", teamId: second.id },
      ])
      .returning();
    const store = createGraduateStore(db);
    const id = await store.run("grad-admin", { kind: "enrol", employeeId: employee.id });
    const templateId = await store.run("grad-admin", {
      kind: "template",
      expectedActive: null,
      template: {
        orgUnitId: 1,
        name: "Same-department programme",
        enabled: true,
        steps: [
          { title: "Design", months: 6 },
          { title: "Delivery", months: 6 },
        ],
      },
    });
    const plan = { kind: "plan", id, templateId, revision: 1 } as const;
    const initial = {
      teamId: first.id,
      orgUnitId: 1,
      leadId: lead1.id,
      startsOn: "2027-01-01",
      endsOn: "2027-07-01",
    };
    const following = { ...initial, startsOn: "2027-07-01", endsOn: "2028-01-01" };
    await expect(
      store.run("grad-admin", { ...plan, rotations: [initial, following] })
    ).rejects.toMatchObject({ code: "graduate_duplicate_placement" });
    await store.run("grad-admin", {
      ...plan,
      rotations: [initial, { ...following, teamId: second.id, leadId: lead2.id }],
    });
    expect((await store.workspace("grad-admin")).graduates[0]?.rotations).toMatchObject([
      { teamId: first.id, orgUnitId: 1 },
      { teamId: second.id, orgUnitId: 1 },
    ]);
  });
  it("pins ordered template defaults and validates placement, overlap, activation and final placement", async () => {
    const db = f.database;
    const [second, permanent] = await db
      .insert(s.orgUnits)
      .values([{ name: "Second" }, { name: "Permanent" }])
      .returning();
    const [team1, team2, final] = await db
      .insert(s.teams)
      .values([
        { name: "First", orgUnitId: 1 },
        { name: "Second", orgUnitId: second.id },
        { name: "Permanent", orgUnitId: permanent.id },
      ])
      .returning();
    const [employee, lead1, lead2, manager] = await db
      .insert(s.employees)
      .values([
        {
          firstName: "Graduate",
          lastName: "Engineer",
          namecode: "graduate-person",
          securityRole: "user",
        },
        {
          firstName: "Lead",
          lastName: "One",
          namecode: "lead-one",
          securityRole: "user",
          teamId: team1.id,
        },
        {
          firstName: "Lead",
          lastName: "Two",
          namecode: "lead-two",
          securityRole: "user",
          teamId: team2.id,
          orgUnitId: second.id,
        },
        {
          firstName: "Permanent",
          lastName: "Manager",
          namecode: "manager",
          securityRole: "manager",
        },
        { firstName: "Programme", lastName: "Admin", namecode: "admin", securityRole: "admin" },
        { firstName: "Programme", lastName: "Coord", namecode: "coord", securityRole: "graduate" },
      ])
      .returning();
    const store = createGraduateStore(db);
    const template = {
      orgUnitId: 1,
      name: "Engineering",
      enabled: true,
      steps: [
        { title: "First", months: 6 },
        { title: "Second", months: 12 },
      ],
    };
    await expect(
      store.run("coord", { kind: "template", template, expectedActive: null })
    ).rejects.toMatchObject({
      status: 403,
    });
    const templateId = await store.run("admin", {
      kind: "template",
      template,
      expectedActive: null,
    });
    const id = await store.run("coord", { kind: "enrol", employeeId: employee.id });
    const rotations = [
      {
        teamId: team1.id,
        orgUnitId: 1,
        leadId: lead1.id,
        startsOn: "2027-01-01",
        endsOn: "2027-07-01",
      },
      {
        teamId: team2.id,
        orgUnitId: second.id,
        leadId: lead2.id,
        startsOn: "2027-07-01",
        endsOn: "2028-07-01",
      },
    ];
    const plan = { kind: "plan", id, templateId, revision: 1, rotations } as const;
    await expect(
      store.run("coord", {
        ...plan,
        rotations: [rotations[0]!, { ...rotations[1]!, startsOn: "2027-06-01" }],
      })
    ).rejects.toMatchObject({ code: "graduate_overlapping_rotations" });
    await expect(
      store.run("coord", {
        ...plan,
        rotations: [rotations[0]!, { ...rotations[1]!, leadId: manager.id }],
      })
    ).rejects.toMatchObject({ code: "graduate_invalid_lead" });
    await store.run("coord", plan);
    await store.run("admin", {
      kind: "template",
      id: templateId,
      revision: 1,
      template: { ...template, steps: [{ title: "Changed", months: 3 }] },
    });
    const [first, secondRotation] = await db
      .select()
      .from(s.graduateRotations)
      .orderBy(s.graduateRotations.position);
    expect(first).toMatchObject({ title: "First", months: 6 });
    expect(secondRotation).toMatchObject({ title: "Second", months: 12 });
    const reschedule = {
      kind: "reschedule",
      id,
      rotationId: secondRotation.id,
      expected: rotations[1]!,
      rotation: { ...rotations[1]!, endsOn: "2028-08-01" },
    } as const;
    await store.run("coord", reschedule);
    expect(
      (
        await db
          .select()
          .from(s.graduateRotations)
          .where(eq(s.graduateRotations.id, secondRotation.id))
      )[0]
    ).toMatchObject({ endsOn: "2028-08-01", months: 12, title: "Second" });
    const placement = { teamId: final.id, orgUnitId: permanent.id, leadId: manager.id };
    const place = () => store.run("coord", { kind: "place", id, placement });
    const start = (rotationId: number) => store.run("coord", { kind: "start", id, rotationId });
    const complete = (rotationId: number) =>
      store.run("coord", { kind: "complete", id, rotationId });
    await expect(place()).rejects.toMatchObject({ code: "graduate_placement_not_ready" });
    await expect(start(secondRotation.id)).rejects.toMatchObject({
      code: "graduate_rotation_not_next",
    });
    await expect(complete(first.id)).rejects.toMatchObject({
      code: "graduate_rotation_not_active",
    });
    await db
      .update(s.employees)
      .set({ lineManagerId: employee.id })
      .where(eq(s.employees.id, lead1.id));
    await expect(start(first.id)).rejects.toMatchObject({ code: "reporting_cycle" });
    await db.update(s.employees).set({ lineManagerId: null }).where(eq(s.employees.id, lead1.id));
    await start(first.id);
    await expect(start(secondRotation.id)).rejects.toMatchObject({
      code: "graduate_rotation_not_next",
    });
    await db.update(s.employees).set({ securityRole: null }).where(eq(s.employees.id, lead1.id));
    await complete(first.id);
    expect(await db.select().from(s.graduateReviews)).toEqual([]);
    expect(await db.select().from(s.auditEvents)).toContainEqual(
      expect.objectContaining({
        entityType: "graduate",
        entityId: id,
        action: "rotation_completed",
        details: { rotationId: first.id },
      })
    );
    await start(secondRotation.id);
    expect(
      (await db.select().from(s.employees).where(eq(s.employees.id, employee.id)))[0]
    ).toMatchObject({ teamId: team2.id, orgUnitId: second.id, lineManagerId: lead2.id });
    await complete(secondRotation.id);
    await expect(store.run("coord", reschedule)).rejects.toMatchObject({
      code: "graduate_rotation_not_planned",
    });
    await place();
    expect(
      (await db.select().from(s.employees).where(eq(s.employees.id, employee.id)))[0]
    ).toMatchObject({ teamId: final.id, orgUnitId: permanent.id, lineManagerId: manager.id });
    expect(
      (await store.workspace("coord")).graduates.find((row) => row.id === id)?.programmeOrgUnitId
    ).toBe(1);
    expect(
      await db
        .select()
        .from(s.employeeTeamHistory)
        .where(eq(s.employeeTeamHistory.employeeId, employee.id))
    ).toHaveLength(3);
    await expect(place()).rejects.toMatchObject({ code: "graduate_already_placed" });
    await expect(
      store.run("coord", { kind: "withdraw", id, reason: "Too late" })
    ).rejects.toMatchObject({ code: "graduate_already_placed" });
  });
});

describe.skipIf(!url)("deferred placement on owned PostgreSQL", () => {
  it("uses the local day behind an active rotation, then starts outside without moving teams", async () => {
    const f = await createRecruitmentPostgresFixture(url!);
    try {
      const db = f.database;
      const [team] = await db
        .insert(s.teams)
        .values({ name: "Home team", orgUnitId: 1 })
        .returning();
      const [other] = await db
        .insert(s.teams)
        .values({ name: "Same department", orgUnitId: 1 })
        .returning();
      const [admin, coord, grad, internal, outside, boss] = await db
        .insert(s.employees)
        .values([
          { firstName: "Admin", lastName: "Example", namecode: "admin", securityRole: "admin" },
          {
            firstName: "Coordinator",
            lastName: "Example",
            namecode: "coord",
            securityRole: "graduate",
          },
          { firstName: "Graduate", lastName: "Example", namecode: "grad", securityRole: "user" },
          {
            firstName: "Internal",
            lastName: "Lead",
            namecode: "int",
            teamId: team.id,
            securityRole: "user",
          },
          {
            firstName: "Outside",
            lastName: "Lead",
            namecode: "out",
            teamId: other.id,
            securityRole: "user",
          },
          { firstName: "Boss", lastName: "Example", namecode: "boss", securityRole: "manager" },
        ])
        .returning();
      await db
        .update(s.organisationControl)
        .set({ timeZone: "Australia/Adelaide" })
        .where(eq(s.organisationControl.id, 1));
      const store = createGraduateStore(db);
      const id = await store.run("coord", { kind: "enrol", employeeId: grad!.id });
      const templateId = await store.run(
        "admin",
        {
          kind: "template",
          expectedActive: null,
          template: {
            orgUnitId: 1,
            name: "Three rotations",
            enabled: true,
            steps: [
              { title: "First", months: 1 },
              { title: "Second", months: 1 },
              { title: "Third", months: 1 },
            ],
          },
        },
        admin!.id
      );
      const missing = { teamId: null, orgUnitId: null, leadId: null };
      const later = { ...missing, startsOn: "2028-04-20", endsOn: "2028-05-20" };
      await store.run("coord", {
        kind: "plan",
        id,
        templateId,
        revision: 1,
        rotations: [
          {
            teamId: team.id,
            orgUnitId: 1,
            leadId: internal!.id,
            startsOn: "2028-03-20",
            endsOn: later.startsOn,
          },
          later,
          { ...missing, startsOn: later.endsOn, endsOn: "2028-06-20" },
        ],
      });
      const [first, second, third] = (await store.workspace("coord")).graduates[0]!.rotations;
      expect(first).toMatchObject({ leadName: "Internal Lead", leadNamecode: "int" });
      expect(second).toMatchObject(later);
      await store.run("coord", { kind: "start", id, rotationId: first!.id });

      const threshold = new Date("2028-03-29T13:30:00.000Z"); // 30 March 00:00 ACDT
      const { listHomeGraduatePlacementReminders, readGraduateWorkspace } =
        await import("./read.js");
      const scope = await loadOrganisationScope(db, "coord");
      const home = (now: Date) =>
        withOperationalScope(scope, () => listHomeGraduatePlacementReminders(db, coord!.id, now));
      const upcoming = (now: Date) =>
        withOperationalScope(scope, () =>
          listHomeGraduatePlacementReminders(db, coord!.id, now, "upcoming")
        );
      expect(await home(new Date(+threshold - 1))).toEqual([]);
      expect(await home(threshold)).toEqual([
        {
          graduateId: id,
          graduateName: "Graduate Example",
          rotationId: second!.id,
          title: "Second",
          startsOn: later.startsOn,
        },
      ]);
      expect(await upcoming(threshold)).toEqual([]);
      await db.transaction(async (tx) => {
        expect(
          (await readGraduateWorkspace(tx, scope, threshold)).graduates[0]!.placementDueRotationId
        ).toBe(second!.id);
      });
      const overdue = new Date("2028-06-01T00:00:00Z");
      expect((await home(overdue)).map((row) => row.rotationId)).toEqual([second!.id]);
      const bossScope = await loadOrganisationScope(db, "boss");
      expect(
        await withOperationalScope(bossScope, () =>
          listHomeGraduatePlacementReminders(db, boss!.id, overdue)
        )
      ).toEqual([]);
      await store.run("coord", { kind: "complete", id, rotationId: first!.id });
      await expect(
        store.run("coord", { kind: "start", id, rotationId: second!.id })
      ).rejects.toMatchObject({ code: "graduate_placement_required" });
      const reschedule = {
        kind: "reschedule",
        id,
        rotationId: second!.id,
        expected: later,
      } as const;
      await expect(
        store.run("coord", {
          ...reschedule,
          rotation: { ...later, teamId: team.id, orgUnitId: 1, leadId: internal!.id },
        })
      ).rejects.toMatchObject({ code: "graduate_duplicate_placement" });
      await expect(
        store.run("coord", { ...reschedule, rotation: { ...later, startsOn: "2028-04-19" } })
      ).rejects.toMatchObject({ code: "graduate_overlapping_rotations" });
      await expect(
        store.run("coord", {
          ...reschedule,
          rotation: { ...later, outsideDepartment: true, leadId: grad!.id },
        })
      ).rejects.toMatchObject({ code: "graduate_invalid_lead" });
      await store.run("coord", {
        ...reschedule,
        rotation: { ...later, outsideDepartment: true, leadId: outside!.id },
      });
      expect(await home(overdue)).toEqual([]); // The assigned, still-unstarted second rotation hides the third.
      expect(await upcoming(new Date(+threshold - 1))).toEqual([]);
      expect((await upcoming(threshold)).map((row) => row.rotationId)).toEqual([second!.id]);
      expect(await upcoming(overdue)).toEqual([]);
      await db
        .update(s.employees)
        .set({ lineManagerId: grad!.id })
        .where(eq(s.employees.id, outside!.id));
      await expect(
        store.run("coord", { kind: "start", id, rotationId: second!.id })
      ).rejects.toMatchObject({ code: "reporting_cycle" });
      await db
        .update(s.employees)
        .set({ lineManagerId: null })
        .where(eq(s.employees.id, outside!.id));
      await store.run("coord", { kind: "start", id, rotationId: second!.id });
      expect(await upcoming(threshold)).toEqual([]);
      expect(
        (await db.select().from(s.employees).where(eq(s.employees.id, grad!.id)))[0]
      ).toMatchObject({
        teamId: team.id,
        orgUnitId: 1,
        lineManagerId: outside!.id,
      });
      expect((await home(overdue)).map((row) => row.rotationId)).toEqual([third!.id]);
      await store.run("coord", { kind: "complete", id, rotationId: second!.id });
      expect(
        await db
          .select()
          .from(s.graduateReviews)
          .where(eq(s.graduateReviews.rotationId, second!.id))
      ).toEqual([]);
      const thirdDates = { ...missing, startsOn: later.endsOn, endsOn: "2028-06-20" };
      await store.run("coord", {
        kind: "reschedule",
        id,
        rotationId: third!.id,
        expected: thirdDates,
        rotation: { ...thirdDates, teamId: other.id, orgUnitId: 1, leadId: outside!.id },
      });
      expect(await home(overdue)).toEqual([]);
    } finally {
      await f.cleanup();
    }
  }, 120_000);
});
