import {
  bigint,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { inductions } from "./inductionSchema.js";
import { pushSubscriptions } from "./pushSchema.js";

/** One current consent activation per subscription; absence means no induction consent. */
export const inductionPushActivations = pgTable(
  "induction_push_activations",
  {
    subscriptionId: uuid("subscription_id").primaryKey(),
    revision: uuid().notNull(),
    activationId: uuid("activation_id").notNull().defaultRandom(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date", precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "induction_push_activation_subscription",
      columns: [table.subscriptionId],
      foreignColumns: [pushSubscriptions.id],
    }).onDelete("cascade"),
  ]
);

/** Retain dedupe even after a delivery becomes terminal/inactive. */
export const inductionPushReceipts = pgTable(
  "induction_push_receipts",
  {
    subscriptionId: uuid("subscription_id").notNull(),
    activationId: uuid("activation_id").notNull(),
    inductionId: bigint("induction_id", { mode: "number" })
      .notNull()
      .references(() => inductions.id, { onDelete: "restrict" }),
  },
  (table) => [
    primaryKey({
      name: "induction_push_receipt_pk",
      columns: [table.subscriptionId, table.activationId, table.inductionId],
    }),
    foreignKey({
      name: "induction_push_receipt_subscription",
      columns: [table.subscriptionId],
      foreignColumns: [pushSubscriptions.id],
    }).onDelete("cascade"),
    index("induction_push_receipts_induction").on(table.inductionId),
  ]
);
