import { describe, it, expect } from "vitest";
import { nextRun, dueWindow } from "../schedule.js";

describe("organisation email schedules", () => {
  it("uses one local-date dedupe window and bounded catch-up instead of a mail storm", () => {
    const schedule = { cadence: "daily" as const, time: "02:30", weekday: 1 };
    expect(
      nextRun(schedule, new Date("2026-04-04T14:00:00Z"), "Australia/Adelaide")?.toISOString()
    ).toBe("2026-04-04T16:00:00.000Z");
    expect(
      nextRun(schedule, new Date("2026-04-04T16:00:00Z"), "Australia/Adelaide")?.toISOString()
    ).toBe("2026-04-05T17:00:00.000Z");
    expect(
      nextRun(schedule, new Date("2026-10-03T14:00:00Z"), "Australia/Adelaide")?.toISOString()
    ).toBe("2026-10-03T16:30:00.000Z");
    expect(
      dueWindow(
        { ...schedule, time: "09:00" },
        new Date("2026-10-04T22:35:00Z"),
        "Australia/Adelaide"
      )
    ).toEqual({ key: "2026-10-05", scheduledAt: new Date("2026-10-04T22:30:00Z") });
    expect(
      dueWindow(
        { ...schedule, time: "09:00" },
        new Date("2026-10-05T02:00:00Z"),
        "Australia/Adelaide"
      )
    ).toBeNull();
    expect(
      nextRun(
        { cadence: "weekly", time: "09:00", weekday: 1 },
        new Date("2026-10-04T22:31:00Z"),
        "Australia/Adelaide"
      )?.toISOString()
    ).toBe("2026-10-11T22:30:00.000Z");
  });
  it("uses Adelaide local calendar time across spring DST, never a fixed UTC offset", () => {
    const schedule = { cadence: "daily" as const, time: "09:00", weekday: 1 };
    expect(
      nextRun(schedule, new Date("2026-10-02T23:00:00Z"), "Australia/Adelaide")?.toISOString()
    ).toBe("2026-10-02T23:30:00.000Z");
    expect(
      nextRun(schedule, new Date("2026-10-02T23:30:00Z"), "Australia/Adelaide")?.toISOString()
    ).toBe("2026-10-03T22:30:00.000Z");
  });
});
