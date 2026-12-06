/** Notification transport identity and credentials are deliberately absent from API DTOs. */
export const EMAIL_EVENT_TYPES = [
  "panel_assigned",
  "screen_cvs",
  "publish_notes",
  "review_results",
  "final_assessments",
  "offer_updates",
  "induction_work",
] as const;
export type EmailEventType = (typeof EMAIL_EVENT_TYPES)[number];
export type EmailCadence = "disabled" | "immediate" | "daily" | "weekly" | "digest";
export type EmailMode = "disabled" | "preview" | "live";
export interface EmailSchedule {
  cadence: EmailCadence;
  time: string;
  weekday: number;
}
export interface EmailEventSetting extends EmailSchedule {
  type: EmailEventType;
  enabled: boolean;
  includeInDigest: boolean;
  subject: string;
  bodyHtml: string;
  version: number;
}
export interface EmailLogo {
  mime: "image/png" | "image/jpeg";
  base64: string;
  alt: string;
}
export interface EmailTemplate {
  version: number;
  brandName: string;
  headerHtml: string;
  footerHtml: string;
  accentColor: string;
  logo: EmailLogo | null;
  digest: { cadence: "daily" | "weekly"; time: string; weekday: number };
}
export interface EmailSettings {
  mode: EmailMode;
  timeZone: string;
  events: EmailEventSetting[];
  template: EmailTemplate;
  nextRuns: Record<string, string | null>;
}
export type EmailDeliveryState =
  | "queued"
  | "leased"
  | "sending"
  | "accepted"
  | "retry"
  | "failed"
  | "cancelled"
  | "ambiguous"
  | "preview";
export interface EmailDelivery {
  id: number;
  eventType: EmailEventType | "digest";
  recipientId: number;
  state: EmailDeliveryState;
  attempts: number;
  createdAt: string;
  updatedAt: string;
  messageId: string;
  reason: string | null;
}
export interface EmailPreview {
  subject: string;
  html: string;
  text: string;
}
export interface EmailTask {
  /** Stable business item ID. No private notes or assessment narrative. */
  key: string;
  type: EmailEventType;
  recipientId: number;
}
export interface EmailRenderItem {
  title: string;
  path: string;
}
export interface EmailRecipient {
  id: number;
  name: string;
  email: string;
  active: boolean;
}
