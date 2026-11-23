import { createECDH } from "node:crypto";
import { describe, expect, it } from "vitest";

const pair = createECDH("prime256v1");
pair.generateKeys();
const valid = {
  PUSH_ENABLED: "true",
  PUSH_APP_URL: "https://nlistly.example",
  PUSH_VAPID_SUBJECT: "mailto:operations@example.invalid",
  PUSH_VAPID_PUBLIC_KEY: pair.getPublicKey().toString("base64url"),
  PUSH_VAPID_PRIVATE_KEY: pair.getPrivateKey().toString("base64url"),
};

describe("independent opt-in push configuration", () => {
  it("is disabled without keys or any email configuration", async () => {
    const { readPushConfig } = await import("../config.js");
    expect(readPushConfig({})).toEqual({ enabled: false });
    expect(readPushConfig({ PUSH_ENABLED: "false" })).toEqual({ enabled: false });
  });

  it("accepts matching persistent VAPID keys and a canonical HTTPS origin", async () => {
    const { readPushConfig } = await import("../config.js");
    expect(readPushConfig(valid)).toEqual({
      enabled: true,
      appUrl: valid.PUSH_APP_URL,
      vapid: {
        subject: valid.PUSH_VAPID_SUBJECT,
        publicKey: valid.PUSH_VAPID_PUBLIC_KEY,
        privateKey: valid.PUSH_VAPID_PRIVATE_KEY,
      },
    });
  });

  it.each([
    { PUSH_ENABLED: "yes" },
    { PUSH_APP_URL: "http://nlistly.example" },
    { PUSH_APP_URL: "https://nlistly.example/nested" },
    { PUSH_APP_URL: "https://user:secret@nlistly.example" },
    { PUSH_APP_URL: "https://nlistly.example?tracking=1" },
    { PUSH_VAPID_SUBJECT: "javascript:alert(1)" },
    { PUSH_VAPID_SUBJECT: "mailto:ops@localhost" },
    { PUSH_VAPID_PRIVATE_KEY: "malformed-secret" },
    { PUSH_VAPID_PUBLIC_KEY: `${valid.PUSH_VAPID_PUBLIC_KEY}=` },
  ])("refuses invalid settings without returning their values", async (change) => {
    const { readPushConfig } = await import("../config.js");
    expect(() => readPushConfig({ ...valid, ...change })).toThrow(/^Invalid PUSH_/);
  });

  it("rejects a valid public key from a different pair", async () => {
    const { readPushConfig } = await import("../config.js");
    const other = createECDH("prime256v1");
    other.generateKeys();
    expect(() =>
      readPushConfig({
        ...valid,
        PUSH_VAPID_PUBLIC_KEY: other.getPublicKey().toString("base64url"),
      })
    ).toThrow("Invalid PUSH_VAPID_PUBLIC_KEY");
  });
});
