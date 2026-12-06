import { createHash, randomUUID } from "node:crypto";
import {
  PUSH_EVENT_TYPES,
  roleOrder,
  type BrowserPushSubscription,
  type PushSubscriptionState,
  type EmailEventType,
  type EmailTask,
} from "@nlistly/shared";
import type { EmailDatabase, EmailSqlSession } from "../notifications/store.js";
import { PushError } from "./errors.js";
import {
  validateBrowserSubscription,
  validatePushEndpoint,
  validatePushEvents,
} from "./validation.js";
export interface PushBinding {
  hash: string;
  expiresAt: Date;
  /** Server-captured HTTP actor; rechecked under the mutation's authority lock. */
  expectedEmployeeId?: number;
  /** Server-only request/session check, evaluated after blocking write locks. */
  isCurrent?: () => Promise<boolean>;
}
export type BrowserSubscription = BrowserPushSubscription;
export type SubscriptionState = PushSubscriptionState;
export interface StoredPushSubscription extends BrowserSubscription {
  id: string;
  employeeId: number;
  events: EmailEventType[];
  sessionHash: string;
  expiresAt: Date;
  revision: string;
}
export interface ClaimedPushDelivery {
  id: string;
  subscriptionId: string;
  revision: string;
  type: EmailEventType;
  key: string;
  attempts: number;
  leaseToken: string;
}
export type PushDeliveryResult = "accepted" | "retry" | "failed" | "cancelled" | "ambiguous";

function eventsFrom(value: unknown): EmailEventType[] {
  if (
    !Array.isArray(value) ||
    value.some((event: unknown) => !PUSH_EVENT_TYPES.includes(event as EmailEventType))
  ) {
    throw new PushError(500, "Invalid push subscription state.");
  }
  return value as EmailEventType[];
}
function subscriptionFrom(row: Record<string, unknown>): StoredPushSubscription {
  return {
    id: String(row.id),
    employeeId: Number(row.employee_id),
    endpoint: String(row.endpoint),
    keys: { p256dh: String(row.p256dh), auth: String(row.auth) },
    events: eventsFrom(row.events),
    sessionHash: String(row.session_hash),
    expiresAt: row.expires_at instanceof Date ? row.expires_at : new Date(String(row.expires_at)),
    revision: String(row.revision),
  };
}
const endpointHash = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex");
async function lockEndpointForWrite(tx: EmailSqlSession, endpoint: string): Promise<void> {
  const hash = endpointHash(endpoint);
  const key = createHash("sha256")
    .update("nlistly-push-endpoint:")
    .update(hash)
    .digest()
    .readBigInt64BE()
    .toString();
  // Serialize even an initially absent endpoint. Also finish any existing-row
  // wait before checking the live session; a later UPSERT must not wait behind
  // a replacement owner after that check has already passed.
  await tx.query("SELECT pg_advisory_xact_lock($1::bigint)", [key]);
  await tx.query("SELECT id FROM push_subscriptions WHERE endpoint_hash=$1 FOR UPDATE", [hash]);
}
async function requireWriteCustody(binding: PushBinding): Promise<void> {
  if (
    (binding.expectedEmployeeId !== undefined && !binding.isCurrent) ||
    (binding.isCurrent && !(await binding.isCurrent()))
  ) {
    throw new PushError(409, "Check notification settings for your current sign-in.");
  }
}
async function actor(
  tx: EmailSqlSession,
  username: string,
  lock = false,
  expectedEmployeeId?: number
): Promise<number> {
  // The indexed collation finds the candidate; literal JS case matching then
  // rejects accent/padding equivalence just like the ordinary account lookup.
  const { rows } = await tx.query(
    `SELECT id,namecode,"securityRole",disabled FROM employees WHERE namecode=$1${lock ? " FOR UPDATE" : ""}`,
    [username]
  );
  const row = rows[0];
  if (
    !username ||
    !row ||
    typeof row.namecode !== "string" ||
    row.namecode.toLowerCase() !== username.toLowerCase() ||
    row.disabled !== false ||
    !roleOrder.includes(row.securityRole as (typeof roleOrder)[number])
  ) {
    throw new PushError(403, "An active app-enabled employee is required.");
  }
  const employeeId = Number(row.id);
  if (expectedEmployeeId !== undefined && employeeId !== expectedEmployeeId)
    throw new PushError(409, "Check notification settings for your current sign-in.");
  return employeeId;
}

/** Injected native SQL only. No configured pool, environment, mail or directory imports. */
export function createPushStore(
  database: EmailDatabase,
  inductionWork?: (
    employeeId: number,
    session: EmailSqlSession
  ) => Promise<{ id: number; workRevision: number }[]>
) {
  return {
    async currentActorId(username: string): Promise<number> {
      return database.transaction((tx) => actor(tx, username));
    },
    async status(
      username: string,
      binding: PushBinding,
      endpoint: string,
      now: Date
    ): Promise<SubscriptionState> {
      validatePushEndpoint(endpoint);
      return database.transaction(async (tx) => {
        const employeeId = await actor(tx, username, false, binding.expectedEmployeeId);
        const { rows } = await tx.query(
          "SELECT events FROM push_subscriptions WHERE employee_id=$1 AND endpoint_hash=$2 AND session_hash=$3 AND expires_at>$4",
          [employeeId, endpointHash(endpoint), binding.hash, now]
        );
        return rows[0]
          ? { subscribed: true, events: eventsFrom(rows[0].events) }
          : {
              subscribed: false,
              events: PUSH_EVENT_TYPES.filter((type) => type !== "induction_work"),
            };
      });
    },
    async subscribe(
      username: string,
      binding: PushBinding,
      subscription: BrowserSubscription,
      events: EmailEventType[],
      now: Date
    ): Promise<SubscriptionState> {
      subscription = validateBrowserSubscription(subscription);
      events = validatePushEvents(events);
      const expiresAt = new Date(
        Math.min(binding.expiresAt.getTime(), subscription.expirationTime ?? Infinity)
      );
      if (
        !/^[a-f0-9]{64}$/.test(binding.hash) ||
        !Number.isFinite(expiresAt.getTime()) ||
        expiresAt <= now
      ) {
        throw new PushError(400, "A current notification session is required.");
      }
      return database.transaction(async (tx) => {
        const employeeId = await actor(tx, username, true, binding.expectedEmployeeId);
        // Serialize activation with creation capture: one of the two transactions observes the other.
        if (events.includes("induction_work"))
          await tx.query("SELECT pg_advisory_xact_lock(736912473, 1)");
        await lockEndpointForWrite(tx, subscription.endpoint);
        const count = await tx.query(
          "SELECT count(*)::int AS count FROM push_subscriptions WHERE employee_id=$1 AND endpoint_hash<>$2 AND expires_at>$3",
          [employeeId, endpointHash(subscription.endpoint), now]
        );
        if (Number(count.rows[0]!.count) >= 10)
          throw new PushError(
            429,
            "The active desktop notification device limit has been reached."
          );
        await requireWriteCustody(binding);
        const { rows } = await tx.query(
          `INSERT INTO push_subscriptions (employee_id,endpoint,endpoint_hash,p256dh,auth,events,session_hash,expires_at,revision,created_at,updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)
          ON CONFLICT (endpoint_hash) DO UPDATE SET employee_id=EXCLUDED.employee_id,endpoint=EXCLUDED.endpoint,p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth,events=EXCLUDED.events,session_hash=EXCLUDED.session_hash,expires_at=EXCLUDED.expires_at,updated_at=EXCLUDED.updated_at,
          revision=CASE WHEN push_subscriptions.employee_id=EXCLUDED.employee_id AND push_subscriptions.session_hash=EXCLUDED.session_hash AND push_subscriptions.p256dh=EXCLUDED.p256dh AND push_subscriptions.auth=EXCLUDED.auth AND push_subscriptions.expires_at>$10 THEN push_subscriptions.revision ELSE EXCLUDED.revision END
          RETURNING id,revision`,
          [
            employeeId,
            subscription.endpoint,
            endpointHash(subscription.endpoint),
            subscription.keys.p256dh,
            subscription.keys.auth,
            JSON.stringify(events),
            binding.hash,
            expiresAt,
            randomUUID(),
            now,
          ]
        );
        await tx.query("DELETE FROM push_deliveries WHERE subscription_id=$1 AND revision<>$2", [
          String(rows[0]!.id),
          String(rows[0]!.revision),
        ]);
        const id = String(rows[0]!.id);
        const revision = String(rows[0]!.revision);
        if (events.includes("induction_work")) {
          if (!inductionWork) throw new PushError(503, "Induction notifications are unavailable.");
          const activation = await tx.query(
            `INSERT INTO induction_push_activations (subscription_id,revision)
             VALUES ($1,$2) ON CONFLICT (subscription_id) DO UPDATE SET revision=EXCLUDED.revision,
               activation_id=gen_random_uuid(),created_at=clock_timestamp()
             WHERE induction_push_activations.revision<>EXCLUDED.revision RETURNING activation_id`,
            [id, revision]
          );
          if (activation.rows[0]) {
            const activationId = String(activation.rows[0].activation_id);
            const work = await inductionWork(employeeId, tx);
            await requireWriteCustody(binding);
            for (const item of work) {
              await tx.query(
                `WITH receipt AS (INSERT INTO induction_push_receipts (subscription_id,activation_id,induction_id)
                  VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING induction_id)
                 INSERT INTO push_deliveries (subscription_id,revision,event_type,task_key,created_at,updated_at,available_at)
                 SELECT $1,$4,'induction_work',$5,$6,$6,$6 FROM receipt`,
                [
                  id,
                  activationId,
                  item.id,
                  revision,
                  `${item.id}:${item.workRevision}:${activationId}`,
                  now,
                ]
              );
            }
          }
        } else if (inductionWork) {
          await tx.query("DELETE FROM induction_push_activations WHERE subscription_id=$1", [id]);
        }
        return { subscribed: true, events: [...events] };
      });
    },
    async activeSubscriptions(now: Date): Promise<StoredPushSubscription[]> {
      const result = await database.query(
        "SELECT * FROM push_subscriptions WHERE expires_at>$1 ORDER BY id",
        [now]
      );
      return result.rows.map(subscriptionFrom);
    },
    async currentSubscription(
      id: string,
      revision: string,
      now: Date,
      activationId?: string
    ): Promise<StoredPushSubscription | null> {
      const { rows } = await database.query(
        `SELECT * FROM push_subscriptions WHERE id=$1 AND revision=$2 AND expires_at>$3${
          activationId === undefined
            ? ""
            : " AND EXISTS (SELECT 1 FROM induction_push_activations a WHERE a.subscription_id=$1 AND a.revision=$2 AND a.activation_id::text=$4)"
        }`,
        activationId === undefined ? [id, revision, now] : [id, revision, now, activationId]
      );
      return rows[0] ? subscriptionFrom(rows[0]) : null;
    },
    async deliveryForSession(
      username: string,
      binding: PushBinding,
      deliveryId: string,
      now: Date
    ): Promise<{ task: EmailTask; subscription: StoredPushSubscription } | null> {
      if (
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(deliveryId)
      )
        return null;
      return database.transaction(async (tx) => {
        const employeeId = await actor(tx, username);
        const { rows } = await tx.query(
          `SELECT s.*,d.event_type,d.task_key FROM push_deliveries d
          JOIN push_subscriptions s ON s.id=d.subscription_id AND s.revision=d.revision
          WHERE d.id=$1 AND d.active AND d.state IN ('sending','accepted','ambiguous')
          AND s.employee_id=$2 AND s.session_hash=$3 AND s.expires_at>$4 AND d.created_at>=$5
          AND CASE WHEN d.event_type='induction_work' THEN EXISTS (
            SELECT 1 FROM induction_push_activations a WHERE a.subscription_id=s.id AND a.revision=s.revision
              AND a.activation_id::text=split_part(d.task_key,':',3)) ELSE TRUE END`,
          [deliveryId, employeeId, binding.hash, now, new Date(now.getTime() - 21_600_000)]
        );
        if (!rows[0]) return null;
        const subscription = subscriptionFrom(rows[0]);
        const type = rows[0].event_type as EmailEventType;
        return subscription.events.includes(type)
          ? { subscription, task: { recipientId: employeeId, type, key: String(rows[0].task_key) } }
          : null;
      });
    },
    async unsubscribe(username: string, binding: PushBinding, endpoint: string): Promise<void> {
      validatePushEndpoint(endpoint);
      await database.transaction(async (tx) => {
        const employeeId = await actor(tx, username, true, binding.expectedEmployeeId);
        await lockEndpointForWrite(tx, endpoint);
        const { rows } = await tx.query(
          "SELECT id FROM push_subscriptions WHERE employee_id=$1 AND endpoint_hash=$2 AND session_hash=$3 FOR UPDATE",
          [employeeId, endpointHash(endpoint), binding.hash]
        );
        await requireWriteCustody(binding);
        if (!rows[0]) return;
        await tx.query("DELETE FROM push_deliveries WHERE subscription_id=$1", [
          String(rows[0].id),
        ]);
        await tx.query("DELETE FROM push_subscriptions WHERE id=$1", [String(rows[0].id)]);
      });
    },
    async revokeSession(hash: string): Promise<void> {
      await database.transaction(async (tx) => {
        // Bound this best-effort cleanup only; SET LOCAL cannot leak into pool users.
        await tx.query("SET LOCAL lock_timeout = '1000ms'");
        await tx.query("SET LOCAL statement_timeout = '2000ms'");
        await tx.query(
          "SELECT id FROM push_subscriptions WHERE session_hash=$1 ORDER BY id FOR UPDATE",
          [hash]
        );
        await tx.query(
          "DELETE FROM push_deliveries WHERE subscription_id IN (SELECT id FROM push_subscriptions WHERE session_hash=$1)",
          [hash]
        );
        await tx.query("DELETE FROM push_subscriptions WHERE session_hash=$1", [hash]);
      });
    },
    async removeSubscription(id: string, revision: string): Promise<void> {
      await database.transaction(async (tx) => {
        const { rows } = await tx.query(
          "SELECT id FROM push_subscriptions WHERE id=$1 AND revision=$2 FOR UPDATE",
          [id, revision]
        );
        if (!rows[0]) return;
        await tx.query("DELETE FROM push_deliveries WHERE subscription_id=$1", [id]);
        await tx.query("DELETE FROM push_subscriptions WHERE id=$1 AND revision=$2", [
          id,
          revision,
        ]);
      });
    },
    async cleanup(now: Date): Promise<void> {
      await database.transaction(async (tx) => {
        await tx.query(
          "SELECT id FROM push_subscriptions WHERE expires_at<=$1 ORDER BY id FOR UPDATE",
          [now]
        );
        await tx.query(
          "DELETE FROM push_deliveries WHERE subscription_id IN (SELECT id FROM push_subscriptions WHERE expires_at<=$1)",
          [now]
        );
        await tx.query("DELETE FROM push_subscriptions WHERE expires_at<=$1", [now]);
        await tx.query(
          "DELETE FROM push_deliveries WHERE NOT active AND state<>'sending' AND updated_at<$1",
          [new Date(now.getTime() - 2_592_000_000)]
        );
      });
    },
    async reconcile(
      subscription: StoredPushSubscription,
      type: EmailEventType,
      tasks: EmailTask[],
      now: Date
    ): Promise<void> {
      if (
        type === "induction_work" ||
        tasks.length > 5000 ||
        tasks.some(
          (task) =>
            task.type !== type ||
            task.recipientId !== subscription.employeeId ||
            !/^[1-9][0-9]{0,9}(?::[1-9][0-9]{0,9})?$/.test(task.key)
        )
      ) {
        throw new PushError(400, "Invalid notification task references.");
      }
      await database.transaction(async (tx) => {
        const { rows } = await tx.query(
          "SELECT * FROM push_subscriptions WHERE id=$1 AND revision=$2 AND expires_at>$3 FOR UPDATE",
          [subscription.id, subscription.revision, now]
        );
        if (!rows[0]) return;
        const current = subscriptionFrom(rows[0]);
        const keys = current.events.includes(type)
          ? [...new Set(tasks.map((task) => task.key))]
          : [];
        await tx.query(
          `UPDATE push_deliveries SET active=false,state=CASE WHEN state IN ('queued','retry') THEN 'cancelled' ELSE state END,updated_at=$4
          WHERE subscription_id=$1 AND revision=$2 AND event_type=$3 AND active AND task_key NOT IN (SELECT jsonb_array_elements_text($5::jsonb))`,
          [subscription.id, subscription.revision, type, now, JSON.stringify(keys)]
        );
        for (const key of keys) {
          await tx.query(
            `INSERT INTO push_deliveries (subscription_id,revision,event_type,task_key,created_at,updated_at,available_at)
            VALUES ($1,$2,$3,$4,$5,$5,$5) ON CONFLICT (subscription_id,revision,event_type,task_key) WHERE active DO NOTHING`,
            [subscription.id, subscription.revision, type, key, now]
          );
        }
      });
    },
    async claim(now: Date): Promise<ClaimedPushDelivery | null> {
      return database.transaction(async (tx) => {
        // A process can disappear after provider acceptance but before recording it.
        // Never turn an uncertain sending lease into an automatic duplicate send.
        await tx.query(
          "UPDATE push_deliveries SET state='ambiguous',lease_token=NULL,lease_until=NULL,updated_at=$1 WHERE state='sending' AND lease_until<=$1",
          [now]
        );
        await tx.query(
          "UPDATE push_deliveries SET state='cancelled',updated_at=$1 WHERE state IN ('queued','retry') AND created_at<$2",
          [now, new Date(now.getTime() - 21_600_000)]
        );
        const token = randomUUID();
        const { rows } = await tx.query(
          `WITH candidate AS (
          SELECT d.id FROM push_deliveries d JOIN push_subscriptions s ON s.id=d.subscription_id AND s.revision=d.revision
          WHERE d.active AND d.state IN ('queued','retry') AND d.available_at<=$1 AND d.attempts<5 AND s.expires_at>$1
          ORDER BY d.available_at,d.id FOR UPDATE OF d SKIP LOCKED LIMIT 1)
          UPDATE push_deliveries SET state='sending',attempts=attempts+1,lease_token=$2,lease_until=$3,updated_at=$1
          WHERE id IN (SELECT id FROM candidate) RETURNING *`,
          [now, token, new Date(now.getTime() + 300_000)]
        );
        const row = rows[0];
        return row
          ? {
              id: String(row.id),
              subscriptionId: String(row.subscription_id),
              revision: String(row.revision),
              type: row.event_type as EmailEventType,
              key: String(row.task_key),
              attempts: Number(row.attempts),
              leaseToken: token,
            }
          : null;
      });
    },
    async finish(
      delivery: ClaimedPushDelivery,
      state: PushDeliveryResult,
      now: Date,
      availableAt = now
    ): Promise<boolean> {
      const result = await database.query(
        "UPDATE push_deliveries SET state=$3::text,active=CASE WHEN $3::text='cancelled' THEN false ELSE active END,lease_token=NULL,lease_until=NULL,updated_at=$4,available_at=$5 WHERE id=$1 AND lease_token=$2 AND state='sending'",
        [delivery.id, delivery.leaseToken, state, now, availableAt]
      );
      return result.rowCount === 1;
    },
  };
}
export type PushStore = ReturnType<typeof createPushStore>;
