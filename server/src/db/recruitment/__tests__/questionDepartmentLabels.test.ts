import { describe, expect, it, vi } from "vitest";
import type { db } from "../../index.js";
import type { AdminData } from "@nlistly/shared";
import { createAdminStore } from "../../settings/admin.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import { withOperationalScope } from "../../scope/operationalScope.js";
vi.mock("../../index.js", () => ({ db: undefined }));

describe("scoped question department labels", () => {
  it("projects the current department name only for questions already inside the actor's scope", async () => {
    const fixture = memoryDatabase({
      org_units: [
        { id: 7, name: "R&D", parentId: null },
        { id: 8, name: "Other department", parentId: null },
      ],
      interview_types: [{ id: 1, name: "technical", durationMinutes: 60 }],
      interview_questions: [
        {
          id: 11,
          orgUnitId: 7,
          question: "Visible",
          interviewTypeId: 1,
          expectedAnswer: "Own answer",
          appliesToAllRoles: true,
          weight: 3,
          active: true,
          sortOrder: 1,
        },
        {
          id: 12,
          orgUnitId: 8,
          question: "Other private question",
          interviewTypeId: 1,
          expectedAnswer: "Other answer",
          appliesToAllRoles: true,
          weight: 3,
          active: true,
          sortOrder: 2,
        },
      ],
    });
    const store = createAdminStore(fixture.database as unknown as typeof db);
    await withOperationalScope(
      { actorEmployeeId: 1, isAdministrator: false, employeeIds: [1], orgUnitIds: [7] },
      async () => {
        const settings = (await store.list()) as AdminData;
        expect(settings.questions).toMatchObject([{ id: 11, orgUnitId: 7, orgUnitName: "R&D" }]);
        fixture.rows.org_units![0]!.name = "Systems Delivery";
        expect(((await store.list()) as AdminData).questions).toMatchObject([
          { id: 11, orgUnitName: "Systems Delivery" },
        ]);
        expect(JSON.stringify(settings.questions)).not.toContain("Other department");
        expect(JSON.stringify(settings.questions)).not.toContain("Other private question");
      }
    );
  });
});
