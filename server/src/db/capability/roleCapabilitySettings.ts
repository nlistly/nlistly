import { eq } from "drizzle-orm";
import type { db } from "../index.js";
import { roleCapabilitySettings, roles } from "../schema.js";

type Reader = Pick<typeof db, "select" | "insert">;
export type RoleCapabilitySettings = Omit<typeof roleCapabilitySettings.$inferSelect, "roleId">;
export function initialRoleCapabilitySettings(): RoleCapabilitySettings {
  return {
    competencyRequirementRevision: 1,
    analyticsBenchmarkFrameworkVersionId: null,
    analyticsBenchmarkRevision: 1,
    analyticsBenchmarkSettings: [],
  };
}
export function mergeRoleCapabilitySettings(
  role: typeof roles.$inferSelect,
  settings?: typeof roleCapabilitySettings.$inferSelect
) {
  const values = settings ?? initialRoleCapabilitySettings();
  return {
    ...role,
    competencyRequirementRevision: values.competencyRequirementRevision,
    analyticsBenchmarkFrameworkVersionId: values.analyticsBenchmarkFrameworkVersionId,
    analyticsBenchmarkRevision: values.analyticsBenchmarkRevision,
    analyticsBenchmarkSettings: values.analyticsBenchmarkSettings,
  };
}
/** Locked callers retain their existing people -> discipline -> competency -> role
 * order. Settings are re-read only AFTER the parent role lock is acquired.
 * Optional reads tolerate raw fixture roles without creating rows in read views.
 */
export async function readRoleCapability(connection: Reader, id: number, lock = false) {
  const query = connection.select().from(roles).where(eq(roles.id, id));
  const [role] = await (lock ? query.for("update") : query);
  if (!role) return undefined;
  const settingsQuery = connection
    .select()
    .from(roleCapabilitySettings)
    .where(eq(roleCapabilitySettings.roleId, id));
  const [settings] = await (lock ? settingsQuery.for("update") : settingsQuery);
  return mergeRoleCapabilitySettings(role, settings);
}
/** Caller MUST hold the parent role lock (or have inserted that role in this TX).
 * Never upsert defaults over an existing revision or pinned JSON configuration.
 */
export async function ensureRoleCapabilitySettings(connection: Reader, roleId: number) {
  const [existing] = await connection
    .select()
    .from(roleCapabilitySettings)
    .where(eq(roleCapabilitySettings.roleId, roleId))
    .for("update");
  if (!existing)
    await connection
      .insert(roleCapabilitySettings)
      .values({ roleId, ...initialRoleCapabilitySettings() });
}
