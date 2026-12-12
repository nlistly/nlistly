import { delegatedSdgScopeFixture } from "../../__tests__/fixtures/organisationScope.js";
import request from "supertest";
import { vi } from "vitest";
import type { RequestHandler } from "express";
import { existsSync } from "node:fs";
import type {
  ApplicantInput,
  ApplicantNote,
  ApplicantWithScores,
  AvailabilityCalendar,
  AvailabilityInput,
  AvailabilitySlot,
  HomeActionApplicantItem,
  HomeActionInterviewItem,
  HomeActionItemsResponse,
  HomeActionScheduleItem,
  Interview,
  InterviewQuestionWithNote,
  InterviewReview,
  InterviewReviewType,
  InterviewSuggestions,
  InterviewWithPanelMemberInfo,
  EmployeeAvailability,
  EmployeeInput,
  PipelineReport,
  QuestionAnswerInput,
  RarInput,
  SecurityRole,
  SecurityAccessUpdate,
  ThemeMode,
  ThemeScheme,
} from "@nlistly/shared";
import { APPLICANT_NOTE_MAX_LENGTH, interviewReviewStages } from "@nlistly/shared";
import type { HomeActionStore } from "../../db/recruitment/homeActions.js";
import type { RarStore } from "../../db/recruitment/rars.js";
import type { AdminStore } from "../../db/settings/admin.js";
import type { TeamStore } from "../../db/organisation/teams.js";
import type { ApplicantStore } from "../../db/recruitment/applicants.js";
import { ApplicantIdentityError } from "../../db/recruitment/applicants.js";
import type { ApplicantProfileStore } from "../../db/recruitment/applicantProfiles.js";
import type {
  ApplicantNoteStore,
  NoteDeleteResult,
  NoteWriteResult,
} from "../../db/recruitment/applicantNotes.js";
import type { InterviewStore } from "../../db/recruitment/interviews.js";
import type { InterviewJobStore } from "../../db/recruitment/interviewJob.js";
import type { EmployeeStore } from "../../db/people/employees.js";
import type { ReviewStore } from "../../db/recruitment/review.js";
import type { ReportStore } from "../../db/recruitment/reports.js";
import type { AvailabilityStore } from "../../db/scope/availability.js";
import type { SuggestionStore } from "../../db/recruitment/suggestions.js";
import { describe, expect, it } from "vitest";
import { createApp as createServerApp, type AppOptions } from "../app.js";

function createApp(options: AppOptions = {}) {
  return createServerApp({
    organisationStore: delegatedSdgScopeFixture(),
    employeeStore: createFakeEmployeeStore(),
    availabilityStore: emptyAvailabilityStore(),
    ...options,
  });
}

const roleLookupFor = (role: SecurityRole | null) => async () => role;

const unusedHomeActionStore: HomeActionStore = {
  compute: async () => {
    throw new Error("Unexpected home-action read in identity tests");
  },
  items: async () => {
    throw new Error("Unexpected home-action read in identity tests");
  },
};

const authenticatedUser: RequestHandler = (request, _response, next) => {
  request.logIn(
    { uid: "jdoe", displayName: "Jane Doe", memberOf: ["cn=nlistly-users"] },
    (error) => {
      if (error) {
        next(error);
        return;
      }
      next();
    }
  );
};

const unauthorizedUser: RequestHandler = (request, _response, next) => {
  request.logIn({ uid: "outsider", memberOf: ["cn=other-group"] }, (error) => {
    if (error) {
      next(error);
      return;
    }
    next();
  });
};

const administratorUser: RequestHandler = (request, _response, next) => {
  request.logIn(
    {
      uid: "admin",
      displayName: "Admin User",
      memberOf: ["cn=nlistly-users", "cn=nlistly-admins"],
      adminByGroupSearch: true,
    },
    (error) => {
      if (error) {
        next(error);
        return;
      }
      next();
    }
  );
};

function createFakeRarStore(): RarStore & { audit: string[] } {
  let nextId = 1;
  const records: Array<Record<string, unknown>> = [];
  const audit: string[] = [];
  return {
    audit,
    async list() {
      return records;
    },
    async options() {
      return {
        roles: [{ id: 1, name: "Engineer", title: "Software Engineer" }],
        locations: [
          {
            id: 1,
            name: "Sydney",
            timeZone: "UTC",
            opensAt: "00:00:00",
            closesAt: "23:59:00",
            rooms: [
              { id: 1, name: "A1" },
              { id: 2, name: "C3" },
            ],
          },
          {
            id: 2,
            name: "Canberra",
            timeZone: "UTC",
            opensAt: "00:00:00",
            closesAt: "23:59:00",
            rooms: [{ id: 3, name: "B2" }],
          },
        ],
        statuses: [{ id: 1, name: "Draft", sortOrder: 1, stage: "in_progress" }],
      };
    },
    async create(input: RarInput, username: string) {
      const rar = {
        id: nextId++,
        ...input,
        createdAt: new Date().toISOString(),
        createdBy: username,
      };
      records.push(rar);
      audit.push(`created:${rar.id}:${username}`);
      return rar;
    },
    async update(id: number, input: RarInput, username: string) {
      const rar = records.find((record) => record.id === id);
      if (!rar) return undefined;
      Object.assign(rar, input);
      audit.push(`updated:${id}:${username}`);
      return rar;
    },
    async remove(id: number, username: string) {
      const index = records.findIndex((record) => record.id === id);
      if (index < 0) return false;
      records.splice(index, 1);
      audit.push(`deleted:${id}:${username}`);
      return true;
    },
  };
}

function createFakeApplicantStore(): ApplicantStore & {
  createdInputs: ApplicantInput[];
  countFor: (rarId: number) => number;
  stateChangeCalls: Array<{ applicantId: number; workflowStateId: number }>;
  bulkCalls: Array<{ rarId: number; applicantIds: number[]; workflowStateId: number }>;
  bulkResult: { changed: number[]; notOnRar: number[] } | undefined;
  finalAssessmentResult: ApplicantWithScores[];
  getResult: { id: number; workflowStateId: number } | undefined;
  interviewStoreForCount?: InterviewStore;
} {
  const createdInputs: ApplicantInput[] = [];
  const stateChangeCalls: Array<{ applicantId: number; workflowStateId: number }> = [];
  const bulkCalls: Array<{ rarId: number; applicantIds: number[]; workflowStateId: number }> = [];
  return {
    createdInputs,
    stateChangeCalls,
    countFor: () => 0,
    bulkCalls,
    bulkResult: { changed: [], notOnRar: [] },
    finalAssessmentResult: [],
    getResult: undefined,
    interviewStoreForCount: undefined,
    async list() {
      return [];
    },
    async listByRar() {
      return [];
    },
    async countByRar(rarId) {
      return this.countFor(rarId);
    },
    async workflowOptions() {
      // Include named workflow targets so id-based route validation reaches the store.
      return {
        states: [
          { id: 1, name: "New", sortOrder: 1, section: "entry" as const },
          { id: 2, name: "Screened", sortOrder: 2, section: "active" as const },
          { id: 3, name: "Technical interview", sortOrder: 3, section: "active" as const },
          { id: 4, name: "Soft-skills interview", sortOrder: 4, section: "active" as const },
          { id: 5, name: "Final assessment", sortOrder: 5, section: "active" as const },
          { id: 6, name: "Offer", sortOrder: 6, section: "active" as const },
          { id: 7, name: "Hired", sortOrder: 7, section: "active" as const },
          { id: 9, name: "Rejected - Screened", sortOrder: 9, section: "rejected" as const },
          {
            id: 10,
            name: "Rejected - Technical interview",
            sortOrder: 10,
            section: "rejected" as const,
          },
          {
            id: 11,
            name: "Rejected - Soft-skills interview",
            sortOrder: 11,
            section: "rejected" as const,
          },
        ],
      };
    },
    async create(rarId, input) {
      createdInputs.push(input);
      return { id: 1, rarId, applicantProfileId: 1, workflowStateId: 1 };
    },
    async update() {
      return undefined;
    },
    async remove() {
      return true;
    },
    async changeWorkflowState(applicantId, workflowStateId) {
      stateChangeCalls.push({ applicantId, workflowStateId });
      return undefined;
    },
    async changeWorkflowStateBulk(rarId, applicantIds, workflowStateId) {
      bulkCalls.push({ rarId, applicantIds, workflowStateId });
      return this.bulkResult;
    },
    async get(id) {
      const result = this.getResult;
      return result ? { id, workflowStateId: result.workflowStateId } : undefined;
    },
    async history() {
      return [];
    },
    async finalAssessment() {
      return this.finalAssessmentResult;
    },
  };
}

function visibleBookingApplicantStore() {
  const store = createFakeApplicantStore();
  store.getResult = { id: 1, workflowStateId: 3 };
  const get = store.get.bind(store);
  store.get = async (id) => (id === 1 ? get(id) : undefined);
  return store;
}

function emptyAvailabilityStore(): AvailabilityStore {
  return {
    forEmployee: async () => undefined,
    save: async () => undefined,
  };
}

function availabilityStoreFor(
  employees: Record<number, { timeZone: string | null; slots: AvailabilitySlot[] }>
): AvailabilityStore {
  return {
    async forEmployee(employeeId) {
      if (!employees[employeeId]) return undefined;
      return {
        employeeId,
        timeZone: employees[employeeId]!.timeZone,
        businessHours: null,
        slots: employees[employeeId]!.slots,
      };
    },
    async save(employeeId, input) {
      employees[employeeId] = {
        timeZone: employees[employeeId]?.timeZone ?? null,
        slots: input.slots.map((slot, index) => ({ id: index + 1, ...slot })),
      };
      return {
        employeeId,
        timeZone: employees[employeeId]!.timeZone,
        businessHours: null,
        slots: employees[employeeId]!.slots,
      };
    },
  };
}

function createFakeInterviewStore(): InterviewStore & {
  interviews: Interview[];
  conflicts?: {
    applicantBooked: boolean;
    panel: Array<{ employeeId: number; interviewId: number; scheduledAt: string }>;
    room?: { interviewId: number; scheduledAt: string } | null;
  };
  /** Interview ids a panel member has published notes for (locks admin edits). */
  lockedInterviewIds: Set<number>;
  publishedInterviewIds: Set<number>;
  decidedInterviewIds: Set<number>;
  eligibility?: (
    applicantId: number,
    panelMemberIds: number[]
  ) => { candidate: number[]; applicants: number[]; missing?: number[] };
} {
  const interviews: Interview[] = [];
  const locationName = (id: number) => (id === 1 ? "Adelaide" : id === 2 ? "Canberra" : null);
  const roomName = (locationId: number, roomId: number) =>
    (({ 1: { 1: "A1", 2: "C3" }, 2: { 3: "B2" } }) as Record<number, Record<number, string>>)[
      locationId
    ]?.[roomId] ?? null;
  const member = (id: number) => ({
    id,
    firstName: "Panel",
    lastName: "Member",
    namecode: "pmember",
    finalSummary: null,
    published: false,
  });
  const store: InterviewStore & {
    interviews: Interview[];
    conflicts?: {
      applicantBooked: boolean;
      panel: Array<{ employeeId: number; interviewId: number; scheduledAt: string }>;
      room?: { interviewId: number; scheduledAt: string } | null;
    };
    lockedInterviewIds: Set<number>;
    publishedInterviewIds: Set<number>;
    decidedInterviewIds: Set<number>;
    eligibility?: (
      applicantId: number,
      panelMemberIds: number[]
    ) => { candidate: number[]; applicants: number[]; missing?: number[] };
  } = {
    interviews,
    lockedInterviewIds: new Set<number>(),
    publishedInterviewIds: new Set<number>(),
    decidedInterviewIds: new Set<number>(),
    async searchEmployees() {
      return [
        {
          id: 2,
          firstName: "Panel",
          lastName: "Member",
          namecode: "pmember",
          lastServedAt: null,
          servicesInWindow: 0,
          timeZone: null,
        },
      ];
    },
    async listByRar() {
      return interviews;
    },
    async find(applicantId, type) {
      return interviews.find(
        (interview) => interview.rarApplicantId === applicantId && interview.interviewType === type
      );
    },
    async create(applicantId, type, input) {
      const interview: Interview = {
        id: interviews.length + 1,
        rarApplicantId: applicantId,
        interviewType: type,
        scheduledAt: input.scheduledAt,
        durationMinutes: 60,
        locationId: input.locationId,
        locationName: locationName(input.locationId),
        roomId: input.roomId,
        roomName: roomName(input.locationId, input.roomId),
        panelMembers: input.panelMemberIds.map(member),
      };
      interviews.push(interview);
      return interview;
    },
    async update(applicantId, type, input) {
      const interview = interviews.find(
        (record) => record.rarApplicantId === applicantId && record.interviewType === type
      );
      if (!interview) return undefined;
      const typeSetting = (await this.interviewTypes()).find(
        (record) => record.name === type
      )?.durationMinutes;
      Object.assign(interview, {
        scheduledAt: input.scheduledAt,
        durationMinutes: typeSetting ?? interview.durationMinutes,
        locationId: input.locationId,
        locationName: locationName(input.locationId),
        roomId: input.roomId,
        roomName: roomName(input.locationId, input.roomId),
        panelMembers: input.panelMemberIds.map(member),
      });
      return interview;
    },
    async listByPanelMember() {
      return [];
    },
    async listAll() {
      return [];
    },
    async interviewTypes() {
      return [
        { id: 1, name: "technical", durationMinutes: 60, panelRequirements: [] },
        { id: 2, name: "soft-skills", durationMinutes: 60, panelRequirements: [] },
      ];
    },
    async findConflicts() {
      const conflicts = store.conflicts;
      return {
        applicantBooked: conflicts?.applicantBooked ?? false,
        panel: conflicts?.panel ?? [],
        room: conflicts?.room ?? null,
      };
    },
    async panelEligibility({ applicantId, panelMemberIds }) {
      return {
        missing: [],
        ...(store.eligibility?.(applicantId, panelMemberIds) ?? { candidate: [], applicants: [] }),
      };
    },
    async listQuestionsForInterview() {
      return [];
    },
    async upsertQuestionAnswer() {
      return "saved" as const;
    },
    async panelMemberIdFor() {
      return 1;
    },
    async isNotesPublished(interviewId) {
      return store.publishedInterviewIds.has(interviewId);
    },
    async hasPublishedNotes(interviewId) {
      return store.lockedInterviewIds.has(interviewId);
    },
    async countByApplicant(applicantId) {
      return interviews.filter((interview) => interview.rarApplicantId === applicantId).length;
    },
    async cancel(applicantId, type) {
      const index = interviews.findIndex(
        (interview) => interview.rarApplicantId === applicantId && interview.interviewType === type
      );
      if (index === -1) return "not_found";
      const id = interviews[index]!.id;
      // Mirrors the store's two locks: published notes, then a recorded decision.
      if (store.lockedInterviewIds.has(id)) return "published";
      if (store.decidedInterviewIds.has(id)) return "decided";
      interviews.splice(index, 1);
      return "cancelled";
    },
    async publishNotes(interviewId) {
      store.publishedInterviewIds.add(interviewId);
      store.lockedInterviewIds.add(interviewId);
      return true;
    },
    async updateFinalSummary() {
      return true;
    },
  };
  return store;
}

describe("authentication routes", () => {
  it("reports database degradation without taking the API offline", async () => {
    const response = await request(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        databaseCheck: async () => false,
      })
    ).get("/api/health");
    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      status: "degraded",
      api: "connected",
      service: "nlistly-api",
      database: "unavailable",
    });
  });

  it("reports a healthy API and database", async () => {
    const response = await request(
      createApp({ organisationStore: delegatedSdgScopeFixture(), databaseCheck: async () => true })
    ).get("/api/health");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "ok",
      api: "connected",
      service: "nlistly-api",
      database: "connected",
    });
  });

  it("returns 401 for an unauthenticated session", async () => {
    const response = await request(
      createApp({ organisationStore: delegatedSdgScopeFixture(), authenticate: authenticatedUser })
    ).get("/api/auth/me");
    expect(response.status).toBe(401);
  });

  it("rejects a valid LDAP user outside the authorized group", async () => {
    const response = await request(
      createApp({ organisationStore: delegatedSdgScopeFixture(), authenticate: unauthorizedUser })
    )
      .post("/api/auth/login")
      .send({ username: "outsider", password: "secret" });
    expect(response.status).toBe(403);
  });

  it("rejects malformed login input before authentication", async () => {
    const response = await request(
      createApp({ organisationStore: delegatedSdgScopeFixture(), authenticate: authenticatedUser })
    )
      .post("/api/auth/login")
      .send({ username: "", password: "secret" });
    expect(response.status).toBe(400);
  });

  it("returns JSON when the directory service cannot be reached", async () => {
    const unavailable: RequestHandler = (_request, _response, next) =>
      next(new Error("connection refused"));
    const response = await request(
      createApp({ organisationStore: delegatedSdgScopeFixture(), authenticate: unavailable })
    )
      .post("/api/auth/login")
      .send({ username: "jdoe", password: "secret" });
    expect(response.status).toBe(503);
    expect(response.body.error).toBe("Directory service unavailable. Please try again later.");
  });

  it("returns a credential error for LDAP invalid-credential responses", async () => {
    const invalidCredentials: RequestHandler = (_request, _response, next) => {
      const error = Object.assign(new Error("Invalid Credentials"), {
        code: 49,
      });
      next(error);
    };
    const response = await request(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: invalidCredentials,
      })
    )
      .post("/api/auth/login")
      .send({ username: "jdoe", password: "wrong" });
    expect(response.status).toBe(401);
    expect(response.body.error).toBe("Incorrect username and/or password.");
  });

  it("logs in an authorized user and returns the session user", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore: createFakeEmployeeStore(),
      })
    );
    const login = await agent
      .post("/api/auth/login")
      .send({ username: "jdoe", password: "secret" });
    expect(login.status).toBe(200);
    expect(login.body).toEqual({
      username: "jdoe",
      displayName: "Jane Doe",
      role: null,
      employeeId: null,
      firstName: null,
      lastName: null,
      preferredScheme: null,
      preferredMode: null,
    });

    const me = await agent.get("/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.username).toBe("jdoe");
  });

  it("returns the reconciled employee's first name when the username matches an employee's namecode", async () => {
    const employeeStore = createFakeEmployeeStore();
    await employeeStore.create(
      {
        namecode: "jdoe",
        firstName: "Jane",
        lastName: "Doe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
      })
    );
    const login = await agent
      .post("/api/auth/login")
      .send({ username: "jdoe", password: "secret" });
    expect(login.status).toBe(200);
    expect(login.body.firstName).toBe("Jane");
    expect(login.body.lastName).toBe("Doe");
  });

  it("logs out and invalidates the session", async () => {
    const agent = request.agent(
      createApp({ organisationStore: delegatedSdgScopeFixture(), authenticate: authenticatedUser })
    );
    await agent.post("/api/auth/login");
    expect((await agent.post("/api/auth/logout")).status).toBe(204);
    expect((await agent.get("/api/auth/me")).status).toBe(401);
  });
});

describe("theme preference routes (PUT /api/me/theme)", () => {
  it("persists a Vuetiwatch theme and returns it on the next session read", async () => {
    const employeeStore = createFakeEmployeeStore();
    await employeeStore.create(
      {
        namecode: "jdoe",
        firstName: "Jane",
        lastName: "Doe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.put("/api/me/theme").send({ scheme: "atlasDark", mode: "system" });
    expect(response.status).toBe(200);
    const me = await agent.get("/api/auth/me");
    expect(me.body.preferredScheme).toBe("atlasDark");
    expect(me.body.preferredMode).toBe("system");
  });
  it("rejects mode-only preferences", async () => {
    const employeeStore = createFakeEmployeeStore();
    await employeeStore.create(
      {
        namecode: "jdoe",
        firstName: "Jane",
        lastName: "Doe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.put("/api/me/theme").send({ mode: "dark" });
    expect(response.status).toBe(400);
  });

  it("requires authentication", async () => {
    const response = await request(
      createApp({ organisationStore: delegatedSdgScopeFixture(), authenticate: authenticatedUser })
    )
      .put("/api/me/theme")
      .send({
        scheme: "vaporwave",
        mode: "dark",
      });
    expect(response.status).toBe(401);
  });

  it.each(["galactic", "vaporwave", "vercel"])("rejects unsupported scheme %s", async (scheme) => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore: createFakeEmployeeStore(),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.put("/api/me/theme").send({ scheme, mode: "light" });
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/scheme/);
  });

  it("rejects an unknown mode with 400", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore: createFakeEmployeeStore(),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.put("/api/me/theme").send({ scheme: "corporate", mode: "banana" });
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/mode/);
  });

  it("rejects a missing field with 400", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore: createFakeEmployeeStore(),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.put("/api/me/theme").send({ scheme: "corporate" });
    expect(response.status).toBe(400);
  });

  it("returns 409 when the account has no linked employee record", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore: createFakeEmployeeStore(),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.put("/api/me/theme").send({ scheme: "corporate", mode: "dark" });
    expect(response.status).toBe(409);
  });

  it("persists the preference on a linked employee record", async () => {
    const employeeStore = createFakeEmployeeStore();
    await employeeStore.create(
      {
        namecode: "jdoe",
        firstName: "Jane",
        lastName: "Doe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.put("/api/me/theme").send({ scheme: "paper", mode: "dark" });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ scheme: "paper", mode: "dark" });
    expect(employeeStore.audit).toContain("theme_changed:1:jdoe");
    const me = await agent.get("/api/auth/me");
    expect(me.body.preferredScheme).toBe("paper");
    expect(me.body.preferredMode).toBe("dark");
  });
});

describe("availability routes", () => {
  function createFakeAvailabilityStore(known: number[] = [1]) {
    const saved: Array<{ employeeId: number; input: AvailabilityInput; username: string }> = [];
    const store = {
      saved,
      timeZone: null as string | null,
      slots: [] as AvailabilitySlot[],
      async forEmployee(employeeId: number): Promise<EmployeeAvailability | undefined> {
        if (!known.includes(employeeId)) return undefined;
        return { employeeId, timeZone: store.timeZone, businessHours: null, slots: store.slots };
      },
      async save(employeeId: number, input: AvailabilityInput, username: string) {
        if (!known.includes(employeeId)) return undefined;
        saved.push({ employeeId, input, username });
        store.slots = input.slots.map((slot, index) => ({ id: index + 1, ...slot }));
        return { employeeId, timeZone: store.timeZone, businessHours: null, slots: store.slots };
      },
    } as AvailabilityStore & {
      saved: typeof saved;
      timeZone: string | null;
      slots: AvailabilitySlot[];
    };
    return store;
  }

  async function linkedAgent(store: AvailabilityStore, role: SecurityRole = "user") {
    const employeeStore = createFakeEmployeeStore();
    await employeeStore.create(
      {
        namecode: "jdoe",
        firstName: "Jane",
        lastName: "Doe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        availabilityStore: store,
        roleLookup: roleLookupFor(role),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    return agent;
  }

  it("requires authentication", async () => {
    const response = await request(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        availabilityStore: createFakeAvailabilityStore(),
      })
    ).get("/api/me/availability");
    expect(response.status).toBe(401);
  });

  it("returns the caller's own week", async () => {
    const store = createFakeAvailabilityStore();
    store.timeZone = "Australia/Melbourne";
    store.slots = [{ id: 3, weekday: 2, startTime: "09:00:00", endTime: "12:00:00" }];
    const agent = await linkedAgent(store);
    const response = await agent.get("/api/me/availability");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      employeeId: 1,
      timeZone: "Australia/Melbourne",
      businessHours: null,
      slots: [{ id: 3, weekday: 2, startTime: "09:00:00", endTime: "12:00:00" }],
    });
  });

  it("saves the week, normalising the boundaries to HH:MM:SS", async () => {
    const store = createFakeAvailabilityStore();
    const agent = await linkedAgent(store);
    const response = await agent.put("/api/me/availability").send({
      timeZone: "Australia/Sydney",
      slots: [
        { weekday: 1, startTime: "09:00", endTime: "12:30" },
        { weekday: 1, startTime: "13:00", endTime: "17:00" },
      ],
    });
    expect(response.status).toBe(200);
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]!.employeeId).toBe(1);
    expect(store.saved[0]!.username).toBe("jdoe");
    expect(store.saved[0]!.input).toEqual({
      slots: [
        { weekday: 1, startTime: "09:00:00", endTime: "12:30:00" },
        { weekday: 1, startTime: "13:00:00", endTime: "17:00:00" },
      ],
    });
    expect(response.body.slots[0]).toEqual({
      id: 1,
      weekday: 1,
      startTime: "09:00:00",
      endTime: "12:30:00",
    });
  });

  it("accepts an empty week (nothing nominated)", async () => {
    const store = createFakeAvailabilityStore();
    const agent = await linkedAgent(store);
    const response = await agent.put("/api/me/availability").send({ slots: [] });
    expect(response.status).toBe(200);
    expect(store.saved[0]!.input).toEqual({ slots: [] });
  });

  it("ignores employee and applicant IDs in a self-service availability payload", async () => {
    const store = createFakeAvailabilityStore([1, 91]);
    const agent = await linkedAgent(store);
    await agent
      .put("/api/me/availability")
      .send({ employeeId: 91, applicantProfileId: 91, slots: [] })
      .expect(200);
    expect(store.saved).toEqual([{ employeeId: 1, input: { slots: [] }, username: "jdoe" }]);
    const reread = await agent.get("/api/me/availability").expect(200);
    expect(reread.body.employeeId).toBe(1);
    expect(reread.body).not.toHaveProperty("personId");
    expect(reread.body).not.toHaveProperty("applicantProfileId");
  });

  it.each([
    ["an off-grid boundary", [{ weekday: 1, startTime: "09:10", endTime: "12:00" }]],
    ["an end before the start", [{ weekday: 1, startTime: "12:00", endTime: "09:00" }]],
    ["an unknown weekday", [{ weekday: 0, startTime: "09:00", endTime: "12:00" }]],
    ["a weekend slot", [{ weekday: 6, startTime: "09:00", endTime: "12:00" }]],
    [
      "overlapping slots",
      [
        { weekday: 1, startTime: "09:00", endTime: "12:00" },
        { weekday: 1, startTime: "11:00", endTime: "13:00" },
      ],
    ],
  ])("refuses %s with 400 and writes nothing", async (_label, slots) => {
    const store = createFakeAvailabilityStore();
    const agent = await linkedAgent(store);
    const response = await agent.put("/api/me/availability").send({ slots });
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(
      /hour or half hour|end after it starts|Monday to Friday|overlap/
    );
    expect(store.saved).toHaveLength(0);
  });

  it("ignores a zone field in the payload - the zone is the location's, not a choice", async () => {
    const store = createFakeAvailabilityStore();
    const agent = await linkedAgent(store);
    const response = await agent
      .put("/api/me/availability")
      .send({ timeZone: "Mars/Olympus", slots: [] });
    expect(response.status).toBe(200);
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]!.input).toEqual({ slots: [] });
  });

  it("returns 409 when the account has no linked employee record", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore: createFakeEmployeeStore(),
        availabilityStore: createFakeAvailabilityStore(),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    expect((await agent.get("/api/me/availability")).status).toBe(409);
    expect((await agent.put("/api/me/availability").send({ slots: [] })).status).toBe(409);
  });

  it("lets a manager read a panellist's week, and hides it from a plain user", async () => {
    const store = createFakeAvailabilityStore([1]);
    const manager = await linkedAgent(store, "manager");
    const allowed = await manager.get("/api/employees/1/availability");
    expect(allowed.status).toBe(200);
    expect(allowed.body).toEqual({ employeeId: 1, timeZone: null, businessHours: null, slots: [] });

    const user = await linkedAgent(store, "user");
    expect((await user.get("/api/employees/1/availability")).status).toBe(403);
  });

  it("gives a new employee no security role at all", async () => {
    const store = createFakeEmployeeStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore: store,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const created = await agent
      .post("/api/employees")
      .send({ firstName: "Ada", lastName: "Lovelace" });
    expect(created.status).toBe(201);
    expect(created.body.securityRole).toBeNull();
    expect((await agent.get("/api/employees")).body[0].securityRole).toBeNull();
  });

  it("404s an employee that does not exist", async () => {
    const agent = await linkedAgent(createFakeAvailabilityStore([1]), "manager");
    const response = await agent.get("/api/employees/9/availability");
    expect(response.status).toBe(404);
    expect(response.body.error).toMatch(/not found/i);
  });
});

describe("applicant delete guards", () => {
  async function deleteAgent(workflowStateId: number | undefined, interviewCount: number) {
    const applicantStore = createFakeApplicantStore();
    applicantStore.getResult = workflowStateId ? { id: 1, workflowStateId } : undefined;
    const interviewStore = createFakeInterviewStore();
    for (let index = 0; index < interviewCount; index += 1) {
      await interviewStore.create(
        1,
        "technical",
        {
          scheduledAt: "2026-10-12T23:00:00.000Z",
          locationId: 1,
          roomId: 1,
          panelMemberIds: [2, 3],
        },
        "jdoe"
      );
    }
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        applicantStore,
        interviewStore,
        rarStore: createFakeRarStore(),
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    return agent;
  }

  it("deletes an applicant who is in the New state with no interviews", async () => {
    const agent = await deleteAgent(1, 0);
    expect((await agent.delete("/api/applicants/1")).status).toBe(204);
  });

  it("refuses an applicant who has been screened", async () => {
    const agent = await deleteAgent(2, 0);
    const response = await agent.delete("/api/applicants/1");
    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/New state/);
  });

  it("refuses an applicant who has interviews, naming the count", async () => {
    const agent = await deleteAgent(1, 2);
    const response = await agent.delete("/api/applicants/1");
    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/2 interviews/);
  });

  it("404s an applicant the store does not know", async () => {
    const agent = await deleteAgent(undefined, 0);
    expect((await agent.delete("/api/applicants/1")).status).toBe(404);
  });
});

describe("interview suggestions route", () => {
  function createFakeSuggestionStore(result?: InterviewSuggestions) {
    const calls: Array<{
      applicantId: number;
      typeName: string;
      locationId: number;
      days: number;
      now: Date;
      pinnedStart?: Date;
      pinnedRoomId?: number;
    }> = [];
    const weekCalls: Array<{
      applicantId: number;
      typeName: string;
      locationId: number;
      weekOf?: string;
      now: Date;
    }> = [];
    let weekResult: AvailabilityCalendar | undefined;
    const store: SuggestionStore = {
      async suggest(input) {
        calls.push(input);
        return result;
      },
      async availabilityWeek(input) {
        weekCalls.push(input);
        return weekResult;
      },
    };
    return {
      store,
      calls,
      weekCalls,
      setWeekResult: (value: AvailabilityCalendar | undefined) => {
        weekResult = value;
      },
    };
  }

  function suggestions(): InterviewSuggestions {
    return {
      locationId: 1,
      durationMinutes: 60,
      days: 14,
      panel: [
        {
          employeeId: 2,
          firstName: "Ada",
          lastName: "Lovelace",
          namecode: "alovelace",
          roleName: "Software Team Leader",
          timeZone: null,
          reasons: ["Has not served on a panel yet"],
        },
      ],
      slots: [
        {
          scheduledAt: "2026-10-12T23:30:00.000Z",
          durationMinutes: 60,
          roomId: 1,
          roomName: "A1",
          warnings: [],
        },
      ],
      bestEffort: false,
      notes: [],
    };
  }

  function hoursRarStore() {
    const store = createFakeRarStore();
    store.options = async () => ({
      roles: [],
      locations: [
        {
          id: 1,
          name: "Sydney",
          timeZone: "Australia/Sydney",
          opensAt: "09:00:00",
          closesAt: "17:00:00",
          rooms: [{ id: 1, name: "A1" }],
        },
      ],
      statuses: [],
    });
    return store;
  }

  async function agentFor(
    store: SuggestionStore,
    role: SecurityRole = "recruiter",
    rarStore: RarStore = createFakeRarStore()
  ) {
    // Pin validation reads RAR hours and interview duration; inject both stores to avoid configured DB access.
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        suggestionStore: store,
        rarStore,
        interviewStore: createFakeInterviewStore(),
        roleLookup: roleLookupFor(role),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    return agent;
  }

  const PINNED_START = "2026-10-12T23:00:00.000Z";

  it("requires authentication", async () => {
    const { store } = createFakeSuggestionStore(suggestions());
    const response = await request(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        suggestionStore: store,
      })
    ).get("/api/applicants/1/interviews/technical/suggestions?locationId=1");
    expect(response.status).toBe(401);
  });

  it("is gated on manage:interviews", async () => {
    const { store } = createFakeSuggestionStore(suggestions());
    const agent = await agentFor(store, "user");
    const response = await agent.get(
      "/api/applicants/1/interviews/technical/suggestions?locationId=1"
    );
    expect(response.status).toBe(403);
  });

  it("returns the suggestion the store produced", async () => {
    const fixture = suggestions();
    const { store, calls } = createFakeSuggestionStore(fixture);
    const agent = await agentFor(store);
    // Use a location known to the fake store so pin validation reaches the search.
    const response = await agent.get(
      "/api/applicants/7/interviews/soft-skills/suggestions?locationId=2"
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual(fixture);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      applicantId: 7,
      typeName: "soft-skills",
      locationId: 2,
      days: 14,
    });
    expect(calls[0]!.now).toBeInstanceOf(Date);
  });

  it("needs a location, because the search runs against one", async () => {
    const { store, calls } = createFakeSuggestionStore(suggestions());
    const agent = await agentFor(store);
    const response = await agent.get("/api/applicants/1/interviews/technical/suggestions");
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/location/i);
    expect(calls).toHaveLength(0);
  });

  it("refuses an unknown interview type", async () => {
    const { store, calls } = createFakeSuggestionStore(suggestions());
    const agent = await agentFor(store);
    const response = await agent.get("/api/applicants/1/interviews/panel/suggestions?locationId=1");
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("404s when the applicant or the location is unknown", async () => {
    const { store } = createFakeSuggestionStore(undefined);
    const agent = await agentFor(store);
    const response = await agent.get(
      "/api/applicants/9/interviews/technical/suggestions?locationId=1"
    );
    expect(response.status).toBe(404);
  });

  it("pins the instant and the room through to the store", async () => {
    const { store, calls } = createFakeSuggestionStore(suggestions());
    const agent = await agentFor(store, "recruiter", hoursRarStore());
    const response = await agent.get(
      `/api/applicants/1/interviews/technical/suggestions?locationId=1&pinnedStart=${PINNED_START}&pinnedRoomId=1`
    );
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.pinnedStart).toBeInstanceOf(Date);
    expect(calls[0]!.pinnedStart!.toISOString()).toBe(PINNED_START);
    expect(calls[0]!.pinnedRoomId).toBe(1);
  });

  it("leaves the pins out when the caller set none", async () => {
    const { store, calls } = createFakeSuggestionStore(suggestions());
    const agent = await agentFor(store);
    await agent.get("/api/applicants/1/interviews/technical/suggestions?locationId=1");
    expect(calls[0]!.pinnedStart).toBeUndefined();
    expect(calls[0]!.pinnedRoomId).toBeUndefined();
  });

  it.each([
    ["an off-grid start", "2026-10-12T23:10:00.000Z", /hour or half hour/],
    ["a start before the location opens", "2026-10-12T21:00:00.000Z", /opens at/],
    ["a weekend start", "2026-10-16T23:00:00.000Z", /weekday/],
    ["a start that is not a date at all", "not-a-date", /valid date and time/],
  ])("refuses %s with the booking route's own wording", async (_label, pinnedStart, message) => {
    const { store, calls } = createFakeSuggestionStore(suggestions());
    const agent = await agentFor(store, "recruiter", hoursRarStore());
    const response = await agent.get(
      `/api/applicants/1/interviews/technical/suggestions?locationId=1&pinnedStart=${encodeURIComponent(pinnedStart)}`
    );
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(message);
    expect(calls).toHaveLength(0);
  });

  it("refuses a pinned room that is not at the location", async () => {
    const { store, calls } = createFakeSuggestionStore(suggestions());
    const agent = await agentFor(store, "recruiter", hoursRarStore());
    const response = await agent.get(
      "/api/applicants/1/interviews/technical/suggestions?locationId=1&pinnedRoomId=99"
    );
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/choose a room/i);
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["999999", 60],
    ["0", 1],
    ["-3", 1],
    ["not-a-number", 14],
    ["21", 21],
  ])("clamps ?days=%s to %s days", async (days, expected) => {
    const { store, calls } = createFakeSuggestionStore(suggestions());
    const agent = await agentFor(store);
    await agent.get(`/api/applicants/1/interviews/technical/suggestions?locationId=1&days=${days}`);
    expect(calls[0]!.days).toBe(expected);
  });
});

describe("availability calendar route", () => {
  function fakeStore(result?: AvailabilityCalendar) {
    const calls: Array<{
      applicantId: number;
      typeName: string;
      locationId: number;
      weekOf?: string;
      now: Date;
    }> = [];
    const store: SuggestionStore = {
      async suggest() {
        return undefined;
      },
      async availabilityWeek(input) {
        calls.push(input);
        return result;
      },
    };
    return { store, calls };
  }

  function calendar(): AvailabilityCalendar {
    return {
      locationId: 1,
      locationName: "Sydney",
      timeZone: "Australia/Sydney",
      durationMinutes: 60,
      weekStart: "2026-10-12",
      weekEnd: "2026-10-16",
      hours: ["10:00"],
      days: ["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16"].map(
        (date, index) => ({
          date,
          weekday: index + 1,
          blocks: [
            {
              start: `${date}T00:00:00.000Z`,
              hour: "10:00",
              count: index,
              applicantBusy: false,
              busyRoomIds: [],
              panelists: [],
            },
          ],
        })
      ),
      rooms: [{ id: 1, name: "A1" }],
      notes: [],
    };
  }

  async function agentFor(store: SuggestionStore, role: SecurityRole = "recruiter") {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        suggestionStore: store,
        roleLookup: roleLookupFor(role),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    return agent;
  }

  it("requires authentication", async () => {
    const { store } = fakeStore(calendar());
    const response = await request(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        suggestionStore: store,
      })
    ).get("/api/applicants/1/interviews/technical/availability-calendar?locationId=1");
    expect(response.status).toBe(401);
  });

  it("is gated on manage:interviews", async () => {
    const { store } = fakeStore(calendar());
    const agent = await agentFor(store, "user");
    const response = await agent.get(
      "/api/applicants/1/interviews/technical/availability-calendar?locationId=1"
    );
    expect(response.status).toBe(403);
  });

  it("requires a location", async () => {
    const { store, calls } = fakeStore(calendar());
    const agent = await agentFor(store);
    const response = await agent.get(
      "/api/applicants/1/interviews/technical/availability-calendar"
    );
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/location/i);
    expect(calls).toHaveLength(0);
  });

  it("rejects a week that is not a date", async () => {
    const { store, calls } = fakeStore(calendar());
    const agent = await agentFor(store);
    const response = await agent.get(
      "/api/applicants/1/interviews/technical/availability-calendar?locationId=1&weekOf=nextweek"
    );
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("404s an applicant or location the store does not know", async () => {
    const { store } = fakeStore(undefined);
    const agent = await agentFor(store);
    const response = await agent.get(
      "/api/applicants/1/interviews/technical/availability-calendar?locationId=1"
    );
    expect(response.status).toBe(404);
  });

  it("passes the round and the week through, and returns the sheet", async () => {
    const { store, calls } = fakeStore(calendar());
    const agent = await agentFor(store);
    const response = await agent.get(
      "/api/applicants/4/interviews/soft-skills/availability-calendar?locationId=2&weekOf=2026-10-14"
    );
    expect(response.status).toBe(200);
    expect(response.body.weekStart).toBe("2026-10-12");
    expect(calls[0]).toMatchObject({
      applicantId: 4,
      typeName: "soft-skills",
      locationId: 2,
      weekOf: "2026-10-14",
    });
  });

  it("leaves the week unset when none is asked for - the store's current week", async () => {
    const { store, calls } = fakeStore(calendar());
    const agent = await agentFor(store);
    await agent.get("/api/applicants/1/interviews/technical/availability-calendar?locationId=1");
    expect(calls[0]!.weekOf).toBeUndefined();
  });

  it("rejects an unknown interview type", async () => {
    const { store, calls } = fakeStore(calendar());
    const agent = await agentFor(store);
    const response = await agent.get(
      "/api/applicants/1/interviews/panel/availability-calendar?locationId=1"
    );
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe("SPA serving", () => {
  it("serves the built SPA shell for client-side routes", async () => {
    const distIndex = new URL("../../../../client/dist/index.html", import.meta.url).pathname;
    if (!existsSync(distIndex)) return;
    const response = await request(
      createApp({ organisationStore: delegatedSdgScopeFixture(), databaseCheck: async () => true })
    ).get("/applicants");
    expect(response.status).toBe(200);
    expect(response.text).toContain('<div id="app"></div>');
  });

  it("serves the SPA shell at / when the client is built, and never for /api routes", async () => {
    const distIndex = new URL("../../../../client/dist/index.html", import.meta.url).pathname;
    if (existsSync(distIndex)) {
      const root = await request(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          databaseCheck: async () => true,
        })
      ).get("/");
      expect(root.status).toBe(200);
      expect(root.text).toContain('<div id="app">');
    }

    const unknownApi = await request(
      createApp({ organisationStore: delegatedSdgScopeFixture(), databaseCheck: async () => true })
    ).get("/api/nope");
    expect(unknownApi.status).toBe(404);
    expect(unknownApi.text).not.toContain('<div id="app">');
  });
});

function createFakeEmployeeStore(): EmployeeStore & { audit: string[] } {
  let nextId = 1;
  const records: Array<Record<string, unknown>> = [];
  const audit: string[] = [];
  return {
    audit,
    async listDisciplineLeadOptions() {
      return [];
    },
    async list() {
      return records;
    },
    async options() {
      return {
        teams: [{ id: 1, name: "Alpha" }],
        roles: [{ id: 1, name: "Engineer" }],
        locations: [{ id: 1, name: "Sydney" }],
        competencies: [],
      };
    },
    async create(input: EmployeeInput, username: string) {
      const employee = {
        id: nextId++,
        ...input,
        teamName: null,
        roleName: null,
        competencyId: null,
        competencyName: null,
        locationName: null,
        securityRole: null,
        disabled: false,
        themeScheme: "corporate" as ThemeScheme,
        themeMode: "system" as ThemeMode,
      };
      records.push(employee);
      audit.push(`created:${employee.id}:${username}`);
      return employee;
    },
    async update(id: number, input: EmployeeInput, username: string) {
      const employee = records.find((record) => record.id === id);
      if (!employee) return undefined;
      Object.assign(employee, input);
      audit.push(`updated:${id}:${username}`);
      return employee;
    },
    async remove(id: number, username: string) {
      const index = records.findIndex((record) => record.id === id);
      if (index < 0) return "not_found" as const;
      records.splice(index, 1);
      audit.push(`deleted:${id}:${username}`);
      return "removed" as const;
    },
    async history(id: number) {
      const employee = records.find((record) => record.id === id);
      if (!employee) return undefined;
      return audit
        .filter((entry) => entry.split(":")[1] === String(id))
        .map((entry) => ({
          type: entry.split(":")[0] as "created" | "updated" | "deleted",
          occurredAt: new Date(0).toISOString(),
          description: entry,
          changedBy: entry.split(":")[2] ?? null,
          changedByEmployeeId: null,
          details: [] as string[],
        }));
    },
    async findById(id: number) {
      const employee = records.find((record) => record.id === id);
      return employee
        ? {
            id: Number(employee.id),
            firstName: String(employee.firstName),
            lastName: String(employee.lastName),
            securityRole: (employee.securityRole as SecurityRole) ?? "user",
            roleId: employee.roleId == null ? null : Number(employee.roleId),
          }
        : undefined;
    },
    async findByNamecode(namecode: string) {
      const employee = records.find((record) => record.namecode === namecode);
      return employee
        ? {
            id: Number(employee.id),
            firstName: String(employee.firstName),
            lastName: String(employee.lastName),
            securityRole: (employee.securityRole as SecurityRole) ?? "user",
            themeScheme: (employee.themeScheme as ThemeScheme) ?? "corporate",
            themeMode: (employee.themeMode as ThemeMode) ?? "system",
          }
        : undefined;
    },
    async setSecurityRole(
      id: number,
      securityRole: SecurityRole | null,
      username: string,
      replacement?: SecurityAccessUpdate
    ) {
      const employee = records.find((record) => record.id === id);
      if (!employee) return undefined;
      employee.securityRole = securityRole;
      employee.specialistAssignments = securityRole
        ? (replacement?.specialistAssignments ?? employee.specialistAssignments)
        : [];
      audit.push(`security_role_changed:${id}:${username}`);
      return employee;
    },
    async setDisabled(id: number, disabled: boolean, username: string) {
      const employee = records.find((record) => record.id === id);
      if (!employee) return undefined;
      employee.disabled = disabled;
      audit.push(`${disabled ? "disabled" : "enabled"}:${id}:${username}`);
      return employee;
    },
    async setTheme(id: number, scheme: ThemeScheme, mode: ThemeMode, username: string) {
      const employee = records.find((record) => record.id === id);
      if (!employee) return undefined;
      employee.themeScheme = scheme;
      employee.themeMode = mode;
      audit.push(`theme_changed:${id}:${username}`);
      return employee;
    },
  };
}

describe("RAR status colours", () => {
  function statusStore() {
    let record = {
      id: 1,
      name: "Custom status",
      sortOrder: 1,
      stage: "in_progress",
      color: "#123456",
    };
    return {
      async createStatus(input: Record<string, unknown>) {
        record = { ...record, ...input };
        return record;
      },
      async updateStatus(_id: number, input: Record<string, unknown>) {
        record = { ...record, ...input };
        return record;
      },
      async list() {
        return { statuses: [record] };
      },
    } as unknown as AdminStore;
  }
  async function statusAgent(role: SecurityRole = "admin") {
    const agent = request.agent(
      createApp({
        authenticate: administratorUser,
        adminStore: statusStore(),
        roleLookup: roleLookupFor(role),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });
    return agent;
  }
  it.each(["post", "patch"] as const)(
    "persists a chosen hex colour on %s and returns it on reload",
    async (method) => {
      const agent = await statusAgent();
      const saved = await agent[method](
        `/api/admin/statuses${method === "patch" ? "/1" : ""}`
      ).send({ name: "Renamed status", sortOrder: 2, stage: "end", color: "#aB12Ef" });
      expect(saved.status).toBe(method === "post" ? 201 : 200);
      expect(saved.body.color).toBe("#aB12Ef");
      expect((await agent.get("/api/admin")).body.statuses[0].color).toBe("#aB12Ef");
    }
  );
  it.each(["red", "#abc", "#12345678", "", null, 123, "#12zz56", " #123456"])(
    "rejects invalid colour %j on create and update",
    async (color) => {
      const agent = await statusAgent();
      for (const method of ["post", "patch"] as const) {
        const result = await agent[method](
          `/api/admin/statuses${method === "patch" ? "/1" : ""}`
        ).send({ name: "Custom status", sortOrder: 1, color });
        expect(result.status).toBe(400);
      }
      expect((await agent.get("/api/admin")).body.statuses[0].color).toBe("#123456");
    }
  );
  it("preserves colour when a legacy update omits it", async () => {
    const agent = await statusAgent();
    const result = await agent
      .patch("/api/admin/statuses/1")
      .send({ name: "Renamed", sortOrder: 2 });
    expect(result.status).toBe(200);
    expect(result.body.color).toBe("#123456");
  });
  it.each(["user", "recruiter", "manager"] as const)(
    "does not let %s change status colours",
    async (role) => {
      const agent = await statusAgent(role);
      const result = await agent
        .patch("/api/admin/statuses/1")
        .send({ name: "Custom status", sortOrder: 1, color: "#abcdef" });
      expect(result.status).toBe(403);
    }
  );
});

describe("RAR routes", () => {
  it("requires authentication to list RARs", async () => {
    const response = await request(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        rarStore: createFakeRarStore(),
        roleLookup: roleLookupFor("recruiter"),
      })
    ).get("/api/rars");
    expect(response.status).toBe(401);
  });

  it("returns dynamic RAR options to authenticated users", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        rarStore: createFakeRarStore(),
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.get("/api/rar-options");
    expect(response.status).toBe(200);
    expect(response.body.roles[0].title).toBe("Software Engineer");
    expect(response.body.locations[0].name).toBe("Sydney");
    expect(response.body.statuses[0].name).toBe("Draft");
    expect(response.body.statuses[0].stage).toBe("in_progress");
  });

  it("validates RAR input", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        rarStore: createFakeRarStore(),
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.post("/api/rars").send({
      orgUnitId: 1,
      hiringManagerEmployeeId: 42,
      recruiterEmployeeIds: [42],
      link: "https://example.test",
      req: "REQ-1",
      roleId: 1,
      quantity: 0,
      locationId: 1,
      statusId: 1,
    });
    expect(response.status).toBe(400);
  });

  it.each([1.5, 100])("rejects an invalid quantity of %s", async (quantity) => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        rarStore: createFakeRarStore(),
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.post("/api/rars").send({
      orgUnitId: 1,
      hiringManagerEmployeeId: 42,
      recruiterEmployeeIds: [42],
      link: "https://example.test/rar-invalid-quantity",
      roleId: 1,
      quantity,
      locationId: 1,
      statusId: 1,
    });
    expect(response.status).toBe(400);
  });

  it("allows a RAR to be created without a REQ number", async () => {
    const store = createFakeRarStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        rarStore: store,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.post("/api/rars").send({
      orgUnitId: 1,
      hiringManagerEmployeeId: 42,
      recruiterEmployeeIds: [42],
      link: "https://example.test/rar-no-req",
      roleId: 1,
      quantity: 1,
      locationId: 1,
      statusId: 1,
    });
    expect(response.status).toBe(201);
    expect(response.body.req).toBeNull();
  });

  it("treats Why and Notes as optional and persists them when provided", async () => {
    const store = createFakeRarStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        rarStore: store,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const bare = await agent.post("/api/rars").send({
      orgUnitId: 1,
      hiringManagerEmployeeId: 42,
      recruiterEmployeeIds: [42],
      link: "https://example.test/rar-bare",
      req: "REQ-1",
      roleId: 1,
      quantity: 1,
      locationId: 1,
      statusId: 1,
    });
    expect(bare.status).toBe(201);
    expect(bare.body.why).toBeNull();
    expect(bare.body.notes).toBeNull();

    const filled = await agent.post("/api/rars").send({
      orgUnitId: 1,
      hiringManagerEmployeeId: 42,
      recruiterEmployeeIds: [42],
      link: "https://example.test/rar-filled",
      req: "REQ-2",
      roleId: 1,
      quantity: 1,
      locationId: 1,
      statusId: 1,
      why: "  Backfill role  ",
      notes: "  URGENT: needs a clearance check.  ",
    });
    expect(filled.status).toBe(201);
    expect(filled.body.why).toBe("Backfill role");
    expect(filled.body.notes).toBe("URGENT: needs a clearance check.");

    const listed = await agent.get("/api/rars");
    expect(listed.status).toBe(200);
    const row = listed.body.find((record: { id: number }) => record.id === filled.body.id);
    expect(row.why).toBe("Backfill role");
    expect(row.notes).toBe("URGENT: needs a clearance check.");
  });

  it("rejects a Why or Notes that exceeds its length limit", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        rarStore: createFakeRarStore(),
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const tooLongWhy = await agent.post("/api/rars").send({
      orgUnitId: 1,
      hiringManagerEmployeeId: 42,
      recruiterEmployeeIds: [42],
      link: "https://example.test/rar-long-why",
      roleId: 1,
      quantity: 1,
      locationId: 1,
      statusId: 1,
      why: "w".repeat(1001),
    });
    expect(tooLongWhy.status).toBe(400);

    const tooLongNotes = await agent.post("/api/rars").send({
      orgUnitId: 1,
      hiringManagerEmployeeId: 42,
      recruiterEmployeeIds: [42],
      link: "https://example.test/rar-long-notes",
      roleId: 1,
      quantity: 1,
      locationId: 1,
      statusId: 1,
      notes: "n".repeat(2001),
    });
    expect(tooLongNotes.status).toBe(400);
  });

  it("blocks RAR deletion while any applicant is attached", async () => {
    const rarStore = createFakeRarStore();
    const applicantStore = createFakeApplicantStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        rarStore,
        applicantStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const created = await agent.post("/api/rars").send({
      orgUnitId: 1,
      hiringManagerEmployeeId: 42,
      recruiterEmployeeIds: [42],
      link: "https://example.test/rar-deletion",
      req: "REQ-D",
      roleId: 1,
      quantity: 1,
      locationId: 1,
      statusId: 1,
    });
    expect(created.status).toBe(201);

    let response = await agent.delete("/api/rars/1");
    expect(response.status).toBe(204);
    expect(rarStore.audit).toEqual(["created:1:jdoe", "deleted:1:jdoe"]);

    applicantStore.countFor = () => 1;
    response = await agent.delete("/api/rars/1");
    expect(response.status).toBe(409);
    expect(response.body.error).toBe("This RAR has 1 applicant attached and can't be deleted.");
    expect(rarStore.audit).toEqual(["created:1:jdoe", "deleted:1:jdoe"]);

    applicantStore.countFor = () => 3;
    response = await agent.delete("/api/rars/1");
    expect(response.status).toBe(409);
    expect(response.body.error).toBe("This RAR has 3 applicants attached and can't be deleted.");
  });

  it("creates, updates, lists, and deletes RARs with audit events", async () => {
    const store = createFakeRarStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        rarStore: store,
        applicantStore: createFakeApplicantStore(),
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    const input = {
      orgUnitId: 1,
      hiringManagerEmployeeId: 42,
      recruiterEmployeeIds: [42],
      link: "https://example.test/rar-1",
      req: "REQ-1",
      roleId: 1,
      quantity: 2,
      locationId: 1,
      statusId: 1,
      why: "Fill the pipeline",
      notes: "Priority request",
    };
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const created = await agent.post("/api/rars").send(input);
    expect(created.status).toBe(201);
    expect(created.body.createdBy).toBe("jdoe");
    expect(created.body.why).toBe("Fill the pipeline");
    expect(created.body.notes).toBe("Priority request");

    const updated = await agent
      .patch(`/api/rars/${created.body.id}`)
      .send({ ...input, quantity: 3, why: "Fill the pipeline fast" });
    expect(updated.status).toBe(200);
    expect(updated.body.quantity).toBe(3);
    expect(updated.body.why).toBe("Fill the pipeline fast");
    expect((await agent.get("/api/rars")).body).toHaveLength(1);

    expect((await agent.delete(`/api/rars/${created.body.id}`)).status).toBe(204);
    expect(store.audit).toEqual(["created:1:jdoe", "updated:1:jdoe", "deleted:1:jdoe"]);
  });
});

describe("applicant routes", () => {
  it("preserves an explicit applicant identity when attaching a new application", async () => {
    const applicantStore = createFakeApplicantStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        applicantStore,
        employeeStore: createFakeEmployeeStore(),
        roleLookup: roleLookupFor("recruiter"),
        homeActionStore: unusedHomeActionStore,
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" }).expect(200);
    const input = {
      applicantProfileId: 77,
      firstName: "Ada",
      lastName: "Applicant",
      currentOrganisation: "Acme",
      currentRole: "Engineer",
      education: "Degree",
      defenceClearance: "No/None Stated",
      clearanceHeld: null,
      itarEligible: true,
      defenceExperience: "None",
      suitability: "high",
    };
    await agent.post("/api/rars/1/applicants").send(input).expect(201);
    expect(applicantStore.createdInputs).toEqual([input]);
  });

  it.each([null, 0, -1, 1.5, "77", Number.MAX_SAFE_INTEGER + 1, {}, []])(
    "rejects malformed applicant identity %j without creating an application",
    async (applicantProfileId) => {
      const applicantStore = createFakeApplicantStore();
      const agent = request.agent(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          authenticate: authenticatedUser,
          applicantStore,
          employeeStore: createFakeEmployeeStore(),
          roleLookup: roleLookupFor("recruiter"),
          homeActionStore: unusedHomeActionStore,
        })
      );
      await agent
        .post("/api/auth/login")
        .send({ username: "jdoe", password: "secret" })
        .expect(200);
      await agent
        .post("/api/rars/1/applicants")
        .send({
          applicantProfileId,
          firstName: "Ada",
          lastName: "Applicant",
          currentOrganisation: "Acme",
          currentRole: "Engineer",
          education: "Degree",
          defenceClearance: "No/None Stated",
          clearanceHeld: null,
          itarEligible: true,
          defenceExperience: "None",
          suitability: "high",
        })
        .expect(400);
      expect(applicantStore.createdInputs).toEqual([]);
    }
  );

  it("refuses identity relinking through an application update", async () => {
    const applicantStore = createFakeApplicantStore();
    const updates: unknown[] = [];
    applicantStore.update = async (_id, input) => {
      updates.push(input);
      return { id: 1 };
    };
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        applicantStore,
        employeeStore: createFakeEmployeeStore(),
        roleLookup: roleLookupFor("recruiter"),
        homeActionStore: unusedHomeActionStore,
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" }).expect(200);
    await agent
      .patch("/api/applicants/1")
      .send({
        applicantProfileId: 77,
        firstName: "Ada",
        lastName: "Applicant",
        currentOrganisation: "Acme",
        currentRole: "Engineer",
        education: "Degree",
        defenceClearance: "No/None Stated",
        clearanceHeld: null,
        itarEligible: true,
        defenceExperience: "None",
        suitability: "high",
      })
      .expect(400);
    expect(updates).toEqual([]);
  });

  it.each([
    [404, "Applicant not found."],
    [409, "This applicant already has an application on this RAR."],
  ] as const)(
    "reports an expected application identity failure as %s instead of a database 500",
    async (status, message) => {
      const applicantStore = createFakeApplicantStore();
      applicantStore.create = async () => {
        throw new ApplicantIdentityError(status, message);
      };
      const agent = request.agent(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          authenticate: authenticatedUser,
          applicantStore,
          roleLookup: roleLookupFor("recruiter"),
        })
      );
      await agent
        .post("/api/auth/login")
        .send({ username: "jdoe", password: "secret" })
        .expect(200);
      await agent
        .post("/api/rars/1/applicants")
        .send({
          applicantProfileId: 77,
          firstName: "Ada",
          lastName: "Applicant",
          currentOrganisation: "Acme",
          currentRole: "Engineer",
          education: "Degree",
          defenceClearance: "No/None Stated",
          clearanceHeld: null,
          itarEligible: true,
          defenceExperience: "None",
          suitability: "high",
        })
        .expect(status, { error: message });
    }
  );

  it("mounts the applicant identity API with recruiter reads and manager-only employee linking", async () => {
    const candidate = {
      id: 71,
      firstName: "Ada",
      lastName: "Applicant",
      employeeId: null as number | null,
      employeeName: null as string | null,
      applicationCount: 0,
      applications: [],
    };
    const calls: string[] = [];
    const applicantProfileStore: ApplicantProfileStore = {
      list: async () => [candidate],
      get: async () => candidate,
      create: async () => candidate,
      update: async () => candidate,
      remove: async () => "has_applications",
      createOrLinkEmployee: async (id, input, username) => {
        calls.push(`${id}:${"employeeId" in input ? input.employeeId : "new"}:${username}`);
        candidate.employeeId = 9;
        candidate.employeeName = "Ada Employee";
        return { status: "linked", candidate };
      },
    };
    await request(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        applicantProfileStore,
        homeActionStore: unusedHomeActionStore,
      })
    )
      .get("/api/applicant-profiles")
      .expect(401);
    for (const role of ["user", "recruiter", "manager", "admin"] as const) {
      const agent = request.agent(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          authenticate: authenticatedUser,
          applicantProfileStore,
          employeeStore: createFakeEmployeeStore(),
          roleLookup: roleLookupFor(role),
          homeActionStore: unusedHomeActionStore,
        })
      );
      await agent
        .post("/api/auth/login")
        .send({ username: "jdoe", password: "secret" })
        .expect(200);
      await agent.get("/api/applicant-profiles").expect(role === "user" ? 403 : 200);
      await agent
        .post("/api/applicant-profiles/71/employee")
        .send({ employeeId: 9 })
        .expect(role === "manager" || role === "admin" ? 200 : 403);
      if (role === "manager" || role === "admin") {
        const detail = await agent.get("/api/applicant-profiles/71").expect(200);
        expect(detail.body).toMatchObject({ employeeId: 9, employeeName: "Ada Employee" });
      }
    }
    expect(calls).toEqual(["71:9:jdoe", "71:9:jdoe"]);
  });

  it("lists applicants for the applicant board", async () => {
    const applicantStore = createFakeApplicantStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        applicantStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const response = await agent.get("/api/applicants");

    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
  });

  it("requires complete applicant profile details", async () => {
    const applicantStore = createFakeApplicantStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        applicantStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const response = await agent.post("/api/rars/1/applicants").send({
      firstName: "Jane",
      lastName: "Doe",
      currentOrganisation: "Acme",
      currentRole: "Engineer",
    });

    expect(response.status).toBe(400);
    expect(applicantStore.createdInputs).toEqual([]);
  });

  it("creates an applicant without a workflow state", async () => {
    const applicantStore = createFakeApplicantStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        applicantStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const response = await agent.post("/api/rars/1/applicants").send({
      firstName: "Jane",
      lastName: "Doe",
      currentOrganisation: "Acme",
      currentRole: "Engineer",
      education: "Bachelor of Engineering",
      defenceClearance: "Yes",
      clearanceHeld: "Baseline",
      itarEligible: true,
      defenceExperience: "Experienced",
      suitability: "high",
    });

    expect(response.status).toBe(201);
    expect(applicantStore.createdInputs).toEqual([
      {
        firstName: "Jane",
        lastName: "Doe",
        currentOrganisation: "Acme",
        currentRole: "Engineer",
        education: "Bachelor of Engineering",
        defenceClearance: "Yes",
        clearanceHeld: "Baseline",
        itarEligible: true,
        defenceExperience: "Experienced",
        suitability: "high",
      },
    ]);
  });

  it("does not report applicant creation errors as LDAP failures", async () => {
    const applicantStore = createFakeApplicantStore();
    applicantStore.create = async () => {
      throw new Error("database unavailable");
    };
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        applicantStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const response = await agent.post("/api/rars/1/applicants").send({
      firstName: "Jane",
      lastName: "Doe",
      currentOrganisation: "Acme",
      currentRole: "Engineer",
      education: "Bachelor of Engineering",
      defenceClearance: "Yes",
      clearanceHeld: "Baseline",
      itarEligible: true,
      defenceExperience: "Experienced",
      suitability: "high",
    });

    expect(response.status).toBe(500);
    expect(response.body.error).toBe("Unable to complete the request. Please try again later.");
  });

  it("requires a clearance level for previously held or current clearances", async () => {
    const applicantStore = createFakeApplicantStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        applicantStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const response = await agent.post("/api/rars/1/applicants").send({
      firstName: "Jane",
      lastName: "Doe",
      currentOrganisation: "Acme",
      currentRole: "Engineer",
      education: "Bachelor of Engineering",
      defenceClearance: "Previously Held",
      itarEligible: true,
      defenceExperience: "Experienced",
    });

    expect(response.status).toBe(400);
    expect(applicantStore.createdInputs).toEqual([]);
  });

  it("rejects an invalid suitability score", async () => {
    const applicantStore = createFakeApplicantStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        applicantStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const response = await agent.post("/api/rars/1/applicants").send({
      firstName: "Jane",
      lastName: "Doe",
      currentOrganisation: "Acme",
      currentRole: "Engineer",
      education: "Bachelor of Engineering",
      defenceClearance: "No/None Stated",
      clearanceHeld: null,
      itarEligible: true,
      defenceExperience: "Experienced",
      suitability: "excellent",
    });

    expect(response.status).toBe(400);
    expect(applicantStore.createdInputs).toEqual([]);
  });

  it("allows applicants to move between workflow states", async () => {
    const applicantStore = createFakeApplicantStore();
    applicantStore.changeWorkflowState = async (_id, workflowStateId) => ({
      id: 1,
      workflowStateId,
    });
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        applicantStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const response = await agent
      .patch("/api/applicants/1/workflow-state")
      .send({ workflowStateId: 6 });

    expect(response.status).toBe(200);
    expect(response.body.workflowStateId).toBe(6);
  });

  describe("final-assessment read (GET /api/rars/:rarId/final-assessment)", () => {
    it("requires authentication", async () => {
      const response = await request(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          applicantStore: createFakeApplicantStore(),
        })
      ).get("/api/rars/1/final-assessment");
      expect(response.status).toBe(401);
    });

    it("rejects a non-integer RAR id with 400", async () => {
      const agent = request.agent(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          authenticate: authenticatedUser,
          applicantStore: createFakeApplicantStore(),
          roleLookup: roleLookupFor("manager"),
        })
      );
      await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
      const response = await agent.get("/api/rars/abc/final-assessment");
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("A valid RAR is required.");
    });

    it("returns the RAR's applicants with their round scores", async () => {
      const applicantStore = createFakeApplicantStore();
      applicantStore.finalAssessmentResult = [
        {
          id: 1,
          rarId: 9,
          applicantProfileId: 101,
          workflowStateId: 6,
          firstName: "Ada",
          lastName: "Lovelace",
          currentOrganisation: "Acme",
          currentRole: "Engineer",
          education: null,
          defenceClearance: null,
          clearanceHeld: null,
          itarEligible: null,
          defenceExperience: null,
          suitability: null,
          workflowStateName: "Offer",
          rarReq: "REQ-9",
          rarLink: null,
          technicalAverage: 4.5,
          softSkillsAverage: null,
          rounds: { technical: null, "soft-skills": null },
        },
      ];
      const agent = request.agent(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          authenticate: authenticatedUser,
          applicantStore,
          roleLookup: roleLookupFor("manager"),
        })
      );
      await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
      const response = await agent.get("/api/rars/9/final-assessment");
      expect(response.status).toBe(200);
      expect(response.body.applicants).toHaveLength(1);
      expect(response.body.applicants[0]).toMatchObject({
        id: 1,
        firstName: "Ada",
        technicalAverage: 4.5,
        softSkillsAverage: null,
      });
    });
  });

  describe("bulk workflow-state move (POST /api/rars/:rarId/applicants/workflow-state)", () => {
    async function bulkAgent(
      applicantStore = createFakeApplicantStore(),
      role: SecurityRole = "recruiter"
    ) {
      const agent = request.agent(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          authenticate: authenticatedUser,
          applicantStore,
          roleLookup: roleLookupFor(role),
        })
      );
      await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
      return { agent, applicantStore };
    }

    it("requires authentication", async () => {
      const response = await request(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          applicantStore: createFakeApplicantStore(),
        })
      )
        .post("/api/rars/1/applicants/workflow-state")
        .send({ applicantIds: [1], workflowStateId: 6 });
      expect(response.status).toBe(401);
    });

    it("blocks a plain user with 403", async () => {
      const { agent } = await bulkAgent(undefined, "user");
      const response = await agent.post("/api/rars/1/applicants/workflow-state").send({
        applicantIds: [1],
        workflowStateId: 6,
      });
      expect(response.status).toBe(403);
    });

    it("rejects an empty applicant list with 400", async () => {
      const { agent, applicantStore } = await bulkAgent();
      const response = await agent.post("/api/rars/1/applicants/workflow-state").send({
        applicantIds: [],
        workflowStateId: 6,
      });
      expect(response.status).toBe(400);
      expect(applicantStore.bulkCalls).toEqual([]);
    });

    it("rejects a workflow state that does not exist with 400", async () => {
      const { agent, applicantStore } = await bulkAgent();
      const response = await agent.post("/api/rars/1/applicants/workflow-state").send({
        applicantIds: [1],
        workflowStateId: 99,
      });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("The requested workflow state does not exist.");
      expect(applicantStore.bulkCalls).toEqual([]);
    });

    it("returns 404 when the RAR does not exist", async () => {
      const applicantStore = createFakeApplicantStore();
      applicantStore.bulkResult = undefined;
      const { agent } = await bulkAgent(applicantStore);
      const response = await agent.post("/api/rars/999/applicants/workflow-state").send({
        applicantIds: [1],
        workflowStateId: 6,
      });
      expect(response.status).toBe(404);
      expect(response.body.error).toBe("RAR not found.");
    });

    it("rejects applicants that are not on the RAR with 400 and moves nothing", async () => {
      const applicantStore = createFakeApplicantStore();
      applicantStore.bulkResult = { changed: [], notOnRar: [7] };
      const { agent } = await bulkAgent(applicantStore);
      const response = await agent.post("/api/rars/1/applicants/workflow-state").send({
        applicantIds: [1, 7],
        workflowStateId: 6,
      });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("1 applicant does not belong to this RAR.");
      // Membership validation belongs to the store; the route must forward both ids.
      expect(applicantStore.bulkCalls[0]).toEqual({
        rarId: 1,
        applicantIds: [1, 7],
        workflowStateId: 6,
      });
    });

    it("moves the selection and echoes the refreshed applicant list", async () => {
      const applicantStore = createFakeApplicantStore();
      applicantStore.bulkResult = { changed: [1, 2], notOnRar: [] };
      applicantStore.listByRar = async () => [{ id: 1 }, { id: 2 }];
      const { agent } = await bulkAgent(applicantStore);
      const response = await agent.post("/api/rars/1/applicants/workflow-state").send({
        applicantIds: [1, 2],
        workflowStateId: 6,
      });
      expect(response.status).toBe(200);
      expect(response.body).toEqual([{ id: 1 }, { id: 2 }]);
      expect(applicantStore.bulkCalls).toEqual([
        { rarId: 1, applicantIds: [1, 2], workflowStateId: 6 },
      ]);
    });
  });

  it("returns an applicant's workflow history", async () => {
    const applicantStore = createFakeApplicantStore();
    applicantStore.history = async () => [
      {
        id: 1,
        action: "created",
        changedBy: "jdoe",
        changedAt: "2026-09-01T00:00:00.000Z",
        details: {},
      },
      {
        id: 2,
        action: "workflow_state_changed",
        changedBy: "jdoe",
        changedAt: "2026-09-02T00:00:00.000Z",
        details: {
          before: { workflowStateId: 1 },
          after: { workflowStateId: 2 },
        },
      },
    ];
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        applicantStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const response = await agent.get("/api/applicants/1/history");

    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(2);
    expect(response.body[1]).toMatchObject({
      action: "workflow_state_changed",
      details: {
        before: { workflowStateId: 1 },
        after: { workflowStateId: 2 },
      },
    });
  });

  it("rejects a history request for an unknown applicant", async () => {
    const applicantStore = createFakeApplicantStore();
    applicantStore.history = async () => [];
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        applicantStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const response = await agent.get("/api/applicants/99/history");

    expect(response.status).toBe(404);
    expect(response.body.error).toMatch(/not found/i);
  });

  it("schedules an interview with a panel of at least two", async () => {
    const interviewStore = createFakeInterviewStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        availabilityStore: emptyAvailabilityStore(),
        authenticate: authenticatedUser,
        applicantStore: visibleBookingApplicantStore(),
        rarStore: createFakeRarStore(),
        interviewStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const response = await agent.post("/api/applicants/1/interviews/technical").send({
      scheduledAt: "2026-09-01T09:30:00.000Z",
      locationId: 1,
      roomId: 1,
      panelMemberIds: [2, 3],
    });

    expect(response.status).toBe(201);
    expect(interviewStore.interviews).toHaveLength(1);
    expect(interviewStore.interviews[0]).toMatchObject({
      rarApplicantId: 1,
      interviewType: "technical",
      locationId: 1,
    });
  });

  it("lists and updates an existing scheduled interview", async () => {
    const interviewStore = createFakeInterviewStore();
    await interviewStore.create(
      1,
      "technical",
      {
        scheduledAt: "2026-09-01T09:30:00.000Z",
        locationId: 1,
        roomId: 1,
        panelMemberIds: [2, 3],
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        availabilityStore: emptyAvailabilityStore(),
        authenticate: authenticatedUser,
        applicantStore: visibleBookingApplicantStore(),
        rarStore: createFakeRarStore(),
        interviewStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    expect((await agent.get("/api/rars/1/interviews")).body).toHaveLength(1);
    expect((await agent.get("/api/applicants/1/interviews/technical")).body.roomName).toBe("A1");
    const response = await agent.patch("/api/applicants/1/interviews/technical").send({
      scheduledAt: "2026-09-02T10:00:00.000Z",
      locationId: 2,
      roomId: 3,
      panelMemberIds: [2, 3],
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ locationId: 2, roomId: 3, roomName: "B2" });
    expect(response.body.panelMembers).toHaveLength(2);
  });

  it("rejects an interview with more than nine panel members", async () => {
    const interviewStore = createFakeInterviewStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        availabilityStore: emptyAvailabilityStore(),
        authenticate: authenticatedUser,
        rarStore: createFakeRarStore(),
        interviewStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const response = await agent.post("/api/applicants/1/interviews/soft-skills").send({
      scheduledAt: "2026-09-01T09:30:00.000Z",
      locationId: 1,
      roomId: 1,
      panelMemberIds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    });

    expect(response.status).toBe(400);
    expect(interviewStore.interviews).toEqual([]);
  });

  it("rejects interview creation and updates from authenticated non-admins", async () => {
    const interviewStore = createFakeInterviewStore();
    await interviewStore.create(
      1,
      "technical",
      {
        scheduledAt: "2026-09-01T09:30:00.000Z",
        locationId: 1,
        roomId: 1,
        panelMemberIds: [2],
      },
      "admin"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        availabilityStore: emptyAvailabilityStore(),
        authenticate: authenticatedUser,
        interviewStore,
        adminStore: {} as AdminStore,
        roleLookup: roleLookupFor("user"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const body = {
      scheduledAt: "2026-09-02T10:00:00.000Z",
      locationId: 2,
      roomId: 3,
      panelMemberIds: [2],
    };
    const created = await agent.post("/api/applicants/1/interviews/soft-skills").send(body);
    expect(created.status).toBe(403);
    expect(created.body.error).toMatch(/permission/i);

    const updated = await agent.patch("/api/applicants/1/interviews/technical").send(body);
    expect(updated.status).toBe(403);
    expect(interviewStore.interviews).toHaveLength(1);
    expect(interviewStore.interviews[0]).toMatchObject({
      locationId: 1,
      roomId: 1,
      roomName: "A1",
    });
  });

  it("refuses to reschedule an interview once a panel member has published notes", async () => {
    const interviewStore = createFakeInterviewStore();
    await interviewStore.create(
      1,
      "technical",
      {
        scheduledAt: "2026-09-01T09:30:00.000Z",
        locationId: 1,
        roomId: 1,
        panelMemberIds: [2, 3],
      },
      "admin"
    );
    interviewStore.lockedInterviewIds.add(1);
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        availabilityStore: emptyAvailabilityStore(),
        authenticate: authenticatedUser,
        rarStore: createFakeRarStore(),
        interviewStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const response = await agent.patch("/api/applicants/1/interviews/technical").send({
      scheduledAt: "2026-09-02T10:00:00.000Z",
      locationId: 2,
      roomId: 3,
      panelMemberIds: [2, 3],
    });
    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/locked/);
    expect(interviewStore.interviews[0]).toMatchObject({
      locationId: 1,
      roomId: 1,
      roomName: "A1",
    });
  });

  it("refuses to create an interview for a type whose notes are already published", async () => {
    const interviewStore = createFakeInterviewStore();
    await interviewStore.create(
      1,
      "technical",
      {
        scheduledAt: "2026-09-01T09:30:00.000Z",
        locationId: 1,
        roomId: 1,
        panelMemberIds: [2],
      },
      "admin"
    );
    interviewStore.lockedInterviewIds.add(1);
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        availabilityStore: emptyAvailabilityStore(),
        authenticate: authenticatedUser,
        rarStore: createFakeRarStore(),
        interviewStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const response = await agent.post("/api/applicants/1/interviews/technical").send({
      scheduledAt: "2026-09-03T11:00:00.000Z",
      locationId: 2,
      roomId: 2,
      panelMemberIds: [2, 3],
    });
    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/published/);
    expect(interviewStore.interviews).toHaveLength(1);
  });
});

describe("applicant notes routes", () => {
  const note = (over: Partial<ApplicantNote> = {}): ApplicantNote => ({
    id: 1,
    applicantId: 1,
    body: "Strong CV, worth a technical round.",
    employeeId: 1,
    authorName: "Jane Doe",
    createdAt: "2026-10-15T04:05:00.000Z",
    editedAt: null,
    ...over,
  });

  function createFakeNoteStore(): ApplicantNoteStore & {
    notes: ApplicantNote[];
    created: Array<{ applicantId: number; body: string; username: string }>;
    updated: Array<{ id: number; body: string; username: string }>;
    removed: Array<{ id: number; username: string }>;
    createResult: ApplicantNote | undefined;
    updateResult: NoteWriteResult;
    removeResult: NoteDeleteResult;
  } {
    const created: Array<{ applicantId: number; body: string; username: string }> = [];
    const updated: Array<{ id: number; body: string; username: string }> = [];
    const removed: Array<{ id: number; username: string }> = [];
    return {
      notes: [],
      created,
      updated,
      removed,
      createResult: note(),
      updateResult: { outcome: "ok", note: note() },
      removeResult: { outcome: "ok" },
      async list(applicantId) {
        return this.notes.filter((entry) => entry.applicantId === applicantId);
      },
      async create(applicantId, body, username) {
        created.push({ applicantId, body, username });
        return this.createResult;
      },
      async update(id, body, username) {
        updated.push({ id, body, username });
        return this.updateResult;
      },
      async remove(id, username) {
        removed.push({ id, username });
        return this.removeResult;
      },
      async clearForApplicant() {},
    };
  }

  async function notesAgent(store: ApplicantNoteStore, role: SecurityRole = "recruiter") {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        applicantStore: createFakeApplicantStore(),
        applicantNoteStore: store,
        roleLookup: roleLookupFor(role),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    return agent;
  }

  it("requires authentication", async () => {
    const response = await request(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        applicantNoteStore: createFakeNoteStore(),
      })
    ).get("/api/applicants/1/notes");
    expect(response.status).toBe(401);
  });

  it("lists one applicant's notes", async () => {
    const store = createFakeNoteStore();
    store.notes = [note(), note({ id: 2, applicantId: 7, body: "Different applicant." })];
    const agent = await notesAgent(store);
    const response = await agent.get("/api/applicants/1/notes");
    expect(response.status).toBe(200);
    expect(response.body).toEqual([note()]);
  });

  it("returns an empty thread rather than a 404 for an applicant with no notes", async () => {
    const response = await (await notesAgent(createFakeNoteStore())).get("/api/applicants/1/notes");
    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
  });

  it("rejects a non-numeric applicant id", async () => {
    const response = await (
      await notesAgent(createFakeNoteStore())
    ).get("/api/applicants/abc/notes");
    expect(response.status).toBe(400);
  });

  it("appends a note as the session user and echoes it back", async () => {
    const store = createFakeNoteStore();
    const agent = await notesAgent(store);
    const response = await agent
      .post("/api/applicants/1/notes")
      .send({ body: "  Phone screen booked.  " });
    expect(response.status).toBe(201);
    expect(response.body).toEqual(note());
    expect(store.created).toEqual([
      { applicantId: 1, body: "Phone screen booked.", username: "jdoe" },
    ]);
  });

  it("404s a note on an applicant that does not exist", async () => {
    const store = createFakeNoteStore();
    store.createResult = undefined;
    const response = await (
      await notesAgent(store)
    )
      .post("/api/applicants/999/notes")
      .send({ body: "x" });
    expect(response.status).toBe(404);
  });

  it.each([
    ["an empty body", ""],
    ["a whitespace-only body", "   \n  "],
    ["a body over the limit", "x".repeat(APPLICANT_NOTE_MAX_LENGTH + 1)],
  ])("refuses %s with 400 and writes nothing", async (_label, body) => {
    const store = createFakeNoteStore();
    const response = await (await notesAgent(store)).post("/api/applicants/1/notes").send({ body });
    expect(response.status).toBe(400);
    expect(store.created).toHaveLength(0);
  });

  it("refuses a non-string body", async () => {
    const store = createFakeNoteStore();
    const response = await (
      await notesAgent(store)
    )
      .post("/api/applicants/1/notes")
      .send({ body: 42 });
    expect(response.status).toBe(400);
    expect(store.created).toHaveLength(0);
  });

  it("edits a note and returns the updated copy", async () => {
    const store = createFakeNoteStore();
    store.updateResult = {
      outcome: "ok",
      note: note({ body: "Corrected.", editedAt: "2026-10-15T05:00:00.000Z" }),
    };
    const response = await (
      await notesAgent(store)
    )
      .patch("/api/applicant-notes/1")
      .send({ body: "Corrected." });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      body: "Corrected.",
      editedAt: "2026-10-15T05:00:00.000Z",
    });
    expect(store.updated).toEqual([{ id: 1, body: "Corrected.", username: "jdoe" }]);
  });

  it("403s an edit by someone who is not the author", async () => {
    const store = createFakeNoteStore();
    store.updateResult = { outcome: "forbidden" };
    const response = await (
      await notesAgent(store, "admin")
    )
      .patch("/api/applicant-notes/1")
      .send({ body: "Not mine." });
    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/note you wrote/);
  });

  it("404s an edit of a note that is gone", async () => {
    const store = createFakeNoteStore();
    store.updateResult = { outcome: "not_found" };
    const response = await (
      await notesAgent(store)
    )
      .patch("/api/applicant-notes/1")
      .send({ body: "Gone." });
    expect(response.status).toBe(404);
  });

  it("refuses an edit with an empty body", async () => {
    const store = createFakeNoteStore();
    const response = await (
      await notesAgent(store)
    )
      .patch("/api/applicant-notes/1")
      .send({ body: "   " });
    expect(response.status).toBe(400);
    expect(store.updated).toHaveLength(0);
  });

  it("deletes the author's own note with no content back", async () => {
    const store = createFakeNoteStore();
    const response = await (await notesAgent(store)).delete("/api/applicant-notes/1");
    expect(response.status).toBe(204);
    expect(response.text).toBe("");
    expect(store.removed).toEqual([{ id: 1, username: "jdoe" }]);
  });

  it("403s a delete by someone who is not the author", async () => {
    const store = createFakeNoteStore();
    store.removeResult = { outcome: "forbidden" };
    const response = await (await notesAgent(store, "manager")).delete("/api/applicant-notes/1");
    expect(response.status).toBe(403);
    expect(store.removed).toEqual([{ id: 1, username: "jdoe" }]);
  });

  it("404s a delete of a note that is gone", async () => {
    const store = createFakeNoteStore();
    store.removeResult = { outcome: "not_found" };
    expect((await (await notesAgent(store)).delete("/api/applicant-notes/1")).status).toBe(404);
  });

  it.each([
    ["POST", "/api/applicants/1/notes"],
    ["PATCH", "/api/applicant-notes/1"],
    ["DELETE", "/api/applicant-notes/1"],
  ])("403s a plain user on %s %s", async (method, path) => {
    const store = createFakeNoteStore();
    const agent = await notesAgent(store, "user");
    const request$ =
      method === "POST"
        ? agent.post(path)
        : method === "PATCH"
          ? agent.patch(path)
          : agent.delete(path);
    const response = await (method === "PATCH"
      ? request$.send({ body: "x" })
      : method === "POST"
        ? request$.send({ body: "x" })
        : request$);
    expect(response.status).toBe(403);
    expect(store.created.length + store.updated.length + store.removed.length).toBe(0);
  });
});

describe("interviews list scope (/api/interviews)", () => {
  async function agentWithRole(role: SecurityRole, interviewStore: InterviewStore) {
    const employeeStore = createFakeEmployeeStore();
    await employeeStore.create(
      {
        namecode: "jdoe",
        firstName: "Jane",
        lastName: "Doe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        rarStore: createFakeRarStore(),
        interviewStore,
        roleLookup: roleLookupFor(role),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    return agent;
  }

  it.each(["recruiter", "manager", "admin"] as SecurityRole[])(
    "shows a %s every interview in the system",
    async (role) => {
      const interviewStore = { ...createFakeInterviewStore(), listAll: async () => [] };
      const calls: string[] = [];
      const store = {
        ...interviewStore,
        listAll: async () => {
          calls.push("listAll");
          return [];
        },
        listByPanelMember: async () => {
          calls.push("listByPanelMember");
          return [];
        },
      };
      const response = await (await agentWithRole(role, store)).get("/api/interviews");
      expect(response.status).toBe(200);
      expect(calls).toEqual(["listAll"]);
    }
  );

  it("shows a plain user only the interviews they sit on", async () => {
    const calls: string[] = [];
    const store = {
      ...createFakeInterviewStore(),
      listAll: async () => {
        calls.push("listAll");
        return [];
      },
      listByPanelMember: async () => {
        calls.push("listByPanelMember");
        return [];
      },
    };
    const response = await (await agentWithRole("user", store)).get("/api/interviews");
    expect(response.status).toBe(200);
    expect(calls).toEqual(["listByPanelMember"]);
  });
});

describe("interview booking rules", () => {
  const OPEN_LOCATION = {
    id: 1,
    name: "Sydney",
    timeZone: "Australia/Sydney",
    opensAt: "09:00:00",
    closesAt: "17:00:00",
    rooms: [{ id: 1, name: "A1" }],
  };

  function businessHoursRarStore() {
    const store = createFakeRarStore();
    store.options = async () => ({
      roles: [{ id: 1, name: "Engineer", title: "Software Engineer" }],
      locations: [OPEN_LOCATION],
      statuses: [{ id: 1, name: "Draft", sortOrder: 1, stage: "in_progress" }],
    });
    return store;
  }

  const VALID_START = "2026-10-12T23:00:00.000Z";
  const OFF_GRID = "2026-10-12T23:10:00.000Z";
  const BEFORE_OPEN = "2026-10-12T21:00:00.000Z";
  const WEEKEND = "2026-10-16T23:00:00.000Z";

  function bookingAgent(
    overrides: {
      conflicts?: unknown;
      durationMinutes?: number;
      panelRequirements?: Array<{
        id: number;
        roleId: number;
        roleName: string | null;
        minCount: number;
      }>;
      eligibility?: (
        applicantId: number,
        panelMemberIds: number[]
      ) => { candidate: number[]; applicants: number[]; missing?: number[] };
      availability?: Record<number, { timeZone: string | null; slots: AvailabilitySlot[] }>;
    } = {}
  ) {
    const interviewStore = createFakeInterviewStore();
    if (overrides.conflicts) {
      interviewStore.conflicts = overrides.conflicts as never;
    }
    if (overrides.eligibility) {
      interviewStore.eligibility = overrides.eligibility;
    }
    const availabilityStore = availabilityStoreFor(overrides.availability ?? {});
    const applicantStore = visibleBookingApplicantStore();
    const duration = overrides.durationMinutes ?? 60;
    const panelRequirements = overrides.panelRequirements ?? [];
    interviewStore.interviewTypes = async () => [
      { id: 1, name: "technical", durationMinutes: duration, panelRequirements },
      { id: 2, name: "soft-skills", durationMinutes: duration, panelRequirements },
    ];
    const calls: Array<{ durationMinutes: number; ignoreInterviewId?: number }> = [];
    const originalFindConflicts = interviewStore.findConflicts.bind(interviewStore);
    interviewStore.findConflicts = async (input) => {
      calls.push({
        durationMinutes: input.durationMinutes,
        ignoreInterviewId: input.ignoreInterviewId,
      });
      return originalFindConflicts(input);
    };
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        availabilityStore,
        applicantStore,
        rarStore: businessHoursRarStore(),
        interviewStore,
        employeeStore: createFakeEmployeeStore(),
        homeActionStore: unusedHomeActionStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    return agent
      .post("/api/auth/login")
      .send({ username: "jdoe", password: "secret" })
      .then(() => ({ agent, interviewStore, calls, availabilityStore, applicantStore }));
  }

  function booking(over: Record<string, unknown> = {}) {
    return { scheduledAt: VALID_START, locationId: 1, roomId: 1, panelMemberIds: [2, 3], ...over };
  }

  it("accepts a grid start inside the location's business hours", async () => {
    const { agent } = await bookingAgent();
    const response = await agent.post("/api/applicants/1/interviews/technical").send(booking());
    expect(response.status).toBe(201);
  });

  it("asks about a single-panellist panel rather than refusing it, and books it once acknowledged", async () => {
    const { agent, interviewStore } = await bookingAgent();
    const response = await agent
      .post("/api/applicants/1/interviews/technical")
      .send(booking({ panelMemberIds: [2] }));
    expect(response.status).toBe(409);
    expect(response.body.warnings).toEqual([
      "This round would run with a single panellist - a panel of one gives no cross-check.",
    ]);
    expect(interviewStore.interviews).toHaveLength(0);

    const acknowledged = await agent
      .post("/api/applicants/1/interviews/technical")
      .send(booking({ panelMemberIds: [2], acknowledgeWarnings: true }));
    expect(acknowledged.status).toBe(201);
    expect(interviewStore.interviews).toHaveLength(1);
    expect(interviewStore.interviews[0]!.panelMembers.map((member) => member.id)).toEqual([2]);
  });

  it("still requires somebody on the panel", async () => {
    const { agent, interviewStore } = await bookingAgent();
    const response = await agent
      .post("/api/applicants/1/interviews/technical")
      .send(booking({ panelMemberIds: [] }));
    expect(response.status).toBe(400);
    expect(interviewStore.interviews).toHaveLength(0);
  });

  it.each(["post", "patch"] as const)(
    "rejects an orphan employee ID before an interview %s can write",
    async (method) => {
      const { agent, interviewStore, calls } = await bookingAgent({
        eligibility: () => ({ candidate: [], applicants: [], missing: [999] }),
      });
      if (method === "patch")
        await interviewStore.create(
          1,
          "technical",
          { scheduledAt: VALID_START, locationId: 1, roomId: 1, panelMemberIds: [2, 3] },
          "jdoe"
        );
      const before = JSON.stringify(interviewStore.interviews);
      const response = await agent[method]("/api/applicants/1/interviews/technical").send(
        booking({ panelMemberIds: [2, 999], acknowledgeWarnings: true })
      );
      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/existing employees/i);
      expect(JSON.stringify(interviewStore.interviews)).toBe(before);
      expect(calls).toEqual([]);
    }
  );

  it("refuses a start that is not on the hour or half hour", async () => {
    const { agent } = await bookingAgent();
    const response = await agent
      .post("/api/applicants/1/interviews/technical")
      .send(booking({ scheduledAt: OFF_GRID }));
    expect(response.status).toBe(400);
    expect(response.body.error).toContain("hour or half hour");
  });

  it.each([
    ["before the location opens", BEFORE_OPEN],
    ["on a weekend", WEEKEND],
  ])("refuses a start %s", async (_label, scheduledAt) => {
    const { agent } = await bookingAgent();
    const response = await agent
      .post("/api/applicants/1/interviews/technical")
      .send(booking({ scheduledAt }));
    expect(response.status).toBe(400);
  });

  it("refuses a location that does not exist", async () => {
    const { agent } = await bookingAgent();
    const response = await agent
      .post("/api/applicants/1/interviews/technical")
      .send(booking({ locationId: 99 }));
    expect(response.status).toBe(400);
    expect(response.body.error).toBe("A valid location is required.");
  });

  it("returns 409, naming the panellist, when they are already booked", async () => {
    const interviewStore = createFakeInterviewStore();
    interviewStore.conflicts = {
      applicantBooked: false,
      panel: [{ employeeId: 1, interviewId: 7, scheduledAt: "2026-10-12T23:15:00.000Z" }],
    } as never;
    const employeeStore = createFakeEmployeeStore();
    await employeeStore.create(
      {
        firstName: "Ada",
        lastName: "Lovelace",
        namecode: "alovelace",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "admin"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        availabilityStore: emptyAvailabilityStore(),
        authenticate: authenticatedUser,
        applicantStore: visibleBookingApplicantStore(),
        rarStore: businessHoursRarStore(),
        interviewStore,
        employeeStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const response = await agent.post("/api/applicants/1/interviews/technical").send(booking());
    expect(response.status).toBe(409);
    expect(response.body.error).toContain("Ada Lovelace");
    expect(interviewStore.interviews).toHaveLength(0);
  });

  it("returns 409 when the applicant already has an interview at that time", async () => {
    const { agent } = await bookingAgent({
      conflicts: { applicantBooked: true, panel: [] },
    });
    const response = await agent.post("/api/applicants/1/interviews/technical").send(booking());
    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/applicant already has another interview/);
  });

  it("checks a new booking against the interview type's duration setting", async () => {
    const { agent, calls } = await bookingAgent({ durationMinutes: 30 });
    await agent.post("/api/applicants/1/interviews/technical").send(booking());
    expect(calls[0]?.durationMinutes).toBe(30);
  });

  it("checks a reschedule against the duration the interview was booked with, ignoring itself", async () => {
    const { agent, interviewStore, calls } = await bookingAgent();
    await interviewStore.create(
      1,
      "technical",
      { scheduledAt: VALID_START, locationId: 1, roomId: 1, panelMemberIds: [2, 3] },
      "jdoe"
    );
    const response = await agent
      .patch("/api/applicants/1/interviews/technical")
      .send(booking({ scheduledAt: "2026-10-13T00:00:00.000Z" }));
    expect(response.status).toBe(200);
    expect(calls.at(-1)).toEqual({
      durationMinutes: 60,
      ignoreInterviewId: interviewStore.interviews[0]!.id,
    });
  });

  it("returns 409 with the soft warnings, and writes nothing, when a panellist is outside their week", async () => {
    const { agent, interviewStore } = await bookingAgent({
      availability: {
        2: {
          timeZone: "Australia/Sydney",
          slots: [{ id: 1, weekday: 2, startTime: "13:00:00", endTime: "17:00:00" }],
        },
      },
    });
    const response = await agent.post("/api/applicants/1/interviews/technical").send(booking());
    expect(response.status).toBe(409);
    expect(response.body.warnings).toEqual([
      "employee #2 will be working outside their nominated availability.",
    ]);
    expect(response.body.error).toContain("outside their nominated availability");
    expect(interviewStore.interviews).toHaveLength(0);
  });

  it("books the same slot once the warnings are acknowledged", async () => {
    const { agent, interviewStore } = await bookingAgent({
      availability: {
        2: {
          timeZone: "Australia/Sydney",
          slots: [{ id: 1, weekday: 2, startTime: "13:00:00", endTime: "17:00:00" }],
        },
      },
    });
    const response = await agent
      .post("/api/applicants/1/interviews/technical")
      .send({ ...booking(), acknowledgeWarnings: true });
    expect(response.status).toBe(201);
    expect(interviewStore.interviews).toHaveLength(1);
  });

  it("treats an empty nominated week as no opinion, not as never available", async () => {
    const { agent } = await bookingAgent({
      availability: { 2: { timeZone: "Australia/Sydney", slots: [] } },
    });
    const response = await agent.post("/api/applicants/1/interviews/technical").send(booking());
    expect(response.status).toBe(201);
  });

  it("warns when a soft-skills panel repeats someone from the technical panel", async () => {
    const { agent, interviewStore } = await bookingAgent();
    await interviewStore.create(
      1,
      "technical",
      { scheduledAt: VALID_START, locationId: 1, roomId: 1, panelMemberIds: [2, 3] },
      "jdoe"
    );
    const response = await agent
      .post("/api/applicants/1/interviews/soft-skills")
      .send(booking({ panelMemberIds: [2, 4] }));
    expect(response.status).toBe(409);
    expect(response.body.warnings[0]).toContain("also sat on this applicant's technical panel");
    expect(response.body.warnings[0]).toContain("employee #2");
    expect(interviewStore.interviews).toHaveLength(1);
  });

  it("does not warn about a soft-skills panel that is disjoint from the technical one", async () => {
    const { agent, interviewStore } = await bookingAgent();
    await interviewStore.create(
      1,
      "technical",
      { scheduledAt: VALID_START, locationId: 1, roomId: 1, panelMemberIds: [2, 3] },
      "jdoe"
    );
    const response = await agent
      .post("/api/applicants/1/interviews/soft-skills")
      .send(booking({ panelMemberIds: [4, 5] }));
    expect(response.status).toBe(201);
    expect(interviewStore.interviews).toHaveLength(2);
  });

  it("a re-book adopts the interview type's current duration", async () => {
    const { agent, interviewStore, calls } = await bookingAgent({ durationMinutes: 45 });
    await interviewStore.create(
      1,
      "technical",
      { scheduledAt: VALID_START, locationId: 1, roomId: 1, panelMemberIds: [2, 3] },
      "jdoe"
    );
    const response = await agent
      .patch("/api/applicants/1/interviews/technical")
      .send(booking({ scheduledAt: "2026-10-13T00:00:00.000Z" }));
    expect(response.status).toBe(200);
    expect(calls.at(-1)).toMatchObject({ durationMinutes: 45 });
    expect(response.body.durationMinutes).toBe(45);
    expect(interviewStore.interviews[0]!.durationMinutes).toBe(45);
  });

  it("cancels the scheduled round without rejecting or changing the application", async () => {
    const { agent, interviewStore, applicantStore } = await bookingAgent();
    await interviewStore.create(
      1,
      "technical",
      { scheduledAt: VALID_START, locationId: 1, roomId: 1, panelMemberIds: [2, 3] },
      "jdoe"
    );
    const response = await agent.delete("/api/applicants/1/interviews/technical");
    expect(response.status).toBe(200);
    expect(interviewStore.interviews).toHaveLength(0);
    expect(applicantStore.stateChangeCalls).toEqual([]);
    expect(response.body).toEqual({ cancelled: true });
  });

  it("cancels a soft-skills round without changing its application stage", async () => {
    const { agent, interviewStore, applicantStore } = await bookingAgent();
    await interviewStore.create(
      1,
      "soft-skills",
      { scheduledAt: VALID_START, locationId: 1, roomId: 1, panelMemberIds: [2, 3] },
      "jdoe"
    );
    const response = await agent.delete("/api/applicants/1/interviews/soft-skills");
    expect(response.status).toBe(200);
    expect(applicantStore.stateChangeCalls).toEqual([]);
    expect(response.body).toEqual({ cancelled: true });
  });

  it("cancels independently of rejection configuration and permits a replacement booking", async () => {
    const { agent, interviewStore, applicantStore } = await bookingAgent();
    await interviewStore.create(
      1,
      "technical",
      { scheduledAt: VALID_START, locationId: 1, roomId: 1, panelMemberIds: [2, 3] },
      "jdoe"
    );
    applicantStore.workflowOptions = async () => {
      throw new Error("Cancellation must not read rejection configuration");
    };
    expect((await agent.delete("/api/applicants/1/interviews/technical")).status).toBe(200);
    expect(applicantStore.stateChangeCalls).toEqual([]);
    expect(
      (await agent.post("/api/applicants/1/interviews/technical").send(booking())).status
    ).toBe(201);
    expect(interviewStore.interviews).toHaveLength(1);
  });

  it("refuses to cancel once a panel member has published their notes", async () => {
    const { agent, interviewStore, applicantStore } = await bookingAgent();
    await interviewStore.create(
      1,
      "technical",
      { scheduledAt: VALID_START, locationId: 1, roomId: 1, panelMemberIds: [2, 3] },
      "jdoe"
    );
    interviewStore.lockedInterviewIds.add(interviewStore.interviews[0]!.id);
    const response = await agent.delete("/api/applicants/1/interviews/technical");
    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/published/);
    expect(interviewStore.interviews).toHaveLength(1);
    expect(applicantStore.stateChangeCalls).toEqual([]);
  });

  it("refuses to cancel a round a manager has already decided", async () => {
    const { agent, interviewStore } = await bookingAgent();
    await interviewStore.create(
      1,
      "technical",
      { scheduledAt: VALID_START, locationId: 1, roomId: 1, panelMemberIds: [2, 3] },
      "jdoe"
    );
    interviewStore.decidedInterviewIds.add(interviewStore.interviews[0]!.id);
    const response = await agent.delete("/api/applicants/1/interviews/technical");
    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/decision/);
    expect(interviewStore.interviews).toHaveLength(1);
  });

  it("404s when nothing is scheduled to cancel", async () => {
    const { agent } = await bookingAgent();
    const response = await agent.delete("/api/applicants/1/interviews/technical");
    expect(response.status).toBe(404);
    expect(response.body.error).toMatch(/no interview/i);
  });

  it("refuses an unknown interview type", async () => {
    const { agent } = await bookingAgent();
    expect((await agent.delete("/api/applicants/1/interviews/panel")).status).toBe(400);
  });

  it("rejects an invalid location-hours payload with 400", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        availabilityStore: emptyAvailabilityStore(),
        authenticate: administratorUser,
        adminStore: {
          setLocationHours: async () => ({ id: 1 }),
        } as unknown as AdminStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });

    for (const body of [
      { timeZone: "Not/AZone", opensAt: "09:00", closesAt: "17:00" },
      { timeZone: "Australia/Sydney", opensAt: "17:00", closesAt: "09:00" },
      { timeZone: "Australia/Sydney", opensAt: "25:00", closesAt: "17:00" },
      { timeZone: "", opensAt: "09:00", closesAt: "17:00" },
    ]) {
      const response = await agent.patch("/api/admin/locations/1/hours").send(body);
      expect(response.status).toBe(400);
    }

    const ok = await agent
      .patch("/api/admin/locations/1/hours")
      .send({ timeZone: "Australia/Sydney", opensAt: "09:00", closesAt: "17:30" });
    expect(ok.status).toBe(200);
  });

  it("refuses a room that belongs to another location", async () => {
    const { agent } = await bookingAgent();
    const response = await agent
      .post("/api/applicants/1/interviews/technical")
      .send(booking({ roomId: 99 }));
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/choose a room/i);
  });

  it("returns 409, naming the room, when it is already booked", async () => {
    const { agent } = await bookingAgent({
      conflicts: {
        applicantBooked: false,
        panel: [],
        room: { interviewId: 4, scheduledAt: "2026-10-12T23:15:00.000Z" },
      },
    });
    const response = await agent.post("/api/applicants/1/interviews/technical").send(booking());
    expect(response.status).toBe(409);
    expect(response.body.error).toContain("A1");
    expect(response.body.error).toMatch(/already booked/i);
  });

  it("refuses the applicant sitting on their own panel", async () => {
    const { agent, interviewStore } = await bookingAgent({
      eligibility: (_applicantId, panelMemberIds) => ({
        candidate: panelMemberIds,
        applicants: [],
      }),
    });
    const response = await agent.post("/api/applicants/1/interviews/technical").send(booking());
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/cannot sit on their own/i);
    expect(interviewStore.interviews).toHaveLength(0);
  });

  it("refuses an applicant on the panel, naming them", async () => {
    const { agent } = await bookingAgent({
      eligibility: () => ({ candidate: [], applicants: [2] }),
    });
    const response = await agent.post("/api/applicants/1/interviews/technical").send(booking());
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/must be employees, not applicants/i);
  });

  it("refuses a panel that misses the interview type's composition", async () => {
    const { agent, interviewStore } = await bookingAgent({
      panelRequirements: [{ id: 1, roleId: 5, roleName: "Software Team Leader", minCount: 1 }],
    });
    const response = await agent.post("/api/applicants/1/interviews/technical").send(booking());
    expect(response.status).toBe(400);
    expect(response.body.error).toBe("This panel needs at least 1 × Software Team Leader.");
    expect(interviewStore.interviews).toHaveLength(0);
  });

  it("accepts a panel that satisfies the composition", async () => {
    const interviewStore = createFakeInterviewStore();
    const employeeStore = createFakeEmployeeStore();
    for (const name of ["Lead", "Second"]) {
      await employeeStore.create(
        {
          firstName: name,
          lastName: "Leader",
          namecode: name.toLowerCase(),
          teamId: null,
          roleId: 5,
          locationId: null,
        },
        "admin"
      );
    }
    interviewStore.interviewTypes = async () => [
      {
        id: 1,
        name: "technical",
        durationMinutes: 60,
        panelRequirements: [{ id: 1, roleId: 5, roleName: "Software Team Leader", minCount: 2 }],
      },
      { id: 2, name: "soft-skills", durationMinutes: 60, panelRequirements: [] },
    ];
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        availabilityStore: emptyAvailabilityStore(),
        authenticate: authenticatedUser,
        rarStore: businessHoursRarStore(),
        interviewStore,
        employeeStore,
        applicantStore: visibleBookingApplicantStore(),
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent
      .post("/api/applicants/1/interviews/technical")
      .send(booking({ panelMemberIds: [1, 2] }));
    expect(response.status).toBe(201);
  });
});

describe("interview type settings", () => {
  it("exposes the types with their durations to a recruiter (manage:interviews)", async () => {
    const interviewStore = createFakeInterviewStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        interviewStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.get("/api/interview-types");
    expect(response.status).toBe(200);
    expect(response.body).toEqual([
      { id: 1, name: "technical", durationMinutes: 60, panelRequirements: [] },
      { id: 2, name: "soft-skills", durationMinutes: 60, panelRequirements: [] },
    ]);
  });

  it("hides them from a plain user", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        interviewStore: createFakeInterviewStore(),
        roleLookup: roleLookupFor("user"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    expect((await agent.get("/api/interview-types")).status).toBe(403);
  });

  it("lets an admin set a type's duration and rejects out-of-range values", async () => {
    const set: Array<[number, number]> = [];
    const adminStore = {
      setInterviewTypeDuration: async (id: number, durationMinutes: number) => {
        set.push([id, durationMinutes]);
        return { id, name: "technical", durationMinutes };
      },
    } as unknown as AdminStore;
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        adminStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });

    for (const durationMinutes of [0, 481, 60.5, "60", null]) {
      const response = await agent.patch("/api/admin/interview-types/1").send({ durationMinutes });
      expect(response.status).toBe(400);
    }
    const ok = await agent.patch("/api/admin/interview-types/1").send({ durationMinutes: 45 });
    expect(ok.status).toBe(200);
    expect(ok.body.durationMinutes).toBe(45);
    expect(set).toEqual([[1, 45]]);
  });

  it("refuses a manager setting a type's duration (admin-only settings)", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        adminStore: {} as AdminStore,
        roleLookup: roleLookupFor("manager"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent
      .patch("/api/admin/interview-types/1")
      .send({ durationMinutes: 45 });
    expect(response.status).toBe(403);
  });
});

describe("room and panel-requirement settings", () => {
  async function adminAgent(adminStore: AdminStore) {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        adminStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });
    return agent;
  }

  it("adds a room to a location and refuses a duplicate", async () => {
    const added: Array<[number, string]> = [];
    const adminStore = {
      createRoom: async (locationId: number, input: { name: string }) => {
        added.push([locationId, input.name]);
        return { status: "ok", room: { id: 7, locationId, name: input.name } };
      },
    } as unknown as AdminStore;
    const agent = await adminAgent(adminStore);

    const created = await agent.post("/api/admin/locations/1/rooms").send({ name: "  Big Room  " });
    expect(created.status).toBe(201);
    expect(added).toEqual([[1, "Big Room"]]);

    const blank = await agent.post("/api/admin/locations/1/rooms").send({ name: "   " });
    expect(blank.status).toBe(400);
  });

  it("returns 404 for a room on a location that does not exist", async () => {
    const adminStore = {
      createRoom: async () => ({ status: "no_location" }),
    } as unknown as AdminStore;
    const agent = await adminAgent(adminStore);
    const response = await agent.post("/api/admin/locations/9/rooms").send({ name: "A" });
    expect(response.status).toBe(404);
  });

  it("refuses to delete a room that interviews still hold, naming the count", async () => {
    const removed: number[] = [];
    const adminStore = {
      removeRoom: async (id: number) => {
        removed.push(id);
        return id === 1 ? { status: "in_use", interviewCount: 2 } : { status: "ok" };
      },
    } as unknown as AdminStore;
    const agent = await adminAgent(adminStore);

    const inUse = await agent.delete("/api/admin/rooms/1");
    expect(inUse.status).toBe(409);
    expect(inUse.body.error).toContain("2 interviews");

    const free = await agent.delete("/api/admin/rooms/2");
    expect(free.status).toBe(204);
    expect(removed).toEqual([1, 2]);
  });

  it("adds a panel requirement and validates the payload", async () => {
    const added: Array<[number, number, number]> = [];
    const adminStore = {
      createPanelRequirement: async (
        interviewTypeId: number,
        input: { roleId: number; minCount: number }
      ) => {
        added.push([interviewTypeId, input.roleId, input.minCount]);
        return { status: "ok", requirement: { id: 3, ...input, roleName: "Software Team Leader" } };
      },
    } as unknown as AdminStore;
    const agent = await adminAgent(adminStore);

    for (const body of [
      { roleId: 0, minCount: 1 },
      { roleId: 1, minCount: 0 },
      { roleId: 1, minCount: 21 },
    ]) {
      expect(
        (await agent.post("/api/admin/interview-types/1/panel-requirements").send(body)).status
      ).toBe(400);
    }

    const created = await agent
      .post("/api/admin/interview-types/1/panel-requirements")
      .send({ roleId: 5, minCount: 2 });
    expect(created.status).toBe(201);
    expect(created.body.roleName).toBe("Software Team Leader");
    expect(added).toEqual([[1, 5, 2]]);
  });

  it("returns 409 when the same role is required twice for one type", async () => {
    const adminStore = {
      createPanelRequirement: async () => ({ status: "duplicate" }),
    } as unknown as AdminStore;
    const agent = await adminAgent(adminStore);
    const response = await agent
      .post("/api/admin/interview-types/1/panel-requirements")
      .send({ roleId: 5, minCount: 1 });
    expect(response.status).toBe(409);
  });

  it("keeps room and requirement settings admin-only", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        adminStore: {} as AdminStore,
        roleLookup: roleLookupFor("manager"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    expect((await agent.post("/api/admin/locations/1/rooms").send({ name: "A" })).status).toBe(403);
    expect((await agent.delete("/api/admin/rooms/1")).status).toBe(403);
    expect(
      (
        await agent
          .post("/api/admin/interview-types/1/panel-requirements")
          .send({ roleId: 5, minCount: 1 })
      ).status
    ).toBe(403);
    expect((await agent.delete("/api/admin/panel-requirements/1")).status).toBe(403);
  });
});

describe("interview question routes", () => {
  function panelEmployee(): EmployeeInput {
    return {
      namecode: "jdoe",
      firstName: "Jane",
      lastName: "Doe",
      teamId: null,
      roleId: null,
      locationId: null,
    };
  }

  function interviewWithPanel(id: number): InterviewWithPanelMemberInfo {
    return {
      id,
      rarApplicantId: 1,
      interviewType: "technical",
      scheduledAt: "2026-09-01T09:30:00.000Z",
      durationMinutes: 60,
      locationId: 1,
      locationName: "Adelaide",
      roomId: 1,
      roomName: "A1",
      panelMembers: [],
      applicantFirstName: "Sam",
      applicantLastName: "Applicant",
      rarReq: "REQ-1",
      rarId: 1,
      roleName: "Engineer",
      panelMemberNames: "Jane Doe",
      publishedCount: 0,
      isComplete: false,
    };
  }

  const question: InterviewQuestionWithNote = {
    id: 7,
    question: "Explain the GIL.",
    interviewType: "technical",
    expectedAnswer: "GIL explanation",
    appliesToAllRoles: true,
    weight: 3,
    roleIds: [],
    roleNames: [],
    sortOrder: 1,
    active: true,
    note: null,
    rating: null,
    skipped: false,
  };

  async function buildAgent(overrides: Partial<InterviewStore> = {}) {
    const employeeStore = createFakeEmployeeStore();
    await employeeStore.create(panelEmployee(), "jdoe");
    const answers: string[] = [];
    const interviewStore = {
      ...createFakeInterviewStore(),
      listByPanelMember: () => Promise.resolve([interviewWithPanel(1)]),
      listQuestionsForInterview: () => Promise.resolve([question]),
      async upsertQuestionAnswer(
        _interviewId: number,
        questionId: number,
        input: QuestionAnswerInput
      ) {
        answers.push(`${questionId}:${input.notes}:r${input.rating}:s${input.skipped ? 1 : 0}`);
        return "saved" as const;
      },
      ...overrides,
    };
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        interviewStore,
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    return { agent, answers };
  }

  describe("final summary route", () => {
    async function buildSummaryAgent(overrides: Partial<InterviewStore> = {}) {
      const employeeStore = createFakeEmployeeStore();
      await employeeStore.create(panelEmployee(), "jdoe");
      const submissions: string[] = [];
      const interviewStore = {
        ...createFakeInterviewStore(),
        listByPanelMember: () => Promise.resolve([interviewWithPanel(1)]),
        isNotesPublished: () => Promise.resolve(false),
        async updateFinalSummary(
          _interviewId: number,
          _employeeId: number,
          summary: string | null
        ) {
          submissions.push(JSON.stringify(summary));
          return true;
        },
        ...overrides,
      };
      const agent = request.agent(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          authenticate: authenticatedUser,
          employeeStore,
          interviewStore,
        })
      );
      await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
      return { agent, submissions };
    }

    it("requires authentication to submit a final summary", async () => {
      const response = await request(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          employeeStore: createFakeEmployeeStore(),
        })
      )
        .post("/api/interviews/1/final-summary")
        .send({ summary: "Strong applicant." });
      expect(response.status).toBe(401);
    });

    it("saves a final summary for a panel member's interview", async () => {
      const { agent, submissions } = await buildSummaryAgent();
      const response = await agent
        .post("/api/interviews/1/final-summary")
        .send({ summary: "Strong applicant. Recommend hire." });
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ ok: true });
      expect(submissions).toEqual([JSON.stringify("Strong applicant. Recommend hire.")]);
    });

    it("accepts an explicit null to clear the note", async () => {
      const { agent, submissions } = await buildSummaryAgent();
      const response = await agent.post("/api/interviews/1/final-summary").send({ summary: null });
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ ok: true });
      expect(submissions).toEqual(["null"]);
    });

    it("trims surrounding whitespace before storing", async () => {
      const { agent, submissions } = await buildSummaryAgent();
      const response = await agent
        .post("/api/interviews/1/final-summary")
        .send({ summary: "  Solid interview.  " });
      expect(response.status).toBe(200);
      expect(submissions).toEqual([JSON.stringify("Solid interview.")]);
    });

    it("rejects an empty summary", async () => {
      const { agent } = await buildSummaryAgent();
      const response = await agent.post("/api/interviews/1/final-summary").send({ summary: "" });
      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/1 to 5000 characters/);
    });

    it("rejects a whitespace-only summary", async () => {
      const { agent } = await buildSummaryAgent();
      const response = await agent.post("/api/interviews/1/final-summary").send({ summary: "   " });
      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/1 to 5000 characters/);
    });

    it("rejects a non-string summary", async () => {
      const { agent } = await buildSummaryAgent();
      const response = await agent.post("/api/interviews/1/final-summary").send({ summary: 12345 });
      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/1 to 5000 characters/);
    });

    it("rejects a summary over 5000 characters", async () => {
      const { agent } = await buildSummaryAgent();
      const response = await agent
        .post("/api/interviews/1/final-summary")
        .send({ summary: "x".repeat(5001) });
      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/1 to 5000 characters/);
    });

    it("returns 404 when the employee has no panel-member row for the interview", async () => {
      const { agent, submissions } = await buildSummaryAgent({
        panelMemberIdFor: () => Promise.resolve(undefined),
      });
      const response = await agent
        .post("/api/interviews/1/final-summary")
        .send({ summary: "Solid interview." });
      expect(response.status).toBe(404);
      expect(submissions).toHaveLength(0);
    });

    it("returns 404 when the store cannot persist the summary", async () => {
      const { agent, submissions } = await buildSummaryAgent({
        updateFinalSummary: () => Promise.resolve(false),
      });
      const response = await agent
        .post("/api/interviews/1/final-summary")
        .send({ summary: "Solid interview." });
      expect(response.status).toBe(404);
      expect(submissions).toHaveLength(0);
    });

    it("refuses to edit a published summary", async () => {
      const { agent, submissions } = await buildSummaryAgent({
        isNotesPublished: () => Promise.resolve(true),
      });
      const response = await agent
        .post("/api/interviews/1/final-summary")
        .send({ summary: "A second draft." });
      expect(response.status).toBe(409);
      expect(response.body.error).toMatch(/published/);
      expect(submissions).toHaveLength(0);
    });
  });

  describe("publish notes route", () => {
    async function buildPublishAgent(overrides: Partial<InterviewStore> = {}) {
      const employeeStore = createFakeEmployeeStore();
      await employeeStore.create(panelEmployee(), "jdoe");
      const published: string[] = [];
      const interviewStore = {
        ...createFakeInterviewStore(),
        listByPanelMember: () => Promise.resolve([interviewWithPanel(1)]),
        isNotesPublished: () => Promise.resolve(false),
        async publishNotes(_interviewId: number, _employeeId: number, summary: string | null) {
          published.push(JSON.stringify(summary));
          return true;
        },
        ...overrides,
      };
      const agent = request.agent(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          authenticate: authenticatedUser,
          employeeStore,
          interviewStore,
        })
      );
      await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
      return { agent, published };
    }

    it("requires authentication to publish notes", async () => {
      const response = await request(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          employeeStore: createFakeEmployeeStore(),
        })
      )
        .post("/api/interviews/1/publish-notes")
        .send({ summary: "Done." });
      expect(response.status).toBe(401);
    });

    it("publishes a finalised summary and marks the member's notes final", async () => {
      const { agent, published } = await buildPublishAgent();
      const response = await agent
        .post("/api/interviews/1/publish-notes")
        .send({ summary: "Strong applicant. Recommend hire." });
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ ok: true });
      expect(published).toEqual([JSON.stringify("Strong applicant. Recommend hire.")]);
    });

    it("allows publishing without a written summary", async () => {
      const { agent, published } = await buildPublishAgent();
      const response = await agent.post("/api/interviews/1/publish-notes").send({ summary: null });
      expect(response.status).toBe(200);
      expect(published).toEqual(["null"]);
    });

    it("rejects an empty summary string", async () => {
      const { agent } = await buildPublishAgent();
      const response = await agent.post("/api/interviews/1/publish-notes").send({ summary: "" });
      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/1 to 5000 characters/);
    });

    it("rejects a summary over 5000 characters", async () => {
      const { agent } = await buildPublishAgent();
      const response = await agent
        .post("/api/interviews/1/publish-notes")
        .send({ summary: "x".repeat(5001) });
      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/1 to 5000 characters/);
    });

    it("returns 404 when the interview is not on the panel member's list", async () => {
      const { agent, published } = await buildPublishAgent({
        listByPanelMember: () => Promise.resolve([]),
      });
      const response = await agent
        .post("/api/interviews/1/publish-notes")
        .send({ summary: "Done." });
      expect(response.status).toBe(404);
      expect(published).toHaveLength(0);
    });

    it("refuses a second publish - notes are final once published", async () => {
      const { agent, published } = await buildPublishAgent({
        isNotesPublished: () => Promise.resolve(true),
      });
      const response = await agent
        .post("/api/interviews/1/publish-notes")
        .send({ summary: "Again." });
      expect(response.status).toBe(409);
      expect(response.body.error).toMatch(/already been published/);
      expect(published).toHaveLength(0);
    });
  });

  it("requires authentication to list interview questions", async () => {
    const response = await request(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        employeeStore: createFakeEmployeeStore(),
      })
    ).get("/api/interviews/1/questions");
    expect(response.status).toBe(401);
  });

  it("returns applicable questions to a panel member", async () => {
    const { agent } = await buildAgent();
    const response = await agent.get("/api/interviews/1/questions");
    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(1);
    expect(response.body[0]).toMatchObject({ id: 7, question: "Explain the GIL.", note: null });
  });

  it("returns 404 when the employee has no panel-member row for the interview", async () => {
    const { agent } = await buildAgent({ panelMemberIdFor: () => Promise.resolve(undefined) });
    const response = await agent.get("/api/interviews/1/questions");
    expect(response.status).toBe(404);
  });

  it("saves a per-member question note", async () => {
    const { agent, answers } = await buildAgent();
    const response = await agent
      .post("/api/interviews/1/questions")
      .send({ questionId: 7, notes: "Good answer, push deeper." });
    expect(response.status).toBe(200);
    expect(answers).toEqual(["7:Good answer, push deeper.:rnull:s0"]);
  });

  it("saves a rating and skipped flag on the question answer", async () => {
    const { agent, answers } = await buildAgent();
    const response = await agent.post("/api/interviews/1/questions").send({
      questionId: 7,
      notes: "Partial, but on the right track.",
      rating: 3,
      skipped: false,
    });
    expect(response.status).toBe(200);
    expect(answers).toEqual(["7:Partial, but on the right track.:r3:s0"]);
  });

  it("stores a skipped question without a rating", async () => {
    const { agent, answers } = await buildAgent();
    const response = await agent
      .post("/api/interviews/1/questions")
      .send({ questionId: 7, notes: "", rating: 4, skipped: true });
    expect(response.status).toBe(200);
    expect(answers).toEqual(["7::rnull:s1"]);
  });

  it("rejects a rating above the 0 to 5 range", async () => {
    const { agent } = await buildAgent();
    const response = await agent
      .post("/api/interviews/1/questions")
      .send({ questionId: 7, notes: "ok", rating: 7 });
    expect(response.status).toBe(400);
  });

  it("rejects an invalid question answer payload", async () => {
    const { agent } = await buildAgent();
    const response = await agent.post("/api/interviews/1/questions").send({ notes: "   " });
    expect(response.status).toBe(400);
  });

  it("refuses to edit a question note once the member's notes are published", async () => {
    const { agent, answers } = await buildAgent({ isNotesPublished: () => Promise.resolve(true) });
    const response = await agent
      .post("/api/interviews/1/questions")
      .send({ questionId: 7, notes: "A later thought." });
    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/published/);
    expect(answers).toHaveLength(0);
  });
});

describe("employees routes", () => {
  it("exposes employee management separately from applicant identities", async () => {
    const store = createFakeEmployeeStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore: store,
        roleLookup: roleLookupFor("manager"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    await agent
      .post("/api/employees")
      .send({
        firstName: "Ada",
        lastName: "Employee",
        namecode: null,
        teamId: null,
        roleId: null,
        locationId: null,
        securityRole: "admin",
        disabled: true,
        applicantProfileId: 77,
      })
      .expect(400);
    expect(await store.list()).toEqual([]);
    await agent
      .post("/api/employees")
      .send({
        firstName: "Ada",
        lastName: "Employee",
        namecode: null,
        teamId: null,
        roleId: null,
        locationId: null,
      })
      .expect(201);
    const listed = await agent.get("/api/employees").expect(200);
    expect(listed.body).toHaveLength(1);
    expect(listed.body[0]).not.toHaveProperty("assignedToRar");
    expect(listed.body[0]).not.toHaveProperty("applicantProfileId");
    expect(listed.body[0].disabled).toBe(false);
    expect(listed.body[0].securityRole).toBeNull();
    await agent.get("/api/employee-options").expect(200);
    await agent.get("/api/people").expect(404);
    await agent.get("/api/person-options").expect(404);
    await agent.get("/api/personnel?query=Ada").expect(404);
  });

  it("lets recruiters search employees for panels without granting employee management", async () => {
    const interviewStore = createFakeInterviewStore();
    const queries: string[] = [];
    const search = interviewStore.searchEmployees;
    interviewStore.searchEmployees = async (query) => {
      queries.push(query);
      return search(query);
    };
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        interviewStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" }).expect(200);
    const found = await agent.get("/api/employee-search").query({ query: "  Ad  " }).expect(200);
    expect(found.body[0]).toMatchObject({ id: 2, firstName: "Panel", lastName: "Member" });
    await agent.get("/api/employee-search").query({ query: "A" }).expect(400);
    await agent
      .get("/api/employee-search")
      .query({ query: "A".repeat(101) })
      .expect(400);
    await agent.get("/api/employees").expect(403);
    expect(queries).toEqual(["Ad"]);
  });

  it("requires authentication to list employees", async () => {
    const response = await request(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        employeeStore: createFakeEmployeeStore(),
        roleLookup: roleLookupFor("manager"),
      })
    ).get("/api/employees");
    expect(response.status).toBe(401);
  });

  it("returns employee options to authenticated users", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore: createFakeEmployeeStore(),
        roleLookup: roleLookupFor("manager"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.get("/api/employee-options");
    expect(response.status).toBe(200);
    expect(response.body.teams[0].name).toBe("Alpha");
    expect(response.body.roles[0].name).toBe("Engineer");
  });

  it("validates employee input", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore: createFakeEmployeeStore(),
        roleLookup: roleLookupFor("manager"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.post("/api/employees").send({ firstName: "", lastName: "Doe" });
    expect(response.status).toBe(400);
    const badLocation = await agent
      .post("/api/employees")
      .send({ firstName: "Jane", lastName: "Doe", locationId: 0 });
    expect(badLocation.status).toBe(400);
    const clears = await agent
      .post("/api/employees")
      .send({ firstName: "Jane", lastName: "Doe", locationId: null });
    expect(clears.status).toBe(201);
    expect(clears.body.locationId).toBeNull();
  });

  it("creates, updates, lists, and deletes employees with audit events", async () => {
    const store = createFakeEmployeeStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore: store,
        roleLookup: roleLookupFor("admin"),
      })
    );
    const input = {
      firstName: "Jane",
      lastName: "Doe",
      namecode: "jdoe1",
      teamId: 1,
      roleId: null,
      locationId: 1,
    };
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });

    const created = await agent.post("/api/employees").send(input);
    expect(created.status).toBe(201);
    expect(created.body.firstName).toBe("Jane");
    expect(created.body.locationId).toBe(1);
    expect(created.body.securityRole).toBeNull();

    const updated = await agent
      .patch(`/api/employees/${created.body.id}`)
      .send({ ...input, teamId: null, locationId: null });
    expect(updated.status).toBe(200);
    expect(updated.body.teamId).toBeNull();
    expect(updated.body.locationId).toBeNull();
    expect((await agent.get("/api/employees")).body).toHaveLength(1);

    expect((await agent.delete(`/api/employees/${created.body.id}`)).status).toBe(204);
    expect(store.audit).toEqual(["created:1:jdoe", "updated:1:jdoe", "deleted:1:jdoe"]);
  });

  it("returns 404 when updating or deleting an unknown employee", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore: createFakeEmployeeStore(),
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const update = await agent.patch("/api/employees/999").send({
      firstName: "Jane",
      lastName: "Doe",
      namecode: null,
      teamId: null,
      roleId: null,
      locationId: null,
    });
    expect(update.status).toBe(404);
    const remove = await agent.delete("/api/employees/999");
    expect(remove.status).toBe(404);
  });

  it.each(["linked_applicant", "panel_member"] as const)(
    "refuses deleting an employee in use (%s) and retains the employee on re-read",
    async (result) => {
      const employeeStore = {
        ...createFakeEmployeeStore(),
        remove: async () => result,
      };
      await employeeStore.create(
        {
          firstName: "Ada",
          lastName: "Employee",
          namecode: null,
          teamId: null,
          roleId: null,
          locationId: null,
        },
        "admin"
      );
      const agent = request.agent(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          authenticate: authenticatedUser,
          employeeStore,
          roleLookup: roleLookupFor("admin"),
          homeActionStore: unusedHomeActionStore,
        })
      );
      await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
      const response = await agent.delete("/api/employees/1");
      expect(response.status).toBe(409);
      expect(response.body.error).toMatch(/cannot be deleted/i);
      expect(response.body.error).toMatch(
        result === "linked_applicant" ? /linked to an applicant/i : /interview panel/i
      );
      const listed = await agent.get("/api/employees").expect(200);
      expect(listed.body).toHaveLength(1);
      expect(listed.body[0]).toMatchObject({ id: 1, firstName: "Ada", lastName: "Employee" });
    }
  );

  it("prevents a user from editing their own employee record", async () => {
    const employeeStore = createFakeEmployeeStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        roleLookup: roleLookupFor("manager"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const created = await employeeStore.create(
      {
        firstName: "Jane",
        lastName: "Doe",
        namecode: "jdoe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const response = await agent.patch(`/api/employees/${(created as { id: number }).id}`).send({
      firstName: "Janet",
      lastName: "Doe",
      namecode: "jdoe",
      teamId: null,
      roleId: null,
      locationId: null,
    });
    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/cannot edit your own/i);
  });

  it("prevents a user from deleting their own employee record", async () => {
    const employeeStore = createFakeEmployeeStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const created = await employeeStore.create(
      {
        firstName: "Jane",
        lastName: "Doe",
        namecode: "jdoe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const response = await agent.delete(`/api/employees/${(created as { id: number }).id}`);
    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/cannot delete your own/i);
  });

  it("returns an employee's history", async () => {
    const employeeStore = createFakeEmployeeStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        roleLookup: roleLookupFor("manager"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const created = await agent.post("/api/employees").send({
      firstName: "Jane",
      lastName: "Doe",
      namecode: null,
      teamId: null,
      roleId: null,
      locationId: null,
    });
    const response = await agent.get(`/api/employees/${created.body.id}/history`);
    expect(response.status).toBe(200);
    expect(response.body[0].type).toBe("created");
    expect(response.body[0].changedBy).toBe("jdoe");
  });

  it("returns 404 for history of an unknown employee", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore: createFakeEmployeeStore(),
        roleLookup: roleLookupFor("manager"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.get("/api/employees/999/history");
    expect(response.status).toBe(404);
  });
});

describe("employees edit & delete authority", () => {
  const employeeInput = {
    firstName: "Jane",
    lastName: "Doe",
    namecode: null,
    teamId: null,
    roleId: null,
    locationId: null,
  };

  async function agentWith(role: SecurityRole) {
    const employeeStore = createFakeEmployeeStore();
    await employeeStore.create({ ...employeeInput, firstName: "Jane", namecode: "jdoe" }, "jdoe");
    const subject = await employeeStore.create(
      { ...employeeInput, firstName: "Sub", namecode: "sub" },
      "jdoe"
    );
    await employeeStore.setSecurityRole((subject as { id: number }).id, "user", "jdoe");
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        roleLookup: roleLookupFor(role),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    return { agent, employeeStore, subjectId: (subject as { id: number }).id };
  }

  it("lets a manager edit a plain user's record", async () => {
    const { agent, subjectId } = await agentWith("manager");
    const response = await agent
      .patch(`/api/employees/${subjectId}`)
      .send({ ...employeeInput, firstName: "Edited" });
    expect(response.status).toBe(200);
    expect(response.body.firstName).toBe("Edited");
  });

  it.each(["recruiter", "induction", "manager", "admin"] as SecurityRole[])(
    "refuses a manager editing a %s record",
    async (targetRole) => {
      const { agent, employeeStore, subjectId } = await agentWith("manager");
      await employeeStore.setSecurityRole(subjectId, targetRole, "admin");
      const response = await agent.patch(`/api/employees/${subjectId}`).send(employeeInput);
      expect(response.status).toBe(403);
      expect(response.body.error).toBe("You do not have permission to edit this employee.");
    }
  );

  it("lets an admin edit a privileged record", async () => {
    const { agent, employeeStore, subjectId } = await agentWith("admin");
    await employeeStore.setSecurityRole(subjectId, "manager", "admin");
    const response = await agent
      .patch(`/api/employees/${subjectId}`)
      .send({ ...employeeInput, firstName: "Edited" });
    expect(response.status).toBe(200);
  });

  it("refuses a manager deleting an employee record", async () => {
    const { agent, subjectId } = await agentWith("manager");
    const response = await agent.delete(`/api/employees/${subjectId}`);
    expect(response.status).toBe(403);
  });

  it("lets an admin delete an employee record", async () => {
    const { agent, subjectId } = await agentWith("admin");
    const response = await agent.delete(`/api/employees/${subjectId}`);
    expect(response.status).toBe(204);
  });
});

describe("administration routes", () => {
  it("requires authentication to access settings", async () => {
    const response = await request(
      createApp({ organisationStore: delegatedSdgScopeFixture(), adminStore: {} as AdminStore })
    ).get("/api/admin");
    expect(response.status).toBe(401);
  });

  it("returns settings to an authorized administrator", async () => {
    const adminStore = {
      list: async () => ({
        roles: [
          {
            id: 1,
            name: "Engineer",
            title: "Software Engineer",
            payBandId: 1,
            payBandName: "B3",
            competencyId: 1,
            competencyName: "Delivery",
            disciplineId: 1,
            disciplineName: "Software",
          },
        ],
        locations: [],
        statuses: [],
      }),
    } as AdminStore;
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        adminStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });
    const response = await agent.get("/api/admin");
    expect(response.status).toBe(200);
    expect(response.body.roles[0].name).toBe("Engineer");
  });

  it("creates, updates, lists, and deletes teams with audit events", async () => {
    const auditEntries: string[] = [];
    let nextId = 1;
    const teamRecords: Array<{ id: number; name: string }> = [];
    const adminStore = {
      list: async () => ({
        roles: [],
        locations: [],
        statuses: [],
        teams: teamRecords,
      }),
      createTeam: async (input: { name: string }, username: string) => {
        const team = { id: nextId++, ...input };
        teamRecords.push(team);
        auditEntries.push(`created:${team.id}:${username}`);
        return team;
      },
      updateTeam: async (id: number, input: { name: string }, username: string) => {
        const team = teamRecords.find((record) => record.id === id);
        if (!team) return undefined;
        Object.assign(team, input);
        auditEntries.push(`updated:${id}:${username}`);
        return team;
      },
      removeTeam: async (id: number, username: string) => {
        const index = teamRecords.findIndex((record) => record.id === id);
        if (index < 0) return false;
        teamRecords.splice(index, 1);
        auditEntries.push(`deleted:${id}:${username}`);
        return true;
      },
    } as AdminStore;
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        adminStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });

    const created = await agent.post("/api/admin/teams").send({ name: "Alpha" });
    expect(created.status).toBe(201);
    expect(created.body.name).toBe("Alpha");

    const updated = await agent
      .patch(`/api/admin/teams/${created.body.id}`)
      .send({ name: "Bravo" });
    expect(updated.status).toBe(200);
    expect(updated.body.name).toBe("Bravo");
    expect((await agent.get("/api/admin")).body.teams).toHaveLength(1);

    expect((await agent.delete(`/api/admin/teams/${created.body.id}`)).status).toBe(204);
    expect(auditEntries).toEqual(["created:1:admin", "updated:1:admin", "deleted:1:admin"]);
  });

  it("creates, updates, lists, and deletes interview questions with audit events", async () => {
    const auditEntries: string[] = [];
    let nextId = 1;
    const questionRecords: Array<{
      id: number;
      question: string;
      interviewType: "technical" | "soft-skills";
      expectedAnswer: string | null;
      appliesToAllRoles: boolean;
      weight: number;
      roleIds: number[];
      roleNames: string[];
      active: boolean;
    }> = [];
    const adminStore = {
      list: async () => ({
        roles: [],
        locations: [],
        statuses: [],
        teams: [],
        questions: questionRecords,
      }),
      createQuestion: async (input, username: string) => {
        const record = {
          id: nextId++,
          question: input.question,
          interviewType: input.interviewType,
          expectedAnswer: input.expectedAnswer,
          appliesToAllRoles: input.appliesToAllRoles,
          weight: input.weight,
          roleIds: input.roleIds,
          roleNames: [],
          active: true,
        };
        questionRecords.push(record);
        auditEntries.push(`created:${record.id}:${username}`);
        return record;
      },
      updateQuestion: async (id: number, input, username: string) => {
        const record = questionRecords.find((item) => item.id === id);
        if (!record) return undefined;
        record.question = input.question;
        record.interviewType = input.interviewType;
        record.expectedAnswer = input.expectedAnswer;
        record.appliesToAllRoles = input.appliesToAllRoles;
        record.weight = input.weight;
        record.roleIds = input.roleIds;
        auditEntries.push(`updated:${id}:${username}`);
        return record;
      },
      setQuestionActive: async (id: number, active: boolean, username: string) => {
        const record = questionRecords.find((item) => item.id === id);
        if (!record) return undefined;
        record.active = active;
        auditEntries.push(`${active ? "enabled" : "disabled"}:${id}:${username}`);
        return record;
      },
      removeQuestion: async (id: number, username: string) => {
        const index = questionRecords.findIndex((item) => item.id === id);
        if (index < 0) return false;
        questionRecords.splice(index, 1);
        auditEntries.push(`deleted:${id}:${username}`);
        return true;
      },
      reorderQuestions: async (orderedIds: number[], username: string) => {
        const byId = new Map(questionRecords.map((item) => [item.id, item]));
        for (const id of orderedIds) if (!byId.has(id)) return false;
        questionRecords.length = 0;
        for (const id of orderedIds) questionRecords.push(byId.get(id)!);
        auditEntries.push(`reordered:${username}`);
        return true;
      },
    } as AdminStore;
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        adminStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });

    const created = await agent.post("/api/admin/questions").send({
      question: "Explain the GIL.",
      interviewType: "technical",
      expectedAnswer: "It serialises byte-code execution.",
      appliesToAllRoles: false,
      roleIds: [1, 2],
      weight: 3,
    });
    expect(created.status).toBe(201);
    expect(created.body.interviewType).toBe("technical");
    expect(created.body.appliesToAllRoles).toBe(false);
    expect(created.body.weight).toBe(3);

    const updated = await agent.patch(`/api/admin/questions/${created.body.id}`).send({
      question: "Explain the GIL in CPython.",
      interviewType: "technical",
      expectedAnswer: null,
      appliesToAllRoles: true,
      roleIds: [],
      weight: 4,
    });
    expect(updated.status).toBe(200);
    expect(updated.body.appliesToAllRoles).toBe(true);
    expect(updated.body.weight).toBe(4);
    expect((await agent.get("/api/admin")).body.questions).toHaveLength(1);

    expect((await agent.delete(`/api/admin/questions/${created.body.id}`)).status).toBe(204);
    expect(auditEntries).toEqual(["created:1:admin", "updated:1:admin", "deleted:1:admin"]);
  });

  it("reorders interview questions and rejects invalid input", async () => {
    const auditEntries: string[] = [];
    const questionRecords: Array<{
      id: number;
      question: string;
      interviewType: "technical" | "soft-skills";
      sortOrder: number;
    }> = [
      { id: 1, question: "First", interviewType: "technical", sortOrder: 1 },
      { id: 2, question: "Second", interviewType: "technical", sortOrder: 2 },
      { id: 3, question: "Third", interviewType: "soft-skills", sortOrder: 3 },
    ];
    const adminStore = {
      list: async () => ({
        roles: [],
        locations: [],
        statuses: [],
        teams: [],
        questions: questionRecords,
      }),
      reorderQuestions: async (orderedIds: number[], username: string) => {
        const seen = new Set(orderedIds);
        if (seen.size !== orderedIds.length) return false;
        for (let index = 0; index < orderedIds.length; index++) {
          const record = questionRecords.find((item) => item.id === orderedIds[index]);
          if (!record) return false;
          record.sortOrder = index + 1;
        }
        auditEntries.push(`reordered:${username}`);
        return true;
      },
    } as AdminStore;
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        adminStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });

    const response = await agent.put("/api/admin/questions/reorder").send({ order: [2, 3, 1] });
    expect(response.status).toBe(204);
    expect(questionRecords.find((item) => item.id === 2)?.sortOrder).toBe(1);
    expect(questionRecords.find((item) => item.id === 3)?.sortOrder).toBe(2);
    expect(questionRecords.find((item) => item.id === 1)?.sortOrder).toBe(3);
    expect(auditEntries).toEqual(["reordered:admin"]);

    expect((await agent.put("/api/admin/questions/reorder").send({ order: [] })).status).toBe(400);
    expect(
      (await agent.put("/api/admin/questions/reorder").send({ order: [1, 1, 2, 3] })).status
    ).toBe(400);
    expect(
      (await agent.put("/api/admin/questions/reorder").send({ order: [1, "nope", 3] })).status
    ).toBe(400);
  });

  it("requires authentication to reorder interview questions", async () => {
    const response = await request(
      createApp({ organisationStore: delegatedSdgScopeFixture(), adminStore: {} as AdminStore })
    )
      .put("/api/admin/questions/reorder")
      .send({
        order: [1],
      });
    expect(response.status).toBe(401);
  });

  it("rejects an interview question with an unknown interview type", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        adminStore: {} as AdminStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });
    const response = await agent.post("/api/admin/questions").send({
      question: "Tell me about yourself.",
      interviewType: "cultural",
      roleIds: [],
    });
    expect(response.status).toBe(400);
  });

  it("rejects an interview question with an out-of-range weight", async () => {
    const questionRecords: Array<{
      id: number;
      question: string;
      interviewType: "technical" | "soft-skills";
      expectedAnswer: string | null;
      appliesToAllRoles: boolean;
      weight: number;
      roleIds: number[];
      roleNames: string[];
      active: boolean;
    }> = [];
    const adminStore = {
      list: async () => ({
        roles: [],
        locations: [],
        statuses: [],
        teams: [],
        questions: questionRecords,
      }),
      createQuestion: async (input, _username: string) => {
        const record = {
          id: 1,
          question: input.question,
          interviewType: input.interviewType,
          expectedAnswer: input.expectedAnswer,
          appliesToAllRoles: input.appliesToAllRoles,
          weight: input.weight,
          roleIds: input.roleIds,
          roleNames: [],
          sortOrder: 1,
          active: true,
        };
        questionRecords.push(record);
        return record;
      },
    } as AdminStore;
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        adminStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });
    for (const badWeight of [0, 6, 2.5, "high"]) {
      const response = await agent.post("/api/admin/questions").send({
        question: "Tell me about yourself.",
        interviewType: "soft-skills",
        roleIds: [],
        weight: badWeight,
      });
      expect(response.status).toBe(400);
    }
    expect(questionRecords).toHaveLength(0);
    // Include an audience so the valid weight reaches its own validation path.
    const accepted = await agent.post("/api/admin/questions").send({
      question: "Tell me about yourself.",
      interviewType: "soft-skills",
      roleIds: [],
      appliesToAllRoles: true,
      weight: 5,
    });
    expect(accepted.status).toBe(201);
    expect(accepted.body.weight).toBe(5);
  });

  describe("question applicability", () => {
    async function questionAgent() {
      const created: string[] = [];
      const adminStore = {
        list: async () => ({ roles: [], questions: [] }),
        createQuestion: async (input: {
          question: string;
          roleIds: number[];
          appliesToAllRoles: boolean;
        }) => {
          created.push(
            `${input.question}:all=${input.appliesToAllRoles}:roles=${input.roleIds.join(",")}`
          );
          return { id: 1, ...input };
        },
        updateQuestion: async (id: number, input: { question: string }) => ({ id, ...input }),
      } as unknown as AdminStore;
      const agent = request.agent(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          authenticate: authenticatedUser,
          adminStore,
          roleLookup: roleLookupFor("manager"),
        })
      );
      await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
      return { agent, created };
    }

    const message = "A question must apply to all roles or to at least one role.";

    it("rejects a question with no roles and no applies-to-all-roles", async () => {
      const { agent, created } = await questionAgent();
      const response = await agent.post("/api/admin/questions").send({
        question: "Orphan question",
        interviewType: "technical",
        appliesToAllRoles: false,
        roleIds: [],
      });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe(message);
      expect(created).toEqual([]);
    });

    it("rejects the same combination on an edit", async () => {
      const { agent, created } = await questionAgent();
      const response = await agent.patch("/api/admin/questions/1").send({
        question: "Orphan question",
        interviewType: "technical",
        appliesToAllRoles: false,
        roleIds: [],
      });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe(message);
      expect(created).toEqual([]);
    });

    it("accepts applies-to-all-roles with no roles", async () => {
      const { agent, created } = await questionAgent();
      const response = await agent.post("/api/admin/questions").send({
        question: "Everyone",
        interviewType: "technical",
        appliesToAllRoles: true,
        roleIds: [],
      });
      expect(response.status).toBe(201);
      expect(created).toEqual(["Everyone:all=true:roles="]);
    });

    it("accepts one or more roles without applies-to-all-roles", async () => {
      const { agent, created } = await questionAgent();
      const response = await agent.post("/api/admin/questions").send({
        question: "Engineers only",
        interviewType: "technical",
        appliesToAllRoles: false,
        roleIds: [3, 4],
      });
      expect(response.status).toBe(201);
      expect(created).toEqual(["Engineers only:all=false:roles=3,4"]);
    });
  });

  it("requires authentication to modify interview questions", async () => {
    const response = await request(
      createApp({ organisationStore: delegatedSdgScopeFixture(), adminStore: {} as AdminStore })
    )
      .post("/api/admin/questions")
      .send({
        question: "Any question.",
        interviewType: "soft-skills",
        roleIds: [],
      });
    expect(response.status).toBe(401);
  });
});

describe("plain-user read access (regression: a panel member must not see the pipeline)", () => {
  async function userAgent(role: SecurityRole = "user") {
    const employeeStore = createFakeEmployeeStore();
    await employeeStore.create(
      {
        namecode: "jdoe",
        firstName: "Jane",
        lastName: "Doe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        rarStore: createFakeRarStore(),
        applicantStore: createFakeApplicantStore(),
        employeeStore,
        interviewStore: createFakeInterviewStore(),
        roleLookup: roleLookupFor(role),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    return agent;
  }

  it.each([
    ["/api/rars", "the RAR list"],
    ["/api/rar-options", "the RAR form options"],
    ["/api/rars/1/applicants", "a RAR's applicants"],
    ["/api/rars/1/interviews", "a RAR's interviews"],
    ["/api/applicants", "the whole applicant list"],
    ["/api/applicants/1", "one applicant"],
    ["/api/applicants/1/history", "an applicant's history"],
    ["/api/applicants/1/notes", "an applicant's notes"],
    ["/api/applicants/1/interviews/technical", "an applicant's interview"],
    ["/api/employee-search", "the panel-member search"],
    ["/api/employees", "the employees list"],
    ["/api/employee-options", "the employee options"],
    ["/api/employees/1/history", "an employee's history"],
    ["/api/reports/pipeline", "the pipeline report"],
  ])("403s a plain user on %s (%s)", async (path) => {
    const response = await (await userAgent()).get(path);
    expect(response.status).toBe(403);
  });

  it("still lets a plain user read their own interviews (panel-scoped, not permission-gated)", async () => {
    const response = await (await userAgent()).get("/api/interviews");
    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
  });

  it("lets a recruiter (not just a manager) read the RAR list they work from", async () => {
    const response = await (await userAgent("recruiter")).get("/api/rars");
    expect(response.status).toBe(200);
  });
});

describe("pipeline report (GET /api/reports/pipeline)", () => {
  const report: PipelineReport = {
    generatedAt: "2026-10-12T00:00:00.000Z",
    totals: {
      rars: 4,
      openRars: 2,
      openRequestedQuantity: 5,
      applicants: 10,
      activeApplicants: 8,
      hired: 1,
      rejected: 2,
    },
    rarStatuses: [
      {
        statusId: 1,
        statusName: "Advertised",
        stage: "in_progress",
        rarCount: 2,
        requestedQuantity: 5,
      },
    ],
    rarAgeing: [
      {
        rarId: 9,
        req: "REQ-1",
        roleName: "Software Engineer",
        locationName: "Adelaide",
        statusName: "Advertised",
        requestedQuantity: 3,
        applicantCount: 4,
        daysOpen: 41,
      },
    ],
    funnel: [
      { stateId: 1, stateName: "New", section: "entry", sortOrder: 1, currentCount: 6, share: 0.6 },
      {
        stateId: 9,
        stateName: "Rejected - Screened",
        section: "rejected",
        sortOrder: 9,
        currentCount: 2,
        share: 0.2,
      },
      {
        stateId: 6,
        stateName: "Hired",
        section: "active",
        sortOrder: 7,
        currentCount: 1,
        share: 0.1,
      },
    ],
    stageDurations: [
      {
        stateId: 1,
        stateName: "New",
        section: "entry",
        sortOrder: 1,
        applicantCount: 6,
        averageDays: 6.2,
        medianDays: 4,
        longestDays: 21,
      },
    ],
    locations: [
      {
        locationId: 1,
        locationName: "Adelaide",
        openRarCount: 2,
        requestedQuantity: 5,
        applicantCount: 8,
      },
    ],
  };

  function createFakeReportStore(): ReportStore & { calls: Date[] } {
    const calls: Date[] = [];
    return {
      calls,
      async pipeline(now: Date) {
        calls.push(now);
        return report;
      },
    };
  }

  async function reportAgent(role: SecurityRole) {
    const reportStore = createFakeReportStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        reportStore,
        roleLookup: roleLookupFor(role),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    return { agent, reportStore };
  }

  it.each(["recruiter", "manager", "admin"] as SecurityRole[])(
    "serves the whole report to a %s",
    async (role) => {
      const { agent } = await reportAgent(role);
      const response = await agent.get("/api/reports/pipeline");
      expect(response.status).toBe(200);
      expect(response.body).toEqual(report);
    }
  );

  it("computes the report for one instant, taken from the server's clock", async () => {
    const { agent, reportStore } = await reportAgent("recruiter");
    await agent.get("/api/reports/pipeline");

    expect(reportStore.calls).toHaveLength(1);
    expect(Math.abs((reportStore.calls[0] ?? new Date(0)).getTime() - Date.now())).toBeLessThan(
      10_000
    );
  });

  it("403s a plain user: a panel member does not get the pipeline aggregate", async () => {
    const { agent, reportStore } = await reportAgent("user");
    const response = await agent.get("/api/reports/pipeline");
    expect(response.status).toBe(403);
    expect(reportStore.calls).toHaveLength(0);
  });

  it("requires authentication", async () => {
    const response = await request(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        reportStore: createFakeReportStore(),
      })
    ).get("/api/reports/pipeline");
    expect(response.status).toBe(401);
  });
});

describe("question bank authority", () => {
  // Deletion affects snapshotted interviews, so it requires more authority than reversible edits.
  function adminStoreWithQuestion() {
    const question = {
      id: 1,
      question: "Explain the GIL.",
      interviewType: "technical" as const,
      expectedAnswer: null,
      appliesToAllRoles: true,
      weight: 1,
      roleIds: [],
      roleNames: [],
      active: true,
    };
    const calls: string[] = [];
    const adminStore = {
      list: async () => ({
        roles: [],
        locations: [],
        statuses: [],
        teams: [],
        questions: [question],
      }),
      setQuestionActive: async (id: number, active: boolean) => {
        calls.push(`active:${id}:${active}`);
        question.active = active;
        return question;
      },
      removeQuestion: async (id: number) => {
        calls.push(`remove:${id}`);
        return true;
      },
    } as unknown as AdminStore;
    return { adminStore, calls, question };
  }

  async function agentWith(role: SecurityRole) {
    const { adminStore, calls, question } = adminStoreWithQuestion();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        adminStore,
        roleLookup: roleLookupFor(role),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });
    return { agent, calls, question };
  }

  it.each(["manager", "admin"] as SecurityRole[])("lets a %s disable a question", async (role) => {
    const { agent, calls, question } = await agentWith(role);
    const response = await agent.patch("/api/admin/questions/1/active").send({ active: false });
    expect(response.status).toBe(200);
    expect(calls).toEqual(["active:1:false"]);
    expect(question.active).toBe(false);
  });

  it("rejects a non-boolean active value", async () => {
    const { agent, calls } = await agentWith("manager");
    const response = await agent.patch("/api/admin/questions/1/active").send({ active: "nope" });
    expect(response.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("refuses a manager deleting a question and never reaches the store", async () => {
    const { agent, calls } = await agentWith("manager");
    const response = await agent.delete("/api/admin/questions/1");
    expect(response.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("lets an admin delete a question", async () => {
    const { agent, calls } = await agentWith("admin");
    const response = await agent.delete("/api/admin/questions/1");
    expect(response.status).toBe(204);
    expect(calls).toEqual(["remove:1"]);
  });
});

describe("security role authorization", () => {
  it("lets a recruiter create a RAR", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        rarStore: createFakeRarStore(),
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.post("/api/rars").send({
      orgUnitId: 1,
      hiringManagerEmployeeId: 42,
      recruiterEmployeeIds: [42],
      link: "http://rar",
      roleId: 1,
      quantity: 1,
      locationId: 1,
      statusId: 1,
    });
    expect(response.status).toBe(201);
  });

  it("blocks a plain user from creating a RAR", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        rarStore: createFakeRarStore(),
        roleLookup: roleLookupFor("user"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.post("/api/rars").send({
      orgUnitId: 1,
      hiringManagerEmployeeId: 42,
      recruiterEmployeeIds: [42],
      link: "http://rar",
      roleId: 1,
      quantity: 1,
      locationId: 1,
      statusId: 1,
    });
    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/permission/i);
  });

  it("blocks a recruiter from reading administration settings", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        adminStore: {} as AdminStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.get("/api/admin");
    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/permission/i);
  });

  it("lets an admin read administration settings", async () => {
    const adminStore = {
      list: async () => ({ roles: [], locations: [], statuses: [], teams: [], questions: [] }),
    } as AdminStore;
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        adminStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });
    const response = await agent.get("/api/admin");
    expect(response.status).toBe(200);
  });

  it("blocks a recruiter from managing the question bank", async () => {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        adminStore: {} as AdminStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.post("/api/admin/questions").send({
      question: "What is X?",
      interviewType: "technical",
      expectedAnswer: "Y",
      appliesToAllRoles: true,
      weight: 1,
      roleIds: [],
    });
    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/permission/i);
  });

  it("lets a recruiter schedule an interview", async () => {
    const interviewStore = createFakeInterviewStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        availabilityStore: emptyAvailabilityStore(),
        authenticate: authenticatedUser,
        rarStore: createFakeRarStore(),
        interviewStore,
        applicantStore: visibleBookingApplicantStore(),
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.post("/api/applicants/1/interviews/technical").send({
      scheduledAt: "2026-10-05T10:00:00.000Z",
      locationId: 1,
      roomId: 1,
      panelMemberIds: [2, 3],
    });
    expect(response.status).toBe(201);
  });

  it("lets an admin disable an employee and put them back", async () => {
    const employeeStore = createFakeEmployeeStore();
    const created = await employeeStore.create(
      {
        firstName: "Jane",
        lastName: "Doe",
        namecode: "jdoe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        employeeStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });

    const disabled = await agent
      .patch(`/api/employees/${(created as { id: number }).id}/disabled`)
      .send({ disabled: true });
    expect(disabled.status).toBe(200);
    expect(disabled.body.disabled).toBe(true);
    expect(employeeStore.audit).toContain(`disabled:${(created as { id: number }).id}:admin`);

    const enabled = await agent
      .patch(`/api/employees/${(created as { id: number }).id}/disabled`)
      .send({ disabled: false });
    expect(enabled.status).toBe(200);
    expect(enabled.body.disabled).toBe(false);
    expect(employeeStore.audit).toContain(`enabled:${(created as { id: number }).id}:admin`);
  });

  it("lets a manager disable an employee who is not privileged", async () => {
    const employeeStore = createFakeEmployeeStore();
    await employeeStore.create(
      {
        firstName: "Jane",
        lastName: "Doe",
        namecode: "jdoe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const created = await employeeStore.create(
      {
        firstName: "Sam",
        lastName: "Smith",
        namecode: "ssmith",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const id = (created as { id: number }).id;
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        roleLookup: roleLookupFor("manager"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.patch(`/api/employees/${id}/disabled`).send({ disabled: true });
    expect(response.status).toBe(200);
    expect(response.body.disabled).toBe(true);
    expect(employeeStore.audit).toContain(`disabled:${id}:jdoe`);
  });

  it("refuses a manager disabling a privileged account, and a recruiter entirely", async () => {
    const employeeStore = createFakeEmployeeStore();
    const created = await employeeStore.create(
      {
        firstName: "Ada",
        lastName: "Boss",
        namecode: "aboss",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "admin"
    );
    const id = (created as { id: number }).id;
    await employeeStore.setSecurityRole(id, "manager", "admin");

    const manager = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        roleLookup: roleLookupFor("manager"),
      })
    );
    await manager.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const bounded = await manager.patch(`/api/employees/${id}/disabled`).send({ disabled: true });
    expect(bounded.status).toBe(403);
    expect(
      ((await employeeStore.list()) as Array<{ id: number; disabled: boolean }>).find(
        (employee) => employee.id === id
      )?.disabled
    ).toBe(false);

    const recruiter = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await recruiter.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    expect(
      (await recruiter.patch(`/api/employees/${id}/disabled`).send({ disabled: true })).status
    ).toBe(403);
  });

  it("refuses a non-boolean flag, an unknown employee, and your own record", async () => {
    const employeeStore = createFakeEmployeeStore();
    await employeeStore.create(
      {
        firstName: "Jane",
        lastName: "Doe",
        namecode: "jdoe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const self = await employeeStore.create(
      {
        firstName: "Ad",
        lastName: "Min",
        namecode: "admin",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "admin"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        employeeStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });

    const bad = await agent.patch("/api/employees/1/disabled").send({ disabled: "yes" });
    expect(bad.status).toBe(400);

    const missing = await agent.patch("/api/employees/9999/disabled").send({ disabled: true });
    expect(missing.status).toBe(404);

    const own = await agent
      .patch(`/api/employees/${(self as { id: number }).id}/disabled`)
      .send({ disabled: true });
    expect(own.status).toBe(403);
    expect(own.body.error).toMatch(/your own employee record/i);
  });

  it.each(["recruiter", "induction"])("lets an admin assign %s to an employee", async (role) => {
    const employeeStore = createFakeEmployeeStore();
    const created = await employeeStore.create(
      {
        firstName: "Jane",
        lastName: "Doe",
        namecode: "jdoe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        employeeStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });
    const path = `/api/employees/${(created as { id: number }).id}/security-role`;
    await agent
      .patch(path)
      .send({ securityRole: role, expected: { securityRole: null, specialistAssignments: [] } })
      .expect(400);
    await agent.patch(path).send({ securityRole: "admin" }).expect(400);
    const specialistAssignments = [{ role, scope: "departments", departmentIds: [1] }];
    for (const expected of [
      undefined,
      null,
      { specialistAssignments: [] },
      { securityRole: "user" },
      { securityRole: role, specialistAssignments: [] },
      {
        securityRole: "user",
        specialistAssignments: [specialistAssignments[0], specialistAssignments[0]],
      },
    ]) {
      await agent
        .patch(path)
        .send({ securityRole: "user", specialistAssignments, expected })
        .expect(400);
    }
    const response = await agent
      .patch(path)
      .send({
        securityRole: "user",
        specialistAssignments,
        expected: { securityRole: null, specialistAssignments: [] },
      })
      .expect(200);
    expect(response.body).toMatchObject({ securityRole: "user", specialistAssignments });
  });

  it("blocks a non-admin from assigning a security role", async () => {
    const employeeStore = createFakeEmployeeStore();
    const created = await employeeStore.create(
      {
        firstName: "Jane",
        lastName: "Doe",
        namecode: "jdoe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        roleLookup: roleLookupFor("user"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent
      .patch(`/api/employees/${(created as { id: number }).id}/security-role`)
      .send({ securityRole: "admin", expected: { securityRole: null, specialistAssignments: [] } });
    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/permission/i);
  });

  it("lets an admin revoke a role back to none - the state every record starts in", async () => {
    const employeeStore = createFakeEmployeeStore();
    const created = await employeeStore.create(
      {
        firstName: "Jane",
        lastName: "Doe",
        namecode: "jdoe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        employeeStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });
    await employeeStore.setSecurityRole((created as { id: number }).id, "manager", "admin");
    const cleared = await agent
      .patch(`/api/employees/${(created as { id: number }).id}/security-role`)
      .send({
        securityRole: null,
        expected: { securityRole: "manager", specialistAssignments: [] },
      });
    expect(cleared.status).toBe(200);
    expect((await agent.get("/api/employees")).body[0].securityRole).toBeNull();
  });

  it("gives a roleless employee no permission at all", async () => {
    const employeeStore = createFakeEmployeeStore();
    await employeeStore.create(
      {
        namecode: "jdoe",
        firstName: "Jane",
        lastName: "Doe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        roleLookup: roleLookupFor(null),
        rarStore: createFakeRarStore(),
        applicantStore: createFakeApplicantStore(),
        interviewStore: createFakeInterviewStore(),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    expect((await agent.get("/api/rars")).status).toBe(403);
    expect((await agent.get("/api/employees")).status).toBe(403);
    expect((await agent.get("/api/reports/pipeline")).status).toBe(403);
    const actions = await agent.get("/api/home-actions");
    expect(actions.status).toBe(200);
    expect(actions.body.role).toBe("none");
    expect(actions.body.actions).toHaveLength(0);
  });

  it("rejects an invalid security role value", async () => {
    const employeeStore = createFakeEmployeeStore();
    const created = await employeeStore.create(
      {
        firstName: "Jane",
        lastName: "Doe",
        namecode: "jdoe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: administratorUser,
        employeeStore,
        roleLookup: roleLookupFor("admin"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "admin", password: "secret" });
    const response = await agent
      .patch(`/api/employees/${(created as { id: number }).id}/security-role`)
      .send({
        securityRole: "superuser",
        expected: { securityRole: null, specialistAssignments: [] },
      });
    expect(response.status).toBe(400);
  });

  it.each(["recruiter", "induction"] as const)("reports %s in /api/auth/me", async (role) => {
    const employeeStore = createFakeEmployeeStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        roleLookup: roleLookupFor(role),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.get("/api/auth/me");
    expect(response.status).toBe(200);
    expect(response.body.role).toBe(role);
    expect(response.body.isAdmin).toBeUndefined();
    if (role === "induction") {
      await agent.get("/api/rars").expect(403);
      await agent.get("/api/employees").expect(403);
      await agent.get("/api/admin/menu/reset-context").expect(403);
    }
  });

  it("lets a manager create an employee", async () => {
    const employeeStore = createFakeEmployeeStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        roleLookup: roleLookupFor("manager"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.post("/api/employees").send({
      firstName: "New",
      lastName: "Hire",
      namecode: "nhire",
      teamId: null,
      roleId: null,
      locationId: null,
    });
    expect(response.status).toBe(201);
  });

  it("blocks a recruiter from creating an employee", async () => {
    const employeeStore = createFakeEmployeeStore();
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        roleLookup: roleLookupFor("recruiter"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.post("/api/employees").send({
      firstName: "New",
      lastName: "Hire",
      namecode: "nhire",
      teamId: null,
      roleId: null,
      locationId: null,
    });
    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/permission/i);
  });

  it("lets a manager create a question", async () => {
    const adminStore = {
      list: async () => ({ roles: [], locations: [], statuses: [], teams: [], questions: [] }),
      createQuestion: async (input: { question: string }) => ({
        id: 1,
        question: input.question,
        interviewType: "technical",
        expectedAnswer: null,
        appliesToAllRoles: true,
        weight: 1,
        roleIds: [] as number[],
      }),
    } as unknown as AdminStore;
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        adminStore,
        roleLookup: roleLookupFor("manager"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent.post("/api/admin/questions").send({
      question: "What is X?",
      interviewType: "technical",
      expectedAnswer: "Y",
      appliesToAllRoles: true,
      weight: 1,
      roleIds: [],
    });
    expect(response.status).toBe(201);
  });

  it("lets a manager read the question bank but not administration settings", async () => {
    const adminStore = {
      list: async () => ({ roles: [], locations: [], statuses: [], teams: [], questions: [] }),
    } as AdminStore;
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        adminStore,
        roleLookup: roleLookupFor("manager"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const bank = await agent.get("/api/admin/question-bank");
    expect(bank.status).toBe(200);
    const settings = await agent.get("/api/admin");
    expect(settings.status).toBe(403);
    expect(settings.body.error).toMatch(/permission/i);
  });

  it("blocks a manager from assigning a security role", async () => {
    const employeeStore = createFakeEmployeeStore();
    const created = await employeeStore.create(
      {
        firstName: "Jane",
        lastName: "Doe",
        namecode: "jdoe",
        teamId: null,
        roleId: null,
        locationId: null,
      },
      "jdoe"
    );
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        employeeStore,
        roleLookup: roleLookupFor("manager"),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    const response = await agent
      .patch(`/api/employees/${(created as { id: number }).id}/security-role`)
      .send({
        securityRole: "user",
        specialistAssignments: [{ role: "recruiter", scope: "departments", departmentIds: [1] }],
        expected: { securityRole: null, specialistAssignments: [] },
      });
    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/permission/i);
  });
});

describe("interview review gate", () => {
  function makeReview(overrides: Partial<InterviewReview> = {}): InterviewReview {
    return {
      applicantId: 42,
      applicantFirstName: "Ava",
      applicantLastName: "Okafor",
      rarId: 7,
      rarReq: "REQ-2026-041",
      roleName: "Software Engineer",
      interview: {
        id: 101,
        scheduledAt: "2026-10-01T09:00:00.000Z",
        locationName: "Head Office",
        roomName: "Room 3",
      },
      workflowStateId: 3,
      workflowStateName: "Technical interview",
      questions: [
        {
          questionId: 11,
          question: "Explain the difference between a process and a thread.",
          weight: 3,
          sortOrder: 1,
          answers: [
            {
              panelMemberId: 900,
              rating: 4,
              skipped: false,
              notes: "Clear, gave a concrete example.",
            },
            {
              panelMemberId: 901,
              rating: 3,
              skipped: false,
              notes: "Right idea, some wobble on the memory model.",
            },
          ],
        },
      ],
      panelMembers: [
        {
          id: 20,
          employeeId: 20,
          panelMemberId: 900,
          firstName: "Ben",
          lastName: "Carter",
          namecode: "bcarter",
          submitted: true,
          finalSummary: "Solid technical fit overall.",
        },
        {
          id: 21,
          employeeId: 21,
          panelMemberId: 901,
          firstName: "Dana",
          lastName: "Lee",
          namecode: "dlee",
          submitted: true,
          finalSummary: "Good, needs a bit more depth on systems.",
        },
      ],
      submittedCount: 2,
      panelSize: 2,
      allSubmitted: true,
      decision: null,
      ...overrides,
    };
  }

  function createFakeReviewStore(overrides: Partial<ReviewStore> = {}) {
    const calls: Array<{
      applicantId: number;
      type: InterviewReviewType;
      decision: string;
      note: string | null;
      decidedBy: string;
    }> = [];
    const review = makeReview();
    const store: ReviewStore = {
      async get(_applicantId, type) {
        return { ...review, workflowStateName: interviewReviewStages[type].interviewLabel };
      },
      async getDecision() {
        return undefined;
      },
      async forceReview() {
        return undefined;
      },
      async recordDecision(applicantId, type, input, decidedBy) {
        calls.push({
          applicantId,
          type,
          decision: input.decision,
          note: input.note ?? null,
          decidedBy,
        });
        const targetName =
          input.decision === "proceed"
            ? interviewReviewStages[type].proceedTarget
            : interviewReviewStages[type].rejectTarget;
        return {
          ...review,
          workflowStateName: targetName,
          decision: {
            decision: input.decision,
            note: input.note ?? null,
            employeeId: 1,
            decidedByName: decidedBy,
            decidedAt: new Date().toISOString(),
          },
        };
      },
      ...overrides,
    };
    return { store, calls };
  }

  async function buildAgent(role: SecurityRole, reviewStore: ReviewStore) {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        reviewStore,
        roleLookup: roleLookupFor(role),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    return agent;
  }

  const TYPES: InterviewReviewType[] = ["technical", "soft-skills"];

  describe("POST force review", () => {
    it("requires authentication and denies ordinary users and recruiters before calling the store", async () => {
      const forceReview = vi.fn<ReviewStore["forceReview"]>().mockResolvedValue(undefined);
      const store = Object.assign(createFakeReviewStore().store, { forceReview });
      await request(
        createApp({ organisationStore: delegatedSdgScopeFixture(), reviewStore: store })
      )
        .post("/api/applicants/42/interview-review/technical/force-review")
        .send({ reason: "Unavailable panel." })
        .expect(401);
      for (const role of ["user", "recruiter"] as const) {
        const agent = await buildAgent(role, store);
        for (const type of TYPES)
          await agent
            .post(`/api/applicants/42/interview-review/${type}/force-review`)
            .send({ reason: "Unavailable panel." })
            .expect(403);
      }
      expect(forceReview).not.toHaveBeenCalled();
    });

    it("rejects invalid reasons and caller-selected actor, publication or override state", async () => {
      const forceReview = vi.fn<ReviewStore["forceReview"]>().mockResolvedValue(undefined);
      const store = Object.assign(createFakeReviewStore().store, { forceReview });
      const agent = await buildAgent("manager", store);
      for (const body of [
        {},
        { reason: null },
        { reason: 4 },
        { reason: "" },
        { reason: " \n\t " },
        { reason: "x".repeat(5001) },
        { reason: "Unavailable panel.", employeeId: 99 },
        { reason: "Unavailable panel.", published: true },
        { reason: "Unavailable panel.", reviewOverride: {} },
      ]) {
        await agent
          .post("/api/applicants/42/interview-review/technical/force-review")
          .send(body)
          .expect(400);
      }
      await agent
        .post("/api/applicants/abc/interview-review/technical/force-review")
        .send({ reason: "Unavailable panel." })
        .expect(400);
      await agent
        .post("/api/applicants/42/interview-review/unknown/force-review")
        .send({ reason: "Unavailable panel." })
        .expect(400);
      expect(forceReview).not.toHaveBeenCalled();
    });

    it("does not expose a hidden or missing interview", async () => {
      const forceReview = vi.fn<ReviewStore["forceReview"]>().mockResolvedValue(undefined);
      const agent = await buildAgent(
        "manager",
        Object.assign(createFakeReviewStore().store, { forceReview })
      );
      const response = await agent
        .post("/api/applicants/42/interview-review/technical/force-review")
        .send({ reason: "Unavailable panel." })
        .expect(404);
      expect(response.body.error).toBe("Interview not found.");
    });

    it.each(["manager", "admin"] as const)(
      "lets a scoped %s open either review with all submissions outstanding",
      async (role) => {
        const pending = makeReview({
          allSubmitted: false,
          submittedCount: 0,
          panelMembers: makeReview().panelMembers.map((member) => ({
            ...member,
            submitted: false,
            finalSummary: null,
          })),
          questions: makeReview().questions.map((question) => ({ ...question, answers: [] })),
        });
        const opened = {
          ...pending,
          reviewOverride: {
            employeeId: 1,
            openedByName: "Jane Doe",
            openedAt: "2026-11-16T01:00:00.000Z",
            reason: "Panelists are unavailable.",
            bypassedPanelMemberIds: [900, 901],
          },
        };
        const forceReview = vi.fn().mockResolvedValue(opened);
        const store = Object.assign(createFakeReviewStore({ get: async () => pending }).store, {
          forceReview,
        });
        const agent = await buildAgent(role, store);
        for (const type of TYPES) {
          const response = await agent
            .post(`/api/applicants/42/interview-review/${type}/force-review`)
            .send({ reason: "  Panelists are unavailable.  " });
          expect(response.status).toBe(200);
          expect(response.body).toEqual(opened);
          expect(forceReview).toHaveBeenLastCalledWith(
            42,
            type,
            "Panelists are unavailable.",
            "jdoe"
          );
        }
      }
    );
  });

  describe("GET review", () => {
    it("requires authentication", async () => {
      const response = await request(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          reviewStore: createFakeReviewStore().store,
        })
      ).get("/api/applicants/42/interview-review/technical");
      expect(response.status).toBe(401);
      expect(response.body.error).toBe("Authentication required.");
    });

    it("blocks a recruiter (below manager) with 403", async () => {
      const agent = await buildAgent("recruiter", createFakeReviewStore().store);
      const response = await agent.get("/api/applicants/42/interview-review/technical");
      expect(response.status).toBe(403);
      expect(response.body.error).toBe("You do not have permission to perform this action.");
    });

    it("blocks a plain user with 403", async () => {
      const agent = await buildAgent("user", createFakeReviewStore().store);
      const response = await agent.get("/api/applicants/42/interview-review/soft-skills");
      expect(response.status).toBe(403);
    });

    it("rejects a non-integer applicant id with 400", async () => {
      const agent = await buildAgent("manager", createFakeReviewStore().store);
      const response = await agent.get("/api/applicants/abc/interview-review/technical");
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Invalid applicant ID.");
    });

    it("rejects an unknown review type with 400 before touching the store", async () => {
      const { store } = createFakeReviewStore({ get: async () => undefined });
      const agent = await buildAgent("manager", store);
      const response = await agent.get("/api/applicants/42/interview-review/behavioural");
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Unknown interview review type.");
    });

    it("lets a manager view the review of either stage, resolving the interview by that type", async () => {
      for (const type of TYPES) {
        const { store } = createFakeReviewStore();
        const agent = await buildAgent("manager", store);
        const response = await agent.get(`/api/applicants/42/interview-review/${type}`);
        expect(response.status).toBe(200);
        expect(response.body.applicantId).toBe(42);
        expect(response.body.panelSize).toBe(2);
        expect(response.body.allSubmitted).toBe(true);
        expect(response.body.decision).toBeNull();
      }
    });

    it("lets an admin view the review", async () => {
      const agent = await buildAgent("admin", createFakeReviewStore().store);
      const response = await agent.get("/api/applicants/42/interview-review/soft-skills");
      expect(response.status).toBe(200);
    });

    it("returns 404 when the applicant has no interview of that type", async () => {
      const { store } = createFakeReviewStore({ get: async () => undefined });
      const agent = await buildAgent("manager", store);
      for (const type of TYPES) {
        const response = await agent.get(`/api/applicants/42/interview-review/${type}`);
        expect(response.status).toBe(404);
        expect(response.body.error).toBe("Interview not found.");
      }
    });

    it("surfaces an existing decision", async () => {
      const { store } = createFakeReviewStore({
        get: async () =>
          makeReview({
            decision: {
              decision: "proceed",
              note: null,
              employeeId: 2,
              decidedByName: "jmanager",
              decidedAt: "2026-10-03T14:22:10.000Z",
            },
          }),
      });
      const agent = await buildAgent("manager", store);
      const response = await agent.get("/api/applicants/42/interview-review/soft-skills");
      expect(response.status).toBe(200);
      expect(response.body.decision).toMatchObject({
        decision: "proceed",
        decidedByName: "jmanager",
      });
    });
  });

  describe("POST decision", () => {
    it("accepts an incomplete panel only when the stored review contains an explicit override", async () => {
      const pending = makeReview({
        allSubmitted: false,
        submittedCount: 0,
        reviewOverride: {
          employeeId: 1,
          openedByName: "Jane Doe",
          openedAt: "2026-11-16T01:00:00.000Z",
          reason: "Panelists are unavailable.",
          bypassedPanelMemberIds: [900, 901],
        },
      });
      const { store, calls } = createFakeReviewStore({ get: async () => pending });
      const agent = await buildAgent("manager", store);
      const response = await agent
        .post("/api/applicants/42/interview-review/technical/decision")
        .send({ decision: "proceed" });
      expect(response.status).toBe(200);
      expect(calls).toHaveLength(1);
    });

    it("requires authentication", async () => {
      const response = await request(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          reviewStore: createFakeReviewStore().store,
        })
      )
        .post("/api/applicants/42/interview-review/technical/decision")
        .send({ decision: "proceed" });
      expect(response.status).toBe(401);
      expect(response.body.error).toBe("Authentication required.");
    });

    it("blocks a recruiter with 403", async () => {
      const agent = await buildAgent("recruiter", createFakeReviewStore().store);
      const response = await agent
        .post("/api/applicants/42/interview-review/soft-skills/decision")
        .send({ decision: "proceed" });
      expect(response.status).toBe(403);
      expect(response.body.error).toBe("You do not have permission to perform this action.");
    });

    it("rejects an unknown review type with 400 before any validation", async () => {
      const agent = await buildAgent("manager", createFakeReviewStore().store);
      const response = await agent
        .post("/api/applicants/42/interview-review/behavioural/decision")
        .send({ decision: "proceed" });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Unknown interview review type.");
    });

    it("rejects a missing decision value with 400", async () => {
      const { store } = createFakeReviewStore();
      const agent = await buildAgent("manager", store);
      const response = await agent
        .post("/api/applicants/42/interview-review/technical/decision")
        .send({ note: "hi" });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe('A decision of "proceed" or "not_proceed" is required.');
    });

    it("rejects an out-of-set decision value with 400", async () => {
      const agent = await buildAgent("manager", createFakeReviewStore().store);
      const response = await agent
        .post("/api/applicants/42/interview-review/technical/decision")
        .send({ decision: "maybe" });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe('A decision of "proceed" or "not_proceed" is required.');
    });

    it("rejects a whitespace-only note with 400", async () => {
      const agent = await buildAgent("manager", createFakeReviewStore().store);
      const response = await agent
        .post("/api/applicants/42/interview-review/technical/decision")
        .send({ decision: "proceed", note: "   " });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("A note of 1 to 5000 characters is required.");
    });

    it("rejects a note over 5000 characters with 400", async () => {
      const agent = await buildAgent("manager", createFakeReviewStore().store);
      const response = await agent
        .post("/api/applicants/42/interview-review/soft-skills/decision")
        .send({ decision: "proceed", note: "x".repeat(5001) });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("A note of 1 to 5000 characters is required.");
    });

    it("returns 404 when the applicant has no interview of that type", async () => {
      const { store } = createFakeReviewStore({ get: async () => undefined });
      const agent = await buildAgent("manager", store);
      const response = await agent
        .post("/api/applicants/42/interview-review/technical/decision")
        .send({ decision: "proceed" });
      expect(response.status).toBe(404);
      expect(response.body.error).toBe("Interview not found.");
    });

    it("rejects with the terminal 409, naming each stage, when a decision already exists", async () => {
      for (const type of TYPES) {
        const { store } = createFakeReviewStore({
          getDecision: async () => ({
            decision: "proceed",
            note: null,
            employeeId: 2,
            decidedByName: "jmanager",
            decidedAt: "2026-10-03T14:22:10.000Z",
          }),
        });
        const agent = await buildAgent("manager", store);
        const response = await agent
          .post(`/api/applicants/42/interview-review/${type}/decision`)
          .send({ decision: "not_proceed" });
        expect(response.status).toBe(409);
        expect(response.body.error).toBe(
          `This ${interviewReviewStages[type].interviewLabel.toLowerCase()} already has a decision and cannot be changed.`
        );
      }
    });

    it("reports the terminal 409 before the panel-not-submitted 409 (precedence)", async () => {
      const { store } = createFakeReviewStore({
        get: async () => makeReview({ allSubmitted: false, submittedCount: 1 }),
        getDecision: async () => ({
          decision: "proceed",
          note: null,
          employeeId: 2,
          decidedByName: "jmanager",
          decidedAt: "2026-10-03T14:22:10.000Z",
        }),
      });
      const agent = await buildAgent("manager", store);
      const response = await agent
        .post("/api/applicants/42/interview-review/technical/decision")
        .send({ decision: "not_proceed" });
      expect(response.status).toBe(409);
      expect(response.body.error).toBe(
        "This technical interview already has a decision and cannot be changed."
      );
    });

    it("rejects with 409 when the panel is not fully submitted", async () => {
      const { store } = createFakeReviewStore({
        get: async () => makeReview({ allSubmitted: false, submittedCount: 1 }),
      });
      const agent = await buildAgent("manager", store);
      const response = await agent
        .post("/api/applicants/42/interview-review/soft-skills/decision")
        .send({ decision: "proceed" });
      expect(response.status).toBe(409);
      expect(response.body.error).toBe(
        "A decision can only be made after all panel members have submitted their ratings and notes."
      );
    });

    it("records a proceed decision for the stage it was posted to, and advances to that stage's target", async () => {
      for (const type of TYPES) {
        const { store, calls } = createFakeReviewStore();
        const agent = await buildAgent("manager", store);
        const response = await agent
          .post(`/api/applicants/42/interview-review/${type}/decision`)
          .send({ decision: "proceed", note: "Both panelists recommend proceeding." });
        expect(response.status).toBe(200);
        expect(calls).toEqual([
          {
            applicantId: 42,
            type,
            decision: "proceed",
            note: "Both panelists recommend proceeding.",
            decidedBy: "jdoe",
          },
        ]);
        expect(response.body.workflowStateName).toBe(interviewReviewStages[type].proceedTarget);
        expect(response.body.decision).toMatchObject({
          decision: "proceed",
          decidedByName: "jdoe",
        });
      }
    });

    it("records a not_proceed decision and marks the applicant Rejected", async () => {
      const { store, calls } = createFakeReviewStore();
      const agent = await buildAgent("manager", store);
      const response = await agent
        .post("/api/applicants/42/interview-review/soft-skills/decision")
        .send({ decision: "not_proceed" });
      expect(response.status).toBe(200);
      expect(calls).toEqual([
        {
          applicantId: 42,
          type: "soft-skills",
          decision: "not_proceed",
          note: null,
          decidedBy: "jdoe",
        },
      ]);
      expect(response.body.workflowStateName).toBe("Rejected - Soft-skills interview");
      expect(response.body.decision).toMatchObject({
        decision: "not_proceed",
        note: null,
        decidedByName: "jdoe",
      });
    });

    it("stores an explicit null note as no note", async () => {
      const { store, calls } = createFakeReviewStore();
      const agent = await buildAgent("manager", store);
      const response = await agent
        .post("/api/applicants/42/interview-review/technical/decision")
        .send({ decision: "proceed", note: null });
      expect(response.status).toBe(200);
      expect(calls[0].note).toBeNull();
      expect(response.body.decision?.note).toBeNull();
    });

    it("trims a note before storing it", async () => {
      const { store, calls } = createFakeReviewStore();
      const agent = await buildAgent("manager", store);
      const response = await agent
        .post("/api/applicants/42/interview-review/soft-skills/decision")
        .send({ decision: "proceed", note: "  Excellent culture fit.  " });
      expect(response.status).toBe(200);
      expect(calls[0].note).toBe("Excellent culture fit.");
    });
  });
});

describe("home-action routes", () => {
  function employeeStoreFor(
    found:
      | {
          id: number;
          firstName: string;
          lastName: string;
          securityRole: SecurityRole;
          themeScheme?: ThemeScheme;
          themeMode?: ThemeMode;
        }
      | undefined
  ): EmployeeStore {
    return {
      list: async () => [],
      listDisciplineLeadOptions: async () => [],
      options: async () => ({ teams: [], roles: [], locations: [], competencies: [] }),
      create: async () => ({}),
      update: async () => undefined,
      remove: async () => "removed",
      history: async () => [],
      setSecurityRole: async () => undefined,
      setDisabled: async () => undefined,
      setTheme: async () => undefined,
      findById: async () => undefined,
      findByNamecode: async () =>
        found
          ? {
              id: found.id,
              firstName: found.firstName,
              lastName: found.lastName,
              securityRole: found.securityRole,
              themeScheme: found.themeScheme ?? "corporate",
              themeMode: found.themeMode ?? "system",
            }
          : undefined,
    };
  }

  function fakeHomeActionStore(overrides: Partial<HomeActionStore> = {}) {
    const calls: Array<{
      op: "compute" | "items";
      role?: SecurityRole | "none";
      id?: string;
      employeeId?: number;
    }> = [];
    const compute =
      overrides.compute ??
      (async (_employeeId: number, _role: SecurityRole | null) => {
        throw new Error("compute not stubbed");
      });
    const items =
      overrides.items ??
      (async () => {
        throw new Error("items not stubbed");
      });
    const store: HomeActionStore = {
      compute: async (employeeId, role) => {
        calls.push({ op: "compute", role: role ?? "none", employeeId });
        return compute(employeeId, role);
      },
      items: async (id, employeeId) => {
        calls.push({ op: "items", id, employeeId });
        return items(id, employeeId);
      },
    };
    return { store, calls };
  }

  const JDOE = { id: 7, firstName: "Jane", lastName: "Doe", securityRole: "user" as SecurityRole };

  async function buildAgent(role: SecurityRole, homeActionStore: HomeActionStore) {
    const agent = request.agent(
      createApp({
        organisationStore: delegatedSdgScopeFixture(),
        authenticate: authenticatedUser,
        homeActionStore,
        employeeStore: employeeStoreFor(JDOE),
        roleLookup: roleLookupFor(role),
      })
    );
    await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
    return agent;
  }

  describe("GET /api/home-actions", () => {
    it("requires authentication", async () => {
      const response = await request(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          employeeStore: employeeStoreFor(JDOE),
        })
      ).get("/api/home-actions");
      expect(response.status).toBe(401);
    });

    it("returns 404 when the caller has no employee record", async () => {
      const { store } = fakeHomeActionStore({
        compute: async () => ({ role: "user" as SecurityRole, actions: [] }),
      });
      const agent = request.agent(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          authenticate: authenticatedUser,
          homeActionStore: store,
          employeeStore: employeeStoreFor(undefined),
          roleLookup: roleLookupFor("user"),
        })
      );
      await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" });
      const response = await agent.get("/api/home-actions");
      expect(response.status).toBe(404);
      expect(response.body.error).toBe("Employee not found.");
    });

    it("echoes the role and the store's role-filtered action list (user sees their own interview queues)", async () => {
      const list = {
        role: "user" as SecurityRole,
        actions: [
          {
            id: "upcoming-interviews",
            label: "Upcoming interviews",
            icon: "mdi-calendar-clock-outline",
            count: 1,
            minRole: "user" as const,
          },
          {
            id: "publish-notes",
            label: "Notes to publish",
            icon: "mdi-note-edit-outline",
            count: 0,
            minRole: "user" as const,
          },
        ],
      };
      const { store } = fakeHomeActionStore({ compute: async () => list });
      const agent = await buildAgent("user", store);
      const response = await agent.get("/api/home-actions");
      expect(response.status).toBe(200);
      expect(response.body).toEqual(list);
    });

    it("resolves the caller's security role and hands it to the store (recruiter)", async () => {
      const list = { role: "recruiter" as SecurityRole, actions: [] };
      const { store, calls } = fakeHomeActionStore({ compute: async () => list });
      const agent = await buildAgent("recruiter", store);
      const response = await agent.get("/api/home-actions");
      expect(response.status).toBe(200);
      expect(response.body.role).toBe("recruiter");
      expect(calls).toEqual([{ op: "compute", role: "recruiter", employeeId: 7 }]);
    });
  });

  describe("GET /api/home-actions/:id/items", () => {
    it("requires authentication", async () => {
      const { store } = fakeHomeActionStore();
      const response = await request(
        createApp({
          organisationStore: delegatedSdgScopeFixture(),
          employeeStore: employeeStoreFor(JDOE),
          homeActionStore: store,
        })
      ).get("/api/home-actions/screen-cvs/items");
      expect(response.status).toBe(401);
    });

    it("returns the store's item rows for a role the action allows (recruiter → screen-cvs)", async () => {
      const applicantItems: HomeActionApplicantItem[] = [
        { id: 9, rarReq: "REQ-1", roleName: "Engineer", statusName: "Open", applicantCount: 3 },
      ];
      const { store, calls } = fakeHomeActionStore({
        items: async () =>
          ({ kind: "applicant", items: applicantItems }) as HomeActionItemsResponse,
      });
      const agent = await buildAgent("recruiter", store);
      const response = await agent.get("/api/home-actions/screen-cvs/items");
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ kind: "applicant", items: applicantItems });
      expect(calls).toEqual([{ op: "items", id: "screen-cvs", employeeId: 7 }]);
    });

    it("refuses a plain user that list - screening CVs is pipeline work", async () => {
      const { store, calls } = fakeHomeActionStore();
      const agent = await buildAgent("user", store);
      const response = await agent.get("/api/home-actions/screen-cvs/items");
      expect(response.status).toBe(403);
      expect(calls).toEqual([]);
    });

    it("returns schedule-interviews items as per-applicant rows (recruiter)", async () => {
      const scheduleItems: HomeActionScheduleItem[] = [
        {
          applicantId: 42,
          rarId: 9,
          firstName: "Sam",
          lastName: "Applicant",
          rarReq: "REQ-1",
          roleName: "Engineer",
          workflowStateName: "Technical interview",
        },
      ];
      const { store, calls } = fakeHomeActionStore({
        items: async () => ({ kind: "schedule", items: scheduleItems }) as HomeActionItemsResponse,
      });
      const agent = await buildAgent("recruiter", store);
      const response = await agent.get("/api/home-actions/schedule-interviews/items");
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ kind: "schedule", items: scheduleItems });
      expect(calls).toEqual([{ op: "items", id: "schedule-interviews", employeeId: 7 }]);
    });

    it("blocks a lower role with 403 and never calls the store (user → schedule-interviews)", async () => {
      const { store, calls } = fakeHomeActionStore({
        items: async () => ({ kind: "applicant", items: [] }) as HomeActionItemsResponse,
      });
      const agent = await buildAgent("user", store);
      const response = await agent.get("/api/home-actions/schedule-interviews/items");
      expect(response.status).toBe(403);
      expect(response.body.error).toBe("You are not permitted to view this list.");
      expect(calls).toEqual([]);
    });

    it("blocks a recruiter with 403 for the manager-only review queue", async () => {
      const { store, calls } = fakeHomeActionStore({
        items: async () => ({ kind: "interview", items: [] }) as HomeActionItemsResponse,
      });
      const agent = await buildAgent("recruiter", store);
      const response = await agent.get("/api/home-actions/review-results/items");
      expect(response.status).toBe(403);
      expect(calls).toEqual([]);
    });

    it("allows a manager to fetch the review queue and returns the interview rows", async () => {
      const interviewItems: HomeActionInterviewItem[] = [
        {
          id: 10,
          applicantId: 50,
          firstName: "Sam",
          lastName: "Applicant",
          rarReq: "REQ-1",
          roleName: "Engineer",
          interviewType: "technical",
          scheduledAt: "2026-10-01T09:00:00.000Z",
          locationName: "Adelaide",
          roomName: "A1",
          mineUnpublished: false,
        },
      ];
      const { store } = fakeHomeActionStore({
        items: async () =>
          ({ kind: "interview", items: interviewItems }) as HomeActionItemsResponse,
      });
      const agent = await buildAgent("manager", store);
      const response = await agent.get("/api/home-actions/review-results/items");
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ kind: "interview", items: interviewItems });
    });

    it("returns 403 for an unknown action id - the role gate rejects it before the store is reached", async () => {
      const { store, calls } = fakeHomeActionStore({
        items: async () => {
          throw new Error("Unknown action id: nope");
        },
      });
      const agent = await buildAgent("admin", store);
      const response = await agent.get("/api/home-actions/nope/items");
      expect(response.status).toBe(403);
      expect(response.body.error).toBe("You are not permitted to view this list.");
      expect(calls).toEqual([]);
    });
  });
});

describe("panel job summary application wiring", () => {
  function jobFixture() {
    const calls: Array<[number, string]> = [];
    const summary = {
      interviewId: 12,
      rarId: 20,
      req: "synthetic-req",
      roleName: "Engineer",
      roleTitle: "Software Engineer",
      departmentName: "Engineering",
      locationName: "Adelaide",
      statusName: "Open",
      quantity: 2,
    };
    const store: InterviewJobStore = {
      get: async (id, username) => {
        calls.push([id, username]);
        return id === 12 ? summary : undefined;
      },
    };
    return { calls, summary, store };
  }
  it("mounts the minimal summary for an ordinary panelist without granting recruitment access", async () => {
    const { store, summary, calls } = jobFixture();
    const agent = request.agent(
      createApp({
        authenticate: authenticatedUser,
        roleLookup: roleLookupFor("user"),
        interviewJobStore: store,
      })
    );
    await agent
      .post("/api/auth/login")
      .send({ username: "synthetic", password: "synthetic" })
      .expect(200);
    const response = await agent.get("/api/interviews/12/job-summary").expect(200);
    expect(response.body).toEqual(summary);
    expect(response.headers["cache-control"]).toBe("no-store");
    await agent.get("/api/rars").expect(403);
    await agent.get("/api/interviews/999/job-summary").expect(404);
    expect(calls).toEqual([
      [12, "jdoe"],
      [999, "jdoe"],
    ]);
  });
  it("requires a real authenticated session before dispatch", async () => {
    const { store, calls } = jobFixture();
    await request(createApp({ interviewJobStore: store }))
      .get("/api/interviews/12/job-summary")
      .expect(401);
    expect(calls).toEqual([]);
  });
  it.each(["0", "01", "12x"])(
    "keeps malformed identifier %s out of the summary store",
    async (id) => {
      const { store, calls } = jobFixture();
      const agent = request.agent(
        createApp({
          authenticate: authenticatedUser,
          roleLookup: roleLookupFor("user"),
          interviewJobStore: store,
        })
      );
      await agent
        .post("/api/auth/login")
        .send({ username: "synthetic", password: "synthetic" })
        .expect(200);
      await agent.get(`/api/interviews/${id}/job-summary`).expect(400);
      await agent.get("/api/interviews/12/job-summary?rarId=99").expect(400);
      expect(calls).toEqual([]);
    }
  );
});

describe("dedicated team API application wiring", () => {
  function teamFixture() {
    const calls: string[] = [];
    const row = {
      id: 10,
      name: "Delegated team",
      orgUnitId: 1,
      orgUnitName: "SDG",
      canManage: true,
    };
    const store: TeamStore = {
      members: async () => [],
      list: async (username) => {
        calls.push(`list:${username}`);
        return { teams: [row], departments: [{ id: 1, name: "SDG" }] };
      },
      create: async (input, username) => {
        calls.push(`create:${username}`);
        return { ...row, ...input };
      },
      update: async (_id, input, username) => {
        calls.push(`update:${username}`);
        return { ...row, ...input };
      },
      remove: async (_id, username) => {
        calls.push(`remove:${username}`);
        return true;
      },
    };
    return { store, calls, row };
  }
  it("mounts manager CRUD without granting unrelated or legacy admin settings", async () => {
    const { store, calls, row } = teamFixture();
    const agent = request.agent(
      createApp({
        authenticate: authenticatedUser,
        roleLookup: roleLookupFor("manager"),
        teamStore: store,
      })
    );
    await agent
      .post("/api/auth/login")
      .send({ username: "synthetic", password: "synthetic" })
      .expect(200);
    const list = await agent.get("/api/teams").expect(200);
    expect(list.body).toEqual({ teams: [row], departments: [{ id: 1, name: "SDG" }] });
    await agent.post("/api/teams").send({ name: "Created", orgUnitId: 1 }).expect(201);
    await agent.patch("/api/teams/10").send({ name: "Edited", orgUnitId: 1 }).expect(200);
    await agent.delete("/api/teams/10").expect(204);
    expect(calls).toEqual(["list:jdoe", "create:jdoe", "update:jdoe", "remove:jdoe"]);
    await agent.get("/api/admin").expect(403);
    await agent
      .post("/api/admin/teams")
      .send({ name: "No legacy grant", orgUnitId: 1 })
      .expect(403);
  });
  it.each(["user", "recruiter", null] as const)(
    "permits only basic team reads for role %s, never writes",
    async (role) => {
      const { store, calls } = teamFixture();
      const agent = request.agent(
        createApp({
          authenticate: authenticatedUser,
          roleLookup: roleLookupFor(role),
          teamStore: store,
        })
      );
      await agent
        .post("/api/auth/login")
        .send({ username: "synthetic", password: "synthetic" })
        .expect(200);
      await agent.get("/api/teams").expect(role === null ? 403 : 200);
      await agent.post("/api/teams").send({ name: "Denied", orgUnitId: 1 }).expect(403);
      await agent.patch("/api/teams/10").send({ name: "Denied", orgUnitId: 1 }).expect(403);
      await agent.delete("/api/teams/10").expect(403);
      expect(calls).toEqual(role === null ? [] : ["list:jdoe"]);
    }
  );
});
