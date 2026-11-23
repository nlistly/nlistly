import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  customType,
  index,
  jsonb,
  pgTable,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import type { EmailTask, EmailEventSetting, EmailTemplate } from "@nlistly/shared";
import { employees } from "./schema.js";
// Machine keys, including scheduled timezone literals, remain case-sensitive.
const binaryVarchar = customType<{
  data: string;
  driverData: string;
  config: { length: number };
  configRequired: true;
}>({
  dataType: ({ length }) => `varchar(${length}) COLLATE "C"`,
});
export const emailSettings = pgTable(
  "email_settings",
  {
    settingKey: binaryVarchar("setting_key", { length: 40 }).primaryKey(),
    value: jsonb()
      .$type<Omit<EmailEventSetting, "type" | "version"> | Omit<EmailTemplate, "version">>()
      .notNull(),
    version: bigint({ mode: "number" }).notNull(),
    updatedByEmployeeId: bigint("updated_by_employee_id", { mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    updatedAt: timestamp("updated_at", {
      withTimezone: true,
      mode: "date",
      precision: 3,
    }).notNull(),
  },
  () => [
    check(
      "email_settings_unsigned",
      sql`"version" between 0 and 4294967295 and "updated_by_employee_id" between 0 and 4294967295`
    ),
  ]
);
export const emailSettingAudit = pgTable(
  "email_setting_audit",
  {
    id: bigint({ mode: "number" })
      .generatedByDefaultAsIdentity({ maxValue: 4294967295 })
      .primaryKey(),
    settingKey: binaryVarchar("setting_key", { length: 40 }).notNull(),
    version: bigint({ mode: "number" }).notNull(),
    actorEmployeeId: bigint("actor_employee_id", { mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    beforeValue: jsonb("before_value").$type<EmailEventSetting | EmailTemplate>().notNull(),
    afterValue: jsonb("after_value").$type<EmailEventSetting | EmailTemplate>().notNull(),
    createdAt: timestamp("created_at", {
      withTimezone: true,
      mode: "date",
      precision: 3,
    }).notNull(),
  },
  (t) => [
    check(
      "email_setting_audit_unsigned",
      sql`"id" between 0 and 4294967295 and "version" between 0 and 4294967295 and "actor_employee_id" between 0 and 4294967295`
    ),
    uniqueIndex("email_audit_version").on(t.settingKey, t.version),
  ]
);
export const emailOutbox = pgTable(
  "email_outbox",
  {
    id: bigint({ mode: "number" })
      .generatedByDefaultAsIdentity({ maxValue: 4294967295 })
      .primaryKey(),
    eventType: binaryVarchar("event_type", { length: 40 }).notNull(),
    recipientId: bigint("recipient_id", { mode: "number" })
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    eventKey: binaryVarchar("event_key", { length: 191 }).notNull(),
    windowKey: binaryVarchar("window_key", { length: 80 }).notNull(),
    tasks: jsonb().$type<EmailTask[]>().notNull(),
    state: varchar({ length: 20 }).notNull().default("queued"),
    attempts: bigint({ mode: "number" }).notNull().default(0),
    availableAt: timestamp("available_at", {
      withTimezone: true,
      mode: "date",
      precision: 3,
    }).notNull(),
    leaseToken: varchar("lease_token", { length: 36 }),
    leaseUntil: timestamp("lease_until", { withTimezone: true, mode: "date", precision: 3 }),
    messageId: varchar("message_id", { length: 100 }).notNull(),
    reason: varchar({ length: 100 }),
    createdAt: timestamp("created_at", {
      withTimezone: true,
      mode: "date",
      precision: 3,
    }).notNull(),
    updatedAt: timestamp("updated_at", {
      withTimezone: true,
      mode: "date",
      precision: 3,
    }).notNull(),
  },
  (t) => [
    check(
      "email_outbox_unsigned",
      sql`"id" between 0 and 4294967295 and "recipient_id" between 0 and 4294967295 and "attempts" between 0 and 4294967295`
    ),
    uniqueIndex("email_outbox_dedupe").on(t.eventType, t.recipientId, t.eventKey, t.windowKey),
    index("email_outbox_claim").on(t.state, t.availableAt),
    index("email_outbox_lease").on(t.state, t.leaseUntil),
  ]
);
