import type { EmailEventType, EmailEventSetting, EmailTemplate } from "@nlistly/shared";
export const EVENT_TYPES: readonly EmailEventType[] = [
  "panel_assigned",
  "screen_cvs",
  "publish_notes",
  "review_results",
  "final_assessments",
  "offer_updates",
  "induction_work",
];
export const DIGEST_CONTENT = {
  subject: "Your Nlistly work digest - {{count}} item(s)",
  bodyHtml: "<p>Hello {{recipientName}},</p><p>Your current work:</p>{{items}}",
};
export function defaultEvent(type: EmailEventType): EmailEventSetting {
  return {
    type,
    enabled: false,
    cadence:
      type === "induction_work" ? "digest" : type === "panel_assigned" ? "immediate" : "daily",
    time: "09:00",
    weekday: 1,
    includeInDigest: false,
    subject: "{{eventName}} - {{count}} item(s)",
    bodyHtml: "<p>Hello {{recipientName}},</p><p>Your {{eventName}} work:</p>{{items}}",
    version: 1,
  };
}
export function defaultTemplate(): EmailTemplate {
  return {
    version: 1,
    brandName: "Nlistly",
    headerHtml: "<p>Your recruitment work</p>",
    footerHtml: "<p>Sign in to Nlistly to view current work. Do not forward this message.</p>",
    accentColor: "#0057b8",
    logo: null,
    digest: { cadence: "weekly", time: "09:00", weekday: 1 },
  };
}
