import { eq } from "drizzle-orm";
import { defaultMenuSettings, menuSettingsError, type MenuSettings } from "@nlistly/shared";
import { db as productionDb } from "../index.js";
import { auditEvents, employees, generalSettings } from "../schema.js";
import { readDatabaseSnapshot } from "../readSnapshot.js";

const key = "main_menu";
export type MenuSettingsResult =
  { status: "updated"; settings: MenuSettings } | { status: "stale" | "forbidden" };
export type MenuSettingsStore = {
  get: () => Promise<MenuSettings>;
  update: (input: MenuSettings, username: string) => Promise<MenuSettingsResult>;
  resetContext: (username: string) => Promise<{ version: number } | undefined>;
  reset: (version: number, username: string) => Promise<MenuSettingsResult>;
};
function decode(row: typeof generalSettings.$inferSelect, upgrade = false): MenuSettings {
  const stored = (row.value as { nodes?: unknown } | null)?.nodes;
  let nodes = stored;
  let version = row.version;
  if (upgrade && Array.isArray(stored)) {
    const ids = new Set(stored.map((node) => node?.id));
    const additions = defaultMenuSettings().nodes.flatMap((node) =>
      node.kind === "page" && !ids.has(node.id)
        ? [{ ...node, parentId: ids.has(node.parentId) ? node.parentId : null }]
        : []
    );
    if (additions.length) {
      nodes = [...stored, ...additions];
      version += 1;
    }
  }
  const settings = { nodes, version };
  if (menuSettingsError(settings)) throw new Error("Invalid stored menu configuration");
  return settings as MenuSettings;
}
export function createMenuSettingsStore(database = productionDb): MenuSettingsStore {
  async function replace(
    input: MenuSettings,
    username: string,
    reset: boolean
  ): Promise<MenuSettingsResult> {
    if (menuSettingsError(input)) throw new Error("Invalid menu configuration");
    return database.transaction(
      async (tx) => {
        const [actor] = await tx
          .select()
          .from(employees)
          .where(eq(employees.namecode, username))
          .for("update");
        if (!actor || actor.disabled || actor.securityRole !== "admin")
          return { status: "forbidden" };
        if (input.version === 1)
          await tx
            .insert(generalSettings)
            .values({ key, value: { nodes: defaultMenuSettings().nodes }, version: 1 })
            .onConflictDoNothing({ target: generalSettings.key });
        const [row] = await tx
          .select()
          .from(generalSettings)
          .where(eq(generalSettings.key, key))
          .for("update");
        if (!row || row.version !== input.version) return { status: "stale" };
        // Ordinary edits require a readable layout. Only a separately confirmed,
        // version-bound reset may replace invalid JSON; retain it in the audit.
        const before = reset ? { value: row.value, version: row.version } : decode(row);
        const settings = { nodes: input.nodes, version: row.version + 1 };
        await tx
          .update(generalSettings)
          .set({ value: { nodes: settings.nodes }, version: settings.version })
          .where(eq(generalSettings.key, key));
        await tx.insert(auditEvents).values({
          entityType: key,
          entityId: 1,
          action: reset ? "reset" : "updated",
          changedBy: username,
          changedByEmployeeId: actor.id,
          details: { before, after: settings },
        });
        return { status: "updated", settings };
      },
      { isolationLevel: "read committed" }
    );
  }
  return {
    async get() {
      const [row] = await database
        .select()
        .from(generalSettings)
        .where(eq(generalSettings.key, key));
      if (!row) return defaultMenuSettings();
      const settings = decode(row, true);
      if (settings.version === row.version) return settings;

      // Another reader or an administrator could have changed the row since the first read.
      return database.transaction(
        async (tx) => {
          const [current] = await tx
            .select()
            .from(generalSettings)
            .where(eq(generalSettings.key, key))
            .for("update");
          if (!current) return defaultMenuSettings();
          const upgraded = decode(current, true);
          if (upgraded.version !== current.version) {
            await tx
              .update(generalSettings)
              .set({
                value: { ...(current.value as object), nodes: upgraded.nodes },
                version: upgraded.version,
              })
              .where(eq(generalSettings.key, key));
          }
          return upgraded;
        },
        { isolationLevel: "read committed" }
      );
    },
    async update(input, username) {
      return replace(input, username, false);
    },
    async resetContext(username) {
      return readDatabaseSnapshot(database, async (tx) => {
        const [actor] = await tx.select().from(employees).where(eq(employees.namecode, username));
        if (!actor || actor.disabled || actor.securityRole !== "admin") return undefined;
        const [row] = await tx
          .select({ version: generalSettings.version })
          .from(generalSettings)
          .where(eq(generalSettings.key, key));
        return { version: row?.version ?? 1 };
      });
    },
    async reset(version, username) {
      return replace({ ...defaultMenuSettings(), version }, username, true);
    },
  };
}
