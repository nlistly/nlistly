import { createHash } from "node:crypto";
import https from "node:https";
import type { ClientRequest, IncomingMessage } from "node:http";
import * as webpush from "web-push";
import type { PushConfig } from "./config.js";
import { PushError } from "./errors.js";
import type { BrowserSubscription } from "./store.js";
import { validateBrowserSubscription } from "./validation.js";

type PushSender = (
  subscription: webpush.PushSubscription,
  payload: string,
  options: webpush.RequestOptions
) => Promise<unknown>;

const sendBounded: PushSender = async (subscription, payload, options) => {
  const details = webpush.generateRequestDetails(subscription, payload, options);
  await new Promise<void>((resolve, reject) => {
    let request: ClientRequest | undefined;
    let response: IncomingMessage | undefined;
    let settled = false;
    // Socket inactivity alone is not a total deadline (a provider can drip bytes).
    // This timer owns the real request/response, including DNS/TLS setup waits.
    const deadline = setTimeout(fail, 10_000);
    function fail() {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      // Do not expose capability URLs, encrypted bytes or native error details.
      response?.destroy();
      request?.destroy();
      reject(new Error("Desktop notification delivery was not acknowledged."));
    }
    try {
      const endpoint = new URL(details.endpoint);
      request = https.request(
        {
          hostname: endpoint.hostname,
          port: endpoint.port,
          path: endpoint.pathname + endpoint.search,
          method: details.method,
          headers: details.headers,
          timeout: options.timeout,
          agent: false,
        },
        (incoming) => {
          response = incoming;
          let responseBytes = 0;
          incoming.on("data", (chunk: Buffer) => {
            responseBytes += chunk.length;
            // Only completion/status/Retry-After matter; never retain provider bodies.
            if (responseBytes > 65_536) fail();
          });
          incoming.on("aborted", fail);
          incoming.on("error", fail);
          incoming.on("close", () => {
            if (!incoming.complete) fail();
          });
          incoming.on("end", () => {
            if (settled) return;
            if (!incoming.complete || incoming.statusCode === undefined) {
              fail();
              return;
            }
            settled = true;
            clearTimeout(deadline);
            if (incoming.statusCode >= 200 && incoming.statusCode <= 299) {
              resolve();
            } else {
              const retryAfter = incoming.headers["retry-after"];
              reject(
                Object.assign(new Error("Desktop notification service rejected the request."), {
                  statusCode: incoming.statusCode,
                  headers: typeof retryAfter === "string" ? { "retry-after": retryAfter } : {},
                })
              );
            }
          });
          incoming.resume();
        }
      );
      request.on("error", fail);
      request.on("timeout", fail);
      request.on("close", () => {
        if (!response?.complete) fail();
      });
      request.end(details.body);
    } catch {
      fail();
    }
  });
};

export function createPushTransport(config: PushConfig, send: PushSender = sendBounded) {
  return {
    async send(subscription: BrowserSubscription, deliveryId: string): Promise<void> {
      if (!config.enabled) throw new PushError(503, "Desktop notification delivery is disabled.");
      const validated = validateBrowserSubscription(subscription);
      if (
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(deliveryId)
      )
        throw new PushError(400, "Invalid notification reference.");
      await send(validated, JSON.stringify({ deliveryId }), {
        vapidDetails: config.vapid,
        TTL: 300,
        timeout: 10000,
        contentEncoding: "aes128gcm",
        urgency: "normal",
        topic: createHash("sha256").update(deliveryId).digest("base64url").slice(0, 32),
      });
    },
  };
}
export type PushTransport = ReturnType<typeof createPushTransport>;
