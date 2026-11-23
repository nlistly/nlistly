import { beforeEach, expect, it, vi } from "vitest";
import { withOperationalScope } from "../../scope/operationalScope.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import { createApplicantStore } from "../applicants.js";
const state = vi.hoisted(() => ({ database: {} as ReturnType<typeof memoryDatabase>["database"] }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
}));
let fixture: ReturnType<typeof memoryDatabase>;
const read = <T>(action: () => T): T =>
  withOperationalScope(
    { actorEmployeeId: 4, isAdministrator: false, employeeIds: [4], orgUnitIds: [1] },
    action
  );
beforeEach(() => {
  fixture = memoryDatabase({
    rars: [{ id: 1, req: "req-1", link: "RAR-1", orgUnitId: 1, hiringManagerEmployeeId: 4 }],
    applicants: [{ id: 2, firstName: "Taylor", lastName: "Applicant" }],
    workflow_states: [{ id: 1, name: "Final assessment" }],
    rar_applicants: [{ id: 42, rarId: 1, applicantProfileId: 2, workflowStateId: 1 }],
    interviews: [{ id: 101, rarApplicantId: 42, interviewTypeId: 1 }],
    interview_types: [{ id: 1, name: "technical" }],
    interview_panel_members: [{ id: 7, interviewId: 101, employeeId: 4, published: false }],
    interview_questions: [{ id: 9, question: "Synthetic question", weight: 1, sortOrder: 1 }],
    interview_question_snapshot: [{ id: 1, interviewId: 101, questionId: 9 }],
    interview_question_answers: [
      { id: 3, panelMemberId: 7, questionId: 9, rating: 5, skipped: false, notes: "PRIVATE_DRAFT" },
    ],
  });
  state.database = fixture.database;
});
it("does not turn an unpublished interview rating into a manager-visible final-assessment score", async () => {
  const store = createApplicantStore();
  const privateDraft = await read(() => store.finalAssessment(1));
  expect(privateDraft).toHaveLength(1);
  expect(privateDraft[0]?.technicalAverage).toBeNull();
  fixture.rows.interview_panel_members[0]!.published = true;
  const completed = await read(() => store.finalAssessment(1));
  expect(completed[0]?.technicalAverage).toBe(5);
});
it("excludes historical answers for questions outside the interview's adopted set", async () => {
  fixture.rows.interview_panel_members[0]!.published = true;
  fixture.rows.interview_questions.push({
    id: 10,
    question: "Unadopted question",
    weight: 5,
    sortOrder: 2,
  });
  fixture.rows.interview_question_answers.push({
    id: 4,
    panelMemberId: 7,
    questionId: 10,
    rating: 0,
    skipped: false,
    notes: "Unadopted rating",
  });
  const result = await read(() => createApplicantStore().finalAssessment(1));
  expect(result[0]?.technicalAverage).toBe(5);
  expect(JSON.stringify(result)).not.toContain("Unadopted question");
});
