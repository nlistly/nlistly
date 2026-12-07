import { and, asc, eq, sql } from "drizzle-orm";
import { createGraduateFromAcceptedOffer } from "../graduates/intake.js";
import { createFromAcceptedOffer } from "../induction/intake.js";
import {
  HIRED_STATE,
  OFFER_STATE,
  REJECTED_OFFER_STATE,
  canRecordOfferOutcome,
  isCalendarDate,
  type SecurityRole,
  type OfferDetails,
  type OfferEventInput,
} from "@nlistly/shared";
import {
  applicantProfiles,
  auditEvents,
  employees,
  offerEvents,
  offerReads,
  rarApplicants,
  rars,
  workflowStates,
} from "../schema.js";
import { db as productionDb } from "../index.js";
import {
  currentOperationalScope,
  operationalApplicationPredicate,
  operationalRarPredicate,
  operationalTransaction,
} from "../scope/operationalScope.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
export type OfferStore = {
  get(id: number): Promise<OfferDetails | undefined>;
  record(id: number, input: OfferEventInput, username: string): Promise<void | undefined>;
  markRead(id: number, eventId: number, username: string): Promise<void>;
};
export function createOfferStore(database = productionDb): OfferStore {
  return {
    async get(id) {
      const [row] = await database
        .select({
          applicantId: rarApplicants.id,
          rarId: rarApplicants.rarId,
          firstName: applicantProfiles.firstName,
          lastName: applicantProfiles.lastName,
          workflowStateName: workflowStates.name,
        })
        .from(rarApplicants)
        .innerJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
        .innerJoin(workflowStates, eq(rarApplicants.workflowStateId, workflowStates.id))
        .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()));
      if (!row) return undefined;
      const rows = await database
        .select({
          id: offerEvents.id,
          employeeId: offerEvents.employeeId,
          kind: offerEvents.kind,
          body: offerEvents.body,
          createdAt: offerEvents.createdAt,
          firstName: employees.firstName,
          lastName: employees.lastName,
        })
        .from(offerEvents)
        .innerJoin(employees, eq(offerEvents.employeeId, employees.id))
        .where(eq(offerEvents.rarApplicantId, id))
        .orderBy(asc(offerEvents.id));
      if (
        !rows.length &&
        ![OFFER_STATE, HIRED_STATE, REJECTED_OFFER_STATE].includes(row.workflowStateName)
      )
        return undefined;
      return {
        applicantId: id,
        rarId: row.rarId,
        applicantName: `${row.firstName} ${row.lastName}`,
        workflowStateName: row.workflowStateName,
        canManage: row.workflowStateName === OFFER_STATE,
        events: rows.map(({ firstName, lastName, createdAt, ...event }) => ({
          ...event,
          authorName: `${firstName} ${lastName}`,
          createdAt: createdAt.toISOString(),
        })),
      };
    },
    async record(id, input, username) {
      await operationalTransaction(database, username, "manage:applicants", async (tx) => {
        const [identity] = await tx
          .select({ rarId: rarApplicants.rarId })
          .from(rarApplicants)
          .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()));
        if (!identity) throw new CapabilityError(404, "offer_not_found", "Offer not found.");
        const [rar] = await tx
          .select({ id: rars.id, orgUnitId: rars.orgUnitId })
          .from(rars)
          .where(and(eq(rars.id, identity.rarId), operationalRarPredicate()))
          .for("update");
        if (!rar) throw new CapabilityError(404, "offer_not_found", "Offer not found.");
        const [application] = await tx
          .select()
          .from(rarApplicants)
          .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()))
          .for("update");
        if (!application) throw new CapabilityError(404, "offer_not_found", "Offer not found.");
        const actor = currentOperationalScope()!.actorEmployeeId;
        const [employee] = await tx
          .select({ role: employees.securityRole })
          .from(employees)
          .where(eq(employees.id, actor));
        if (
          input.kind !== "message" &&
          !canRecordOfferOutcome(employee?.role as SecurityRole | null)
        ) {
          throw new CapabilityError(
            403,
            "offer_outcome_denied",
            "Only recruiters can record candidate responses. Managers can discuss terms."
          );
        }
        if (input.kind === "accepted") {
          if (!isCalendarDate(input.plannedEmploymentStartDate))
            throw new CapabilityError(
              400,
              "invalid_employment_start_date",
              "Enter a valid employment start date (YYYY-MM-DD)."
            );
        } else if (Object.hasOwn(input, "plannedEmploymentStartDate")) {
          throw new CapabilityError(
            400,
            "unexpected_employment_start_date",
            "Employment start date is only allowed for acceptance."
          );
        }
        const [retry] = await tx
          .select()
          .from(offerEvents)
          .where(
            and(
              eq(offerEvents.rarApplicantId, id),
              eq(offerEvents.employeeId, actor),
              eq(offerEvents.requestId, input.requestId)
            )
          );
        if (retry) {
          let matches = retry.kind === input.kind && retry.body === input.body;
          if (matches && input.kind === "accepted") {
            // A run's employment date can be edited independently after acceptance.
            const [original] = await tx
              .select({
                date: sql<string | null>`${auditEvents.details}->>'plannedEmploymentStartDate'`,
              })
              .from(auditEvents)
              .where(
                and(
                  eq(auditEvents.entityType, "rar_applicant"),
                  eq(auditEvents.entityId, id),
                  eq(auditEvents.action, "workflow_state_changed"),
                  sql`${auditEvents.details}->>'source' = 'offer'`,
                  sql`${auditEvents.details}->>'kind' = 'accepted'`,
                  sql`${auditEvents.details}->>'offerEventId' = ${String(retry.id)}`
                )
              );
            matches = original?.date === input.plannedEmploymentStartDate;
          }
          if (!matches)
            throw new CapabilityError(
              409,
              "offer_retry_conflict",
              "This retry ID belongs to another update."
            );
          return;
        }
        const [stage] = await tx
          .select()
          .from(workflowStates)
          .where(eq(workflowStates.id, application.workflowStateId))
          .for("share");
        if (stage?.name !== OFFER_STATE)
          throw new CapabilityError(
            409,
            "offer_closed",
            "This applicant is no longer at Offer. Reload before making another change."
          );
        const targetName =
          input.kind === "accepted"
            ? HIRED_STATE
            : input.kind === "declined"
              ? REJECTED_OFFER_STATE
              : OFFER_STATE;
        const [target] = await tx
          .select()
          .from(workflowStates)
          .where(eq(workflowStates.name, targetName))
          .for("share");
        if (!target)
          throw new CapabilityError(
            409,
            "offer_stage_missing",
            "The required workflow stage is missing."
          );
        if (targetName !== OFFER_STATE)
          await tx
            .update(rarApplicants)
            .set({ workflowStateId: target.id })
            .where(eq(rarApplicants.id, id));
        const [event] = await tx
          .insert(offerEvents)
          .values({
            rarApplicantId: id,
            employeeId: actor,
            kind: input.kind,
            body: input.body,
            requestId: input.requestId,
          })
          .returning({ id: offerEvents.id });
        if (input.kind === "accepted") {
          await createFromAcceptedOffer(tx, id, actor, username, input.plannedEmploymentStartDate);
          await createGraduateFromAcceptedOffer(tx, rar, id, actor, username);
        }
        await tx.insert(auditEvents).values({
          entityType: "rar_applicant",
          entityId: id,
          action: targetName === OFFER_STATE ? "offer_updated" : "workflow_state_changed",
          changedBy: username,
          changedByEmployeeId: actor,
          details: {
            before: { workflowState: OFFER_STATE },
            after: { workflowState: target.name },
            source: "offer",
            kind: input.kind,
            ...(input.kind === "accepted"
              ? {
                  offerEventId: event.id,
                  plannedEmploymentStartDate: input.plannedEmploymentStartDate,
                }
              : {}),
          },
        });
      });
    },
    async markRead(id, eventId, username) {
      await operationalTransaction(database, username, "manage:applicants", async (tx) => {
        const [application] = await tx
          .select({ id: rarApplicants.id })
          .from(rarApplicants)
          .where(and(eq(rarApplicants.id, id), operationalApplicationPredicate()))
          .for("update");
        if (!application) throw new CapabilityError(404, "offer_not_found", "Offer not found.");
        const [event] = await tx
          .select({ id: offerEvents.id })
          .from(offerEvents)
          .where(and(eq(offerEvents.rarApplicantId, id), eq(offerEvents.id, eventId)));
        if (!event)
          throw new CapabilityError(
            400,
            "invalid_offer_cursor",
            "The update does not belong to this offer."
          );
        await tx
          .insert(offerReads)
          .values({
            rarApplicantId: id,
            employeeId: currentOperationalScope()!.actorEmployeeId,
            lastReadEventId: eventId,
          })
          .onConflictDoUpdate({
            target: [offerReads.rarApplicantId, offerReads.employeeId],
            set: { lastReadEventId: sql`greatest(${offerReads.lastReadEventId}, ${eventId})` },
          });
      });
    },
  };
}
