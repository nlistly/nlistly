import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PushEventType } from "@nlistly/shared";

const allEvents: PushEventType[] = [
  "panel_assigned",
  "screen_cvs",
  "publish_notes",
  "review_results",
  "final_assessments",
  "offer_updates",
];
const publicKey = "B".repeat(87);
const sessionEpoch = "a".repeat(64);
const dto = {
  endpoint: "https://push.example/opaque-endpoint",
  expirationTime: null,
  keys: { p256dh: "key", auth: "auth" },
};
const response = (body: unknown) => ({ ok: true, json: async () => body }) as Response;

async function pushModule() {
  expect(
    existsSync(resolve("src/lib/platform/browserPush.ts")),
    "browser push controller exists"
  ).toBe(true);
  const modulePath = "../browserPush";
  return import(modulePath) as Promise<typeof import("../browserPush")>;
}

function fixture(subscribed = false, canonicalEvents?: PushEventType[]) {
  const subscription = {
    endpoint: dto.endpoint,
    toJSON: () => dto,
    unsubscribe: vi.fn().mockResolvedValue(true),
  };
  const getSubscription = vi.fn().mockResolvedValue(subscription);
  const subscribe = vi.fn().mockResolvedValue(subscription);
  const registration = {
    pushManager: { getSubscription, subscribe },
    getNotifications: vi.fn().mockResolvedValue([]),
  };
  const getRegistration = vi.fn().mockResolvedValue(registration);
  const account = { employeeId: 42 };
  let events = [...allEvents];
  const fetch = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    if (url === "/api/me/push")
      return response({ enabled: true, publicKey, sessionEpoch, employeeId: account.employeeId });
    if (url === "/api/me/push/subscription/status")
      return response({ subscribed, events: canonicalEvents ?? events });
    if (url === "/api/me/push/subscription" && init?.method === "PUT") {
      const body = JSON.parse(init.body as string);
      events = body.events;
      subscribed = true;
      return response({ subscribed, events });
    }
    if (url === "/api/me/push/subscription" && init?.method === "DELETE") {
      subscribed = false;
      return { ok: true, status: 204 } as Response;
    }
    throw new Error(`Unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("navigator", {
    locks: {
      request: (name: string, _options: LockOptions, callback: (lock: Lock) => Promise<unknown>) =>
        callback({ name, mode: "exclusive" }),
    },
    serviceWorker: { getRegistration, ready: Promise.resolve(registration) },
  });
  return {
    subscription,
    registration,
    getRegistration,
    getSubscription,
    subscribe,
    fetch,
    account,
  };
}

beforeEach(() => {
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", {
    permission: "default",
    requestPermission: vi.fn().mockResolvedValue("granted"),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("browser push opt-in", () => {
  it("does not read an endpoint as enabled while an unmounted opt-in is still cleaning it up", async () => {
    const f = fixture();
    let browserSubscription: typeof f.subscription | null = null;
    f.getSubscription.mockImplementation(async () => browserSubscription);
    f.subscribe.mockImplementation(async () => {
      browserSubscription = f.subscription;
      return f.subscription;
    });
    f.subscription.unsubscribe.mockImplementation(async () => {
      browserSubscription = null;
      return true;
    });
    vi.stubGlobal("Notification", { permission: "granted", requestPermission: vi.fn() });
    let finishWrite!: () => void;
    const pendingWrite = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    const original = f.fetch.getMockImplementation()!;
    f.fetch.mockImplementation(async (url, init) => {
      const result = await original(url, init);
      if (init?.method === "PUT") await pendingWrite;
      return result;
    });
    const module = await pushModule();
    const old = module.createBrowserPush(
      () => "session:42",
      () => 42
    );
    await old.load();
    const enabling = old.enable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    old.dispose();
    const next = module.createBrowserPush(
      () => "session:42",
      () => 42
    );
    const loading = next.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const phaseBeforeCleanup = next.state.phase;
    finishWrite();
    await Promise.all([enabling, loading]);
    expect(phaseBeforeCleanup).toBe("loading");
    expect(next.state.subscribed).toBe(false);
  });

  it("reports a missing background worker instead of waiting forever for readiness", async () => {
    const f = fixture();
    f.getRegistration.mockResolvedValue(undefined);
    const module = await pushModule();
    const controller = module.createBrowserPush(
      () => "session:42",
      () => 42
    );
    await controller.load();
    await controller.enable();
    expect(controller.state.phase).toBe("error");
    expect(controller.state.busy).toBe(false);
    expect(f.fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("finishes stale subscription cleanup before a replacement account can enable on the same browser", async () => {
    const f = fixture();
    f.getSubscription.mockResolvedValue(null);
    vi.stubGlobal("Notification", { permission: "granted", requestPermission: vi.fn() });
    let finish!: (value: typeof f.subscription) => void;
    f.subscribe.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const module = await pushModule();
    let identity = "session:42";
    const old = module.createBrowserPush(
      () => identity,
      () => f.account.employeeId
    );
    await old.load();
    const oldEnable = old.enable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    identity = "new-session:51";
    old.reset();
    const next = module.createBrowserPush(
      () => identity,
      () => f.account.employeeId
    );
    const nextEnable = next.load().then(() => next.enable());
    await new Promise((resolve) => setTimeout(resolve, 0));
    const subscribesBeforeOldFinished = f.subscribe.mock.calls.length;
    finish(f.subscription);
    await Promise.all([oldEnable, nextEnable]);
    expect(subscribesBeforeOldFinished).toBe(1);
    expect(f.subscription.unsubscribe).toHaveBeenCalledOnce();
    expect(next.state.subscribed).toBe(true);
    expect(f.fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
  });

  it("saves selected categories without another permission prompt and reads back the actual categories", async () => {
    const f = fixture(true, ["publish_notes"]);
    vi.stubGlobal("Notification", { permission: "granted", requestPermission: vi.fn() });
    const module = await pushModule();
    const controller = module.createBrowserPush(
      () => "session:42",
      () => 42
    );
    await controller.load();
    controller.state.events = ["panel_assigned", "publish_notes"];
    await controller.save();
    expect(controller.state.events).toEqual(["publish_notes"]);
    expect(Notification.requestPermission).not.toHaveBeenCalled();
    expect(f.subscribe).not.toHaveBeenCalled();
    expect(f.fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
  });

  it("requires at least one valid category before any opt-in write", async () => {
    for (const events of [[], ["unknown"] as unknown as PushEventType[]]) {
      const f = fixture();
      const module = await pushModule();
      const controller = module.createBrowserPush(
        () => "session:42",
        () => 42
      );
      await controller.load();
      controller.state.events = events;
      await controller.enable();
      expect(f.fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
      expect(Notification.requestPermission).not.toHaveBeenCalled();
      expect(controller.state.error).not.toBe("");
    }
  });

  it("disables this session's binding, verifies it and unsubscribes the browser", async () => {
    const f = fixture(true);
    const close = vi.fn();
    f.registration.getNotifications.mockResolvedValue([{ close }]);
    const module = await pushModule();
    const controller = module.createBrowserPush(
      () => "session:42",
      () => 42
    );
    await controller.load();
    await controller.disable();
    expect(f.fetch).toHaveBeenCalledWith(
      "/api/me/push/subscription",
      expect.objectContaining({
        method: "DELETE",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "X-Nlistly-Push": "1",
          "X-Nlistly-Push-Session": sessionEpoch,
        },
        body: JSON.stringify({ endpoint: dto.endpoint }),
      })
    );
    expect(f.fetch.mock.calls.filter(([url]) => url.endsWith("/status"))).toHaveLength(2);
    expect(f.subscription.unsubscribe).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(controller.state.subscribed).toBe(false);
    expect(controller.state.events).toEqual(allEvents);
  });

  it("clears displayed notifications on identity cleanup without rebinding, and sign-out cleanup is best-effort", async () => {
    const f = fixture();
    const close = vi.fn();
    f.registration.getNotifications.mockResolvedValue([{ close }]);
    const module = await pushModule();
    await module.clearPushNotifications();
    expect(close).toHaveBeenCalledOnce();
    expect(f.subscription.unsubscribe).not.toHaveBeenCalled();
    f.subscription.unsubscribe.mockRejectedValue(new Error("browser refused"));
    await expect(module.cleanupPushForSignOut()).resolves.toBeUndefined();
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.subscription.unsubscribe).not.toHaveBeenCalled();
  });

  it("cleans up a late new subscription after account changes or unmount without writing under replacement cookies", async () => {
    for (const boundary of ["permission", "subscribe", "dispose", "signout"] as const) {
      const f = fixture();
      f.getSubscription.mockResolvedValue(null);
      let permission!: (value: NotificationPermission) => void;
      let finishSubscribe!: (value: typeof f.subscription) => void;
      vi.stubGlobal("Notification", {
        permission: "default",
        requestPermission: vi.fn(
          () =>
            new Promise<NotificationPermission>((resolve) => {
              permission = resolve;
            })
        ),
      });
      f.subscribe.mockImplementation(
        () =>
          new Promise((resolve) => {
            finishSubscribe = resolve;
          })
      );
      const module = await pushModule();
      let identity = "session:42";
      const controller = module.createBrowserPush(
        () => identity,
        () => f.account.employeeId
      );
      await controller.load();
      const enabling = controller.enable();
      if (boundary !== "permission") {
        permission("granted");
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (boundary === "dispose") controller.dispose();
      else if (boundary === "signout") module.invalidatePushOperations();
      else {
        identity = "new-session:51";
        controller.reset();
      }
      if (boundary === "permission") permission("granted");
      else finishSubscribe(f.subscription);
      await enabling;
      expect(f.fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
      expect(controller.state.subscribed).toBe(false);
      if (boundary === "permission") expect(f.subscribe).not.toHaveBeenCalled();
      else expect(f.subscription.unsubscribe).toHaveBeenCalledOnce();
    }
  });

  it("does not claim enablement on failed writes or readback, and releases an orphan new browser subscription", async () => {
    for (const failure of ["write", "readback", "malformed-status"] as const) {
      const f = fixture();
      f.getSubscription.mockResolvedValue(null);
      const original = f.fetch.getMockImplementation()!;
      let wrote = false;
      f.fetch.mockImplementation(async (url, init) => {
        if (init?.method === "PUT") {
          wrote = true;
          if (failure === "write") throw new Error("offline");
        }
        if (url.endsWith("/status") && wrote) {
          if (failure === "readback") throw new Error("offline");
          if (failure === "malformed-status")
            return response({ subscribed: true, events: ["unknown"] });
        }
        return original(url, init);
      });
      const module = await pushModule();
      const controller = module.createBrowserPush(
        () => "session:42",
        () => 42
      );
      await controller.load();
      await controller.enable();
      expect(controller.state.phase).toBe("error");
      expect(controller.state.subscribed).toBe(false);
      expect(f.subscription.unsubscribe).toHaveBeenCalledOnce();
    }
  });

  it("enables only on request, reuses the origin subscription and confirms the binding by a separate read", async () => {
    const f = fixture(false, ["review_results"]);
    const module = await pushModule();
    const controller = module.createBrowserPush(
      () => "session:42",
      () => 42
    );
    await controller.load();
    controller.state.events = ["screen_cvs"];
    await controller.enable();
    expect(Notification.requestPermission).toHaveBeenCalledOnce();
    expect(f.subscribe).not.toHaveBeenCalled();
    expect(f.fetch).toHaveBeenCalledWith(
      "/api/me/push/subscription",
      expect.objectContaining({
        method: "PUT",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "X-Nlistly-Push": "1",
          "X-Nlistly-Push-Session": sessionEpoch,
        },
        body: JSON.stringify({ subscription: dto, events: ["screen_cvs"] }),
      })
    );
    expect(f.fetch.mock.calls.filter(([url]) => url.endsWith("/status"))).toHaveLength(2);
    expect(controller.state.subscribed).toBe(true);
    expect(controller.state.events).toEqual(["review_results"]);
  });

  it("creates one browser subscription only after explicit permission is granted", async () => {
    const f = fixture();
    f.getSubscription.mockResolvedValue(null);
    const module = await pushModule();
    const controller = module.createBrowserPush(
      () => "session:42",
      () => 42
    );
    await controller.load();
    expect(f.subscribe).not.toHaveBeenCalled();
    await controller.enable();
    expect(f.subscribe).toHaveBeenCalledExactlyOnceWith({
      userVisibleOnly: true,
      applicationServerKey: expect.any(Uint8Array),
    });
    expect(controller.state.subscribed).toBe(true);
  });

  it("does not subscribe or save after a dismissed/denied permission prompt", async () => {
    for (const permission of ["default", "denied"] as const) {
      const f = fixture();
      vi.stubGlobal("Notification", {
        permission: "default",
        requestPermission: vi.fn().mockResolvedValue(permission),
      });
      const module = await pushModule();
      const controller = module.createBrowserPush(
        () => "session:42",
        () => 42
      );
      await controller.load();
      await controller.enable();
      expect(controller.state.subscribed).toBe(false);
      expect(controller.state.phase).toBe(permission === "denied" ? "browser-denied" : "ready");
      expect(f.subscribe).not.toHaveBeenCalled();
      expect(f.fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
    }
  });

  it("explains unavailable browser, insecure connection, denied permission and server-disabled states", async () => {
    for (const phase of [
      "signed-out",
      "insecure",
      "unsupported",
      "browser-denied",
      "server-disabled",
    ] as const) {
      const f = fixture();
      vi.stubGlobal("isSecureContext", phase !== "insecure");
      vi.stubGlobal("PushManager", phase === "unsupported" ? undefined : class {});
      vi.stubGlobal("Notification", {
        permission: phase === "browser-denied" ? "denied" : "default",
        requestPermission: vi.fn(),
      });
      if (phase === "server-disabled")
        f.fetch.mockResolvedValue(
          response({ enabled: false, publicKey: null, sessionEpoch: null, employeeId: null })
        );
      const module = await pushModule();
      const controller = module.createBrowserPush(
        () => (phase === "signed-out" ? null : "session:42"),
        () => 42
      );
      await controller.load();
      expect(controller.state.phase).toBe(phase);
      expect(Notification.requestPermission).not.toHaveBeenCalled();
      expect(f.subscribe).not.toHaveBeenCalled();
      if (phase !== "server-disabled") expect(f.fetch).not.toHaveBeenCalled();
    }
  });

  it("reports failed or malformed settings reads instead of success", async () => {
    for (const payload of [
      null,
      { enabled: "true", publicKey, sessionEpoch, employeeId: 42 },
      { enabled: true, publicKey: null, sessionEpoch, employeeId: 42 },
      { enabled: true, publicKey, sessionEpoch: null, employeeId: 42 },
      { enabled: true, publicKey, sessionEpoch: "raw-session-id", employeeId: 42 },
      { enabled: true, publicKey, sessionEpoch, employeeId: null },
      { enabled: true, publicKey, sessionEpoch, employeeId: 0 },
      { enabled: true, publicKey, sessionEpoch, employeeId: 51 },
      { enabled: true, publicKey, employeeId: 42 },
    ]) {
      const f = fixture();
      f.fetch.mockResolvedValue(response(payload));
      const module = await pushModule();
      const controller = module.createBrowserPush(
        () => "session:42",
        () => 42
      );
      await controller.load();
      expect(controller.state.phase).toBe("error");
      expect(controller.state.subscribed).toBe(false);
    }
    const f = fixture();
    f.fetch.mockRejectedValue(new Error("offline"));
    const module = await pushModule();
    const controller = module.createBrowserPush(
      () => "session:42",
      () => 42
    );
    await controller.load();
    expect(controller.state.phase).toBe("error");
  });

  it("discards late configuration and status reads after account changes or disposal", async () => {
    for (const boundary of ["configuration", "status", "dispose"] as const) {
      const f = fixture(true);
      let finish!: (value: Response) => void;
      const delayed = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      if (boundary === "status")
        f.fetch
          .mockResolvedValueOnce(
            response({ enabled: true, publicKey, sessionEpoch, employeeId: f.account.employeeId })
          )
          .mockReturnValueOnce(delayed);
      else f.fetch.mockReturnValueOnce(delayed);
      let identity = "session:42";
      const module = await pushModule();
      const controller = module.createBrowserPush(
        () => identity,
        () => f.account.employeeId
      );
      const loading = controller.load();
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (boundary === "dispose") controller.dispose();
      else {
        identity = "new-session:51";
        controller.reset();
      }
      finish({
        ok: true,
        json: async () =>
          boundary === "status"
            ? { subscribed: true, events: ["panel_assigned"] }
            : { enabled: true, publicKey, sessionEpoch, employeeId: f.account.employeeId },
      } as Response);
      await loading;
      expect(controller.state.subscribed).toBe(false);
      expect(controller.state.events).toEqual(allEvents);
      expect(f.subscribe).not.toHaveBeenCalled();
      if (boundary !== "status") expect(f.fetch).toHaveBeenCalledOnce();
    }
  });

  it("reads this session's binding without subscribing, prompting or transferring the browser endpoint", async () => {
    const f = fixture(false);
    const module = await pushModule();
    const controller = module.createBrowserPush(
      () => "session:42",
      () => 42
    );
    await controller.load();
    expect(controller.state.phase).toBe("ready");
    expect(controller.state.subscribed).toBe(false);
    expect(controller.state.events).toEqual(allEvents);
    expect(f.subscribe).not.toHaveBeenCalled();
    expect(Notification.requestPermission).not.toHaveBeenCalled();
    expect(f.fetch).toHaveBeenCalledWith(
      "/api/me/push",
      expect.objectContaining({ credentials: "same-origin", cache: "no-store" })
    );
    expect(f.fetch).toHaveBeenCalledWith(
      "/api/me/push/subscription/status",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "X-Nlistly-Push": "1",
          "X-Nlistly-Push-Session": sessionEpoch,
        },
        body: JSON.stringify({ endpoint: dto.endpoint }),
      })
    );
    expect(
      f.fetch.mock.calls.some(([url, init]) => url.includes(dto.endpoint) || init?.method === "PUT")
    ).toBe(false);
  });
});
