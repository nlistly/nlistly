/** Format calendar-date labels in UTC so viewer time zones cannot shift column headings. */
import type { EmployeeAvailability } from "@nlistly/shared";
import { DEFAULT_TIME_ZONE } from "@nlistly/shared";

export function calendarDateLabel(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  if (year == null || month == null || day == null || Number.isNaN(day)) return date;
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export function calendarDayHeading(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  if (year == null || month == null || day == null || Number.isNaN(day)) return date;
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

/** A block identity across reloads and component boundaries. */
export function calendarCellKey(date: string, hour: string): string {
  return `${date}#${hour}`;
}

export function mondayOf(date: Date): Date {
  const monday = new Date(date);
  const shift = (monday.getDay() + 6) % 7;
  monday.setDate(monday.getDate() - shift);
  monday.setHours(0, 0, 0, 0);
  return monday;
}

export function isoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export type WorkWeekCell = {
  state: "none" | "single" | "plenty";
  count?: number;
  title: string;
};

export type WorkWeekDay = { date: string };

export type EmployeeAvailabilitySheet = {
  timeZoneLabel: string;
  weekStart: string;
  weekEnd: string;
  hours: string[];
  days: WorkWeekDay[];
  cells: Record<string, WorkWeekCell>;
  slotCount: number;
};

function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

function startHourOf(time: string): number {
  return Number(time.split(":")[0] ?? 0);
}

/** Exclusive end hour, rounded up for partial hours. */
function endHourOf(time: string): number {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return hours + (minutes > 0 ? 1 : 0);
}

/** Expand recurring location-local slots into dated columns. Show the full business day
 * plus out-of-hours nominations; no nominations yields the caller's empty state. */
export function employeeAvailabilitySheet(
  availability: EmployeeAvailability,
  today = new Date()
): EmployeeAvailabilitySheet {
  const timeZoneLabel = availability.timeZone ?? DEFAULT_TIME_ZONE;
  const slotsByWeekday = new Map<number, typeof availability.slots>();
  for (const slot of availability.slots) {
    slotsByWeekday.set(slot.weekday, [...(slotsByWeekday.get(slot.weekday) ?? []), slot]);
  }

  const monday = mondayOf(today);
  const days: WorkWeekDay[] = [1, 2, 3, 4, 5].map((offset) => {
    const date = new Date(monday);
    date.setDate(monday.getDate() + offset - 1);
    return { date: isoDate(date) };
  });
  const friday = new Date(monday);
  friday.setDate(monday.getDate() + 4);
  const weekStart = isoDate(monday);
  const weekEnd = isoDate(friday);

  const hours: string[] = [];
  if (availability.slots.length > 0) {
    const opens = availability.businessHours?.opensAt ?? "09:00:00";
    const closes = availability.businessHours?.closesAt ?? "17:00:00";
    const dayStart = startHourOf(opens);
    const dayEnd = endHourOf(closes);
    const firstHour = Math.min(
      dayStart,
      ...availability.slots.map((slot) => startHourOf(slot.startTime))
    );
    const lastHour = Math.max(dayEnd, ...availability.slots.map((slot) => endHourOf(slot.endTime)));
    for (let hour = firstHour; hour < lastHour; hour += 1) hours.push(hourLabel(hour));
  }

  const cells: Record<string, WorkWeekCell> = {};
  for (const day of days) {
    // Derive ISO weekday from the column date, not today's date.
    const weekday = ((new Date(`${day.date}T12:00:00`).getDay() + 6) % 7) + 1;
    const nominated = slotsByWeekday.get(weekday) ?? [];
    for (const hour of hours) {
      const hourStart = `${hour}:00`;
      const [h] = hour.split(":").map(Number);
      const hourEnd = `${String((h ?? 0) + 1).padStart(2, "0")}:00:00`;
      const covered = nominated.some(
        (slot) => slot.startTime <= hourStart && slot.endTime >= hourEnd
      );
      const when = `${calendarDayHeading(day.date)} ${hour}`;
      cells[calendarCellKey(day.date, hour)] = {
        state: covered ? "plenty" : "none",
        title: covered ? `${when}: available` : `${when}: not available`,
      };
    }
  }

  return {
    timeZoneLabel,
    weekStart,
    weekEnd,
    hours,
    days,
    cells,
    slotCount: availability.slots.length,
  };
}
