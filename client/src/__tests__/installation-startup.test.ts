import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { readFileSync } from "node:fs";
import { defineComponent, ref } from "vue";
import Root from "@/app/Root.vue";
import Setup from "@/pages/platform/Setup.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import { accessError, clearSession, useCurrentUser } from "@/composables/platform/useCurrentUser";
import { installationRouteDecision, useInstallation } from "@/composables/platform/useInstallation";
import { appRoutes } from "./appRoutes";

vi.mock("@/composables/platform/useTheme", () => ({
  useTheme: () => ({ themeName: ref("light"), applyServerPreference: vi.fn() }),
}));
const slot = { template: "<div><slot /></div>" };
const stubs = {
  ...Object.fromEntries(
    [
      "v-app",
      "v-main",
      "v-card",
      "v-card-text",
      "v-container",
      "v-alert",
      "v-list",
      "v-list-item",
      "v-list-subheader",
      "v-menu",
      "v-chip",
      "v-navigation-drawer",
      "v-avatar",
    ].map((name) => [name, slot])
  ),
  "v-app-bar": { template: '<header data-test="app-bar"><slot /></header>' },
  "v-btn": { template: "<button><slot /></button>" },
  "v-form": { template: "<form><slot /></form>" },
  "v-text-field": true,
  "v-progress-circular": true,
  "v-app-bar-nav-icon": true,
  "v-spacer": true,
  "v-icon": true,
  ConfirmDialog: true,
};
function response(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}
beforeEach(clearSession);
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

describe("installation precedes application startup", () => {
  it.each(["ready", "unavailable"])(
    "waits for readiness before reading the ordinary cookie session after %s",
    async (initialState) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response({ state: "setup" }))
      );
      await useInstallation().refreshStatus();
      let resolve!: (result: Response) => void;
      let statusReads = 0;
      const headers: (string | null)[] = [];
      const network = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        if (url === "/api/installation") {
          if (statusReads++ === 0)
            return new Promise<Response>((done) => {
              resolve = done;
            });
          return response({ state: "ready" });
        }
        if (url === "/api/auth/me") {
          const authorization = new Headers(init?.headers).get("Authorization");
          headers.push(authorization);
          return response({
            username: "ann",
            employeeId: 1,
            firstName: "Ann",
            lastName: "User",
            role: "user",
          });
        }
        return response({}, 401);
      });
      vi.stubGlobal("fetch", network);
      const pending = useInstallation().refreshStatus();
      const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
      await router.push("/");
      const wrapper = mount(Root, { global: { plugins: [router], stubs } });
      await flushPromises();
      expect(headers).toEqual([]);
      resolve(response({ state: initialState }));
      await pending;
      await flushPromises();
      if (initialState === "unavailable") {
        expect(headers).toEqual([]);
        await useInstallation().refreshStatus();
        await flushPromises();
      }
      expect(headers).toEqual([null]);
      expect(useCurrentUser().user.value?.username).toBe("ann");
      expect(wrapper.findComponent(Setup).exists()).toBe(false);
      wrapper.unmount();
    }
  );

  it("preserves installed public/deep navigation when the initial readiness read finishes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ state: "setup" }))
    );
    await useInstallation().refreshStatus();
    let resolve!: (value: Response) => void;
    const fetch = vi.fn(async (url: string) => {
      if (url === "/api/installation")
        return new Promise<Response>((done) => {
          resolve = done;
        });
      return response({}, 401);
    });
    vi.stubGlobal("fetch", fetch);
    const pending = useInstallation().refreshStatus();
    const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
    await router.push("/login");
    const wrapper = mount(Root, { global: { plugins: [router], stubs } });
    resolve(response({ state: "ready" }));
    await pending;
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/login");
    expect(wrapper.findComponent(Setup).exists()).toBe(false);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/installation", "/api/auth/me"]);
  });
  it("registers a public setup route and resolves readiness before the normal route session refresh", () => {
    const source = readFileSync(`${process.cwd()}/src/main.ts`, "utf8");
    expect(source.length).toBeGreaterThan(0);
    expect(source.indexOf("await installationRouteDecision(to.path)")).toBeGreaterThan(0);
    expect(source.indexOf("await installationRouteDecision(to.path)")).toBeLessThan(
      source.indexOf("await refreshMe()")
    );
    const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
    expect(router.resolve("/setup").matched[0]?.path).toBe("/setup");
    expect(router.resolve("/setup").meta.requiresAuth).not.toBe(true);
  });

  it.each(["setup", "blocked", "unavailable"])(
    "%s preempts old access-error state, normal session checks, Home mount and all app chrome",
    async (state) => {
      const mounted = vi.fn();
      const Home = defineComponent({
        setup() {
          mounted();
          return () => "Home";
        },
      });
      const fetch = vi.fn(async (url: string) =>
        url === "/api/installation" ? response({ state }) : response({}, 401)
      );
      vi.stubGlobal("fetch", fetch);
      await useInstallation().refreshStatus();
      accessError.value = true;
      const router = createRouter({
        history: createMemoryHistory(),
        routes: appRoutes({ "/": Home, "/setup": Setup }),
      });
      router.beforeEach((to) => installationRouteDecision(to.path));
      await router.push("/employees");
      const wrapper = mount(Root, { global: { plugins: [router], stubs } });
      await flushPromises();
      expect(router.currentRoute.value.path).toBe("/setup");
      expect(wrapper.findComponent(Setup).exists()).toBe(true);
      expect(wrapper.find('[data-test="app-bar"]').exists()).toBe(false);
      expect(wrapper.find('[aria-label="Open navigation menu"]').exists()).toBe(false);
      expect(wrapper.text()).not.toContain("No app access");
      expect(mounted).not.toHaveBeenCalled();
      expect(
        fetch.mock.calls.some(([url]) => url === "/api/auth/me" || url === "/api/home-actions")
      ).toBe(false);
    }
  );

  it("shows only a neutral loader, not Setup or Home, while readiness is still pending", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ state: "setup" }))
    );
    await useInstallation().refreshStatus();
    let resolve!: (value: Response) => void;
    const fetch = vi.fn(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        })
    );
    vi.stubGlobal("fetch", fetch);
    const pending = useInstallation().refreshStatus();
    const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
    await router.push("/");
    const wrapper = mount(Root, { global: { plugins: [router], stubs } });
    await flushPromises();
    expect(wrapper.find('[data-test="app-bar"]').exists()).toBe(false);
    const showedSetup = wrapper.findComponent(Setup).exists();
    const showedLoader = wrapper.findComponent(LoadingIndicator).exists();
    expect(fetch).toHaveBeenCalledTimes(1);
    resolve(response({ state: "blocked" }));
    await pending;
    await flushPromises();
    expect(showedSetup).toBe(false);
    expect(showedLoader).toBe(true);
    expect(wrapper.text()).toContain("Operator recovery required");
  });

  it("reaches sign-in without mounting Setup when the delayed initial status is ready", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ state: "setup" }))
    );
    await useInstallation().refreshStatus();
    let resolve!: (value: Response) => void;
    const fetch = vi.fn(async (url: string) =>
      url === "/api/installation"
        ? new Promise<Response>((done) => {
            resolve = done;
          })
        : response({}, 401)
    );
    vi.stubGlobal("fetch", fetch);
    const pending = useInstallation().refreshStatus();
    const router = createRouter({
      history: createMemoryHistory(),
      routes: appRoutes({
        "/login": defineComponent({ template: '<div data-test="sign-in">Sign in</div>' }),
      }),
    });
    await router.push("/login");
    const wrapper = mount(Root, { global: { plugins: [router], stubs } });
    await flushPromises();
    const showedSetup = wrapper.findComponent(Setup).exists();
    const showedLoader = wrapper.findComponent(LoadingIndicator).exists();
    expect(wrapper.find('[data-test="sign-in"]').exists()).toBe(false);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/installation"]);
    resolve(response({ state: "ready" }));
    await pending;
    await flushPromises();
    expect(showedSetup).toBe(false);
    expect(showedLoader).toBe(true);
    expect(wrapper.findComponent(Setup).exists()).toBe(false);
    expect(wrapper.find('[data-test="sign-in"]').exists()).toBe(true);
    expect(router.currentRoute.value.path).toBe("/login");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/installation", "/api/auth/me"]);
  });
});
