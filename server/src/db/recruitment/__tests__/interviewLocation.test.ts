import { beforeEach, describe, expect, it, vi } from "vitest";
import { createInterviewStore } from "../interviews.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";

vi.mock("../../index.js", () => ({ db: undefined }));
// Exercise the production booking/read logic with a hermetic SQL driver;
// organisation authority has its own suites and is not the subject here.
vi.mock("../../scope/operationalScope.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../scope/operationalScope.js")>()),
  operationalApplicationPredicate: () => undefined,
  operationalInterviewPredicate: () => undefined,
  operationalEmployeePredicate: () => undefined,
  operationalTransaction: (
    database: { transaction: (action: unknown) => unknown },
    _username: string,
    _permission: string,
    action: unknown
  ) => database.transaction(action),
}));
vi.mock("../../../notifications/domain.js", () => ({ enqueuePanelAssignmentEmails: vi.fn() }));
let fixture: ReturnType<typeof memoryDatabase>;
const store = () =>
  createInterviewStore(fixture.database as unknown as Parameters<typeof createInterviewStore>[0]);
const input = () => ({
  scheduledAt: "2026-12-01T22:30:00Z",
  locationId: 2,
  roomId: 2,
  panelMemberIds: [],
});
beforeEach(() => {
  fixture = memoryDatabase({
    employees: [
      { id: 4, firstName: "Alex", lastName: "Panel", disabled: false, securityRole: "user" },
    ],
    applicants: [{ id: 10, employeeId: null }],
    rar_applicants: [{ id: 8, rarId: 9, applicantProfileId: 10 }],
    rars: [{ id: 9, roleId: 7, orgUnitId: 1, locationId: 1 }],
    interview_types: [{ id: 1, name: "technical", durationMinutes: 60 }],
    locations: [
      { id: 1, name: "Advertised office" },
      { id: 2, name: "Booked office" },
    ],
    rooms: [{ id: 2, locationId: 2, name: "Booked room" }],
    interviews: [],
  });
});
describe("normalized interview booking location", () => {
  it("persists only the room and derives the API office through that room", async () => {
    const result = await store().create(8, "technical", input(), "scheduler");
    expect(fixture.rows.interviews).toHaveLength(1);
    expect(fixture.rows.interviews[0]).not.toHaveProperty("locationId");
    expect(result).toMatchObject({
      locationId: 2,
      locationName: "Booked office",
      roomId: 2,
      roomName: "Booked room",
    });
    expect(await store().find(8, "technical")).toMatchObject({
      locationId: 2,
      locationName: "Booked office",
    });
  });
  it.each(["create", "update"] as const)(
    "%s refuses a picker office that does not match its locked room",
    async (method) => {
      await expect(
        store()[method](8, "technical", { ...input(), locationId: 1 }, "scheduler")
      ).rejects.toMatchObject({ status: 400, code: "invalid_interview_location" });
      expect(
        fixture.operations.filter((operation) => ["insert", "update"].includes(operation.kind))
      ).toEqual([]);
    }
  );
  it.each([999, null])(
    "refuses a missing room (%s) instead of scheduling roomless",
    async (roomId) => {
      await expect(
        store().create(8, "technical", { ...input(), roomId: roomId as number }, "scheduler")
      ).rejects.toMatchObject({ status: 400, code: "invalid_interview_location" });
    }
  );
});
