import {
  operationalApplicationPredicate,
  operationalRarPredicate,
} from "../scope/operationalScope.js";
import { and, asc, count, eq, max, min, ne, sql } from "drizzle-orm";
import type {
  PipelineReport,
  ReportFunnelRow,
  ReportLocationRow,
  ReportRarAgeingRow,
  ReportRarStatusRow,
  ReportStageDurationRow,
  RarStatusStage,
  WorkflowStateSection,
} from "@nlistly/shared";
import { HIRED_STATE } from "@nlistly/shared";
import {
  auditEvents,
  locations,
  rarApplicants,
  rars,
  rarStatuses,
  roles,
  workflowStates,
} from "../schema.js";
import { db } from "../index.js";

/**
 * Use one supplied `now` throughout. Lifecycle/rejection buckets are structural;
 * only hired uses a shared state name. Derive headline totals from displayed rows.
 */
export type ReportStore = {
  pipeline: (now: Date) => Promise<PipelineReport>;
};

const DAY_MS = 24 * 60 * 60 * 1000;

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

/** Future timestamps read as today, never a negative age. */
function wholeDaysBetween(from: Date, to: Date): number {
  return Math.max(0, Math.floor((to.getTime() - from.getTime()) / DAY_MS));
}

function summarise(days: number[]): {
  averageDays: number;
  medianDays: number;
  longestDays: number;
} {
  const sorted = [...days].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    averageDays: Math.round((total / sorted.length) * 10) / 10,
    medianDays: median,
    longestDays: sorted[sorted.length - 1]!,
  };
}

async function loadRarStatuses(): Promise<ReportRarStatusRow[]> {
  const rows = await db
    .select({
      statusId: rarStatuses.id,
      statusName: rarStatuses.name,
      stage: rarStatuses.stage,
      sortOrder: rarStatuses.sortOrder,
      rarCount: count(rars.id),
      requestedQuantity: sql<string>`coalesce(sum(${rars.quantity}), 0)`,
    })
    .from(rarStatuses)
    .leftJoin(rars, and(eq(rars.statusId, rarStatuses.id), operationalRarPredicate()))
    .groupBy(rarStatuses.id, rarStatuses.name, rarStatuses.stage, rarStatuses.sortOrder)
    .orderBy(asc(rarStatuses.sortOrder));

  return rows.map((row) => ({
    statusId: row.statusId,
    statusName: row.statusName,
    stage: row.stage as RarStatusStage,
    rarCount: Number(row.rarCount),
    requestedQuantity: Number(row.requestedQuantity),
  }));
}

async function loadRarAgeing(now: Date): Promise<ReportRarAgeingRow[]> {
  const rows = await db
    .select({
      rarId: rars.id,
      req: rars.req,
      roleName: roles.name,
      locationName: locations.name,
      statusName: rarStatuses.name,
      requestedQuantity: rars.quantity,
      createdAt: rars.createdAt,
      applicantCount: count(rarApplicants.id),
    })
    .from(rars)
    .innerJoin(rarStatuses, eq(rarStatuses.id, rars.statusId))
    .leftJoin(roles, eq(roles.id, rars.roleId))
    .leftJoin(locations, eq(locations.id, rars.locationId))
    .leftJoin(rarApplicants, eq(rarApplicants.rarId, rars.id))
    .where(and(ne(rarStatuses.stage, "end"), operationalRarPredicate()))
    .groupBy(
      rars.id,
      rars.req,
      roles.name,
      locations.name,
      rarStatuses.name,
      rars.quantity,
      rars.createdAt
    )
    .orderBy(asc(rars.createdAt));

  return rows.map((row) => ({
    rarId: row.rarId,
    req: row.req,
    roleName: row.roleName,
    locationName: row.locationName,
    statusName: row.statusName,
    requestedQuantity: Number(row.requestedQuantity),
    applicantCount: Number(row.applicantCount),
    daysOpen: wholeDaysBetween(toDate(row.createdAt), now),
  }));
}

async function loadFunnel(totalApplicants: number): Promise<ReportFunnelRow[]> {
  const rows = await db
    .select({
      stateId: workflowStates.id,
      stateName: workflowStates.name,
      section: workflowStates.section,
      sortOrder: workflowStates.sortOrder,
      currentCount: count(rarApplicants.id),
    })
    .from(workflowStates)
    .leftJoin(
      rarApplicants,
      and(eq(rarApplicants.workflowStateId, workflowStates.id), operationalApplicationPredicate())
    )
    .groupBy(
      workflowStates.id,
      workflowStates.name,
      workflowStates.section,
      workflowStates.sortOrder
    )
    .orderBy(asc(workflowStates.sortOrder));

  return rows.map((row) => {
    const currentCount = Number(row.currentCount);
    return {
      stateId: row.stateId,
      stateName: row.stateName,
      section: row.section as WorkflowStateSection,
      sortOrder: row.sortOrder,
      currentCount,
      share: totalApplicants > 0 ? currentCount / totalApplicants : 0,
    };
  });
}

/**
 * Measure from the latest move, falling back to creation. Missing audit history
 * is unmeasurable and excluded, so duration counts can be lower than the funnel's.
 */
async function loadStageDurations(
  funnel: ReportFunnelRow[],
  now: Date
): Promise<ReportStageDurationRow[]> {
  const [applicantRows, moveRows, createdRows] = await Promise.all([
    db
      .select({ id: rarApplicants.id, stateId: rarApplicants.workflowStateId })
      .from(rarApplicants)
      .where(operationalApplicationPredicate()),
    db
      .select({ applicantId: auditEvents.entityId, at: max(auditEvents.changedAt) })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.entityType, "rar_applicant"),
          eq(auditEvents.action, "workflow_state_changed"),
          operationalApplicationPredicate(auditEvents.entityId)
        )
      )
      .groupBy(auditEvents.entityId),
    db
      .select({ applicantId: auditEvents.entityId, at: min(auditEvents.changedAt) })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.entityType, "rar_applicant"),
          eq(auditEvents.action, "created"),
          operationalApplicationPredicate(auditEvents.entityId)
        )
      )
      .groupBy(auditEvents.entityId),
  ]);

  const enteredAt = new Map<number, Date>();
  for (const row of createdRows) {
    if (row.at) enteredAt.set(row.applicantId, toDate(row.at));
  }
  for (const row of moveRows) {
    if (row.at) enteredAt.set(row.applicantId, toDate(row.at));
  }

  const daysByState = new Map<number, number[]>();
  for (const applicant of applicantRows) {
    const entered = enteredAt.get(applicant.id);
    if (!entered) continue;
    const days = daysByState.get(applicant.stateId) ?? [];
    days.push(wholeDaysBetween(entered, now));
    daysByState.set(applicant.stateId, days);
  }

  return funnel
    .filter((row) => (daysByState.get(row.stateId)?.length ?? 0) > 0)
    .map((row) => ({
      stateId: row.stateId,
      stateName: row.stateName,
      section: row.section,
      sortOrder: row.sortOrder,
      applicantCount: daysByState.get(row.stateId)!.length,
      ...summarise(daysByState.get(row.stateId)!),
    }));
}

async function loadLocations(): Promise<ReportLocationRow[]> {
  const [rarRows, applicantRows] = await Promise.all([
    db
      .select({
        locationId: locations.id,
        locationName: locations.name,
        openRarCount: count(rars.id),
        requestedQuantity: sql<string>`coalesce(sum(${rars.quantity}), 0)`,
      })
      .from(locations)
      .innerJoin(rars, eq(rars.locationId, locations.id))
      .innerJoin(rarStatuses, eq(rarStatuses.id, rars.statusId))
      .where(and(ne(rarStatuses.stage, "end"), operationalRarPredicate()))
      .groupBy(locations.id, locations.name)
      .orderBy(asc(locations.name)),
    // Same predicate as the RAR read above, so a location's applicant count can
    // never include an applicant on a RAR this report calls closed.
    db
      .select({ locationId: rars.locationId, applicantCount: count(rarApplicants.id) })
      .from(rars)
      .innerJoin(rarStatuses, eq(rarStatuses.id, rars.statusId))
      .leftJoin(rarApplicants, eq(rarApplicants.rarId, rars.id))
      .where(and(ne(rarStatuses.stage, "end"), operationalRarPredicate()))
      .groupBy(rars.locationId),
  ]);

  const applicantsByLocation = new Map(
    applicantRows.map((row) => [row.locationId, Number(row.applicantCount)])
  );
  return rarRows.map((row) => ({
    locationId: row.locationId,
    locationName: row.locationName,
    openRarCount: Number(row.openRarCount),
    requestedQuantity: Number(row.requestedQuantity),
    applicantCount: applicantsByLocation.get(row.locationId) ?? 0,
  }));
}

async function countAllRars(): Promise<number> {
  const [row] = await db.select({ n: count() }).from(rars).where(operationalRarPredicate());
  return Number(row?.n ?? 0);
}

export function createReportStore(): ReportStore {
  return {
    async pipeline(now: Date): Promise<PipelineReport> {
      const [allRars, rarStatusRows, rarAgeing] = await Promise.all([
        countAllRars(),
        loadRarStatuses(),
        loadRarAgeing(now),
      ]);

      const openStatuses = rarStatusRows.filter((row) => row.stage !== "end");
      const funnel = await loadFunnel(await countApplicants());
      const [stageDurations, locationRows] = await Promise.all([
        loadStageDurations(funnel, now),
        loadLocations(),
      ]);

      const applicants = funnel.reduce((sum, row) => sum + row.currentCount, 0);
      const rejected = funnel
        .filter((row) => row.section === "rejected")
        .reduce((sum, row) => sum + row.currentCount, 0);
      const hired = funnel
        .filter((row) => row.stateName === HIRED_STATE)
        .reduce((sum, row) => sum + row.currentCount, 0);

      return {
        generatedAt: now.toISOString(),
        totals: {
          rars: allRars,
          openRars: openStatuses.reduce((sum, row) => sum + row.rarCount, 0),
          openRequestedQuantity: openStatuses.reduce((sum, row) => sum + row.requestedQuantity, 0),
          applicants,
          activeApplicants: applicants - rejected,
          hired,
          rejected,
        },
        rarStatuses: rarStatusRows,
        rarAgeing,
        funnel,
        stageDurations,
        locations: locationRows,
      };
    },
  };
}

async function countApplicants(): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(rarApplicants)
    .where(operationalApplicationPredicate());
  return Number(row?.n ?? 0);
}
