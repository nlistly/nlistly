import { describe, expect, it, vi } from "vitest";
import { createInterviewStore } from "../interviews.js";
import { withOperationalScope } from "../../scope/operationalScope.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";

vi.mock("../../index.js", () => ({ db: undefined }));

const scope = { actorEmployeeId: 7, isAdministrator: false, employeeIds: [7], orgUnitIds: [1] };

function fixture(size: number) {
  const data = memoryDatabase({
    employees: [{ id: 7, firstName: "Alex", lastName: "Panel", namecode: "alex" }],
    applicants: [{ id: 10, firstName: "Taylor", lastName: "Applicant", employeeId: null }],
    rar_applicants: [{ id: 8, rarId: 9, applicantProfileId: 10 }],
    rars: [{ id: 9, roleId: 11, orgUnitId: 1, req: "req-1", hiringManagerEmployeeId: null }],
    roles: [{ id: 11, name: "Engineer" }],
    interview_types: [{ id: 1, name: "technical" }],
    locations: [{ id: 2, name: "Booked office" }],
    rooms: [{ id: 3, locationId: 2, name: "Booked room" }],
    interviews: Array.from({ length: size }, (_, index) => ({
      id: index + 1,
      rarApplicantId: 8,
      interviewTypeId: 1,
      roomId: 3,
      scheduledAt: new Date("2026-12-01T22:30:00Z"),
      durationMinutes: 60,
    })),
    interview_panel_members: Array.from({ length: size }, (_, index) => ({
      id: index + 1,
      interviewId: index + 1,
      employeeId: 7,
      published: false,
      finalSummary: "Own draft",
    })),
  });
  const store = createInterviewStore(
    data.database as unknown as Parameters<typeof createInterviewStore>[0]
  );
  return { ...data, store };
}

describe("batched interview list", () => {
  it("projects per-interview lifecycle flags without changing submission counts or query count", async () => {
    const f = fixture(3);
    f.rows.interview_review_overrides = [{ id: 1, interviewId: 1 }];
    f.rows.interview_review_decisions = [{ id: 1, interviewId: 2 }];
    const rows = await withOperationalScope(scope, () => f.store.listByRar(9));
    expect(rows).toMatchObject([
      { id: 1, reviewOpened: true, reviewDecided: false, publishedCount: 0, isComplete: false },
      { id: 2, reviewOpened: false, reviewDecided: true, publishedCount: 0, isComplete: false },
      { id: 3, reviewOpened: false, reviewDecided: false, publishedCount: 0, isComplete: false },
    ]);
    expect(f.operations.filter((operation) => operation.kind === "select")).toHaveLength(2);
  });

  it.each([1, 25])(
    "loads %i RAR interviews in two queries without expanding the board payload",
    async (size) => {
      const f = fixture(size);
      const rows = await withOperationalScope(scope, () => f.store.listByRar(9));
      expect(rows).toHaveLength(size);
      expect(f.operations.filter((operation) => operation.kind === "select")).toHaveLength(2);
      expect(rows[0]).toEqual({
        id: 1,
        rarApplicantId: 8,
        interviewType: "technical",
        scheduledAt: "2026-12-01T22:30:00.000Z",
        durationMinutes: 60,
        locationId: 2,
        locationName: "Booked office",
        roomId: 3,
        roomName: "Booked room",
        applicantFirstName: null,
        applicantLastName: null,
        rarId: 0,
        rarReq: null,
        roleName: null,
        panelMembers: [
          {
            id: 7,
            firstName: "Alex",
            lastName: "Panel",
            namecode: "alex",
            finalSummary: "Own draft",
            published: false,
          },
        ],
        panelMemberNames: "Alex Panel (alex)",
        publishedCount: 0,
        isComplete: false,
        reviewOpened: false,
        reviewDecided: false,
      });
    }
  );

  it("does not substitute panel access for the board's RAR-management scope", async () => {
    const f = fixture(1);
    f.rows.rars![0]!.orgUnitId = 2;
    expect(await withOperationalScope(scope, () => f.store.listByRar(9))).toEqual([]);
    expect(f.operations.filter((operation) => operation.kind === "select")).toHaveLength(1);
    expect(await withOperationalScope(scope, () => f.store.listByPanelMember(7))).toHaveLength(1);
  });

  it("skips the board panel query for unknown RARs and missing operational scope", async () => {
    const f = fixture(1);
    expect(await withOperationalScope(scope, () => f.store.listByRar(999))).toEqual([]);
    expect(f.operations.filter((operation) => operation.kind === "select")).toHaveLength(1);
    f.operations.length = 0;
    expect(await f.store.listByRar(9)).toEqual([]);
    expect(f.operations.filter((operation) => operation.kind === "select")).toHaveLength(1);
  });

  it.each([1, 25])("loads %i interviews in two queries for both list readers", async (size) => {
    const f = fixture(size);
    for (const read of [() => f.store.listAll(), () => f.store.listByPanelMember(7)]) {
      f.operations.length = 0;
      const result = await withOperationalScope(scope, read);
      expect(result).toHaveLength(size);
      expect(result[0]).toMatchObject({
        applicantFirstName: "Taylor",
        applicantLastName: "Applicant",
        rarId: 9,
        rarReq: "req-1",
        roleName: "Engineer",
        locationId: 2,
        locationName: "Booked office",
        roomId: 3,
        roomName: "Booked room",
        interviewType: "technical",
        publishedCount: 0,
        isComplete: false,
        panelMembers: [
          {
            id: 7,
            firstName: "Alex",
            lastName: "Panel",
            finalSummary: "Own draft",
            published: false,
          },
        ],
      });
      expect(f.operations.filter((operation) => operation.kind === "select")).toHaveLength(2);
    }
  });

  it("skips the panel query for an empty result", async () => {
    const f = fixture(0);
    for (const read of [() => f.store.listAll(), () => f.store.listByPanelMember(7)]) {
      f.operations.length = 0;
      expect(await withOperationalScope(scope, read)).toEqual([]);
      expect(f.operations.filter((operation) => operation.kind === "select")).toHaveLength(1);
    }
  });

  it("keeps publication counts, summaries and empty panels separate per interview", async () => {
    const f = fixture(3);
    f.rows.employees!.push(
      { id: 12, firstName: "Sam", lastName: "Other", namecode: null },
      { id: 13, firstName: "Lee", lastName: "Published", namecode: "lee" }
    );
    f.rows.interview_panel_members = [
      { interviewId: 1, employeeId: 7, published: false, finalSummary: "Own draft" },
      { interviewId: 1, employeeId: 12, published: false, finalSummary: "PRIVATE_OTHER_DRAFT" },
      { interviewId: 1, employeeId: 13, published: true, finalSummary: "Published summary" },
      { interviewId: 2, employeeId: 7, published: true, finalSummary: "Own completed summary" },
      { interviewId: 2, employeeId: 12, published: true, finalSummary: "Other completed summary" },
    ];
    const rows = await withOperationalScope(scope, () => f.store.listAll());
    expect(rows.map((row) => [row.id, row.publishedCount, row.isComplete])).toEqual([
      [1, 1, false],
      [2, 2, true],
      [3, 0, false],
    ]);
    expect(rows[0]!.panelMembers.map((member) => member.finalSummary)).toEqual([
      "Own draft",
      null,
      "Published summary",
    ]);
    expect(rows[1]!.panelMembers.map((member) => member.finalSummary)).toEqual([
      "Own completed summary",
      "Other completed summary",
    ]);
    expect(rows[0]!.panelMemberNames).toBe("Alex Panel (alex), Sam Other, Lee Published (lee)");
    expect(rows[2]!.panelMembers).toEqual([]);
    expect(rows[2]!.panelMemberNames).toBe("");
    expect(JSON.stringify(rows)).not.toContain("PRIVATE_OTHER_DRAFT");
  });

  it.each([false, true])(
    "preserves management versus valid-panel scope (administrator=%s)",
    async (isAdministrator) => {
      const f = fixture(4);
      f.rows.rar_applicants!.push(
        { id: 18, rarId: 19, applicantProfileId: 10 },
        { id: 28, rarId: 19, applicantProfileId: 20 }
      );
      f.rows.rars!.push({ id: 19, roleId: 11, orgUnitId: 2, hiringManagerEmployeeId: null });
      f.rows.applicants!.push({ id: 20, firstName: "Own", lastName: "Candidate", employeeId: 7 });
      f.rows.employees!.push({ id: 99, firstName: "Other", lastName: "Panel", namecode: null });
      f.rows.interviews![1]!.rarApplicantId = 18;
      f.rows.interviews![2]!.rarApplicantId = 28;
      f.rows.interviews![3]!.rarApplicantId = 18;
      f.rows.interview_panel_members![0]!.employeeId = 99;
      f.rows.interview_panel_members![3]!.employeeId = 99;
      const actorScope = { ...scope, isAdministrator };
      expect(
        (await withOperationalScope(actorScope, () => f.store.listAll())).map((row) => row.id)
      ).toEqual(isAdministrator ? [1, 2, 3, 4] : [1, 2]);
      expect(
        (await withOperationalScope(actorScope, () => f.store.listByPanelMember(7))).map(
          (row) => row.id
        )
      ).toEqual([2]);
    }
  );

  it("does not permit reading another employee's panel list", async () => {
    const f = fixture(1);
    expect(await withOperationalScope(scope, () => f.store.listByPanelMember(99))).toEqual([]);
    expect(f.operations).toEqual([]);
    expect(await f.store.listByPanelMember(7)).toEqual([]);
    expect(await f.store.listAll()).toEqual([]);
  });

  it("retains null optional labels and the historical missing-type fallback", async () => {
    const f = fixture(1);
    f.rows.applicants = [];
    f.rows.roles = [];
    f.rows.interview_types = [];
    expect(await withOperationalScope(scope, () => f.store.listAll())).toMatchObject([
      {
        id: 1,
        applicantFirstName: null,
        applicantLastName: null,
        roleName: null,
        interviewType: "technical",
      },
    ]);
  });

  it.each(["rooms", "locations", "rar_applicants", "rars"])(
    "omits interviews missing their required %s relation",
    async (table) => {
      const f = fixture(1);
      f.rows[table] = [];
      expect(await withOperationalScope(scope, () => f.store.listAll())).toEqual([]);
      expect(f.operations.filter((operation) => operation.kind === "select")).toHaveLength(1);
    }
  );
});
