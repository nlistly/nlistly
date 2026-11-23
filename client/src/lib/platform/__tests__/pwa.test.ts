import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let addListener: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  addListener = vi.spyOn(window, "addEventListener");
});
afterEach(() => {
  for (const [type, listener] of addListener.mock.calls) window.removeEventListener(type, listener);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function pwa() {
  const path = resolve("src/lib/platform/pwa.ts");
  expect(existsSync(path), "PWA bootstrap module exists").toBe(true);
  const modulePath = "../pwa";
  return import(modulePath) as Promise<typeof import("../pwa")>;
}

describe("PWA bootstrap", () => {
  it("observes an update that was already installing when registration resolved", async () => {
    const installing = new EventTarget();
    const registration = Object.assign(new EventTarget(), {
      installing,
      waiting: null as object | null,
    });
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("navigator", {
      serviceWorker: { register: vi.fn().mockResolvedValue(registration) },
    });
    const module = await pwa();
    await module.registerPwa();
    expect(module.pwaState.updateReady).toBe(false);
    registration.waiting = {};
    installing.dispatchEvent(new Event("statechange"));
    expect(module.pwaState.updateReady).toBe(true);
  });

  it("reports registration failure and clears that error after a successful retry", async () => {
    const register = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ addEventListener: vi.fn() });
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("navigator", { serviceWorker: { register } });
    const module = await pwa();
    expect(await module.registerPwa()).toBeNull();
    expect(module.pwaState.error).not.toBe("");
    expect(await module.registerPwa()).not.toBeNull();
    expect(module.pwaState.error).toBe("");
  });

  it("offers a deferred browser install only after an explicit install action", async () => {
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("navigator", {
      serviceWorker: { register: vi.fn().mockResolvedValue({ addEventListener: vi.fn() }) },
    });
    const module = await pwa();
    await module.registerPwa();
    const prompt = vi.fn().mockResolvedValue(undefined);
    const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      prompt,
      userChoice: Promise.resolve({ outcome: "accepted" }),
    });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(module.pwaState.installAvailable).toBe(true);
    expect(prompt).not.toHaveBeenCalled();
    await module.installPwa();
    expect(prompt).toHaveBeenCalledOnce();
    expect(module.pwaState.installAvailable).toBe(false);
    window.dispatchEvent(new Event("appinstalled"));
    expect(module.pwaState.installed).toBe(true);
  });

  it("provides a linked standalone manifest and real approved-brand PNG icons", () => {
    const path = resolve("public/manifest.webmanifest");
    expect(existsSync(path), "public web manifest exists").toBe(true);
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    expect(manifest).toMatchObject({
      name: "Nlistly",
      short_name: "Nlistly",
      id: "/",
      start_url: "/",
      scope: "/",
      display: "standalone",
    });
    for (const size of [192, 512]) {
      const icon = manifest.icons.find(
        (item: { sizes: string }) => item.sizes === `${size}x${size}`
      );
      expect(icon).toMatchObject({ type: "image/png", purpose: "any" });
      const image = readFileSync(resolve("public", icon.src.slice(1)));
      expect(image.subarray(1, 4).toString()).toBe("PNG");
      expect(image.readUInt32BE(16)).toBe(size);
      expect(image.readUInt32BE(20)).toBe(size);
    }
    expect(readFileSync(resolve("index.html"), "utf8")).toContain(
      'rel="manifest" href="/manifest.webmanifest"'
    );
  });

  it("registers the real public worker once without prompting or forcing a waiting update", async () => {
    const registration = { waiting: {}, addEventListener: vi.fn(), update: vi.fn() };
    const register = vi.fn().mockResolvedValue(registration);
    const permission = vi.fn();
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("navigator", { serviceWorker: { register } });
    vi.stubGlobal("Notification", { requestPermission: permission });
    const module = await pwa();
    await Promise.all([module.registerPwa(), module.registerPwa()]);
    expect(register).toHaveBeenCalledExactlyOnceWith("/sw.js", {
      scope: "/",
      updateViaCache: "none",
    });
    expect(module.pwaState.updateReady).toBe(true);
    expect(permission).not.toHaveBeenCalled();
    expect(registration.update).not.toHaveBeenCalled();
    expect(readFileSync(resolve("src/main.ts"), "utf8")).toMatch(/\bregisterPwa\(\)/);
  });
});
