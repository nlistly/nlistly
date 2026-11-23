import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import * as webpush from "web-push";

const pair = createECDH("prime256v1");
pair.generateKeys();
const config = {
  enabled: true as const,
  appUrl: "https://nlistly.example",
  vapid: {
    subject: "mailto:ops@example.invalid",
    publicKey: pair.getPublicKey().toString("base64url"),
    privateKey: pair.getPrivateKey().toString("base64url"),
  },
};
const browser = createECDH("prime256v1");
browser.generateKeys();
const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/owned-fictional",
  keys: {
    p256dh: browser.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  },
};

describe("standard encrypted browser push transport", () => {
  it("passes only an opaque delivery reference with explicit VAPID, TTL and bounded I/O", async () => {
    const { createPushTransport } = await import("../transport.js");
    const send = vi
      .fn<typeof webpush.sendNotification>()
      .mockResolvedValue({ statusCode: 201, headers: {}, body: "" });
    const deliveryId = randomUUID();
    await createPushTransport(config, send).send(subscription, deliveryId);
    expect(send).toHaveBeenCalledWith(
      subscription,
      JSON.stringify({ deliveryId }),
      expect.objectContaining({
        TTL: 300,
        timeout: 10000,
        contentEncoding: "aes128gcm",
        urgency: "normal",
        vapidDetails: config.vapid,
      })
    );
    const details = webpush.generateRequestDetails(
      subscription,
      JSON.stringify({ deliveryId }),
      send.mock.calls[0]![2]
    );
    expect(details.headers).toMatchObject({ "Content-Encoding": "aes128gcm", TTL: 300 });
    expect(String(details.headers.Authorization)).toMatch(/^vapid t=/);
    expect(Buffer.isBuffer(details.body)).toBe(true);
    expect(details.body!.includes(Buffer.from(deliveryId))).toBe(false);
  });

  it("never calls a provider when disabled or with an unsafe capability URL", async () => {
    const { createPushTransport } = await import("../transport.js");
    const send = vi
      .fn<typeof webpush.sendNotification>()
      .mockResolvedValue({ statusCode: 201, headers: {}, body: "" });
    await expect(
      createPushTransport({ enabled: false }, send).send(subscription, randomUUID())
    ).rejects.toThrow();
    await expect(
      createPushTransport(config, send).send(
        { ...subscription, endpoint: "https://127.0.0.1/private" },
        randomUUID()
      )
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
});
