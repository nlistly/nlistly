import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import Root from "@/app/Root.vue";
import Home from "@/pages/home/Home.vue";
import Login from "@/pages/platform/Login.vue";
import { ref } from "vue";
vi.mock("@/composables/platform/useInstallation", () => ({
  useInstallation: () => ({ state: ref("ready"), ensureStatus: async () => "ready" }),
}));
import {
  accessError,
  adoptSession,
  clearSession,
  sessionState,
  useCurrentUser,
  type CurrentUser,
} from "@/composables/platform/useCurrentUser";
const slot = { template: "<div><slot /></div>" };
const stubs = {
  "v-select": true,
  "v-divider": true,
  "v-data-table": true,
  ...Object.fromEntries(
    [
      "v-app",
      "v-app-bar",
      "v-main",
      "v-container",
      "v-row",
      "v-col",
      "v-card",
      "v-card-text",
      "v-card-actions",
      "v-list",
      "v-list-item",
      "v-list-subheader",
      "v-menu",
      "v-navigation-drawer",
      "v-alert",
    ].map((name) => [name, slot])
  ),
  "v-btn": { template: '<button v-bind="$attrs"><slot /></button>' },
  "v-app-bar-nav-icon": true,
  "v-icon": true,
  "v-avatar": true,
  "v-chip": slot,
  "v-spacer": true,
  "v-progress-circular": true,
  "v-form": { template: "<form><slot /></form>" },
  "v-text-field": {
    props: ["modelValue"],
    template:
      '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
};
const employee: CurrentUser = {
  username: "fictional-roleless",
  employeeId: 7,
  firstName: "Taylor",
  lastName: "Example",
  displayName: "Taylor Example",
  role: null,
  preferredScheme: null,
  preferredMode: null,
};
function response(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}
beforeEach(clearSession);
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
it.each(["adoption", "auth/me", "revocation"] as const)(
  "renders explicit no-app-access, no operational chrome and no Home fetch after %s",
  async (entry) => {
    let current = { ...employee, role: entry === "revocation" ? ("user" as const) : null };
    if (entry !== "auth/me") adoptSession(current);
    let signedOut = false;
    const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url === "/api/auth/logout") {
        signedOut = true;
        return response(null);
      }
      if (url === "/api/auth/me") return signedOut ? response(null, 401) : response(current);
      return response({ role: "user", actions: [] });
    });
    vi.stubGlobal("fetch", fetch);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", component: Home },
        { path: "/login", component: Login },
      ],
    });
    await router.push("/");
    await router.isReady();
    const wrapper = mount(Root, { global: { plugins: [router], stubs } });
    await flushPromises();
    await flushPromises();
    if (entry === "revocation") {
      current = { ...employee, role: null };
      await useCurrentUser().refreshMe();
      await flushPromises();
    }
    expect(accessError.value).toBe(true);
    expect(sessionState.value).toBe("signed-out");
    expect(wrapper.text()).toContain("No app access");
    expect(wrapper.text()).toContain("administrator");
    expect(wrapper.text()).not.toContain("couldn't find your record");
    expect(wrapper.find(".nav-drawer").exists()).toBe(false);
    expect(wrapper.find('[aria-label="Open navigation menu"]').exists()).toBe(false);
    expect(wrapper.findComponent(Home).exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Nothing here right now. You're all caught up.");
    expect(fetch.mock.calls.filter(([url]) => url === "/api/home-actions")).toHaveLength(
      entry === "revocation" ? 1 : 0
    );
    await wrapper.get('button[aria-label="Log out"]').trigger("click");
    await flushPromises();
    expect(fetch).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" });
    expect(accessError.value).toBe(false);
    wrapper.unmount();
  }
);
it("uses the same no-app-access boundary after the actual login form adopts a named roleless response", async () => {
  const fetch = vi.fn(async (url: string) =>
    url === "/api/auth/providers"
      ? response({ provider: "ldap" })
      : url === "/api/auth/login"
        ? response(employee)
        : response(null, 401)
  );
  vi.stubGlobal("fetch", fetch);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: Home },
      { path: "/login", component: Login },
    ],
  });
  await router.push("/login");
  await router.isReady();
  const wrapper = mount(Root, { global: { plugins: [router], stubs } });
  await flushPromises();
  await wrapper.get('input[autocomplete="username"]').setValue("fictional-roleless");
  await wrapper.get('input[autocomplete="current-password"]').setValue("fixture-only");
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  await flushPromises();
  expect(wrapper.text()).toContain("No app access");
  expect(wrapper.find(".nav-drawer").exists()).toBe(false);
  expect(wrapper.findComponent(Home).exists()).toBe(false);
  expect(fetch.mock.calls.some(([url]) => url === "/api/home-actions")).toBe(false);
  wrapper.unmount();
});
