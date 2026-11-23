import {
  currentOperationalScope,
  operationalApplicationPredicate,
  operationalInterviewPredicate,
  operationalTransaction,
} from "../scope/operationalScope.js";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type {
  InterviewReview,
  InterviewReviewOverride,
  InterviewReviewType,
  ReviewDecision,
  ReviewDecisionInput,
  ReviewDecisionRecord,
  ReviewQuestionAnswer,
} from "@nlistly/shared";
import { interviewReviewStages } from "@nlistly/shared";
import {
  auditEvents,
  interviewPanelMembers,
  interviewQuestionAnswers,
  interviewReviewDecisions,
  interviewReviewOverrides,
  interviewTypes,
  interviews,
  locations,
  locationRooms,
  applicantProfiles,
  employees,
  rarApplicants,
  rars,
  roles,
  workflowStates,
} from "../schema.js";
import { db } from "../index.js";
import { interviewQuestionsFor } from "./interviews.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";

export type ReviewStore = {
  get: (applicantId: number, type: InterviewReviewType) => Promise<InterviewReview | undefined>;
  getDecision: (interviewId: number) => Promise<ReviewDecisionRecord | undefined>;
  /** Open review without impersonating publication; preserve late submissions until decision. */
  forceReview: (
    applicantId: number,
    type: InterviewReviewType,
    reason: string,
    username: string
  ) => Promise<InterviewReview | undefined>;
  /** Commit the decision, state change and both audits together; recheck application then interview under READ COMMITTED. */
  recordDecision: (
    applicantId: number,
    type: InterviewReviewType,
    input: ReviewDecisionInput,
    username: string
  ) => Promise<InterviewReview | undefined>;
};

export function createReviewStore(database = db): ReviewStore {
  const db = database;
  type Reader = Pick<typeof database, "select">;
  async function loadApplicant(applicantId: number, db: Reader = database) {
    const [app] = await db
      .select({
        id: rarApplicants.id,
        rarId: rarApplicants.rarId,
        applicantProfileId: rarApplicants.applicantProfileId,
        workflowStateId: rarApplicants.workflowStateId,
        firstName: applicantProfiles.firstName,
        lastName: applicantProfiles.lastName,
        rarReq: rars.req,
        roleId: rars.roleId,
        workflowStateName: workflowStates.name,
      })
      .from(rarApplicants)
      .innerJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
      .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
      .innerJoin(workflowStates, eq(rarApplicants.workflowStateId, workflowStates.id))
      .where(and(eq(rarApplicants.id, applicantId), operationalApplicationPredicate()));
    return app;
  }

  async function loadInterview(applicantId: number, typeName: string, db: Reader = database) {
    const [interview] = await db
      .select({
        id: interviews.id,
        interviewTypeId: interviews.interviewTypeId,
        locationId: locationRooms.locationId,
        scheduledAt: interviews.scheduledAt,
        roomName: locationRooms.name,
        locationName: locations.name,
      })
      .from(interviews)
      .innerJoin(interviewTypes, eq(interviews.interviewTypeId, interviewTypes.id))
      .innerJoin(locationRooms, eq(interviews.roomId, locationRooms.id))
      .innerJoin(locations, eq(locationRooms.locationId, locations.id))
      .where(and(eq(interviews.rarApplicantId, applicantId), eq(interviewTypes.name, typeName)));
    return interview;
  }

  async function loadQuestions(interviewId: number, roleId: number, db: Reader = database) {
    const [interview] = await db.select().from(interviews).where(eq(interviews.id, interviewId));
    if (!interview) return [];
    const members = await db
      .select({
        panelMemberId: interviewPanelMembers.id,
        published: interviewPanelMembers.published,
        lastName: employees.lastName,
        firstName: employees.firstName,
      })
      .from(interviewPanelMembers)
      .innerJoin(employees, eq(interviewPanelMembers.employeeId, employees.id))
      .where(eq(interviewPanelMembers.interviewId, interviewId))
      .orderBy(asc(employees.lastName), asc(employees.firstName));
    const panelMemberIds = members.map((m) => m.panelMemberId);
    const publishedMemberIds = new Set(
      members.filter((member) => member.published).map((member) => member.panelMemberId)
    );
    const panelOrder = new Map(panelMemberIds.map((id, index) => [id, index]));

    const applicable = await interviewQuestionsFor(interviewId, db);

    // Completing notes is the disclosure boundary. Draft answers remain private.
    const answerRows =
      publishedMemberIds.size > 0
        ? await db
            .select()
            .from(interviewQuestionAnswers)
            .where(inArray(interviewQuestionAnswers.panelMemberId, [...publishedMemberIds]))
        : [];
    const answersByQuestion = new Map<number, ReviewQuestionAnswer[]>();
    for (const answer of answerRows) {
      if (!publishedMemberIds.has(answer.panelMemberId)) continue;
      const list = answersByQuestion.get(answer.questionId) ?? [];
      list.push({
        panelMemberId: answer.panelMemberId,
        rating: answer.rating,
        skipped: answer.skipped,
        notes: answer.notes,
      });
      answersByQuestion.set(answer.questionId, list);
    }
    for (const list of answersByQuestion.values()) {
      list.sort(
        (a, b) => (panelOrder.get(a.panelMemberId) ?? 0) - (panelOrder.get(b.panelMemberId) ?? 0)
      );
    }

    return applicable.map((q) => ({
      questionId: q.id,
      question: q.question,
      weight: q.weight,
      sortOrder: q.sortOrder,
      answers: answersByQuestion.get(q.id) ?? [],
    }));
  }

  async function loadOverride(
    interviewId: number,
    reader: Reader
  ): Promise<InterviewReviewOverride | null> {
    const [row] = await reader
      .select({
        employeeId: interviewReviewOverrides.employeeId,
        openedByName: sql<string>`concat(${employees.firstName}, ' ', ${employees.lastName})`,
        openedAt: interviewReviewOverrides.openedAt,
        reason: interviewReviewOverrides.reason,
        bypassedPanelMemberIds: interviewReviewOverrides.bypassedPanelMemberIds,
      })
      .from(interviewReviewOverrides)
      .innerJoin(employees, eq(employees.id, interviewReviewOverrides.employeeId))
      .where(eq(interviewReviewOverrides.interviewId, interviewId));
    return row ? { ...row, openedAt: row.openedAt.toISOString() } : null;
  }

  async function toReview(
    applicantId: number,
    type: InterviewReviewType,
    db: Reader = database
  ): Promise<InterviewReview | undefined> {
    const app = await loadApplicant(applicantId, db);
    if (!app) return undefined;
    const interview = await loadInterview(applicantId, type, db);
    if (!interview) return undefined;

    const [role] = await db
      .select({ name: roles.name })
      .from(roles)
      .where(eq(roles.id, app.roleId));

    const members = await db
      .select({
        employeeId: employees.id,
        panelMemberId: interviewPanelMembers.id,
        firstName: employees.firstName,
        lastName: employees.lastName,
        namecode: employees.namecode,
        finalSummary: sql<
          string | null
        >`case when ${interviewPanelMembers.published} then ${interviewPanelMembers.finalSummary} else null end`,
        published: interviewPanelMembers.published,
      })
      .from(interviewPanelMembers)
      .innerJoin(employees, eq(interviewPanelMembers.employeeId, employees.id))
      .where(eq(interviewPanelMembers.interviewId, interview.id))
      .orderBy(asc(employees.lastName), asc(employees.firstName));

    const [decisionRow] = await db
      .select({
        decision: interviewReviewDecisions.decision,
        note: interviewReviewDecisions.note,
        employeeId: interviewReviewDecisions.employeeId,
        decidedAt: interviewReviewDecisions.decidedAt,
        decidedByName: sql<string>`concat(${employees.firstName}, ' ', ${employees.lastName})`,
      })
      .from(interviewReviewDecisions)
      .innerJoin(employees, eq(interviewReviewDecisions.employeeId, employees.id))
      .where(eq(interviewReviewDecisions.interviewId, interview.id));

    const panelMembers = members.map((m) => ({
      id: m.employeeId,
      employeeId: m.employeeId,
      panelMemberId: m.panelMemberId,
      firstName: m.firstName,
      lastName: m.lastName,
      namecode: m.namecode,
      submitted: m.published,
      finalSummary: m.published ? m.finalSummary : null,
    }));
    const submittedCount = members.filter((m) => m.published).length;
    const panelSize = members.length;

    const decision: ReviewDecisionRecord | null = decisionRow
      ? {
          decision: decisionRow.decision as ReviewDecision,
          note: decisionRow.note,
          employeeId: decisionRow.employeeId,
          decidedByName: decisionRow.decidedByName,
          decidedAt: decisionRow.decidedAt.toISOString(),
        }
      : null;

    return {
      applicantId: app.id,
      applicantFirstName: app.firstName,
      applicantLastName: app.lastName,
      rarId: app.rarId,
      rarReq: app.rarReq,
      roleName: role?.name ?? null,
      interview: {
        id: interview.id,
        scheduledAt: interview.scheduledAt.toISOString(),
        locationName: interview.locationName,
        roomName: interview.roomName,
      },
      workflowStateId: app.workflowStateId,
      workflowStateName: app.workflowStateName,
      questions: await loadQuestions(interview.id, app.roleId, db),
      panelMembers,
      submittedCount,
      panelSize,
      allSubmitted: panelSize > 0 && submittedCount === panelSize,
      reviewOverride: await loadOverride(interview.id, db),
      decision,
    };
  }

  async function recordForStage(
    applicantId: number,
    type: InterviewReviewType,
    input: ReviewDecisionInput,
    username: string
  ) {
    const recorded = await operationalTransaction(
      db,
      username,
      "manage:review-decisions",
      async (tx) => {
        // Match booking's application-before-interview lock order. Do not lock
        // the joined applicant/profile query here: that reverses resource order.
        const [app] = await tx
          .select({ id: rarApplicants.id, workflowStateId: rarApplicants.workflowStateId })
          .from(rarApplicants)
          .where(and(eq(rarApplicants.id, applicantId), operationalApplicationPredicate()))
          .for("update");
        if (!app) return false;
        const [interviewType] = await tx
          .select({ id: interviewTypes.id })
          .from(interviewTypes)
          .where(eq(interviewTypes.name, type));
        if (!interviewType) return false;
        const [interview] = await tx
          .select({ id: interviews.id })
          .from(interviews)
          .where(
            and(
              eq(interviews.rarApplicantId, app.id),
              eq(interviews.interviewTypeId, interviewType.id)
            )
          )
          .for("update");
        if (!interview) return false;

        // Match the route's terminal-decision precedence, but repeat it under the
        // lifecycle guard so a concurrent manager cannot change the outcome.
        const [decision] = await tx
          .select({ id: interviewReviewDecisions.id })
          .from(interviewReviewDecisions)
          .where(eq(interviewReviewDecisions.interviewId, interview.id));
        if (decision) {
          throw new CapabilityError(
            409,
            "review_already_decided",
            `This ${interviewReviewStages[type].interviewLabel.toLowerCase()} already has a decision and cannot be changed.`
          );
        }

        // The interview guard is shared by publication, rescheduling and note
        // writers. Read the current panel only AFTER acquiring it, on this tx.
        const members = await tx
          .select({ id: interviewPanelMembers.id, published: interviewPanelMembers.published })
          .from(interviewPanelMembers)
          .where(eq(interviewPanelMembers.interviewId, interview.id));
        const [override] = await tx
          .select({ id: interviewReviewOverrides.id })
          .from(interviewReviewOverrides)
          .where(eq(interviewReviewOverrides.interviewId, interview.id));
        if (members.length === 0 || (members.some((member) => !member.published) && !override)) {
          throw new CapabilityError(
            409,
            "review_panel_incomplete",
            "A decision can only be made after all panel members have submitted their ratings and notes."
          );
        }
        const [currentState] = await tx
          .select({ name: workflowStates.name })
          .from(workflowStates)
          .where(eq(workflowStates.id, app.workflowStateId))
          .for("share");
        const stage = interviewReviewStages[type];
        if (currentState?.name !== stage.interviewLabel) {
          throw new CapabilityError(
            409,
            "review_stage_changed",
            `The applicant is no longer in the ${stage.interviewLabel.toLowerCase()} stage.`
          );
        }
        const beforeName = currentState.name;
        const targetName =
          input.decision === "proceed"
            ? interviewReviewStages[type].proceedTarget
            : interviewReviewStages[type].rejectTarget;
        const [target] = await tx
          .select({ id: workflowStates.id })
          .from(workflowStates)
          .where(eq(workflowStates.name, targetName))
          .for("share");
        if (!target) return false;

        await tx.insert(interviewReviewDecisions).values({
          interviewId: interview.id,
          decision: input.decision,
          note: input.note,
          employeeId: currentOperationalScope()!.actorEmployeeId,
        });
        await tx
          .update(rarApplicants)
          .set({ workflowStateId: target.id })
          .where(eq(rarApplicants.id, app.id));
        await tx.insert(auditEvents).values({
          entityType: "rar_applicant",
          entityId: app.id,
          action: "workflow_state_changed",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
          details: { before: { workflowState: beforeName }, after: { workflowState: targetName } },
        });
        await tx.insert(auditEvents).values({
          entityType: "interview_review_decision",
          entityId: interview.id,
          action: "decided",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
          details: {
            decision: input.decision,
            note: input.note,
            workflowStateBefore: beforeName,
            workflowStateAfter: targetName,
            ...(override
              ? {
                  reviewOverrideId: override.id,
                  outstandingPanelMemberIds: members
                    .filter((member) => !member.published)
                    .map((member) => member.id),
                }
              : {}),
          },
        });
        return toReview(applicantId, type, tx);
      },
      { isolationLevel: "read committed" }
    );

    return recorded || undefined;
  }

  return {
    async forceReview(applicantId, type, reason, username) {
      if (typeof reason !== "string" || reason.trim().length === 0 || reason.length > 5000) {
        throw new CapabilityError(
          400,
          "invalid_review_override_reason",
          "A reason of 1 to 5000 characters is required."
        );
      }
      return operationalTransaction(
        database,
        username,
        "manage:review-decisions",
        async (tx) => {
          // Same application -> interview guard as booking and terminal decisions.
          const [app] = await tx
            .select({ id: rarApplicants.id, workflowStateId: rarApplicants.workflowStateId })
            .from(rarApplicants)
            .where(and(eq(rarApplicants.id, applicantId), operationalApplicationPredicate()))
            .for("update");
          if (!app) return undefined;
          const [interviewType] = await tx
            .select({ id: interviewTypes.id })
            .from(interviewTypes)
            .where(eq(interviewTypes.name, type));
          if (!interviewType) return undefined;
          const [interview] = await tx
            .select({ id: interviews.id })
            .from(interviews)
            .where(
              and(
                eq(interviews.rarApplicantId, app.id),
                eq(interviews.interviewTypeId, interviewType.id)
              )
            )
            .for("update");
          if (!interview) return undefined;
          const [decision] = await tx
            .select({ id: interviewReviewDecisions.id })
            .from(interviewReviewDecisions)
            .where(eq(interviewReviewDecisions.interviewId, interview.id));
          if (decision)
            throw new CapabilityError(
              409,
              "review_already_decided",
              "This interview already has a review decision."
            );
          const [existing] = await tx
            .select({ id: interviewReviewOverrides.id })
            .from(interviewReviewOverrides)
            .where(eq(interviewReviewOverrides.interviewId, interview.id));
          if (existing)
            throw new CapabilityError(
              409,
              "review_already_opened",
              "Review has already been opened for this interview."
            );
          const [currentState] = await tx
            .select({ name: workflowStates.name })
            .from(workflowStates)
            .where(eq(workflowStates.id, app.workflowStateId))
            .for("share");
          if (currentState?.name !== interviewReviewStages[type].interviewLabel) {
            throw new CapabilityError(
              409,
              "review_stage_changed",
              `The applicant is no longer in the ${interviewReviewStages[type].interviewLabel.toLowerCase()} stage.`
            );
          }
          const members = await tx
            .select({ id: interviewPanelMembers.id, published: interviewPanelMembers.published })
            .from(interviewPanelMembers)
            .where(eq(interviewPanelMembers.interviewId, interview.id))
            .orderBy(asc(interviewPanelMembers.id));
          if (members.length === 0)
            throw new CapabilityError(
              409,
              "review_panel_empty",
              "Assign a panel before opening review."
            );
          const bypassedPanelMemberIds = members
            .filter((member) => !member.published)
            .map((member) => member.id);
          if (bypassedPanelMemberIds.length === 0)
            throw new CapabilityError(
              409,
              "review_panel_already_complete",
              "All panel members have submitted. The interview is already ready for review."
            );
          const employeeId = currentOperationalScope()!.actorEmployeeId;
          const trimmedReason = reason.trim();
          await tx.insert(interviewReviewOverrides).values({
            interviewId: interview.id,
            employeeId,
            reason: trimmedReason,
            bypassedPanelMemberIds,
          });
          await tx.insert(auditEvents).values({
            entityType: "interview_review_override",
            entityId: interview.id,
            action: "review_opened",
            changedBy: username,
            changedByEmployeeId: employeeId,
            details: { reason: trimmedReason, bypassedPanelMemberIds, interviewType: type },
          });
          return toReview(applicantId, type, tx);
        },
        { isolationLevel: "read committed" }
      );
    },
    async get(applicantId, type) {
      return toReview(applicantId, type);
    },
    async getDecision(interviewId) {
      const [row] = await db
        .select({
          decision: interviewReviewDecisions.decision,
          note: interviewReviewDecisions.note,
          employeeId: interviewReviewDecisions.employeeId,
          decidedAt: interviewReviewDecisions.decidedAt,
          decidedByName: sql<string>`concat(${employees.firstName}, ' ', ${employees.lastName})`,
        })
        .from(interviewReviewDecisions)
        .innerJoin(employees, eq(interviewReviewDecisions.employeeId, employees.id))
        .where(
          and(
            eq(interviewReviewDecisions.interviewId, interviewId),
            operationalInterviewPredicate(interviewReviewDecisions.interviewId)
          )
        );
      if (!row) return undefined;
      return {
        decision: row.decision as ReviewDecision,
        note: row.note,
        employeeId: row.employeeId,
        decidedByName: row.decidedByName,
        decidedAt: row.decidedAt.toISOString(),
      };
    },
    async recordDecision(applicantId, type, input, username) {
      return recordForStage(applicantId, type, input, username);
    },
  };
}
