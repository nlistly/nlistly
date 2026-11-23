import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
import request from "supertest";
import { beforeEach, expect, it, vi } from "vitest";
import type { RequestHandler } from "express";
import type { SecurityRole } from "@nlistly/shared";
import { createApp } from "../../../http/app.js";
import { createApplicantNoteStore } from "../../../db/recruitment/applicantNotes.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import type { EmployeeStore } from "../../../db/people/employees.js";
const state = vi.hoisted(() => ({ database: {} as ReturnType<typeof memoryDatabase>["database"] }));
vi.mock("../../../db/index.js", () => ({
  get db() {
    return state.database;
  },
  checkDatabase: async () => false,
}));
let fixture: ReturnType<typeof memoryDatabase>;
beforeEach(() => {
  fixture = memoryDatabase({
    applicant_notes: [
      {
        id: 1,
        rarApplicantId: 3,
        body: "Original",
        employeeId: 42,
        createdAt: new Date("2026-09-01T00:00:00Z"),
        editedAt: null,
      },
    ],
    employees: [],
  });
  state.database = fixture.database;
});
async function clientFor(username: string, role: SecurityRole) {
  const employeeId = username.toLowerCase() === "alice" ? 42 : 99;
  fixture.rows.organisation_control = [{ id: 1, revision: 1 }];
  fixture.rows.org_units = [{ id: 1, name: "SDG", parentId: null }];
  fixture.rows.employees = [
    {
      id: employeeId,
      firstName: "Fixture",
      lastName: "Actor",
      namecode: username,
      securityRole: role,
      disabled: false,
      orgUnitId: 1,
      lineManagerId: null,
    },
  ];
  if (employeeId !== 42)
    fixture.rows.employees.push({
      id: 42,
      namecode: "Alice",
      firstName: "Alice",
      lastName: "Author",
      securityRole: "recruiter",
      disabled: false,
      orgUnitId: 1,
      lineManagerId: null,
    });
  fixture.rows.employee_org_scope_grants = [{ employeeId, orgUnitId: 1, includeDescendants: true }];
  fixture.rows.rars = [{ id: 2, orgUnitId: 1, hiringManagerEmployeeId: null }];
  fixture.rows.rar_applicants = [{ id: 3, rarId: 2 }];
  const authenticate: RequestHandler = (req, _res, next) =>
    req.logIn({ uid: username, authorizedByGroupSearch: true }, (error) =>
      next(error ?? undefined)
    );
  const employeeStore = {
    findByNamecode: async () => ({
      id: employeeId,
      firstName: "Fixture",
      lastName: "Person",
      securityRole: role,
    }),
  } as unknown as EmployeeStore;
  const client = request.agent(
    createApp({
      organisationStore: delegatedSdgScopeFixture(employeeId),
      authenticate,
      employeeStore,
      roleLookup: async () => role,
      applicantNoteStore: createApplicantNoteStore(),
    })
  );
  await client.post("/api/auth/login").send({ username, password: "fixture" }).expect(200);
  return client;
}
it.each(["alice", "ALICE", "aLiCe"])(
  "preserves author-only edit/delete across supported case spelling %s",
  async (username) => {
    const client = await clientFor(username, "recruiter");
    const edited = await client
      .patch("/api/applicant-notes/1")
      .send({ body: "Corrected" })
      .expect(200);
    expect(edited.body).toMatchObject({ id: 1, body: "Corrected", employeeId: 42 });
    expect(fixture.rows.applicant_notes[0]).toMatchObject({ body: "Corrected", employeeId: 42 });
    await client.delete("/api/applicant-notes/1").expect(204);
    expect(fixture.rows.applicant_notes).toEqual([]);
  }
);
it.each(["admin", " Alice", "Álice"])(
  "does not give another account %s an administrator override",
  async (username) => {
    const client = await clientFor(username, "admin");
    await client.patch("/api/applicant-notes/1").send({ body: "Unauthorized" }).expect(403);
    await client.delete("/api/applicant-notes/1").expect(403);
    expect(fixture.rows.applicant_notes[0]).toMatchObject({
      body: "Original",
      employeeId: 42,
      editedAt: null,
    });
  }
);
