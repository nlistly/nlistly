import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import type { EmailEventType } from "@nlistly/shared";
import { employees } from "./schema.js";

const instant = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date", precision: 3 });

/** Browser capability URLs and encryption secrets are never ordinary read DTOs. */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid().primaryKey().defaultRandom(),
    employeeId: bigint("employee_id", { mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    endpoint: text().notNull(),
    endpointHash: varchar("endpoint_hash", { length: 64 }).notNull(),
    p256dh: varchar({ length: 87 }).notNull(),
    auth: varchar({ length: 22 }).notNull(),
    events: jsonb().$type<EmailEventType[]>().notNull(),
    sessionHash: varchar("session_hash", { length: 64 }).notNull(),
    expiresAt: instant("expires_at").notNull(),
    revision: uuid().notNull().defaultRandom(),
    createdAt: instant("created_at").notNull().defaultNow(),
    updatedAt: instant("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("push_subscription_endpoint").on(t.endpointHash),
    index("push_subscription_session").on(t.sessionHash),
    index("push_subscription_expiry").on(t.expiresAt),
    check("push_subscription_employee", sql`${t.employeeId} between 1 and 4294967295`),
    check("push_subscription_endpoint_length", sql`length(${t.endpoint}) between 1 and 2048`),
    check(
      "push_subscription_events",
      sql`jsonb_typeof(${t.events}) = 'array' and jsonb_array_length(${t.events}) <= 7 and ${t.events} <@ '["panel_assigned","screen_cvs","publish_notes","review_results","final_assessments","offer_updates","induction_work"]'::jsonb`
    ),
  ]
);

/** Reference-only durable outbox; an active receipt suppresses unchanged work. */
export const pushDeliveries = pgTable(
  "push_deliveries",
  {
    id: uuid().primaryKey().defaultRandom(),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => pushSubscriptions.id, { onDelete: "restrict" }),
    revision: uuid().notNull(),
    eventType: varchar("event_type", { length: 40 }).$type<EmailEventType>().notNull(),
    taskKey: varchar("task_key", { length: 100 }).notNull(),
    active: boolean().notNull().default(true),
    state: varchar({ length: 16 }).notNull().default("queued"),
    attempts: integer().notNull().default(0),
    availableAt: instant("available_at").notNull().defaultNow(),
    leaseToken: uuid("lease_token"),
    leaseUntil: instant("lease_until"),
    createdAt: instant("created_at").notNull().defaultNow(),
    updatedAt: instant("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("push_delivery_active_task")
      .on(t.subscriptionId, t.revision, t.eventType, t.taskKey)
      .where(sql`${t.active}`),
    index("push_delivery_claim").on(t.state, t.availableAt),
    index("push_delivery_lease").on(t.state, t.leaseUntil),
    check(
      "push_delivery_event",
      sql`${t.eventType} in ('panel_assigned','screen_cvs','publish_notes','review_results','final_assessments','offer_updates','induction_work')`
    ),
    check("push_delivery_attempts", sql`${t.attempts} between 0 and 5`),
    check(
      "push_delivery_state",
      sql`${t.state} in ('queued','sending','accepted','retry','failed','cancelled','ambiguous')`
    ),
  ]
);
