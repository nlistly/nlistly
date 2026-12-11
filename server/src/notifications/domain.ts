import { and, asc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import {
  roleOrder,
  type EmailEventType,
  type EmailTask,
  type EmailRenderItem,
  type OrgScopeSnapshot,
} from "@nlistly/shared";
import type { EmailDigestRevalidator, RevalidatedEmailTask } from "./worker.js";
import {
  employees,
  interviewPanelMembers,
  interviews,
  interviewTypes,
  rarApplicants,
  rars,
  rarStatuses,
  workflowStates,
} from "../db/schema.js";
import {
  loadOrganisationScope,
  type OrganisationDatabase,
} from "../db/organisation/organisation.js";
import {
  notificationCandidatePredicate,
  notificationMinimumRole,
  notificationOutstandingPredicate,
  notificationResponsibilityPredicate,
  notificationScopePredicate,
} from "../db/recruitment/notificationTasks.js";
import { validMailbox } from "./transport.js";
import { EVENT_TYPES } from "./settings.js";
import { emailSettings } from "../db/emailSchema.js";
import { enqueueImmediateEmail } from "./scheduler.js";
import type { EmailSqlSession } from "./store.js";
import { validateEventSetting } from "./settingsStore.js";
import { listInductionWork, sampleInductionWork } from "../db/induction/notificationTasks.js";
import { EMAIL_ITEM_LIMIT } from "./templates.js";
import { inductionEmailPreferences } from "../db/inductionSchema.js";

type Recipient = {
  id: number;
  namecode: string | null;
  email: string | null;
  firstName: string;
  lastName: string;
};
export type NotificationDatabase = Pick<OrganisationDatabase, "transaction">;
export interface NotificationDomainOptions {
  clock?: () => Date;
}
export interface NotificationDomain {
  revalidateDigest: EmailDigestRevalidator;
  readTasks(type: EmailEventType): Promise<EmailTask[]>;
  revalidate(task: EmailTask): Promise<RevalidatedEmailTask | null>;
}
export interface PushTaskDomain {
  readInductionWork?(
    employeeId: number,
    session: EmailSqlSession
  ): ReturnType<typeof listInductionWork>;
  readTasks(recipientId: number, type: EmailEventType): Promise<EmailTask[]>;
  revalidate(task: EmailTask): Promise<{ path: string } | null>;
}
type BusinessTransaction = Parameters<Parameters<OrganisationDatabase["transaction"]>[0]>[0];
export type NotificationTransaction = Pick<
  BusinessTransaction,
  "select" | "selectDistinct" | "insert" | "update" | "delete" | "execute"
>;

async function recipients(
  tx: NotificationTransaction,
  type: EmailEventType,
  employeeId?: number
): Promise<Recipient[]> {
  return tx
    .select({
      id: employees.id,
      namecode: employees.namecode,
      email: employees.email,
      firstName: employees.firstName,
      lastName: employees.lastName,
    })
    .from(employees)
    .where(
      and(
        eq(employees.disabled, false),
        inArray(employees.securityRole, roleOrder),
        or(
          inArray(
            employees.securityRole,
            type === "induction_work"
              ? ["induction", "manager", "admin"]
              : roleOrder.filter((role) =>
                  role === "induction"
                    ? notificationMinimumRole[type] === "user"
                    : roleOrder.indexOf(role) >= roleOrder.indexOf(notificationMinimumRole[type])
                )
          ),
          type === "induction_work" || notificationMinimumRole[type] === "recruiter"
            ? sql`${employees.specialistAssignments} @> ${JSON.stringify([{ role: type === "induction_work" ? "induction" : "recruiter" }])}::jsonb`
            : undefined
        ),
        type === "induction_work"
          ? sql`not exists (select 1 from ${inductionEmailPreferences}
          where ${inductionEmailPreferences.employeeId} = ${employees.id} and not ${inductionEmailPreferences.enabled})`
          : notificationCandidatePredicate(type),
        employeeId === undefined ? undefined : eq(employees.id, employeeId)
      )
    )
    .orderBy(asc(employees.id));
}

type TaskItem = { task: EmailTask; item: EmailRenderItem; total?: number };
const digestWorkAreas: Record<EmailEventType, EmailRenderItem> = {
  induction_work: { title: "Induction work", path: "/induction" },
  screen_cvs: { title: "Recruitment", path: "/recruitment" },
  panel_assigned: { title: "Interviews", path: "/interviews" },
  publish_notes: { title: "Interviews", path: "/interviews" },
  review_results: { title: "Interviews", path: "/interviews" },
  final_assessments: { title: "Applicants", path: "/applicants" },
  offer_updates: { title: "Applicants", path: "/applicants" },
};
const totalRows = () => sql<number>`count(*) over ()`.mapWith(Number);
const inductionItem = (id: number): EmailRenderItem => ({
  title: `Outstanding induction work - Induction #${id}`,
  path: `/induction/${id}`,
});
function inductionItems(
  tx: BusinessTransaction,
  employeeId: number,
  id?: number
): Promise<TaskItem[]> {
  return listInductionWork(tx, employeeId, id).then((rows) =>
    rows.map((row) => ({
      task: { type: "induction_work", key: String(row.id), recipientId: employeeId },
      item: inductionItem(row.id),
    }))
  );
}
async function currentTaskItems(
  tx: NotificationTransaction,
  scope: OrgScopeSnapshot,
  type: EmailEventType,
  now: Date,
  targetId?: number,
  assignmentId?: number,
  sampleLimit?: number
): Promise<TaskItem[]> {
  const predicate = and(
    notificationScopePredicate(scope, type),
    notificationResponsibilityPredicate(type, scope.actorEmployeeId),
    notificationOutstandingPredicate(type, scope.actorEmployeeId, now)
  );
  const task = (id: number): EmailTask => ({
    type,
    key: String(id),
    recipientId: scope.actorEmployeeId,
  });
  if (type === "screen_cvs" || type === "final_assessments") {
    // RAR-grouped tasks are distinct from per-application offer updates.
    const query = tx
      .selectDistinct({ id: rars.id })
      .from(rarApplicants)
      .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
      .innerJoin(workflowStates, eq(rarApplicants.workflowStateId, workflowStates.id))
      .leftJoin(rarStatuses, eq(rars.statusId, rarStatuses.id))
      .where(and(predicate, targetId === undefined ? undefined : eq(rars.id, targetId)));
    const refs = query.as("rar_refs");
    const rows =
      sampleLimit === undefined
        ? await query.orderBy(asc(rars.id))
        : await tx
            .select({ id: refs.id, total: totalRows() })
            .from(refs)
            .orderBy(asc(refs.id))
            .limit(sampleLimit);
    return rows.map((row) => ({
      task: task(row.id),
      ...("total" in row ? { total: Number(row.total) } : {}),
      item: {
        title: `${type === "screen_cvs" ? "CVs to screen" : "Final assessments"} - RAR #${row.id}`,
        path: type === "screen_cvs" ? `/rar/${row.id}` : `/final-assessments/${row.id}`,
      },
    }));
  }
  if (type === "offer_updates") {
    const query = tx
      .select({ id: rarApplicants.id })
      .from(rarApplicants)
      .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
      .where(and(predicate, targetId === undefined ? undefined : eq(rarApplicants.id, targetId)));
    const refs = query.as("offer_refs");
    const rows =
      sampleLimit === undefined
        ? await query.orderBy(asc(rarApplicants.id))
        : await tx
            .select({ id: refs.id, total: totalRows() })
            .from(refs)
            .orderBy(asc(refs.id))
            .limit(sampleLimit);
    return rows.map((row) => ({
      task: task(row.id),
      ...("total" in row ? { total: Number(row.total) } : {}),
      item: { title: `Offer update - Application #${row.id}`, path: `/offers/${row.id}` },
    }));
  }
  const query = tx
    .selectDistinct({
      id: interviews.id,
      assignmentId: sql<number | null>`${interviewPanelMembers.id}`
        .mapWith(Number)
        .as("assignment_id"),
      applicationId: sql<number>`${rarApplicants.id}`.mapWith(Number).as("application_id"),
      interviewType: interviewTypes.name,
    })
    .from(interviews)
    .innerJoin(rarApplicants, eq(interviews.rarApplicantId, rarApplicants.id))
    .innerJoin(rars, eq(rarApplicants.rarId, rars.id))
    .innerJoin(interviewTypes, eq(interviews.interviewTypeId, interviewTypes.id))
    .leftJoin(
      interviewPanelMembers,
      and(
        eq(interviewPanelMembers.interviewId, interviews.id),
        eq(interviewPanelMembers.employeeId, scope.actorEmployeeId)
      )
    )
    .where(
      and(
        predicate,
        targetId === undefined ? undefined : eq(interviews.id, targetId),
        assignmentId === undefined ? undefined : eq(interviewPanelMembers.id, assignmentId)
      )
    );
  const refs = query.as("interview_refs");
  const rows =
    sampleLimit === undefined
      ? await query.orderBy(asc(interviews.id))
      : await tx
          .select({
            id: refs.id,
            assignmentId: refs.assignmentId,
            applicationId: refs.applicationId,
            interviewType: refs.interviewType,
            total: totalRows(),
          })
          .from(refs)
          .orderBy(asc(refs.id))
          .limit(sampleLimit);
  const title =
    type === "panel_assigned"
      ? "Interview assignment"
      : type === "publish_notes"
        ? "Notes to complete"
        : "Results to review";
  return rows.flatMap((row) =>
    type === "panel_assigned" && row.assignmentId === null
      ? []
      : [
          {
            ...("total" in row ? { total: Number(row.total) } : {}),
            task: {
              ...task(row.id),
              key: type === "panel_assigned" ? `${row.id}:${row.assignmentId}` : String(row.id),
            },
            item: {
              title: `${title} - Interview #${row.id}`,
              path:
                type === "review_results"
                  ? `/interview-review/${encodeURIComponent(row.interviewType)}/${row.applicationId}`
                  : `/interviews/${row.id}`,
            },
          },
        ]
  );
}

/** Panel assignment identity binds the membership revision, not just the
 * employee/interview pair: removal and re-addition must not resurrect old mail.
 * Reject legacy or malformed tokens without normalization or database access. */
function taskIdentity(
  type: EmailEventType,
  key: string
): { id: number; assignmentId?: number } | null {
  const parts = key.split(":");
  if (
    parts.length !== (type === "panel_assigned" ? 2 : 1) ||
    parts.some(
      (part) => !/^[1-9][0-9]*$/.test(part) || part.length > 10 || Number(part) > 4294967295
    )
  )
    return null;
  return {
    id: Number(parts[0]),
    ...(type === "panel_assigned" ? { assignmentId: Number(parts[1]) } : {}),
  };
}

/** Injected database only; no configured pool import, cached scope or mailboxes.
 * All component reads for a scan share one repeatable-read transaction. */
export function createNotificationDomain(
  database: NotificationDatabase,
  options: NotificationDomainOptions = {}
): NotificationDomain {
  const clock = options.clock ?? (() => new Date());
  return {
    readTasks(type: EmailEventType): Promise<EmailTask[]> {
      return database.transaction(
        async (tx) => {
          const tasks: EmailTask[] = [];
          const now = clock();
          for (const person of await recipients(tx, type)) {
            if (!person.namecode || !person.email || !validMailbox(person.email)) continue;
            if (type === "induction_work") {
              for (const { task } of await inductionItems(tx, person.id)) tasks.push(task);
              continue;
            }
            const scope = await loadOrganisationScope(tx, person.namecode);
            if (scope.actorEmployeeId !== person.id) continue;
            for (const { task } of await currentTaskItems(tx, scope, type, now)) tasks.push(task);
          }
          return tasks;
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async revalidateDigest(recipientId, types) {
      if (!Number.isSafeInteger(recipientId) || recipientId < 1 || recipientId > 4294967295)
        return null;
      return database.transaction(
        async (tx) => {
          const items: EmailRenderItem[] = [];
          const overflow = new Map<string, EmailRenderItem>();
          let total = 0;
          let recipient: RevalidatedEmailTask["recipient"] | undefined;
          const now = clock();
          for (const type of new Set(types)) {
            if (!EVENT_TYPES.includes(type)) continue;
            const [person] = await recipients(tx, type, recipientId);
            if (!person?.namecode || !person.email || !validMailbox(person.email)) continue;
            const scope = await loadOrganisationScope(tx, person.namecode);
            if (scope.actorEmployeeId !== person.id) continue;
            // Once the display is full, still fetch one row to obtain the full type count.
            const remaining = EMAIL_ITEM_LIMIT - items.length;
            const limit = Math.max(1, remaining);
            const rows =
              type === "induction_work"
                ? (await sampleInductionWork(tx, person.id, limit)).map(({ id, total }) => ({
                    item: inductionItem(id),
                    total,
                  }))
                : await currentTaskItems(tx, scope, type, now, undefined, undefined, limit);
            if (!rows.length) continue;
            const count = rows[0]!.total!;
            total += count;
            if (count > remaining) {
              const area = digestWorkAreas[type];
              overflow.set(area.path, area);
            }
            items.push(...rows.slice(0, remaining).map(({ item }) => item));
            recipient ??= {
              id: person.id,
              name: `${person.firstName} ${person.lastName}`.trim(),
              email: person.email,
              active: true,
            };
          }
          return recipient
            ? { recipient, items, total, overflowLinks: [...overflow.values()] }
            : null;
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    revalidate(task: EmailTask): Promise<RevalidatedEmailTask | null> {
      if (
        !EVENT_TYPES.includes(task.type) ||
        typeof task.key !== "string" ||
        !Number.isInteger(task.recipientId) ||
        task.recipientId < 1 ||
        task.recipientId > 4294967295
      )
        return Promise.resolve(null);
      const identity = taskIdentity(task.type, task.key);
      if (!identity) return Promise.resolve(null);
      return database.transaction(
        async (tx) => {
          const [person] = await recipients(tx, task.type, task.recipientId);
          if (!person?.namecode || !person.email || !validMailbox(person.email)) return null;
          const scope = await loadOrganisationScope(tx, person.namecode);
          if (scope.actorEmployeeId !== person.id) return null;
          const [current] =
            task.type === "induction_work"
              ? await inductionItems(tx, person.id, identity.id)
              : await currentTaskItems(
                  tx,
                  scope,
                  task.type,
                  clock(),
                  identity.id,
                  identity.assignmentId
                );
          return current
            ? {
                recipient: {
                  id: person.id,
                  name: `${person.firstName} ${person.lastName}`.trim(),
                  email: person.email,
                  active: true,
                },
                item: current.item,
              }
            : null;
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
  };
}

/** Recipient-bound task authority, independent of email settings or mailboxes. */
export function createPushTaskDomain(
  database: NotificationDatabase,
  options: NotificationDomainOptions = {}
): PushTaskDomain {
  const clock = options.clock ?? (() => new Date());
  const validRecipientId = (id: number) => Number.isInteger(id) && id > 0 && id <= 4294967295;
  return {
    readInductionWork(employeeId, session) {
      const reader = session.workReader?.();
      if (!reader) throw new Error("Induction activation requires a transaction-bound reader");
      return listInductionWork(reader, employeeId);
    },
    readTasks(recipientId, type): Promise<EmailTask[]> {
      if (type === "induction_work") return Promise.resolve([]);
      if (!validRecipientId(recipientId) || !EVENT_TYPES.includes(type)) return Promise.resolve([]);
      return database.transaction(
        async (tx) => {
          const [person] = await recipients(tx, type, recipientId);
          if (!person?.namecode) return [];
          const scope = await loadOrganisationScope(tx, person.namecode);
          if (scope.actorEmployeeId !== person.id) return [];
          return (await currentTaskItems(tx, scope, type, clock())).map((row) => row.task);
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    revalidate(task): Promise<{ path: string } | null> {
      if (
        !validRecipientId(task.recipientId) ||
        !EVENT_TYPES.includes(task.type) ||
        typeof task.key !== "string"
      )
        return Promise.resolve(null);
      if (task.type === "induction_work") {
        const match = /^([1-9][0-9]{0,9}):([1-9][0-9]{0,9}):[a-f0-9-]{36}$/.exec(task.key);
        if (!match || Number(match[1]) > 4294967295 || Number(match[2]) > 4294967295)
          return Promise.resolve(null);
        return database.transaction(
          async (tx) => {
            const [work] = await listInductionWork(tx, task.recipientId, Number(match[1]));
            return work?.workRevision === Number(match[2])
              ? { path: `/induction/${work.id}` }
              : null;
          },
          { isolationLevel: "repeatable read", accessMode: "read only" }
        );
      }
      const identity = taskIdentity(task.type, task.key);
      if (!identity) return Promise.resolve(null);
      return database.transaction(
        async (tx) => {
          const [person] = await recipients(tx, task.type, task.recipientId);
          if (!person?.namecode) return null;
          const scope = await loadOrganisationScope(tx, person.namecode);
          if (scope.actorEmployeeId !== person.id) return null;
          const [current] = await currentTaskItems(
            tx,
            scope,
            task.type,
            clock(),
            identity.id,
            identity.assignmentId
          );
          return current ? { path: current.item.path } : null;
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
  };
}

/** Bridge trusted numbered-placeholder SQL onto the same Drizzle transaction.
 * Only static fragments become SQL text; values remain driver bindings. */
export function createDrizzleEmailSession(tx: {
  execute(statement: SQL): Promise<unknown>;
}): EmailSqlSession {
  return {
    async query(statement, values = []) {
      const pieces = statement.split(/(\$[1-9][0-9]*)/);
      const references = pieces
        .filter((_, index) => index % 2 === 1)
        .map((piece) => Number(piece.slice(1)));
      if (
        new Set(references).size !== values.length ||
        references.some((index) => index > values.length)
      )
        throw new Error("Email SQL placeholder count does not match bindings");
      const chunks = pieces.map((piece, index) =>
        index % 2 === 0 ? sql.raw(piece) : sql`${values[Number(piece.slice(1)) - 1]}`
      );
      const result = await tx.execute(sql.join(chunks, sql.empty()));
      if (
        !result ||
        typeof result !== "object" ||
        !("rows" in result) ||
        !Array.isArray(result.rows) ||
        !("rowCount" in result) ||
        (result.rowCount !== null && typeof result.rowCount !== "number")
      )
        throw new Error("Unsupported email SQL driver result");
      return result as import("./store.js").EmailSqlResult;
    },
  };
}

export interface PanelAssignmentEmailInput {
  interviewId: number;
  /** ONLY genuinely inserted membership rows; unchanged/rescheduled panels
   * supply no entries. The autoincrement membership ID is the event revision. */
  assignments: readonly { employeeId: number; assignmentId: number }[];
  now?: Date;
}

/** Call before the SAME business transaction commits. Its authority/structure
 * locks must already be acquired by the business writer. No transaction is
 * opened here and any non-duplicate outbox error aborts the caller's write. */
export async function enqueuePanelAssignmentEmails(
  tx: NotificationTransaction,
  input: PanelAssignmentEmailInput
): Promise<number> {
  const id = (value: number) => Number.isInteger(value) && value > 0 && value <= 4294967295;
  if (
    !id(input.interviewId) ||
    input.assignments.some(
      (assignment) => !id(assignment.employeeId) || !id(assignment.assignmentId)
    ) ||
    (input.now !== undefined &&
      (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime())))
  ) {
    throw new Error("Invalid panel assignment email input");
  }
  if (!input.assignments.length) return 0;
  const [stored] = await tx
    .select({ value: emailSettings.value, version: emailSettings.version })
    .from(emailSettings)
    .where(eq(emailSettings.settingKey, "panel_assigned"));
  const value: unknown =
    typeof stored?.value === "string" ? JSON.parse(stored.value) : stored?.value;
  if (
    !value ||
    typeof value !== "object" ||
    !("enabled" in value) ||
    value.enabled !== true ||
    !("cadence" in value) ||
    value.cadence !== "immediate"
  )
    return 0;
  const event = validateEventSetting("panel_assigned", {
    ...value,
    type: "panel_assigned",
    version: stored?.version,
  });
  const session = createDrizzleEmailSession(tx);
  const now = input.now ?? new Date();
  let enqueued = 0;
  for (const assignment of input.assignments) {
    const [membership] = await tx
      .select({ id: interviewPanelMembers.id })
      .from(interviewPanelMembers)
      .where(
        and(
          eq(interviewPanelMembers.id, assignment.assignmentId),
          eq(interviewPanelMembers.interviewId, input.interviewId),
          eq(interviewPanelMembers.employeeId, assignment.employeeId)
        )
      );
    if (!membership) continue;
    const [person] = await recipients(tx, "panel_assigned", assignment.employeeId);
    if (!person?.namecode || !person.email || !validMailbox(person.email)) continue;
    const scope = await loadOrganisationScope(tx, person.namecode);
    if (scope.actorEmployeeId !== person.id) continue;
    const [current] = await currentTaskItems(
      tx,
      scope,
      "panel_assigned",
      now,
      input.interviewId,
      assignment.assignmentId
    );
    if (
      current &&
      (await enqueueImmediateEmail(
        session,
        { task: current.task, eventKey: `panel-assignment:${membership.id}`, now },
        [event]
      ))
    )
      enqueued++;
  }
  return enqueued;
}
