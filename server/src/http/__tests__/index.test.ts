import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const routes = { store: {}, deliveries: {}, services: {} };
  const notifications = { routes, start: vi.fn(), stop: vi.fn(async () => {}) };
  const installation = {
    status: vi.fn(async () => ({ state: "ready" })),
    upgradeExisting: vi.fn(async () => {}),
  };
  const apiClose = vi.fn((done: (error?: Error) => void) => done());
  const apiListen = vi.fn((_port: number, ready: () => void) => {
    ready();
    return { close: apiClose };
  });
  return {
    routes,
    notifications,
    installation,
    apiClose,
    apiListen,
    createApp: vi.fn((_options: unknown) => ({ listen: apiListen })),
    bootstrap: vi.fn(() => notifications),
    database: {},
    pool: { end: vi.fn(async () => {}) },
    mailDatabase: {},
    createMailDatabase: vi.fn(() => ({})),
  };
});
vi.mock("dotenv", () => ({ default: { config: vi.fn() } }));
vi.mock("../app.js", () => ({ createApp: state.createApp }));
vi.mock("../../db/index.js", () => ({ db: state.database, pool: state.pool }));
vi.mock("../../notifications/bootstrap.js", () => ({
  createNotificationBootstrap: state.bootstrap,
}));
vi.mock("../../notifications/store.js", () => ({
  createPostgresEmailDatabase: state.createMailDatabase,
}));
vi.mock("../../installation/store.js", () => ({
  createInstallationStore: () => state.installation,
}));

let signals: Map<string, () => void>;
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("DATABASE_URL", "postgres://fixture:fixture@db.invalid/fixture");
  vi.stubEnv("LDAP_URL", "ldap://directory.invalid:389");
  vi.stubEnv("LDAP_BASE_DN", "dc=fixture,dc=invalid");
  vi.stubEnv("SESSION_SECRET", "synthetic-session-secret");
  vi.stubEnv("INSTALLATION_TOKEN", "");
  vi.stubEnv("PORT", "39231");
  state.installation.status.mockResolvedValue({ state: "ready" });
  vi.spyOn(globalThis, "setInterval").mockReturnValue({ unref() {} } as unknown as ReturnType<
    typeof setInterval
  >);
  vi.spyOn(globalThis, "clearInterval").mockImplementation(() => {});
  signals = new Map();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "once").mockImplementation((event, listener) => {
    if (event === "SIGTERM" || event === "SIGINT")
      signals.set(event, () => {
        listener();
      });
    return process;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("production entry-point notification lifecycle", () => {
  it("passes the real notification routes into the app and starts polling only once listening", async () => {
    await import("../../index.js");
    expect(state.bootstrap).toHaveBeenCalledTimes(1);
    expect(state.createMailDatabase).toHaveBeenCalledWith(state.pool);
    expect(state.createApp).toHaveBeenCalledWith(
      expect.objectContaining({
        notifications: state.routes,
        installation: state.installation,
        onInstallationReady: expect.any(Function),
      })
    );
    expect(state.apiListen).toHaveBeenCalledWith(39231, expect.any(Function));
    await vi.waitFor(() => expect(state.notifications.start).toHaveBeenCalledTimes(1));
    expect(state.installation.upgradeExisting).toHaveBeenCalledTimes(1);
    expect(state.apiListen).toHaveBeenCalledTimes(1);
    expect(signals.has("SIGTERM")).toBe(true);
    expect(signals.has("SIGINT")).toBe(true);
  });

  it("starts the web listener but not notification workers while first-run setup is required", async () => {
    state.installation.status.mockResolvedValue({ state: "setup" });
    await import("../../index.js");
    expect(state.apiListen).toHaveBeenCalledTimes(1);
    expect(state.notifications.start).not.toHaveBeenCalled();
    state.installation.status.mockResolvedValue({ state: "ready" });
    const options = state.createApp.mock.calls[0]![0] as {
      onInstallationReady: () => Promise<void>;
    };
    await options.onInstallationReady();
    expect(state.notifications.start).toHaveBeenCalledTimes(1);
    await options.onInstallationReady();
    expect(state.notifications.start).toHaveBeenCalledTimes(1);
  });

  it("closes the application listener, waits for the active mail operation, then ends the pool once", async () => {
    let release!: () => void;
    state.notifications.stop.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    await import("../../index.js");
    expect(signals.get("SIGTERM")).toBeTypeOf("function");
    signals.get("SIGTERM")!();
    expect(state.apiClose).toHaveBeenCalledTimes(1);
    expect(state.notifications.stop).toHaveBeenCalledTimes(1);
    expect(state.pool.end).not.toHaveBeenCalled();
    signals.get("SIGINT")!();
    expect(state.notifications.stop).toHaveBeenCalledTimes(1);
    release();
    await vi.waitFor(() => expect(state.pool.end).toHaveBeenCalledTimes(1));
  });
});
