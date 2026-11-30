import { and, asc, desc, eq, inArray, isNull, isNotNull, ne } from "drizzle-orm";
import {
  criterionGap,
  hasPermission,
  type CapabilityActor,
  type CapabilityAward,
  type CapabilityCareerTarget,
  type CapabilityDevelopment,
  type CapabilityDevelopmentAction,
  type CapabilityPersonalObservation,
  type DevelopmentActionState,
  type SecurityRole,
} from "@nlistly/shared";
import { db } from "../index.js";
import { enrichFrameworkSnapshots } from "./capabilitySnapshotCodes.js";
import {
  auditEvents,
  capabilityCareerTargets,
  capabilityDevelopmentActions,
  capabilitySkillCategories,
  capabilitySkillItems,
  competencies,
  competencyAssessments,
  competencyFrameworkVersions,
  competencyReviews,
  employeeCompetencyAwards,
  employees,
} from "../schema.js";
import {
  requireReviewParticipant,
  resolveCapabilityActor,
} from "../../features/capability/capabilityAccess.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import {
  calendarDate,
  inputObject,
  invalidInput,
  plainText,
  positiveInteger,
} from "../../features/capability/capabilityInput.js";
import { capabilityReviewSummaries } from "./capabilityReviews.js";
import { readHistoricalObservations } from "../transfer/historicalObservations.js";

type Database = typeof db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Reader = Database | Transaction;
type Target = typeof capabilityCareerTargets.$inferSelect;
type Action = typeof capabilityDevelopmentActions.$inferSelect;
const transitions: Record<DevelopmentActionState, readonly DevelopmentActionState[]> = {
  proposed: ["planned", "declined"],
  planned: ["planned", "in_progress", "completed", "cancelled"],
  in_progress: ["planned", "in_progress", "completed", "cancelled"],
  completed: ["planned", "in_progress", "completed", "cancelled"],
  declined: [],
  cancelled: [],
};
const nullableId = (value: unknown) => (value === null ? null : positiveInteger(value));
const notFound = () => new CapabilityError(404, "not_found", "Record not found");
const conflict = (code: string, message: string) => new CapabilityError(409, code, message);
const now = () => {
  const time = new Date();
  time.setUTCMilliseconds(0);
  return time;
};
async function actorFrom(connection: Reader, username: string) {
  return resolveCapabilityActor(username, async () => {
    const [row] = await connection.select().from(employees).where(eq(employees.namecode, username));
    return row
      ? {
          id: row.id,
          username: row.namecode,
          securityRole: row.securityRole as SecurityRole | null,
          disabled: row.disabled,
        }
      : undefined;
  });
}
function targetProjection(row: Target): CapabilityCareerTarget {
  return {
    id: row.id,
    employeeId: row.employeeId,
    competencyId: row.competencyId,
    targetDate: row.targetDate,
    state: row.state,
    version: row.version,
  };
}
function checkVersion(row: { version: number }, version: number) {
  if (row.version !== version)
    throw conflict(
      "stale_version",
      "Refresh and compare before saving; your entered text has not been applied"
    );
}
function actionProjection(row: Action): CapabilityDevelopmentAction {
  return {
    id: row.id,
    employeeId: row.employeeId,
    careerTargetId: row.careerTargetId,
    criterionId: row.criterionId,
    reviewId: row.reviewId,
    skillItemId: row.skillItemId ?? null,
    proposedByEmployeeId: row.proposedByEmployeeId,
    title: row.title,
    description: row.description,
    dueDate: row.dueDate,
    state: row.state,
    completedAt: row.completedAt?.toISOString() ?? null,
    version: row.version,
  };
}
async function currentFramework(connection: Reader, competencyId: number) {
  const [row] = await connection
    .select()
    .from(competencyFrameworkVersions)
    .where(
      and(
        eq(competencyFrameworkVersions.competencyId, competencyId),
        ne(competencyFrameworkVersions.state, "draft")
      )
    )
    .orderBy(desc(competencyFrameworkVersions.revision))
    .limit(1);
  return row?.state === "published"
    ? {
        id: row.id,
        revision: row.revision,
        snapshot: row.snapshot,
        publishedAt: row.publishedAt?.toISOString() ?? null,
      }
    : null;
}
export type CapabilityDevelopmentStore = ReturnType<typeof createCapabilityDevelopmentStore>;
export function createCapabilityDevelopmentStore(database: Database = db) {
  // Relevant employee locks always precede review/target/action locks. The actor
  // is resolved again after waiting, never trusted from the outer middleware.
  async function ownWrite<T>(
    username: string,
    run: (tx: Transaction, actor: CapabilityActor) => Promise<T>
  ) {
    return database.transaction(
      async (tx) => {
        const before = await actorFrom(tx, username);
        await tx
          .select({ id: employees.id })
          .from(employees)
          .where(eq(employees.id, before.employeeId))
          .for("update");
        const actor = await actorFrom(tx, username);
        if (actor.employeeId !== before.employeeId)
          throw new CapabilityError(
            403,
            "actor_changed",
            "Employee access changed; refresh before trying again"
          );
        return run(tx, actor);
      },
      { isolationLevel: "read committed" }
    );
  }
  return {
    async listReviewActions(id: number, username: string): Promise<CapabilityDevelopmentAction[]> {
      // Locking current reads, not a stale repeatable-read assignment. An
      // in-flight reassignment finishes before scope is checked, or waits until
      // this bounded projection commits. No content is read before rechecking.
      return database.transaction(
        async (tx) => {
          const initialActor = await actorFrom(tx, username);
          const [before] = await tx
            .select()
            .from(competencyReviews)
            .where(eq(competencyReviews.id, id));
          requireReviewParticipant(initialActor, before);
          const ids = [...new Set([initialActor.employeeId, before.employeeId])].sort(
            (a, b) => a - b
          );
          await tx
            .select({ id: employees.id })
            .from(employees)
            .where(inArray(employees.id, ids))
            .orderBy(asc(employees.id))
            .for("share");
          const actor = await actorFrom(tx, username);
          const [review] = await tx
            .select()
            .from(competencyReviews)
            .where(eq(competencyReviews.id, id))
            .for("share");
          requireReviewParticipant(actor, review);
          const actions = await tx
            .select()
            .from(capabilityDevelopmentActions)
            .where(
              and(
                eq(capabilityDevelopmentActions.reviewId, id),
                eq(capabilityDevelopmentActions.employeeId, review.employeeId)
              )
            )
            .orderBy(asc(capabilityDevelopmentActions.id));
          return actions.map(actionProjection);
        },
        { isolationLevel: "read committed" }
      );
    },
    async createAction(value: unknown, username: string) {
      const body = inputObject(value, [
        "careerTargetId",
        "criterionId",
        "reviewId",
        "skillItemId",
        "title",
        "description",
        "dueDate",
      ]);
      const careerTargetId = nullableId(body.careerTargetId);
      const criterionId = nullableId(body.criterionId);
      const reviewId = nullableId(body.reviewId);
      const skillItemId = body.skillItemId === undefined ? null : nullableId(body.skillItemId);
      if (skillItemId !== null && skillItemId > 4294967295) return invalidInput();
      const title = plainText(body.title, 200, true);
      const description = plainText(body.description, 4000);
      const dueDate = calendarDate(body.dueDate);
      if (reviewId !== null) {
        // A reviewer cannot probe or bind the subject's private career targets.
        // Review/criterion is the complete shared proposal context.
        if (careerTargetId !== null || criterionId === null || skillItemId !== null)
          throw notFound();
        return database.transaction(
          async (tx) => {
            const initialActor = await actorFrom(tx, username);
            const [before] = await tx
              .select()
              .from(competencyReviews)
              .where(eq(competencyReviews.id, reviewId));
            if (
              !before ||
              before.reviewerEmployeeId !== initialActor.employeeId ||
              before.employeeId === initialActor.employeeId
            )
              throw notFound();
            const ids = [...new Set([initialActor.employeeId, before.employeeId])].sort(
              (a, b) => a - b
            );
            const people = await tx
              .select()
              .from(employees)
              .where(inArray(employees.id, ids))
              .orderBy(asc(employees.id))
              .for("update");
            const actor = await actorFrom(tx, username);
            const [review] = await tx
              .select()
              .from(competencyReviews)
              .where(eq(competencyReviews.id, reviewId))
              .for("update");
            if (
              !review ||
              review.reviewerEmployeeId !== actor.employeeId ||
              review.employeeId !== before.employeeId
            )
              throw notFound();
            const subject = people.find((p) => p.id === review.employeeId);
            if (
              !subject ||
              subject.disabled ||
              !hasPermission(subject.securityRole as SecurityRole | null, "view:capability")
            )
              throw conflict(
                "subject_unavailable",
                "The action owner must be an active app-enabled employee"
              );
            if (review.state !== "self_submitted" && review.state !== "reviewer_submitted")
              throw conflict(
                "invalid_state",
                "Proposals require a submitted self assessment and an open review"
              );
            const [framework] = await tx
              .select()
              .from(competencyFrameworkVersions)
              .where(eq(competencyFrameworkVersions.id, review.frameworkVersionId));
            if (!framework?.snapshot.criteria.some((c) => c.criterionId === criterionId))
              throw notFound();
            const [{ id }] = await tx
              .insert(capabilityDevelopmentActions)
              .values({
                employeeId: review.employeeId,
                careerTargetId: null,
                criterionId,
                reviewId,
                skillItemId: null,
                proposedByEmployeeId: actor.employeeId,
                title,
                description,
                dueDate,
                state: "proposed",
                createdByEmployeeId: actor.employeeId,
              })
              .returning({ id: capabilityDevelopmentActions.id });
            await tx.insert(auditEvents).values({
              entityType: "capability_action",
              entityId: id,
              action: "action_proposed",
              changedBy: username,
              changedByEmployeeId: actor.employeeId,
              details: {
                employeeId: review.employeeId,
                criterionId,
                reviewId,
                skillItemId: null,
                proposedByEmployeeId: actor.employeeId,
                state: "proposed",
                version: 1,
              },
            });
            return actionProjection(
              (
                await tx
                  .select()
                  .from(capabilityDevelopmentActions)
                  .where(eq(capabilityDevelopmentActions.id, id))
              )[0]!
            );
          },
          { isolationLevel: "read committed" }
        );
      }
      if (skillItemId !== null && (careerTargetId !== null || criterionId !== null))
        return invalidInput();
      return ownWrite(username, async (tx, actor) => {
        if (skillItemId !== null) {
          const [before] = await tx
            .select()
            .from(capabilitySkillItems)
            .where(eq(capabilitySkillItems.id, skillItemId));
          if (!before) throw notFound();
          // Catalogue writers lock category before item. Discover first, then
          // re-read under those locks; never acquire a new parent after drift.
          const [category] = await tx
            .select()
            .from(capabilitySkillCategories)
            .where(eq(capabilitySkillCategories.id, before.categoryId))
            .for("share");
          const [item] = await tx
            .select()
            .from(capabilitySkillItems)
            .where(eq(capabilitySkillItems.id, skillItemId))
            .for("share");
          if (!item || !category) throw notFound();
          if (item.categoryId !== before.categoryId)
            throw conflict("catalogue_changed", "The catalogue changed; refresh before saving");
          if (!category.active || !item.active)
            throw conflict(
              "skill_archived",
              "New actions require an active catalogue item and category"
            );
        }
        if (careerTargetId !== null) {
          const [target] = await tx
            .select()
            .from(capabilityCareerTargets)
            .where(
              and(
                eq(capabilityCareerTargets.id, careerTargetId),
                eq(capabilityCareerTargets.employeeId, actor.employeeId)
              )
            )
            .for("update");
          if (!target) throw notFound();
          if (target.state !== "active")
            throw conflict(
              "target_archived",
              "New actions require an active target; existing action links are retained"
            );
          const framework = await currentFramework(tx, target.competencyId);
          if (
            criterionId !== null &&
            !framework?.snapshot.criteria.some((c) => c.criterionId === criterionId)
          )
            throw notFound();
        } else if (criterionId !== null) {
          const published = await tx
            .select({ snapshot: competencyFrameworkVersions.snapshot })
            .from(competencyFrameworkVersions)
            .where(isNotNull(competencyFrameworkVersions.publishedAt));
          if (
            !published.some((f) => f.snapshot.criteria.some((c) => c.criterionId === criterionId))
          )
            throw notFound();
        }
        const [{ id }] = await tx
          .insert(capabilityDevelopmentActions)
          .values({
            employeeId: actor.employeeId,
            careerTargetId,
            criterionId,
            reviewId: null,
            skillItemId,
            proposedByEmployeeId: actor.employeeId,
            title,
            description,
            dueDate,
            state: "planned",
            createdByEmployeeId: actor.employeeId,
          })
          .returning({ id: capabilityDevelopmentActions.id });
        await tx.insert(auditEvents).values({
          entityType: "capability_action",
          entityId: id,
          action: "action_created",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: {
            employeeId: actor.employeeId,
            careerTargetId,
            criterionId,
            reviewId: null,
            skillItemId,
            state: "planned",
            version: 1,
          },
        });
        return actionProjection(
          (
            await tx
              .select()
              .from(capabilityDevelopmentActions)
              .where(eq(capabilityDevelopmentActions.id, id))
          )[0]!
        );
      });
    },
    async updateAction(id: number, value: unknown, username: string) {
      const body = inputObject(value, ["title", "description", "dueDate", "state", "version"]);
      const version = positiveInteger(body.version);
      if (Object.keys(body).length < 2) return invalidInput();
      const title = body.title === undefined ? undefined : plainText(body.title, 200, true);
      const description =
        body.description === undefined ? undefined : plainText(body.description, 4000);
      const dueDate = body.dueDate === undefined ? undefined : calendarDate(body.dueDate);
      if (
        body.state !== undefined &&
        (typeof body.state !== "string" || !Object.hasOwn(transitions, body.state))
      )
        return invalidInput();
      const state = body.state as DevelopmentActionState | undefined;
      return ownWrite(username, async (tx, actor) => {
        const [row] = await tx
          .select()
          .from(capabilityDevelopmentActions)
          .where(
            and(
              eq(capabilityDevelopmentActions.id, id),
              eq(capabilityDevelopmentActions.employeeId, actor.employeeId)
            )
          )
          .for("update");
        if (!row) throw notFound();
        checkVersion(row, version);
        if (
          !transitions[row.state].length ||
          (state !== undefined && !transitions[row.state].includes(state))
        )
          throw conflict("invalid_state", "This action no longer permits that transition");
        const nextState = state ?? row.state;
        const completedAt = nextState === "completed" ? (row.completedAt ?? now()) : null;
        await tx
          .update(capabilityDevelopmentActions)
          .set({
            title,
            description,
            dueDate,
            state: nextState,
            completedAt,
            updatedAt: now(),
            version: version + 1,
          })
          .where(eq(capabilityDevelopmentActions.id, id));
        await tx.insert(auditEvents).values({
          entityType: "capability_action",
          entityId: id,
          action: "action_updated",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: {
            employeeId: actor.employeeId,
            skillItemId: row.skillItemId ?? null,
            beforeState: row.state,
            state: nextState,
            version: version + 1,
          },
        });
        return actionProjection(
          (
            await tx
              .select()
              .from(capabilityDevelopmentActions)
              .where(eq(capabilityDevelopmentActions.id, id))
          )[0]!
        );
      });
    },
    async createTarget(value: unknown, username: string) {
      const body = inputObject(value, ["competencyId", "targetDate"]);
      const competencyId = positiveInteger(body.competencyId);
      const targetDate = calendarDate(body.targetDate);
      return ownWrite(username, async (tx, actor) => {
        const [competency] = await tx
          .select({ id: competencies.id })
          .from(competencies)
          .where(eq(competencies.id, competencyId))
          .for("update");
        if (!competency) throw notFound();
        const [existing] = await tx
          .select()
          .from(capabilityCareerTargets)
          .where(
            and(
              eq(capabilityCareerTargets.employeeId, actor.employeeId),
              eq(capabilityCareerTargets.competencyId, competencyId)
            )
          )
          .for("update");
        if (existing)
          throw conflict(
            "target_exists",
            "This target already exists; use its versioned update to archive or reactivate it"
          );
        const [{ id }] = await tx
          .insert(capabilityCareerTargets)
          .values({
            employeeId: actor.employeeId,
            competencyId,
            targetDate,
            state: "active",
            createdByEmployeeId: actor.employeeId,
          })
          .returning({ id: capabilityCareerTargets.id });
        await tx.insert(auditEvents).values({
          entityType: "capability_target",
          entityId: id,
          action: "target_created",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: { employeeId: actor.employeeId, competencyId, state: "active", version: 1 },
        });
        return targetProjection(
          (
            await tx
              .select()
              .from(capabilityCareerTargets)
              .where(eq(capabilityCareerTargets.id, id))
          )[0]!
        );
      });
    },
    async updateTarget(id: number, value: unknown, username: string) {
      const body = inputObject(value, ["state", "targetDate", "version"]);
      const version = positiveInteger(body.version);
      const targetDate = calendarDate(body.targetDate);
      if (body.state !== "active" && body.state !== "archived") return invalidInput();
      const state = body.state;
      return ownWrite(username, async (tx, actor) => {
        const [row] = await tx
          .select()
          .from(capabilityCareerTargets)
          .where(
            and(
              eq(capabilityCareerTargets.id, id),
              eq(capabilityCareerTargets.employeeId, actor.employeeId)
            )
          )
          .for("update");
        if (!row) throw notFound();
        checkVersion(row, version);
        await tx
          .update(capabilityCareerTargets)
          .set({ state, targetDate, updatedAt: now(), version: version + 1 })
          .where(eq(capabilityCareerTargets.id, id));
        await tx.insert(auditEvents).values({
          entityType: "capability_target",
          entityId: id,
          action: "target_updated",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: { beforeState: row.state, state, version: version + 1 },
        });
        return targetProjection({ ...row, state, targetDate, version: version + 1 });
      });
    },
    async me(username: string): Promise<CapabilityDevelopment> {
      return database.transaction(
        async (tx) => {
          const actor = await actorFrom(tx, username);
          const asAt = new Date().toISOString();
          const [subject] = await tx
            .select()
            .from(employees)
            .where(eq(employees.id, actor.employeeId));
          const awards = await tx
            .select()
            .from(employeeCompetencyAwards)
            .where(
              and(
                eq(employeeCompetencyAwards.employeeId, actor.employeeId),
                isNull(employeeCompetencyAwards.revokedAt)
              )
            )
            .orderBy(asc(employeeCompetencyAwards.id));
          const primaryCompetencyId = awards.some(
            (award) => award.competencyId === subject!.competencyId
          )
            ? subject!.competencyId
            : null;
          const activeAwards: CapabilityAward[] = awards.map((row) => ({
            id: row.id,
            employeeId: row.employeeId,
            competencyId: row.competencyId,
            reviewId: row.reviewId,
            ...(row.historicalAssessmentId === null
              ? {}
              : { historicalAssessmentId: row.historicalAssessmentId }),
            awardedAt: row.awardedAt.toISOString(),
            awardedByEmployeeId: row.awardedByEmployeeId,
            revokedAt: null,
            primary: subject!.competencyId === row.competencyId,
            version: row.version,
          }));
          const rows = await tx
            .select()
            .from(capabilityCareerTargets)
            .where(eq(capabilityCareerTargets.employeeId, actor.employeeId))
            .orderBy(asc(capabilityCareerTargets.id));
          // Personal evidence deliberately includes rejected/withdrawn/pending
          // submissions. Team validated analytics has a different source policy.
          const observations = await tx
            .select({
              assessment: competencyAssessments,
              review: competencyReviews,
              framework: competencyFrameworkVersions,
            })
            .from(competencyAssessments)
            .innerJoin(competencyReviews, eq(competencyAssessments.reviewId, competencyReviews.id))
            .innerJoin(
              competencyFrameworkVersions,
              eq(competencyReviews.frameworkVersionId, competencyFrameworkVersions.id)
            )
            .where(
              and(
                eq(competencyReviews.employeeId, actor.employeeId),
                isNotNull(competencyAssessments.submittedAt),
                isNull(competencyAssessments.supersededAt)
              )
            )
            .orderBy(desc(competencyAssessments.submittedAt), desc(competencyAssessments.id));
          const finalReviews = new Set(
            observations
              .filter(
                ({ assessment, review }) =>
                  assessment.phase === "approver" &&
                  assessment.authorEmployeeId === review.approverEmployeeId &&
                  (review.state === "approved" || review.state === "rejected")
              )
              .map(({ review }) => review.id)
          );
          const historical = await readHistoricalObservations(
            tx,
            eq(employees.id, actor.employeeId)
          );
          const targets = await Promise.all(
            rows.map(async (row) => {
              const framework = await currentFramework(tx, row.competencyId);
              const gaps =
                framework?.snapshot.criteria.map((criterion) => {
                  function observed(
                    phase: "self" | "reviewer"
                  ): CapabilityPersonalObservation | null {
                    let selected: CapabilityPersonalObservation | null = null;
                    let selectedFinal = false;
                    function consider(candidate: CapabilityPersonalObservation, final: boolean) {
                      const at = (observation: CapabilityPersonalObservation) =>
                        Date.parse(
                          observation.source === "historical"
                            ? observation.observedAt
                            : observation.submittedAt
                        );
                      if (
                        !selected ||
                        (final && !selectedFinal) ||
                        (final === selectedFinal && at(candidate) > at(selected))
                      ) {
                        selected = candidate;
                        selectedFinal = final;
                      }
                    }
                    for (const source of observations) {
                      const { assessment, review } = source;
                      const snapshot = source.framework.snapshot;
                      const matchesPhase =
                        phase === "self"
                          ? assessment.phase === "self" &&
                            assessment.authorEmployeeId === review.employeeId
                          : (assessment.phase === "approver" &&
                              assessment.authorEmployeeId === review.approverEmployeeId &&
                              finalReviews.has(review.id)) ||
                            (assessment.phase === "reviewer" &&
                              assessment.authorEmployeeId === review.reviewerEmployeeId &&
                              !finalReviews.has(review.id));
                      if (
                        !matchesPhase ||
                        snapshot.scaleVersionId !== framework!.snapshot.scaleVersionId ||
                        !snapshot.criteria.some(
                          (c) =>
                            c.criterionId === criterion.criterionId &&
                            c.criterionRevision === criterion.criterionRevision
                        )
                      )
                        continue;
                      const answers = assessment.answers.filter(
                        (a) => a.criterionId === criterion.criterionId
                      );
                      const rank = answers.length === 1 ? answers[0]!.rank : null;
                      if (
                        rank === null ||
                        !snapshot.levels.some((l) => l.rank === rank) ||
                        !framework!.snapshot.levels.some((l) => l.rank === rank)
                      )
                        continue;
                      consider(
                        {
                          phase: assessment.phase,
                          rank,
                          reviewId: review.id,
                          reviewState: review.state,
                          submittedAt: assessment.submittedAt!.toISOString(),
                        },
                        phase === "reviewer" &&
                          (assessment.phase === "approver" || review.state === "approved")
                      );
                    }
                    for (const source of historical
                      .filter((source) => source.phase === phase)
                      .sort(
                        (a, b) =>
                          b.assessmentDate.localeCompare(a.assessmentDate) ||
                          b.historicalAssessmentId - a.historicalAssessmentId
                      )) {
                      const definition = source.snapshot.criteria.find(
                        (c) => c.criterionId === criterion.criterionId
                      );
                      if (
                        !definition ||
                        definition.criterionRevision !== criterion.criterionRevision ||
                        source.snapshot.scaleVersionId !== framework!.snapshot.scaleVersionId ||
                        JSON.stringify(definition.anchors) !== JSON.stringify(criterion.anchors)
                      )
                        continue;
                      const answers = source.answers.filter(
                        (answer) => answer.criterionId === criterion.criterionId
                      );
                      const rank = answers.length === 1 ? answers[0]!.rank : null;
                      if (
                        rank === null ||
                        !source.snapshot.levels.some((level) => level.rank === rank) ||
                        !framework!.snapshot.levels.some((level) => level.rank === rank)
                      )
                        continue;
                      consider(
                        {
                          source: "historical",
                          phase,
                          rank,
                          reviewId: null,
                          reviewState: null,
                          submittedAt: null,
                          observedAt: source.assessmentDate,
                          historicalAssessmentId: source.historicalAssessmentId,
                        },
                        phase === "reviewer"
                      );
                    }
                    return selected;
                  }
                  const reviewerObservation = observed("reviewer");
                  return {
                    criterionId: criterion.criterionId,
                    gap: criterionGap(
                      criterion,
                      framework.snapshot.scaleVersionId,
                      reviewerObservation
                        ? {
                            criterionId: criterion.criterionId,
                            criterionRevision: criterion.criterionRevision,
                            scaleVersionId: framework.snapshot.scaleVersionId,
                            rank: reviewerObservation.rank,
                          }
                        : null
                    ),
                    reviewerObservation,
                    selfObservation: observed("self"),
                  };
                }) ?? [];
              return {
                ...targetProjection(row),
                expectations: framework
                  ? { state: "configured" as const, framework }
                  : { state: "not_configured" as const, framework: null },
                gaps,
              };
            })
          );
          const configured = targets.flatMap((target) =>
            target.expectations.framework ? [target.expectations.framework] : []
          );
          const snapshots = await enrichFrameworkSnapshots(
            tx,
            configured.map((framework) => framework.snapshot)
          );
          const byFramework = new Map(
            configured.map((framework, index) => [framework.id, snapshots[index]!])
          );
          const displayTargets = targets.map((target) => {
            const framework = target.expectations.framework;
            return framework
              ? {
                  ...target,
                  expectations: {
                    state: "configured" as const,
                    framework: { ...framework, snapshot: byFramework.get(framework.id)! },
                  },
                }
              : target;
          });
          const reviews = await tx
            .select()
            .from(competencyReviews)
            .where(eq(competencyReviews.employeeId, actor.employeeId))
            .orderBy(desc(competencyReviews.id));
          const actions = await tx
            .select()
            .from(capabilityDevelopmentActions)
            .where(eq(capabilityDevelopmentActions.employeeId, actor.employeeId))
            .orderBy(asc(capabilityDevelopmentActions.id));
          return {
            employeeId: actor.employeeId,
            asAt,
            activeAwards,
            primaryCompetencyId,
            targets: displayTargets,
            reviews: await capabilityReviewSummaries(tx, reviews),
            actions: actions.map(actionProjection),
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
  };
}
