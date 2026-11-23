import { describe, expect, it } from "vitest";
import {
  BUSINESS_WEEKDAYS,
  candidateStarts,
  checkBookingWindow,
  clockBoundaries,
  hourBlockLabels,
  instantAt,
  isOnStartGrid,
  isoWeekdayOf,
  MAX_WEEKLY_SLOTS,
  parseClockTime,
  shiftIsoDate,
  startTimesForDay,
  wallClockIn,
  weekStartOf,
  weeklySlotError,
  weeklySlotsError,
  zonedParts,
} from "@nlistly/shared";

const ADELAIDE = { timeZone: "Australia/Adelaide", opensAt: "09:00:00", closesAt: "17:00:00" };
const MELBOURNE = { timeZone: "Australia/Melbourne", opensAt: "09:00:00", closesAt: "17:00:00" };

describe("zonedParts / instantAt", () => {
  it("reads an instant in a named zone", () => {
    const parts = zonedParts("2026-10-12T23:30:00.000Z", "Australia/Adelaide");
    expect(parts).toMatchObject({ hour: 10, minute: 0, isoWeekday: 2, day: 13, month: 10 });
  });

  it("builds the instant for a wall-clock time in a zone, independent of the host zone", () => {
    expect(instantAt(2026, 10, 12, 9, 0, "Australia/Adelaide").toISOString()).toBe(
      "2026-10-11T22:30:00.000Z"
    );
    expect(instantAt(2026, 10, 12, 9, 0, "Australia/Melbourne").toISOString()).toBe(
      "2026-10-11T22:00:00.000Z"
    );
  });

  it("round-trips wall-clock → instant → wall-clock across a daylight-saving change", () => {
    for (const day of [3, 4, 5]) {
      const instant = instantAt(2026, 10, day, 9, 0, "Australia/Adelaide");
      const parts = zonedParts(instant, "Australia/Adelaide");
      expect({ day: parts.day, hour: parts.hour, minute: parts.minute }).toEqual({
        day,
        hour: 9,
        minute: 0,
      });
    }
  });
});

describe("isOnStartGrid / parseClockTime", () => {
  it("allows only the hour and the half hour", () => {
    expect(isOnStartGrid(13, 0)).toBe(true);
    expect(isOnStartGrid(13, 30)).toBe(true);
    expect(isOnStartGrid(13, 10)).toBe(false);
    expect(isOnStartGrid(13, 45)).toBe(false);
  });

  it("parses the clock strings the database returns", () => {
    expect(parseClockTime("09:00:00")).toBe(540);
    expect(parseClockTime("9:30")).toBe(570);
    expect(parseClockTime("17:00")).toBe(1020);
    expect(parseClockTime("24:00")).toBeNull();
    expect(parseClockTime("09:60")).toBeNull();
    expect(parseClockTime(null)).toBeNull();
  });
});

describe("checkBookingWindow", () => {
  const inHours = "2026-10-12T23:30:00.000Z";

  it("allows a booking that starts on the grid and fits inside opening hours", () => {
    expect(checkBookingWindow(inHours, 60, ADELAIDE)).toEqual({ ok: true });
  });

  it("refuses a start off the half-hour grid", () => {
    const offGrid = "2026-10-12T23:40:00.000Z";
    expect(checkBookingWindow(offGrid, 60, ADELAIDE)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("hour or half hour"),
    });
  });

  it("refuses a start before opening and one that would run past closing", () => {
    expect(checkBookingWindow("2026-10-12T22:00:00.000Z", 60, ADELAIDE)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("opens at"),
    });
    expect(checkBookingWindow("2026-10-13T06:00:00.000Z", 60, ADELAIDE)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("run past"),
    });
    expect(checkBookingWindow("2026-10-13T05:30:00.000Z", 60, ADELAIDE)).toEqual({ ok: true });
  });

  it("refuses a weekend in the location's zone", () => {
    expect(checkBookingWindow("2026-10-16T23:30:00.000Z", 60, ADELAIDE)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("weekday"),
    });
  });

  it("judges the wall clock in the LOCATION's zone, not the viewer's", () => {
    const lateAfternoon = "2026-10-13T06:15:00.000Z";
    expect(checkBookingWindow(lateAfternoon, 60, ADELAIDE).ok).toBe(false);
    const onGrid = "2026-10-13T06:00:00.000Z";
    expect(checkBookingWindow(onGrid, 60, ADELAIDE)).toMatchObject({ ok: false });
    expect(checkBookingWindow(onGrid, 60, MELBOURNE)).toMatchObject({ ok: false });
  });
});

describe("startTimesForDay", () => {
  it("offers the half-hour grid inside opening hours, leaving room for the duration", () => {
    const starts = startTimesForDay(2026, 10, 12, 60, ADELAIDE).map((d) =>
      zonedParts(d, "Australia/Adelaide")
    );
    expect(starts[0]).toMatchObject({ hour: 9, minute: 0 });
    expect(starts.at(-1)).toMatchObject({ hour: 16, minute: 0 });
    expect(starts.every((p) => p.minute === 0 || p.minute === 30)).toBe(true);
    expect(starts).toHaveLength(15);
  });

  it("offers more slots for a shorter interview", () => {
    expect(startTimesForDay(2026, 10, 12, 30, ADELAIDE)).toHaveLength(16);
  });

  it("offers none when the duration cannot fit inside the day", () => {
    expect(startTimesForDay(2026, 10, 12, 600, ADELAIDE)).toEqual([]);
  });

  it("returns nothing for a location with unusable hours", () => {
    expect(startTimesForDay(2026, 10, 12, 60, { ...ADELAIDE, closesAt: "nonsense" })).toEqual([]);
  });
});

describe("weekly availability rules", () => {
  const monday = (startTime: string, endTime: string) => ({ weekday: 1, startTime, endTime });

  it("holds a slot's boundaries to the half-hour grid", () => {
    expect(weeklySlotError(monday("09:00", "12:00"))).toBeUndefined();
    expect(weeklySlotError(monday("09:30", "12:30"))).toBeUndefined();
    expect(weeklySlotError(monday("09:10", "12:00"))).toMatch(/hour or half hour/);
    expect(weeklySlotError(monday("09:00", "12:45"))).toMatch(/hour or half hour/);
  });

  it("accepts the DB's HH:MM:SS form as well as the picker's HH:MM", () => {
    expect(weeklySlotError(monday("09:00:00", "12:00:00"))).toBeUndefined();
  });

  it("offers weekdays only, so a weekend slot is refused", () => {
    expect(BUSINESS_WEEKDAYS).toEqual([1, 2, 3, 4, 5]);
    for (const weekday of [6, 7]) {
      expect(weeklySlotError({ weekday, startTime: "09:00", endTime: "12:00" })).toBe(
        "Availability is for weekdays, Monday to Friday."
      );
    }
  });

  it("requires a real weekday and an end after the start", () => {
    expect(weeklySlotError({ weekday: 0, startTime: "09:00", endTime: "12:00" })).toMatch(
      /Monday to Friday/
    );
    expect(weeklySlotError({ weekday: 8, startTime: "09:00", endTime: "12:00" })).toMatch(
      /Monday to Friday/
    );
    expect(weeklySlotError(monday("12:00", "09:00"))).toMatch(/end after it starts/);
    expect(weeklySlotError(monday("09:00", "09:00"))).toMatch(/end after it starts/);
    expect(weeklySlotError(monday("nope", "12:00"))).toMatch(/valid clock times/);
  });

  it("allows several non-overlapping slots on one day", () => {
    expect(weeklySlotsError([monday("09:00", "12:00"), monday("13:00", "17:00")])).toBeUndefined();
    expect(weeklySlotsError([monday("09:00", "12:00"), monday("12:00", "14:00")])).toBeUndefined();
  });

  it("names the day when slots overlap or repeat", () => {
    expect(weeklySlotsError([monday("09:00", "12:00"), monday("11:00", "13:00")])).toBe(
      "Monday: these slots overlap."
    );
    expect(weeklySlotsError([monday("09:00", "12:00"), monday("09:00", "11:00")])).toBe(
      "Monday: two slots start at the same time."
    );
  });

  it("judges a clash per day, not across the week", () => {
    expect(
      weeklySlotsError([
        { weekday: 1, startTime: "09:00", endTime: "12:00" },
        { weekday: 2, startTime: "09:00", endTime: "12:00" },
      ])
    ).toBeUndefined();
  });

  it("caps how much a week may hold", () => {
    const many = Array.from({ length: MAX_WEEKLY_SLOTS + 1 }, (_, index) => ({
      weekday: (index % BUSINESS_WEEKDAYS.length) + 1,
      startTime: "09:00",
      endTime: "10:00",
    }));
    expect(weeklySlotsError(many)).toMatch(/at most/);
    expect(weeklySlotsError(many.slice(0, MAX_WEEKLY_SLOTS))).toBe(
      "Monday: two slots start at the same time."
    );
  });

  it("offers every half-hour boundary of a day, and nothing else", () => {
    const boundaries = clockBoundaries();
    expect(boundaries).toHaveLength(48);
    expect(boundaries[0]).toBe("00:00");
    expect(boundaries[1]).toBe("00:30");
    expect(boundaries.at(-1)).toBe("23:30");
    expect(
      boundaries.every((boundary) =>
        isOnStartGrid(Number(boundary.slice(0, 2)), Number(boundary.slice(3, 5)))
      )
    ).toBe(true);
  });
});

describe("wallClockIn", () => {
  it("reads one instant as the wall clock of whatever zone is asked for", () => {
    expect(wallClockIn("2026-10-11T22:30:00.000Z", "Australia/Adelaide")).toEqual({
      date: "2026-10-12",
      time: "09:00",
    });
    expect(wallClockIn("2026-10-11T22:30:00.000Z", "Australia/Melbourne")).toEqual({
      date: "2026-10-12",
      time: "09:30",
    });
  });

  it("round-trips against instantAt, which is why a form can speak the office's clock", () => {
    const instant = instantAt(2026, 10, 12, 14, 30, "Australia/Adelaide");
    const { date, time } = wallClockIn(instant, "Australia/Adelaide");
    const [year, month, day] = date.split("-").map(Number);
    const [hour, minute] = time.split(":").map(Number);
    expect(instantAt(year!, month!, day!, hour!, minute!, "Australia/Adelaide").toISOString()).toBe(
      instant.toISOString()
    );
  });
});

describe("candidateStarts", () => {
  const mondayMorning = instantAt(2026, 10, 12, 9, 0, "Australia/Adelaide");

  it("walks the half-hour grid of each weekday inside the opening hours", () => {
    const starts = candidateStarts(mondayMorning, 1, 60, ADELAIDE);
    expect(starts).toHaveLength(15);
    expect(starts[0]!.toISOString()).toBe(mondayMorning.toISOString());
    expect(zonedParts(starts.at(-1)!, "Australia/Adelaide")).toMatchObject({ hour: 16, minute: 0 });
  });

  it("skips the weekend, so a week yields five days and not seven", () => {
    const starts = candidateStarts(mondayMorning, 7, 60, ADELAIDE);
    expect(starts).toHaveLength(15 * 5);
    const weekdays = new Set(
      starts.map((start) => zonedParts(start, "Australia/Adelaide").isoWeekday)
    );
    expect([...weekdays].sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it("starts from the first weekday when the window opens on a weekend", () => {
    const saturday = instantAt(2026, 10, 17, 9, 0, "Australia/Adelaide");
    const starts = candidateStarts(saturday, 4, 60, ADELAIDE);
    expect(starts).toHaveLength(15 * 2);
    expect(zonedParts(starts[0]!, "Australia/Adelaide")).toMatchObject({
      day: 19,
      isoWeekday: 1,
      hour: 9,
    });
    const days = new Set(starts.map((start) => zonedParts(start, "Australia/Adelaide").day));
    expect([...days].sort()).toEqual([19, 20]);
  });

  it("never offers a start in the past", () => {
    const midday = instantAt(2026, 10, 12, 12, 0, "Australia/Adelaide");
    const starts = candidateStarts(midday, 1, 60, ADELAIDE);
    expect(starts).toHaveLength(9);
    expect(starts[0]!.toISOString()).toBe(midday.toISOString());
  });

  it("holds the start times steady across a daylight-saving change", () => {
    const thursday = instantAt(2026, 10, 1, 9, 0, "Australia/Adelaide");
    const starts = candidateStarts(thursday, 6, 60, ADELAIDE);
    expect(starts).toHaveLength(15 * 4);
    const localTimes = new Set(
      starts.map(
        (start) =>
          zonedParts(start, "Australia/Adelaide").hour * 60 +
          zonedParts(start, "Australia/Adelaide").minute
      )
    );
    expect(localTimes.size).toBe(15);
    const monday = starts.find((start) => zonedParts(start, "Australia/Adelaide").day === 5);
    expect(monday!.toISOString()).toBe(
      instantAt(2026, 10, 5, 9, 0, "Australia/Adelaide").toISOString()
    );
  });

  it("offers nothing for a duration that cannot fit the day", () => {
    expect(candidateStarts(mondayMorning, 3, 10 * 60, ADELAIDE)).toEqual([]);
  });

  it("offers nothing for a nonsensical window", () => {
    expect(candidateStarts(mondayMorning, 0, 60, ADELAIDE)).toEqual([]);
    expect(candidateStarts("not a date", 3, 60, ADELAIDE)).toEqual([]);
  });
});

describe("the work-week calendar's dates", () => {
  it("shifts a date by whole days, across a month and a year boundary", () => {
    expect(shiftIsoDate("2026-10-12", 4)).toBe("2026-10-16");
    expect(shiftIsoDate("2026-10-12", -1)).toBe("2026-10-11");
    expect(shiftIsoDate("2026-10-31", 1)).toBe("2026-11-01");
    expect(shiftIsoDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftIsoDate("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("crosses a daylight-saving transition without moving a day", () => {
    expect(shiftIsoDate("2026-10-03", 1)).toBe("2026-10-04");
    expect(shiftIsoDate("2026-10-04", 1)).toBe("2026-10-05");
    expect(shiftIsoDate("2026-10-05", -1)).toBe("2026-10-04");
  });

  it("leaves an unparseable date alone rather than inventing one", () => {
    expect(shiftIsoDate("not a date", 1)).toBe("not a date");
  });

  it("numbers weekdays ISO-style: Monday 1 … Sunday 7", () => {
    expect(isoWeekdayOf("2026-10-12")).toBe(1);
    expect(isoWeekdayOf("2026-10-16")).toBe(5);
    expect(isoWeekdayOf("2026-10-18")).toBe(7);
    expect(isoWeekdayOf("nope")).toBe(0);
  });

  it("finds the Monday of an instant's week in the given zone", () => {
    const wednesday = instantAt(2026, 10, 14, 12, 0, "Australia/Adelaide");
    expect(weekStartOf(wednesday, "Australia/Adelaide")).toBe("2026-10-12");
    const monday = instantAt(2026, 10, 12, 0, 0, "Australia/Adelaide");
    expect(weekStartOf(monday, "Australia/Adelaide")).toBe("2026-10-12");
  });

  it("resolves the week on the zone's clock, not UTC's", () => {
    const instant = "2026-10-11T23:00:00.000Z";
    expect(weekStartOf(instant, "Australia/Adelaide")).toBe("2026-10-12");
    expect(weekStartOf(instant, "UTC")).toBe("2026-10-05");
  });
});

describe("hourBlockLabels (the calendar's rows)", () => {
  const hours = { timeZone: "Australia/Adelaide", opensAt: "09:00:00", closesAt: "17:00:00" };

  it("steps an hour at a time from opening, keeping whole hours that fit", () => {
    expect(hourBlockLabels(hours, 60)).toEqual([
      "09:00",
      "10:00",
      "11:00",
      "12:00",
      "13:00",
      "14:00",
      "15:00",
      "16:00",
    ]);
  });

  it("drops rows a longer round could not finish in", () => {
    expect(hourBlockLabels(hours, 90)).toEqual([
      "09:00",
      "10:00",
      "11:00",
      "12:00",
      "13:00",
      "14:00",
      "15:00",
    ]);
  });

  it("keeps the one row a round exactly the length of the day leaves", () => {
    expect(hourBlockLabels(hours, 8 * 60)).toEqual(["09:00"]);
  });

  it("offers nothing when the day cannot hold the round at all", () => {
    expect(hourBlockLabels(hours, 9 * 60)).toEqual([]);
  });

  it("offers nothing for an unusable set of opening hours", () => {
    expect(hourBlockLabels({ ...hours, opensAt: "nope" }, 60)).toEqual([]);
    expect(hourBlockLabels({ ...hours, opensAt: "17:00:00", closesAt: "09:00:00" }, 60)).toEqual(
      []
    );
    expect(hourBlockLabels(hours, 0)).toEqual([]);
  });
});
