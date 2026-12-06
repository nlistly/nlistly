export const PUSH_EVENT_TYPES = [
  "panel_assigned",
  "screen_cvs",
  "publish_notes",
  "review_results",
  "final_assessments",
  "offer_updates",
  "induction_work",
] as const;

export type PushEventType = (typeof PUSH_EVENT_TYPES)[number];

export interface PushConfiguration {
  enabled: boolean;
  publicKey: string | null;
  /** Non-authenticating opaque binding to the current real application session. */
  sessionEpoch: string | null;
  employeeId: number | null;
}

export interface BrowserPushSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: { p256dh: string; auth: string };
}

export interface PushSubscriptionState {
  subscribed: boolean;
  events: PushEventType[];
}

export interface PushNotificationMessage {
  title: string;
  body: string;
  url: string;
  tag: string;
}
