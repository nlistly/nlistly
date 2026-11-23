import { createECDH, randomBytes, randomUUID } from "node:crypto";
import http, { type ClientRequest, type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPushTransport } from "../transport.js";
import { createPushWorker } from "../worker.js";
import { createNotificationLoop } from "../../notifications/runtime.js";
import type { ClaimedPushDelivery, PushStore, StoredPushSubscription } from "../store.js";

const pair = createECDH("prime256v1");
pair.generateKeys();
const browser = createECDH("prime256v1");
browser.generateKeys();
const config = {
  enabled: true as const,
  appUrl: "https://nlistly.example",
  vapid: {
    subject: "mailto:ops@example.invalid",
    publicKey: pair.getPublicKey().toString("base64url"),
    privateKey: pair.getPrivateKey().toString("base64url"),
  },
};
const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/owned-http-transport",
  keys: {
    p256dh: browser.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  },
};
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function localSink(handle: (request: IncomingMessage, response: ServerResponse) => void) {
  const sockets = new Set<Socket>();
  const requests: ClientRequest[] = [];
  const responses: IncomingMessage[] = [];
  const requestErrors: unknown[] = [];
  const responseEvents: string[] = [];
  const server = http.createServer(handle);
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing owned sink address");
  const redirect = ((options: https.RequestOptions, callback?: (res: IncomingMessage) => void) => {
    expect(options.hostname).toBe("fcm.googleapis.com");
    const request = http.request(
      { ...options, protocol: "http:", hostname: "127.0.0.1", port: address.port, agent: false },
      (response) => {
        responses.push(response);
        for (const event of ["aborted", "error", "close", "end"]) {
          response.on(event, () => responseEvents.push(event));
        }
        callback?.(response);
      }
    );
    requests.push(request);
    request.on("error", (error: unknown) => requestErrors.push(error));
    return request;
  }) as typeof https.request;
  vi.spyOn(https, "request").mockImplementation(redirect);
  cleanups.push(async () => {
    for (const request of requests) request.destroy();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  });
  return { requests, responses, sockets, requestErrors, responseEvents };
}

async function observedWithin<T>(promise: Promise<T>, milliseconds: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then(
        (value) => ({ kind: "resolved" as const, value }),
        (error: unknown) => ({ kind: "rejected" as const, error })
      ),
      new Promise<{ kind: "pending" }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: "pending" }), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function workerFixture(count = 1) {
  const now = new Date("2026-01-01T00:00:00.000Z");
  const device: StoredPushSubscription = {
    ...subscription,
    id: "1",
    employeeId: 1,
    sessionHash: "a".repeat(64),
    events: ["panel_assigned"],
    revision: randomUUID(),
    expiresAt: new Date(now.getTime() + 60_000),
  };
  const deliveries: ClaimedPushDelivery[] = Array.from({ length: count }, (_, index) => ({
    id: randomUUID(),
    subscriptionId: device.id,
    revision: device.revision,
    type: "panel_assigned",
    key: `10:${20 + index}`,
    attempts: 1,
    leaseToken: randomUUID(),
  }));
  const original = [...deliveries];
  const claim = vi.fn(async () => deliveries.shift() ?? null);
  const finish = vi.fn<PushStore["finish"]>(async () => true);
  const removeSubscription = vi.fn<PushStore["removeSubscription"]>(async () => {});
  const store: Pick<PushStore, "claim" | "currentSubscription" | "finish" | "removeSubscription"> =
    {
      claim,
      currentSubscription: async () => device,
      finish,
      removeSubscription,
    };
  const worker = createPushWorker({
    store: store as PushStore,
    transport: createPushTransport(config),
    domain: { readTasks: async () => [], revalidate: async () => ({ path: "/interviews/10" }) },
    isSessionActive: async () => true,
    clock: () => now,
  });
  return { worker, claim, finish, removeSubscription, deliveries: original, device, now };
}

describe("production push HTTP response custody", () => {
  it("settles a truncated 201 as ambiguous even after the provider closes without request error", async () => {
    const sink = await localSink((request, response) => {
      request.resume();
      request.on("end", () => {
        response.writeHead(201, { "Content-Length": "2" });
        response.write("x");
        setImmediate(() => response.socket?.end());
      });
    });
    const sent = createPushTransport(config).send(subscription, randomUUID());
    const outcome = await observedWithin(sent, 10_250);
    expect(sink.responses).toHaveLength(1);
    expect(sink.responses[0]!.complete).toBe(false);
    expect(sink.responses[0]!.destroyed).toBe(true);
    expect(sink.requests[0]!.destroyed).toBe(true);
    await vi.waitFor(() => expect(sink.responseEvents).toContain("close"));
    expect(sink.responseEvents).toContain("aborted");
    expect(sink.responseEvents).not.toContain("end");
    expect(sink.requestErrors).toHaveLength(0);
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind === "rejected") {
      expect(outcome.error).toBeInstanceOf(Error);
      expect(outcome.error).not.toHaveProperty("statusCode");
      expect(String(outcome.error)).not.toContain(subscription.endpoint);
    }
  }, 15_000);

  it("destroys a continuously streaming response at the ten-second total deadline", async () => {
    let drip: ReturnType<typeof setInterval> | undefined;
    const sink = await localSink((request, response) => {
      request.resume();
      request.on("end", () => {
        response.writeHead(201);
        response.write("x");
        drip = setInterval(() => response.write("x"), 100);
        response.on("close", () => clearInterval(drip));
      });
    });
    const start = performance.now();
    try {
      const outcome = await observedWithin(
        createPushTransport(config).send(subscription, randomUUID()),
        10_500
      );
      expect(sink.responses).toHaveLength(1);
      expect(outcome.kind).toBe("rejected");
      expect(performance.now() - start).toBeGreaterThanOrEqual(9_900);
      if (outcome.kind === "rejected") expect(outcome.error).not.toHaveProperty("statusCode");
      await vi.waitFor(() => {
        expect(sink.requests[0]!.destroyed).toBe(true);
        expect(sink.responses[0]!.destroyed).toBe(true);
        expect(sink.sockets.size).toBe(0);
      });
    } finally {
      clearInterval(drip);
    }
  }, 15_000);

  it("destroys an oversized provider body without trusting its status or retaining its contents", async () => {
    const sink = await localSink((request, response) => {
      request.resume();
      request.on("end", () => {
        response.writeHead(201);
        response.end(Buffer.alloc(65_537, "x"));
      });
    });
    const outcome = await observedWithin(
      createPushTransport(config).send(subscription, randomUUID()),
      1000
    );
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind === "rejected") {
      expect(outcome.error).not.toHaveProperty("statusCode");
      expect(outcome.error).not.toHaveProperty("body");
    }
    await vi.waitFor(() => expect(sink.sockets.size).toBe(0));
    expect(sink.requests[0]!.destroyed).toBe(true);
  });

  it("sends maintained-library encryption and VAPID headers on the production default path", async () => {
    const deliveryId = randomUUID();
    let body = Buffer.alloc(0);
    const sink = await localSink((request, response) => {
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/fcm/send/owned-http-transport");
      expect(request.headers).toMatchObject({
        ttl: "300",
        urgency: "normal",
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
      });
      expect(request.headers.authorization).toMatch(/^vapid t=/);
      expect(request.headers.topic).toMatch(/^[A-Za-z0-9_-]{32}$/);
      request.on("data", (chunk: Buffer) => {
        body = Buffer.concat([body, chunk]);
      });
      request.on("end", () => response.writeHead(201, { "Content-Length": "2" }).end("ok"));
    });
    await createPushTransport(config).send(subscription, deliveryId);
    expect(body.length).toBeGreaterThan(Buffer.byteLength(JSON.stringify({ deliveryId })));
    expect(body.includes(Buffer.from(deliveryId))).toBe(false);
    expect(body.includes(Buffer.from(config.vapid.privateKey))).toBe(false);
    await vi.waitFor(() => expect(sink.sockets.size).toBe(0));
  });

  it.each([
    { status: 201, complete: true, state: "accepted" },
    { status: 429, complete: true, state: "retry" },
    { status: 503, complete: true, state: "retry" },
    { status: 400, complete: true, state: "failed" },
    { status: 404, complete: true, state: "removed" },
    { status: 410, complete: true, state: "removed" },
    { status: 429, complete: false, state: "ambiguous" },
  ])(
    "records $state for status $status with complete=$complete, without a blind retry",
    async ({ status, complete, state }) => {
      const sink = await localSink((request, response) => {
        request.resume();
        request.on("end", () => {
          response.writeHead(status, { "Content-Length": "2", "Retry-After": "999999999" });
          if (complete) response.end("ok");
          else {
            response.write("x");
            setImmediate(() => response.socket?.end());
          }
        });
      });
      const fixture = workerFixture();
      expect(await fixture.worker.runOnce()).toBe(1);
      expect(sink.requests).toHaveLength(1);
      if (state === "removed") {
        expect(fixture.removeSubscription).toHaveBeenCalledExactlyOnceWith(
          fixture.device.id,
          fixture.device.revision
        );
        expect(fixture.finish).not.toHaveBeenCalled();
      } else if (state === "retry") {
        expect(fixture.finish).toHaveBeenCalledExactlyOnceWith(
          fixture.deliveries[0],
          "retry",
          fixture.now,
          new Date(fixture.now.getTime() + 21_600_001)
        );
      } else {
        expect(fixture.finish).toHaveBeenCalledExactlyOnceWith(
          fixture.deliveries[0],
          state,
          fixture.now
        );
      }
    }
  );

  it("continues the serial worker after a partial acknowledgement and drains its next active send on stop", async () => {
    let second: ServerResponse | undefined;
    let requests = 0;
    await localSink((request, response) => {
      request.resume();
      request.on("end", () => {
        requests++;
        response.writeHead(201, { "Content-Length": "2" });
        if (requests === 1) {
          response.write("x");
          setImmediate(() => response.socket?.end());
        } else {
          second = response;
          response.flushHeaders();
        }
      });
    });
    const fixture = workerFixture(2);
    const loop = createNotificationLoop({
      mode: "live",
      scheduler: { tick: async () => 0 },
      worker: fixture.worker,
    });
    loop.start();
    try {
      await vi.waitFor(() => expect(second).toBeDefined());
      expect(fixture.finish).toHaveBeenNthCalledWith(
        1,
        fixture.deliveries[0],
        "ambiguous",
        fixture.now
      );
      const stopping = loop.stop();
      expect((await observedWithin(stopping, 25)).kind).toBe("pending");
      second!.end("ok");
      expect((await observedWithin(stopping, 1000)).kind).toBe("resolved");
      expect(fixture.finish).toHaveBeenNthCalledWith(
        2,
        fixture.deliveries[1],
        "accepted",
        fixture.now
      );
      expect(fixture.claim).toHaveBeenCalledTimes(2);
      expect(requests).toBe(2);
    } finally {
      second?.end();
      await loop.stop();
    }
  });

  it("destroys the native request even when DNS has not returned a socket connection", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let request: ClientRequest | undefined;
    let lookupEntered = false;
    const redirect = ((
      options: https.RequestOptions,
      callback?: (res: IncomingMessage) => void
    ) => {
      request = http.request(
        {
          ...options,
          protocol: "http:",
          hostname: "owned-pending.invalid",
          agent: false,
          lookup: () => {
            lookupEntered = true;
          },
        },
        callback
      );
      return request;
    }) as typeof https.request;
    vi.spyOn(https, "request").mockImplementation(redirect);
    cleanups.push(async () => {
      request?.destroy();
    });
    let settled = false;
    const sent = createPushTransport(config)
      .send(subscription, randomUUID())
      .then(
        () => {
          settled = true;
          return undefined;
        },
        (error: unknown) => {
          settled = true;
          return error;
        }
      );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(lookupEntered).toBe(true);
    await vi.advanceTimersByTimeAsync(9999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await sent;
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toHaveProperty("statusCode");
    expect(request!.destroyed).toBe(true);
    expect(request!.socket!.destroyed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not expose capability URLs or native request errors", async () => {
    vi.spyOn(https, "request").mockImplementation(() => {
      throw new Error(`Native failure for ${subscription.endpoint}`);
    });
    await expect(createPushTransport(config).send(subscription, randomUUID())).rejects.toThrow(
      "Desktop notification delivery was not acknowledged."
    );
  });
});
