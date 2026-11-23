/** Explicit employee contact data only; namecodes are never converted to guessed addresses. */
export function workEmailError(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > 254 || /[\u0000-\u001f\u007f]/u.test(value))
    return "Enter a work email address of up to 254 characters, without control characters.";
  const email = value.trim();
  const parts = email.split("@");
  if (
    parts.length !== 2 ||
    !parts[0] ||
    parts[0].length > 64 ||
    !/^[a-zA-Z0-9.!#$%&'*+\/=?^_`{|}~-]+$/.test(parts[0]) ||
    parts[0].startsWith(".") ||
    parts[0].endsWith(".") ||
    parts[0].includes("..") ||
    !parts[1] ||
    parts[1]
      .split(".")
      .some((label) => !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label))
  )
    return "Enter a work email address such as name@example.com.";
  return null;
}

/** Calendar-only read model: never assessment answers, notes or screening data. */
export type InterviewCalendar = {
  id: number;
  scheduledAt: string;
  durationMinutes: number;
  revision: number;
  applicantName: string;
  roleName: string;
  interviewType: "technical" | "soft-skills";
  locationName: string;
  roomName: string;
  req: string | null;
  rarId: number;
  panel: Array<{ employeeId: number; name: string; email: string | null }>;
};

const calendarText = (text: string) =>
  text
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
const parameterText = (text: string) =>
  text
    .replace(/\^/g, "^^")
    .replace(/\r\n|\r|\n/g, "^n")
    .replace(/"/g, "^'")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
const instant = (date: Date) =>
  date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
/** Encode the address, not mailto headers; a literal percent must not become an escape. */
function calendarAddress(email: string): string {
  const [local, domain] = email.trim().split("@");
  const encoded = encodeURIComponent(local!).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `mailto:${encoded}@${domain}`;
}

/** RFC 5545 content-line folding counts octets and never splits a UTF-8 code point. */
function foldLine(line: string): string {
  let result = "";
  let bytes = 0;
  const encoder = new TextEncoder();
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (bytes + size > 75) {
      result += "\r\n ";
      bytes = 1;
    }
    result += char;
    bytes += size;
  }
  return result;
}

/** Local download, not a meeting request: importing a file never sends invitations. */
export function interviewCalendarText(
  booking: InterviewCalendar,
  appOrigin: string,
  now = new Date()
): string {
  const origin = new URL(appOrigin);
  if (!["https:", "http:"].includes(origin.protocol) || origin.username || origin.password)
    throw new Error("A valid application URL is required.");
  const start = new Date(booking.scheduledAt);
  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isSafeInteger(booking.durationMinutes) ||
    booking.durationMinutes < 1 ||
    booking.durationMinutes > 480
  )
    throw new Error("The saved interview time is invalid.");
  if (!booking.panel.length) throw new Error("The interview has no panel members.");
  const missing = booking.panel.filter((member) => !member.email || workEmailError(member.email));
  if (missing.length)
    throw new Error(
      `Work email is missing or invalid for ${missing.map((member) => member.name).join(", ")}. Set your own work email on User → Contact, or ask a people manager to update Employees. No calendar was downloaded.`
    );
  // Conservatively reject case-only collisions rather than letting Outlook merge required attendees.
  const mailboxes = new Map<string, string[]>();
  for (const member of booking.panel) {
    const key = member.email!.trim().toLowerCase();
    const names = mailboxes.get(key) ?? [];
    names.push(member.name);
    mailboxes.set(key, names);
  }
  const duplicates = [...mailboxes.values()].filter((names) => names.length > 1).flat();
  if (duplicates.length)
    throw new Error(
      `Duplicate panel work email for ${duplicates.join(", ")}. Each required attendee must have a distinct work email. Set your own work email on User → Contact, or ask a people manager to update Employees. No calendar was downloaded.`
    );
  const url = new URL(`/interviews/${booking.id}`, origin.origin).href;
  const description = `${booking.interviewType === "technical" ? "Technical" : "Soft-skills"} interview\nApplicant: ${booking.applicantName}\nRole: ${booking.roleName}\nOffice: ${booking.locationName}\nRoom: ${booking.roomName}\n${booking.req ? `REQ: ${booking.req}\n` : ""}Interview in Nlistly: ${url}\nInterview notes are available only to the assigned panel. This file does not send invitations; use Outlook to invite the required attendees. Re-download after rescheduling.`;
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Nlistly//Interview calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:interview-${booking.id}@${origin.host}`,
    `DTSTAMP:${instant(now)}`,
    `SEQUENCE:${booking.revision}`,
    `DTSTART:${instant(start)}`,
    `DTEND:${instant(new Date(start.getTime() + booking.durationMinutes * 60_000))}`,
    `SUMMARY:${calendarText(`Interview - ${booking.applicantName} - ${booking.roleName} - ${booking.locationName}`)}`,
    `LOCATION:${calendarText(`${booking.roomName} - ${booking.locationName}`)}`,
    `DESCRIPTION:${calendarText(description)}`,
    `URL:${url}`,
    "CLASS:PRIVATE",
    "TRANSP:OPAQUE",
    "STATUS:CONFIRMED",
    ...booking.panel.map(
      (member) =>
        `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE;CN="${parameterText(member.name)}":${calendarAddress(member.email!)}`
    ),
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ]
    .map(foldLine)
    .join("\r\n");
}
