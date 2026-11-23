import { hasPermission, type InterviewJobSummary, type SecurityRole } from "@nlistly/shared";
import { and, eq } from "drizzle-orm";
import { db as productionDb } from "../index.js";
import { operationalPanelIdentityPredicate } from "../scope/operationalScope.js";
import {
  employees,
  interviewPanelMembers,
  interviews,
  locations,
  orgUnits,
  rarApplicants,
  rars,
  rarStatuses,
  roles,
} from "../schema.js";

export type InterviewJobStore = {
  get: (interviewId: number, username: string) => Promise<InterviewJobSummary | undefined>;
};

export function createInterviewJobStore(database = productionDb): InterviewJobStore {
  return {
    async get(interviewId, username) {
      return database.transaction(
        async (tx) => {
          // Session role and ordinary RAR scope are not panel authority. Resolve
          // the CURRENT app-enabled identity in this resource read's snapshot.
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
          const [summary] = await tx
            .select({
              interviewId: interviews.id,
              rarId: rars.id,
              req: rars.req,
              roleName: roles.name,
              roleTitle: roles.title,
              departmentName: orgUnits.name,
              locationName: locations.name,
              statusName: rarStatuses.name,
              quantity: rars.quantity,
            })
            .from(interviews)
            .innerJoin(
              interviewPanelMembers,
              and(
                eq(interviewPanelMembers.interviewId, interviews.id),
                eq(interviewPanelMembers.employeeId, actor.id)
              )
            )
            .innerJoin(rarApplicants, eq(interviews.rarApplicantId, rarApplicants.id))
            .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
            .innerJoin(roles, eq(rars.roleId, roles.id))
            .innerJoin(orgUnits, eq(rars.orgUnitId, orgUnits.id))
            .innerJoin(locations, eq(rars.locationId, locations.id))
            .innerJoin(rarStatuses, eq(rars.statusId, rarStatuses.id))
            .where(
              and(
                eq(interviews.id, interviewId),
                operationalPanelIdentityPredicate(interviews.id, actor.id)
              )
            );
          return summary;
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
  };
}
