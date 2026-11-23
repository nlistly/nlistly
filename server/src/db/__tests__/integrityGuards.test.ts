import { describe, expect, it, vi } from "vitest";
import { memoryDatabase } from "../../__tests__/fixtures/recruitmentTestDatabase.js";
import { createAdminStore } from "../settings/admin.js";
import { createRarStore } from "../recruitment/rars.js";
import { createEmployeeStore } from "../people/employees.js";
import type { RarInput, EmployeeInput, InterviewQuestionInput } from "@nlistly/shared";
import { createApplicantStore } from "../recruitment/applicants.js";
import type { db } from "../index.js";
vi.mock("../index.js", () => ({ db: undefined }));
function fixture(extra: Record<string, unknown[]> = {}) {
  return memoryDatabase({
    organisation_control: [{ id: 1, revision: 1 }],
    org_units: [{ id: 1, name: "Synthetic", parentId: null }],
    employees: [
      { id: 1, namecode: "guard-admin", securityRole: "admin", disabled: false, orgUnitId: 1 },
    ],
    employee_org_scope_grants: [],
    audit_events: [],
    interview_questions: [{ id: 7, orgUnitId: 1 }],
    rar_applicants: [{ id: 7, rarId: 1, workflowStateId: 1 }],
    rars: [{ id: 1, orgUnitId: 1 }],
    ...extra,
  });
}
describe("direct-store integrity guards", () => {
  it("rejects a REQ whose lowercase representation exceeds the stored limit", async () => {
    const f = fixture({ roles: [{ id: 1 }], locations: [{ id: 1 }], rar_statuses: [{ id: 1 }] });
    const input: RarInput = {
      orgUnitId: 1,
      hiringManagerEmployeeId: 1,
      recruiterEmployeeIds: [1],
      link: "Synthetic",
      roleId: 1,
      locationId: 1,
      statusId: 1,
      quantity: 1,
      why: null,
      notes: null,
      req: "İ".repeat(100),
    };
    const store = createRarStore(f.database as unknown as typeof db);
    await expect(store.create(input, "guard-admin")).rejects.toMatchObject({
      status: 400,
      code: "invalid_req",
    });
    await expect(store.update(1, input, "guard-admin")).rejects.toMatchObject({
      status: 400,
      code: "invalid_req",
    });
  });
  it.each([" \u0085ReQ-É\ufeff ", "\u0085\ufeff ", null])(
    "persists canonical REQ values directly on create and update (%j)",
    async (req) => {
      const f = fixture({ roles: [{ id: 1 }], locations: [{ id: 1 }], rar_statuses: [{ id: 1 }] });
      const input: RarInput = {
        orgUnitId: 1,
        hiringManagerEmployeeId: 1,
        recruiterEmployeeIds: [1],
        link: "Synthetic",
        roleId: 1,
        locationId: 1,
        statusId: 1,
        quantity: 1,
        why: null,
        notes: null,
        req,
      };
      const expected = req?.includes("ReQ") ? "req-é" : null;
      const store = createRarStore(f.database as unknown as typeof db);
      await store.create(input, "guard-admin");
      const created = f.rows.rars!.at(-1)!;
      expect(created).toMatchObject({ req: expected });
      await store.update(Number(created.id), input, "guard-admin");
      expect(f.rows.rars!.find((row) => row.id === created.id)).toMatchObject({ req: expected });
    }
  );
  it("does not relabel unrelated unique violations containing a REQ value", async () => {
    const f = fixture(),
      error = {
        cause: {
          code: "23505",
          message: "Duplicate entry 'REQ-value' for key 'rars_other_unique'",
        },
      };
    vi.spyOn(f.database, "transaction").mockRejectedValueOnce(error);
    await expect(
      createRarStore(f.database as unknown as typeof db).create({} as RarInput, "guard-admin")
    ).rejects.toBe(error);
  });
  it("deletes an unused question without touching adoption evidence", async () => {
    const f = fixture({
      interview_question_roles: [{ id: 1, questionId: 7, roleId: 1 }],
      interview_question_snapshot: [{ id: 2, questionId: 8 }],
    });
    expect(
      await createAdminStore(f.database as unknown as typeof db).removeQuestion(7, "guard-admin")
    ).toBe(true);
    expect(f.rows.interview_question_snapshot).toEqual([{ id: 2, questionId: 8 }]);
    expect(f.operations.filter((op) => op.kind === "delete").map((op) => op.table)).not.toContain(
      "interview_question_snapshot"
    );
  });
  it.each(["role", "location", "status"])(
    "rejects a missing RAR %s on create and update",
    async (field) => {
      const f = fixture({ roles: [{ id: 1 }], locations: [{ id: 1 }], rar_statuses: [{ id: 1 }] });
      const input = {
        orgUnitId: 1,
        hiringManagerEmployeeId: 1,
        recruiterEmployeeIds: [1],
        roleId: 1,
        locationId: 1,
        statusId: 1,
        [field + "Id"]: 999,
        quantity: 1,
        req: null,
      } as unknown as RarInput;
      const store = createRarStore(f.database as unknown as typeof db);
      for (const action of [
        () => store.create(input, "guard-admin"),
        () => store.update(1, input, "guard-admin"),
      ])
        await expect(action()).rejects.toMatchObject({ status: 400, code: `invalid_${field}` });
    }
  );
  it("rejects a missing employee location on create and update", async () => {
    const f = fixture({
        employees: [
          { id: 1, namecode: "guard-admin", securityRole: "admin", disabled: false, orgUnitId: 1 },
          {
            id: 2,
            namecode: "guard-subject",
            securityRole: "user",
            disabled: false,
            orgUnitId: 1,
            roleId: null,
            teamId: null,
          },
        ],
      }),
      store = createEmployeeStore(f.database as unknown as typeof db);
    const input = {
      orgUnitId: 1,
      roleId: null,
      teamId: null,
      locationId: 999,
      firstName: "Synthetic",
      lastName: "Person",
    } as EmployeeInput;
    for (const action of [
      () => store.create(input, "guard-admin"),
      () => store.update(2, input, "guard-admin"),
    ])
      await expect(action()).rejects.toMatchObject({ status: 400, code: "invalid_location" });
  });
  it("rejects missing question roles before create or update", async () => {
    const f = fixture(),
      store = createAdminStore(f.database as unknown as typeof db);
    const input = {
      orgUnitId: 1,
      roleIds: [999],
      question: "Synthetic",
      interviewType: "technical",
    } as InterviewQuestionInput;
    for (const action of [
      () => store.createQuestion(input, "guard-admin"),
      () => store.updateQuestion(7, input, "guard-admin"),
    ])
      await expect(action()).rejects.toMatchObject({ status: 400, code: "invalid_role" });
  });
  it("rejects missing panel requirement roles before create or update", async () => {
    const f = fixture({
        interview_types: [{ id: 1 }],
        interview_panel_requirements: [{ id: 7, interviewTypeId: 1, roleId: 1 }],
      }),
      store = createAdminStore(f.database as unknown as typeof db);
    for (const action of [
      () => store.createPanelRequirement(1, { roleId: 999, minCount: 1 }, "guard-admin"),
      () => store.updatePanelRequirement(7, { roleId: 999, minCount: 1 }, "guard-admin"),
    ])
      await expect(action()).rejects.toMatchObject({ status: 400, code: "invalid_role" });
  });
  it.each(["interview_question_snapshot", "interview_question_answers"])(
    "preserves a question referenced by %s",
    async (table) => {
      const f = fixture({ [table]: [{ id: 1, questionId: 7 }] }),
        before = structuredClone(f.rows);
      await expect(
        createAdminStore(f.database as unknown as typeof db).removeQuestion(7, "guard-admin")
      ).rejects.toMatchObject({ status: 409, code: "question_in_use" });
      expect(f.rows).toEqual(before);
    }
  );
  it("refuses to delete an application with an interview before any child writes", async () => {
    const f = fixture({ interviews: [{ id: 1, rarApplicantId: 7 }] }),
      before = structuredClone(f.rows);
    await expect(
      createApplicantStore(f.database as unknown as typeof db).remove(7, "guard-admin")
    ).rejects.toMatchObject({ status: 409, code: "application_has_interviews" });
    expect(f.rows).toEqual(before);
    expect(f.operations.filter((op) => op.kind === "lock").map((op) => op.table)).toContain(
      "rar_applicants"
    );
  });
});
