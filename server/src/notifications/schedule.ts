import type { EmailSchedule } from "@nlistly/shared";
/** Only the most recent 60 minutes are eligible; missed days are not replayed. */
export function dueWindow(
  schedule: Pick<EmailSchedule, "cadence" | "time" | "weekday">,
  now: Date,
  zone: string
): { key: string; scheduledAt: Date } | null {
  const candidate = nextRun(schedule, new Date(+now - 60 * 60000 - 1), zone);
  if (!candidate || +candidate > +now) return null;
  const p = parts(candidate, zone);
  return {
    key: `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`,
    scheduledAt: candidate,
  };
}
const formatters = new Map<string, Intl.DateTimeFormat>();
function parts(date: Date, zone: string) {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(zone, formatter);
  }
  const p = Object.fromEntries(formatter.formatToParts(date).map((x) => [x.type, x.value]));
  return { year: +p.year!, month: +p.month!, day: +p.day!, hour: +p.hour!, minute: +p.minute! };
}
function wall(p: ReturnType<typeof parts>) {
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
}
function occurrence(day: Date, time: string, zone: string): Date {
  const [h, m] = time.split(":").map(Number);
  const desired = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h!, m!);
  const offsets = new Set(
    [-86400000, 0, 86400000].map(
      (delta) => wall(parts(new Date(desired + delta), zone)) - (desired + delta)
    )
  );
  const candidates = [...offsets]
    .map((offset) => new Date(desired - offset))
    .filter((date) => wall(parts(date, zone)) === desired)
    .sort((a, b) => +a - +b);
  if (candidates[0]) return candidates[0]; // repeated clocks use FIRST occurrence only
  // Spring-forward gap: move to the first valid local minute after the requested time.
  const start = desired - Math.max(...offsets);
  for (let delta = 0; delta <= 180; delta++) {
    const date = new Date(start + delta * 60000);
    const p = parts(date, zone);
    if (p.day === day.getUTCDate() && wall(p) >= desired) return date;
  }
  throw new Error("Unsupported scheduling transition");
}
export function nextRun(
  schedule: Pick<EmailSchedule, "cadence" | "time" | "weekday">,
  after: Date,
  zone: string
): Date | null {
  if (!["daily", "weekly"].includes(schedule.cadence)) return null;
  if (
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time) ||
    !Number.isInteger(schedule.weekday) ||
    schedule.weekday < 1 ||
    schedule.weekday > 7
  )
    throw new Error("Invalid email schedule");
  const p = parts(after, zone);
  const first = Date.UTC(p.year, p.month - 1, p.day);
  for (let n = 0; n <= 8; n++) {
    const day = new Date(first + n * 86400000);
    if (schedule.cadence === "weekly" && (day.getUTCDay() || 7) !== schedule.weekday) continue;
    const candidate = occurrence(day, schedule.time, zone);
    if (+candidate > +after) return candidate;
  }
  throw new Error("Unable to calculate next email run");
}
