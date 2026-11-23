import {
  currentOperationalScope,
  operationalApplicationPredicate,
  operationalEmployeePredicate,
  operationalInterviewPredicate,
  operationalPanelIdentityPredicate,
  operationalTransaction,
} from "../scope/operationalScope.js";
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  like,
  lt,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type {
  Interview,
  InterviewInput,
  InterviewQuestionWithNote,
  InterviewType,
  InterviewTypeOption,
  InterviewWithPanelMemberInfo,
  PanelMemberInfo,
  EmployeeSearch,
  QuestionAnswerInput,
} from "@nlistly/shared";
import { roleOrder } from "@nlistly/shared";
import {
  auditEvents,
  interviewChatMessages,
  interviewReviewDecisions,
  interviewReviewOverrides,
  interviews,
  interviewPanelMembers,
  interviewPanelRequirements,
  interviewQuestions,
  interviewQuestionAnswers,
  interviewQuestionRoles,
  interviewQuestionSnapshot,
  interviewTypes,
  locationRooms,
  locations,
  applicantProfiles,
  employees,
  rarApplicants,
  rars,
  roles,
} from "../schema.js";
import { db } from "../index.js";
import { enqueuePanelAssignmentEmails } from "../../notifications/domain.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import { foldServiceHistory, ROTATION_WINDOW_MS } from "./suggestions.js";

export type BookingConflicts = {
  applicantBooked: boolean;
  panel: Array<{ employeeId: number; interviewId: number; scheduledAt: string }>;
  room: { interviewId: number; scheduledAt: string } | null;
};

/**
 * Applicant identities never identify employees, even when their numeric IDs
 * match. A real employee remains eligible despite retained recruitment history,
 * but cannot sit on their own interview panel through their applicant link.
 */
export type PanelEligibility = {
  candidate: number[];
  /** Legacy guard shape; applicant-only identities are now reported in missing. */
  applicants: number[];
  /** Positive IDs still must identify an existing employee, not just an applicant. */
  missing: number[];
};

/** Column interpolation preserves quoted physical names; times remain bound parameters. */
function overlapsWindow(start: Date, end: Date, ignoreInterviewId?: number) {
  const terms = [
    lt(interviews.scheduledAt, end),
    sql`${interviews.scheduledAt} + ${interviews.durationMinutes} * interval '1 minute' > ${sql.param(start, interviews.scheduledAt)}`,
  ];
  if (ignoreInterviewId !== undefined) terms.push(ne(interviews.id, ignoreInterviewId));
  return and(...terms) as SQL;
}

/** Caller supplies the interview type's questions; adopt only active, role-applicable IDs. */
export function selectApplicableQuestionIds(
  questions: Array<{ id: number; appliesToAllRoles: boolean; active: boolean }>,
  linkRows: Array<{ questionId: number; roleId: number }>,
  roleId: number
): number[] {
  const linkedToRole = new Set(
    linkRows.filter((link) => link.roleId === roleId).map((link) => link.questionId)
  );
  return questions
    .filter(
      (question) => question.active && (question.appliesToAllRoles || linkedToRole.has(question.id))
    )
    .map((question) => question.id);
}

/** Adopted IDs are frozen; bank text, weight and order deliberately remain live. */
export async function interviewQuestionsFor(
  interviewId: number,
  db: Pick<typeof import("../index.js").db, "select"> = databaseForQuestions()
) {
  const snapshotRows = await db
    .select({ questionId: interviewQuestionSnapshot.questionId })
    .from(interviewQuestionSnapshot)
    .where(eq(interviewQuestionSnapshot.interviewId, interviewId));
  const questionIds = snapshotRows.map((row) => row.questionId);
  if (questionIds.length === 0) return [];
  const questions = await db
    .select()
    .from(interviewQuestions)
    .where(inArray(interviewQuestions.id, questionIds));
  return questions.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
}

export type QuestionAnswerWriteResult =
  "saved" | "not_found" | "published" | "question_not_in_interview";

/** A transactional booking refusal, including conflicts discovered after the HTTP preflight. */
export class InterviewBookingError extends Error {
  readonly status = 409;
  constructor(
    readonly code: "booking_conflict" | "interview_exists",
    readonly conflicts?: BookingConflicts
  ) {
    super(
      code === "interview_exists"
        ? "This interview round is already scheduled."
        : "The proposed interview overlaps an existing booking."
    );
    this.name = "InterviewBookingError";
  }
}

function databaseForQuestions() {
  return db;
}

type InterviewTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** All note and lifecycle writers take this guard before reading mutable panel state. */
async function lockInterview(tx: InterviewTransaction, interviewId: number) {
  const [interview] = await tx
    .select({ id: interviews.id })
    .from(interviews)
    .where(eq(interviews.id, interviewId))
    .for("update");
  return interview;
}

/** Call under the interview guard; membership precedes terminal-decision disclosure. */
async function noteWriteState(
  tx: InterviewTransaction,
  interviewId: number,
  employeeId: number,
  panelMemberId?: number
): Promise<"open" | "not_found" | "published"> {
  const [member] = await tx
    .select({ id: interviewPanelMembers.id, published: interviewPanelMembers.published })
    .from(interviewPanelMembers)
    .where(
      and(
        eq(interviewPanelMembers.interviewId, interviewId),
        eq(interviewPanelMembers.employeeId, employeeId),
        panelMemberId === undefined ? undefined : eq(interviewPanelMembers.id, panelMemberId),
        operationalPanelIdentityPredicate(interviewPanelMembers.interviewId)
      )
    )
    .for("update");
  if (!member) return "not_found";
  if (member.published) return "published";
  const [decision] = await tx
    .select({ id: interviewReviewDecisions.id })
    .from(interviewReviewDecisions)
    .where(eq(interviewReviewDecisions.interviewId, interviewId));
  if (decision)
    throw new CapabilityError(
      409,
      "interview_review_decided",
      "A review decision has been recorded. Your outstanding notes are now read-only."
    );
  return "open";
}

/** Under the same interview guard as forceReview: no panel replacement after review opens. */
async function assertReviewNotOpened(tx: InterviewTransaction, interviewId: number) {
  const [override] = await tx
    .select({ id: interviewReviewOverrides.id })
    .from(interviewReviewOverrides)
    .where(eq(interviewReviewOverrides.interviewId, interviewId));
  if (override)
    throw new CapabilityError(
      409,
      "interview_review_opened",
      "This interview is locked because review has been opened."
    );
}

/** Active app-enabled employees only; recruitment history is irrelevant. */
function eligiblePanelEmployeePredicate(): SQL {
  // Match hasPermission's exact role tokens regardless of database collation;
  // a role alias cannot participate in private interview evidence.
  return and(
    operationalEmployeePredicate(),
    eq(employees.disabled, false),
    inArray(sql<string>`${employees.securityRole} collate "C"`, roleOrder)
  )!;
}
/**
 * operationalTransaction already holds organisation_control → employees ASC.
 * Retain legacy profile → application → room → sorted employees → interview
 * resource order below. READ COMMITTED checks see winning writers after waits.
 */
async function lockBookingResources(
  tx: InterviewTransaction,
  applicationId: number,
  input: InterviewInput
) {
  const [application] = await tx
    .select({ profileId: rarApplicants.applicantProfileId })
    .from(rarApplicants)
    .where(and(eq(rarApplicants.id, applicationId), operationalApplicationPredicate()));
  if (!application) return false;
  const [profile] = await tx
    .select({ id: applicantProfiles.id, employeeId: applicantProfiles.employeeId })
    .from(applicantProfiles)
    .where(eq(applicantProfiles.id, application.profileId))
    .for("update");
  if (!profile) return false;
  const [currentApplication] = await tx
    .select({ id: rarApplicants.id })
    .from(rarApplicants)
    .where(
      and(eq(rarApplicants.id, applicationId), eq(rarApplicants.applicantProfileId, profile.id))
    )
    .for("update");
  if (!currentApplication) return false;
  const [room] = await tx
    .select({ id: locationRooms.id, locationId: locationRooms.locationId })
    .from(locationRooms)
    .where(eq(locationRooms.id, input.roomId))
    .for("update");
  if (!room || room.locationId !== input.locationId)
    throw new CapabilityError(
      400,
      "invalid_interview_location",
      "Select a room belonging to the selected office."
    );
  for (const employeeId of [...new Set(input.panelMemberIds)].sort((a, b) => a - b)) {
    const [eligible] = await tx
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.id, employeeId), eligiblePanelEmployeePredicate()))
      .for("update");
    if (!eligible)
      throw new CapabilityError(
        403,
        "panel_outside_scope",
        "Select an eligible panellist in your scope"
      );
  }
  // The locked identity is current AFTER the authority/resource waits. A
  // route's earlier eligibility read cannot authorize this transaction.
  if (profile.employeeId !== null && input.panelMemberIds.includes(profile.employeeId))
    throw new CapabilityError(
      409,
      "candidate_on_own_panel",
      "An applicant cannot sit on their own interview panel."
    );
  return true;
}

export type InterviewStore = {
  searchEmployees: (query: string) => Promise<EmployeeSearch[]>;
  listByRar: (rarId: number) => Promise<Interview[]>;
  find: (
    rarApplicantId: number,
    interviewType: "technical" | "soft-skills"
  ) => Promise<Interview | undefined>;
  create: (
    rarApplicantId: number,
    interviewType: "technical" | "soft-skills",
    input: InterviewInput,
    username: string
  ) => Promise<Interview | undefined>;
  update: (
    rarApplicantId: number,
    interviewType: "technical" | "soft-skills",
    input: InterviewInput,
    username: string
  ) => Promise<Interview | undefined>;
  cancel: (
    rarApplicantId: number,
    interviewType: "technical" | "soft-skills",
    username: string
  ) => Promise<"cancelled" | "not_found" | "published" | "decided">;
  countByApplicant: (rarApplicantId: number) => Promise<number>;
  listByPanelMember: (employeeId: number) => Promise<InterviewWithPanelMemberInfo[]>;
  /** Profile conflicts span RARs; ignoreInterviewId excludes a reschedule's own booking. */
  findConflicts: (input: {
    applicantId: number;
    start: Date;
    durationMinutes: number;
    panelMemberIds: number[];
    roomId: number;
    ignoreInterviewId?: number;
  }) => Promise<BookingConflicts>;
  /**
   * Who on a proposed panel may not sit on it: the candidate's explicitly
   * linked employee and missing employees. Other recruitment history is allowed.
   */
  panelEligibility: (input: {
    applicantId: number;
    panelMemberIds: number[];
  }) => Promise<PanelEligibility>;
  interviewTypes: () => Promise<InterviewTypeOption[]>;
  /** Scheduling visibility never grants panel-scoped detail access. */
  listAll: () => Promise<InterviewWithPanelMemberInfo[]>;
  listQuestionsForInterview: (
    interviewId: number,
    panelMemberId: number
  ) => Promise<InterviewQuestionWithNote[]>;
  /** Revalidates membership, the immutable publish state and snapshot under the interview guard. */
  upsertQuestionAnswer: (
    panelMemberId: number,
    questionId: number,
    input: QuestionAnswerInput,
    username?: string
  ) => Promise<QuestionAnswerWriteResult>;
  panelMemberIdFor: (interviewId: number, employeeId: number) => Promise<number | undefined>;
  /** Published notes are immutable; mutation transactions recheck under lock. */
  isNotesPublished: (interviewId: number, employeeId: number) => Promise<boolean>;
  hasPublishedNotes: (interviewId: number) => Promise<boolean>;
  publishNotes: (
    interviewId: number,
    employeeId: number,
    summary: string | null,
    username?: string
  ) => Promise<boolean>;
  /** Draft-only; cannot alter publication state. */
  updateFinalSummary: (
    interviewId: number,
    employeeId: number,
    summary: string | null,
    username?: string
  ) => Promise<boolean>;
};

async function findBookingConflicts(
  database: typeof db | InterviewTransaction,
  {
    applicantId,
    start,
    durationMinutes,
    panelMemberIds,
    roomId,
    ignoreInterviewId,
  }: Parameters<InterviewStore["findConflicts"]>[0]
): Promise<BookingConflicts> {
  const end = new Date(start.getTime() + durationMinutes * 60_000);
  const window = overlapsWindow(start, end, ignoreInterviewId);

  const [application] = await database
    .select({ profileId: rarApplicants.applicantProfileId })
    .from(rarApplicants)
    .where(and(eq(rarApplicants.id, applicantId), operationalApplicationPredicate()));
  const candidateApplications = application
    ? await database
        .select({ id: rarApplicants.id })
        .from(rarApplicants)
        .where(eq(rarApplicants.applicantProfileId, application.profileId))
    : [];
  const candidateApplicationIds = candidateApplications.map((row) => row.id);
  const [applicantRows, panelRows, roomRows] = await Promise.all([
    candidateApplicationIds.length > 0
      ? database
          .select({ id: interviews.id })
          .from(interviews)
          .where(and(inArray(interviews.rarApplicantId, candidateApplicationIds), window))
      : Promise.resolve([]),
    panelMemberIds.length > 0
      ? database
          .select({
            employeeId: interviewPanelMembers.employeeId,
            interviewId:
              sql<number>`case when ${operationalInterviewPredicate()} then ${interviews.id} else 0 end`.mapWith(
                Number
              ),
            scheduledAt:
              sql<Date>`case when ${operationalInterviewPredicate()} then ${interviews.scheduledAt} else ${sql.param(start, interviews.scheduledAt)} end`.mapWith(
                interviews.scheduledAt
              ),
          })
          .from(interviewPanelMembers)
          .innerJoin(interviews, eq(interviewPanelMembers.interviewId, interviews.id))
          .where(and(inArray(interviewPanelMembers.employeeId, panelMemberIds), window))
      : Promise.resolve([]),
    database
      .select({
        interviewId:
          sql<number>`case when ${operationalInterviewPredicate()} then ${interviews.id} else 0 end`.mapWith(
            Number
          ),
        scheduledAt:
          sql<Date>`case when ${operationalInterviewPredicate()} then ${interviews.scheduledAt} else ${sql.param(start, interviews.scheduledAt)} end`.mapWith(
            interviews.scheduledAt
          ),
      })
      .from(interviews)
      .where(and(eq(interviews.roomId, roomId), window)),
  ]);

  return {
    applicantBooked: applicantRows.length > 0,
    panel: panelRows.map((row) => ({
      employeeId: row.employeeId,
      interviewId: row.interviewId,
      scheduledAt: row.scheduledAt.toISOString(),
    })),
    room: roomRows[0]
      ? { interviewId: roomRows[0].interviewId, scheduledAt: roomRows[0].scheduledAt.toISOString() }
      : null,
  };
}

export function createInterviewStore(database = db): InterviewStore {
  const db = database;
  const reviewLifecycleFields = {
    reviewOpened: sql<boolean>`exists (select 1 from ${interviewReviewOverrides} where ${interviewReviewOverrides.interviewId} = ${interviews.id})`,
    reviewDecided: sql<boolean>`exists (select 1 from ${interviewReviewDecisions} where ${interviewReviewDecisions.interviewId} = ${interviews.id})`,
  };
  type MemberRow = {
    id: number;
    firstName: string;
    lastName: string;
    namecode: string | null;
    finalSummary: string | null;
    published: boolean;
  };

  async function loadMembers(
    interviewId: number,
    db: Pick<typeof import("../index.js").db, "select"> = database
  ): Promise<MemberRow[]> {
    return db
      .select({
        id: employees.id,
        firstName: employees.firstName,
        lastName: employees.lastName,
        namecode: employees.namecode,
        finalSummary: sql<
          string | null
        >`case when ${interviewPanelMembers.published} = true or ${interviewPanelMembers.employeeId} = ${currentOperationalScope()?.actorEmployeeId ?? 0} then ${interviewPanelMembers.finalSummary} else null end`,
        published: interviewPanelMembers.published,
      })
      .from(interviewPanelMembers)
      .innerJoin(employees, eq(interviewPanelMembers.employeeId, employees.id))
      .where(eq(interviewPanelMembers.interviewId, interviewId))
      .orderBy(asc(employees.lastName), asc(employees.firstName));
  }

  async function interviewTypeNameFor(
    id: number,
    db: Pick<typeof import("../index.js").db, "select"> = database
  ): Promise<InterviewType> {
    const [row] = await db
      .select({ name: interviewTypes.name })
      .from(interviewTypes)
      .where(eq(interviewTypes.id, id));
    return (row?.name ?? "technical") as InterviewType;
  }

  async function interviewWithPanel(
    interviewId: number,
    db: Pick<typeof import("../index.js").db, "select"> = database
  ): Promise<InterviewWithPanelMemberInfo | undefined> {
    const [interview] = await db
      .select({
        ...reviewLifecycleFields,
        id: interviews.id,
        rarApplicantId: interviews.rarApplicantId,
        interviewTypeId: interviews.interviewTypeId,
        locationId: locationRooms.locationId,
        locationName: locations.name,
        scheduledAt: interviews.scheduledAt,
        durationMinutes: interviews.durationMinutes,
        roomId: interviews.roomId,
        roomName: locationRooms.name,
      })
      .from(interviews)
      .innerJoin(locationRooms, eq(interviews.roomId, locationRooms.id))
      .innerJoin(locations, eq(locationRooms.locationId, locations.id))
      .where(
        and(eq(interviews.id, interviewId), operationalInterviewPredicate(interviews.id, true))
      );
    if (!interview) return undefined;
    const members = await loadMembers(interviewId, db);
    const panelMembers: PanelMemberInfo[] = members;
    const publishedCount = members.filter((member) => member.published).length;
    return {
      id: interview.id,
      rarApplicantId: interview.rarApplicantId,
      interviewType: await interviewTypeNameFor(interview.interviewTypeId, db),
      scheduledAt: interview.scheduledAt.toISOString(),
      durationMinutes: interview.durationMinutes,
      locationId: interview.locationId,
      locationName: interview.locationName,
      roomId: interview.roomId,
      roomName: interview.roomName,
      panelMembers,
      panelMemberNames: panelMembers
        .map((member) =>
          `${member.firstName || ""} ${member.lastName || ""}${member.namecode ? ` (${member.namecode})` : ""}`.trim()
        )
        .join(", "),
      applicantFirstName: null,
      applicantLastName: null,
      rarReq: null,
      rarId: 0,
      roleName: null,
      publishedCount,
      isComplete: members.length > 0 && publishedCount === members.length,
      reviewOpened: Boolean(interview.reviewOpened),
      reviewDecided: Boolean(interview.reviewDecided),
    };
  }

  /**
   * Scheduling lists use one scheduling query and one batch panel query.
   * Keep these on the caller's read snapshot: parallel per-ID enrichment still
   * serializes on its connection and adds seven round trips per interview.
   */
  async function describeInterviews(predicate?: SQL): Promise<InterviewWithPanelMemberInfo[]> {
    const records = await db
      .select({
        ...reviewLifecycleFields,
        id: interviews.id,
        rarApplicantId: interviews.rarApplicantId,
        interviewType: interviewTypes.name,
        scheduledAt: interviews.scheduledAt,
        durationMinutes: interviews.durationMinutes,
        locationId: locationRooms.locationId,
        locationName: locations.name,
        roomId: interviews.roomId,
        roomName: locationRooms.name,
        applicantFirstName: applicantProfiles.firstName,
        applicantLastName: applicantProfiles.lastName,
        rarReq: rars.req,
        rarId: rars.id,
        roleName: roles.name,
      })
      .from(interviews)
      .innerJoin(locationRooms, eq(interviews.roomId, locationRooms.id))
      .innerJoin(locations, eq(locationRooms.locationId, locations.id))
      .innerJoin(rarApplicants, eq(interviews.rarApplicantId, rarApplicants.id))
      .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
      .leftJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
      .leftJoin(roles, eq(rars.roleId, roles.id))
      .leftJoin(interviewTypes, eq(interviews.interviewTypeId, interviewTypes.id))
      .where(and(operationalInterviewPredicate(interviews.id, true), predicate))
      .orderBy(asc(interviews.scheduledAt));
    return describePanels(records);
  }

  async function describePanels<
    T extends {
      id: number;
      interviewType: string | null;
      scheduledAt: Date;
      reviewOpened?: boolean;
      reviewDecided?: boolean;
    },
  >(records: T[]) {
    if (records.length === 0) return [];

    const members = await db
      .select({
        interviewId: interviewPanelMembers.interviewId,
        id: employees.id,
        firstName: employees.firstName,
        lastName: employees.lastName,
        namecode: employees.namecode,
        // The detail endpoint also uses listByPanelMember: preserve its author's
        // draft and published summaries without exposing other members' drafts.
        finalSummary: sql<
          string | null
        >`case when ${interviewPanelMembers.published} = true or ${interviewPanelMembers.employeeId} = ${currentOperationalScope()?.actorEmployeeId ?? 0} then ${interviewPanelMembers.finalSummary} else null end`,
        published: interviewPanelMembers.published,
      })
      .from(interviewPanelMembers)
      .innerJoin(employees, eq(interviewPanelMembers.employeeId, employees.id))
      .where(
        inArray(
          interviewPanelMembers.interviewId,
          records.map((record) => record.id)
        )
      )
      .orderBy(asc(employees.lastName), asc(employees.firstName));
    const membersByInterview = new Map<number, PanelMemberInfo[]>();
    for (const { interviewId, ...member } of members) {
      const panel = membersByInterview.get(interviewId) ?? [];
      panel.push(member);
      membersByInterview.set(interviewId, panel);
    }

    return records.map((interview) => {
      const panelMembers = membersByInterview.get(interview.id) ?? [];
      const publishedCount = panelMembers.filter((member) => member.published).length;
      return {
        ...interview,
        interviewType: (interview.interviewType ?? "technical") as InterviewType,
        scheduledAt: interview.scheduledAt.toISOString(),
        panelMembers,
        panelMemberNames: panelMembers
          .map((member) =>
            `${member.firstName || ""} ${member.lastName || ""}${member.namecode ? ` (${member.namecode})` : ""}`.trim()
          )
          .join(", "),
        publishedCount,
        isComplete: panelMembers.length > 0 && publishedCount === panelMembers.length,
        reviewOpened: Boolean(interview.reviewOpened),
        reviewDecided: Boolean(interview.reviewDecided),
      };
    });
  }

  return {
    async searchEmployees(query) {
      const pattern = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
      const matches = await db
        .select({
          id: employees.id,
          firstName: employees.firstName,
          lastName: employees.lastName,
          namecode: employees.namecode,
          timeZone: locations.timeZone,
        })
        .from(employees)
        .leftJoin(locations, eq(employees.locationId, locations.id))
        .where(
          and(
            eligiblePanelEmployeePredicate(),
            or(
              like(employees.firstName, pattern),
              like(employees.lastName, pattern),
              like(employees.namecode, pattern)
            ),
            isNotNull(employees.roleId)
          )
        )
        .orderBy(asc(employees.lastName), asc(employees.firstName))
        .limit(20);
      const now = new Date();
      const windowStart = new Date(now.getTime() - ROTATION_WINDOW_MS);
      const history = matches.length
        ? foldServiceHistory(
            await db
              .select({
                employeeId: interviewPanelMembers.employeeId,
                scheduledAt: interviews.scheduledAt,
              })
              .from(interviewPanelMembers)
              .innerJoin(interviews, eq(interviews.id, interviewPanelMembers.interviewId))
              .where(
                and(
                  inArray(
                    interviewPanelMembers.employeeId,
                    matches.map((match) => match.id)
                  ),
                  operationalInterviewPredicate()
                )
              ),
            windowStart,
            now
          )
        : new Map();
      return matches.map((match) => ({
        ...match,
        ...(history.get(match.id) ?? { lastServedAt: null, servicesInWindow: 0 }),
      }));
    },
    async listByRar(rarId) {
      const records = await db
        .select({
          ...reviewLifecycleFields,
          id: interviews.id,
          rarApplicantId: interviews.rarApplicantId,
          interviewType: interviewTypes.name,
          scheduledAt: interviews.scheduledAt,
          durationMinutes: interviews.durationMinutes,
          locationId: locationRooms.locationId,
          locationName: locations.name,
          roomId: interviews.roomId,
          roomName: locationRooms.name,
        })
        .from(interviews)
        .innerJoin(rarApplicants, eq(interviews.rarApplicantId, rarApplicants.id))
        .innerJoin(locationRooms, eq(interviews.roomId, locationRooms.id))
        .innerJoin(locations, eq(locationRooms.locationId, locations.id))
        .leftJoin(interviewTypes, eq(interviews.interviewTypeId, interviewTypes.id))
        .where(
          and(
            eq(rarApplicants.rarId, rarId),
            operationalApplicationPredicate(),
            operationalInterviewPredicate(interviews.id, true)
          )
        );
      return (await describePanels(records)).map((interview) => ({
        ...interview,
        // Retain the board endpoint's existing shape; it does not enrich applicant/RAR identity.
        applicantFirstName: null,
        applicantLastName: null,
        rarReq: null,
        rarId: 0,
        roleName: null,
      }));
    },
    async find(rarApplicantId, interviewType) {
      const [interview] = await db
        .select({ id: interviews.id })
        .from(interviews)
        .innerJoin(interviewTypes, eq(interviews.interviewTypeId, interviewTypes.id))
        .where(
          and(
            eq(interviews.rarApplicantId, rarApplicantId),
            eq(interviewTypes.name, interviewType),
            operationalInterviewPredicate()
          )
        );
      return interview ? interviewWithPanel(interview.id) : undefined;
    },
    async create(rarApplicantId, interviewType, input, username) {
      const id = await operationalTransaction(
        db,
        username,
        "manage:interviews",
        async (tx) => {
          if (!(await lockBookingResources(tx, rarApplicantId, input))) return undefined;
          const [applicant] = await tx
            .select({ id: rarApplicants.id })
            .from(rarApplicants)
            .where(eq(rarApplicants.id, rarApplicantId));
          if (!applicant) return undefined;
          const [type] = await tx
            .select({ id: interviewTypes.id, durationMinutes: interviewTypes.durationMinutes })
            .from(interviewTypes)
            .where(eq(interviewTypes.name, interviewType));
          const [duplicate] = await tx
            .select({ id: interviews.id })
            .from(interviews)
            .where(
              and(
                eq(interviews.rarApplicantId, rarApplicantId),
                eq(interviews.interviewTypeId, type?.id ?? 0)
              )
            );
          if (duplicate) throw new InterviewBookingError("interview_exists");
          const conflicts = await findBookingConflicts(tx, {
            applicantId: rarApplicantId,
            start: new Date(input.scheduledAt),
            durationMinutes: type?.durationMinutes ?? 60,
            panelMemberIds: input.panelMemberIds,
            roomId: input.roomId,
          });
          if (conflicts.applicantBooked || conflicts.panel.length > 0 || conflicts.room)
            throw new InterviewBookingError("booking_conflict", conflicts);
          const [result] = await tx
            .insert(interviews)
            .values({
              rarApplicantId,
              interviewTypeId: type?.id ?? 0,
              scheduledAt: new Date(input.scheduledAt),
              durationMinutes: type?.durationMinutes ?? 60,
              roomId: input.roomId,
            })
            .returning({ id: interviews.id });
          const id = result.id;
          await tx.insert(interviewPanelMembers).values(
            input.panelMemberIds.map((employeeId) => ({
              interviewId: id,
              employeeId,
            }))
          );
          // Fetch actual membership keys; bulk autoincrement IDs are never inferred.
          const assignments = await tx
            .select({
              employeeId: interviewPanelMembers.employeeId,
              assignmentId: interviewPanelMembers.id,
            })
            .from(interviewPanelMembers)
            .where(eq(interviewPanelMembers.interviewId, id));
          await enqueuePanelAssignmentEmails(tx, { interviewId: id, assignments });
          // Freeze adopted IDs only; bank wording remains live.
          const [applicantRow] = await tx
            .select({ roleId: rars.roleId, orgUnitId: rars.orgUnitId })
            .from(rarApplicants)
            .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
            .where(eq(rarApplicants.id, rarApplicantId));
          const [bankQuestions, roleLinks] = await Promise.all([
            tx
              .select({
                id: interviewQuestions.id,
                appliesToAllRoles: interviewQuestions.appliesToAllRoles,
                active: interviewQuestions.active,
              })
              .from(interviewQuestions)
              .where(
                and(
                  eq(interviewQuestions.interviewTypeId, type?.id ?? 0),
                  eq(interviewQuestions.orgUnitId, applicantRow!.orgUnitId)
                )
              ),
            tx.select().from(interviewQuestionRoles),
          ]);
          const adoptedIds = selectApplicableQuestionIds(
            bankQuestions,
            roleLinks,
            applicantRow?.roleId ?? 0
          );
          if (adoptedIds.length > 0) {
            await tx
              .insert(interviewQuestionSnapshot)
              .values(adoptedIds.map((questionId) => ({ interviewId: id, questionId })));
          }
          await tx.insert(auditEvents).values({
            entityType: "interview",
            entityId: id,
            action: "scheduled",
            changedBy: username,
            changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
            details: { rarApplicantId, interviewType, ...input },
          });
          return interviewWithPanel(id, tx);
        },
        { isolationLevel: "read committed" }
      );
      return id;
    },
    async update(rarApplicantId, interviewType, input, username) {
      const id = await operationalTransaction(
        db,
        username,
        "manage:interviews",
        async (tx) => {
          if (!(await lockBookingResources(tx, rarApplicantId, input))) return undefined;
          const [existing] = await tx
            .select({
              id: interviews.id,
              durationMinutes: interviewTypes.durationMinutes,
            })
            .from(interviews)
            .innerJoin(interviewTypes, eq(interviews.interviewTypeId, interviewTypes.id))
            .where(
              and(
                eq(interviews.rarApplicantId, rarApplicantId),
                eq(interviewTypes.name, interviewType),
                operationalInterviewPredicate()
              )
            )
            .for("update");
          if (!existing) return undefined;
          const [published] = await tx
            .select({ n: count() })
            .from(interviewPanelMembers)
            .where(
              and(
                eq(interviewPanelMembers.interviewId, existing.id),
                eq(interviewPanelMembers.published, true)
              )
            );
          if (published.n > 0) return undefined;
          await assertReviewNotOpened(tx, existing.id);
          const [decision] = await tx
            .select({ id: interviewReviewDecisions.id })
            .from(interviewReviewDecisions)
            .where(eq(interviewReviewDecisions.interviewId, existing.id));
          if (decision)
            throw new CapabilityError(
              409,
              "interview_review_decided",
              "This interview is locked because a review decision has been recorded."
            );
          const conflicts = await findBookingConflicts(tx, {
            applicantId: rarApplicantId,
            start: new Date(input.scheduledAt),
            durationMinutes: existing.durationMinutes,
            panelMemberIds: input.panelMemberIds,
            roomId: input.roomId,
            ignoreInterviewId: existing.id,
          });
          if (conflicts.applicantBooked || conflicts.panel.length > 0 || conflicts.room)
            throw new InterviewBookingError("booking_conflict", conflicts);
          await tx
            .update(interviews)
            .set({
              scheduledAt: new Date(input.scheduledAt),
              durationMinutes: existing.durationMinutes,
              calendarRevision: sql`${interviews.calendarRevision} + 1`,
              roomId: input.roomId,
            })
            .where(eq(interviews.id, existing.id));
          const previousMembers = await tx
            .select({ id: interviewPanelMembers.id, employeeId: interviewPanelMembers.employeeId })
            .from(interviewPanelMembers)
            .where(eq(interviewPanelMembers.interviewId, existing.id));
          const requested = new Set(input.panelMemberIds);
          const previousEmployees = new Set(previousMembers.map((row) => row.employeeId));
          const removedIds = previousMembers
            .filter((row) => !requested.has(row.employeeId))
            .map((row) => row.id);
          const addedEmployeeIds = [...requested].filter(
            (employeeId) => !previousEmployees.has(employeeId)
          );
          if (removedIds.length) {
            await tx
              .delete(interviewQuestionAnswers)
              .where(inArray(interviewQuestionAnswers.panelMemberId, removedIds));
            await tx
              .delete(interviewPanelMembers)
              .where(inArray(interviewPanelMembers.id, removedIds));
          }
          if (addedEmployeeIds.length) {
            await tx
              .insert(interviewPanelMembers)
              .values(
                addedEmployeeIds.map((employeeId) => ({ interviewId: existing.id, employeeId }))
              );
            const assignments = await tx
              .select({
                employeeId: interviewPanelMembers.employeeId,
                assignmentId: interviewPanelMembers.id,
              })
              .from(interviewPanelMembers)
              .where(
                and(
                  eq(interviewPanelMembers.interviewId, existing.id),
                  inArray(interviewPanelMembers.employeeId, addedEmployeeIds)
                )
              );
            await enqueuePanelAssignmentEmails(tx, { interviewId: existing.id, assignments });
          }
          await tx.insert(auditEvents).values({
            entityType: "interview",
            entityId: existing.id,
            action: "updated",
            changedBy: username,
            changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
            details: { rarApplicantId, interviewType, ...input },
          });
          return interviewWithPanel(existing.id, tx);
        },
        { isolationLevel: "read committed" }
      );
      return id;
    },
    async countByApplicant(applicantId) {
      const [row] = await db
        .select({ n: count() })
        .from(interviews)
        .where(
          and(
            eq(interviews.rarApplicantId, applicantId),
            operationalApplicationPredicate(interviews.rarApplicantId)
          )
        );
      return row?.n ?? 0;
    },
    async cancel(rarApplicantId, interviewType, username) {
      return operationalTransaction(
        db,
        username,
        "manage:interviews",
        async (tx) => {
          const [interview] = await tx
            .select({ id: interviews.id })
            .from(interviews)
            .innerJoin(interviewTypes, eq(interviews.interviewTypeId, interviewTypes.id))
            .where(
              and(
                eq(interviews.rarApplicantId, rarApplicantId),
                eq(interviewTypes.name, interviewType),
                operationalInterviewPredicate()
              )
            )
            .for("update");
          if (!interview) return "not_found";

          // Recheck publication under the lifecycle guard before destroying drafts.
          const [published] = await tx
            .select({ n: count() })
            .from(interviewPanelMembers)
            .where(
              and(
                eq(interviewPanelMembers.interviewId, interview.id),
                eq(interviewPanelMembers.published, true)
              )
            );
          if (published.n > 0) return "published";
          const [decision] = await tx
            .select({ id: interviewReviewDecisions.id })
            .from(interviewReviewDecisions)
            .where(eq(interviewReviewDecisions.interviewId, interview.id));
          if (decision) return "decided";
          await assertReviewNotOpened(tx, interview.id);

          const memberIds = (
            await tx
              .select({ id: interviewPanelMembers.id })
              .from(interviewPanelMembers)
              .where(eq(interviewPanelMembers.interviewId, interview.id))
          ).map((member) => member.id);

          if (memberIds.length > 0) {
            await tx
              .delete(interviewQuestionAnswers)
              .where(inArray(interviewQuestionAnswers.panelMemberId, memberIds));
          }
          await tx
            .delete(interviewPanelMembers)
            .where(eq(interviewPanelMembers.interviewId, interview.id));
          await tx
            .delete(interviewQuestionSnapshot)
            .where(eq(interviewQuestionSnapshot.interviewId, interview.id));
          await tx
            .delete(interviewReviewDecisions)
            .where(eq(interviewReviewDecisions.interviewId, interview.id));
          await tx
            .delete(interviewChatMessages)
            .where(eq(interviewChatMessages.interviewId, interview.id));
          await tx.delete(interviews).where(eq(interviews.id, interview.id));
          await tx.insert(auditEvents).values({
            entityType: "interview",
            entityId: interview.id,
            action: "cancelled",
            changedBy: username,
            changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
            details: { rarApplicantId, interviewType },
          });
          return "cancelled";
        },
        { isolationLevel: "read committed" }
      );
    },
    async interviewTypes() {
      const [typeRows, requirementRows] = await Promise.all([
        db
          .select({
            id: interviewTypes.id,
            name: interviewTypes.name,
            durationMinutes: interviewTypes.durationMinutes,
          })
          .from(interviewTypes)
          .orderBy(asc(interviewTypes.name)),
        db
          .select({
            id: interviewPanelRequirements.id,
            interviewTypeId: interviewPanelRequirements.interviewTypeId,
            roleId: interviewPanelRequirements.roleId,
            roleName: roles.name,
            minCount: interviewPanelRequirements.minCount,
          })
          .from(interviewPanelRequirements)
          .leftJoin(roles, eq(roles.id, interviewPanelRequirements.roleId))
          .orderBy(asc(interviewPanelRequirements.roleId)),
      ]);
      return typeRows.map((type) => ({
        ...type,
        panelRequirements: requirementRows
          .filter((requirement) => requirement.interviewTypeId === type.id)
          .map(({ id, roleId, roleName, minCount }) => ({ id, roleId, roleName, minCount })),
      }));
    },
    async panelEligibility({ applicantId, panelMemberIds }) {
      const [candidate] = await db
        .select({ employeeId: applicantProfiles.employeeId })
        .from(rarApplicants)
        .innerJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
        .where(and(eq(rarApplicants.id, applicantId), operationalApplicationPredicate()));
      if (!candidate) throw new CapabilityError(404, "not_found", "Applicant not found.");
      const candidateEmployeeId = candidate.employeeId ?? null;
      const employeeRows =
        panelMemberIds.length > 0
          ? await db
              .select({ id: employees.id })
              .from(employees)
              .where(and(inArray(employees.id, panelMemberIds), eligiblePanelEmployeePredicate()))
          : [];
      const existingIds = new Set(employeeRows.map(({ id }) => id));
      return {
        missing: panelMemberIds.filter((id) => !existingIds.has(id)),
        candidate:
          candidateEmployeeId !== null && panelMemberIds.includes(candidateEmployeeId)
            ? [candidateEmployeeId]
            : [],
        applicants: [],
      };
    },
    async findConflicts(input) {
      return findBookingConflicts(db, input);
    },
    async listByPanelMember(employeeId) {
      if (currentOperationalScope()?.actorEmployeeId !== employeeId) return [];
      return describeInterviews(
        and(
          operationalPanelIdentityPredicate(interviews.id, employeeId),
          sql`exists (select 1 from interview_panel_members osp where osp."interviewId" = ${interviews.id} and osp."employeeId" = ${employeeId})`
        )
      );
    },
    async listAll() {
      return describeInterviews();
    },
    async listQuestionsForInterview(interviewId, panelMemberId) {
      const [interview] = await db
        .select()
        .from(interviews)
        .where(
          and(eq(interviews.id, interviewId), operationalInterviewPredicate(interviews.id, true))
        );
      if (!interview) return [];
      const [ownMember] = await db
        .select({ id: interviewPanelMembers.id })
        .from(interviewPanelMembers)
        .where(
          and(
            eq(interviewPanelMembers.id, panelMemberId),
            eq(interviewPanelMembers.interviewId, interviewId),
            eq(interviewPanelMembers.employeeId, currentOperationalScope()?.actorEmployeeId ?? 0),
            operationalPanelIdentityPredicate(interviewPanelMembers.interviewId)
          )
        );
      if (!ownMember) return [];
      const [rare] = await db
        .select()
        .from(rarApplicants)
        .where(eq(rarApplicants.id, interview.rarApplicantId));
      if (!rare) return [];
      const [rareRow] = await db.select().from(rars).where(eq(rars.id, rare.rarId));
      if (!rareRow) return [];
      // Use adopted membership, never re-derive it from the current bank.
      const applicable = await interviewQuestionsFor(interviewId, db);
      const linkRows = applicable.length
        ? await db
            .select()
            .from(interviewQuestionRoles)
            .where(
              inArray(
                interviewQuestionRoles.questionId,
                applicable.map((question) => question.id)
              )
            )
        : [];
      const [noteRows, roleRows] = await Promise.all([
        db
          .select()
          .from(interviewQuestionAnswers)
          .where(eq(interviewQuestionAnswers.panelMemberId, panelMemberId)),
        db
          .select({ id: roles.id, name: roles.name })
          .from(roles)
          .where(inArray(roles.id, [...new Set(linkRows.map((r) => r.roleId))])),
      ]);
      const rolesById = new Map(roleRows.map((r) => [r.id, r.name]));
      const linksByQuestion = new Map<number, { roleIds: number[]; roleNames: string[] }>();
      for (const link of linkRows) {
        const entry = linksByQuestion.get(link.questionId) ?? { roleIds: [], roleNames: [] };
        entry.roleIds.push(link.roleId);
        const name = rolesById.get(link.roleId);
        if (name) entry.roleNames.push(name);
        linksByQuestion.set(link.questionId, entry);
      }
      const noteByQuestion = new Map(
        noteRows.map((n) => [
          n.questionId,
          { notes: n.notes, rating: n.rating, skipped: n.skipped },
        ])
      );
      const typeName = await interviewTypeNameFor(interview.interviewTypeId);
      return applicable.map((q) => {
        const answer = noteByQuestion.get(q.id);
        return {
          id: q.id,
          question: q.question,
          interviewType: typeName,
          expectedAnswer: q.expectedAnswer,
          appliesToAllRoles: q.appliesToAllRoles,
          weight: q.weight,
          roleIds: linksByQuestion.get(q.id)?.roleIds ?? [],
          roleNames: linksByQuestion.get(q.id)?.roleNames ?? [],
          sortOrder: q.sortOrder,
          active: q.active,
          note: answer?.notes ?? null,
          rating: answer?.rating ?? null,
          skipped: answer?.skipped ?? false,
        };
      });
    },
    async upsertQuestionAnswer(panelMemberId, questionId, input, username) {
      return operationalTransaction(
        db,
        username ?? "",
        "view:capability",
        async (tx) => {
          const [member] = await tx
            .select({ interviewId: interviewPanelMembers.interviewId })
            .from(interviewPanelMembers)
            .innerJoin(interviews, eq(interviews.id, interviewPanelMembers.interviewId))
            .where(
              and(
                eq(interviewPanelMembers.id, panelMemberId),
                eq(
                  interviewPanelMembers.employeeId,
                  currentOperationalScope()?.actorEmployeeId ?? 0
                )
              )
            );
          if (!member) return "not_found";
          if (!(await lockInterview(tx, member.interviewId))) return "not_found";
          const state = await noteWriteState(
            tx,
            member.interviewId,
            currentOperationalScope()?.actorEmployeeId ?? 0,
            panelMemberId
          );
          if (state !== "open") return state;
          const [question] = await tx
            .select({ id: interviewQuestionSnapshot.id })
            .from(interviewQuestionSnapshot)
            .innerJoin(
              interviewQuestions,
              eq(interviewQuestions.id, interviewQuestionSnapshot.questionId)
            )
            .where(
              and(
                eq(interviewQuestionSnapshot.interviewId, member.interviewId),
                eq(interviewQuestionSnapshot.questionId, questionId)
              )
            );
          if (!question) return "question_not_in_interview";
          const answer = {
            notes: input.notes,
            rating: input.skipped ? null : input.rating,
            skipped: input.skipped,
          };
          await tx
            .insert(interviewQuestionAnswers)
            .values({ panelMemberId, questionId, ...answer })
            .onConflictDoUpdate({
              target: [interviewQuestionAnswers.panelMemberId, interviewQuestionAnswers.questionId],
              set: answer,
            });
          return "saved";
        },
        { isolationLevel: "read committed" }
      );
    },
    async isNotesPublished(interviewId, employeeId) {
      const [row] = await db
        .select({ n: count() })
        .from(interviewPanelMembers)
        .where(
          and(
            eq(interviewPanelMembers.interviewId, interviewId),
            eq(interviewPanelMembers.employeeId, employeeId),
            eq(interviewPanelMembers.employeeId, currentOperationalScope()?.actorEmployeeId ?? 0),
            eq(interviewPanelMembers.published, true)
          )
        );
      return (row?.n ?? 0) > 0;
    },
    async panelMemberIdFor(interviewId, employeeId) {
      const [row] = await db
        .select({ id: interviewPanelMembers.id })
        .from(interviewPanelMembers)
        .where(
          and(
            eq(interviewPanelMembers.interviewId, interviewId),
            eq(interviewPanelMembers.employeeId, employeeId),
            eq(interviewPanelMembers.employeeId, currentOperationalScope()?.actorEmployeeId ?? 0),
            operationalPanelIdentityPredicate(interviewPanelMembers.interviewId)
          )
        );
      return row?.id;
    },
    async hasPublishedNotes(interviewId) {
      const [row] = await db
        .select({ n: count() })
        .from(interviewPanelMembers)
        .where(
          and(
            eq(interviewPanelMembers.interviewId, interviewId),
            operationalInterviewPredicate(interviewPanelMembers.interviewId, true),
            eq(interviewPanelMembers.published, true)
          )
        );
      return (row?.n ?? 0) > 0;
    },
    async publishNotes(interviewId, employeeId, summary, username) {
      return operationalTransaction(
        db,
        username ?? "",
        "view:capability",
        async (tx) => {
          if (currentOperationalScope()?.actorEmployeeId !== employeeId) return false;
          if (!(await lockInterview(tx, interviewId))) return false;
          if ((await noteWriteState(tx, interviewId, employeeId)) !== "open") return false;
          const result = await tx
            .update(interviewPanelMembers)
            .set({ finalSummary: summary, published: true })
            .where(
              and(
                eq(interviewPanelMembers.interviewId, interviewId),
                eq(interviewPanelMembers.employeeId, employeeId),
                eq(interviewPanelMembers.published, false),
                operationalPanelIdentityPredicate(interviewPanelMembers.interviewId)
              )
            )
            .returning({ id: interviewPanelMembers.id });
          return result.length > 0;
        },
        { isolationLevel: "read committed" }
      );
    },
    async updateFinalSummary(interviewId, employeeId, summary, username) {
      return operationalTransaction(
        db,
        username ?? "",
        "view:capability",
        async (tx) => {
          if (currentOperationalScope()?.actorEmployeeId !== employeeId) return false;
          if (!(await lockInterview(tx, interviewId))) return false;
          if ((await noteWriteState(tx, interviewId, employeeId)) !== "open") return false;
          const result = await tx
            .update(interviewPanelMembers)
            .set({ finalSummary: summary })
            .where(
              and(
                eq(interviewPanelMembers.interviewId, interviewId),
                eq(interviewPanelMembers.employeeId, employeeId),
                eq(interviewPanelMembers.published, false),
                operationalPanelIdentityPredicate(interviewPanelMembers.interviewId)
              )
            )
            .returning({ id: interviewPanelMembers.id });
          return result.length > 0;
        },
        { isolationLevel: "read committed" }
      );
    },
  };
}
