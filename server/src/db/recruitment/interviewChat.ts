import {
  hasPermission,
  INTERVIEW_CHAT_MAX_LENGTH,
  INTERVIEW_CHAT_PAGE_SIZE,
  type InterviewChatInput,
  type InterviewChatMessage,
  type InterviewChatState,
  type SecurityRole,
} from "@nlistly/shared";
import { and, asc, count, eq, gt, gte, ne, sql } from "drizzle-orm";
import { db as productionDb } from "../index.js";
import {
  operationalPanelIdentityPredicate,
  operationalTransaction,
} from "../scope/operationalScope.js";
import {
  employees,
  interviews,
  interviewReviewDecisions,
  interviewChatMessages as messages,
  interviewPanelMembers as members,
} from "../schema.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";

type Database = typeof productionDb;
type Connection = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Resolve current app access and this exact panel, never operational/admin scope. */
async function participant(tx: Connection, interviewId: number, username: string) {
  const [actor] = await tx
    .select({ id: employees.id, role: employees.securityRole, disabled: employees.disabled })
    .from(employees)
    .where(eq(employees.namecode, username));
  if (
    !actor ||
    actor.disabled ||
    !hasPermission(actor.role as SecurityRole | null, "view:capability")
  )
    return undefined;
  const [member] = await tx
    .select({
      id: members.id,
      published: members.published,
      lastReadMessageId: members.lastReadChatMessageId,
      reviewDecided: sql<boolean>`exists (select 1 from ${interviewReviewDecisions} where ${interviewReviewDecisions.interviewId} = ${members.interviewId})`,
    })
    .from(members)
    .where(
      and(
        eq(members.interviewId, interviewId),
        eq(members.employeeId, actor.id),
        operationalPanelIdentityPredicate(members.interviewId, actor.id)
      )
    );
  return member ? { ...member, employeeId: actor.id } : undefined;
}

export type InterviewChatStore = {
  list: (
    interviewId: number,
    username: string,
    after: number
  ) => Promise<InterviewChatState | undefined>;
  send: (
    interviewId: number,
    username: string,
    input: InterviewChatInput
  ) => Promise<InterviewChatMessage | undefined>;
  markRead: (
    interviewId: number,
    username: string,
    messageId: number
  ) => Promise<number | undefined>;
};

export function validChatInput(input: unknown): input is InterviewChatInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const value = input as Record<string, unknown>;
  return (
    Object.keys(value).length === 2 &&
    typeof value.body === "string" &&
    value.body.trim().length > 0 &&
    value.body.length <= INTERVIEW_CHAT_MAX_LENGTH &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value.body) &&
    typeof value.clientMessageId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      value.clientMessageId
    )
  );
}

async function messageById(tx: Connection, id: number): Promise<InterviewChatMessage> {
  const [row] = await tx
    .select({
      id: messages.id,
      interviewId: messages.interviewId,
      employeeId: messages.employeeId,
      firstName: employees.firstName,
      lastName: employees.lastName,
      clientMessageId: messages.clientMessageId,
      body: messages.body,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .innerJoin(employees, eq(messages.employeeId, employees.id))
    .where(eq(messages.id, id));
  const { firstName, lastName, createdAt, ...message } = row!;
  return {
    ...message,
    senderName: `${firstName} ${lastName}`.trim(),
    createdAt: createdAt.toISOString(),
  };
}

export function createInterviewChatStore(database = productionDb): InterviewChatStore {
  return {
    async markRead(interviewId, username, messageId) {
      return operationalTransaction(database, username, "view:capability", async (tx) => {
        const [interview] = await tx
          .select({ id: interviews.id })
          .from(interviews)
          .where(eq(interviews.id, interviewId))
          .for("update");
        if (!interview) return undefined;
        const member = await participant(tx, interviewId, username);
        if (!member) return undefined;
        const [message] = await tx
          .select({ id: messages.id })
          .from(messages)
          .where(and(eq(messages.id, messageId), eq(messages.interviewId, interviewId)));
        if (!message)
          throw new CapabilityError(
            400,
            "invalid_chat_cursor",
            "This message is not part of the interview."
          );
        const lastReadMessageId = Math.max(member.lastReadMessageId, message.id);
        await tx
          .update(members)
          .set({ lastReadChatMessageId: lastReadMessageId })
          .where(eq(members.id, member.id));
        return lastReadMessageId;
      });
    },
    async send(interviewId, username, input) {
      if (!validChatInput(input))
        throw new CapabilityError(
          400,
          "invalid_chat_message",
          "A message of 1–2000 characters and a valid retry ID are required."
        );
      return operationalTransaction(database, username, "view:capability", async (tx) => {
        // Same guard/order as publication, rescheduling and cancellation. Re-read
        // membership/publication AFTER waiting: no send can follow completion.
        const [interview] = await tx
          .select({ id: interviews.id })
          .from(interviews)
          .where(eq(interviews.id, interviewId))
          .for("update");
        if (!interview) return undefined;
        const member = await participant(tx, interviewId, username);
        if (!member) return undefined;
        if (member.published)
          throw new CapabilityError(
            409,
            "chat_read_only",
            "Your interview notes are complete. Chat is now read-only."
          );
        if (member.reviewDecided)
          throw new CapabilityError(
            409,
            "interview_review_decided",
            "A review decision has been recorded. Chat is now read-only."
          );
        const [existing] = await tx
          .select({ id: messages.id, body: messages.body })
          .from(messages)
          .where(
            and(
              eq(messages.interviewId, interviewId),
              eq(messages.employeeId, member.employeeId),
              eq(messages.clientMessageId, input.clientMessageId)
            )
          );
        if (existing) {
          if (existing.body !== input.body.trim())
            throw new CapabilityError(
              409,
              "chat_retry_conflict",
              "This retry ID belongs to a different message."
            );
          return messageById(tx, existing.id);
        }
        const [recent] = await tx
          .select({ n: count() })
          .from(messages)
          .where(
            and(
              eq(messages.interviewId, interviewId),
              eq(messages.employeeId, member.employeeId),
              gte(messages.createdAt, new Date(Date.now() - 10000))
            )
          );
        if (recent!.n >= 20)
          throw new CapabilityError(
            429,
            "chat_rate_limited",
            "Too many messages. Please wait a few seconds."
          );
        const [result] = await tx
          .insert(messages)
          .values({
            interviewId,
            employeeId: member.employeeId,
            body: input.body.trim(),
            clientMessageId: input.clientMessageId,
          })
          .returning({ id: messages.id });
        return messageById(tx, result.id);
      });
    },
    async list(interviewId, username, after) {
      return database.transaction(
        async (tx) => {
          const member = await participant(tx, interviewId, username);
          if (!member) return undefined;
          const rows = await tx
            .select({
              id: messages.id,
              interviewId: messages.interviewId,
              employeeId: messages.employeeId,
              firstName: employees.firstName,
              lastName: employees.lastName,
              clientMessageId: messages.clientMessageId,
              body: messages.body,
              createdAt: messages.createdAt,
            })
            .from(messages)
            .innerJoin(employees, eq(messages.employeeId, employees.id))
            .where(and(eq(messages.interviewId, interviewId), gt(messages.id, after)))
            .orderBy(asc(messages.id))
            .limit(INTERVIEW_CHAT_PAGE_SIZE + 1);
          const [unread] = await tx
            .select({ n: count() })
            .from(messages)
            .where(
              and(
                eq(messages.interviewId, interviewId),
                gt(messages.id, member.lastReadMessageId),
                ne(messages.employeeId, member.employeeId)
              )
            );
          return {
            messages: rows
              .slice(0, INTERVIEW_CHAT_PAGE_SIZE)
              .map(({ firstName, lastName, createdAt, ...row }) => ({
                ...row,
                senderName: `${firstName} ${lastName}`.trim(),
                createdAt: createdAt.toISOString(),
              })),
            lastReadMessageId: member.lastReadMessageId,
            unreadCount: unread?.n ?? 0,
            canSend: !member.published && !member.reviewDecided,
            hasMore: rows.length > INTERVIEW_CHAT_PAGE_SIZE,
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
  };
}
