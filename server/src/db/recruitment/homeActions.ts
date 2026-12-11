import {
  currentOperationalScope,
  withOperationalAction,
  operationalApplicationPredicate,
  operationalInterviewPredicate,
} from "../scope/operationalScope.js";
import { and, asc, count, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import type {
  HomeAction,
  HomeActionContext,
  HomeActionsResponse,
  HomeActionApplicantItem,
  HomeActionInterviewItem,
  HomeActionItemsResponse,
  HomeActionScheduleItem,
  SecurityRole,
  AdminHomeCounts,
} from "@nlistly/shared";
import {
  OFFER_STATE,
  graduateEnrolmentAction,
  graduatePlacementAction,
  graduateUpcomingRotationsAction,
  roleOrder,
  capabilityHomeActions,
  adminHomeActions,
  hasAccessPermission,
} from "@nlistly/shared";
import {
  listHomeGraduateEnrolments,
  listHomeGraduatePlacementReminders,
} from "../graduates/read.js";
import { countInductionWork, listHomeInductionItems } from "../induction/notificationTasks.js";
import {
  createCapabilityHomeReader,
  type CapabilityHomeReader,
} from "../capability/capabilityHomeActions.js";
import { createAdminHomeReader, type AdminHomeReader } from "../settings/adminHomeActions.js";
import {
  interviews,
  interviewTypes,
  interviewPanelMembers,
  locations,
  locationRooms,
  applicantProfiles,
  rarApplicants,
  rars,
  rarStatuses,
  roles,
  workflowStates,
  employees,
} from "../schema.js";
import { db } from "../index.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import { offerResponsibilityPredicate, offerUpdatesPredicate } from "./offerTasks.js";
import {
  finalAssessmentsPredicate,
  notificationResponsibilityPredicate,
  publishNotesPredicate,
  reviewResultsPredicate,
  screenCvsPredicate,
  upcomingPredicate,
} from "./notificationTasks.js";
export { screenCvsPredicate, upcomingPredicate } from "./notificationTasks.js";

/** Query values must be unambiguous: no arrays, coercion or normalization. */
export function parseHomeActionContext(value: unknown): HomeActionContext {
  if (value === undefined) return "visible";
  if (value === "visible" || value === "mine") return value;
  throw new CapabilityError(400, "invalid_home_action_context", "context must be visible or mine");
}

/** Home DTOs intentionally contain no URLs. Link builders can retain the
 * selected personal context without changing any existing visible target. */
export function homeActionTargetUrl(path: string, context: HomeActionContext = "visible"): string {
  if (context === "visible") return path;
  const hashAt = path.indexOf("#");
  const hash = hashAt < 0 ? "" : path.slice(hashAt);
  const target = hashAt < 0 ? path : path.slice(0, hashAt);
  const queryAt = target.indexOf("?");
  const base = queryAt < 0 ? target : target.slice(0, queryAt);
  const query = new URLSearchParams(queryAt < 0 ? "" : target.slice(queryAt + 1));
  query.set("context", "mine");
  return `${base}?${query}${hash}`;
}

/**
 * `mine` adds named responsibility within existing operational visibility.
 * Counts and detail readers must share outstanding-work and scope predicates.
 */
export type HomeActionCounters = {
  screenCvs: () => Promise<number>;
  upcoming: (employeeId: number, now: Date) => Promise<number>;
  publishNotes: (employeeId: number, now: Date) => Promise<number>;
  scheduleInterviews: () => Promise<number>;
  reviewResults: () => Promise<number>;
  finalAssessments: () => Promise<number>;
  offerApplicants: () => Promise<number>;
  offerUpdates: (employeeId: number) => Promise<number>;
};

export type HomeActionStore = {
  compute: (
    employeeId: number,
    role: SecurityRole | null,
    now?: Date,
    context?: HomeActionContext
  ) => Promise<HomeActionsResponse>;
  items: (
    id: string,
    employeeId: number,
    now?: Date,
    context?: HomeActionContext
  ) => Promise<HomeActionItemsResponse>;
};

// Stable activity identifiers - the client composable and home page key off
// these, so they must not change without a client release that handles both.
export const ACTION_IDS = {
  SCREEN_CVS: "screen-cvs",
  UPCOMING_INTERVIEWS: "upcoming-interviews",
  PUBLISH_NOTES: "publish-notes",
  SCHEDULE_INTERVIEWS: "schedule-interviews",
  REVIEW_RESULTS: "review-results",
  FINAL_ASSESSMENTS: "final-assessments",
  OFFER_CANDIDATES: "offer-applicants",
  OFFER_UPDATES: "offer-updates",
} as const;
export type HomeActionId = (typeof ACTION_IDS)[keyof typeof ACTION_IDS];

export const ACTION_MIN_ROLE: Record<HomeActionId, SecurityRole> = {
  [ACTION_IDS.SCREEN_CVS]: "recruiter",
  [ACTION_IDS.UPCOMING_INTERVIEWS]: "user",
  [ACTION_IDS.PUBLISH_NOTES]: "user",
  [ACTION_IDS.SCHEDULE_INTERVIEWS]: "recruiter",
  [ACTION_IDS.REVIEW_RESULTS]: "manager",
  [ACTION_IDS.FINAL_ASSESSMENTS]: "manager",
  [ACTION_IDS.OFFER_CANDIDATES]: "recruiter",
  [ACTION_IDS.OFFER_UPDATES]: "recruiter",
};

export function canRoleSeeAction(role: SecurityRole | null, id: string): boolean {
  if (
    id === graduateEnrolmentAction.id ||
    id === graduatePlacementAction.id ||
    id === graduateUpcomingRotationsAction.id
  )
    return hasAccessPermission(
      role,
      "manage:graduates",
      currentOperationalScope()?.specialistAssignments
    );
  if (id === "induction-work")
    return hasAccessPermission(
      role,
      "manage:induction",
      currentOperationalScope()?.specialistAssignments
    );
  const minRole = ACTION_MIN_ROLE[id as HomeActionId];
  if (!minRole) return false;
  if (minRole === "recruiter")
    return hasAccessPermission(
      role,
      "manage:applicants",
      currentOperationalScope()?.specialistAssignments
    );
  if (role === "induction") return minRole === "user";
  const roleRank = roleOrder.indexOf(role as SecurityRole);
  const minRank = roleOrder.indexOf(minRole);
  return roleRank !== -1 && minRank !== -1 && roleRank >= minRank;
}

function offerApplicantsPredicate(): SQL {
  return eq(workflowStates.name, OFFER_STATE);
}

// Resolve workflow states by name, never seed-order IDs.
const TECHNICAL_STATE = "Technical interview";
const SOFT_SKILLS_STATE = "Soft-skills interview";
const TECHNICAL_TYPE = "technical";
const SOFT_SKILLS_TYPE = "soft-skills";

// Outstanding Home/reminder definitions live in notificationTasks.ts. Scope
// and responsibility are separate AND terms; only screening gates lifecycle.
function scheduleInterviewsPredicate(): SQL {
  // Match the missing interview's type to the current stage; an earlier round must not hide it.
  return and(
    sql`
      (
        (${workflowStates.name} IN (${sql`${TECHNICAL_STATE}`})
          AND NOT EXISTS (
            SELECT 1 FROM interviews i
            JOIN interview_types it ON it.id = i."interviewTypeId"
            WHERE i."rarApplicantId" = ${rarApplicants.id} AND it.name = ${sql`${TECHNICAL_TYPE}`}))
        OR
        (${workflowStates.name} IN (${sql`${SOFT_SKILLS_STATE}`})
          AND NOT EXISTS (
            SELECT 1 FROM interviews i
            JOIN interview_types it ON it.id = i."interviewTypeId"
            WHERE i."rarApplicantId" = ${rarApplicants.id} AND it.name = ${sql`${SOFT_SKILLS_TYPE}`}))
      )`
  ) as SQL;
}

/** A caller-supplied role is presentation, not current SQL action authority.
 * The request's scope and these reads must share one operational snapshot. */
function personalActorPredicate(employeeId: number, minRole: SecurityRole): SQL {
  if (currentOperationalScope()?.actorEmployeeId !== employeeId) return sql`false`;
  return sql`exists (select 1 from ${employees} where ${and(
    eq(employees.id, employeeId),
    eq(employees.disabled, false),
    minRole === "recruiter"
      ? or(
          inArray(employees.securityRole, ["recruiter", "manager", "admin"]),
          and(
            inArray(employees.securityRole, roleOrder),
            sql`${employees.specialistAssignments} @> ${JSON.stringify([{ role: "recruiter" }])}::jsonb`
          )
        )
      : inArray(employees.securityRole, roleOrder.slice(roleOrder.indexOf(minRole))),
    sql`${employees.namecode} is not null and ${employees.namecode} <> ''`
  )})`;
}

// The same explicit RAR recruiter assignment owns screening/scheduling/offers;
// reusing responsibility does not add schedule/offer email event types.
function personalRecruiterPredicate(employeeId: number): SQL {
  return and(
    personalActorPredicate(employeeId, "recruiter"),
    notificationResponsibilityPredicate("screen_cvs", employeeId)
  )!;
}

function personalManagerPredicate(
  employeeId: number,
  type: "review_results" | "final_assessments"
): SQL {
  return and(
    personalActorPredicate(employeeId, "manager"),
    notificationResponsibilityPredicate(type, employeeId)
  )!;
}

function createSqlCounters(
  employeeId = 0,
  context: HomeActionContext = "visible"
): HomeActionCounters {
  return {
    async screenCvs() {
      const [row] = await db
        .select({ n: count() })
        .from(rarApplicants)
        .innerJoin(workflowStates, eq(rarApplicants.workflowStateId, workflowStates.id))
        .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
        .leftJoin(rarStatuses, eq(rars.statusId, rarStatuses.id))
        .where(
          and(
            screenCvsPredicate(),
            operationalApplicationPredicate(),
            context === "mine" ? personalRecruiterPredicate(employeeId) : undefined
          )
        );
      return row?.n ?? 0;
    },
    async upcoming(employeeId, now) {
      const [row] = await db
        .select({ n: count() })
        .from(interviewPanelMembers)
        .innerJoin(interviews, eq(interviewPanelMembers.interviewId, interviews.id))
        .where(
          and(
            upcomingPredicate(employeeId, now),
            context === "mine" ? personalActorPredicate(employeeId, "user") : undefined
          )
        );
      return row?.n ?? 0;
    },
    async publishNotes(employeeId, now) {
      const [row] = await db
        .select({ n: count() })
        .from(interviewPanelMembers)
        .innerJoin(interviews, eq(interviewPanelMembers.interviewId, interviews.id))
        .where(
          and(
            publishNotesPredicate(employeeId, now),
            context === "mine" ? personalActorPredicate(employeeId, "user") : undefined
          )
        );
      return row?.n ?? 0;
    },
    async scheduleInterviews() {
      const [row] = await db
        .select({ n: count() })
        .from(rarApplicants)
        .innerJoin(workflowStates, eq(rarApplicants.workflowStateId, workflowStates.id))
        .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
        .where(
          and(
            scheduleInterviewsPredicate(),
            operationalApplicationPredicate(),
            context === "mine" ? personalRecruiterPredicate(employeeId) : undefined
          )
        );
      return row?.n ?? 0;
    },
    async reviewResults() {
      const [row] = await db
        .select({ n: count() })
        .from(interviews)
        .innerJoin(interviewTypes, eq(interviews.interviewTypeId, interviewTypes.id))
        .innerJoin(rarApplicants, eq(interviews.rarApplicantId, rarApplicants.id))
        .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
        .where(
          and(
            reviewResultsPredicate(),
            operationalInterviewPredicate(),
            context === "mine" ? personalManagerPredicate(employeeId, "review_results") : undefined
          )
        );
      return row?.n ?? 0;
    },
    async finalAssessments() {
      const [row] = await db
        .select({ n: count() })
        .from(rarApplicants)
        .innerJoin(workflowStates, eq(rarApplicants.workflowStateId, workflowStates.id))
        .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
        .where(
          and(
            finalAssessmentsPredicate(),
            operationalApplicationPredicate(),
            context === "mine"
              ? personalManagerPredicate(employeeId, "final_assessments")
              : undefined
          )
        );
      return row?.n ?? 0;
    },
    async offerUpdates(employeeId) {
      const [row] = await db
        .select({ n: count() })
        .from(rarApplicants)
        .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
        .where(
          and(
            operationalApplicationPredicate(),
            personalActorPredicate(employeeId, "recruiter"),
            offerResponsibilityPredicate(employeeId),
            offerUpdatesPredicate(employeeId)
          )
        );
      return row?.n ?? 0;
    },
    async offerApplicants() {
      const [row] = await db
        .select({ n: count() })
        .from(rarApplicants)
        .innerJoin(workflowStates, eq(rarApplicants.workflowStateId, workflowStates.id))
        .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
        .where(
          and(
            offerApplicantsPredicate(),
            operationalApplicationPredicate(),
            context === "mine" ? personalRecruiterPredicate(employeeId) : undefined
          )
        );
      return row?.n ?? 0;
    },
  };
}

function createSqlItemReaders(): Record<
  string,
  (employeeId: number, now: Date, context: HomeActionContext) => Promise<HomeActionItemsResponse>
> {
  const applicantFields = {
    id: rars.id,
    rarReq: rars.req,
    roleName: roles.name,
    statusName: rarStatuses.name,
    statusColor: rarStatuses.color,
    applicantCount: count(rarApplicants.id),
  };

  function runApplicantReader(predicate: SQL): Promise<HomeActionItemsResponse> {
    return db
      .select(applicantFields)
      .from(rarApplicants)
      .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
      .innerJoin(workflowStates, eq(rarApplicants.workflowStateId, workflowStates.id))
      .leftJoin(roles, eq(rars.roleId, roles.id))
      .leftJoin(rarStatuses, eq(rars.statusId, rarStatuses.id))
      .where(and(predicate, operationalApplicationPredicate()))
      .groupBy(rars.id, rars.req, roles.name, rarStatuses.name, rarStatuses.color)
      .orderBy(asc(rars.req), asc(roles.name))
      .then((rows) => ({ kind: "applicant" as const, items: rows.map(toApplicantItem) }));
  }

  async function candidateReader(predicate: SQL): Promise<HomeActionItemsResponse> {
    const rows = await db
      .select({
        applicantId: rarApplicants.id,
        rarId: rarApplicants.rarId,
        firstName: applicantProfiles.firstName,
        lastName: applicantProfiles.lastName,
        rarReq: rars.req,
        roleName: roles.name,
        workflowStateName: workflowStates.name,
      })
      .from(rarApplicants)
      .innerJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
      .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
      .leftJoin(roles, eq(rars.roleId, roles.id))
      .innerJoin(workflowStates, eq(rarApplicants.workflowStateId, workflowStates.id))
      .where(and(predicate, operationalApplicationPredicate()))
      .orderBy(asc(rars.req), asc(applicantProfiles.lastName));
    const items: HomeActionScheduleItem[] = rows.map((r) => ({
      applicantId: r.applicantId,
      rarId: r.rarId,
      firstName: r.firstName,
      lastName: r.lastName,
      rarReq: r.rarReq,
      roleName: r.roleName,
      workflowStateName: r.workflowStateName,
    }));
    return { kind: "schedule", items };
  }

  const interviewSelect = {
    id: interviews.id,
    applicantId: rarApplicants.id,
    firstName: applicantProfiles.firstName,
    lastName: applicantProfiles.lastName,
    rarReq: rars.req,
    roleName: roles.name,
    interviewType: interviewTypes.name,
    scheduledAt: interviews.scheduledAt,
    locationName: locations.name,
    roomName: locationRooms.name,
    myPublished: interviewPanelMembers.published,
  };

  return {
    [ACTION_IDS.SCREEN_CVS]: async (employeeId, _now, context) =>
      runApplicantReader(
        and(
          screenCvsPredicate(),
          context === "mine" ? personalRecruiterPredicate(employeeId) : undefined
        )!
      ),

    [ACTION_IDS.FINAL_ASSESSMENTS]: async (employeeId, _now, context) =>
      runApplicantReader(
        and(
          finalAssessmentsPredicate(),
          context === "mine" ? personalManagerPredicate(employeeId, "final_assessments") : undefined
        )!
      ),

    [ACTION_IDS.SCHEDULE_INTERVIEWS]: async (employeeId, _now, context) =>
      candidateReader(
        and(
          scheduleInterviewsPredicate(),
          context === "mine" ? personalRecruiterPredicate(employeeId) : undefined
        )!
      ),

    [ACTION_IDS.OFFER_CANDIDATES]: async (employeeId, _now, context) =>
      candidateReader(
        and(
          offerApplicantsPredicate(),
          context === "mine" ? personalRecruiterPredicate(employeeId) : undefined
        )!
      ),

    [ACTION_IDS.OFFER_UPDATES]: (employeeId) =>
      candidateReader(
        and(
          personalActorPredicate(employeeId, "recruiter"),
          offerResponsibilityPredicate(employeeId),
          offerUpdatesPredicate(employeeId)
        )!
      ),

    [ACTION_IDS.UPCOMING_INTERVIEWS]: async (employeeId, now, context) => {
      const rows = await db
        .select(interviewSelect)
        .from(interviews)
        .innerJoin(interviewTypes, eq(interviews.interviewTypeId, interviewTypes.id))
        .innerJoin(rarApplicants, eq(interviews.rarApplicantId, rarApplicants.id))
        .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
        .leftJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
        .leftJoin(roles, eq(rars.roleId, roles.id))
        .innerJoin(locationRooms, eq(interviews.roomId, locationRooms.id))
        .innerJoin(locations, eq(locationRooms.locationId, locations.id))
        .leftJoin(
          interviewPanelMembers,
          and(
            eq(interviewPanelMembers.interviewId, interviews.id),
            eq(interviewPanelMembers.employeeId, employeeId)
          )
        )
        .where(
          and(
            upcomingPredicate(employeeId, now),
            context === "mine" ? personalActorPredicate(employeeId, "user") : undefined
          )
        )
        .orderBy(asc(interviews.scheduledAt));
      return {
        kind: "interview",
        items: rows.map((r) => toInterviewItem(r, r.myPublished === false)),
      };
    },

    [ACTION_IDS.PUBLISH_NOTES]: async (employeeId, now, context) => {
      const rows = await db
        .select(interviewSelect)
        .from(interviews)
        .innerJoin(interviewTypes, eq(interviews.interviewTypeId, interviewTypes.id))
        .innerJoin(rarApplicants, eq(interviews.rarApplicantId, rarApplicants.id))
        .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
        .leftJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
        .leftJoin(roles, eq(rars.roleId, roles.id))
        .innerJoin(locationRooms, eq(interviews.roomId, locationRooms.id))
        .innerJoin(locations, eq(locationRooms.locationId, locations.id))
        .leftJoin(
          interviewPanelMembers,
          and(
            eq(interviewPanelMembers.interviewId, interviews.id),
            eq(interviewPanelMembers.employeeId, employeeId)
          )
        )
        .where(
          and(
            publishNotesPredicate(employeeId, now),
            context === "mine" ? personalActorPredicate(employeeId, "user") : undefined
          )
        )
        .orderBy(asc(interviews.scheduledAt));
      return {
        kind: "interview",
        items: rows.map((r) => toInterviewItem(r, r.myPublished === false)),
      };
    },

    [ACTION_IDS.REVIEW_RESULTS]: async (employeeId, _now, context) => {
      const rows = await db
        .select(interviewSelect)
        .from(interviews)
        .innerJoin(interviewTypes, eq(interviews.interviewTypeId, interviewTypes.id))
        .innerJoin(rarApplicants, eq(interviews.rarApplicantId, rarApplicants.id))
        .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
        .leftJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
        .leftJoin(roles, eq(rars.roleId, roles.id))
        .innerJoin(locationRooms, eq(interviews.roomId, locationRooms.id))
        .innerJoin(locations, eq(locationRooms.locationId, locations.id))
        .leftJoin(
          interviewPanelMembers,
          and(
            eq(interviewPanelMembers.interviewId, interviews.id),
            eq(interviewPanelMembers.employeeId, 0) // never matches: caller has no membership
          )
        )
        .where(
          and(
            reviewResultsPredicate(),
            operationalInterviewPredicate(),
            context === "mine" ? personalManagerPredicate(employeeId, "review_results") : undefined
          )
        )
        .orderBy(desc(interviews.scheduledAt));
      return {
        kind: "interview",
        items: rows.map((r) => toInterviewItem(r, false)),
      };
    },
  };
}

function toApplicantItem(row: {
  id: number;
  rarReq: string | null;
  roleName: string | null;
  statusName: string | null;
  statusColor: string | null;
  applicantCount: number;
}): HomeActionApplicantItem {
  return {
    id: row.id,
    rarReq: row.rarReq,
    roleName: row.roleName,
    statusName: row.statusName,
    statusColor: row.statusColor,
    applicantCount: row.applicantCount,
  };
}

function toInterviewItem(
  row: {
    id: number;
    applicantId: number;
    firstName: string | null;
    lastName: string | null;
    rarReq: string | null;
    roleName: string | null;
    interviewType: string | null;
    scheduledAt: Date;
    locationName: string | null;
    roomName: string | null;
  },
  mineUnpublished: boolean
): HomeActionInterviewItem {
  return {
    id: row.id,
    applicantId: row.applicantId,
    firstName: row.firstName,
    lastName: row.lastName,
    rarReq: row.rarReq,
    roleName: row.roleName,
    interviewType: row.interviewType,
    scheduledAt: row.scheduledAt.toISOString(),
    locationName: row.locationName,
    roomName: row.roomName,
    mineUnpublished,
  };
}

/** Injected counters are visible-only unless mineCounters explicitly supplies personal scope. */
export function createHomeActionStore(
  counters?: HomeActionCounters,
  mineCounters?: (employeeId: number) => HomeActionCounters,
  capabilityReader?: CapabilityHomeReader,
  adminReader?: AdminHomeReader
): HomeActionStore {
  const visibleCounters = counters ?? createSqlCounters();
  const readCapability = capabilityReader ?? (counters ? undefined : createCapabilityHomeReader());
  const readAdmin = adminReader ?? (counters ? undefined : createAdminHomeReader());
  const itemReaders = createSqlItemReaders();
  function canSee(role: SecurityRole | null, minRole: SecurityRole): boolean {
    if (minRole === "recruiter")
      return hasAccessPermission(
        role,
        "manage:applicants",
        currentOperationalScope()?.specialistAssignments
      );
    if (role === "induction") return minRole === "user";
    const roleRank = roleOrder.indexOf(role as SecurityRole);
    const minRank = roleOrder.indexOf(minRole);
    return roleRank !== -1 && minRank !== -1 && roleRank >= minRank;
  }

  return {
    async compute(
      employeeId,
      role,
      now = new Date(),
      context = "visible"
    ): Promise<HomeActionsResponse> {
      const sources =
        context === "visible"
          ? visibleCounters
          : counters
            ? mineCounters?.(employeeId)
            : createSqlCounters(employeeId, context);
      if (!sources) throw new Error("Injected Home counters must explicitly support mine context");
      const [
        screenCvs,
        upcoming,
        publishNotes,
        scheduleInterviews,
        reviewResults,
        finalAssessments,
        offerApplicants,
        offerUpdates,
      ] = await Promise.all([
        canSee(role, "recruiter") ? sources.screenCvs() : Promise.resolve(0),
        canSee(role, "user") ? sources.upcoming(employeeId, now) : Promise.resolve(0),
        canSee(role, "user") ? sources.publishNotes(employeeId, now) : Promise.resolve(0),
        canSee(role, "recruiter") ? sources.scheduleInterviews() : Promise.resolve(0),
        canSee(role, "manager")
          ? withOperationalAction("manage:review-decisions", () => sources.reviewResults())
          : Promise.resolve(0),
        canSee(role, "manager")
          ? withOperationalAction("manage:review-decisions", () => sources.finalAssessments())
          : Promise.resolve(0),
        canSee(role, "recruiter") ? sources.offerApplicants() : Promise.resolve(0),
        canSee(role, "recruiter") ? sources.offerUpdates(employeeId) : Promise.resolve(0),
      ]);

      const actions: HomeAction[] = [];
      if (canSee(role, "recruiter")) {
        actions.push({
          id: ACTION_IDS.SCREEN_CVS,
          label: "CVs to screen",
          icon: "mdi-clipboard-text-search-outline",
          count: screenCvs,
          minRole: "recruiter",
        });
      }
      if (canSee(role, "recruiter")) {
        actions.push({
          id: ACTION_IDS.SCHEDULE_INTERVIEWS,
          label: "Interviews to schedule",
          icon: "mdi-calendar-plus-outline",
          count: scheduleInterviews,
          minRole: "recruiter",
        });
      }
      if (canSee(role, "user")) {
        actions.push(
          {
            id: ACTION_IDS.UPCOMING_INTERVIEWS,
            label: "Upcoming interviews",
            icon: "mdi-calendar-clock-outline",
            count: upcoming,
            minRole: "user",
          },
          {
            id: ACTION_IDS.PUBLISH_NOTES,
            label: "Notes to publish",
            icon: "mdi-note-edit-outline",
            count: publishNotes,
            minRole: "user",
          }
        );
      }
      if (canSee(role, "manager")) {
        actions.push({
          id: ACTION_IDS.REVIEW_RESULTS,
          label: "Results to review",
          icon: "mdi-clipboard-check-outline",
          count: reviewResults,
          minRole: "manager",
        });
        actions.push({
          id: ACTION_IDS.FINAL_ASSESSMENTS,
          label: "Final assessments",
          icon: "mdi-clipboard-list-outline",
          count: finalAssessments,
          minRole: "manager",
        });
      }
      if (canSee(role, "recruiter")) {
        actions.push({
          id: ACTION_IDS.OFFER_CANDIDATES,
          label: "Offers to manage",
          icon: "mdi-handshake-outline",
          count: offerApplicants,
          minRole: "recruiter",
        });
      }

      if (canSee(role, "recruiter")) {
        actions.push({
          id: ACTION_IDS.OFFER_UPDATES,
          label: "Offer updates",
          icon: "mdi-message-text-outline",
          count: offerUpdates,
          minRole: "recruiter",
        });
      }

      if (canSee(role, "user") && readCapability) {
        const counts = await readCapability(employeeId, now);
        for (const key of Object.keys(capabilityHomeActions) as Array<
          keyof typeof capabilityHomeActions
        >) {
          const definition = capabilityHomeActions[key];
          if (counts[key] > 0)
            actions.push({
              id: definition.id,
              label: definition.label,
              icon: definition.icon,
              count: counts[key],
              minRole: "user",
            });
        }
      }
      if (role === "admin" && readAdmin) {
        const counts = await readAdmin(employeeId);
        if (counts)
          for (const key of Object.keys(adminHomeActions) as Array<keyof AdminHomeCounts>) {
            const definition = adminHomeActions[key];
            if (counts[key] > 0)
              actions.push({
                id: definition.id,
                label: definition.label,
                icon: definition.icon,
                count: counts[key],
                minRole: "admin",
              });
          }
      }
      if (
        !counters &&
        hasAccessPermission(
          role,
          "manage:graduates",
          currentOperationalScope()?.specialistAssignments
        )
      ) {
        for (const [action, kind] of [
          [graduatePlacementAction, "unassigned"],
          [graduateUpcomingRotationsAction, "upcoming"],
        ] as const) {
          const pending = await listHomeGraduatePlacementReminders(db, employeeId, now, kind);
          if (pending.length)
            actions.push({ ...action, count: pending.length, minRole: "graduate" });
        }
        const enrolments = await listHomeGraduateEnrolments(db, employeeId);
        if (enrolments.length)
          actions.push({
            ...graduateEnrolmentAction,
            count: enrolments.length,
            minRole: "graduate",
          });
      }
      if (
        !counters &&
        hasAccessPermission(
          role,
          "manage:induction",
          currentOperationalScope()?.specialistAssignments
        )
      ) {
        const pending = await countInductionWork(db, employeeId);
        if (pending)
          actions.push({
            id: "induction-work",
            label: "Outstanding induction work",
            icon: "mdi-clipboard-check-outline",
            count: pending,
            minRole: "induction",
          });
      }
      return { role: role ?? "none", actions };
    },

    async items(
      id,
      employeeId,
      now = new Date(),
      context = "visible"
    ): Promise<HomeActionItemsResponse> {
      if (id === graduateEnrolmentAction.id)
        return { kind: id, items: await listHomeGraduateEnrolments(db, employeeId) };
      if (id === graduatePlacementAction.id || id === graduateUpcomingRotationsAction.id)
        return {
          kind: id,
          items: await listHomeGraduatePlacementReminders(
            db,
            employeeId,
            now,
            id === graduatePlacementAction.id ? "unassigned" : "upcoming"
          ),
        };
      if (id === "induction-work")
        return {
          kind: "induction",
          items: await listHomeInductionItems(db, employeeId),
        };
      const reader = itemReaders[id];
      if (!reader) {
        throw new Error(`Unknown action id: ${id}`);
      }
      return id === ACTION_IDS.REVIEW_RESULTS || id === ACTION_IDS.FINAL_ASSESSMENTS
        ? withOperationalAction("manage:review-decisions", () => reader(employeeId, now, context))
        : reader(employeeId, now, context);
    },
  };
}
