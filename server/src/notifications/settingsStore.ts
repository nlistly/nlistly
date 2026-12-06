import type { EmailEventType, EmailEventSetting, EmailTemplate, EmailLogo } from "@nlistly/shared";
import type { EmailDatabase } from "./store.js";
import { defaultEvent, defaultTemplate, EVENT_TYPES } from "./settings.js";
import { safeHeader, sanitiseHtml, validateLogo, checkVariables } from "./templates.js";
export class EmailSettingConflict extends Error {
  constructor() {
    super("Email settings changed. Reload before saving.");
  }
}
export class EmailSettingForbidden extends Error {
  readonly status = 403;
  constructor() {
    super("Administrator access is required to change email settings.");
  }
}
function object(input: unknown, keys: string[]): Record<string, unknown> {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !keys.includes(k))
  )
    throw new Error("Unsupported email setting field");
  return input as Record<string, unknown>;
}
function version(n: unknown): number {
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1)
    throw new Error("Invalid settings version");
  return n;
}
function schedule(input: Record<string, unknown>): { time: string; weekday: number } {
  if (
    typeof input.time !== "string" ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time) ||
    typeof input.weekday !== "number" ||
    !Number.isInteger(input.weekday) ||
    input.weekday < 1 ||
    input.weekday > 7
  )
    throw new Error("Invalid email schedule");
  return { time: input.time, weekday: input.weekday };
}
function header(input: unknown): string {
  if (typeof input !== "string") throw new Error("Invalid email header");
  return safeHeader(input);
}
function html(input: unknown): string {
  if (typeof input !== "string") throw new Error("Email content too large");
  return sanitiseHtml(input);
}
function logo(input: unknown): EmailLogo | null {
  if (input === null) return null;
  if (!input || typeof input !== "object") throw new Error("Invalid logo");
  const p = input as Record<string, unknown>;
  if (
    (p.mime !== "image/png" && p.mime !== "image/jpeg") ||
    typeof p.base64 !== "string" ||
    typeof p.alt !== "string"
  )
    throw new Error("Invalid logo");
  const result: EmailLogo = { mime: p.mime, base64: p.base64, alt: p.alt };
  validateLogo(result);
  return result;
}
export function validateEventSetting(type: EmailEventType, input: unknown): EmailEventSetting {
  if (!EVENT_TYPES.includes(type)) throw new Error("Unknown email event");
  const p = object(input, [
    "type",
    "enabled",
    "cadence",
    "time",
    "weekday",
    "includeInDigest",
    "subject",
    "bodyHtml",
    "version",
  ]);
  if (
    (p.type !== undefined && p.type !== type) ||
    typeof p.enabled !== "boolean" ||
    typeof p.includeInDigest !== "boolean"
  )
    throw new Error("Invalid event setting");
  if (
    typeof p.cadence !== "string" ||
    (type === "induction_work"
      ? !["disabled", "digest"].includes(p.cadence)
      : ![
          "disabled",
          "daily",
          "weekly",
          "digest",
          ...(type === "panel_assigned" ? ["immediate"] : []),
        ].includes(p.cadence))
  )
    throw new Error("Unsupported event cadence");
  const timing = schedule(p);
  const subject = header(p.subject);
  checkVariables(subject);
  if (!subject.trim()) throw new Error("Subject is required");
  return {
    type,
    enabled: p.enabled,
    cadence: p.cadence as EmailEventSetting["cadence"],
    ...timing,
    includeInDigest: p.includeInDigest,
    subject,
    bodyHtml: html(p.bodyHtml),
    version: version(p.version),
  };
}
export function validateTemplate(input: unknown): EmailTemplate {
  const p = object(input, [
    "version",
    "brandName",
    "headerHtml",
    "footerHtml",
    "accentColor",
    "logo",
    "digest",
  ]);
  const brandName = header(p.brandName);
  if (
    !brandName.trim() ||
    brandName.length > 100 ||
    typeof p.accentColor !== "string" ||
    !/^#[0-9a-fA-F]{6}$/.test(p.accentColor)
  )
    throw new Error("Invalid email branding");
  const digest = object(p.digest, ["cadence", "time", "weekday"]);
  const timing = schedule(digest);
  if (digest.cadence !== "daily" && digest.cadence !== "weekly")
    throw new Error("Invalid digest cadence");
  return {
    version: version(p.version),
    brandName,
    headerHtml: html(p.headerHtml),
    footerHtml: html(p.footerHtml),
    accentColor: p.accentColor,
    logo: logo(p.logo),
    digest: { cadence: digest.cadence, ...timing },
  };
}
export interface EmailAdminStore {
  read(): Promise<{ events: EmailEventSetting[]; template: EmailTemplate }>;
  saveEvent(type: EmailEventType, input: unknown, actor: string): Promise<EmailEventSetting>;
  saveTemplate(input: unknown, actor: string): Promise<EmailTemplate>;
}
interface SettingRow {
  setting_key: string;
  value: unknown;
  version: number | string;
}
function resultRows<T extends object>(result: unknown): T[] {
  if (!Array.isArray(result)) throw new Error("Expected email settings SQL rows");
  return result as T[];
}
/** JSON is trusted content; SQL owns revision and event identity, including legacy documents. */
function value<T extends { version: number }>(row: SettingRow, key = row.setting_key): T {
  const document: unknown = typeof row.value === "string" ? JSON.parse(row.value) : row.value;
  if (!document || typeof document !== "object" || Array.isArray(document))
    throw new Error("Invalid stored email setting");
  return {
    ...document,
    ...(key !== "template" ? { type: key } : {}),
    version: Number(row.version),
  } as T;
}
function storedValue(input: { version: number }): string {
  const content: Record<string, unknown> = { ...input };
  delete content.version;
  delete content.type;
  return JSON.stringify(content);
}
export function createEmailAdminStore(db: EmailDatabase): EmailAdminStore {
  async function save<T extends { version: number }>(
    key: string,
    input: T,
    initial: T,
    actor: string
  ): Promise<T> {
    safeHeader(actor);
    if (!actor || actor.length > 150) throw new Error("Invalid audit actor");
    return db.transaction(async (tx) => {
      // Follow organisation mutations' control -> employee -> domain lock order.
      // API guards are not a durable authority check: revocation can commit while
      // this write waits. Both reads below are current locking reads, not snapshots.
      const { rows: control } = await tx.query(
        "SELECT id FROM organisation_control WHERE id = 1 FOR UPDATE"
      );
      if (!resultRows<{ id: number | string }>(control).some((row) => Number(row.id) === 1))
        throw new EmailSettingForbidden();
      const { rows: actors } = await tx.query(
        'SELECT id, namecode, "securityRole", disabled FROM employees WHERE lower(namecode) = lower($1) FOR UPDATE',
        [actor]
      );
      const current = resultRows<{
        id: number | string;
        namecode: string;
        securityRole: string | null;
        disabled: number | boolean;
      }>(actors)[0];
      // Account case matches normal authentication; padding/accent folding still fails closed.
      if (
        !current ||
        current.namecode.toLowerCase() !== actor.toLowerCase() ||
        current.securityRole !== "admin" ||
        (current.disabled !== 0 && current.disabled !== false)
      )
        throw new EmailSettingForbidden();
      const now = new Date();
      await tx.query(
        "INSERT INTO email_settings (setting_key, value, version, updated_by_employee_id, updated_at) VALUES ($1, $2, 1, $3, $4) ON CONFLICT (setting_key) DO NOTHING",
        [key, storedValue(initial), Number(current.id), now]
      );
      const { rows: result } = await tx.query(
        "SELECT value, version FROM email_settings WHERE setting_key = $1 FOR UPDATE",
        [key]
      );
      const before = value<T>(resultRows<SettingRow>(result)[0]!, key);
      if (before.version !== input.version) throw new EmailSettingConflict();
      const after = { ...input, version: input.version + 1 };
      await tx.query(
        "UPDATE email_settings SET value = $1, version = $2, updated_by_employee_id = $3, updated_at = $4 WHERE setting_key = $5",
        [storedValue(after), after.version, Number(current.id), now, key]
      );
      await tx.query(
        "INSERT INTO email_setting_audit (setting_key, version, actor_employee_id, before_value, after_value, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
        [key, after.version, Number(current.id), JSON.stringify(before), JSON.stringify(after), now]
      );
      return after;
    });
  }
  return {
    async read() {
      const { rows: result } = await db.query(
        "SELECT setting_key, value, version FROM email_settings"
      );
      const all = new Map(resultRows<SettingRow>(result).map((row) => [row.setting_key, row]));
      return {
        events: EVENT_TYPES.map((type) => {
          const row = all.get(type);
          return row ? value<EmailEventSetting>(row) : defaultEvent(type);
        }),
        template: all.has("template")
          ? value<EmailTemplate>(all.get("template")!)
          : defaultTemplate(),
      };
    },
    saveEvent: (type, input, actor) =>
      save(type, validateEventSetting(type, input), defaultEvent(type), actor),
    saveTemplate: (input, actor) =>
      save("template", validateTemplate(input), defaultTemplate(), actor),
  };
}
