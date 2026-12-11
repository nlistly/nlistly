import {
  currentOperationalScope,
  operationalApplicationPredicate,
  operationalProfilePredicate,
  operationalRarPredicate,
  operationalTransaction,
  withOperationalAction,
} from "../scope/operationalScope.js";
import { and, asc, count, desc, eq, inArray } from "drizzle-orm";
import type {
  Applicant,
  ApplicantHistoryEvent,
  ApplicantInput,
  ApplicantUpdateInput,
  ApplicantWithScores,
  RoundScoreBreakdown,
  WorkflowOptions,
  WorkflowStateSection,
} from "@nlistly/shared";
import {
  auditEvents,
  applicantNotes,
  offerEvents,
  offerReads,
  applicantProfiles,
  interviewPanelMembers,
  interviewQuestionAnswers,
  interviewQuestions,
  interviewQuestionSnapshot,
  interviewTypes,
  interviews,
  rarApplicants,
  rars,
  workflowStates,
} from "../schema.js";
import { db as productionDb } from "../index.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import {
  canSelectForOffer,
  OFFER_STATE,
  HIRED_STATE,
  REJECTED_OFFER_STATE,
  type SecurityRole,
} from "@nlistly/shared";
import { employees } from "../schema.js";

type Database = typeof productionDb;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Safe application identity failures for the HTTP layer, not driver errors. */
export class ApplicantIdentityError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409,
    message: string
  ) {
    super(message);
    this.name = "ApplicantIdentityError";
  }
}

const defaultWorkflowStates = [
  { name: "New", sortOrder: 1, section: "entry" },
  { name: "Screened", sortOrder: 2, section: "active" },
  { name: "Technical interview", sortOrder: 3, section: "active" },
  { name: "Soft-skills interview", sortOrder: 4, section: "active" },
  { name: "Final assessment", sortOrder: 5, section: "active" },
  { name: "Offer", sortOrder: 6, section: "active" },
  { name: "Hired", sortOrder: 7, section: "active" },
  { name: "Rejected - Screened", sortOrder: 9, section: "rejected" },
  { name: "Rejected - Technical interview", sortOrder: 10, section: "rejected" },
  { name: "Rejected - Soft-skills interview", sortOrder: 11, section: "rejected" },
  { name: "Rejected - Final assessment", sortOrder: 12, section: "rejected" },
  { name: "Rejected - Offer", sortOrder: 13, section: "rejected" },
];

export type ApplicantStore = {
  list: () => Promise<unknown[]>;
  listByRar: (rarId: number) => Promise<unknown[]>;
  countByRar: (rarId: number) => Promise<number>;
  workflowOptions: () => Promise<WorkflowOptions>;
  create: (rarId: number, input: ApplicantInput, username: string) => Promise<unknown>;
  update: (
    id: number,
    input: ApplicantUpdateInput,
    username: string
  ) => Promise<unknown | undefined>;
  remove: (id: number, username: string) => Promise<boolean>;
  changeWorkflowState: (
    id: number,
    workflowStateId: number,
    username: string
  ) => Promise<unknown | undefined>;
  changeWorkflowStateBulk: (
    rarId: number,
    applicantIds: number[],
    workflowStateId: number,
    username: string
  ) => Promise<{ changed: number[]; notOnRar: number[] } | undefined>;
  get: (id: number) => Promise<unknown | undefined>;
  history: (id: number) => Promise<ApplicantHistoryEvent[]>;
  finalAssessment: (rarId: number) => Promise<ApplicantWithScores[]>;
};

export type RoundScoreAnswer = {
  applicantId: number;
  interviewType: string | null;
  questionId: number;
  question: string;
  weight: number;
  sortOrder: number;
  rating: number | null;
  skipped: boolean;
};

type GatedRound = "technical" | "soft-skills";

const isGatedRound = (value: string | null): value is GatedRound =>
  value === "technical" || value === "soft-skills";

export type RoundPanelSizes = Map<string, number>;

export const roundPanelKey = (applicantId: number, round: GatedRound) => `${applicantId}:${round}`;

type ApplicantRounds = {
  technical: RoundScoreBreakdown | null;
  "soft-skills": RoundScoreBreakdown | null;
};

const mean = (values: number[]) =>
  values.length === 0 ? null : values.reduce((total, value) => total + value, 0) / values.length;

/**
 * Average non-skipped ratings, preserving null for no ratings and 0 for a rated zero.
 * Panel sizes are separate: members who rated nothing leave no answer row.
 */
export function buildRoundBreakdowns(
  rows: RoundScoreAnswer[],
  panelSizes: RoundPanelSizes = new Map()
): Map<number, ApplicantRounds> {
  type QuestionAccumulator = {
    questionId: number;
    question: string;
    weight: number;
    sortOrder: number;
    ratings: number[];
    skipped: number;
  };
  const perQuestion = new Map<number, Map<GatedRound, Map<number, QuestionAccumulator>>>();

  for (const row of rows) {
    if (!isGatedRound(row.interviewType)) continue;
    const rounds = perQuestion.get(row.applicantId) ?? new Map();
    const questions = rounds.get(row.interviewType) ?? new Map();
    const entry = questions.get(row.questionId) ?? {
      questionId: row.questionId,
      question: row.question,
      weight: row.weight,
      sortOrder: row.sortOrder,
      ratings: [],
      skipped: 0,
    };
    if (row.skipped) entry.skipped += 1;
    else if (row.rating != null) entry.ratings.push(row.rating);
    questions.set(row.questionId, entry);
    rounds.set(row.interviewType, questions);
    perQuestion.set(row.applicantId, rounds);
  }

  const breakdowns = new Map<number, ApplicantRounds>();
  for (const [applicantId, rounds] of perQuestion) {
    const build = (round: GatedRound): RoundScoreBreakdown | null => {
      const questions = rounds.get(round);
      if (!questions) return null;
      const ordered = [...questions.values()].sort((a, b) => a.sortOrder - b.sortOrder);
      const allRatings = ordered.flatMap((q) => q.ratings);
      return {
        average: mean(allRatings),
        ratedCount: allRatings.length,
        skippedCount: ordered.reduce((total, q) => total + q.skipped, 0),
        panelSize: panelSizes.get(roundPanelKey(applicantId, round)) ?? 0,
        questions: ordered.map((q) => ({
          questionId: q.questionId,
          question: q.question,
          weight: q.weight,
          average: mean(q.ratings),
          ratedCount: q.ratings.length,
          skippedCount: q.skipped,
        })),
      };
    };
    breakdowns.set(applicantId, {
      technical: build("technical"),
      "soft-skills": build("soft-skills"),
    });
  }
  return breakdowns;
}

async function changeOneWorkflowState(
  db: Transaction,
  id: number,
  workflowStateId: number,
  username: string
) {
  const [identity] = await db
    .select({ rarId: rarApplicants.rarId })
    .from(rarApplicants)
    .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()));
  if (!identity) return undefined;
  const [rar] = await db
    .select({ quantity: rars.quantity })
    .from(rars)
    .where(and(eq(rars.id, identity.rarId), operationalRarPredicate()))
    .for("update");
  if (!rar) return undefined;
  const [existing] = await db
    .select()
    .from(rarApplicants)
    .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()))
    .for("update");
  if (!existing) return undefined;
  // The route's options snapshot is not authority: retain the actual target
  // lookup until this transaction commits, before changing any application.
  const [afterState] = await db
    .select({ name: workflowStates.name })
    .from(workflowStates)
    .where(eq(workflowStates.id, workflowStateId))
    .for("share");
  if (!afterState)
    throw new CapabilityError(
      400,
      "workflow_state_not_found",
      "Select an existing workflow state."
    );
  const [beforeState] = await db
    .select({ name: workflowStates.name })
    .from(workflowStates)
    .where(eq(workflowStates.id, existing.workflowStateId));
  if ([HIRED_STATE, REJECTED_OFFER_STATE].includes(afterState.name)) {
    throw new CapabilityError(
      409,
      "offer_outcome_required",
      "Record the candidate response through offer management so its history and notifications are retained."
    );
  }
  if (afterState.name === OFFER_STATE && beforeState?.name !== OFFER_STATE) {
    const [actor] = await db
      .select({ role: employees.securityRole })
      .from(employees)
      .where(eq(employees.id, currentOperationalScope()!.actorEmployeeId));
    const [eligible] = await withOperationalAction("manage:review-decisions", () =>
      db
        .select({ id: rarApplicants.id })
        .from(rarApplicants)
        .where(and(eq(rarApplicants.id, existing.id), operationalApplicationPredicate()))
    );
    if (!eligible || !canSelectForOffer(actor?.role as SecurityRole | null))
      throw new CapabilityError(
        403,
        "offer_selection_denied",
        "Only managers can select candidates for offer."
      );
    if (beforeState?.name !== HIRED_STATE) {
      const [used] = await db
        .select({ n: count() })
        .from(rarApplicants)
        .innerJoin(workflowStates, eq(rarApplicants.workflowStateId, workflowStates.id))
        .where(
          and(
            eq(rarApplicants.rarId, identity.rarId),
            inArray(workflowStates.name, [OFFER_STATE, HIRED_STATE])
          )
        );
      if ((used?.n ?? 0) >= rar.quantity)
        throw new CapabilityError(
          409,
          "offer_capacity",
          "All positions are occupied by offers or hired candidates."
        );
    }
  }
  await db
    .update(rarApplicants)
    .set({ workflowStateId })
    .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()));

  await db.insert(auditEvents).values({
    entityType: "rar_applicant",
    entityId: id,
    action: "workflow_state_changed",
    changedBy: username,
    changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
    details: {
      before: { workflowState: beforeState?.name ?? existing.workflowStateId },
      after: { workflowState: afterState.name },
    },
  });
  const [updated] = await db
    .select()
    .from(rarApplicants)
    .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()));
  return updated;
}

export function createApplicantStore(db: Database = productionDb): ApplicantStore {
  return {
    async list() {
      return db
        .select({
          id: rarApplicants.id,
          rarId: rarApplicants.rarId,
          applicantProfileId: rarApplicants.applicantProfileId,
          workflowStateId: rarApplicants.workflowStateId,
          firstName: applicantProfiles.firstName,
          lastName: applicantProfiles.lastName,
          currentOrganisation: rarApplicants.currentOrganisation,
          currentRole: rarApplicants.currentRole,
          education: rarApplicants.education,
          defenceClearance: rarApplicants.defenceClearance,
          clearanceHeld: rarApplicants.clearanceHeld,
          itarEligible: rarApplicants.itarEligible,
          defenceExperience: rarApplicants.defenceExperience,
          suitability: rarApplicants.suitability,
          workflowStateName: workflowStates.name,
          rarReq: rars.req,
          rarLink: rars.link,
        })
        .from(rarApplicants)
        .innerJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
        .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
        .innerJoin(workflowStates, eq(rarApplicants.workflowStateId, workflowStates.id))
        .where(operationalApplicationPredicate())
        .orderBy(desc(rarApplicants.id));
    },
    async listByRar(rarId) {
      return db
        .select({
          id: rarApplicants.id,
          rarId: rarApplicants.rarId,
          applicantProfileId: rarApplicants.applicantProfileId,
          workflowStateId: rarApplicants.workflowStateId,
          firstName: applicantProfiles.firstName,
          lastName: applicantProfiles.lastName,
          currentOrganisation: rarApplicants.currentOrganisation,
          currentRole: rarApplicants.currentRole,
          education: rarApplicants.education,
          defenceClearance: rarApplicants.defenceClearance,
          clearanceHeld: rarApplicants.clearanceHeld,
          itarEligible: rarApplicants.itarEligible,
          defenceExperience: rarApplicants.defenceExperience,
          suitability: rarApplicants.suitability,
          workflowStateName: workflowStates.name,
          rarReq: rars.req,
          rarLink: rars.link,
        })
        .from(rarApplicants)
        .leftJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
        .leftJoin(rars, eq(rarApplicants.rarId, rars.id))
        .leftJoin(workflowStates, eq(rarApplicants.workflowStateId, workflowStates.id))
        .where(and(eq(rarApplicants.rarId, rarId), operationalApplicationPredicate()))
        .orderBy(desc(rarApplicants.id));
    },
    async countByRar(rarId) {
      const result = await db
        .select({ n: count() })
        .from(rarApplicants)
        .where(and(eq(rarApplicants.rarId, rarId), operationalApplicationPredicate()));
      return result[0]?.n ?? 0;
    },
    async workflowOptions() {
      const states = await db
        .select({
          id: workflowStates.id,
          name: workflowStates.name,
          sortOrder: workflowStates.sortOrder,
          section: workflowStates.section,
        })
        .from(workflowStates)
        .orderBy(asc(workflowStates.sortOrder));
      return {
        states: states.map((state) => ({
          ...state,
          section: state.section as WorkflowStateSection,
        })),
      };
    },
    async create(rarId, input, username) {
      return operationalTransaction(db, username, "manage:applicants", async (transaction) => {
        const [owningRar] = await transaction
          .select({ id: rars.id, orgUnitId: rars.orgUnitId })
          .from(rars)
          .where(and(eq(rars.id, rarId), operationalRarPredicate()))
          .for("update");
        if (!owningRar) throw new CapabilityError(404, "not_found", "RAR not found");
        let applicantProfileId: number;
        if (input.applicantProfileId !== undefined) {
          if (!Number.isSafeInteger(input.applicantProfileId) || input.applicantProfileId < 1)
            throw new ApplicantIdentityError(400, "Invalid applicant ID.");
          const [candidate] = await transaction
            .select({ id: applicantProfiles.id })
            .from(applicantProfiles)
            .where(
              and(eq(applicantProfiles.id, input.applicantProfileId), operationalProfilePredicate())
            )
            .for("update");
          if (!candidate) throw new ApplicantIdentityError(404, "Applicant not found.");
          const [existing] = await transaction
            .select({ id: rarApplicants.id })
            .from(rarApplicants)
            .where(
              and(
                eq(rarApplicants.applicantProfileId, candidate.id),
                eq(rarApplicants.rarId, rarId)
              )
            )
            .limit(1);
          if (existing)
            throw new ApplicantIdentityError(
              409,
              "This applicant already has an application on this RAR."
            );
          applicantProfileId = candidate.id;
        } else {
          const [result] = await transaction
            .insert(applicantProfiles)
            .values({ firstName: input.firstName, lastName: input.lastName, employeeId: null })
            .returning({ id: applicantProfiles.id });
          applicantProfileId = result.id;
          await transaction.insert(auditEvents).values({
            entityType: "applicant",
            entityId: applicantProfileId,
            action: "created",
            changedBy: username,
            changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
            details: { firstName: input.firstName, lastName: input.lastName },
          });
        }
        let [initialWorkflowState] = await transaction
          .select({ id: workflowStates.id, name: workflowStates.name })
          .from(workflowStates)
          .orderBy(asc(workflowStates.sortOrder))
          .limit(1);
        if (!initialWorkflowState) {
          await transaction.insert(workflowStates).values(defaultWorkflowStates);
          [initialWorkflowState] = await transaction
            .select({ id: workflowStates.id, name: workflowStates.name })
            .from(workflowStates)
            .where(eq(workflowStates.name, "New"));
        }
        const workflowStateId = initialWorkflowState.id;
        const [result] = await transaction
          .insert(rarApplicants)
          .values({
            rarId,
            applicantProfileId,
            workflowStateId,
            currentOrganisation: input.currentOrganisation,
            currentRole: input.currentRole,
            education: input.education,
            defenceClearance: input.defenceClearance,
            clearanceHeld: input.clearanceHeld,
            itarEligible: input.itarEligible,
            defenceExperience: input.defenceExperience,
            suitability: input.suitability,
          })
          .returning({ id: rarApplicants.id });
        const id = result.id;
        const [applicant] = await transaction
          .select()
          .from(rarApplicants)
          .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()));
        await transaction.insert(auditEvents).values({
          entityType: "rar_applicant",
          entityId: id,
          action: "created",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
          details: { ...input, applicantProfileId, workflowState: initialWorkflowState.name },
        });
        return applicant;
      });
    },
    async update(id, input, username) {
      return operationalTransaction(db, username, "manage:applicants", async (transaction) => {
        const [existing] = await transaction
          .select()
          .from(rarApplicants)
          .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()));
        if (!existing) return undefined;
        const [existingApplicant] = await transaction
          .select({ firstName: applicantProfiles.firstName, lastName: applicantProfiles.lastName })
          .from(applicantProfiles)
          .where(eq(applicantProfiles.id, existing.applicantProfileId))
          .for("update");
        if (
          existingApplicant?.firstName !== input.firstName ||
          existingApplicant?.lastName !== input.lastName
        ) {
          const [editable] = await transaction
            .select({ id: applicantProfiles.id })
            .from(applicantProfiles)
            .where(
              and(
                eq(applicantProfiles.id, existing.applicantProfileId),
                operationalProfilePredicate(applicantProfiles.id, true)
              )
            );
          if (!editable)
            throw new CapabilityError(
              403,
              "shared_profile_write_denied",
              "Shared applicant details cannot be changed outside your scope"
            );
          await transaction
            .update(applicantProfiles)
            .set({ firstName: input.firstName, lastName: input.lastName })
            .where(eq(applicantProfiles.id, existing.applicantProfileId));
        }
        const applicantUpdate = {
          currentOrganisation: input.currentOrganisation,
          currentRole: input.currentRole,
          education: input.education,
          defenceClearance: input.defenceClearance,
          clearanceHeld: input.clearanceHeld,
          itarEligible: input.itarEligible,
          defenceExperience: input.defenceExperience,
          suitability: input.suitability,
        };
        await transaction
          .update(rarApplicants)
          .set(applicantUpdate)
          .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()));
        await transaction.insert(auditEvents).values({
          entityType: "rar_applicant",
          entityId: id,
          action: "updated",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
          details: {
            before: {
              currentOrganisation: existing.currentOrganisation,
              currentRole: existing.currentRole,
              education: existing.education,
              defenceClearance: existing.defenceClearance,
              clearanceHeld: existing.clearanceHeld,
              itarEligible: existing.itarEligible,
              defenceExperience: existing.defenceExperience,
              suitability: existing.suitability,
              firstName: existingApplicant?.firstName,
              lastName: existingApplicant?.lastName,
            },
            after: { ...applicantUpdate, firstName: input.firstName, lastName: input.lastName },
          },
        });
        const [updated] = await transaction
          .select()
          .from(rarApplicants)
          .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()));
        return updated;
      });
    },
    async remove(id, username) {
      return operationalTransaction(db, username, "manage:applicants", async (db) => {
        const [existing] = await db
          .select()
          .from(rarApplicants)
          .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()))
          .for("update");
        if (!existing) return false;
        const [interview] = await db
          .select({ id: interviews.id })
          .from(interviews)
          .where(eq(interviews.rarApplicantId, id))
          .limit(1)
          .for("update");
        if (interview)
          throw new CapabilityError(
            409,
            "application_has_interviews",
            "This application has interviews and cannot be deleted."
          );
        const [existingState] = await db
          .select({ name: workflowStates.name, section: workflowStates.section })
          .from(workflowStates)
          .where(eq(workflowStates.id, existing.workflowStateId))
          .for("share");
        if (!existingState || existingState.section !== "entry") {
          throw new CapabilityError(
            409,
            "application_not_in_entry",
            "An applicant can only be deleted while they are in the New state."
          );
        }
        const [offerHistory] = await db
          .select({ id: offerEvents.id })
          .from(offerEvents)
          .where(eq(offerEvents.rarApplicantId, id))
          .limit(1);
        if (offerHistory)
          throw new CapabilityError(
            409,
            "application_has_offer_history",
            "This application has retained offer history and cannot be deleted."
          );
        // Application-owned notes are removed atomically with an unused application.
        await db.delete(applicantNotes).where(eq(applicantNotes.rarApplicantId, id));
        await db
          .delete(rarApplicants)
          .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()));
        await db.insert(auditEvents).values({
          entityType: "rar_applicant",
          entityId: id,
          action: "deleted",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
          details: {
            currentOrganisation: existing.currentOrganisation,
            currentRole: existing.currentRole,
            education: existing.education,
            defenceClearance: existing.defenceClearance,
            clearanceHeld: existing.clearanceHeld,
            itarEligible: existing.itarEligible,
            defenceExperience: existing.defenceExperience,
            suitability: existing.suitability,
            workflowState: existingState?.name ?? existing.workflowStateId,
          },
        });
        return true;
      });
    },
    async changeWorkflowState(id, workflowStateId, username) {
      return operationalTransaction(
        db,
        username,
        "manage:applicants",
        (transaction) => changeOneWorkflowState(transaction, id, workflowStateId, username),
        { isolationLevel: "read committed" }
      );
    },
    async changeWorkflowStateBulk(rarId, applicantIds, workflowStateId, username) {
      return operationalTransaction(
        db,
        username,
        "manage:applicants",
        async (transaction) => {
          const [rar] = await transaction
            .select({ id: rars.id })
            .from(rars)
            .where(and(eq(rars.id, rarId), operationalRarPredicate()))
            .for("update");
          if (!rar) return undefined;
          const ids = [...new Set(applicantIds)];
          const rows = ids.length
            ? await transaction
                .select()
                .from(rarApplicants)
                .where(
                  and(
                    inArray(rarApplicants.id, ids),
                    eq(rarApplicants.rarId, rarId),
                    operationalApplicationPredicate()
                  )
                )
                .orderBy(asc(rarApplicants.id))
                .for("update")
            : [];
          const members = new Set(rows.map((row) => row.id));
          const notOnRar = ids.filter((id) => !members.has(id));
          if (notOnRar.length) return { changed: [], notOnRar };

          // All membership is validated and locked before the first write.
          for (const id of ids)
            await changeOneWorkflowState(transaction, id, workflowStateId, username);
          return { changed: ids, notOnRar: [] };
        },
        { isolationLevel: "read committed" }
      );
    },
    async finalAssessment(rarId) {
      const applicants = (await this.listByRar(rarId)) as Applicant[];
      if (applicants.length === 0) return [];

      const answerRows = await db
        .select({
          applicantId: interviews.rarApplicantId,
          interviewType: interviewTypes.name,
          questionId: interviewQuestions.id,
          question: interviewQuestions.question,
          weight: interviewQuestions.weight,
          sortOrder: interviewQuestions.sortOrder,
          rating: interviewQuestionAnswers.rating,
          skipped: interviewQuestionAnswers.skipped,
        })
        .from(interviewQuestionAnswers)
        .innerJoin(
          interviewPanelMembers,
          eq(interviewQuestionAnswers.panelMemberId, interviewPanelMembers.id)
        )
        .innerJoin(interviews, eq(interviewPanelMembers.interviewId, interviews.id))
        .innerJoin(interviewTypes, eq(interviews.interviewTypeId, interviewTypes.id))
        .innerJoin(
          interviewQuestions,
          eq(interviewQuestionAnswers.questionId, interviewQuestions.id)
        )
        .innerJoin(
          interviewQuestionSnapshot,
          and(
            eq(interviewQuestionSnapshot.interviewId, interviews.id),
            eq(interviewQuestionSnapshot.questionId, interviewQuestions.id)
          )
        )
        .innerJoin(rarApplicants, eq(interviews.rarApplicantId, rarApplicants.id))
        .where(and(eq(rarApplicants.rarId, rarId), eq(interviewPanelMembers.published, true)));

      // Panel size per (applicant, round): a member who rated nothing leaves no
      // answer row, so the counts can't be derived from the answers alone.
      const panelRows = await db
        .select({
          applicantId: interviews.rarApplicantId,
          interviewType: interviewTypes.name,
          employeeId: interviewPanelMembers.employeeId,
        })
        .from(interviewPanelMembers)
        .innerJoin(interviews, eq(interviewPanelMembers.interviewId, interviews.id))
        .innerJoin(interviewTypes, eq(interviews.interviewTypeId, interviewTypes.id))
        .innerJoin(rarApplicants, eq(interviews.rarApplicantId, rarApplicants.id))
        .where(and(eq(rarApplicants.rarId, rarId), operationalApplicationPredicate()));
      const panelSizes: RoundPanelSizes = new Map();
      for (const row of panelRows) {
        if (!isGatedRound(row.interviewType)) continue;
        const key = roundPanelKey(row.applicantId, row.interviewType);
        panelSizes.set(key, (panelSizes.get(key) ?? 0) + 1);
      }

      const breakdowns = buildRoundBreakdowns(answerRows, panelSizes);
      const ids = applicants.map((applicant) => applicant.id);
      const events = await db
        .select({
          id: offerEvents.id,
          applicantId: offerEvents.rarApplicantId,
          kind: offerEvents.kind,
          employeeId: offerEvents.employeeId,
        })
        .from(offerEvents)
        .where(inArray(offerEvents.rarApplicantId, ids))
        .orderBy(asc(offerEvents.id));
      const actor = currentOperationalScope()?.actorEmployeeId ?? 0;
      const reads = await db
        .select({ applicantId: offerReads.rarApplicantId, cursor: offerReads.lastReadEventId })
        .from(offerReads)
        .where(and(inArray(offerReads.rarApplicantId, ids), eq(offerReads.employeeId, actor)));
      const cursors = new Map(reads.map((row) => [row.applicantId, row.cursor]));
      return applicants.map((applicant) => {
        const rounds = breakdowns.get(applicant.id);
        const technical = rounds?.technical ?? null;
        const softSkills = rounds?.["soft-skills"] ?? null;
        return {
          ...applicant,
          technicalAverage: technical?.average ?? null,
          softSkillsAverage: softSkills?.average ?? null,
          rounds: { technical, "soft-skills": softSkills },
          hasOfferHistory: events.some((event) => event.applicantId === applicant.id),
          unreadOfferUpdates: events.some(
            (event) =>
              event.applicantId === applicant.id &&
              event.employeeId !== actor &&
              event.id > (cursors.get(applicant.id) ?? 0)
          ),
          offerStatus:
            [...events]
              .reverse()
              .find((event) => event.applicantId === applicant.id && event.kind !== "message")
              ?.kind === "negotiating"
              ? ("negotiating" as const)
              : ("pending" as const),
        };
      });
    },
    async get(id) {
      const [applicant] = await db
        .select({
          id: rarApplicants.id,
          rarId: rarApplicants.rarId,
          applicantProfileId: rarApplicants.applicantProfileId,
          workflowStateId: rarApplicants.workflowStateId,
          firstName: applicantProfiles.firstName,
          lastName: applicantProfiles.lastName,
          currentOrganisation: rarApplicants.currentOrganisation,
          currentRole: rarApplicants.currentRole,
          education: rarApplicants.education,
          defenceClearance: rarApplicants.defenceClearance,
          clearanceHeld: rarApplicants.clearanceHeld,
          itarEligible: rarApplicants.itarEligible,
          defenceExperience: rarApplicants.defenceExperience,
          suitability: rarApplicants.suitability,
          workflowStateName: workflowStates.name,
          rarReq: rars.req,
          rarLink: rars.link,
        })
        .from(rarApplicants)
        .innerJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
        .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
        .innerJoin(workflowStates, eq(rarApplicants.workflowStateId, workflowStates.id))
        .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()));

      return applicant;
    },
    async history(id) {
      const events = await db
        .select({
          id: auditEvents.id,
          action: auditEvents.action,
          changedBy: auditEvents.changedBy,
          changedAt: auditEvents.changedAt,
          details: auditEvents.details,
        })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.entityType, "rar_applicant"),
            eq(auditEvents.entityId, id),
            operationalApplicationPredicate(auditEvents.entityId)
          )
        )
        .orderBy(asc(auditEvents.id));

      return events.map((event) => ({
        id: event.id,
        action: event.action as ApplicantHistoryEvent["action"],
        changedBy: event.changedBy,
        changedAt: event.changedAt.toISOString(),
        details: (event.details ?? {}) as ApplicantHistoryEvent["details"],
      }));
    },
  };
}
