import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../../http/app.js";
import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
import { createApplicantStore } from "../applicants.js";
import { createInterviewStore } from "../interviews.js";
import type { EmployeeStore } from "../../people/employees.js";
import type { db } from "../../index.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";

vi.mock("../../index.js", () => ({ db: undefined, checkDatabase: async () => true }));
vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
afterEach(() => vi.restoreAllMocks());

async function fixture(type: "technical" | "soft-skills" = "technical") {
  const f = memoryDatabase({
    organisation_control: [{ id: 1, revision: 1 }],
    org_units: [{ id: 1, name: "Synthetic", parentId: null }],
    employees: [
      {
        id: 1,
        namecode: "cancel-recruiter",
        firstName: "Synthetic",
        lastName: "Recruiter",
        securityRole: "recruiter",
        disabled: false,
        orgUnitId: 1,
        lineManagerId: null,
      },
    ],
    employee_org_scope_grants: [{ employeeId: 1, orgUnitId: 1, includeDescendants: false }],
    rars: [{ id: 4, orgUnitId: 1, hiringManagerEmployeeId: null }],
    applicants: [{ id: 9, firstName: "Synthetic", lastName: "Applicant", employeeId: null }],
    rar_applicants: [{ id: 7, rarId: 4, applicantProfileId: 9, workflowStateId: 3 }],
    interview_types: [{ id: 1, name: type }],
    interviews: [{ id: 11, rarApplicantId: 7, interviewTypeId: 1 }],
    interview_panel_members: [
      {
        id: 21,
        interviewId: 11,
        employeeId: 2,
        published: false,
        finalSummary: "Synthetic unpublished draft",
      },
    ],
    interview_question_answers: [{ id: 31, panelMemberId: 21, questionId: 41 }],
    interview_question_snapshot: [{ id: 51, interviewId: 11, questionId: 41 }],
    interview_review_decisions: [],
    audit_events: [],
  });
  const database = f.database as unknown as typeof db;
  const unusedWorkflowRead = vi.fn(async () => {
    throw new Error("Cancellation must not inspect rejection states");
  });
  const unusedWorkflowWrite = vi.fn(async () => {
    throw new Error("Cancellation must not change application stage");
  });
  const agent = request.agent(
    createApp({
      authenticate: (req, _res, next) =>
        req.logIn(
          {
            uid: "cancel-recruiter",
            memberOf: ["cn=nlistly-users"],
            authorizedByGroupSearch: true,
          },
          next
        ),
      roleLookup: async () => "recruiter",
      employeeStore: {
        findByNamecode: async () => ({
          id: 1,
          firstName: "Synthetic",
          lastName: "Recruiter",
          securityRole: "recruiter",
        }),
      } as unknown as EmployeeStore,
      organisationStore: delegatedSdgScopeFixture(),
      interviewStore: createInterviewStore(database),
      applicantStore: {
        ...createApplicantStore(database),
        workflowOptions: unusedWorkflowRead,
        changeWorkflowState: unusedWorkflowWrite,
      },
    })
  );
  await agent
    .post("/api/auth/login")
    .send({ username: "synthetic", password: "synthetic" })
    .expect(200);
  return { ...f, agent, unusedWorkflowRead, unusedWorkflowWrite };
}

describe("booking-only cancellation through real HTTP and cancellation store", () => {
  it.each(["technical", "soft-skills"] as const)(
    "removes %s booking children and audits without changing application state",
    async (type) => {
      const f = await fixture(type),
        application = structuredClone(f.rows.rar_applicants);
      const response = await f.agent.delete(`/api/applicants/7/interviews/${type}`);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ cancelled: true });
      expect(f.rows.rar_applicants).toEqual(application);
      for (const table of [
        "interviews",
        "interview_panel_members",
        "interview_question_answers",
        "interview_question_snapshot",
      ])
        expect(f.rows[table]).toEqual([]);
      expect(f.rows.audit_events).toEqual([
        expect.objectContaining({ entityType: "interview", action: "cancelled", entityId: 11 }),
      ]);
      expect(f.unusedWorkflowRead).not.toHaveBeenCalled();
      expect(f.unusedWorkflowWrite).not.toHaveBeenCalled();
    }
  );

  it("rolls back every child deletion when the cancellation audit fails", async () => {
    const f = await fixture(),
      before = structuredClone(f.rows);
    f.failInsertsInto("audit_events");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await f.agent.delete("/api/applicants/7/interviews/technical")).status).toBe(500);
    expect(f.rows).toEqual(before);
  });

  it("rechecks current actor authority even when an older route role would allow cancellation", async () => {
    const f = await fixture();
    f.rows.employees![0]!.securityRole = "user";
    const before = structuredClone(f.rows);
    expect((await f.agent.delete("/api/applicants/7/interviews/technical")).status).toBe(403);
    expect(f.rows).toEqual(before);
  });

  it.each(["published", "decided"])(
    "retains the booking and application when already %s",
    async (state) => {
      const f = await fixture();
      if (state === "published") f.rows.interview_panel_members![0]!.published = true;
      else
        f.rows.interview_review_decisions!.push({ id: 61, interviewId: 11, decision: "proceed" });
      const before = structuredClone(f.rows);
      expect((await f.agent.delete("/api/applicants/7/interviews/technical")).status).toBe(409);
      expect(f.rows).toEqual(before);
    }
  );
});
