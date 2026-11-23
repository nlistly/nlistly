import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import { createApplicantNoteStore } from "../applicantNotes.js";

const state = vi.hoisted(() => ({ database: {} as ReturnType<typeof memoryDatabase>["database"] }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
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

function authorisedStore(username: string, employeeId = 42) {
  fixture.rows.organisation_control = [{ id: 1, revision: 1 }];
  fixture.rows.org_units = [{ id: 1, name: "SDG", parentId: null }];
  fixture.rows.employees = [
    {
      id: employeeId,
      firstName: "Fixture",
      lastName: "Actor",
      namecode: username,
      securityRole: "recruiter",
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
  return createApplicantNoteStore();
}

describe("applicant note author-only ownership", () => {
  it("retains ownership by employee ID after the author's namecode changes", async () => {
    const store = authorisedStore("renamed-alice");
    expect(await store.update(1, "Still my note", "renamed-alice")).toMatchObject({
      outcome: "ok",
      note: { employeeId: 42, body: "Still my note" },
    });
  });
  it.each(["Alice", "alice", "ALICE", "aLiCe"])(
    "allows %s to update their own historical note",
    async (username) => {
      const result = await authorisedStore(username).update(1, "Corrected", username);
      expect(result).toMatchObject({
        outcome: "ok",
        note: { id: 1, body: "Corrected", employeeId: 42 },
      });
      expect(fixture.rows.applicant_notes![0]).toMatchObject({ body: "Corrected", employeeId: 42 });
    }
  );

  it.each(["Alice", "alice", "ALICE", "aLiCe"])(
    "allows %s to remove their own historical note",
    async (username) => {
      expect(await authorisedStore(username).remove(1, username)).toEqual({ outcome: "ok" });
      expect(fixture.rows.applicant_notes).toEqual([]);
    }
  );

  it.each(["Bob", "admin", " Alice", "Alice ", "Álice", "Alice@example.test"])(
    "refuses nonmatching account %j without writing",
    async (username) => {
      const store = authorisedStore(username, 99);
      expect(await store.update(1, "Unauthorized", username)).toEqual({ outcome: "forbidden" });
      expect(await store.remove(1, username)).toEqual({ outcome: "forbidden" });
      expect(fixture.rows.applicant_notes![0]).toMatchObject({
        body: "Original",
        employeeId: 42,
        editedAt: null,
      });
      expect(
        fixture.operations.filter((operation) => ["update", "delete"].includes(operation.kind))
      ).toEqual([]);
    }
  );

  it("does not manufacture ownership for a missing note", async () => {
    const store = authorisedStore("alice");
    expect(await store.update(999, "Missing", "alice")).toEqual({ outcome: "not_found" });
    expect(await store.remove(999, "alice")).toEqual({ outcome: "not_found" });
  });
});
