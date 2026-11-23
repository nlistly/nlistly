import { createECDH } from "node:crypto";

export type PushConfig =
  | { enabled: false }
  | {
      enabled: true;
      appUrl: string;
      vapid: { subject: string; publicKey: string; privateKey: string };
    };

function invalid(key: string): never {
  throw new Error(`Invalid ${key}`);
}

export function canonicalBase64Url(value: unknown, bytes: number): value is string {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9_-]+$/.test(value) &&
    Buffer.from(value, "base64url").length === bytes &&
    Buffer.from(value, "base64url").toString("base64url") === value
  );
}

/** Pure validation. Disabled push never requires credentials or constructs a transport. */
export function readPushConfig(
  environment: Readonly<Record<string, string | undefined>>
): PushConfig {
  const enabled = environment.PUSH_ENABLED || "false";
  if (enabled === "false") return { enabled: false };
  if (enabled !== "true") invalid("PUSH_ENABLED");
  const appUrl = environment.PUSH_APP_URL ?? "";
  try {
    const parsed = new URL(appUrl);
    if (
      parsed.protocol !== "https:" ||
      (appUrl !== parsed.origin && appUrl !== `${parsed.origin}/`) ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    )
      invalid("PUSH_APP_URL");
  } catch {
    invalid("PUSH_APP_URL");
  }
  const subject = environment.PUSH_VAPID_SUBJECT ?? "";
  if (!/^mailto:[^\s@?]+@[^\s@?.]+(?:\.[^\s@?.]+)+$/.test(subject)) {
    try {
      const parsed = new URL(subject);
      if (
        parsed.protocol !== "https:" ||
        !parsed.hostname.includes(".") ||
        parsed.hostname === "localhost" ||
        parsed.username ||
        parsed.password ||
        /[\s\u0000-\u001f\u007f]/.test(subject)
      )
        invalid("PUSH_VAPID_SUBJECT");
    } catch {
      invalid("PUSH_VAPID_SUBJECT");
    }
  }
  const privateKey = environment.PUSH_VAPID_PRIVATE_KEY;
  const publicKey = environment.PUSH_VAPID_PUBLIC_KEY;
  if (!canonicalBase64Url(privateKey, 32)) invalid("PUSH_VAPID_PRIVATE_KEY");
  if (!canonicalBase64Url(publicKey, 65)) invalid("PUSH_VAPID_PUBLIC_KEY");
  try {
    const pair = createECDH("prime256v1");
    pair.setPrivateKey(Buffer.from(privateKey, "base64url"));
    if (pair.getPublicKey().toString("base64url") !== publicKey) invalid("PUSH_VAPID_PUBLIC_KEY");
  } catch {
    invalid("PUSH_VAPID_PUBLIC_KEY");
  }
  return { enabled: true, appUrl, vapid: { subject, publicKey, privateKey } };
}
