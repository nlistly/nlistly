import { beforeEach, describe, expect, it, vi } from "vitest";
import { createInterviewCalendarStore } from "../interviewCalendar.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";

vi.mock("../../index.js", () => ({ db: undefined }));
let fixture: ReturnType<typeof memoryDatabase>;
const store = () =>
  createInterviewCalendarStore(
    fixture.database as unknown as Parameters<typeof createInterviewCalendarStore>[0]
  );

beforeEach(() => {
  fixture = memoryDatabase({
    employees: [
      {
        id: 4,
        firstName: "Alex",
        lastName: "Panel",
        namecode: "panel",
        securityRole: "user",
        disabled: false,
        email: "alex@example.test",
      },
      {
        id: 5,
        firstName: "Taylor",
        lastName: "Scheduler",
        namecode: "scheduler",
        securityRole: "recruiter",
        disabled: false,
        email: "taylor@example.test",
      },
      {
        id: 6,
        firstName: "Sam",
        lastName: "Other",
        namecode: "other",
        securityRole: "user",
        disabled: false,
      },
    ],
    interviews: [
      {
        id: 12,
        rarApplicantId: 8,
        interviewTypeId: 1,
        scheduledAt: new Date("2026-12-01T22:30:00Z"),
        durationMinutes: 90,
        calendarRevision: 2,
        roomId: 1,
      },
    ],
    interview_types: [{ id: 1, name: "technical" }],
    rar_applicants: [{ id: 8, rarId: 9, applicantProfileId: 10 }],
    applicants: [{ id: 10, firstName: "Morgan", lastName: "Applicant" }],
    rars: [{ id: 9, roleId: 7, locationId: 3, req: "00123", orgUnitId: 1 }],
    org_units: [{ id: 1, name: "Synthetic calendar unit", parentId: null }],
    employee_org_scope_grants: [{ employeeId: 5, orgUnitId: 1, includeDescendants: false }],
    roles: [{ id: 7, name: "Engineer" }],
    locations: [
      { id: 1, name: "Adelaide office" },
      { id: 2, name: "Melbourne office" },
      { id: 3, name: "Advertised office" },
    ],
    rooms: [
      { id: 1, locationId: 1, name: "Meeting room A" },
      { id: 2, locationId: 2, name: "Meeting room A" },
    ],
    interview_panel_members: [
      { id: 11, interviewId: 12, employeeId: 4, finalSummary: "PRIVATE_DRAFT" },
    ],
  });
});

describe("calendar booked office and room projection (hermetic SQL-driver substitute)", () => {
  it("exposes calendar and self-only email reads, never a self-service employee writer", () => {
    expect(Object.keys(store()).sort()).toEqual(["get", "workEmail"]);
    expect(store()).not.toHaveProperty("setWorkEmail");
    expect(fixture.operations).toEqual([]);
  });
  it("uses the saved booking's office and actual room in the same repeatable-read transaction", async () => {
    const transaction = vi.spyOn(fixture.database, "transaction");
    const calendar = await store().get(12, "panel");
    expect(calendar).toEqual({
      id: 12,
      scheduledAt: "2026-12-01T22:30:00.000Z",
      durationMinutes: 90,
      revision: 2,
      applicantName: "Morgan Applicant",
      roleName: "Engineer",
      interviewType: "technical",
      locationName: "Adelaide office",
      roomName: "Meeting room A",
      req: "00123",
      rarId: 9,
      panel: [{ employeeId: 4, name: "Alex Panel", email: "alex@example.test" }],
    });
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "repeatable read",
      accessMode: "read only",
    });
    expect(fixture.operations).not.toContainEqual({
      kind: "lock",
      table: "employees",
      sql: "share",
    });
    expect(await store().get(12, "scheduler")).toEqual(calendar);
  });
  it("derives the booked office from the selected room, independently of the advertised office", async () => {
    fixture.rows.interviews[0]!.roomId = 2;
    expect(await store().get(12, "panel")).toMatchObject({
      locationName: "Melbourne office",
      roomName: "Meeting room A",
    });
  });
  it.each([{ roomId: 999 }, { roomId: null }])(
    "refuses a missing saved room instead of inventing a location: %j",
    async (saved) => {
      Object.assign(fixture.rows.interviews[0]!, saved);
      await expect(store().get(12, "panel")).rejects.toMatchObject({
        status: 409,
        code: "invalid_interview_location",
        message: expect.stringMatching(/saved interview room.*office/i),
      });
    }
  );
  it("does not reveal a malformed booking to an unrelated ordinary user", async () => {
    fixture.rows.interviews[0]!.roomId = 2;
    expect(await store().get(12, "other")).toBeUndefined();
  });
  it.each([{ disabled: true }, { securityRole: null }])(
    "preserves fail-closed employee authority for %j",
    async (changes) => {
      Object.assign(fixture.rows.employees[0]!, changes);
      expect(await store().get(12, "panel")).toBeUndefined();
      expect(
        fixture.operations.some(
          (operation) => operation.kind === "select" && operation.table === "interviews"
        )
      ).toBe(false);
    }
  );
});
