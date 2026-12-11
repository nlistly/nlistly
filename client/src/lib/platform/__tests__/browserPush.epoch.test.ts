import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, Script } from "node:vm";
import ts from "typescript";
import * as vue from "vue";
import { describe, expect, it, vi } from "vitest";
import { hasAccessPermission, isSecurityRole, type PushEventType } from "@nlistly/shared";
import type { CurrentUser } from "@/composables/platform/useCurrentUser";

const allEvents: PushEventType[] = [
  "panel_assigned",
  "screen_cvs",
  "publish_notes",
  "review_results",
  "final_assessments",
  "offer_updates",
];
const sources = Object.fromEntries(
  Object.entries({
    shared: "../shared/src/platform/push.ts",
    current: "src/composables/platform/useCurrentUser.ts",
    identity: "src/composables/platform/usePushIdentity.ts",
    browser: "src/lib/platform/browserPush.ts",
  }).map(([name, path]) => [
    name,
    ts.transpileModule(readFileSync(resolve(path), "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText,
  ])
);
const person = (employeeId = 42): CurrentUser => ({
  username: `synthetic-${employeeId}`,
  employeeId,
  firstName: "Synthetic",
  lastName: "Account",
  displayName: null,
  role: "user",
  preferredScheme: null,
  preferredMode: null,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const turn = () => new Promise<void>((done) => setTimeout(done, 0));
const response = (body: unknown, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => body,
});

function fixture() {
  let lockTail: Promise<unknown> = Promise.resolve();
  const locks = {
    request<T>(
      name: string,
      options: LockOptions,
      callback: (lock: Lock) => Promise<T>
    ): Promise<T> {
      if (name !== "nlistly-push-subscription" || options.mode !== "exclusive")
        throw new Error("Unexpected Web Locks request");
      const result = lockTail.then(async () => {
        f.lockDepth++;
        f.maxLockDepth = Math.max(f.maxLockDepth, f.lockDepth);
        try {
          return await callback({ name, mode: "exclusive" });
        } finally {
          f.lockDepth--;
        }
      });
      lockTail = result.catch(() => undefined);
      return result;
    },
  };
  type Subscription = {
    endpoint: string;
    toJSON: () => { endpoint: string; keys: { p256dh: string; auth: string } };
    unsubscribe: () => Promise<boolean>;
  };
  const f = {
    cookie: { epoch: "a".repeat(64), employeeId: 42 },
    binding: null as { epoch: string; employeeId: number; events: PushEventType[] } | null,
    native: null as Subscription | null,
    requests: [] as {
      method: string;
      path: string;
      cookieEpoch: string;
      expectedEpoch: string | null;
      accepted: boolean;
    }[],
    subscriptions: 0,
    unsubscribes: [] as string[],
    lockDepth: 0,
    maxLockDepth: 0,
    nativeLockDepths: [] as number[],
    locks,
    replaceSession(employeeId = 42) {
      f.cookie = { epoch: "b".repeat(64), employeeId };
      f.binding = null;
    },
    subscription: null as unknown as Subscription,
    registration: {
      active: {},
      getNotifications: async () => [] as { close: () => void }[],
      pushManager: {
        getSubscription: async () => {
          f.nativeLockDepths.push(f.lockDepth);
          return f.native;
        },
        subscribe: async () => {
          f.nativeLockDepths.push(f.lockDepth);
          f.subscriptions++;
          f.native = f.subscription;
          return f.subscription;
        },
      },
    },
    async fetch(path: string, init: RequestInit = {}) {
      const cookie = { ...f.cookie };
      const method = init.method ?? "GET";
      const expectedEpoch = new Headers(init.headers).get("X-Nlistly-Push-Session");
      const accepted = method === "GET" || expectedEpoch === cookie.epoch;
      f.requests.push({ method, path, cookieEpoch: cookie.epoch, expectedEpoch, accepted });
      if (path === "/api/auth/me") return response(person(cookie.employeeId));
      if (path === "/api/me/push")
        return response({
          enabled: true,
          publicKey: "B".repeat(87),
          sessionEpoch: cookie.epoch,
          employeeId: cookie.employeeId,
        });
      if (!accepted) return response({ error: "Stale notification session" }, 409);
      if (path === "/api/me/push/subscription/status")
        return response({
          subscribed: f.binding?.epoch === cookie.epoch,
          events: f.binding?.epoch === cookie.epoch ? f.binding.events : allEvents,
        });
      if (path === "/api/me/push/subscription" && method === "PUT") {
        const input = JSON.parse(String(init.body)) as { events: PushEventType[] };
        f.binding = { epoch: cookie.epoch, employeeId: cookie.employeeId, events: input.events };
        return response({ subscribed: true, events: input.events });
      }
      if (path === "/api/me/push/subscription" && method === "DELETE") {
        f.binding = null;
        return response(null, 204);
      }
      throw new Error(`Unexpected synthetic request ${method} ${path}`);
    },
  };
  f.subscription = {
    endpoint: "https://push.example/shared-native-endpoint",
    toJSON: () => ({ endpoint: f.subscription.endpoint, keys: { p256dh: "key", auth: "auth" } }),
    unsubscribe: async () => {
      f.nativeLockDepths.push(f.lockDepth);
      f.unsubscribes.push(f.cookie.epoch);
      f.native = null;
      return true;
    },
  };
  return f;
}

function document(f: ReturnType<typeof fixture>) {
  const notification = {
    permission: "granted" as NotificationPermission,
    requestPermission: async (): Promise<NotificationPermission> => "granted",
  };
  const navigator = {
    locks: f.locks,
    serviceWorker: {
      getRegistration: async () => f.registration,
      ready: Promise.resolve(f.registration),
    },
  };
  const context = createContext({
    window: { isSecureContext: true },
    navigator,
    PushManager: class {},
    Notification: notification,
    fetch: (path: string, init?: RequestInit) => f.fetch(path, init),
    atob,
    Uint8Array,
    AbortController,
    setTimeout: (callback: () => void, milliseconds: number) => setTimeout(callback, milliseconds),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
  });
  const cache = new Map<string, unknown>();
  function load(name: string): unknown {
    if (cache.has(name)) return cache.get(name);
    const module: { exports: unknown } = { exports: {} };
    const require = (path: string): unknown => {
      if (path === "vue") return vue;
      if (path === "@nlistly/shared")
        return { ...(load("shared") as object), hasAccessPermission, isSecurityRole };
      if (path === "./useCurrentUser") return load("current");
      if (path === "../transfer/useHistoricalImportAccess")
        return { useHistoricalImportAccess: () => ({ reset() {} }) };
      throw new Error(`Forbidden VM import ${path}`);
    };
    const run = new Script(`(function(require,module,exports){${sources[name]}\n})`).runInContext(
      context
    ) as (
      require: (path: string) => unknown,
      module: { exports: unknown },
      exports: unknown
    ) => void;
    run(require, module, module.exports);
    cache.set(name, module.exports);
    return module.exports;
  }
  const current = load("current") as typeof import("@/composables/platform/useCurrentUser");
  const identity = (
    load("identity") as typeof import("@/composables/platform/usePushIdentity")
  ).usePushIdentity();
  const browser = load("browser") as typeof import("../browserPush");
  return {
    current,
    identity,
    browser,
    navigator,
    notification,
    controller: () =>
      browser.createBrowserPush(
        () => identity.value,
        () => current.useCurrentUser().employeeId.value
      ),
  };
}

// These are two independent module graphs, not two controllers sharing a module
// generation. Only the cookie, native PushManager and real-shaped lock are shared.
describe("push session epochs across independent documents", () => {
  it.each([42, 51])(
    "protects replacement employee %s's endpoint while an old Disable awaits readback",
    async (employeeId) => {
      const f = fixture(),
        a = document(f),
        b = document(f);
      a.current.adoptSession(person());
      b.current.adoptSession(person());
      const old = a.controller();
      await old.load();
      await old.enable();
      const entered = deferred<void>(),
        release = deferred<void>();
      const original = f.fetch;
      let deleted = false;
      f.fetch = async (path, init = {}) => {
        const result = await original(path, init);
        if (init.method === "DELETE") deleted = true;
        if (path.endsWith("/status") && deleted) {
          entered.resolve();
          await release.promise;
        }
        return result;
      };
      const disabling = old.disable();
      await entered.promise;
      f.replaceSession(employeeId);
      b.current.clearSession();
      b.current.adoptSession(person(employeeId));
      const replacement = b.controller();
      const replacing = replacement.load().then(() => replacement.enable());
      await turn();
      const pendingPhase = replacement.state.phase;
      release.resolve();
      await Promise.all([disabling, replacing]);
      expect(pendingPhase).toBe("loading");
      expect(f.native).toBe(f.subscription);
      expect(f.unsubscribes).toEqual([]);
      expect(f.binding).toMatchObject({ epoch: "b".repeat(64), employeeId });
      expect(replacement.state.subscribed).toBe(true);
      expect(old.state.phase).toBe("error");
      expect(f.nativeLockDepths.length).toBeGreaterThan(0);
      expect(f.nativeLockDepths.every((depth) => depth === 1)).toBe(true);
      expect(f.requests.filter((r) => r.method === "DELETE")).toMatchObject([
        { cookieEpoch: "a".repeat(64), expectedEpoch: "a".repeat(64), accepted: true },
      ]);
    }
  );

  it("never holds the shared native lock while a permission prompt is pending", async () => {
    const f = fixture(),
      a = document(f),
      b = document(f);
    a.current.adoptSession(person());
    b.current.adoptSession(person());
    const pending = deferred<NotificationPermission>();
    a.notification.permission = "default";
    a.notification.requestPermission = () => {
      expect(f.lockDepth).toBe(0);
      return pending.promise;
    };
    const old = a.controller();
    await old.load();
    const enabling = old.enable();
    const replacement = b.controller();
    await replacement.load();
    await replacement.enable();
    expect(replacement.state.subscribed).toBe(true);
    old.dispose();
    pending.resolve("granted");
    await enabling;
    expect(f.native).toBe(f.subscription);
    expect(f.unsubscribes).toEqual([]);
    expect(f.requests.filter((r) => r.method === "PUT")).toHaveLength(1);
  });

  it("never unsubscribes at logout even if the old document cannot observe the replacement identity", async () => {
    const f = fixture(),
      a = document(f),
      b = document(f);
    a.current.adoptSession(person());
    b.current.adoptSession(person());
    const pending = deferred<typeof f.registration>();
    a.navigator.serviceWorker.getRegistration = () => pending.promise;
    const leaving = a.identity.value;
    const cleaning = a.browser.cleanupPushForSignOut(
      () => a.identity.value === null || a.identity.value === leaving
    );
    await turn();
    a.current.clearSession();
    f.replaceSession();
    b.current.clearSession();
    b.current.adoptSession(person());
    const replacement = b.controller();
    await replacement.load();
    await replacement.enable();
    pending.resolve(f.registration);
    await cleaning;
    expect(f.native).toBe(f.subscription);
    expect(f.unsubscribes).toEqual([]);
    expect(f.binding).toMatchObject({ epoch: "b".repeat(64) });
    expect(replacement.state.subscribed).toBe(true);
  });

  it.each(["metadata headers", "metadata body", "write", "status body"])(
    "bounds a stalled %s network operation and releases the shared native lock",
    async (boundary) => {
      const f = fixture(),
        a = document(f),
        b = document(f);
      a.current.adoptSession(person());
      b.current.adoptSession(person());
      const old = a.controller(),
        next = b.controller();
      await old.load();
      await next.load();
      const headers = deferred<ReturnType<typeof response>>();
      const body = deferred<unknown>();
      const original = f.fetch;
      let stalled = false;
      let signal: AbortSignal | null | undefined;
      f.fetch = async (path, init = {}) => {
        const target = boundary.startsWith("metadata")
          ? path === "/api/me/push"
          : boundary === "write"
            ? init.method === "PUT"
            : path.endsWith("/status");
        if (!stalled && target) {
          stalled = true;
          signal = init.signal;
          if (boundary.endsWith("body")) return { ...response(null), json: () => body.promise };
          return headers.promise;
        }
        return original(path, init);
      };
      vi.useFakeTimers();
      try {
        const enabling = old.enable();
        await vi.advanceTimersByTimeAsync(0);
        expect(stalled).toBe(true);
        let replacementFinished = false;
        const replacing = next.enable().then(() => {
          replacementFinished = true;
        });
        await vi.advanceTimersByTimeAsync(15000);
        const afterDeadline = {
          phase: old.state.phase,
          busy: old.state.busy,
          replacementFinished,
          aborted: signal?.aborted,
        };
        headers.resolve(
          response({
            enabled: true,
            publicKey: "B".repeat(87),
            sessionEpoch: "a".repeat(64),
            employeeId: 42,
          })
        );
        body.resolve(
          boundary === "status body"
            ? { subscribed: true, events: allEvents }
            : {
                enabled: true,
                publicKey: "B".repeat(87),
                sessionEpoch: "a".repeat(64),
                employeeId: 42,
              }
        );
        await Promise.all([enabling, replacing]);
        expect(afterDeadline).toEqual({
          phase: "error",
          busy: false,
          replacementFinished: true,
          aborted: true,
        });
        expect(next.state.subscribed).toBe(true);
        expect(f.native).toBe(f.subscription);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it("serializes native reads, Enable and orphan cleanup across independent documents", async () => {
    const f = fixture(),
      a = document(f),
      b = document(f);
    a.current.adoptSession(person());
    b.current.adoptSession(person());
    const pending = deferred<void>();
    f.registration.pushManager.subscribe = async () => {
      const number = ++f.subscriptions;
      if (number === 1) await pending.promise;
      f.native = f.subscription;
      return f.subscription;
    };
    const old = a.controller();
    await old.load();
    const enabling = old.enable();
    await turn();
    f.replaceSession(51);
    b.current.clearSession();
    b.current.adoptSession(person(51));
    const replacement = b.controller();
    const replacing = replacement.load().then(() => replacement.enable());
    await turn();
    const whileOldNativePending = {
      phase: replacement.state.phase,
      subscriptions: f.subscriptions,
      acceptedReplacementPuts: f.requests.filter(
        (r) => r.method === "PUT" && r.cookieEpoch === "b".repeat(64) && r.accepted
      ).length,
    };
    pending.resolve();
    await Promise.all([enabling, replacing]);
    expect(whileOldNativePending).toEqual({
      phase: "loading",
      subscriptions: 1,
      acceptedReplacementPuts: 0,
    });
    expect(f.maxLockDepth).toBe(1);
    expect(replacement.state.subscribed).toBe(true);
    expect(f.binding).toMatchObject({ epoch: "b".repeat(64), employeeId: 51 });
    expect(f.native).toBe(f.subscription);
    expect(f.unsubscribes).toEqual([]);
  });

  it("checks the captured session before creating any native subscription", async () => {
    const f = fixture(),
      a = document(f);
    a.current.adoptSession(person());
    const stale = a.controller();
    await stale.load();
    f.replaceSession();
    await stale.enable();
    expect(f.subscriptions).toBe(0);
    expect(f.binding).toBeNull();
    expect(stale.state.phase).toBe("error");
  });

  it.each([undefined, {}, { request: 1 }])(
    "fails safely when the Web Locks API has unsupported shape %j",
    async (locks) => {
      const f = fixture(),
        a = document(f);
      a.current.adoptSession(person());
      Object.defineProperty(a.navigator, "locks", { value: locks });
      const controller = a.controller();
      await controller.load();
      await controller.enable();
      expect(controller.state.phase).toBe("unsupported");
      expect(f.requests).toEqual([]);
      expect(f.subscriptions).toBe(0);
    }
  );

  it("leaves a replacement native subscription and displayed alerts alone when old logout cleanup resumes", async () => {
    const f = fixture(),
      a = document(f),
      b = document(f);
    a.current.adoptSession(person());
    b.current.adoptSession(person());
    const pending = deferred<typeof f.registration>();
    a.navigator.serviceWorker.getRegistration = () => pending.promise;
    const leaving = a.identity.value;
    a.browser.invalidatePushOperations();
    const cleaning = a.browser.cleanupPushForSignOut(() => a.identity.value === leaving);
    await turn();
    a.current.clearSession();
    f.replaceSession();
    b.current.clearSession();
    b.current.adoptSession(person());
    const replacement = b.controller();
    await replacement.load();
    await replacement.enable();
    expect(replacement.state.subscribed).toBe(true);
    let closed = 0;
    f.registration.getNotifications = async () => [
      {
        close: () => {
          closed++;
        },
      },
    ];
    pending.resolve(f.registration);
    await cleaning;
    expect(f.native).toBe(f.subscription);
    expect(f.unsubscribes).toEqual([]);
    expect(closed).toBe(0);
  });

  it.each([51, 42])(
    "does not opt replacement employee %s in from a pending old Enable",
    async (employeeId) => {
      const f = fixture(),
        a = document(f),
        b = document(f);
      a.current.adoptSession(person());
      b.current.adoptSession(person());
      const pending = deferred<void>();
      f.registration.pushManager.subscribe = async () => {
        f.subscriptions++;
        await pending.promise;
        f.native = f.subscription;
        return f.subscription;
      };
      const old = a.controller();
      await old.load();
      const enabling = old.enable();
      await turn();
      expect(f.subscriptions).toBe(1);
      b.current.clearSession();
      f.replaceSession(employeeId);
      b.current.adoptSession(person(employeeId));
      pending.resolve();
      await enabling;
      expect(f.binding).toBeNull();
      const puts = f.requests.filter((r) => r.method === "PUT");
      expect(puts).toHaveLength(1);
      expect(puts[0]).toMatchObject({
        expectedEpoch: "a".repeat(64),
        cookieEpoch: "b".repeat(64),
        accepted: false,
      });
      expect(old.state.subscribed).toBe(false);
      expect(old.state.phase).toBe("error");
    }
  );

  it("keeps the captured epoch on Save even after a same-employee auth/me refresh", async () => {
    const f = fixture(),
      a = document(f),
      b = document(f);
    a.current.adoptSession(person());
    b.current.adoptSession(person());
    const old = a.controller();
    await old.load();
    await old.enable();
    expect(old.state.subscribed).toBe(true);
    const identity = a.identity.value;
    b.current.clearSession();
    f.replaceSession();
    b.current.adoptSession(person());
    await a.current.useCurrentUser().refreshMe();
    expect(a.identity.value).toBe(identity);
    old.state.events = ["publish_notes"];
    await old.save();
    expect(f.binding).toBeNull();
    expect(f.requests.filter((r) => r.method === "PUT")).toMatchObject([
      { expectedEpoch: "a".repeat(64), cookieEpoch: "a".repeat(64), accepted: true },
    ]);
    expect(
      f.requests.filter((r) => r.cookieEpoch === "b".repeat(64)).every((r) => r.method === "GET")
    ).toBe(true);
    expect(old.state.subscribed).toBe(false);
  });

  it("does not adopt another employee's metadata into a stale cached account", async () => {
    const f = fixture(),
      a = document(f),
      b = document(f);
    a.current.adoptSession(person());
    b.current.adoptSession(person());
    f.replaceSession(51);
    b.current.clearSession();
    b.current.adoptSession(person(51));
    const stale = a.controller();
    await stale.load();
    await stale.enable();
    expect(stale.state.phase).toBe("error");
    expect(f.subscriptions).toBe(0);
    expect(f.requests.every((r) => r.method === "GET")).toBe(true);
    expect(f.binding).toBeNull();
    const fresh = b.controller();
    await fresh.load();
    await fresh.enable();
    expect(fresh.state.subscribed).toBe(true);
    expect(f.binding).toMatchObject({ epoch: "b".repeat(64), employeeId: 51 });
  });
});
