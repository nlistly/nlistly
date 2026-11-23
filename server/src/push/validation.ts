import { ECDH } from "node:crypto";
import { EMAIL_EVENT_TYPES, type EmailEventType } from "@nlistly/shared";
import { canonicalBase64Url } from "./config.js";
import { PushError } from "./errors.js";
import type { BrowserSubscription } from "./store.js";

function invalid(): never {
  throw new PushError(400, "Invalid desktop notification subscription.");
}

/** A browser-supplied capability URL must never become an arbitrary outbound request. */
export function validatePushEndpoint(value: unknown): string {
  if (typeof value !== "string" || value.length > 2048 || /[\s\u0000-\u001f\u007f\\]/.test(value))
    invalid();
  try {
    const url = new URL(value);
    const trusted =
      ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"].includes(
        url.hostname
      ) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.notify\.windows\.com$/.test(url.hostname);
    if (
      url.protocol !== "https:" ||
      !trusted ||
      url.port ||
      url.username ||
      url.password ||
      url.hash ||
      url.pathname === "/"
    )
      invalid();
  } catch {
    invalid();
  }
  return value;
}
export function validatePushEvents(value: unknown): EmailEventType[] {
  if (
    !Array.isArray(value) ||
    value.length > EMAIL_EVENT_TYPES.length ||
    new Set(value).size !== value.length ||
    value.some((event: unknown) => !EMAIL_EVENT_TYPES.includes(event as EmailEventType))
  )
    invalid();
  return [...value] as EmailEventType[];
}
export function validateBrowserSubscription(value: unknown): BrowserSubscription {
  if (!value || typeof value !== "object" || !("endpoint" in value) || !("keys" in value))
    invalid();
  const endpoint = validatePushEndpoint(value.endpoint);
  const keys = value.keys;
  if (
    !keys ||
    typeof keys !== "object" ||
    !("p256dh" in keys) ||
    !("auth" in keys) ||
    !canonicalBase64Url(keys.p256dh, 65) ||
    !canonicalBase64Url(keys.auth, 16)
  )
    invalid();
  try {
    const bytes = Buffer.from(keys.p256dh, "base64url");
    if (bytes[0] !== 4) invalid();
    ECDH.convertKey(bytes, "prime256v1", undefined, undefined, "uncompressed");
  } catch {
    invalid();
  }
  const expirationTime = "expirationTime" in value ? value.expirationTime : undefined;
  if (
    expirationTime !== undefined &&
    expirationTime !== null &&
    (typeof expirationTime !== "number" ||
      !Number.isSafeInteger(expirationTime) ||
      expirationTime < 1)
  )
    invalid();
  return {
    endpoint,
    keys: { p256dh: keys.p256dh, auth: keys.auth },
    ...(expirationTime === undefined ? {} : { expirationTime }),
  };
}
