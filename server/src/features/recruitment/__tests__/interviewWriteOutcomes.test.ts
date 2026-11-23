import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
import request from "supertest";
import { expect, it, vi } from "vitest";
import type { RequestHandler } from "express";
import { createApp } from "../../../http/app.js";
import {
  InterviewBookingError,
  type InterviewStore,
  type QuestionAnswerWriteResult,
} from "../../../db/recruitment/interviews.js";
import type { EmployeeStore } from "../../../db/people/employees.js";
import type { AvailabilityStore } from "../../../db/scope/availability.js";
import type { RarStore } from "../../../db/recruitment/rars.js";
import type { ApplicantStore } from "../../../db/recruitment/applicants.js";
vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "fixture-panel", authorizedByGroupSearch: true }, (error) =>
    next(error ?? undefined)
  );
async function setup(overrides: Partial<InterviewStore> = {}) {
  const store = {
    panelMemberIdFor: async () => 7,
    isNotesPublished: vi.fn(async () => false),
    upsertQuestionAnswer: vi.fn(async () => "saved" as QuestionAnswerWriteResult),
    listByPanelMember: async () => [{ id: 12 }],
    find: async () => undefined,
    interviewTypes: async () => [
      { id: 1, name: "technical", durationMinutes: 60, panelRequirements: [] },
    ],
    panelEligibility: async () => ({ missing: [], candidate: [], applicants: [] }),
    findConflicts: async () => ({ applicantBooked: false, panel: [], room: null }),
    ...overrides,
  } as unknown as InterviewStore;
  const employeeStore = {
    findByNamecode: async () => ({ id: 4, firstName: "Fixture", lastName: "Panel" }),
  } as unknown as EmployeeStore;
  const rarStore = {
    options: async () => ({
      locations: [
        {
          id: 1,
          name: "Office",
          timeZone: "UTC",
          opensAt: "00:00:00",
          closesAt: "23:59:00",
          rooms: [{ id: 1, name: "A" }],
        },
      ],
    }),
  } as unknown as RarStore;
  const availabilityStore = { forEmployee: async () => undefined } as unknown as AvailabilityStore;
  // These booking-result tests start with one visible parent application;
  // missing/hidden parents belong to the separate privacy boundary regression.
  const applicantStore = {
    get: async (id: number) => (id === 1 ? { id: 1, rarId: 1, applicantProfileId: 1 } : undefined),
  } as unknown as ApplicantStore;
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate,
    employeeStore,
    applicantStore,
    rarStore,
    availabilityStore,
    interviewStore: store,
    roleLookup: async () => "recruiter",
  });
  const client = request.agent(app);
  await client
    .post("/api/auth/login")
    .send({ username: "fixture-panel", password: "fixture" })
    .expect(200);
  return { client, store };
}
it.each([
  ["saved", 200],
  ["published", 409],
  ["not_found", 404],
  ["question_not_in_interview", 400],
] as const)("maps guarded answer result %s to HTTP %s", async (outcome, status) => {
  const { client } = await setup({ upsertQuestionAnswer: async () => outcome });
  await client
    .post("/api/interviews/12/questions")
    .send({ questionId: 9, notes: "Synthetic note", rating: 4, skipped: false })
    .expect(status);
});
it.each(["booking_conflict", "interview_exists"] as const)(
  "reports the transactional %s refusal rather than a generic storage failure",
  async (code) => {
    const { client } = await setup({
      create: async () => {
        throw new InterviewBookingError(code, { applicantBooked: true, panel: [], room: null });
      },
    });
    const result = await client
      .post("/api/applicants/1/interviews/technical")
      .send({
        scheduledAt: "2026-12-02T10:00:00Z",
        locationId: 1,
        roomId: 1,
        panelMemberIds: [4, 5],
        acknowledgeWarnings: true,
      })
      .expect(409);
    expect(result.body.code).toBe(code);
  }
);
it("reports completion discovered during a summary write as immutable rather than missing", async () => {
  const { client } = await setup({
    updateFinalSummary: async () => false,
    isNotesPublished: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
  });
  await client
    .post("/api/interviews/12/final-summary")
    .send({ summary: "Synthetic summary" })
    .expect(409);
});
it("reports a racing duplicate completion as immutable rather than missing", async () => {
  const { client } = await setup({
    publishNotes: async () => false,
    isNotesPublished: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
  });
  await client
    .post("/api/interviews/12/publish-notes")
    .send({ summary: "Synthetic summary" })
    .expect(409);
});
it("reports a publication discovered during rescheduling as a conflict", async () => {
  const { client } = await setup({
    find: async () => ({ id: 12 }) as Awaited<ReturnType<InterviewStore["find"]>>,
    hasPublishedNotes: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
    update: async () => undefined,
  });
  await client
    .patch("/api/applicants/1/interviews/technical")
    .send({
      scheduledAt: "2026-12-02T10:00:00Z",
      locationId: 1,
      roomId: 1,
      panelMemberIds: [4, 5],
      acknowledgeWarnings: true,
    })
    .expect(409);
});
