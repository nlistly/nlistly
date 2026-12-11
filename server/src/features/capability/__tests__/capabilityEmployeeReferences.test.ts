import { afterEach, describe, expect, it, vi } from "vitest";
import type { QueryResultRow as RowDataPacket } from "pg";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";

vi.mock("../../../db/index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("capability employee-reference persistence", () => {
  let fixture: Awaited<ReturnType<typeof createReviewFixture>> | undefined;
  afterEach(async () => fixture?.cleanup());

  it("stores numeric authors and decision actors across every capability writer while retaining audit snapshots", async () => {
    const f = (fixture = await createReviewFixture(url!, {
      peopleEditorScope: true,
      prepareLeadDraft: true,
    }));
    const framework = await f.target();
    const review = await f.reviewerSubmitted(2, framework.competencyId);
    await f.pool.query("UPDATE employees SET namecode='renamed-lead' WHERE id=3");
    const lead = await f.agent("renamed-lead");
    const approved = (
      await lead
        .post(`/api/capability/reviews/${review.id}/decision`)
        .send({
          decision: "approve",
          reason: "Numeric actor regression",
          makePrimary: true,
          version: review.version,
        })
        .expect(200)
    ).body;
    expect(approved.award).toMatchObject({ awardedByEmployeeId: 3 });
    expect(approved.award).not.toHaveProperty("awardedBy");
    const subject = await f.agent("subject");
    const target = (
      await subject
        .post("/api/capability/targets")
        .send({ competencyId: framework.competencyId, targetDate: null })
        .expect(201)
    ).body;
    await subject
      .post("/api/capability/actions")
      .send({
        careerTargetId: target.id,
        criterionId: null,
        reviewId: null,
        title: "Numeric provenance",
        description: "Private practice",
        dueDate: null,
      })
      .expect(201);
    await f.pool.query("INSERT INTO pay_bands (id,name) VALUES (10,'Synthetic band')");
    await f.pool.query(
      "INSERT INTO roles (id,name,title,\"competencyId\",\"payBandId\") VALUES (20,'Synthetic role','Synthetic role',$1,10)",
      [framework.competencyId]
    );
    await subject
      .post("/api/capability/mobility/interests")
      .send({ roleId: 20, message: "Private interest" })
      .expect(201);
    await f.appointments.replaceMobilityCoordinators(
      [{ employeeId: 2, departmentIds: [1] }],
      "admin"
    );
    const manager = await f.agent("manager");
    const exception = (
      await manager
        .post("/api/capability/assignment-exceptions")
        .send({ employeeId: 5, targetRoleId: 20, reason: "Explicit bound exception" })
        .expect(201)
    ).body;
    expect(exception).toMatchObject({
      requestedByEmployeeId: 6,
      requestedByName: "Synthetic Manager",
    });
    const decision = (
      await lead
        .post(`/api/capability/assignment-exceptions/${exception.id}/decision`)
        .send({
          decision: "approve",
          reason: "Explicit numeric decider",
          version: exception.version,
        })
        .expect(200)
    ).body;
    expect(decision).toMatchObject({ decidedByEmployeeId: 3, decidedByName: "Synthetic Lead" });
    await manager
      .patch("/api/employees/5")
      .send({
        firstName: "Synthetic",
        lastName: "Replacement",
        namecode: "replacement",
        orgUnitId: 1,
        teamId: null,
        roleId: 20,
        locationId: null,
      })
      .expect(200);
    expect(
      (await f.pool.query("SELECT name FROM interview_types WHERE name='technical'")).rows
    ).toEqual([{ name: "technical" }]);
    const question = (
      await manager
        .post("/api/admin/questions")
        .send({
          orgUnitId: 1,
          question: "Numeric question author",
          interviewType: "technical",
          expectedAnswer: null,
          appliesToAllRoles: true,
          roleIds: [],
          weight: 1,
        })
        .expect(201)
    ).body;
    await lead
      .post(`/api/capability/awards/${approved.award.id}/revoke`)
      .send({
        reason: "Retain original award actor",
        replacementAwardId: null,
        version: approved.award.version,
      })
      .expect(200);

    const rows = async (sql: string) => (await f.pool.query<RowDataPacket>(sql)).rows;
    expect(
      await rows('SELECT "employeeId","createdByEmployeeId" FROM employee_role_history')
    ).toEqual([{ employeeId: 5, createdByEmployeeId: 6 }]);
    expect(
      await rows(`SELECT "employeeId" FROM interview_questions WHERE id=${Number(question.id)}`)
    ).toEqual([{ employeeId: 6 }]);
    expect(
      await rows(
        'SELECT "createdByEmployeeId","publishedByEmployeeId" FROM capability_scale_versions'
      )
    ).toEqual([{ createdByEmployeeId: 4, publishedByEmployeeId: 4 }]);
    expect(await rows('SELECT "createdByEmployeeId" FROM capability_criteria')).toEqual([
      { createdByEmployeeId: 3 },
    ]);
    expect(
      await rows(
        'SELECT "createdByEmployeeId","publishedByEmployeeId" FROM competency_framework_versions'
      )
    ).toEqual([{ createdByEmployeeId: 3, publishedByEmployeeId: 3 }]);
    expect(
      await rows('SELECT "createdByEmployeeId","decidedByEmployeeId" FROM competency_reviews')
    ).toEqual([{ createdByEmployeeId: 1, decidedByEmployeeId: 3 }]);
    expect(
      await rows(
        'SELECT "authorEmployeeId","createdByEmployeeId" FROM competency_assessments ORDER BY phase'
      )
    ).toEqual(
      expect.arrayContaining([
        { authorEmployeeId: 1, createdByEmployeeId: 1 },
        { authorEmployeeId: 2, createdByEmployeeId: 2 },
      ])
    );
    expect(
      await rows(
        'SELECT "createdByEmployeeId","awardedByEmployeeId","revokedByEmployeeId" FROM employee_competency_awards'
      )
    ).toEqual([{ createdByEmployeeId: 3, awardedByEmployeeId: 3, revokedByEmployeeId: 3 }]);
    for (const table of [
      "capability_career_targets",
      "capability_development_actions",
      "capability_mobility_interests",
    ]) {
      expect(await rows(`SELECT "createdByEmployeeId" FROM ${table}`)).toEqual([
        { createdByEmployeeId: 1 },
      ]);
    }
    expect(
      await rows('SELECT "createdByEmployeeId" FROM capability_mobility_coordinators')
    ).toEqual([{ createdByEmployeeId: 4 }]);
    expect(
      await rows(
        'SELECT "createdByEmployeeId","requestedByEmployeeId","requestedBySnapshot","decidedByEmployeeId" FROM capability_assignment_exceptions'
      )
    ).toEqual([
      {
        createdByEmployeeId: 6,
        requestedByEmployeeId: 6,
        requestedBySnapshot: "manager",
        decidedByEmployeeId: 3,
      },
    ]);
    const audits = await rows(
      'SELECT "changedBy","changedByEmployeeId" FROM audit_events ORDER BY id'
    );
    const ids = new Map([
      ["subject", 1],
      ["reviewer", 2],
      ["lead", 3],
      ["renamed-lead", 3],
      ["admin", 4],
      ["manager", 6],
    ]);
    expect(audits.length).toBeGreaterThan(10);
    for (const audit of audits) expect(audit.changedByEmployeeId).toBe(ids.get(audit.changedBy));
    expect(audits).toEqual(
      expect.arrayContaining([
        { changedBy: "lead", changedByEmployeeId: 3 },
        { changedBy: "renamed-lead", changedByEmployeeId: 3 },
      ])
    );
  }, 120000);
});
