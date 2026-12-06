import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { EmailDelivery, EmailDeliveryState, EmailTask, EmailEventType } from "@nlistly/shared";
/** Only scalar bindings are needed; results stay unknown until narrowed by the reader. */
export type EmailSqlValue = string | number | boolean | Date | null;
export interface EmailSqlResult {
  rows: Record<string, unknown>[];
  rowCount: number | null;
}
export interface EmailSqlSession {
  query(text: string, values?: EmailSqlValue[]): Promise<EmailSqlResult>;
  workReader?(): NodePgDatabase;
}
export interface EmailDatabase extends EmailSqlSession {
  transaction<T>(work: (session: EmailSqlSession) => Promise<T>): Promise<T>;
}
/** Caller injects a pool; this module NEVER imports db/index or opens a configured connection. */
export function createPostgresEmailDatabase(pool: Pool): EmailDatabase {
  return {
    query: (text, values) => pool.query(text, values),
    async transaction(work) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await work({
          query: (text, values) => client.query(text, values),
          workReader: () => drizzle(client),
        });
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
export interface EnqueueEmail {
  eventType: EmailEventType | "digest";
  recipientId: number;
  eventKey: string;
  windowKey: string;
  tasks: EmailTask[];
  now: Date;
  availableAt?: Date;
}
/** Execute inside the SAME business transaction. Rollback then removes the outbox event too. */
export async function enqueueEmail(tx: EmailSqlSession, input: EnqueueEmail): Promise<boolean> {
  if (
    !Number.isSafeInteger(input.recipientId) ||
    input.recipientId < 1 ||
    !input.eventKey ||
    input.eventKey.length > 191 ||
    !input.windowKey ||
    input.windowKey.length > 80 ||
    !input.tasks.length ||
    input.tasks.length > 5000 ||
    input.tasks.some((t) => t.recipientId !== input.recipientId)
  )
    throw new Error("Invalid outbox event");
  const tasks = [
    ...new Map(
      input.tasks.map((task) => [
        `${task.type}:${task.key}`,
        { key: task.key, type: task.type, recipientId: task.recipientId },
      ])
    ).values(),
  ].sort((a, b) => a.type.localeCompare(b.type) || a.key.localeCompare(b.key));
  const digest = createHash("sha256")
    .update(JSON.stringify([input.eventType, input.recipientId, input.eventKey, input.windowKey]))
    .digest("hex");
  // A duplicate-error catch cannot make a PostgreSQL transaction usable again.
  // Target only the event identity; other constraint/storage errors must abort it.
  const result = await tx.query(
    `INSERT INTO email_outbox (event_type, recipient_id, event_key, window_key, tasks, state, attempts, available_at, message_id, created_at, updated_at)
    VALUES ($1, $2, $3, $4, $5, 'queued', 0, $6, $7, $8, $9)
    ON CONFLICT (event_type, recipient_id, event_key, window_key) DO NOTHING RETURNING id`,
    [
      input.eventType,
      input.recipientId,
      input.eventKey,
      input.windowKey,
      JSON.stringify(tasks),
      input.availableAt ?? input.now,
      `<${digest}@notifications.nlistly.invalid>`,
      input.now,
      input.now,
    ]
  );
  return result.rows.length === 1;
}
export interface ClaimedEmail extends EmailDelivery {
  tasks: EmailTask[];
  leaseToken: string;
  windowKey: string;
}
export interface EmailStore {
  enqueue(input: EnqueueEmail): Promise<boolean>;
  claim(now: Date, limit?: number): Promise<ClaimedEmail[]>;
  markSending(id: number, leaseToken: string, now: Date): Promise<boolean>;
  finish(
    id: number,
    leaseToken: string,
    state: EmailDeliveryState,
    reason: string | null,
    now: Date,
    availableAt?: Date
  ): Promise<boolean>;
  deliveries(limit?: number): Promise<EmailDelivery[]>;
}
interface DeliveryRow {
  id: number | string;
  event_type: EmailDelivery["eventType"];
  recipient_id: number | string;
  state: EmailDeliveryState;
  attempts: number | string;
  created_at: Date | string;
  updated_at: Date | string;
  message_id: string;
  reason: string | null;
}
interface OutboxRow extends DeliveryRow {
  tasks: EmailTask[] | string;
  window_key: string;
}
function resultRows<T extends object>(result: unknown): T[] {
  if (!Array.isArray(result)) throw new Error("Expected email SQL rows");
  return result as T[];
}
function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}
function delivery(row: DeliveryRow): EmailDelivery {
  return {
    id: Number(row.id),
    eventType: row.event_type,
    recipientId: Number(row.recipient_id),
    state: row.state,
    attempts: Number(row.attempts),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    messageId: row.message_id,
    reason: row.reason ?? null,
  };
}
export function createEmailStore(db: EmailDatabase): EmailStore {
  return {
    enqueue: (input) => enqueueEmail(db, input),
    async claim(now, limit = 1) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 10)
        throw new Error("Invalid claim limit");
      return db.transaction(async (tx) => {
        // A crash after SMTP acceptance but before commit leaves an ambiguous send.
        // Discover without locks, then recheck exact IDs under SKIP LOCKED rather
        // than a broad recovery write that could block another worker's claim.
        const recoverable =
          "((state IN ('leased', 'sending') AND lease_until <= $1) OR (state IN ('retry', 'queued') AND attempts >= 5))";
        const { rows: candidates } = await tx.query(
          `SELECT id FROM email_outbox WHERE ${recoverable}`,
          [now]
        );
        for (const candidate of resultRows<{ id: number }>(candidates)) {
          const { rows: current } = await tx.query(
            `SELECT * FROM email_outbox WHERE id = $2 AND ${recoverable} FOR UPDATE SKIP LOCKED`,
            [now, candidate.id]
          );
          for (const row of resultRows<OutboxRow>(current)) {
            const [state, reason] =
              row.state === "sending"
                ? ["ambiguous", "lease_expired_during_send"]
                : Number(row.attempts) >= 5
                  ? ["failed", "retry_limit_reached"]
                  : ["retry", "lease_expired_before_send"];
            await tx.query(
              "UPDATE email_outbox SET state = $1, reason = $2, lease_token = NULL, lease_until = NULL, updated_at = $3 WHERE id = $4",
              [state!, reason!, now, row.id]
            );
          }
        }
        const { rows: result } = await tx.query(
          "SELECT * FROM email_outbox WHERE state IN ('queued', 'retry') AND available_at <= $1 AND attempts < 5 ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED",
          [now, limit]
        );
        const claimed: ClaimedEmail[] = [];
        for (const row of resultRows<OutboxRow>(result)) {
          const leaseToken = randomUUID();
          await tx.query(
            "UPDATE email_outbox SET state = 'leased', lease_token = $1, lease_until = $2, attempts = attempts + 1, updated_at = $3 WHERE id = $4",
            [leaseToken, new Date(+now + 300000), now, row.id]
          );
          claimed.push({
            ...delivery(row),
            state: "leased",
            attempts: Number(row.attempts) + 1,
            updatedAt: now.toISOString(),
            tasks:
              typeof row.tasks === "string" ? (JSON.parse(row.tasks) as EmailTask[]) : row.tasks,
            leaseToken,
            windowKey: row.window_key,
          });
        }
        return claimed;
      });
    },
    async markSending(id, token, now) {
      const result = await db.query(
        "UPDATE email_outbox SET state = 'sending', updated_at = $1 WHERE id = $2 AND lease_token = $3 AND state = 'leased' AND lease_until > $4",
        [now, id, token, now]
      );
      return result.rowCount === 1;
    },
    async finish(id, token, state, reason, now, availableAt = now) {
      if (!["accepted", "retry", "failed", "cancelled", "ambiguous", "preview"].includes(state))
        throw new Error("Invalid completion state");
      const result = await db.query(
        "UPDATE email_outbox SET state = $1, reason = $2, available_at = $3, lease_token = NULL, lease_until = NULL, updated_at = $4 WHERE id = $5 AND lease_token = $6 AND state IN ('leased', 'sending')",
        [state, reason, availableAt, now, id, token]
      );
      return result.rowCount === 1;
    },
    async deliveries(limit = 50) {
      const { rows } = await db.query(
        "SELECT id, event_type, recipient_id, state, attempts, created_at, updated_at, message_id, reason FROM email_outbox ORDER BY id DESC LIMIT $1",
        [Math.max(1, Math.min(100, Math.floor(limit)))]
      );
      return resultRows<DeliveryRow>(rows).map(delivery);
    },
  };
}
