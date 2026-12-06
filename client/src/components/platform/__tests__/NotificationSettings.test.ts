import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { pwaState, registerPwa } from "@/lib/platform/pwa";
import { components, createVuetify } from "vuetify/dist/vuetify.js";
import {
  adoptSession,
  clearSession,
  useCurrentUser,
  type CurrentUser,
} from "@/composables/platform/useCurrentUser";
import type { PushEventType } from "@nlistly/shared";
import User from "@/pages/platform/User.vue";

const allEvents: PushEventType[] = [
  "panel_assigned",
  "screen_cvs",
  "publish_notes",
  "review_results",
  "final_assessments",
  "offer_updates",
];
const account = (employeeId = 42): CurrentUser => ({
  username: `user${employeeId}`,
  employeeId,
  role: "user",
  firstName: "Ann",
  lastName: "A",
  displayName: null,
  preferredMode: null,
  preferredScheme: null,
});
const response = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;
let wrapper: VueWrapper | undefined;
let cleanupInstallListeners: (() => void) | undefined;

beforeEach(() => {
  clearSession();
  adoptSession(account());
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {},
  }));
  const notification = {
    permission: "default" as NotificationPermission,
    requestPermission: vi.fn(async () => {
      notification.permission = "granted";
      return "granted" as const;
    }),
  };
  vi.stubGlobal("Notification", notification);
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  cleanupInstallListeners?.();
  cleanupInstallListeners = undefined;
  Object.assign(pwaState, {
    updateReady: false,
    installAvailable: false,
    installed: false,
    error: "",
  });
  clearSession();
  vi.unstubAllGlobals();
});

function browser() {
  let subscribed = false;
  let events = [...allEvents];
  const subscription = {
    endpoint: "https://push.example/device",
    toJSON: () => ({
      endpoint: "https://push.example/device",
      keys: { p256dh: "key", auth: "auth" },
    }),
    unsubscribe: vi.fn().mockResolvedValue(true),
  };
  const registration = {
    addEventListener: vi.fn(),
    getNotifications: vi.fn().mockResolvedValue([]),
    pushManager: {
      getSubscription: vi.fn().mockResolvedValue(subscription),
      subscribe: vi.fn().mockResolvedValue(subscription),
    },
  };
  vi.stubGlobal("navigator", {
    userAgent: navigator.userAgent,
    locks: {
      request: (name: string, _options: LockOptions, callback: (lock: Lock) => Promise<unknown>) =>
        callback({ name, mode: "exclusive" }),
    },
    serviceWorker: {
      register: vi.fn().mockResolvedValue(registration),
      ready: Promise.resolve(registration),
      getRegistration: vi.fn().mockResolvedValue(registration),
    },
  });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/me") return response(account());
    if (url === "/api/me/push")
      return response({
        enabled: true,
        publicKey: "B".repeat(87),
        sessionEpoch: "a".repeat(64),
        employeeId: useCurrentUser().employeeId.value,
      });
    if (url === "/api/me/push/subscription/status") return response({ subscribed, events });
    if (url === "/api/me/push/subscription" && init?.method === "PUT") {
      subscribed = true;
      events = JSON.parse(init.body as string).events;
      return response({ subscribed, events });
    }
    if (url === "/api/me/push/subscription" && init?.method === "DELETE") {
      subscribed = false;
      return response(null);
    }
    throw new Error(`Unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", fetch);
  return { fetch, registration, subscription };
}
async function mountSettings() {
  expect(
    existsSync(resolve("src/components/platform/NotificationSettings.vue")),
    "real notification settings exists"
  ).toBe(true);
  const path = "../NotificationSettings.vue";
  const { default: Settings } = (await import(
    path
  )) as typeof import("../NotificationSettings.vue");
  wrapper = mount(Settings, {
    attachTo: document.body,
    global: { plugins: [createVuetify({ components })] },
  });
  await flushPromises();
  return wrapper;
}
function button(label: string) {
  const result = wrapper!.findAll("button").find((item) => item.text() === label);
  expect(result, label).toBeDefined();
  return result!;
}

describe("real notification account settings", () => {
  it("loads and saves only the signed-in operator's email preference even when push is disabled", async () => {
    browser();
    adoptSession({ ...account(), role: "induction" });
    const requests = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/me/push") return response({ enabled: false, publicKey: null });
      if (url === "/api/induction/preferences/email")
        return response({ enabled: init?.method !== "PUT" });
      throw new Error(`Unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", requests);
    wrapper = mount(User, {
      attachTo: document.body,
      global: { plugins: [createVuetify({ components })] },
    });
    await wrapper.get('[value="notifications"]').trigger("click");
    await flushPromises();
    const preference = wrapper
      .findAll('input[type="checkbox"]')
      .find((field) =>
        field.element
          .closest(".v-input")
          ?.textContent?.includes("Include my outstanding induction work")
      );
    expect(preference).toBeDefined();
    expect((preference!.element as HTMLInputElement).checked).toBe(true);
    await preference!.setValue(false);
    await flushPromises();
    expect(
      requests.mock.calls
        .filter(([, init]) => init?.method === "PUT")
        .map(([url, init]) => [url, JSON.parse(String(init?.body))])
    ).toEqual([["/api/induction/preferences/email", { enabled: false }]]);
    adoptSession({ ...account(43), role: "recruiter" });
    await flushPromises();
    expect(wrapper.text()).not.toContain("Include my outstanding induction work");
    expect(
      requests.mock.calls.filter(([url]) => url === "/api/induction/preferences/email")
    ).toHaveLength(2);
  });

  it("saves category changes and disables through the real controls without prompting again", async () => {
    const f = browser();
    const page = await mountSettings();
    await button("Enable notifications").trigger("click");
    await flushPromises();
    await page.findAll('input[type="checkbox"]')[0]!.setValue(false);
    await button("Save categories").trigger("click");
    await flushPromises();
    const puts = f.fetch.mock.calls.filter(([, init]) => init?.method === "PUT");
    expect(JSON.parse(puts.at(-1)![1]!.body as string).events).toEqual(allEvents.slice(1));
    expect(Notification.requestPermission).toHaveBeenCalledOnce();
    await button("Disable notifications").trigger("click");
    await flushPromises();
    expect(page.get('[role="status"]').text()).toContain("Not enabled");
    expect(f.subscription.unsubscribe).toHaveBeenCalledOnce();
  });

  it.each(["insecure", "unsupported", "coordination", "denied", "disabled", "error"])(
    "explains the %s state through an accessible status without permission prompts",
    async (state) => {
      const f = browser();
      if (state === "insecure") vi.stubGlobal("isSecureContext", false);
      if (state === "unsupported") vi.stubGlobal("PushManager", undefined);
      if (state === "coordination") Object.defineProperty(navigator, "locks", { value: undefined });
      if (state === "denied")
        vi.stubGlobal("Notification", { permission: "denied", requestPermission: vi.fn() });
      if (state === "disabled")
        f.fetch.mockResolvedValue(
          response({ enabled: false, publicKey: null, sessionEpoch: null, employeeId: null })
        );
      if (state === "error") f.fetch.mockRejectedValue(new Error("offline"));
      const page = await mountSettings();
      const status = page.get('[role="status"]');
      expect(status.attributes("aria-live")).toBe("polite");
      const explanations: Record<string, string> = {
        insecure: "HTTPS",
        unsupported: "does not support",
        coordination: "cross-tab coordination",
        denied: "blocked in browser settings",
        disabled: "disabled by the server",
        error: "could not be verified",
      };
      expect(status.text()).toContain(explanations[state]);
      expect(page.findAll("button").some((item) => item.text() === "Enable notifications")).toBe(
        false
      );
      expect(Notification.requestPermission).not.toHaveBeenCalled();
      if (state === "error") expect(page.get('[role="alert"]').text()).toContain("Couldn't verify");
    }
  );

  it("unsubscribes a newly created browser endpoint when the mounted settings leave before subscribe completes", async () => {
    const f = browser();
    f.registration.pushManager.getSubscription.mockResolvedValue(null);
    let finish!: (subscription: typeof f.subscription) => void;
    f.registration.pushManager.subscribe.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    await mountSettings();
    await button("Enable notifications").trigger("click");
    await flushPromises();
    wrapper!.unmount();
    wrapper = undefined;
    finish(f.subscription);
    await flushPromises();
    expect(f.subscription.unsubscribe).toHaveBeenCalledOnce();
    expect(f.fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("is reachable from the User Notifications tab without eagerly prompting or loading in Appearance", async () => {
    const f = browser();
    wrapper = mount(User, {
      global: { plugins: [createVuetify({ components })], stubs: { AvailabilitySettings: true } },
    });
    await flushPromises();
    expect(wrapper.findAll('[role="tab"]').map((tab) => tab.text())).toEqual([
      "Appearance",
      "Availability",
      "Notifications",
    ]);
    expect(f.fetch).not.toHaveBeenCalled();
    await wrapper
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === "Notifications")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Background notifications");
    expect(wrapper.text()).toContain("Install Nlistly");
    expect(f.fetch.mock.calls.filter(([url]) => url === "/api/me/push")).toHaveLength(1);
    expect(Notification.requestPermission).not.toHaveBeenCalled();
  });

  it("provides truthful online/session/install guidance and defers updates until all app windows are closed", async () => {
    browser();
    const listeners = vi.spyOn(window, "addEventListener");
    cleanupInstallListeners = () => {
      for (const [type, listener] of listeners.mock.calls)
        window.removeEventListener(type, listener);
      listeners.mockRestore();
    };
    await registerPwa();
    const prompt = vi.fn().mockResolvedValue(undefined);
    window.dispatchEvent(
      Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
        prompt,
        userChoice: Promise.resolve({ outcome: "accepted" }),
      })
    );
    pwaState.updateReady = true;
    const page = await mountSettings();
    expect(page.text()).toContain("12-hour");
    expect(page.text()).toContain("enable again after a new sign-in");
    expect(page.text()).toContain("Browser permission and the native subscription can remain");
    expect(page.text()).toContain("HTTPS");
    expect(page.text()).toContain("internet connection");
    expect(page.text()).toContain("operating system");
    expect(page.text()).toContain("does not work offline");
    expect(page.text()).toContain("Save your drafts");
    expect(page.text()).toContain("close all Nlistly tabs and app windows");
    expect(prompt).not.toHaveBeenCalled();
    await button("Install Nlistly").trigger("click");
    await flushPromises();
    expect(prompt).toHaveBeenCalledOnce();
  });

  it("keeps a same-user me refresh from resetting unsaved category choices but reloads for a new login", async () => {
    const f = browser();
    const page = await mountSettings();
    await page.findAll('input[type="checkbox"]')[0]!.setValue(false);
    await useCurrentUser().refreshMe();
    await flushPromises();
    expect(f.fetch.mock.calls.filter(([url]) => url === "/api/me/push")).toHaveLength(1);
    expect((page.findAll('input[type="checkbox"]')[0]!.element as HTMLInputElement).checked).toBe(
      false
    );
    adoptSession(account());
    await flushPromises();
    expect(f.fetch.mock.calls.filter(([url]) => url === "/api/me/push")).toHaveLength(2);
    expect((page.findAll('input[type="checkbox"]')[0]!.element as HTMLInputElement).checked).toBe(
      true
    );
    expect(f.fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("stops a real mounted Enable when the account changes while permission is pending", async () => {
    const f = browser();
    let finish!: (value: NotificationPermission) => void;
    vi.stubGlobal("Notification", {
      permission: "default",
      requestPermission: vi.fn(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      ),
    });
    const page = await mountSettings();
    await button("Enable notifications").trigger("click");
    adoptSession(account(51));
    await flushPromises();
    finish("granted");
    await flushPromises();
    expect(page.get('[role="status"]').text()).toContain("Not enabled");
    expect(f.fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
    expect(f.registration.pushManager.subscribe).not.toHaveBeenCalled();
  });

  it("keeps all six legacy defaults and leaves induction opt-in unchecked", async () => {
    const f = browser();
    const page = await mountSettings();
    expect(page.findAll("h2").map((heading) => heading.text())).toEqual([
      "Background notifications",
      "Install Nlistly",
    ]);
    expect(page.get('[role="status"]').text()).toContain("Not enabled");
    const checkboxes = page.findAll('input[type="checkbox"]');
    expect(checkboxes).toHaveLength(7);
    expect(checkboxes.map((checkbox) => (checkbox.element as HTMLInputElement).checked)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
      false,
    ]);
    expect(Notification.requestPermission).not.toHaveBeenCalled();
    await button("Enable notifications").trigger("click");
    await flushPromises();
    expect(Notification.requestPermission).toHaveBeenCalledOnce();
    expect(page.get('[role="status"]').text()).toContain(
      "Enabled for this browser and current sign-in"
    );
    expect(button("Save categories").exists()).toBe(true);
    expect(f.fetch.mock.calls.filter(([url]) => url.endsWith("/status"))).toHaveLength(2);
  });
});
