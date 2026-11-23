import { and, asc, desc, eq, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import {
  assessReviewerAnswers,
  distinctReviewParticipants,
  hasPermission,
  roleOrder,
  type AssessmentPhase,
  type CapabilityActor,
  type CapabilityAward,
  type CapabilityEmployeeChoice,
  type CapabilityRevocationContext,
  type CapabilityReviewDetail,
  type CapabilityReviewSummary,
  type ReviewRoutingBlocker,
  type SecurityRole,
} from "@nlistly/shared";
import { db } from "../index.js";
import { enrichFrameworkSnapshots } from "./capabilitySnapshotCodes.js";
import {
  auditEvents,
  competencies,
  competencyAssessments,
  competencyFrameworkVersions,
  competencyReviews,
  disciplines,
  employeeCompetencyAwards,
  employees,
} from "../schema.js";
import {
  projectCapabilityReview,
  requireReviewParticipant,
  resolveCapabilityActor,
} from "../../features/capability/capabilityAccess.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import {
  assessmentAnswers,
  inputObject,
  invalidInput,
  plainText,
  positiveInteger,
  versionBody,
} from "../../features/capability/capabilityInput.js";

type Database = typeof db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Reader = Database | Transaction;
type Review = typeof competencyReviews.$inferSelect;
type Employee = typeof employees.$inferSelect;
const openStates = ["draft", "self_submitted", "reviewer_submitted"] as const;
const notFound = () => new CapabilityError(404, "not_found", "Record not found");
const conflict = (code: string, message: string) => new CapabilityError(409, code, message);
const now = () => {
  const value = new Date();
  value.setUTCMilliseconds(0);
  return value;
};
const identity = (row: Employee | undefined) =>
  row
    ? {
        id: row.id,
        username: row.namecode,
        securityRole: row.securityRole as SecurityRole | null,
        disabled: row.disabled,
      }
    : undefined;
const participant = (row: Employee | undefined) =>
  row ? { id: row.id, firstName: row.firstName, lastName: row.lastName } : null;
const available = (row: Employee | undefined) =>
  !!row &&
  !row.disabled &&
  hasPermission(row.securityRole as SecurityRole | null, "view:capability");
function routingBlockers(row: Review, people: Employee[]): ReviewRoutingBlocker[] {
  if (!openStates.includes(row.state as (typeof openStates)[number])) return [];
  const blockers: ReviewRoutingBlocker[] = [];
  if (!available(people.find((p) => p.id === row.employeeId))) blockers.push("subject_unavailable");
  if (row.reviewerEmployeeId === null) blockers.push("line_manager_missing");
  else if (!available(people.find((p) => p.id === row.reviewerEmployeeId)))
    blockers.push("line_manager_unavailable");
  if (row.approverEmployeeId === null) blockers.push("discipline_lead_missing");
  else if (!available(people.find((p) => p.id === row.approverEmployeeId)))
    blockers.push("discipline_lead_unavailable");
  const ids = [row.employeeId, row.reviewerEmployeeId, row.approverEmployeeId].filter(
    (id) => id !== null
  );
  if (new Set(ids).size !== ids.length) blockers.push("participant_conflict");
  return blockers;
}
async function actorFrom(connection: Reader, username: string) {
  return resolveCapabilityActor(username, async () =>
    identity((await connection.select().from(employees).where(eq(employees.namecode, username)))[0])
  );
}
const awardProjection = (
  row: typeof employeeCompetencyAwards.$inferSelect,
  primary: number | null
): CapabilityAward => ({
  id: row.id,
  employeeId: row.employeeId,
  competencyId: row.competencyId,
  reviewId: row.reviewId,
  awardedAt: row.awardedAt.toISOString(),
  awardedByEmployeeId: row.awardedByEmployeeId,
  revokedAt: row.revokedAt?.toISOString() ?? null,
  version: row.version,
  primary: !row.revokedAt && row.competencyId === primary,
});
// Internal metadata projection only: callers must first select authorised rows
// on this same snapshot connection. This does not grant private-review access.
export async function capabilityReviewSummaries(
  connection: Reader,
  rows: Review[]
): Promise<CapabilityReviewSummary[]> {
  if (!rows.length) return [];
  const frameworkIds = [...new Set(rows.map((row) => row.frameworkVersionId))];
  const participantIds = [
    ...new Set(
      rows
        .flatMap((row) => [row.employeeId, row.reviewerEmployeeId, row.approverEmployeeId])
        .filter((id): id is number => id !== null)
    ),
  ];
  const definitions = await connection
    .select()
    .from(competencyFrameworkVersions)
    .where(inArray(competencyFrameworkVersions.id, frameworkIds));
  const people = await connection
    .select()
    .from(employees)
    .where(inArray(employees.id, participantIds));
  const definitionById = new Map(definitions.map((definition) => [definition.id, definition]));
  const personById = new Map(people.map((person) => [person.id, person]));
  return rows.map((row) => {
    const definition = definitionById.get(row.frameworkVersionId);
    if (!definition) throw notFound();
    const person = (id: number | null) => (id === null ? undefined : personById.get(id));
    const participants = [
      person(row.employeeId),
      person(row.reviewerEmployeeId),
      person(row.approverEmployeeId),
    ].filter((person): person is Employee => person !== undefined);
    const blockers = routingBlockers(row, participants);
    return {
      id: row.id,
      employeeId: row.employeeId,
      competencyId: row.competencyId,
      reviewerEmployeeId: row.reviewerEmployeeId,
      approverEmployeeId: row.approverEmployeeId,
      frameworkVersionId: row.frameworkVersionId,
      version: row.version,
      state: row.state,
      subject: participant(person(row.employeeId))!,
      reviewer: participant(person(row.reviewerEmployeeId)),
      approver: participant(person(row.approverEmployeeId)),
      competencyName: definition.snapshot.competencyName,
      disciplineId: definition.snapshot.disciplineId,
      disciplineName: definition.snapshot.disciplineName,
      routingBlockers: blockers,
      nextActor: blockers.length
        ? "routing"
        : row.state === "draft"
          ? "subject"
          : row.state === "self_submitted"
            ? "reviewer"
            : row.state === "reviewer_submitted"
              ? "approver"
              : null,
    };
  });
}
async function summary(connection: Reader, row: Review): Promise<CapabilityReviewSummary> {
  return (await capabilityReviewSummaries(connection, [row]))[0]!;
}
async function detail(
  connection: Reader,
  actor: CapabilityActor,
  row: Review
): Promise<CapabilityReviewDetail> {
  requireReviewParticipant(actor, row);
  const projected = projectCapabilityReview(
    actor,
    row,
    await connection
      .select()
      .from(competencyAssessments)
      .where(eq(competencyAssessments.reviewId, row.id))
  );
  const [definition] = await connection
    .select()
    .from(competencyFrameworkVersions)
    .where(eq(competencyFrameworkVersions.id, row.frameworkVersionId));
  if (!definition) throw notFound();
  const [subject] = await connection
    .select()
    .from(employees)
    .where(eq(employees.id, row.employeeId));
  const awards = await connection
    .select()
    .from(employeeCompetencyAwards)
    .where(eq(employeeCompetencyAwards.employeeId, row.employeeId))
    .orderBy(asc(employeeCompetencyAwards.id));
  const primary = subject!.competencyId;
  const [snapshot] = await enrichFrameworkSnapshots(connection, [definition.snapshot]);
  return {
    ...projected,
    ...(await summary(connection, row)),
    framework: { id: definition.id, revision: definition.revision, snapshot: snapshot! },
    selfAssessment: projected.assessments.find((a) => a.phase === "self") ?? null,
    reviewerAssessment: projected.assessments.find((a) => a.phase === "reviewer") ?? null,
    approverAssessment: projected.assessments.find((a) => a.phase === "approver") ?? null,
    selfSubmittedAt: row.selfSubmittedAt?.toISOString() ?? null,
    reviewerSubmittedAt: row.reviewerSubmittedAt?.toISOString() ?? null,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decisionReason: row.decisionReason,
    belowTargetCriterionIds: [...row.belowTargetCriterionIds],
    award: awards.find((a) => a.reviewId === row.id)
      ? awardProjection(
          awards.find((a) => a.reviewId === row.id)!,
          primary
        )
      : null,
    activeAwards: awards.filter((a) => !a.revokedAt).map((a) => awardProjection(a, primary)),
    primaryCompetencyId: primary,
  };
}
export type CapabilityReviewStore = ReturnType<typeof createCapabilityReviewStore>;
export function createCapabilityReviewStore(database: Database = db) {
  /** Routing-only prefetch, then employee PKs ascending -> discipline -> competency
   * -> review -> assessment/award. Abort drift; no late/global employee locks. */
  async function reviewWrite(
    id: number,
    username: string,
    run: (
      tx: Transaction,
      row: Review,
      actor: CapabilityActor,
      people: Employee[],
      discipline: typeof disciplines.$inferSelect
    ) => Promise<void>,
    extraIds: number[] = []
  ) {
    return database.transaction(
      async (tx) => {
        const initialActor = await actorFrom(tx, username);
        const [before] = await tx
          .select({
            employeeId: competencyReviews.employeeId,
            competencyId: competencyReviews.competencyId,
            reviewerEmployeeId: competencyReviews.reviewerEmployeeId,
            approverEmployeeId: competencyReviews.approverEmployeeId,
          })
          .from(competencyReviews)
          .where(eq(competencyReviews.id, id));
        requireReviewParticipant(initialActor, before);
        const reference = before;
        const [scope] = await tx
          .select()
          .from(competencies)
          .where(eq(competencies.id, reference.competencyId));
        if (!scope) throw notFound();
        const [routing] = await tx
          .select()
          .from(disciplines)
          .where(eq(disciplines.id, scope.disciplineId));
        if (!routing) throw notFound();
        const ids = [
          ...new Set(
            [
              initialActor.employeeId,
              reference.employeeId,
              reference.reviewerEmployeeId,
              reference.approverEmployeeId,
              routing.leadEmployeeId,
              ...extraIds,
            ].filter((n): n is number => n !== null)
          ),
        ].sort((a, b) => a - b);
        const people = await tx
          .select()
          .from(employees)
          .where(inArray(employees.id, ids))
          .orderBy(asc(employees.id))
          .for("update");
        const actor = await resolveCapabilityActor(username, async () =>
          identity(people.find((p) => p.id === initialActor.employeeId))
        );
        const [discipline] = await tx
          .select()
          .from(disciplines)
          .where(eq(disciplines.id, scope.disciplineId))
          .for("update");
        const [competency] = await tx
          .select()
          .from(competencies)
          .where(eq(competencies.id, reference.competencyId))
          .for("update");
        const [row] = await tx
          .select()
          .from(competencyReviews)
          .where(eq(competencyReviews.id, id))
          .for("update");
        requireReviewParticipant(actor, row);
        if (
          !discipline ||
          !competency ||
          competency.disciplineId !== discipline.id ||
          row.employeeId !== reference.employeeId ||
          row.competencyId !== reference.competencyId ||
          row.reviewerEmployeeId !== reference.reviewerEmployeeId ||
          row.approverEmployeeId !== reference.approverEmployeeId ||
          discipline.leadEmployeeId !== routing.leadEmployeeId
        )
          throw conflict("routing_changed", "Routing changed; refresh and retry");
        await run(tx, row, actor, people, discipline);
        const [updated] = await tx
          .select()
          .from(competencyReviews)
          .where(eq(competencyReviews.id, id));
        return detail(tx, actor, updated!);
      },
      { isolationLevel: "read committed" }
    );
  }
  function checkVersion(row: { version: number }, version: number) {
    if (row.version !== version)
      throw conflict(
        "stale_version",
        "Refresh and compare before saving; your entered text has not been applied"
      );
  }
  function requireState(row: Review, states: readonly Review["state"][]) {
    if (!states.includes(row.state))
      throw conflict(
        "invalid_state",
        "This review no longer permits that action; submitted assessments cannot be reopened"
      );
  }
  function requireRouting(
    row: Review,
    people: Employee[],
    discipline: typeof disciplines.$inferSelect
  ) {
    if (
      !distinctReviewParticipants(row) ||
      routingBlockers(row, people).length ||
      discipline.leadEmployeeId !== row.approverEmployeeId
    )
      throw conflict(
        "routing_blocked",
        "Three distinct active app-enabled participants and the current discipline lead are required"
      );
  }
  async function saveAssessment(
    id: number,
    value: unknown,
    username: string,
    phase: AssessmentPhase
  ) {
    const body = inputObject(value, ["answers", "version"]);
    const version = positiveInteger(body.version);
    return reviewWrite(id, username, async (tx, row, actor, people, discipline) => {
      const authorId =
        phase === "self"
          ? row.employeeId
          : phase === "reviewer"
            ? row.reviewerEmployeeId
            : row.approverEmployeeId;
      if (
        actor.employeeId !== authorId ||
        (phase === "approver" && actor.employeeId !== discipline.leadEmployeeId)
      )
        throw notFound();
      checkVersion(row, version);
      requireState(row, [
        phase === "self" ? "draft" : phase === "reviewer" ? "self_submitted" : "reviewer_submitted",
      ]);
      if (phase === "approver") requireRouting(row, people, discipline);
      const [framework] = await tx
        .select()
        .from(competencyFrameworkVersions)
        .where(eq(competencyFrameworkVersions.id, row.frameworkVersionId));
      const answers = assessmentAnswers(body.answers, framework!.snapshot, false);
      const [assessment] = await tx
        .select()
        .from(competencyAssessments)
        .where(
          and(
            eq(competencyAssessments.reviewId, id),
            eq(competencyAssessments.phase, phase),
            isNull(competencyAssessments.supersededAt)
          )
        )
        .for("update");
      if (assessment) {
        if (assessment.submittedAt || assessment.authorEmployeeId !== actor.employeeId)
          throw conflict("assessment_frozen", "Submitted assessments are immutable");
        await tx
          .update(competencyAssessments)
          .set({ answers, version: assessment.version + 1, updatedAt: now() })
          .where(eq(competencyAssessments.id, assessment.id));
      } else {
        const [previous] =
          phase === "approver"
            ? await tx
                .select({ attempt: competencyAssessments.attempt })
                .from(competencyAssessments)
                .where(
                  and(
                    eq(competencyAssessments.reviewId, id),
                    eq(competencyAssessments.phase, phase)
                  )
                )
                .orderBy(desc(competencyAssessments.attempt))
                .limit(1)
            : [];
        await tx.insert(competencyAssessments).values({
          reviewId: id,
          phase,
          attempt: (previous?.attempt ?? 0) + 1,
          authorEmployeeId: actor.employeeId,
          answers,
          createdByEmployeeId: actor.employeeId,
        });
      }
      await tx
        .update(competencyReviews)
        .set({ version: version + 1, updatedAt: now() })
        .where(eq(competencyReviews.id, id));
      await tx.insert(auditEvents).values({
        entityType: "competency_review",
        entityId: id,
        action: `${phase}_draft_saved`,
        changedBy: username,
        changedByEmployeeId: actor.employeeId,
        details: { version: version + 1 },
      });
    });
  }
  async function submitAssessment(
    id: number,
    value: unknown,
    username: string,
    phase: "self" | "reviewer"
  ) {
    const { version } = versionBody(value);
    return reviewWrite(id, username, async (tx, row, actor, people, discipline) => {
      if (actor.employeeId !== (phase === "self" ? row.employeeId : row.reviewerEmployeeId))
        throw notFound();
      checkVersion(row, version);
      requireState(row, [phase === "self" ? "draft" : "self_submitted"]);
      requireRouting(row, people, discipline);
      const [framework] = await tx
        .select()
        .from(competencyFrameworkVersions)
        .where(eq(competencyFrameworkVersions.id, row.frameworkVersionId));
      const [assessment] = await tx
        .select()
        .from(competencyAssessments)
        .where(
          and(
            eq(competencyAssessments.reviewId, id),
            eq(competencyAssessments.phase, phase),
            isNull(competencyAssessments.supersededAt)
          )
        )
        .for("update");
      assessmentAnswers(assessment?.answers ?? [], framework!.snapshot, true);
      if (!assessment || assessment.submittedAt || assessment.authorEmployeeId !== actor.employeeId)
        throw conflict("assessment_frozen", "A current authored draft is required");
      const submittedAt = now();
      await tx
        .update(competencyAssessments)
        .set({ submittedAt, updatedAt: submittedAt, version: assessment.version + 1 })
        .where(eq(competencyAssessments.id, assessment.id));
      await tx
        .update(competencyReviews)
        .set({
          state: phase === "self" ? "self_submitted" : "reviewer_submitted",
          ...(phase === "self"
            ? { selfSubmittedAt: submittedAt }
            : { reviewerSubmittedAt: submittedAt }),
          updatedAt: submittedAt,
          version: version + 1,
        })
        .where(eq(competencyReviews.id, id));
      await tx.insert(auditEvents).values({
        entityType: "competency_review",
        entityId: id,
        action: `${phase}_submitted`,
        changedBy: username,
        changedByEmployeeId: actor.employeeId,
        details: { assessmentId: assessment.id, version: version + 1 },
      });
    });
  }
  return {
    submitSelf: (id: number, value: unknown, username: string) =>
      submitAssessment(id, value, username, "self"),
    async eligibleReviewers(
      id: number,
      query: unknown,
      username: string
    ): Promise<CapabilityEmployeeChoice[]> {
      const name = plainText(query, 80, true);
      if (name.length < 2) return invalidInput();
      return database.transaction(
        async (tx) => {
          const actor = await actorFrom(tx, username);
          const [row] = await tx
            .select()
            .from(competencyReviews)
            .where(eq(competencyReviews.id, id));
          if (!row || row.approverEmployeeId !== actor.employeeId) throw notFound();
          const [scope] = await tx
            .select()
            .from(competencies)
            .where(eq(competencies.id, row.competencyId));
          if (!scope) throw notFound();
          const [discipline] = await tx
            .select()
            .from(disciplines)
            .where(eq(disciplines.id, scope.disciplineId));
          if (discipline?.leadEmployeeId !== actor.employeeId) throw notFound();
          requireState(row, ["draft", "self_submitted"]);
          if (
            row.approverEmployeeId === row.employeeId ||
            row.approverEmployeeId === row.reviewerEmployeeId
          )
            throw conflict(
              "routing_blocked",
              "Change the conflicted discipline lead appointment first"
            );
          const submitted = await tx
            .select({ id: competencyAssessments.id })
            .from(competencyAssessments)
            .where(
              and(
                eq(competencyAssessments.reviewId, id),
                eq(competencyAssessments.phase, "reviewer"),
                sql`${competencyAssessments.submittedAt} is not null`
              )
            )
            .limit(1);
          if (submitted.length)
            throw conflict("assessment_frozen", "Reviewer submission prevents reassignment");
          const terms = name.split(/\s+/).map((term) => `%${term.replace(/[!%_]/g, "!$&")}%`);
          const people = await tx
            .select({
              id: employees.id,
              firstName: employees.firstName,
              lastName: employees.lastName,
              securityRole: employees.securityRole,
            })
            .from(employees)
            .where(
              and(
                eq(employees.disabled, false),
                inArray(employees.securityRole, [...roleOrder]),
                notInArray(
                  employees.id,
                  [row.employeeId, row.approverEmployeeId, row.reviewerEmployeeId].filter(
                    (id): id is number => id !== null
                  )
                ),
                ...terms.map((term) =>
                  or(
                    sql`${employees.firstName} like ${term} escape '!'`,
                    sql`${employees.lastName} like ${term} escape '!'`
                  )
                )
              )
            )
            .orderBy(asc(employees.lastName), asc(employees.firstName), asc(employees.id))
            .limit(20);
          return people
            .filter((person) =>
              hasPermission(person.securityRole as SecurityRole | null, "view:capability")
            )
            .map((person) => ({ id: person.id, name: `${person.firstName} ${person.lastName}` }));
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async revocationContext(
      id: number,
      version: number,
      username: string
    ): Promise<CapabilityRevocationContext> {
      return database.transaction(
        async (tx) => {
          const actor = await actorFrom(tx, username);
          const [award] = await tx
            .select()
            .from(employeeCompetencyAwards)
            .where(eq(employeeCompetencyAwards.id, id));
          if (!award) throw notFound();
          const [scope] = await tx
            .select()
            .from(competencies)
            .where(eq(competencies.id, award.competencyId));
          if (!scope) throw notFound();
          const [discipline] = await tx
            .select()
            .from(disciplines)
            .where(eq(disciplines.id, scope.disciplineId));
          if (discipline?.leadEmployeeId !== actor.employeeId) throw notFound();
          checkVersion(award, version);
          if (award.revokedAt)
            throw conflict("award_revoked", "This award has already been revoked");
          const [subject] = await tx
            .select({ competencyId: employees.competencyId })
            .from(employees)
            .where(eq(employees.id, award.employeeId));
          if (!subject) throw notFound();
          const replacements = await tx
            .select({
              id: employeeCompetencyAwards.id,
              competencyName: competencies.name,
              disciplineName: disciplines.name,
            })
            .from(employeeCompetencyAwards)
            .innerJoin(competencies, eq(competencies.id, employeeCompetencyAwards.competencyId))
            .innerJoin(disciplines, eq(disciplines.id, competencies.disciplineId))
            .where(
              and(
                eq(employeeCompetencyAwards.employeeId, award.employeeId),
                isNull(employeeCompetencyAwards.revokedAt),
                ne(employeeCompetencyAwards.id, id)
              )
            )
            .orderBy(asc(employeeCompetencyAwards.id));
          return {
            awardId: id,
            version: award.version,
            primary: subject.competencyId === award.competencyId,
            replacements,
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    submitReviewer: (id: number, value: unknown, username: string) =>
      submitAssessment(id, value, username, "reviewer"),
    saveSelf: (id: number, value: unknown, username: string) =>
      saveAssessment(id, value, username, "self"),
    saveReviewer: (id: number, value: unknown, username: string) =>
      saveAssessment(id, value, username, "reviewer"),
    saveApprover: (id: number, value: unknown, username: string) =>
      saveAssessment(id, value, username, "approver"),
    async withdrawReview(id: number, value: unknown, username: string) {
      const { version } = versionBody(value);
      return reviewWrite(id, username, async (tx, row, actor) => {
        if (actor.employeeId !== row.employeeId) throw notFound();
        checkVersion(row, version);
        requireState(row, openStates);
        await tx
          .update(competencyReviews)
          .set({ state: "withdrawn", version: version + 1, updatedAt: now() })
          .where(eq(competencyReviews.id, id));
        await tx.insert(auditEvents).values({
          entityType: "competency_review",
          entityId: id,
          action: "review_withdrawn",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: { beforeState: row.state, version: version + 1 },
        });
      });
    },
    async revokeAward(id: number, value: unknown, username: string) {
      const body = inputObject(value, ["reason", "replacementAwardId", "version"]);
      const version = positiveInteger(body.version);
      const reason = plainText(body.reason, 4000, true);
      const replacementAwardId =
        body.replacementAwardId === null ? null : positiveInteger(body.replacementAwardId);
      return database.transaction(
        async (tx) => {
          const initialActor = await actorFrom(tx, username);
          const [reference] = await tx
            .select()
            .from(employeeCompetencyAwards)
            .where(eq(employeeCompetencyAwards.id, id));
          if (!reference) throw notFound();
          const [scope] = await tx
            .select()
            .from(competencies)
            .where(eq(competencies.id, reference.competencyId));
          if (!scope) throw notFound();
          const [routing] = await tx
            .select()
            .from(disciplines)
            .where(eq(disciplines.id, scope.disciplineId));
          if (!routing || routing.leadEmployeeId !== initialActor.employeeId) throw notFound();
          const ids = [...new Set([initialActor.employeeId, reference.employeeId])].sort(
            (a, b) => a - b
          );
          const people = await tx
            .select()
            .from(employees)
            .where(inArray(employees.id, ids))
            .orderBy(asc(employees.id))
            .for("update");
          const actor = await resolveCapabilityActor(username, async () =>
            identity(people.find((p) => p.id === initialActor.employeeId))
          );
          const subject = people.find((p) => p.id === reference.employeeId)!;
          const [discipline] = await tx
            .select()
            .from(disciplines)
            .where(eq(disciplines.id, scope.disciplineId))
            .for("update");
          const [competency] = await tx
            .select()
            .from(competencies)
            .where(eq(competencies.id, reference.competencyId))
            .for("update");
          if (discipline?.leadEmployeeId !== actor.employeeId) throw notFound();
          if (!competency || competency.disciplineId !== discipline.id)
            throw conflict("routing_changed", "Qualification scope changed; refresh and retry");
          if (reference.reviewId !== null)
            await tx
              .select({ id: competencyReviews.id })
              .from(competencyReviews)
              .where(eq(competencyReviews.id, reference.reviewId))
              .for("update");
          const awards = await tx
            .select()
            .from(employeeCompetencyAwards)
            .where(eq(employeeCompetencyAwards.employeeId, subject.id))
            .orderBy(asc(employeeCompetencyAwards.id))
            .for("update");
          const award = awards.find((a) => a.id === id);
          if (!award) throw notFound();
          checkVersion(award, version);
          if (award.revokedAt)
            throw conflict("award_revoked", "This award has already been revoked");
          const remaining = awards.filter((a) => !a.revokedAt && a.id !== id);
          let primaryCompetencyId = subject.competencyId;
          if (subject.competencyId === award.competencyId) {
            const replacement = remaining.find((a) => a.id === replacementAwardId);
            if (
              (remaining.length && !replacement) ||
              (!remaining.length && replacementAwardId !== null)
            )
              throw conflict(
                "replacement_required",
                "Select another active held award, or clear only when no awards remain"
              );
            primaryCompetencyId = replacement?.competencyId ?? null;
            await tx
              .update(employees)
              .set({ competencyId: primaryCompetencyId })
              .where(eq(employees.id, subject.id));
          } else if (replacementAwardId !== null)
            throw conflict(
              "primary_unchanged",
              "Revoking a nonprimary award cannot change primary recognition"
            );
          const revokedAt = now();
          await tx
            .update(employeeCompetencyAwards)
            .set({
              revokedAt,
              revokedByEmployeeId: actor.employeeId,
              revocationReason: reason,
              updatedAt: revokedAt,
              version: version + 1,
            })
            .where(eq(employeeCompetencyAwards.id, id));
          await tx.insert(auditEvents).values({
            entityType: "competency_award",
            entityId: id,
            action: "award_revoked",
            changedBy: username,
            changedByEmployeeId: actor.employeeId,
            details: {
              employeeId: subject.id,
              competencyId: award.competencyId,
              replacementAwardId,
              version: version + 1,
            },
          });
          return {
            award: awardProjection(
              { ...award, revokedAt, version: version + 1 },
              primaryCompetencyId
            ),
            activeAwards: remaining.map((a) => awardProjection(a, primaryCompetencyId)),
            primaryCompetencyId,
          };
        },
        { isolationLevel: "read committed" }
      );
    },
    async decideReview(id: number, value: unknown, username: string) {
      const body = inputObject(value, ["decision", "reason", "makePrimary", "version"]);
      const version = positiveInteger(body.version);
      const reason = plainText(body.reason, 4000);
      if (
        (body.decision !== "approve" && body.decision !== "reject") ||
        (body.decision === "approve" && typeof body.makePrimary !== "boolean") ||
        (body.makePrimary !== undefined && typeof body.makePrimary !== "boolean")
      )
        return invalidInput();
      const decision = body.decision;
      const makePrimary = body.makePrimary === true;
      if (decision === "reject" && !reason) return invalidInput();
      return reviewWrite(id, username, async (tx, row, actor, people, discipline) => {
        if (
          actor.employeeId !== row.approverEmployeeId ||
          actor.employeeId !== discipline.leadEmployeeId
        )
          throw notFound();
        checkVersion(row, version);
        requireState(row, ["reviewer_submitted"]);
        requireRouting(row, people, discipline);
        const [framework] = await tx
          .select()
          .from(competencyFrameworkVersions)
          .where(eq(competencyFrameworkVersions.id, row.frameworkVersionId));
        const [assessment] = await tx
          .select()
          .from(competencyAssessments)
          .where(
            and(
              eq(competencyAssessments.reviewId, id),
              eq(competencyAssessments.phase, "reviewer"),
              isNull(competencyAssessments.supersededAt)
            )
          )
          .for("update");
        if (!assessment?.submittedAt || assessment.authorEmployeeId !== row.reviewerEmployeeId)
          throw conflict(
            "assessment_incomplete",
            "A complete submitted reviewer assessment is required"
          );
        assessmentAnswers(assessment.answers, framework!.snapshot, true);
        const [finalAssessment] = await tx
          .select()
          .from(competencyAssessments)
          .where(
            and(
              eq(competencyAssessments.reviewId, id),
              eq(competencyAssessments.phase, "approver"),
              isNull(competencyAssessments.supersededAt)
            )
          )
          .for("update");
        if (
          !finalAssessment ||
          finalAssessment.submittedAt ||
          finalAssessment.authorEmployeeId !== actor.employeeId
        )
          throw conflict("assessment_incomplete", "A saved discipline lead assessment is required");
        assessmentAnswers(finalAssessment.answers, framework!.snapshot, true);
        const assessed = assessReviewerAnswers(framework!.snapshot, finalAssessment.answers);
        if (!assessed.complete)
          throw conflict(
            "assessment_incomplete",
            "Every framework criterion must have a valid discipline lead rating"
          );
        if (decision === "approve" && assessed.belowTargetCriterionIds.length && !reason)
          throw conflict(
            "justification_required",
            "Explicit justification is required to approve below target"
          );
        const decidedAt = now();
        await tx
          .update(competencyAssessments)
          .set({
            submittedAt: decidedAt,
            updatedAt: decidedAt,
            version: finalAssessment.version + 1,
          })
          .where(eq(competencyAssessments.id, finalAssessment.id));
        await tx.insert(auditEvents).values({
          entityType: "competency_review",
          entityId: id,
          action: "approver_submitted",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: { assessmentId: finalAssessment.id, version: version + 1 },
        });
        if (decision === "reject") {
          await tx
            .update(competencyReviews)
            .set({
              state: "rejected",
              decidedAt,
              decidedByEmployeeId: actor.employeeId,
              decisionReason: reason,
              belowTargetCriterionIds: assessed.belowTargetCriterionIds,
              version: version + 1,
              updatedAt: decidedAt,
            })
            .where(eq(competencyReviews.id, id));
          await tx.insert(auditEvents).values({
            entityType: "competency_review",
            entityId: id,
            action: "review_rejected",
            changedBy: username,
            changedByEmployeeId: actor.employeeId,
            details: {
              employeeId: row.employeeId,
              competencyId: row.competencyId,
              version: version + 1,
            },
          });
          return;
        }
        const awards = await tx
          .select()
          .from(employeeCompetencyAwards)
          .where(
            and(
              eq(employeeCompetencyAwards.employeeId, row.employeeId),
              isNull(employeeCompetencyAwards.revokedAt)
            )
          )
          .orderBy(asc(employeeCompetencyAwards.id))
          .for("update");
        if (awards.some((a) => a.competencyId === row.competencyId))
          throw conflict("already_recognised", "This exact qualification is already recognised");
        const [{ id: awardId }] = await tx
          .insert(employeeCompetencyAwards)
          .values({
            employeeId: row.employeeId,
            competencyId: row.competencyId,
            reviewId: id,
            awardedAt: decidedAt,
            awardedByEmployeeId: actor.employeeId,
            createdByEmployeeId: actor.employeeId,
          })
          .returning({ id: employeeCompetencyAwards.id });
        if (!awards.length || makePrimary)
          await tx
            .update(employees)
            .set({ competencyId: row.competencyId })
            .where(eq(employees.id, row.employeeId));
        await tx
          .update(competencyReviews)
          .set({
            state: "approved",
            decidedAt,
            decidedByEmployeeId: actor.employeeId,
            decisionReason: reason || null,
            belowTargetCriterionIds: assessed.belowTargetCriterionIds,
            updatedAt: decidedAt,
            version: version + 1,
          })
          .where(eq(competencyReviews.id, id));
        await tx.insert(auditEvents).values({
          entityType: "competency_review",
          entityId: id,
          action: "review_approved",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: {
            employeeId: row.employeeId,
            competencyId: row.competencyId,
            awardId,
            makePrimary: !awards.length || makePrimary,
            version: version + 1,
          },
        });
      });
    },
    async reassignReview(id: number, value: unknown, username: string) {
      const body = inputObject(value, ["reviewerEmployeeId", "reason", "version"]);
      const version = positiveInteger(body.version);
      const reviewerEmployeeId = positiveInteger(body.reviewerEmployeeId);
      const reason = plainText(body.reason, 4000, true);
      return reviewWrite(
        id,
        username,
        async (tx, row, actor, people, discipline) => {
          if (
            row.approverEmployeeId !== actor.employeeId ||
            discipline.leadEmployeeId !== actor.employeeId
          )
            throw notFound();
          checkVersion(row, version);
          requireState(row, ["draft", "self_submitted"]);
          // Reassignment cannot repair a conflicted lead appointment. Change the
          // appointment first; otherwise replacing its conflicting reviewer would
          // create an unapproved delegate-style bypass.
          if (
            row.approverEmployeeId === row.employeeId ||
            row.approverEmployeeId === row.reviewerEmployeeId
          )
            throw conflict(
              "routing_blocked",
              "Change the conflicted discipline lead appointment first"
            );
          if (
            reviewerEmployeeId === row.employeeId ||
            reviewerEmployeeId === row.approverEmployeeId ||
            !available(people.find((p) => p.id === reviewerEmployeeId))
          )
            throw conflict("invalid_reviewer", "Select a distinct active app-enabled reviewer");
          if (reviewerEmployeeId === row.reviewerEmployeeId)
            throw conflict("reviewer_unchanged", "Select a different reviewer");
          const attempts = await tx
            .select()
            .from(competencyAssessments)
            .where(
              and(
                eq(competencyAssessments.reviewId, id),
                eq(competencyAssessments.phase, "reviewer")
              )
            )
            .orderBy(asc(competencyAssessments.attempt))
            .for("update");
          if (attempts.some((a) => a.submittedAt))
            throw conflict("assessment_frozen", "Reviewer submission prevents reassignment");
          const changedAt = now();
          for (const attempt of attempts.filter((a) => !a.supersededAt))
            await tx
              .update(competencyAssessments)
              .set({ supersededAt: changedAt, updatedAt: changedAt, version: attempt.version + 1 })
              .where(eq(competencyAssessments.id, attempt.id));
          await tx.insert(competencyAssessments).values({
            reviewId: id,
            phase: "reviewer",
            authorEmployeeId: reviewerEmployeeId,
            attempt: (attempts.at(-1)?.attempt ?? 0) + 1,
            createdByEmployeeId: actor.employeeId,
          });
          await tx
            .update(competencyReviews)
            .set({ reviewerEmployeeId, version: version + 1, updatedAt: changedAt })
            .where(eq(competencyReviews.id, id));
          // Keep routing provenance in the review-scoped audit, never employee
          // history or public review summaries. It contains no assessment answers.
          await tx.insert(auditEvents).values({
            entityType: "competency_review",
            entityId: id,
            action: "reviewer_reassigned",
            changedBy: username,
            changedByEmployeeId: actor.employeeId,
            details: {
              beforeReviewerEmployeeId: row.reviewerEmployeeId,
              reviewerEmployeeId,
              reason,
              version: version + 1,
            },
          });
        },
        [reviewerEmployeeId]
      );
    },
    async createReview(value: unknown, username: string) {
      const body = inputObject(value, ["competencyId"]);
      const competencyId = positiveInteger(body.competencyId);
      return database.transaction(
        async (tx) => {
          const actor = await actorFrom(tx, username);
          const [before] = await tx
            .select()
            .from(employees)
            .where(eq(employees.id, actor.employeeId));
          const [scope] = await tx
            .select()
            .from(competencies)
            .where(eq(competencies.id, competencyId));
          if (!scope) throw notFound();
          const [routing] = await tx
            .select()
            .from(disciplines)
            .where(eq(disciplines.id, scope.disciplineId));
          if (!routing) throw notFound();
          const ids = [
            ...new Set(
              [actor.employeeId, before!.lineManagerId, routing.leadEmployeeId].filter(
                (id): id is number => id !== null
              )
            ),
          ].sort((a, b) => a - b);
          const people = await tx
            .select()
            .from(employees)
            .where(inArray(employees.id, ids))
            .orderBy(asc(employees.id))
            .for("update");
          const subject = people.find((p) => p.id === actor.employeeId)!;
          await resolveCapabilityActor(username, async () => identity(subject));
          const [discipline] = await tx
            .select()
            .from(disciplines)
            .where(eq(disciplines.id, scope.disciplineId))
            .for("update");
          const [competency] = await tx
            .select()
            .from(competencies)
            .where(eq(competencies.id, competencyId))
            .for("update");
          if (
            !discipline ||
            !competency ||
            competency.disciplineId !== discipline.id ||
            subject.lineManagerId !== before!.lineManagerId ||
            discipline.leadEmployeeId !== routing.leadEmployeeId
          )
            throw conflict("routing_changed", "Routing changed; refresh and retry");
          const [held] = await tx
            .select({ id: employeeCompetencyAwards.id })
            .from(employeeCompetencyAwards)
            .where(
              and(
                eq(employeeCompetencyAwards.employeeId, subject.id),
                eq(employeeCompetencyAwards.competencyId, competencyId),
                isNull(employeeCompetencyAwards.revokedAt)
              )
            );
          if (held)
            throw conflict(
              "already_recognised",
              "This exact qualification is already recognised; revoke it before reassessment"
            );
          const [existing] = await tx
            .select({ id: competencyReviews.id })
            .from(competencyReviews)
            .where(
              and(
                eq(competencyReviews.employeeId, subject.id),
                eq(competencyReviews.competencyId, competencyId),
                inArray(competencyReviews.state, [...openStates])
              )
            );
          if (existing)
            throw conflict(
              "active_review_exists",
              "An active review already exists for this qualification"
            );
          const [framework] = await tx
            .select()
            .from(competencyFrameworkVersions)
            .where(
              and(
                eq(competencyFrameworkVersions.competencyId, competencyId),
                ne(competencyFrameworkVersions.state, "draft")
              )
            )
            .orderBy(desc(competencyFrameworkVersions.revision))
            .limit(1)
            .for("update");
          if (!framework || framework.state !== "published")
            throw conflict("framework_not_published", "A current published framework is required");
          const [{ id }] = await tx
            .insert(competencyReviews)
            .values({
              employeeId: subject.id,
              competencyId,
              frameworkVersionId: framework.id,
              reviewerEmployeeId: subject.lineManagerId,
              approverEmployeeId: discipline.leadEmployeeId,
              createdByEmployeeId: actor.employeeId,
            })
            .returning({ id: competencyReviews.id });
          await tx.insert(auditEvents).values({
            entityType: "competency_review",
            entityId: id!,
            action: "review_created",
            changedBy: username,
            changedByEmployeeId: actor.employeeId,
            details: { employeeId: subject.id, competencyId, frameworkVersionId: framework.id },
          });
          const [row] = await tx
            .select()
            .from(competencyReviews)
            .where(eq(competencyReviews.id, id!));
          return detail(tx, actor, row!);
        },
        { isolationLevel: "read committed" }
      );
    },
    async getReview(id: number, username: string) {
      return database.transaction(
        async (tx) => {
          const actor = await actorFrom(tx, username);
          const [row] = await tx
            .select()
            .from(competencyReviews)
            .where(eq(competencyReviews.id, id));
          requireReviewParticipant(actor, row);
          return detail(tx, actor, row);
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async listReviews(username: string) {
      return database.transaction(
        async (tx) => {
          const actor = await actorFrom(tx, username);
          const rows = await tx
            .select()
            .from(competencyReviews)
            .where(
              or(
                eq(competencyReviews.employeeId, actor.employeeId),
                eq(competencyReviews.reviewerEmployeeId, actor.employeeId),
                eq(competencyReviews.approverEmployeeId, actor.employeeId)
              )
            )
            .orderBy(desc(competencyReviews.id));
          return capabilityReviewSummaries(tx, rows);
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
  };
}
