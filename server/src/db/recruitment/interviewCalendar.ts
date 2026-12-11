import { loadOrganisationScope } from "../organisation/organisation.js";
import { operationalInterviewPredicate, withOperationalScope } from "../scope/operationalScope.js";
import { and, eq } from "drizzle-orm";
import {
  hasAccessPermission,
  hasPermission,
  isInterviewReviewType,
  type InterviewCalendar,
  type SecurityRole,
} from "@nlistly/shared";
import { db as productionDb } from "../index.js";
import {
  applicantProfiles,
  employees,
  interviewPanelMembers,
  interviews,
  interviewTypes,
  locationRooms,
  locations,
  rarApplicants,
  rars,
  roles,
} from "../schema.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";

export type InterviewCalendarStore = {
  get: (id: number, username: string) => Promise<InterviewCalendar | undefined>;
  workEmail: (username: string) => Promise<{ email: string | null } | undefined>;
};

export function createInterviewCalendarStore(database = productionDb): InterviewCalendarStore {
  return {
    async get(id, username) {
      return database.transaction(
        async (tx) => {
          // Consistent snapshot read, not a current locking read mixed with older
          // organisation/resource SELECTs. Standalone calls establish it here.
          const [actor] = await tx
            .select({
              id: employees.id,
              securityRole: employees.securityRole,
              disabled: employees.disabled,
            })
            .from(employees)
            .where(eq(employees.namecode, username));
          if (
            !actor ||
            actor.disabled ||
            !hasPermission(actor.securityRole as SecurityRole | null, "view:capability")
          )
            return undefined;
          const scope = await loadOrganisationScope(tx, username);
          return withOperationalScope(scope, async () => {
            const bookingScope = operationalInterviewPredicate(interviews.id, true);
            const [booking] = await tx
              .select({
                id: interviews.id,
                scheduledAt: interviews.scheduledAt,
                durationMinutes: interviews.durationMinutes,
                revision: interviews.calendarRevision,
                interviewType: interviewTypes.name,
                firstName: applicantProfiles.firstName,
                lastName: applicantProfiles.lastName,
                roleName: roles.name,
                locationName: locations.name,
                roomName: locationRooms.name,
                req: rars.req,
                rarId: rars.id,
              })
              .from(interviews)
              .innerJoin(interviewTypes, eq(interviews.interviewTypeId, interviewTypes.id))
              .innerJoin(rarApplicants, eq(interviews.rarApplicantId, rarApplicants.id))
              .innerJoin(
                applicantProfiles,
                eq(rarApplicants.applicantProfileId, applicantProfiles.id)
              )
              .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
              .innerJoin(roles, eq(rars.roleId, roles.id))
              .leftJoin(locationRooms, eq(interviews.roomId, locationRooms.id))
              .leftJoin(locations, eq(locationRooms.locationId, locations.id))
              .where(and(eq(interviews.id, id), bookingScope));
            if (!booking || !isInterviewReviewType(booking.interviewType)) return undefined;
            const members = await tx
              .select({
                employeeId: employees.id,
                firstName: employees.firstName,
                lastName: employees.lastName,
                email: employees.email,
              })
              .from(interviewPanelMembers)
              .innerJoin(employees, eq(interviewPanelMembers.employeeId, employees.id))
              .where(eq(interviewPanelMembers.interviewId, id));
            if (
              !hasAccessPermission(
                actor.securityRole as SecurityRole | null,
                "manage:interviews",
                scope.specialistAssignments
              ) &&
              !members.some((member) => member.employeeId === actor.id)
            )
              return undefined;
            // Only authorized readers learn of corrupt historical room/office references.
            if (booking.roomName === null || booking.locationName === null)
              throw new CapabilityError(
                409,
                "invalid_interview_location",
                "The saved interview room is missing or does not belong to its office. Ask an interview scheduler to correct the booking before downloading a calendar."
              );
            return {
              id: booking.id,
              scheduledAt: booking.scheduledAt.toISOString(),
              durationMinutes: booking.durationMinutes,
              revision: booking.revision,
              applicantName: `${booking.firstName} ${booking.lastName}`,
              roleName: booking.roleName,
              interviewType: booking.interviewType,
              locationName: booking.locationName,
              roomName: booking.roomName,
              req: booking.req,
              rarId: booking.rarId,
              panel: members.map((member) => ({
                employeeId: member.employeeId,
                name: `${member.firstName} ${member.lastName}`,
                email: member.email,
              })),
            };
          });
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async workEmail(username) {
      const [actor] = await database
        .select({
          email: employees.email,
          securityRole: employees.securityRole,
          disabled: employees.disabled,
        })
        .from(employees)
        .where(eq(employees.namecode, username));
      return actor &&
        !actor.disabled &&
        hasPermission(actor.securityRole as SecurityRole | null, "view:capability")
        ? { email: actor.email }
        : undefined;
    },
  };
}
