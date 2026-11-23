/** Shared booking rules use UTC instants and explicit IANA office zones, never
 * the host's local zone. Business hours and start grids follow the office clock.
 */

export const ALLOWED_START_MINUTES = [0, 30];

export const SLOT_GRID_MINUTES = 30;

export function isOnStartGrid(hour: number, minute: number): boolean {
  return Number.isInteger(hour) && ALLOWED_START_MINUTES.includes(minute);
}

export type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  isoWeekday: number;
};

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    weekday: "short",
  });
}

const ISO_WEEKDAY: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

/** The wall-clock parts of an instant in `timeZone`. Throws on an unknown zone. */
export function zonedParts(instant: Date | string, timeZone: string): ZonedParts {
  const date = typeof instant === "string" ? new Date(instant) : instant;
  const parts = partsFormatter(timeZone).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const weekday = get("weekday");
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: Number(get("hour")) % 24,
    minute: Number(get("minute")),
    isoWeekday: ISO_WEEKDAY[weekday] ?? 0,
  };
}

export function instantAt(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string
): Date {
  const asUtc = Date.UTC(year, month - 1, day, hour, minute);
  const guess = new Date(asUtc);
  const guessParts = zonedParts(guess, timeZone);
  const guessAsUtc = Date.UTC(
    guessParts.year,
    guessParts.month - 1,
    guessParts.day,
    guessParts.hour,
    guessParts.minute
  );
  return new Date(asUtc - (guessAsUtc - asUtc));
}

export function parseClockTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export type BusinessHours = {
  timeZone: string;
  /** "HH:MM" or "HH:MM:SS", wall clock in `timeZone`. */
  opensAt: string;
  closesAt: string;
};

export type BookingCheck = { ok: true } | { ok: false; reason: string };

export function checkBookingWindow(
  instant: Date | string,
  durationMinutes: number,
  hours: BusinessHours
): BookingCheck {
  const start = typeof instant === "string" ? new Date(instant) : instant;
  if (Number.isNaN(start.getTime()))
    return { ok: false, reason: "That is not a valid date and time." };

  const opens = parseClockTime(hours.opensAt);
  const closes = parseClockTime(hours.closesAt);
  if (opens == null || closes == null) {
    return { ok: false, reason: "This location has no valid opening hours configured." };
  }

  const parts = zonedParts(start, hours.timeZone);
  const startMinutes = parts.hour * 60 + parts.minute;

  if (!isOnStartGrid(parts.hour, parts.minute)) {
    return { ok: false, reason: "Interviews can only start on the hour or half hour." };
  }
  if (parts.isoWeekday > 5) {
    return { ok: false, reason: "Interviews can only be booked on a weekday." };
  }
  if (startMinutes < opens) {
    return { ok: false, reason: `This location opens at ${hours.opensAt.slice(0, 5)} local time.` };
  }

  const end = new Date(start.getTime() + durationMinutes * 60_000);
  const endParts = zonedParts(end, hours.timeZone);
  const endMinutes =
    Date.UTC(endParts.year, endParts.month - 1, endParts.day) ===
    Date.UTC(parts.year, parts.month - 1, parts.day)
      ? endParts.hour * 60 + endParts.minute
      : Number.POSITIVE_INFINITY;
  if (endMinutes > closes || endParts.isoWeekday !== parts.isoWeekday) {
    return {
      ok: false,
      reason: `A ${durationMinutes}-minute interview starting then would run past the ${hours.closesAt.slice(0, 5)} close.`,
    };
  }
  return { ok: true };
}

export function startTimesForDay(
  year: number,
  month: number,
  day: number,
  durationMinutes: number,
  hours: BusinessHours
): Date[] {
  const opens = parseClockTime(hours.opensAt);
  const closes = parseClockTime(hours.closesAt);
  if (opens == null || closes == null) return [];
  const starts: Date[] = [];
  for (let minutes = opens; minutes + durationMinutes <= closes; minutes += SLOT_GRID_MINUTES) {
    if (!isOnStartGrid(Math.floor(minutes / 60), minutes % 60)) continue;
    const instant = instantAt(
      year,
      month,
      day,
      Math.floor(minutes / 60),
      minutes % 60,
      hours.timeZone
    );
    // Reject wall-clock times that disappear during a DST transition.
    const resolved = zonedParts(instant, hours.timeZone);
    if (resolved.hour !== Math.floor(minutes / 60) || resolved.minute !== minutes % 60) continue;
    starts.push(instant);
  }
  return starts;
}

export const DEFAULT_TIME_ZONE = "Australia/Adelaide";

export const WEEKDAY_NAMES: Record<number, string> = {
  1: "Monday",
  2: "Tuesday",
  3: "Wednesday",
  4: "Thursday",
  5: "Friday",
  6: "Saturday",
  7: "Sunday",
};

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];

/** Match stored availability to the weekday-only grid: replace-all saves must
 * not silently discard days the editor cannot display.
 */
export const BUSINESS_WEEKDAYS = [1, 2, 3, 4, 5];

export type WeeklySlot = {
  weekday: number;
  startTime: string;
  /** "HH:MM" or "HH:MM:SS", exclusive - a slot ending at 12:00 frees 12:00. */
  endTime: string;
};

export const MAX_WEEKLY_SLOTS = 50;

export function weeklySlotError(slot: WeeklySlot): string | undefined {
  if (!Number.isInteger(slot.weekday) || !BUSINESS_WEEKDAYS.includes(slot.weekday)) {
    return "Availability is for weekdays, Monday to Friday.";
  }
  const start = parseClockTime(slot.startTime);
  const end = parseClockTime(slot.endTime);
  if (start == null || end == null) return "Slot times must be valid clock times.";
  if (start % SLOT_GRID_MINUTES !== 0 || end % SLOT_GRID_MINUTES !== 0) {
    return "Availability must start and end on the hour or half hour.";
  }
  if (end <= start) return "A slot must end after it starts.";
  return undefined;
}

/** Reject duplicates and overlaps rather than double-counting availability. */
export function weeklySlotsError(slots: WeeklySlot[]): string | undefined {
  if (!Array.isArray(slots)) return "Availability must be a list of slots.";
  if (slots.length > MAX_WEEKLY_SLOTS) {
    return `A week can hold at most ${MAX_WEEKLY_SLOTS} slots.`;
  }
  const seen = new Set<string>();
  for (const slot of slots) {
    const error = weeklySlotError(slot);
    if (error) return `${WEEKDAY_NAMES[slot.weekday] ?? "That day"}: ${error}`;
    const key = `${slot.weekday}:${slot.startTime}`;
    if (seen.has(key)) return `${WEEKDAY_NAMES[slot.weekday]}: two slots start at the same time.`;
    seen.add(key);
  }
  for (const weekday of BUSINESS_WEEKDAYS) {
    const day = slots
      .filter((slot) => slot.weekday === weekday)
      .sort((a, b) => (parseClockTime(a.startTime) ?? 0) - (parseClockTime(b.startTime) ?? 0));
    for (let index = 1; index < day.length; index += 1) {
      const previousEnd = parseClockTime(day[index - 1].endTime) ?? 0;
      const start = parseClockTime(day[index].startTime) ?? 0;
      if (start < previousEnd) return `${WEEKDAY_NAMES[weekday]}: these slots overlap.`;
    }
  }
  return undefined;
}

export const ROTATION_WINDOW_MONTHS = 6;

export function clockBoundaries(): string[] {
  const boundaries: string[] = [];
  for (let minutes = 0; minutes < 24 * 60; minutes += SLOT_GRID_MINUTES) {
    boundaries.push(
      `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`
    );
  }
  return boundaries;
}

/** Ordered future weekday starts in the office zone. Walk UTC calendar dates
 * before resolving local times so DST cannot shift or duplicate a day.
 */
export function candidateStarts(
  from: Date | string,
  days: number,
  durationMinutes: number,
  hours: BusinessHours
): Date[] {
  const start = typeof from === "string" ? new Date(from) : from;
  if (Number.isNaN(start.getTime()) || days < 1) return [];
  const first = zonedParts(start, hours.timeZone);
  const base = Date.UTC(first.year, first.month - 1, first.day);
  const starts: Date[] = [];
  for (let offset = 0; offset < days; offset += 1) {
    const calendar = new Date(base + offset * 86_400_000);
    const weekday = calendar.getUTCDay() === 0 ? 7 : calendar.getUTCDay();
    if (weekday > 5) continue;
    for (const instant of startTimesForDay(
      calendar.getUTCFullYear(),
      calendar.getUTCMonth() + 1,
      calendar.getUTCDate(),
      durationMinutes,
      hours
    )) {
      if (instant.getTime() >= start.getTime()) starts.push(instant);
    }
  }
  return starts;
}

export function shortDate(instant: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-AU", {
    timeZone,
    day: "numeric",
    month: "short",
  }).format(typeof instant === "string" ? new Date(instant) : instant);
}

export type PanelHistory = {
  /** The most recent interview this person sat on, or null for never. */
  lastServedAt: string | null;
  servicesInWindow: number;
};

export function panelHistoryReasons(
  history: PanelHistory,
  options: { windowMonths: number; timeZone: string; now?: Date }
): string[] {
  if (history.lastServedAt === null) return ["Has not served on a panel yet"];
  const now = options.now ?? new Date();
  const relative =
    new Date(history.lastServedAt).getTime() > now.getTime()
      ? `Next serves ${shortDate(history.lastServedAt, options.timeZone)}`
      : `Last served ${shortDate(history.lastServedAt, options.timeZone)}`;
  const recent =
    history.servicesInWindow === 0
      ? `none in the last ${options.windowMonths} months`
      : `${history.servicesInWindow} in the last ${options.windowMonths} months`;
  return [relative, recent];
}

export function wallClockIn(
  instant: Date | string,
  timeZone: string
): { date: string; time: string } {
  const parts = zonedParts(instant, timeZone);
  const pad = (value: number) => String(value).padStart(2, "0");
  return {
    date: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
    time: `${pad(parts.hour)}:${pad(parts.minute)}`,
  };
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function utcDate(date: string): Date | null {
  const match = DATE_PATTERN.exec(date.trim());
  if (!match) return null;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

export function dateFromParts(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** Shift UTC calendar days to avoid DST drift; leave unparseable input unchanged. */
export function shiftIsoDate(date: string, days: number): string {
  const base = utcDate(date);
  if (!base || !Number.isFinite(days)) return date;
  const shifted = new Date(base.getTime() + days * 86_400_000);
  return dateFromParts(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

export function isoWeekdayOf(date: string): number {
  const base = utcDate(date);
  if (!base) return 0;
  const day = base.getUTCDay();
  return day === 0 ? 7 : day;
}

export function weekStartOf(instant: Date | string, timeZone: string): string {
  const { date } = wallClockIn(instant, timeZone);
  return shiftIsoDate(date, -(isoWeekdayOf(date) - 1));
}

export function hourBlockLabels(hours: BusinessHours, durationMinutes: number): string[] {
  const opens = parseClockTime(hours.opensAt);
  const closes = parseClockTime(hours.closesAt);
  if (opens == null || closes == null || durationMinutes <= 0) return [];
  const labels: string[] = [];
  for (let minutes = opens; minutes + durationMinutes <= closes; minutes += 60) {
    if (!isOnStartGrid(Math.floor(minutes / 60), minutes % 60)) continue;
    labels.push(`${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`);
  }
  return labels;
}
