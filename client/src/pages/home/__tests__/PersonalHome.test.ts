import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import {
  adoptSession,
  clearSession,
  type CurrentUser,
} from "@/composables/platform/useCurrentUser";
import Home from "@/pages/home/Home.vue";

const slot = { template: "<div><slot /></div>" };
const stubs = {
  "v-container": slot,
  "v-row": slot,
  "v-col": slot,
  "v-list": slot,
  "v-list-subheader": slot,
  "v-chip": slot,
  "v-alert": slot,
  "v-card": slot,
  "v-card-text": slot,
  "v-icon": true,
  "v-divider": true,
  "v-progress-circular": true,
  "v-data-table": true,
  "v-btn": slot,
  "v-list-item": {
    props: ["title", "subtitle"],
    template:
      '<button><span>{{title}}</span><span>{{subtitle}}</span><slot name="append" /></button>',
  },
  "v-select": { template: "<select />" },
  ActionItemsTable: {
    props: ["items", "context", "errorMessage"],
    template:
      '<div class="item-proof">{{ context }} {{ JSON.stringify(items) }} {{ errorMessage }}</div>',
  },
};
const person = (username = "one"): CurrentUser => ({
  username,
  displayName: username,
  firstName: username,
  lastName: "Actor",
  employeeId: username === "one" ? 1 : 2,
  role: "manager",
  preferredMode: null,
  preferredScheme: null,
});
const counts = (count = 2) => ({
  role: "manager",
  actions: [
    {
      id: "screen-cvs",
      label: "CVs to screen",
      minRole: "recruiter",
      count,
      icon: "mdi-clipboard-text-search-outline",
    },
  ],
});
const response = (body: unknown, ok = true) =>
  ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
const fetchMock = vi.fn();
async function start(path = "/") {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: Home },
      { path: "/elsewhere", component: slot },
    ],
  });
  await router.push(path);
  await router.isReady();
  const wrapper = mount(Home, { global: { plugins: [router], stubs } });
  await flushPromises();
  return { router, wrapper };
}
beforeEach(() => {
  clearSession();
  adoptSession(person());
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
describe("Home action-list lifecycle without work contexts", () => {
  it.each([
    "context=mine",
    "context=Mine",
    "context=",
    "context=mine&context=visible",
    "context[]=mine",
    "context=mine&context[x]=visible",
  ])("uses the normal APIs for legacy Home query %s", async (query) => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(
        response(url.includes("/items") ? { kind: "applicant", items: [{ id: 11 }] } : counts())
      )
    );
    const { wrapper, router } = await start(`/?${query}#screen-cvs`);
    expect(wrapper.find("select").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("context must be visible or mine");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/home-actions",
      "/api/home-actions/screen-cvs/items",
    ]);
    expect(wrapper.get(".item-proof").text()).toContain('visible [{"id":11}]');
    expect(router.currentRoute.value.hash).toBe("#screen-cvs");
  });
  it("keeps expanded items cached when unrelated or retired query parameters change", async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(
        response(url.includes("/items") ? { kind: "applicant", items: [{ id: 30 }] } : counts())
      )
    );
    const { wrapper, router } = await start("/#screen-cvs");
    await router.push("/?context=mine&keep=yes#screen-cvs");
    await flushPromises();
    await router.push("/#screen-cvs");
    await flushPromises();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/home-actions",
      "/api/home-actions/screen-cvs/items",
    ]);
    expect(wrapper.get(".item-proof").text()).toContain('visible [{"id":30}]');
  });
  it("treats a newly adopted same-identity session as a fresh generation", async () => {
    const old = deferred<Response>();
    fetchMock
      .mockImplementation((url: string) =>
        Promise.resolve(
          response(url.endsWith("/items") ? { kind: "applicant", items: [] } : counts(8))
        )
      )
      .mockReturnValueOnce(old.promise);
    const { wrapper } = await start();
    adoptSession(person());
    await flushPromises();
    expect(wrapper.get("button[aria-pressed]").attributes("aria-label")).toContain(
      "8 awaiting your action"
    );
    old.resolve(response(counts(999)));
    await flushPromises();
    expect(wrapper.text()).not.toContain("999");
  });
  it("does not redirect a newly adopted identity when the old session lookup finishes late", async () => {
    clearSession();
    const auth = deferred<Response>();
    fetchMock.mockImplementation((url: string) =>
      url === "/api/auth/me"
        ? auth.promise
        : Promise.resolve(
            response(url.endsWith("/items") ? { kind: "applicant", items: [] } : counts(5))
          )
    );
    const { wrapper, router } = await start();
    adoptSession(person("two"));
    await flushPromises();
    auth.resolve(response(person()));
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/");
    expect(wrapper.get("button[aria-pressed]").attributes("aria-label")).toContain(
      "5 awaiting your action"
    );
  });
  it("invalidates delayed counts and details on identity replacement and navigation", async () => {
    const oldCounts = deferred<Response>();
    fetchMock
      .mockImplementation((url: string) =>
        Promise.resolve(
          response(url.endsWith("/items") ? { kind: "applicant", items: [] } : counts(7))
        )
      )
      .mockImplementationOnce(() => oldCounts.promise);
    const { wrapper, router } = await start();
    adoptSession(person("two"));
    await flushPromises();
    expect(wrapper.get("button[aria-pressed]").attributes("aria-label")).toContain(
      "7 awaiting your action"
    );
    oldCounts.resolve(response(counts(999)));
    await flushPromises();
    expect(wrapper.text()).not.toContain("999");
    const oldItems = deferred<Response>();
    fetchMock.mockImplementation((url: string) =>
      url.endsWith("/items") ? oldItems.promise : Promise.resolve(response(counts(7)))
    );
    adoptSession(person("two"));
    await flushPromises();
    expect(wrapper.find('[role="status"]').exists()).toBe(true);
    await router.push("/elsewhere");
    await flushPromises();
    oldItems.resolve(response({ kind: "applicant", items: [{ id: 999 }] }));
    await flushPromises();
    expect(wrapper.text()).not.toContain("999");
    expect(wrapper.find("button[aria-pressed]").exists()).toBe(false);
  });
  it("keeps current detail loading isolated from an old JSON continuation and clears work on sign-out", async () => {
    const oldJson = deferred<unknown>();
    const current = deferred<Response>();
    let itemRequests = 0;
    fetchMock.mockImplementation((url: string) => {
      if (!url.includes("/items")) return Promise.resolve(response(counts()));
      return ++itemRequests > 1
        ? current.promise
        : Promise.resolve({ ok: true, status: 200, json: () => oldJson.promise } as Response);
    });
    const { wrapper } = await start("/#screen-cvs");
    adoptSession(person("two"));
    await flushPromises();
    oldJson.resolve({ kind: "applicant", items: [{ id: 999 }] });
    await flushPromises();
    expect(wrapper.findComponent({ name: "VProgressCircular" }).exists()).toBe(true);
    expect(wrapper.text()).not.toContain("999");
    clearSession();
    await flushPromises();
    current.resolve(response({ kind: "applicant", items: [{ id: 888 }] }));
    await flushPromises();
    expect(wrapper.find("button[aria-pressed]").exists()).toBe(false);
    expect(wrapper.text()).not.toMatch(/888|999|Nothing here right now/);
  });
});
