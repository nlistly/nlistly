import { afterEach, describe, expect, it } from "vitest";
import session from "express-session";
import { BoundedSessionStore } from "../../auth/sessionStore.js";

const stores: BoundedSessionStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

describe("browser push live-session custody", () => {
  it("uses an opaque process-bound hash and the actual session's absolute deadline", async () => {
    const { createPushSessions } = await import("../sessions.js");
    let now = Date.parse("2026-11-22T00:00:00.123Z");
    const store = new BoundedSessionStore({ now: () => now, ttlMs: 1000 });
    stores.push(store);
    const cookie = new session.Cookie();
    cookie.maxAge = 999999;
    store.set("fictional-session", { cookie });
    const registry = createPushSessions(store, () => new Date(now));
    const binding = await registry.binding("fictional-session");
    expect(binding.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(binding.expiresAt.toISOString()).toBe("2026-11-22T00:00:01.123Z");
    expect(await registry.isActive(binding.hash)).toBe(true);
    now += 1001;
    expect(await registry.isActive(binding.hash)).toBe(false);
    await expect(registry.binding("fictional-session")).rejects.toMatchObject({ status: 401 });
  });

  it("stops delivery when the session is evicted, explicitly revoked or the API restarts", async () => {
    const { createPushSessions } = await import("../sessions.js");
    const store = new BoundedSessionStore();
    stores.push(store);
    const cookie = new session.Cookie();
    cookie.maxAge = 60000;
    store.set("fictional-session", { cookie });
    const registry = createPushSessions(store);
    const binding = await registry.binding("fictional-session");
    expect(await createPushSessions(store).isActive(binding.hash)).toBe(false);
    expect(registry.forget("fictional-session")).toBe(binding.hash);
    expect(await registry.isActive(binding.hash)).toBe(false);
    await registry.binding("fictional-session");
    store.destroy("fictional-session");
    expect(await registry.isActive(binding.hash)).toBe(false);
  });
});
