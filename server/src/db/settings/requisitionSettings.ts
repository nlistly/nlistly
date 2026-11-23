import { eq } from "drizzle-orm";
import {
  hasPermission,
  requisitionTemplateError,
  type RequisitionLinkSettings,
  type SecurityRole,
} from "@nlistly/shared";
import { db as productionDb } from "../index.js";
import { auditEvents, employees, generalSettings } from "../schema.js";

const settingsKey = "requisition_links";
function linkSettings(row: typeof generalSettings.$inferSelect): RequisitionLinkSettings {
  const value = row.value;
  if (
    !value ||
    typeof value !== "object" ||
    !("rar" in value) ||
    !("req" in value) ||
    (value.rar !== null && typeof value.rar !== "string") ||
    (value.req !== null && typeof value.req !== "string") ||
    requisitionTemplateError(value.rar, "rar") ||
    requisitionTemplateError(value.req, "req")
  ) {
    throw new Error("Invalid stored requisition link configuration");
  }
  return { rar: value.rar, req: value.req, version: row.version };
}

export type RequisitionSettingsResult =
  | { status: "updated"; settings: RequisitionLinkSettings }
  | { status: "stale" }
  | { status: "forbidden" };
export type RequisitionLinkSettingsStore = {
  get: () => Promise<RequisitionLinkSettings>;
  update: (input: RequisitionLinkSettings, username: string) => Promise<RequisitionSettingsResult>;
};

export function createRequisitionLinkSettingsStore(
  database = productionDb
): RequisitionLinkSettingsStore {
  return {
    async get() {
      const [row] = await database
        .select()
        .from(generalSettings)
        .where(eq(generalSettings.key, settingsKey));
      return row ? linkSettings(row) : { rar: null, req: null, version: 1 };
    },
    async update(input, username) {
      if (requisitionTemplateError(input.rar, "rar") || requisitionTemplateError(input.req, "req"))
        throw new Error("Invalid requisition link configuration");
      return database.transaction(
        async (tx) => {
          // Recheck the current administrator under the same transaction as the write.
          const [actor] = await tx
            .select()
            .from(employees)
            .where(eq(employees.namecode, username))
            .for("update");
          if (
            !actor ||
            actor.disabled ||
            !hasPermission(actor.securityRole as SecurityRole | null, "manage:settings")
          )
            return { status: "forbidden" as const };
          // Fresh PostgreSQL installations have no mutable configuration rows.
          // Initialize only this key without overwriting a concurrent winner;
          // never catch a unique violation inside an aborted transaction.
          if (input.version === 1) {
            await tx
              .insert(generalSettings)
              .values({ key: settingsKey, value: { rar: null, req: null }, version: 1 })
              .onConflictDoNothing({ target: generalSettings.key });
          }
          const [row] = await tx
            .select()
            .from(generalSettings)
            .where(eq(generalSettings.key, settingsKey))
            .for("update");
          if (!row || row.version !== input.version) return { status: "stale" as const };
          const before = linkSettings(row);
          const settings = { rar: input.rar, req: input.req, version: before.version + 1 };
          await tx
            .update(generalSettings)
            .set({ value: { rar: input.rar, req: input.req }, version: settings.version })
            .where(eq(generalSettings.key, settingsKey));
          await tx.insert(auditEvents).values({
            entityType: "requisition_links",
            entityId: 1,
            action: "updated",
            changedBy: username,
            changedByEmployeeId: actor.id,
            details: {
              before: { rar: before.rar, req: before.req, version: before.version },
              after: settings,
            },
          });
          return { status: "updated" as const, settings };
        },
        { isolationLevel: "read committed" }
      );
    },
  };
}
