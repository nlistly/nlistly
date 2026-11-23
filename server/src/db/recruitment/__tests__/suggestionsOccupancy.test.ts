import { Column, getTableColumns, getTableName, is, SQL, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { memorySql } from "../../../__tests__/fixtures/memoryScopeSql.js";
import { withOperationalScope } from "../../scope/operationalScope.js";
import { createSuggestionStore } from "../suggestions.js";

type Row = Record<string, unknown>;
type Joined = Record<string, Row | undefined>;
const state = vi.hoisted(() => ({ rows: {} as Record<string, Row[]> }));
vi.mock("../../index.js", () => ({ db: { select } }));
const dialect = new PgDialect();

function matches(condition: SQL | undefined, row: Joined): boolean {
  if (!condition) return true;
  const query = dialect.sqlToQuery(condition);
  return Boolean(memorySql(query.sql, query.params, row, state.rows));
}

function select(fields: Record<string, unknown>) {
  let table: Table;
  let condition: SQL | undefined;
  const joins: Array<{ table: Table; on: SQL; left: boolean }> = [];
  const query = {
    from(value: Table) {
      table = value;
      return query;
    },
    where(value: SQL) {
      condition = value;
      return query;
    },
    orderBy(..._columns: unknown[]) {
      return query;
    },
    innerJoin(value: Table, on: SQL) {
      joins.push({ table: value, on, left: false });
      return query;
    },
    leftJoin(value: Table, on: SQL) {
      joins.push({ table: value, on, left: true });
      return query;
    },
    then(resolve: (rows: Row[]) => unknown, reject: (error: unknown) => unknown) {
      return Promise.resolve()
        .then(() => {
          let rows: Joined[] = (state.rows[getTableName(table)] ?? []).map((row) => ({
            [getTableName(table)]: row,
          }));
          for (const join of joins) {
            rows = rows.flatMap((base) => {
              const matching = (state.rows[getTableName(join.table)] ?? [])
                .map((row) => ({ ...base, [getTableName(join.table)]: row }))
                .filter((row) => matches(join.on, row));
              return matching.length ? matching : join.left ? [base] : [];
            });
          }
          return rows
            .filter((row) => matches(condition, row))
            .map((row) =>
              Object.fromEntries(
                Object.entries(fields).map(([key, column]) => {
                  if (!is(column, Column)) throw new Error(`Unsupported projection: ${key}`);
                  const property = Object.entries(getTableColumns(column.table)).find(
                    ([, candidate]) => candidate.name === column.name
                  )?.[0];
                  return [
                    key,
                    property ? (row[getTableName(column.table)]?.[property] ?? null) : null,
                  ];
                })
              )
            );
        })
        .then(resolve, reject);
    },
  };
  return query;
}

const scope = { actorEmployeeId: 99, isAdministrator: false, employeeIds: [99], orgUnitIds: [1] };
const read = <T>(action: () => T): T => withOperationalScope(scope, action);
const NOW = new Date("2026-10-12T09:10:00Z");
const PIN = new Date("2026-11-16T10:00:00Z");
const request = { applicantId: 41, typeName: "technical", locationId: 1, days: 14, now: NOW };

function booking(overrides: Row = {}): Row {
  return {
    id: 101,
    interviewTypeId: 2,
    rarApplicantId: 91,
    scheduledAt: PIN,
    durationMinutes: 60,
    roomId: 1,
    ...overrides,
  };
}

beforeEach(() => {
  state.rows = {
    rars: [1, 2, 3].map((id) => ({ id, orgUnitId: 1, hiringManagerEmployeeId: 99 })),
    rar_applicants: [
      { id: 41, rarId: 1, applicantProfileId: 7 },
      { id: 42, rarId: 2, applicantProfileId: 7 },
      { id: 91, rarId: 3, applicantProfileId: 8 },
    ],
    applicants: [
      { id: 7, firstName: "Candidate", employeeId: null },
      { id: 8, firstName: "Other", employeeId: null },
    ],
    locations: [
      { id: 1, name: "Office", timeZone: "UTC", opensAt: "09:00:00", closesAt: "17:00:00" },
    ],
    rooms: [
      { id: 1, locationId: 1, name: "A1" },
      { id: 2, locationId: 1, name: "A2" },
    ],
    interview_types: [{ id: 1, name: "technical", durationMinutes: 60 }],
    interview_panel_requirements: [],
    employees: [1, 2, 7].map((id) => ({
      id,
      firstName: `Employee ${id}`,
      namecode: `employee${id}`,
      teamId: 1,
      roleId: 10,
      locationId: 1,
      disabled: false,
      orgUnitId: 1,
      securityRole: "user",
    })),
    roles: [{ id: 10, name: "Engineer" }],
    employee_availability: [1, 2, 7].map((employeeId) => ({
      employeeId,
      weekday: 1,
      startTime: "09:00:00",
      endTime: "17:00:00",
    })),
    interviews: [],
    interview_panel_members: [],
  };
  state.rows.employees!.push({
    id: 99,
    namecode: "fixture-manager",
    disabled: false,
    securityRole: "manager",
    orgUnitId: 1,
    lineManagerId: null,
  });
});

describe("suggestion occupancy reads", () => {
  it("suggests required job-role holders and shows nominated calendar slots without a team assignment", async () => {
    state.rows.employees = state.rows.employees!.filter((employee) => employee.id !== 7);
    for (const employee of state.rows.employees!) {
      if (employee.id !== 99) {
        employee.teamId = null;
        employee.roleId = employee.id === 1 ? 10 : 11;
      }
    }
    state.rows.roles = [
      { id: 10, name: "Software Team Leader" },
      { id: 11, name: "Senior Software Team Leader" },
    ];
    state.rows.interview_panel_requirements = [
      { interviewTypeId: 1, roleId: 10, minCount: 1 },
      { interviewTypeId: 1, roleId: 11, minCount: 1 },
    ];
    const result = await read(() => createSuggestionStore().suggest(request));
    expect(result!.panel.map((employee) => employee.employeeId)).toEqual([1, 2]);
    expect(result!.notes).toEqual([]);
    const calendar = await read(() =>
      createSuggestionStore().availabilityWeek({
        ...request,
        weekOf: "2026-10-12",
      })
    );
    expect(calendar!.days.some((day) => day.blocks.some((block) => block.count === 2))).toBe(true);
    const noGrant = { ...scope, orgUnitIds: [] };
    const hidden = await withOperationalScope(noGrant, () =>
      createSuggestionStore().suggest(request)
    );
    expect(hidden!.panel).toEqual([]);
    const hiddenCalendar = await withOperationalScope(noGrant, () =>
      createSuggestionStore().availabilityWeek({
        ...request,
        weekOf: "2026-10-12",
      })
    );
    expect(
      hiddenCalendar!.days.every((day) => day.blocks.every((block) => block.count === 0))
    ).toBe(true);
  });

  it("fails closed without a scope and does not treat a department or RAR label as authority", async () => {
    expect(await createSuggestionStore().suggest(request)).toBeUndefined();
    state.rows.rars![0]!.orgUnitId = 2;
    state.rows.rars![0]!.hiringManagerEmployeeId = null;
    expect(await read(() => createSuggestionStore().suggest(request))).toBeUndefined();
  });

  it("still respects sibling-profile and room occupancy outside the actor's readable RARs", async () => {
    state.rows.rars![1]!.orgUnitId = 2;
    state.rows.rars![1]!.hiringManagerEmployeeId = null;
    state.rows.interviews = [booking({ rarApplicantId: 42, interviewTypeId: 1 })];
    const result = await read(() =>
      createSuggestionStore().suggest({ ...request, pinnedStart: PIN })
    );
    expect(result!.slots).toEqual([]);
    expect(result!.notes).toContain("The applicant is already booked at that time.");
  });

  it("rejects unknown fake SQL rather than accepting an unmodelled scope predicate", () => {
    expect(() => read(() => memorySql("unmodelled_scope_predicate()", [], {}, state.rows))).toThrow(
      "Unsupported test SQL operand"
    );
  });
  it("treats another RAR application for the same profile as busy at a pinned time", async () => {
    state.rows.interviews = [booking({ rarApplicantId: 42, interviewTypeId: 1 })];
    const result = await read(() =>
      createSuggestionStore().suggest({ ...request, pinnedStart: PIN })
    );
    expect(result).toBeDefined();
    expect(result!.slots).toEqual([]);
    expect(result!.notes).toContain("The applicant is already booked at that time.");
  });

  it("omits generated starts while an earlier-started interview is still running", async () => {
    state.rows.interviews = [
      booking({
        rarApplicantId: 41,
        scheduledAt: new Date("2026-10-12T09:00:00Z"),
        durationMinutes: 90,
      }),
    ];
    const result = await read(() => createSuggestionStore().suggest(request));
    expect(result).toBeDefined();
    expect(result!.slots[0]!.scheduledAt).toBe("2026-10-12T10:30:00.000Z");
  });

  it("does not offer an occupied pinned room beyond the default horizon", async () => {
    state.rows.interviews = [booking()];
    const result = await read(() =>
      createSuggestionStore().suggest({ ...request, pinnedStart: PIN, pinnedRoomId: 1 })
    );
    expect(result).toBeDefined();
    expect(result!.slots).toEqual([]);
    expect(result!.notes).toContain("A1 is taken at that time.");
  });

  it("keeps room occupancy when an interview's application was deleted", async () => {
    state.rows.interviews = [booking({ rarApplicantId: 999 })];
    const result = await read(() =>
      createSuggestionStore().suggest({ ...request, pinnedStart: PIN, pinnedRoomId: 1 })
    );
    expect(result!.slots).toEqual([]);
    expect(result!.notes).toContain("A1 is taken at that time.");
  });

  it("drops busy panellists at a pin beyond the horizon but still offers a free room", async () => {
    state.rows.interviews = [booking()];
    state.rows.interview_panel_members = [1, 2].map((employeeId) => ({
      interviewId: 101,
      employeeId,
    }));
    const result = await read(() =>
      createSuggestionStore().suggest({ ...request, pinnedStart: PIN })
    );
    expect(result!.panel.map((member) => member.employeeId)).toEqual([7]);
    expect(result!.slots).toMatchObject([{ scheduledAt: PIN.toISOString(), roomId: 2 }]);
  });

  it("reads a booking starting later inside the pinned interview's full duration", async () => {
    state.rows.interviews = [booking({ scheduledAt: new Date("2026-11-16T10:30:00Z") })];
    const result = await read(() =>
      createSuggestionStore().suggest({ ...request, pinnedStart: PIN, pinnedRoomId: 1 })
    );
    expect(result!.slots).toEqual([]);
  });

  it("uses snapshotted duration for a booking starting before the pin", async () => {
    state.rows.interviews = [
      booking({ scheduledAt: new Date("2026-11-16T09:00:00Z"), durationMinutes: 90 }),
    ];
    const result = await read(() =>
      createSuggestionStore().suggest({ ...request, pinnedStart: PIN, pinnedRoomId: 1 })
    );
    expect(result!.slots).toEqual([]);
  });

  it("keeps touching bookings free at both ends of the pinned interval", async () => {
    state.rows.interviews = [
      booking({ scheduledAt: new Date("2026-11-16T09:00:00Z") }),
      booking({ id: 102, scheduledAt: new Date("2026-11-16T11:00:00Z") }),
    ];
    const result = await read(() =>
      createSuggestionStore().suggest({ ...request, pinnedStart: PIN, pinnedRoomId: 1 })
    );
    expect(result!.slots).toMatchObject([{ scheduledAt: PIN.toISOString(), roomId: 1 }]);
  });

  it("omits generated starts occupied by a sibling application for the same profile", async () => {
    state.rows.interviews = [
      booking({
        rarApplicantId: 42,
        scheduledAt: new Date("2026-10-12T09:00:00Z"),
        durationMinutes: 90,
      }),
    ];
    const result = await read(() => createSuggestionStore().suggest(request));
    expect(result!.slots[0]!.scheduledAt).toBe("2026-10-12T10:30:00.000Z");
  });

  it("ignores only the application and round being rescheduled", async () => {
    state.rows.interviews = [booking({ rarApplicantId: 41, interviewTypeId: 1 })];
    const result = await read(() =>
      createSuggestionStore().suggest({ ...request, pinnedStart: PIN, pinnedRoomId: 1 })
    );
    expect(result!.slots).toMatchObject([{ scheduledAt: PIN.toISOString(), roomId: 1 }]);
  });

  it("does not ignore a different round of the same application", async () => {
    state.rows.interviews = [booking({ rarApplicantId: 41 })];
    const result = await read(() =>
      createSuggestionStore().suggest({ ...request, pinnedStart: PIN })
    );
    expect(result!.slots).toEqual([]);
    expect(result!.notes).toContain("The applicant is already booked at that time.");
  });

  it("does not merge an unrelated profile or exclude an employee whose ID equals the profile ID", async () => {
    state.rows.employees = state.rows.employees!.filter((row) => row.id !== 2);
    state.rows.interviews = [booking()];
    const result = await read(() =>
      createSuggestionStore().suggest({ ...request, pinnedStart: PIN })
    );
    expect(result!.panel.map((member) => member.employeeId)).toEqual([1, 7]);
    expect(result!.slots).toMatchObject([{ scheduledAt: PIN.toISOString(), roomId: 2 }]);
  });

  it("excludes the explicitly linked employee from their own interview panel", async () => {
    state.rows.applicants![0]!.employeeId = 7;
    const result = await read(() =>
      createSuggestionStore().suggest({ ...request, pinnedStart: PIN })
    );
    expect(result!.panel.map((member) => member.employeeId)).toEqual([1, 2]);
  });
});

describe("availability calendar occupancy", () => {
  it("marks the same profile's sibling application busy on a different RAR", async () => {
    state.rows.interviews = [
      booking({
        rarApplicantId: 42,
        interviewTypeId: 1,
        scheduledAt: new Date("2026-10-12T09:30:00Z"),
      }),
    ];
    state.rows.interview_panel_members = [{ interviewId: 101, employeeId: 1 }];
    const result = await read(() =>
      createSuggestionStore().availabilityWeek({ ...request, weekOf: "2026-10-14" })
    );
    expect(result!.weekStart).toBe("2026-10-12");
    const monday = result!.days[0]!.blocks;
    expect(monday[0]).toMatchObject({
      hour: "09:00",
      applicantBusy: true,
      busyRoomIds: [1],
      count: 2,
    });
    expect(monday[1]).toMatchObject({
      hour: "10:00",
      applicantBusy: true,
      busyRoomIds: [1],
      count: 2,
    });
    expect(monday[1]!.panelists.map((member) => member.employeeId)).toEqual([2, 7]);
    expect(monday[2]).toMatchObject({
      hour: "11:00",
      applicantBusy: false,
      busyRoomIds: [],
      count: 3,
    });
  });

  it("shows unrelated applicant occupancy without making the candidate busy", async () => {
    state.rows.interviews = [booking({ scheduledAt: new Date("2026-10-12T10:00:00Z") })];
    const result = await read(() =>
      createSuggestionStore().availabilityWeek({ ...request, weekOf: "2026-10-12" })
    );
    const block = result!.days[0]!.blocks[1]!;
    expect(block).toMatchObject({
      hour: "10:00",
      applicantBusy: false,
      busyRoomIds: [1],
      count: 3,
    });
    expect(block.panelists.map((member) => member.employeeId)).toContain(7);
  });

  it("keeps the current round free when viewing its existing booking", async () => {
    state.rows.interviews = [
      booking({
        rarApplicantId: 41,
        interviewTypeId: 1,
        scheduledAt: new Date("2026-10-12T10:00:00Z"),
      }),
    ];
    state.rows.interview_panel_members = [{ interviewId: 101, employeeId: 1 }];
    const result = await read(() =>
      createSuggestionStore().availabilityWeek({ ...request, weekOf: "2026-10-12" })
    );
    expect(result!.days[0]!.blocks[1]).toMatchObject({
      applicantBusy: false,
      busyRoomIds: [],
      count: 3,
    });
  });

  it("does not claim calendar availability for an employee with no nominations", async () => {
    state.rows.employee_availability = [];
    const result = await read(() =>
      createSuggestionStore().availabilityWeek({ ...request, weekOf: "2026-10-12" })
    );
    expect(result!.days.every((day) => day.blocks.every((block) => block.count === 0))).toBe(true);
  });
});
