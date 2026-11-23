import { describe, expect, it } from "vitest";
import { instantAt } from "@nlistly/shared";
import {
  composePanel,
  foldServiceHistory,
  insideAvailability,
  nominatedForBlock,
  panelReasons,
  rankCandidates,
  rankCandidatesForSlot,
  rankSlots,
  searchSlots,
  type AvailabilityWindow,
  type BookingWindow,
  type CandidateSlot,
  type PanelCandidate,
} from "../suggestions.js";

function candidate(over: Partial<PanelCandidate> = {}): PanelCandidate {
  return {
    employeeId: 1,
    firstName: "Ada",
    lastName: "Lovelace",
    namecode: "alovelace",
    roleId: 10,
    roleName: "Software Team Leader",
    timeZone: null,
    lastServedAt: null,
    servicesInWindow: 0,
    ...over,
  };
}

function slot(over: Partial<CandidateSlot> = {}): CandidateSlot {
  return {
    scheduledAt: "2026-10-12T09:00:00.000Z",
    durationMinutes: 60,
    roomId: 1,
    roomName: "A1",
    outsideAvailability: [],
    ...over,
  };
}

describe("foldServiceHistory", () => {
  const windowStart = new Date("2026-04-01T00:00:00.000Z");

  it("takes the most recent service and counts only those in the window", () => {
    const history = foldServiceHistory(
      [
        { employeeId: 1, scheduledAt: new Date("2026-01-05T09:00:00.000Z") },
        { employeeId: 1, scheduledAt: new Date("2026-09-05T09:00:00.000Z") },
        { employeeId: 1, scheduledAt: new Date("2026-08-05T09:00:00.000Z") },
        { employeeId: 2, scheduledAt: new Date("2026-02-05T09:00:00.000Z") },
      ],
      windowStart,
      new Date("2026-10-07T00:00:00.000Z")
    );
    expect(history.get(1)).toEqual({
      lastServedAt: "2026-09-05T09:00:00.000Z",
      servicesInWindow: 2,
    });
    expect(history.get(2)).toEqual({
      lastServedAt: "2026-02-05T09:00:00.000Z",
      servicesInWindow: 0,
    });
  });

  it("says nothing about someone who has never served", () => {
    expect(
      foldServiceHistory([], windowStart, new Date("2026-10-07T00:00:00.000Z")).get(7)
    ).toBeUndefined();
  });

  it("does not count an upcoming commitment in the trailing window, but still reports it as the last service", () => {
    const history = foldServiceHistory(
      [
        { employeeId: 1, scheduledAt: new Date("2026-01-05T09:00:00.000Z") },
        { employeeId: 1, scheduledAt: new Date("2026-12-05T09:00:00.000Z") },
      ],
      windowStart,
      new Date("2026-10-07T00:00:00.000Z")
    );
    expect(history.get(1)!.lastServedAt).toBe("2026-12-05T09:00:00.000Z");
    expect(history.get(1)!.servicesInWindow).toBe(0);
  });
});

describe("rankCandidates (the rotation)", () => {
  it("puts whoever has never served first, then the longest-ago service", () => {
    const ranked = rankCandidates([
      candidate({ employeeId: 1, namecode: "recent", lastServedAt: "2026-09-01T09:00:00.000Z" }),
      candidate({ employeeId: 2, namecode: "never" }),
      candidate({ employeeId: 3, namecode: "oldest", lastServedAt: "2026-05-01T09:00:00.000Z" }),
    ]);
    expect(ranked.map((entry) => entry.namecode)).toEqual(["never", "oldest", "recent"]);
  });

  it("breaks a tie on recent load, then on namecode", () => {
    const ranked = rankCandidates([
      candidate({ employeeId: 1, namecode: "busy", lastServedAt: null, servicesInWindow: 4 }),
      candidate({ employeeId: 2, namecode: "light", lastServedAt: null, servicesInWindow: 1 }),
      candidate({ employeeId: 3, namecode: "also-light", lastServedAt: null, servicesInWindow: 1 }),
    ]);
    expect(ranked.map((entry) => entry.namecode)).toEqual(["also-light", "light", "busy"]);
  });

  it("never mutates the list it is given", () => {
    const input = [candidate({ namecode: "b" }), candidate({ employeeId: 2, namecode: "a" })];
    rankCandidates(input);
    expect(input.map((entry) => entry.namecode)).toEqual(["b", "a"]);
  });
});

describe("composePanel", () => {
  const ranked = [
    candidate({ employeeId: 1, namecode: "a", roleId: 10, roleName: "Senior Team Leader" }),
    candidate({ employeeId: 2, namecode: "b", roleId: 10, roleName: "Senior Team Leader" }),
    candidate({ employeeId: 3, namecode: "c", roleId: 11, roleName: "Team Leader" }),
    candidate({ employeeId: 4, namecode: "d", roleId: 12, roleName: "Engineer" }),
  ];

  it("fills each required role from the top of the ranking", () => {
    const { chosen, unfilled } = composePanel(ranked, [
      { roleId: 10, minCount: 1, roleName: "Senior Team Leader" },
      { roleId: 11, minCount: 1, roleName: "Team Leader" },
    ]);
    expect(chosen.map((entry) => entry.employeeId)).toEqual([1, 3]);
    expect(unfilled).toEqual([]);
  });

  it("takes more than one of a role when the type asks for it", () => {
    const { chosen } = composePanel(ranked, [
      { roleId: 10, minCount: 2, roleName: "Senior Team Leader" },
    ]);
    expect(chosen.map((entry) => entry.employeeId)).toEqual([1, 2]);
  });

  it("tops up to the minimum panel size from whoever is left", () => {
    const { chosen } = composePanel(ranked, [
      { roleId: 10, minCount: 1, roleName: "Senior Team Leader" },
    ]);
    expect(chosen.map((entry) => entry.employeeId)).toEqual([1, 2]);
  });

  it("composes a panel from any employees when a type has no requirements", () => {
    const { chosen, unfilled } = composePanel(ranked, []);
    expect(chosen.map((entry) => entry.employeeId)).toEqual([1, 2]);
    expect(unfilled).toEqual([]);
  });

  it("names a requirement nobody can satisfy rather than skipping it", () => {
    const { chosen, unfilled } = composePanel(ranked, [
      { roleId: 99, minCount: 1, roleName: "Principal Team Leader" },
    ]);
    expect(unfilled).toEqual(["1 × Principal Team Leader"]);
    expect(chosen.map((entry) => entry.employeeId)).toEqual([1, 2]);
  });

  it("returns the panel in rank order", () => {
    const { chosen } = composePanel(
      [ranked[3]!, ranked[0]!, ranked[1]!],
      [{ roleId: 10, minCount: 2, roleName: "Senior Team Leader" }]
    );
    expect(chosen.map((entry) => entry.employeeId)).toEqual([1, 2]);
  });
});

describe("panelReasons", () => {
  const options = { windowMonths: 6, timeZone: "Australia/Adelaide" };

  it("says so when the employee has never served", () => {
    expect(panelReasons(candidate({ lastServedAt: null }), options)).toEqual([
      "Has not served on a panel yet",
    ]);
  });

  it("gives the short date and the recent load", () => {
    const reasons = panelReasons(
      candidate({ lastServedAt: "2026-08-04T02:30:00.000Z", servicesInWindow: 2 }),
      options
    );
    expect(reasons).toEqual(["Last served 4 Aug", "2 in the last 6 months"]);
  });

  it("distinguishes a stale last service from recent work", () => {
    const reasons = panelReasons(
      candidate({ lastServedAt: "2026-05-01T02:30:00.000Z", servicesInWindow: 0 }),
      options
    );
    expect(reasons[1]).toBe("none in the last 6 months");
  });

  it("says 'next serves' when the commitment is still ahead of them", () => {
    const reasons = panelReasons(
      candidate({ lastServedAt: "2026-12-05T02:30:00.000Z", servicesInWindow: 0 }),
      { ...options, now: new Date("2026-10-07T00:00:00.000Z") }
    );
    expect(reasons[0]).toBe("Next serves 5 Dec");
  });
});

describe("insideAvailability", () => {
  const week: AvailabilityWindow[] = [{ weekday: 1, startTime: "09:00:00", endTime: "17:00:00" }];
  const mondayMorning = instantAt(2026, 10, 12, 9, 0, "Australia/Adelaide");

  it("treats an empty week as no preference, not as never available", () => {
    expect(insideAvailability(mondayMorning, 60, [], "Australia/Adelaide")).toBe(true);
  });

  it("accepts a slot fully inside a nominated window", () => {
    expect(insideAvailability(mondayMorning, 60, week, "Australia/Adelaide")).toBe(true);
  });

  it("refuses a slot that starts before, or would end after, the window", () => {
    const earlier = instantAt(2026, 10, 12, 8, 30, "Australia/Adelaide");
    expect(insideAvailability(earlier, 60, week, "Australia/Adelaide")).toBe(false);
    const lateAfternoon = instantAt(2026, 10, 12, 16, 30, "Australia/Adelaide");
    expect(insideAvailability(lateAfternoon, 60, week, "Australia/Adelaide")).toBe(false);
  });

  it("refuses a nominated day that the slot is not on, in their own clock", () => {
    const tuesday = instantAt(2026, 10, 13, 9, 0, "Australia/Adelaide");
    expect(insideAvailability(tuesday, 60, week, "Australia/Adelaide")).toBe(false);
  });

  it("judges the slot in the employee's zone, not the location's", () => {
    const nineAdelaide = instantAt(2026, 10, 12, 9, 0, "Australia/Adelaide");
    const opensHalfPast: AvailabilityWindow[] = [
      { weekday: 1, startTime: "09:30:00", endTime: "17:00:00" },
    ];
    expect(insideAvailability(nineAdelaide, 60, opensHalfPast, "Australia/Melbourne")).toBe(true);
    expect(insideAvailability(nineAdelaide, 60, week, "Australia/Melbourne")).toBe(true);
    const opensTen: AvailabilityWindow[] = [
      { weekday: 1, startTime: "10:00:00", endTime: "17:00:00" },
    ];
    expect(insideAvailability(nineAdelaide, 60, opensTen, "Australia/Melbourne")).toBe(false);
  });
});

describe("nominatedForBlock (the calendar's highlight)", () => {
  const week: AvailabilityWindow[] = [{ weekday: 1, startTime: "09:00:00", endTime: "17:00:00" }];
  const mondayMorning = instantAt(2026, 10, 12, 9, 0, "Australia/Adelaide");

  it("claims only a block a nomination actually covers", () => {
    expect(nominatedForBlock(mondayMorning, 60, week, "Australia/Adelaide")).toBe(true);
  });

  it("claims nothing for an empty week - the opposite of insideAvailability", () => {
    expect(insideAvailability(mondayMorning, 60, [], "Australia/Adelaide")).toBe(true);
    expect(nominatedForBlock(mondayMorning, 60, [], "Australia/Adelaide")).toBe(false);
  });

  it("claims nothing for a block the nomination does not cover", () => {
    const tuesday = instantAt(2026, 10, 13, 9, 0, "Australia/Adelaide");
    expect(nominatedForBlock(tuesday, 60, week, "Australia/Adelaide")).toBe(false);
    const late = instantAt(2026, 10, 12, 16, 30, "Australia/Adelaide");
    expect(nominatedForBlock(late, 60, week, "Australia/Adelaide")).toBe(false);
  });
});

describe("searchSlots", () => {
  const mondayMorning = instantAt(2026, 10, 12, 9, 0, "Australia/Adelaide");
  const mondayNoon = instantAt(2026, 10, 12, 12, 0, "Australia/Adelaide");
  const rooms = [
    { id: 1, name: "A1" },
    { id: 2, name: "A2" },
  ];
  const base = {
    durationMinutes: 60,
    rooms,
    bookings: [] as BookingWindow[],
    applicantProfileId: 50,
    panelMemberIds: [1, 2],
    availability: new Map(),
    nameOf: (employeeId: number) => `Employee ${employeeId}`,
  };

  it("keeps a slot when the applicant, the panel and a room are all free", () => {
    const slots = searchSlots({ ...base, starts: [mondayMorning] });
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({ roomId: 1, roomName: "A1", outsideAvailability: [] });
  });

  it("drops a slot the applicant is already booked in", () => {
    const slots = searchSlots({
      ...base,
      starts: [mondayMorning],
      bookings: [
        {
          start: mondayMorning.getTime(),
          end: mondayMorning.getTime() + 3_600_000,
          roomId: 1,
          applicantProfileId: 50,
          panelMemberIds: [],
        },
      ],
    });
    expect(slots).toEqual([]);
  });

  it("drops a slot a panellist is already booked in, and leaves the applicant's own alone", () => {
    const panelClash = searchSlots({
      ...base,
      starts: [mondayMorning],
      bookings: [
        {
          start: mondayMorning.getTime(),
          end: mondayMorning.getTime() + 3_600_000,
          roomId: 1,
          applicantProfileId: 99,
          panelMemberIds: [2],
        },
      ],
    });
    expect(panelClash).toEqual([]);
  });

  it("takes the next free room when the first is taken", () => {
    const slots = searchSlots({
      ...base,
      starts: [mondayMorning],
      bookings: [
        {
          start: mondayMorning.getTime(),
          end: mondayMorning.getTime() + 3_600_000,
          roomId: 1,
          applicantProfileId: 99,
          panelMemberIds: [],
        },
      ],
    });
    expect(slots).toHaveLength(1);
    expect(slots[0]!.roomId).toBe(2);
  });

  it("drops the slot when every room is taken", () => {
    const slots = searchSlots({
      ...base,
      starts: [mondayMorning],
      bookings: rooms.map((room) => ({
        start: mondayMorning.getTime(),
        end: mondayMorning.getTime() + 3_600_000,
        roomId: room.id,
        applicantProfileId: 99,
        panelMemberIds: [],
      })),
    });
    expect(slots).toEqual([]);
  });

  it("does not mind two touching windows - a slot starting when another ends is free", () => {
    const slots = searchSlots({
      ...base,
      starts: [mondayNoon],
      bookings: [
        {
          start: mondayNoon.getTime() - 3_600_000,
          end: mondayNoon.getTime(),
          roomId: 1,
          applicantProfileId: 99,
          panelMemberIds: [1],
        },
      ],
    });
    expect(slots).toHaveLength(1);
  });

  it("names the panellists a slot falls outside of", () => {
    const slots = searchSlots({
      ...base,
      starts: [mondayMorning],
      availability: new Map([
        [
          1,
          {
            timeZone: "Australia/Adelaide",
            windows: [{ weekday: 1, startTime: "13:00:00", endTime: "17:00:00" }],
          },
        ],
        [2, { timeZone: "Australia/Adelaide", windows: [] }],
      ]),
    });
    expect(slots[0]!.outsideAvailability).toEqual(["Employee 1"]);
  });
});

describe("rankCandidatesForSlot (the inverted search)", () => {
  const start = instantAt(2026, 10, 14, 12, 0, "Australia/Adelaide");
  const week: AvailabilityWindow[] = [{ weekday: 3, startTime: "12:00:00", endTime: "13:00:00" }];
  const ranked = [
    candidate({ employeeId: 1, namecode: "a" }),
    candidate({ employeeId: 2, namecode: "b" }),
    candidate({ employeeId: 3, namecode: "c" }),
  ];
  const availability = new Map([
    [1, { timeZone: "Australia/Adelaide", windows: week }],
    [2, { timeZone: "Australia/Adelaide", windows: [] }],
    [3, { timeZone: "Australia/Adelaide", windows: week }],
  ]);

  it("keeps the rotation order inside each group", () => {
    const ordered = rankCandidatesForSlot(ranked, {
      start,
      durationMinutes: 60,
      bookings: [],
      availability,
    });
    expect(ordered.map((entry) => entry.employeeId)).toEqual([1, 2, 3]);
  });

  it("drops anyone already booked at that instant, whatever their week", () => {
    const ordered = rankCandidatesForSlot(ranked, {
      start,
      durationMinutes: 60,
      bookings: [
        {
          start: start.getTime(),
          end: start.getTime() + 3_600_000,
          roomId: 1,
          applicantProfileId: 99,
          panelMemberIds: [1, 2],
        },
      ],
      availability,
    });
    expect(ordered.map((entry) => entry.employeeId)).toEqual([3]);
  });

  it("asks employees outside their nominated week last, but still asks them", () => {
    const ordered = rankCandidatesForSlot(ranked, {
      start,
      durationMinutes: 60,
      bookings: [],
      availability: new Map([
        [
          1,
          {
            timeZone: "Australia/Adelaide",
            windows: [{ weekday: 1, startTime: "09:00:00", endTime: "17:00:00" }],
          },
        ],
        [2, { timeZone: "Australia/Adelaide", windows: week }],
      ]),
    });
    expect(ordered.map((entry) => entry.employeeId)).toEqual([2, 3, 1]);
  });

  it("treats an employee with no nominated week as able to take it", () => {
    const ordered = rankCandidatesForSlot([ranked[0]!], {
      start,
      durationMinutes: 60,
      bookings: [],
      availability: new Map(),
    });
    expect(ordered.map((entry) => entry.employeeId)).toEqual([1]);
  });
});

describe("rankSlots", () => {
  it("prefers the slot that keeps the whole panel inside their week, then the earliest", () => {
    const ranked = rankSlots([
      slot({ scheduledAt: "2026-10-12T09:00:00.000Z", outsideAvailability: ["Ada"] }),
      slot({ scheduledAt: "2026-10-13T09:00:00.000Z", outsideAvailability: [] }),
      slot({ scheduledAt: "2026-10-14T09:00:00.000Z", outsideAvailability: [] }),
      slot({ scheduledAt: "2026-10-15T09:00:00.000Z", outsideAvailability: ["Ada", "Grace"] }),
    ]);
    expect(ranked.map((entry) => entry.scheduledAt)).toEqual([
      "2026-10-13T09:00:00.000Z",
      "2026-10-14T09:00:00.000Z",
      "2026-10-12T09:00:00.000Z",
      "2026-10-15T09:00:00.000Z",
    ]);
  });
});
