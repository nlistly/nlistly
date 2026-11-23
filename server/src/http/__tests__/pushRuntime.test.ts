import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
  state: "setup",
  options: {} as Record<string, unknown>,
  listening: undefined as (() => void) | undefined,
  email: { routes: {}, start: vi.fn(), stop: vi.fn(async () => {}) },
  push: {
    routes: {},
    start: vi.fn(),
    stop: vi.fn(async () => {}),
    revokeSession: vi.fn(async () => {}),
  },
  pushFactory: vi.fn(),
  pool: { end: vi.fn(async () => {}) },
}));
vi.mock("../../db/index.js", () => ({ db: {}, pool: f.pool }));
vi.mock("../app.js", () => ({
  createApp: (options: Record<string, unknown>) => {
    f.options = options;
    return {
      listen: (_port: number, callback: () => void) => {
        f.listening = callback;
        return { close: (done: (error?: Error) => void) => done() };
      },
    };
  },
}));
vi.mock("../../notifications/bootstrap.js", () => ({ createNotificationBootstrap: () => f.email }));
vi.mock("../../notifications/store.js", () => ({ createPostgresEmailDatabase: () => ({}) }));
vi.mock("../../notifications/domain.js", () => ({ createPushTaskDomain: () => ({}) }));
vi.mock("../../push/application.js", () => ({ createPushApplication: f.pushFactory }));
vi.mock("../../push/config.js", () => ({ readPushConfig: () => ({ enabled: false }) }));
vi.mock("../../installation/store.js", () => ({
  createInstallationStore: () => ({
    upgradeExisting: async () => {},
    status: async () => ({ state: f.state }),
  }),
}));

const signals = new Map<string, () => void>();
async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  signals.clear();
  f.state = "setup";
  f.options = {};
  f.listening = undefined;
  f.pushFactory.mockReturnValue(f.push);
  vi.spyOn(process, "once").mockImplementation(((event: string, callback: () => void) => {
    signals.set(event, callback);
    return process;
  }) as typeof process.once);
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("production background push composition", () => {
  it("shares the real app session store and starts push only after installation readiness", async () => {
    await import("../runtime.js");
    expect(f.pushFactory).toHaveBeenCalledTimes(1);
    expect(f.options.push).toBe(f.push);
    expect(f.options.sessionStore).toBeDefined();
    f.listening!();
    await flush();
    expect(f.email.start).not.toHaveBeenCalled();
    expect(f.push.start).not.toHaveBeenCalled();
    f.state = "ready";
    await (f.options.onInstallationReady as () => Promise<void>)();
    await (f.options.onInstallationReady as () => Promise<void>)();
    expect(f.email.start).toHaveBeenCalledTimes(1);
    expect(f.push.start).toHaveBeenCalledTimes(1);
    signals.get("SIGTERM")!();
    await flush();
    expect(f.push.stop).toHaveBeenCalledTimes(1);
    expect(f.pool.end).toHaveBeenCalledTimes(1);
  });

  it("drains the active push operation before closing SQL", async () => {
    let release!: () => void;
    f.push.stop.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    await import("../runtime.js");
    signals.get("SIGTERM")!();
    await flush();
    expect(f.push.stop).toHaveBeenCalledTimes(1);
    expect(f.pool.end).not.toHaveBeenCalled();
    release();
    await flush();
    expect(f.pool.end).toHaveBeenCalledTimes(1);
  });
});
