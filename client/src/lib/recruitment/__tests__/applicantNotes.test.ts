import { describe, it, expect } from "vitest";
import type { ApplicantNote } from "@nlistly/shared";
import {
  GROUP_WINDOW_MS,
  groupNotes,
  isOwnNote,
  noteAvatarColor,
  noteDayKey,
  noteDayLabel,
  noteInitials,
  noteTime,
} from "@/lib/recruitment/applicantNotes";

const note = (over: Partial<ApplicantNote> = {}): ApplicantNote => ({
  id: 1,
  applicantId: 3,
  body: "Body",
  employeeId: 1,
  authorName: "Jane Doe",
  createdAt: "2026-10-15T04:05:00.000Z",
  editedAt: null,
  ...over,
});

function daysAgo(days: number, hour = 12, minute = 0): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
}

describe("noteDayKey / noteDayLabel", () => {
  it("keys a day locally", () => {
    const key = noteDayKey(daysAgo(0));
    const date = new Date();
    expect(key).toBe(
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
    );
  });

  it("names today and yesterday in words", () => {
    const now = new Date(2026, 5, 15, 12, 0, 0);
    expect(noteDayLabel(new Date(2026, 5, 15, 9, 0, 0).toISOString(), now)).toBe("Today");
    expect(noteDayLabel(new Date(2026, 5, 14, 9, 0, 0).toISOString(), now)).toBe("Yesterday");
  });

  it("uses a date for anything older, without the year in the current year", () => {
    const now = new Date(2026, 5, 15, 12, 0, 0);
    const label = noteDayLabel(new Date(2026, 5, 10, 9, 0, 0).toISOString(), now);
    expect(label).toMatch(/10/);
    expect(label).not.toMatch(/2026/);
  });

  it("includes the year once it differs from the current one", () => {
    const now = new Date(2026, 5, 15, 12, 0, 0);
    expect(noteDayLabel(new Date(2025, 11, 30, 9, 0, 0).toISOString(), now)).toMatch(/2025/);
  });
});

describe("noteTime", () => {
  it("reads a 24-hour clock so a column of times lines up", () => {
    const at = new Date();
    at.setHours(9, 4, 0, 0);
    expect(noteTime(at.toISOString())).toBe("09:04");
  });
});

describe("groupNotes", () => {
  it("puts a day divider before the first message of each day", () => {
    const rows = groupNotes([
      note({ id: 1, createdAt: daysAgo(1) }),
      note({ id: 2, createdAt: daysAgo(0) }),
    ]);
    expect(rows.map((row) => row.kind)).toEqual(["day", "note", "day", "note"]);
    expect(rows[0]).toMatchObject({ kind: "day", label: "Yesterday" });
    expect(rows[2]).toMatchObject({ kind: "day", label: "Today" });
  });

  it("collapses consecutive messages from one author into a run", () => {
    const base = new Date(daysAgo(0)).getTime();
    const rows = groupNotes([
      note({ id: 1, createdAt: new Date(base).toISOString() }),
      note({ id: 2, createdAt: new Date(base + 60_000).toISOString() }),
      note({ id: 3, createdAt: new Date(base + 120_000).toISOString() }),
    ]);
    const notes = rows.filter((row) => row.kind === "note");
    expect(notes.map((row) => row.kind === "note" && row.startsGroup)).toEqual([
      true,
      false,
      false,
    ]);
    expect(notes.map((row) => row.kind === "note" && row.grouped)).toEqual([false, true, true]);
  });

  it("starts a new run when the author changes", () => {
    const base = new Date(daysAgo(0)).getTime();
    const rows = groupNotes([
      note({ id: 1, createdAt: new Date(base).toISOString() }),
      note({
        id: 2,
        employeeId: 2,
        authorName: "Priya Patel",
        createdAt: new Date(base + 60_000).toISOString(),
      }),
      note({ id: 3, createdAt: new Date(base + 120_000).toISOString() }),
    ]);
    const notes = rows.filter((row) => row.kind === "note");
    expect(notes.map((row) => row.kind === "note" && row.startsGroup)).toEqual([true, true, true]);
  });

  it("starts a new run after the grouping window has passed", () => {
    const base = new Date(daysAgo(0)).getTime();
    const rows = groupNotes([
      note({ id: 1, createdAt: new Date(base).toISOString() }),
      note({ id: 2, createdAt: new Date(base + GROUP_WINDOW_MS + 1).toISOString() }),
    ]);
    const notes = rows.filter((row) => row.kind === "note");
    expect(notes.map((row) => row.kind === "note" && row.startsGroup)).toEqual([true, true]);
  });

  it("does not carry a run across a day boundary", () => {
    const lastNight = new Date();
    lastNight.setDate(lastNight.getDate() - 1);
    lastNight.setHours(23, 40, 0, 0);
    const thisMorning = new Date(lastNight.getTime() + 40 * 60_000);
    const rows = groupNotes([
      note({ id: 1, createdAt: lastNight.toISOString() }),
      note({ id: 2, createdAt: thisMorning.toISOString() }),
    ]);
    const notes = rows.filter((row) => row.kind === "note");
    expect(notes.map((row) => row.kind === "note" && row.startsGroup)).toEqual([true, true]);
    expect(rows.filter((row) => row.kind === "day")).toHaveLength(2);
  });

  it("orders by id, so an out-of-order payload cannot produce a backwards run", () => {
    const base = new Date(daysAgo(0)).getTime();
    const rows = groupNotes([
      note({ id: 2, createdAt: new Date(base + 60_000).toISOString() }),
      note({ id: 1, createdAt: new Date(base).toISOString() }),
    ]);
    const notes = rows.filter((row) => row.kind === "note");
    expect(notes.map((row) => row.kind === "note" && row.note.id)).toEqual([1, 2]);
  });

  it("marks an edited note and leaves the others alone", () => {
    const rows = groupNotes([
      note({ id: 1 }),
      note({ id: 2, editedAt: "2026-10-15T06:00:00.000Z" }),
    ]);
    const notes = rows.filter((row) => row.kind === "note");
    expect(notes.map((row) => row.kind === "note" && row.edited)).toEqual([false, true]);
  });

  it("returns nothing for an empty thread", () => {
    expect(groupNotes([])).toEqual([]);
  });
});

describe("isOwnNote", () => {
  it("matches the employee ID rather than an account name or display label", () => {
    expect(isOwnNote(note(), 1)).toBe(true);
    expect(isOwnNote(note(), 2)).toBe(false);
  });

  it("offers nothing while the session is unknown", () => {
    expect(isOwnNote(note(), null)).toBe(false);
    expect(isOwnNote(note(), undefined)).toBe(false);
    expect(isOwnNote(note(), 0)).toBe(false);
  });
});

describe("noteInitials", () => {
  it("takes the first and last word", () => {
    expect(noteInitials("Jane Doe")).toBe("JD");
    expect(noteInitials("Priya van der Patel")).toBe("PP");
  });

  it("handles a single name and an empty one", () => {
    expect(noteInitials("priscilla")).toBe("P");
    expect(noteInitials("   ")).toBe("?");
  });
});

describe("noteAvatarColor", () => {
  it("is stable per name and a real CSS colour", () => {
    expect(noteAvatarColor("Jane Doe")).toBe(noteAvatarColor("Jane Doe"));
    expect(noteAvatarColor("Jane Doe")).toMatch(/^hsl\(\d+(\.\d+)? 52% 52%\)$/);
  });

  it("gives different names different hues", () => {
    expect(noteAvatarColor("Jane Doe")).not.toBe(noteAvatarColor("Priya Patel"));
  });
});
