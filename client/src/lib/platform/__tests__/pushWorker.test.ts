import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const deliveryId = "724f81ec-36d0-4a34-8f26-457d607cc6cd";
const message = {
  title: "Nlistly · Panel assigned",
  body: "You have a task waiting in Nlistly.",
  url: "/interviews/12",
  tag: "nlistly-panel_assigned",
};

function worker() {
  type WorkerEvent = {
    data?: { json: () => unknown };
    notification?: { data: unknown; close: () => void };
    waitUntil: (promise: Promise<unknown>) => void;
  };
  const listeners = new Map<string, (event: WorkerEvent) => void>();
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => message });
  const openWindow = vi.fn().mockResolvedValue(undefined);
  const matchAll = vi.fn().mockResolvedValue([]);
  const source = resolve("public/sw.js");
  runInNewContext(existsSync(source) ? readFileSync(source, "utf8") : "", {
    self: {
      location: { origin: "https://nlistly.example" },
      addEventListener: (type: string, listener: (event: WorkerEvent) => void) =>
        listeners.set(type, listener),
      registration: { showNotification },
      clients: { openWindow, matchAll },
    },
    fetch,
    URL,
  });
  async function dispatch(type: string, value: unknown) {
    const pending: Promise<unknown>[] = [];
    const close = vi.fn();
    expect(listeners.has(type), `worker handles ${type}`).toBe(true);
    listeners.get(type)!({
      data: { json: () => value },
      notification: { data: value, close },
      waitUntil: (promise) => pending.push(promise),
    });
    await Promise.all(pending);
    return close;
  }
  return { listeners, showNotification, fetch, openWindow, matchAll, dispatch };
}

describe("public push worker", () => {
  it("displays and opens an authenticated induction reference without persisting the URL", async () => {
    const w = worker();
    w.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({ ...message, url: "/induction/42" }),
    });
    await w.dispatch("push", { deliveryId });
    expect(w.showNotification).toHaveBeenCalledExactlyOnceWith(
      message.title,
      expect.objectContaining({ data: { deliveryId } })
    );
    await w.dispatch("notificationclick", { deliveryId });
    expect(w.openWindow).toHaveBeenCalledExactlyOnceWith("https://nlistly.example/induction/42");
    expect(w.fetch).toHaveBeenCalledTimes(2);
  });
  it("revalidates clicks rather than trusting notification data URLs", async () => {
    for (const url of [
      "/",
      "/rar/4",
      "/final-assessments/8",
      "/offers/42",
      "/interview-review/technical/23",
      "/interviews/12",
    ]) {
      const w = worker();
      w.fetch.mockResolvedValue({ ok: true, json: async () => ({ ...message, url }) });
      const close = await w.dispatch("notificationclick", { deliveryId });
      expect(close).toHaveBeenCalledOnce();
      expect(w.fetch).toHaveBeenCalledOnce();
      expect(w.openWindow).toHaveBeenCalledExactlyOnceWith(`https://nlistly.example${url}`);
    }
  });

  it("refuses click path abuse and expired deliveries", async () => {
    for (const url of [
      "//evil.example",
      "https://evil.example/interviews/12",
      "/%2f%2fevil.example",
      "/interviews/%31",
      "/rar/1/../../login",
      "/interviews/1?next=//evil.example",
      "/interviews/1#x",
      "/interview-review/x%2fy/1",
      "/\\evil.example",
      "javascript:alert(1)",
    ]) {
      const w = worker();
      w.fetch.mockResolvedValue({ ok: true, json: async () => ({ ...message, url }) });
      await w.dispatch("notificationclick", { deliveryId });
      expect(w.openWindow).not.toHaveBeenCalled();
    }
    for (const ok of [false]) {
      const w = worker();
      w.fetch.mockResolvedValue({ ok, json: async () => message });
      await w.dispatch("notificationclick", { deliveryId });
      expect(w.openWindow).not.toHaveBeenCalled();
    }
    const w = worker();
    await w.dispatch("notificationclick", { deliveryId, url: "https://evil.example" });
    expect(w.fetch).not.toHaveBeenCalled();
    expect(w.openWindow).not.toHaveBeenCalled();
  });

  it("focuses a matching same-origin task window instead of opening a duplicate", async () => {
    const w = worker();
    const focus = vi.fn().mockResolvedValue(undefined);
    w.matchAll.mockResolvedValue([
      { url: "https://evil.example/interviews/12", focus: vi.fn() },
      { url: "https://nlistly.example/interviews/12", focus },
    ]);
    await w.dispatch("notificationclick", { deliveryId });
    expect(focus).toHaveBeenCalledOnce();
    expect(w.openWindow).not.toHaveBeenCalled();
  });

  it("rejects malformed or over-specified wake-ups without disclosing or fetching anything", async () => {
    for (const data of [
      null,
      {},
      { deliveryId: "../secrets" },
      { deliveryId: 12 },
      { deliveryId: "not-a-uuid" },
      { deliveryId, url: "https://evil.example" },
    ]) {
      const w = worker();
      await w.dispatch("push", data);
      expect(w.fetch).not.toHaveBeenCalled();
      expect(w.showNotification).not.toHaveBeenCalled();
    }
  });

  it("fails closed for expired authority, network errors and malformed delivery messages", async () => {
    for (const response of [
      { ok: false, json: async () => message },
      { ok: true, json: async () => ({ ...message, title: null }) },
      { ok: true, json: async () => ({ ...message, body: {} }) },
      { ok: true, json: async () => ({ ...message, tag: "" }) },
      { ok: true, json: async () => ({ ...message, url: "https://evil.example" }) },
      {
        ok: true,
        json: async () => {
          throw new Error("bad JSON");
        },
      },
    ]) {
      const w = worker();
      w.fetch.mockResolvedValue(response);
      await w.dispatch("push", { deliveryId });
      expect(w.showNotification).not.toHaveBeenCalled();
    }
    const w = worker();
    w.fetch.mockRejectedValue(new Error("offline"));
    await w.dispatch("push", { deliveryId });
    expect(w.showNotification).not.toHaveBeenCalled();
  });

  it("has no fetch/cache interception or forced activation", () => {
    const w = worker();
    expect(w.listeners.has("fetch")).toBe(false);
    expect(w.listeners.has("install")).toBe(false);
    expect(w.listeners.has("activate")).toBe(false);
    expect(w.listeners.has("message")).toBe(false);
  });

  it("reads an authenticated delivery before displaying and retains only its opaque ID", async () => {
    const w = worker();
    await w.dispatch("push", { deliveryId });
    expect(w.fetch).toHaveBeenCalledExactlyOnceWith(`/api/me/push/deliveries/${deliveryId}`, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
    expect(w.showNotification).toHaveBeenCalledExactlyOnceWith(message.title, {
      body: message.body,
      tag: message.tag,
      icon: "/icons/nlistly-192.png",
      data: { deliveryId },
    });
  });
});
