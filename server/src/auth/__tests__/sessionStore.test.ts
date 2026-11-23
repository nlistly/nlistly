import session from "express-session";
import { afterEach, expect, it, vi } from "vitest";
import { BoundedSessionStore } from "../sessionStore.js";
const stores: BoundedSessionStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  vi.useRealTimers();
});
function make(options: ConstructorParameters<typeof BoundedSessionStore>[0] = {}) {
  const store = new BoundedSessionStore(options);
  stores.push(store);
  return store;
}
const data = () => {
  const cookie = new session.Cookie();
  cookie.maxAge = 60_000;
  return { cookie };
};
const get = (store: BoundedSessionStore, id: string) =>
  new Promise<session.SessionData | null | undefined>((resolve, reject) =>
    store.get(id, (error, value) => (error ? reject(error) : resolve(value)))
  );
const count = (store: BoundedSessionStore) =>
  new Promise<number | undefined>((resolve, reject) =>
    store.length((error, value) => (error ? reject(error) : resolve(value)))
  );
it("enforces an absolute expiry even when requests keep touching or resaving a session", async () => {
  let now = Date.now();
  const store = make({ ttlMs: 100, now: () => now });
  store.set("a", data());
  now += 90;
  const loaded = (await get(store, "a"))!;
  store.touch("a", loaded);
  store.set("a", loaded);
  now += 11;
  expect(await get(store, "a")).toBeUndefined();
  store.set("a", loaded);
  expect(await get(store, "a")).toBeUndefined();
});
it("bounds abandoned-session storage and evicts the oldest session", async () => {
  const store = make({ maxEntries: 2 });
  for (const id of ["a", "b", "c"]) store.set(id, data());
  expect(await count(store)).toBe(2);
  expect(await get(store, "a")).toBeUndefined();
  expect(await get(store, "c")).toBeDefined();
});
it("cleans abandoned expired sessions without another incoming request", async () => {
  vi.useFakeTimers();
  const store = make({ ttlMs: 50, cleanupIntervalMs: 10 });
  store.set("a", data());
  await vi.advanceTimersByTimeAsync(60);
  expect(store.size).toBe(0);
});
it("does not let returned mutable objects change stored authentication state", async () => {
  const store = make();
  store.set("a", data());
  const returned = (await get(store, "a"))!;
  returned.cookie.path = "/modified";
  expect((await get(store, "a"))?.cookie.path).not.toBe("/modified");
});
