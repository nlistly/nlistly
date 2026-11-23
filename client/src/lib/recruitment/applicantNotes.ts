import type { ApplicantNote } from "@nlistly/shared";

export const GROUP_WINDOW_MS = 5 * 60 * 1000;

export type NoteThreadRow =
  | { kind: "day"; key: string; label: string }
  | {
      kind: "note";
      key: string;
      note: ApplicantNote;
      startsGroup: boolean;
      /** Render only the body for a continuation. */
      grouped: boolean;
      time: string;
      edited: boolean;
    };

const pad = (value: number) => String(value).padStart(2, "0");

export function noteDayKey(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function noteDayLabel(iso: string, now: Date = new Date()): string {
  const key = noteDayKey(iso);
  const day = new Date(iso);
  if (key === noteDayKey(now.toISOString())) return "Today";
  const yesterday = new Date(now.getTime());
  yesterday.setDate(yesterday.getDate() - 1);
  if (key === noteDayKey(yesterday.toISOString())) return "Yesterday";

  const sameYear = day.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(day);
}

export function noteTime(iso: string): string {
  const date = new Date(iso);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function groupNotes(
  notes: readonly ApplicantNote[],
  now: Date = new Date()
): NoteThreadRow[] {
  const ordered = [...notes].sort((a, b) => a.id - b.id);
  const rows: NoteThreadRow[] = [];
  let previous: ApplicantNote | undefined;

  for (const note of ordered) {
    if (!previous || noteDayKey(previous.createdAt) !== noteDayKey(note.createdAt)) {
      rows.push({
        kind: "day",
        key: `day-${noteDayKey(note.createdAt)}`,
        label: noteDayLabel(note.createdAt, now),
      });
      previous = undefined;
    }

    const continues =
      previous !== undefined &&
      previous.employeeId === note.employeeId &&
      new Date(note.createdAt).getTime() - new Date(previous.createdAt).getTime() <=
        GROUP_WINDOW_MS;

    rows.push({
      kind: "note",
      key: `note-${note.id}`,
      note,
      startsGroup: !continues,
      grouped: continues,
      time: noteTime(note.createdAt),
      edited: note.editedAt !== null,
    });
    previous = note;
  }

  return rows;
}

/** True only for the same canonical workforce employee, never a display name. */
export function isOwnNote(note: ApplicantNote, employeeId: number | null | undefined): boolean {
  return (
    Number.isSafeInteger(employeeId) && (employeeId ?? 0) > 0 && note.employeeId === employeeId
  );
}

export function noteInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = words[0]!;
  const last = words[words.length - 1]!;
  const letters = words.length === 1 ? [first.charAt(0)] : [first.charAt(0), last.charAt(0)];
  return letters.join("").toUpperCase();
}

/** Name-derived hue stays stable across sessions. */
export function noteAvatarHue(name: string): number {
  let hash = 0;
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) % 360;
  }
  return hash;
}

export function noteAvatarColor(name: string): string {
  return `hsl(${noteAvatarHue(name)} 52% 52%)`;
}
