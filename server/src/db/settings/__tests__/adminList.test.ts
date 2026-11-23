import { describe, expect, it, vi } from "vitest";
import { createAdminStore } from "../admin.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import type { db } from "../../index.js";
import { withOperationalScope } from "../../scope/operationalScope.js";

vi.mock("../../index.js", () => ({ db: undefined }));

const scope = { actorEmployeeId: 1, isAdministrator: true, employeeIds: [1], orgUnitIds: [] };

describe("shared admin list reader", () => {
  it.each([0, 1, 25])(
    "uses thirteen reads for %i questions without per-question lookups",
    async (size) => {
      const questions = Array.from({ length: size }, (_, index) => ({
        id: index + 1,
        question: `Question ${index + 1}`,
        interviewTypeId: 1,
        expectedAnswer: "An example",
        weight: 3,
        sortOrder: index,
        active: index % 2 === 0,
        appliesToAllRoles: true,
        orgUnitId: null,
      }));
      const memory = memoryDatabase({
        interview_questions: questions,
        interview_types: [{ id: 1, name: "technical", durationMinutes: 60 }],
      });
      const select = vi.spyOn(memory.database, "select");

      const result = (await withOperationalScope(scope, () =>
        createAdminStore(memory.database as unknown as typeof db).list()
      )) as { questions: unknown[] };

      expect(select).toHaveBeenCalledTimes(13);
      expect(result.questions).toEqual(
        questions.map((question) => ({
          id: question.id,
          question: question.question,
          interviewType: "technical",
          expectedAnswer: question.expectedAnswer,
          weight: question.weight,
          sortOrder: question.sortOrder,
          active: question.active,
          appliesToAllRoles: true,
          orgUnitId: null,
          roleIds: [],
          roleNames: [],
        }))
      );
    }
  );

  it("keeps the historical technical fallback when an interview type is missing", async () => {
    const memory = memoryDatabase({
      interview_questions: [
        {
          id: 1,
          question: "Historical question",
          interviewTypeId: 999,
          orgUnitId: null,
          expectedAnswer: null,
          weight: 3,
          sortOrder: 0,
          active: true,
          appliesToAllRoles: false,
        },
      ],
    });
    const result = (await withOperationalScope(scope, () =>
      createAdminStore(memory.database as unknown as typeof db).list()
    )) as { questions: unknown[] };
    expect(result.questions).toEqual([
      expect.objectContaining({
        id: 1,
        interviewType: "technical",
        orgUnitId: null,
        roleIds: [],
        roleNames: [],
        appliesToAllRoles: false,
      }),
    ]);
  });
});
