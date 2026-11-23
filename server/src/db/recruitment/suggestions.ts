import {
  operationalApplicationPredicate,
  operationalEmployeePredicate,
  operationalInterviewPredicate,
} from "../scope/operationalScope.js";
import { and, asc, eq, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import type {
  AvailabilityCalendar,
  CalendarBlock,
  CalendarDay,
  InterviewSuggestions,
  PanelSuggestion,
  SlotSuggestion,
} from "@nlistly/shared";
import {
  BUSINESS_WEEKDAYS,
  DEFAULT_TIME_ZONE,
  candidateStarts,
  hourBlockLabels,
  instantAt,
  isoWeekdayOf,
  panelHistoryReasons,
  parseClockTime,
  roleOrder,
  ROTATION_WINDOW_MONTHS,
  shiftIsoDate,
  weekStartOf,
  zonedParts,
} from "@nlistly/shared";
import {
  interviewPanelMembers,
  interviewPanelRequirements,
  interviewTypes,
  interviews,
  locationRooms,
  locations,
  applicantProfiles,
  employees,
  employeeAvailability,
  rarApplicants,
  roles,
} from "../schema.js";
import { db } from "../index.js";

export const DEFAULT_SUGGESTION_DAYS = 14;
export const MAX_SUGGESTION_DAYS = 60;
export const SUGGESTION_LIMIT = 5;
export const MIN_PANEL_SIZE = 2;

export const ROTATION_WINDOW_MS = ROTATION_WINDOW_MONTHS * 30 * 86_400_000;

export type PanelCandidate = {
  employeeId: number;
  firstName: string | null;
  lastName: string | null;
  namecode: string | null;
  roleId: number | null;
  roleName: string | null;
  timeZone: string | null;
  /** The most recent interview they sat on, or null for never. */
  lastServedAt: string | null;
  servicesInWindow: number;
};

export type AvailabilityWindow = {
  weekday: number;
  startTime: string;
  endTime: string;
};

export type BookingWindow = {
  /** Epoch milliseconds. */
  start: number;
  end: number;
  roomId: number;
  applicantProfileId: number | null;
  panelMemberIds: number[];
};

export type CandidateSlot = {
  scheduledAt: string;
  durationMinutes: number;
  roomId: number;
  roomName: string | null;
  outsideAvailability: string[];
};

/**
 * lastServedAt includes future commitments; load counts include only the trailing
 * window. Rescheduling moves the same interview row, so it still counts once.
 */
export function foldServiceHistory(
  rows: Array<{ employeeId: number; scheduledAt: Date }>,
  windowStart: Date,
  now: Date
): Map<number, { lastServedAt: string | null; servicesInWindow: number }> {
  const history = new Map<number, { lastServedAt: string | null; servicesInWindow: number }>();
  for (const row of rows) {
    const entry = history.get(row.employeeId) ?? { lastServedAt: null, servicesInWindow: 0 };
    const iso = row.scheduledAt.toISOString();
    if (entry.lastServedAt === null || iso > entry.lastServedAt) entry.lastServedAt = iso;
    if (
      row.scheduledAt.getTime() >= windowStart.getTime() &&
      row.scheduledAt.getTime() <= now.getTime()
    ) {
      entry.servicesInWindow += 1;
    }
    history.set(row.employeeId, entry);
  }
  return history;
}

/** Rotation: never served, oldest service, lowest recent load, then stable namecode. */
export function rankCandidates(candidates: PanelCandidate[]): PanelCandidate[] {
  return [...candidates].sort((a, b) => {
    if ((a.lastServedAt === null) !== (b.lastServedAt === null)) {
      return a.lastServedAt === null ? -1 : 1;
    }
    if (a.lastServedAt !== b.lastServedAt) {
      return a.lastServedAt! < b.lastServedAt! ? -1 : 1;
    }
    if (a.servicesInWindow !== b.servicesInWindow) {
      return a.servicesInWindow - b.servicesInWindow;
    }
    return (a.namecode ?? "").localeCompare(b.namecode ?? "");
  });
}

/** Unsatisfied job-role requirements remain explicit in unfilled, never silently skipped. */
export function composePanel(
  ranked: PanelCandidate[],
  requirements: Array<{ roleId: number; minCount: number; roleName: string | null }>,
  minimum: number = MIN_PANEL_SIZE
): { chosen: PanelCandidate[]; unfilled: string[] } {
  const chosen: PanelCandidate[] = [];
  const unfilled: string[] = [];
  // Stable role order makes selection independent of query row order.
  for (const requirement of [...requirements].sort((a, b) => a.roleId - b.roleId)) {
    const matches = ranked.filter(
      (candidate) => candidate.roleId === requirement.roleId && !chosen.includes(candidate)
    );
    const take = matches.slice(0, requirement.minCount);
    chosen.push(...take);
    if (take.length < requirement.minCount) {
      unfilled.push(
        `${requirement.minCount} × ${requirement.roleName ?? `role #${requirement.roleId}`}`
      );
    }
  }
  for (const candidate of ranked) {
    if (chosen.length >= minimum) break;
    if (!chosen.includes(candidate)) chosen.push(candidate);
  }
  return { chosen: ranked.filter((candidate) => chosen.includes(candidate)), unfilled };
}

export function panelReasons(
  candidate: PanelCandidate,
  options: Parameters<typeof panelHistoryReasons>[1]
): string[] {
  return panelHistoryReasons(candidate, options);
}

export function insideAvailability(
  instant: Date,
  durationMinutes: number,
  windows: AvailabilityWindow[],
  timeZone: string
): boolean {
  if (windows.length === 0) return true;
  const start = zonedParts(instant, timeZone);
  const end = zonedParts(new Date(instant.getTime() + durationMinutes * 60_000), timeZone);
  if (start.isoWeekday !== end.isoWeekday) return false;
  const startMinutes = start.hour * 60 + start.minute;
  const endMinutes = end.hour * 60 + end.minute;
  return windows.some((window) => {
    const opens = parseClockTime(window.startTime);
    const closes = parseClockTime(window.endTime);
    if (opens == null || closes == null) return false;
    return window.weekday === start.isoWeekday && startMinutes >= opens && endMinutes <= closes;
  });
}

function overlaps(booking: BookingWindow, start: number, end: number): boolean {
  return booking.start < end && booking.end > start;
}

export function searchSlots(input: {
  starts: Date[];
  durationMinutes: number;
  rooms: Array<{ id: number; name: string }>;
  bookings: BookingWindow[];
  applicantProfileId: number;
  panelMemberIds: number[];
  availability: Map<number, { timeZone: string; windows: AvailabilityWindow[] }>;
  nameOf: (employeeId: number) => string;
}): CandidateSlot[] {
  const slots: CandidateSlot[] = [];
  for (const start of input.starts) {
    const startMs = start.getTime();
    const endMs = startMs + input.durationMinutes * 60_000;

    if (
      input.bookings.some(
        (booking) =>
          booking.applicantProfileId === input.applicantProfileId &&
          overlaps(booking, startMs, endMs)
      )
    ) {
      continue;
    }
    const panelClash = input.panelMemberIds.some((employeeId) =>
      input.bookings.some(
        (booking) =>
          booking.panelMemberIds.includes(employeeId) && overlaps(booking, startMs, endMs)
      )
    );
    if (panelClash) continue;

    const room = input.rooms.find(
      (candidate) =>
        !input.bookings.some(
          (booking) => booking.roomId === candidate.id && overlaps(booking, startMs, endMs)
        )
    );
    if (!room) continue;

    const outsideAvailability = input.panelMemberIds
      .filter((employeeId) => {
        const employee = input.availability.get(employeeId);
        if (!employee) return false;
        return !insideAvailability(
          start,
          input.durationMinutes,
          employee.windows,
          employee.timeZone
        );
      })
      .map((employeeId) => input.nameOf(employeeId));

    slots.push({
      scheduledAt: start.toISOString(),
      durationMinutes: input.durationMinutes,
      roomId: room.id,
      roomName: room.name,
      outsideAvailability,
    });
  }
  return slots;
}

/** For a fixed time, exclude booked employees and prefer nominated availability;
 * preserve rotation order within each preference group. */
export function rankCandidatesForSlot(
  ranked: PanelCandidate[],
  input: {
    start: Date;
    durationMinutes: number;
    bookings: BookingWindow[];
    availability: Map<number, { timeZone: string; windows: AvailabilityWindow[] }>;
  }
): PanelCandidate[] {
  const start = input.start.getTime();
  const end = start + input.durationMinutes * 60_000;
  const available: PanelCandidate[] = [];
  const outside: PanelCandidate[] = [];
  for (const candidate of ranked) {
    const booked = input.bookings.some(
      (booking) =>
        booking.panelMemberIds.includes(candidate.employeeId) && overlaps(booking, start, end)
    );
    if (booked) continue;
    const employee = input.availability.get(candidate.employeeId);
    const fits =
      !employee ||
      insideAvailability(input.start, input.durationMinutes, employee.windows, employee.timeZone);
    (fits ? available : outside).push(candidate);
  }
  return [...available, ...outside];
}

export function rankSlots(slots: CandidateSlot[]): CandidateSlot[] {
  return [...slots].sort((a, b) => {
    if (a.outsideAvailability.length !== b.outsideAvailability.length) {
      return a.outsideAvailability.length - b.outsideAvailability.length;
    }
    return a.scheduledAt < b.scheduledAt ? -1 : a.scheduledAt > b.scheduledAt ? 1 : 0;
  });
}

/** Unlike suggestion ranking, the calendar claims only explicitly nominated blocks;
 * an empty week must not appear available everywhere. */
export function nominatedForBlock(
  instant: Date,
  durationMinutes: number,
  windows: AvailabilityWindow[],
  timeZone: string
): boolean {
  return windows.length > 0 && insideAvailability(instant, durationMinutes, windows, timeZone);
}

/** Share panel eligibility across suggestions/calendar: active app-enabled staff
 * with a job role, excluding only the explicitly linked applicant employee.
 * Retained recruitment history alone does not revoke eligibility. */
async function eligiblePanellists(
  candidateEmployeeId: number | null,
  now: Date
): Promise<PanelCandidate[]> {
  const rows = await db
    .select({
      employeeId: employees.id,
      firstName: employees.firstName,
      lastName: employees.lastName,
      namecode: employees.namecode,
      roleId: employees.roleId,
      roleName: roles.name,
      timeZone: locations.timeZone,
    })
    .from(employees)
    .leftJoin(roles, eq(roles.id, employees.roleId))
    .leftJoin(locations, eq(employees.locationId, locations.id))
    .where(
      and(
        operationalEmployeePredicate(),
        isNotNull(employees.roleId),
        eq(employees.disabled, false),
        // Exact role tokens only, matching booking/picker authority.
        inArray(sql<string>`${employees.securityRole} collate "C"`, roleOrder),
        candidateEmployeeId !== null ? ne(employees.id, candidateEmployeeId) : undefined
      )
    );

  const windowStart = new Date(now.getTime() - ROTATION_WINDOW_MS);
  const history = foldServiceHistory(
    await db
      .select({ employeeId: interviewPanelMembers.employeeId, scheduledAt: interviews.scheduledAt })
      .from(interviewPanelMembers)
      .innerJoin(interviews, eq(interviews.id, interviewPanelMembers.interviewId))
      .where(operationalInterviewPredicate()),
    windowStart,
    now
  );
  return rows.map((row) => ({
    ...row,
    ...(history.get(row.employeeId) ?? { lastServedAt: null, servicesInWindow: 0 }),
  }));
}

async function nominatedWeeks(
  employeesRows: Array<{ employeeId: number; timeZone: string | null }>,
  fallbackZone: string
): Promise<Map<number, { timeZone: string; windows: AvailabilityWindow[] }>> {
  const employeeIds = employeesRows.map((row) => row.employeeId);
  const rows =
    employeeIds.length > 0
      ? await db
          .select({
            employeeId: employeeAvailability.employeeId,
            weekday: employeeAvailability.weekday,
            startTime: employeeAvailability.startTime,
            endTime: employeeAvailability.endTime,
          })
          .from(employeeAvailability)
          .where(inArray(employeeAvailability.employeeId, employeeIds))
      : [];
  return new Map(
    employeesRows.map((row) => [
      row.employeeId,
      {
        timeZone: row.timeZone ?? fallbackZone,
        windows: rows
          .filter((slot) => slot.employeeId === row.employeeId)
          .map(({ weekday, startTime, endTime }) => ({ weekday, startTime, endTime })),
      },
    ])
  );
}

/** Exclude the interview being rescheduled so its own slot is not a conflict. */
async function bookingsBetween(
  from: Date,
  to: Date,
  ignore?: { applicantId: number; interviewTypeId: number }
): Promise<BookingWindow[]> {
  const rows = await db
    .select({
      id: interviews.id,
      interviewTypeId: interviews.interviewTypeId,
      rarApplicantId: interviews.rarApplicantId,
      applicantProfileId: rarApplicants.applicantProfileId,
      scheduledAt: interviews.scheduledAt,
      durationMinutes: interviews.durationMinutes,
      roomId: interviews.roomId,
    })
    .from(interviews)
    .leftJoin(rarApplicants, eq(rarApplicants.id, interviews.rarApplicantId))
    .where(
      and(
        lt(interviews.scheduledAt, to),
        // A booking may start before the search and still occupy its first slot.
        // Its snapshotted duration, not the type's current default, defines its end.
        sql`${interviews.scheduledAt} + ${interviews.durationMinutes} * interval '1 minute' > ${sql.param(from, interviews.scheduledAt)}`
      )
    );
  const relevant = rows.filter(
    (row) =>
      !(
        ignore &&
        row.rarApplicantId === ignore.applicantId &&
        row.interviewTypeId === ignore.interviewTypeId
      )
  );
  if (relevant.length === 0) return [];
  const panelRows = await db
    .select({
      interviewId: interviewPanelMembers.interviewId,
      employeeId: interviewPanelMembers.employeeId,
    })
    .from(interviewPanelMembers)
    .where(
      inArray(
        interviewPanelMembers.interviewId,
        relevant.map((row) => row.id)
      )
    );
  return relevant.map((row) => ({
    start: row.scheduledAt.getTime(),
    end: row.scheduledAt.getTime() + row.durationMinutes * 60_000,
    roomId: row.roomId,
    applicantProfileId: row.applicantProfileId,
    panelMemberIds: panelRows
      .filter((member) => member.interviewId === row.id)
      .map((member) => member.employeeId),
  }));
}

export type SuggestionStore = {
  suggest: (input: {
    applicantId: number;
    typeName: string;
    locationId: number;
    days: number;
    now: Date;
    pinnedStart?: Date;
    /** A pinned room: only that room is considered. */
    pinnedRoomId?: number;
  }) => Promise<InterviewSuggestions | undefined>;
  /** Availability is not a reservation; only the booking transaction claims a slot. */
  availabilityWeek: (input: {
    applicantId: number;
    typeName: string;
    locationId: number;
    weekOf?: string;
    now: Date;
  }) => Promise<AvailabilityCalendar | undefined>;
};

export function createSuggestionStore(): SuggestionStore {
  return {
    async suggest({ applicantId, typeName, locationId, days, now, pinnedStart, pinnedRoomId }) {
      const [applicant] = await db
        .select({
          applicantProfileId: rarApplicants.applicantProfileId,
          employeeId: applicantProfiles.employeeId,
        })
        .from(rarApplicants)
        .innerJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
        .where(and(eq(rarApplicants.id, applicantId), operationalApplicationPredicate()));
      if (!applicant) return undefined;

      const [location] = await db
        .select({
          id: locations.id,
          name: locations.name,
          timeZone: locations.timeZone,
          opensAt: locations.opensAt,
          closesAt: locations.closesAt,
        })
        .from(locations)
        .where(eq(locations.id, locationId));
      if (!location) return undefined;

      const [type] = await db
        .select({ id: interviewTypes.id, durationMinutes: interviewTypes.durationMinutes })
        .from(interviewTypes)
        .where(eq(interviewTypes.name, typeName));
      const durationMinutes = type?.durationMinutes ?? 60;

      const requirements = type
        ? await db
            .select({
              roleId: interviewPanelRequirements.roleId,
              minCount: interviewPanelRequirements.minCount,
              roleName: roles.name,
            })
            .from(interviewPanelRequirements)
            .leftJoin(roles, eq(roles.id, interviewPanelRequirements.roleId))
            .where(eq(interviewPanelRequirements.interviewTypeId, type.id))
        : [];

      const rooms = await db
        .select({ id: locationRooms.id, name: locationRooms.name })
        .from(locationRooms)
        .where(eq(locationRooms.locationId, location.id))
        .orderBy(asc(locationRooms.name));
      const pinnedRoom =
        pinnedRoomId === undefined ? undefined : rooms.find((room) => room.id === pinnedRoomId);

      const candidates = await eligiblePanellists(applicant.employeeId, now);
      const ranked = rankCandidates(candidates);

      const starts = pinnedStart
        ? [pinnedStart]
        : candidateStarts(now, days, durationMinutes, {
            timeZone: location.timeZone,
            opensAt: location.opensAt,
            closesAt: location.closesAt,
          });

      const bookings =
        starts.length > 0
          ? await bookingsBetween(
              starts[0]!,
              new Date(starts[starts.length - 1]!.getTime() + durationMinutes * 60_000),
              type ? { applicantId, interviewTypeId: type.id } : undefined
            )
          : [];

      const availability = await nominatedWeeks(ranked, location.timeZone ?? DEFAULT_TIME_ZONE);

      const pool = pinnedStart
        ? rankCandidatesForSlot(ranked, {
            start: pinnedStart,
            durationMinutes,
            bookings,
            availability,
          })
        : ranked;
      const { chosen, unfilled } = composePanel(pool, requirements);
      const chosenIds = chosen.map((candidate) => candidate.employeeId);

      const nameOf = (employeeId: number) => {
        const candidate = candidates.find((entry) => entry.employeeId === employeeId);
        const name = `${candidate?.firstName ?? ""} ${candidate?.lastName ?? ""}`.trim();
        return name.length > 0 ? name : `employee #${employeeId}`;
      };

      const slots = rankSlots(
        searchSlots({
          starts,
          durationMinutes,
          rooms:
            pinnedRoomId === undefined ? rooms : rooms.filter((room) => room.id === pinnedRoomId),
          bookings,
          applicantProfileId: applicant.applicantProfileId,
          panelMemberIds: chosenIds,
          availability,
          nameOf,
        })
      ).slice(0, SUGGESTION_LIMIT);

      const panel: PanelSuggestion[] = chosen.map((candidate) => ({
        employeeId: candidate.employeeId,
        firstName: candidate.firstName,
        lastName: candidate.lastName,
        namecode: candidate.namecode,
        roleName: candidate.roleName,
        timeZone: candidate.timeZone,
        reasons: panelReasons(candidate, {
          windowMonths: ROTATION_WINDOW_MONTHS,
          timeZone: location.timeZone,
        }),
      }));

      const canMake = pinnedStart ? " who can make that time" : "";
      const notes: string[] = [];
      if (unfilled.length > 0) {
        notes.push(
          `The usual panel for this round needs ${unfilled.join(", ")}, but no eligible employee${canMake} holds that role.`
        );
      }
      if (panel.length === 0) {
        notes.push(
          pinnedStart
            ? "No eligible panellist can make that time."
            : "No eligible panel member was found."
        );
      }
      if (rooms.length === 0) {
        notes.push(`No room is configured at ${location.name}.`);
      }
      if (slots.length === 0 && rooms.length > 0 && !pinnedStart) {
        notes.push(
          `No free slot was found in the next ${days} days at ${location.name}. Try a wider search, another location, or a different panel.`
        );
      }
      if (slots.length === 0 && pinnedStart) {
        const startMs = pinnedStart.getTime();
        const endMs = startMs + durationMinutes * 60_000;
        const applicantBusy = bookings.some(
          (booking) =>
            booking.applicantProfileId === applicant.applicantProfileId &&
            overlaps(booking, startMs, endMs)
        );
        if (applicantBusy) notes.push("The applicant is already booked at that time.");
        else if (pinnedRoom) notes.push(`${pinnedRoom.name} is taken at that time.`);
        else notes.push("No room is free at that time.");
      }

      const suggestions: InterviewSuggestions = {
        locationId: location.id,
        durationMinutes,
        days,
        panel,
        slots: slots.map((slot): SlotSuggestion => ({
          scheduledAt: slot.scheduledAt,
          durationMinutes: slot.durationMinutes,
          roomId: slot.roomId,
          roomName: slot.roomName,
          warnings: slot.outsideAvailability.map(
            (name) => `${name} is outside their nominated availability at this time.`
          ),
        })),
        bestEffort: slots.length > 0 && slots[0]!.outsideAvailability.length > 0,
        notes,
      };
      return suggestions;
    },
    async availabilityWeek({ applicantId, typeName, locationId, weekOf, now }) {
      const [applicant] = await db
        .select({
          applicantProfileId: rarApplicants.applicantProfileId,
          employeeId: applicantProfiles.employeeId,
        })
        .from(rarApplicants)
        .innerJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
        .where(and(eq(rarApplicants.id, applicantId), operationalApplicationPredicate()));
      if (!applicant) return undefined;

      const [location] = await db
        .select({
          id: locations.id,
          name: locations.name,
          timeZone: locations.timeZone,
          opensAt: locations.opensAt,
          closesAt: locations.closesAt,
        })
        .from(locations)
        .where(eq(locations.id, locationId));
      if (!location) return undefined;

      const [type] = await db
        .select({ id: interviewTypes.id, durationMinutes: interviewTypes.durationMinutes })
        .from(interviewTypes)
        .where(eq(interviewTypes.name, typeName));
      const durationMinutes = type?.durationMinutes ?? 60;
      const zone = location.timeZone ?? DEFAULT_TIME_ZONE;

      const rooms = await db
        .select({ id: locationRooms.id, name: locationRooms.name })
        .from(locationRooms)
        .where(eq(locationRooms.locationId, location.id))
        .orderBy(asc(locationRooms.name));

      const hours = hourBlockLabels(
        { timeZone: zone, opensAt: location.opensAt, closesAt: location.closesAt },
        durationMinutes
      );

      const weekStart = weekOf
        ? shiftIsoDate(weekOf, -(isoWeekdayOf(weekOf) - 1))
        : weekStartOf(now, zone);

      const ranked = rankCandidates(await eligiblePanellists(applicant.employeeId, now));
      const availability = await nominatedWeeks(ranked, zone);

      const [weekYear, weekMonth, weekDay] = weekStart.split("-").map(Number);
      const weekStartInstant = instantAt(weekYear ?? 0, weekMonth ?? 1, weekDay ?? 1, 0, 0, zone);
      const weekEndInstant = new Date(weekStartInstant.getTime() + 7 * 86_400_000);
      const bookings = await bookingsBetween(
        new Date(weekStartInstant.getTime() - 86_400_000),
        new Date(weekEndInstant.getTime() + 86_400_000),
        type ? { applicantId, interviewTypeId: type.id } : undefined
      );

      const days: CalendarDay[] = BUSINESS_WEEKDAYS.map((weekday) => {
        const date = shiftIsoDate(weekStart, weekday - 1);
        const [year, month, day] = date.split("-").map(Number);
        const blocks: CalendarBlock[] = hours.map((hour) => {
          const [hourPart, minutePart] = hour.split(":").map(Number);
          const start = instantAt(
            year ?? 0,
            month ?? 1,
            day ?? 1,
            hourPart ?? 0,
            minutePart ?? 0,
            zone
          );
          const startMs = start.getTime();
          const endMs = startMs + durationMinutes * 60_000;
          const overlapping = bookings.filter(
            (booking) => booking.start < endMs && booking.end > startMs
          );
          const free = ranked.filter((candidate) => {
            const employee = availability.get(candidate.employeeId);
            if (!employee) return false;
            if (!nominatedForBlock(start, durationMinutes, employee.windows, employee.timeZone)) {
              return false;
            }
            return !overlapping.some((booking) =>
              booking.panelMemberIds.includes(candidate.employeeId)
            );
          });
          return {
            start: start.toISOString(),
            hour,
            count: free.length,
            applicantBusy: overlapping.some(
              (booking) => booking.applicantProfileId === applicant.applicantProfileId
            ),
            busyRoomIds: [...new Set(overlapping.map((booking) => booking.roomId))],
            panelists: free.map((candidate) => ({
              employeeId: candidate.employeeId,
              firstName: candidate.firstName,
              lastName: candidate.lastName,
              namecode: candidate.namecode,
              roleName: candidate.roleName,
              timeZone: candidate.timeZone,
              lastServedAt: candidate.lastServedAt,
              servicesInWindow: candidate.servicesInWindow,
              reasons: panelReasons(candidate, {
                windowMonths: ROTATION_WINDOW_MONTHS,
                timeZone: zone,
              }),
            })),
          };
        });
        return { date, weekday, blocks };
      });

      const notes: string[] = [];
      if (hours.length === 0) {
        notes.push(
          `A ${durationMinutes}-minute interview does not fit inside ${location.name}'s opening hours.`
        );
      } else if (days.every((day) => day.blocks.every((block) => block.count === 0))) {
        notes.push("No eligible panellist has availability in this week.");
      }
      if (rooms.length === 0) {
        notes.push(`No room is configured at ${location.name}.`);
      }

      const calendar: AvailabilityCalendar = {
        locationId: location.id,
        locationName: location.name,
        timeZone: zone,
        durationMinutes,
        weekStart,
        weekEnd: shiftIsoDate(weekStart, 4),
        hours,
        days,
        rooms,
        notes,
      };
      return calendar;
    },
  };
}
