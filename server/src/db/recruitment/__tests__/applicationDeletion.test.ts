import { describe, expect, it, vi } from "vitest";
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

function fixture(stateId = 1) {
  const f = memoryDatabase({
    organisation_control: [{ id: 1, revision: 1 }],
    org_units: [{ id: 1, name: "Synthetic", parentId: null }],
    employees: [
      {
        id: 1,
        namecode: "delete-manager",
        firstName: "Synthetic",
        lastName: "Manager",
        securityRole: "manager",
        disabled: false,
        orgUnitId: 1,
        lineManagerId: null,
      },
    ],
    employee_org_scope_grants: [{ employeeId: 1, orgUnitId: 1, includeDescendants: false }],
    rars: [{ id: 4, orgUnitId: 1, req: null, link: "Synthetic", hiringManagerEmployeeId: null }],
    applicants: [{ id: 9, firstName: "Synthetic", lastName: "Applicant", employeeId: null }],
    rar_applicants: [{ id: 7, rarId: 4, applicantProfileId: 9, workflowStateId: stateId }],
    workflow_states: [
      { id: 1, name: "Renamed entry", section: "entry", sortOrder: 1 },
      { id: 2, name: "Screened", section: "screening", sortOrder: 2 },
    ],
    interviews: [],
    applicant_notes: [
      { id: 10, rarApplicantId: 7, employeeId: 1, body: "Retained until permitted deletion" },
    ],
    audit_events: [],
  });
  return { ...f, store: createApplicantStore(f.database as unknown as typeof db) };
}

describe("atomic current-entry application deletion", () => {
  it("rejects a current non-entry state before deleting notes or application", async () => {
    const f = fixture(2),
      before = structuredClone(f.rows);
    await expect(f.store.remove(7, "delete-manager")).rejects.toMatchObject({
      status: 409,
      code: "application_not_in_entry",
    });
    expect(f.rows).toEqual(before);
    expect(f.operations.filter((op) => op.kind === "delete")).toEqual([]);
  });

  it("fails closed when the locked application has no current workflow definition", async () => {
    const f = fixture(99),
      before = structuredClone(f.rows);
    await expect(f.store.remove(7, "delete-manager")).rejects.toMatchObject({
      status: 409,
      code: "application_not_in_entry",
    });
    expect(f.rows).toEqual(before);
  });

  it("uses the entry section rather than its display name and retains canonical identity", async () => {
    const f = fixture();
    expect(await f.store.remove(7, "delete-manager")).toBe(true);
    expect(f.rows.rar_applicants).toEqual([]);
    expect(f.rows.applicant_notes).toEqual([]);
    expect(f.rows.applicants).toHaveLength(1);
    expect(f.rows.audit_events).toEqual([
      expect.objectContaining({ action: "deleted", entityId: 7 }),
    ]);
    expect(
      f.operations.filter((op) => op.kind === "lock" && op.table === "workflow_states")
    ).toEqual([expect.objectContaining({ sql: "share" })]);
  });

  it("preserves application, notes and identity when the deletion audit fails", async () => {
    const f = fixture(),
      before = structuredClone(f.rows);
    f.failInsertsInto("audit_events");
    await expect(f.store.remove(7, "delete-manager")).rejects.toThrow("simulated storage failure");
    expect(f.rows).toEqual(before);
  });

  it("rechecks state inside the real delete store after the mounted HTTP preflight", async () => {
    const f = fixture();
    const agent = request.agent(
      createApp({
        authenticate: (req, _res, next) =>
          req.logIn(
            {
              uid: "delete-manager",
              memberOf: ["cn=nlistly-users"],
              authorizedByGroupSearch: true,
            },
            next
          ),
        roleLookup: async () => "manager",
        employeeStore: {
          findByNamecode: async () => ({
            id: 1,
            firstName: "Synthetic",
            lastName: "Manager",
            securityRole: "manager",
          }),
        } as unknown as EmployeeStore,
        organisationStore: delegatedSdgScopeFixture(),
        interviewStore: createInterviewStore(f.database as unknown as typeof db),
        applicantStore: {
          ...f.store,
          remove: async (id, username) => {
            f.rows.rar_applicants![0]!.workflowStateId = 2;
            return f.store.remove(id, username);
          },
        },
      })
    );
    await agent
      .post("/api/auth/login")
      .send({ username: "synthetic", password: "synthetic" })
      .expect(200);
    const response = await agent.delete("/api/applicants/7");
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("application_not_in_entry");
    expect(f.rows.rar_applicants).toEqual([expect.objectContaining({ id: 7, workflowStateId: 2 })]);
    expect(f.rows.applicant_notes).toHaveLength(1);
    expect(f.rows.audit_events).toEqual([]);
  });
});
