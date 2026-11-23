import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminData, CapabilityBenchmarkConfiguration } from "@nlistly/shared";
import { appRoutes } from "@/__tests__/appRoutes";
import CapabilitySettings from "@/pages/capability/CapabilitySettings.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { defineComponent } from "vue";
import { flushPromises } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import Benchmarks from "@/pages/capability/Benchmarks.vue";
import { resolveGuardDecision, type GuardMeta } from "@/lib/platform/authGuard";
import { autocomplete, context, framework, mountPage, press, response, writes } from "./helpers";

const roles: AdminData["roles"] = [
  {
    id: 7,
    name: "ENG",
    title: "Delivery engineer",
    payBandId: 1,
    payBandName: "P1",
    competencyId: 10,
    competencyName: "Engineer",
    disciplineId: 5,
    disciplineName: "Software",
  },
  {
    id: 8,
    name: "ENG",
    title: "Systems engineer",
    payBandId: 2,
    payBandName: "P2",
    competencyId: 11,
    competencyName: "Engineer",
    disciplineId: 6,
    disciplineName: "Systems",
  },
];
const adminData: AdminData = {
  roles,
  locations: [],
  statuses: [],
  teams: [],
  questions: [],
  interviewTypes: [],
  disciplines: [],
  competencies: [],
  payBands: [],
};
const published: NonNullable<CapabilityBenchmarkConfiguration["framework"]> = {
  id: 40,
  competencyId: 10,
  revision: 2,
  state: "published",
  snapshot: framework,
  version: 4,
  publishedAt: "2026-11-01",
};
const configuration: CapabilityBenchmarkConfiguration = {
  roleId: 7,
  competencyId: 10,
  version: 6,
  state: "not_configured",
  framework: null,
  settings: [],
  availablePublished: [published],
};
function fetchData(url: string) {
  if (url === "/api/capability/context") return response({ ...context, canManageSettings: true });
  if (url === "/api/admin") return response(adminData);
  if (url === "/api/capability/reviews") return response([]);
  if (url.endsWith("/analytics-benchmark")) {
    const role = roles.find((role) => role.id === Number(url.split("/")[4]));
    if (!role) throw new Error(`Unexpected role: ${url}`);
    return response({
      ...configuration,
      roleId: role.id,
      competencyId: role.competencyId,
      availablePublished: [
        {
          ...published,
          competencyId: role.competencyId,
          snapshot: {
            ...framework,
            competencyId: role.competencyId,
            disciplineId: role.disciplineId,
            disciplineName: role.disciplineName,
          },
        },
      ],
    });
  }
  throw new Error(`Unexpected request: ${url}`);
}
async function mountBenchmarks(
  options: { fetch?: (url: string, init?: RequestInit) => Response | Promise<Response> } = {}
) {
  return mountPage(CapabilitySettings, {
    path: "/admin/capability/benchmarks",
    routes: [
      ...appRoutes({
        "/admin/capability": CapabilitySettings,
        "/admin/capability/benchmarks": Benchmarks,
      }),
      { path: "/outside", component: defineComponent({ template: "<p>Outside Capability</p>" }) },
    ],
    sessionRole: "admin",
    fetch: options.fetch ?? fetchData,
  });
}
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

describe("Capability Benchmarks", () => {
  it.each(["user", "recruiter", "manager", null] as const)(
    "denies settings discovery to %s even with a discipline appointment",
    async (role) => {
      const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
      const meta = router.resolve("/admin/capability/benchmarks").meta as GuardMeta;
      expect(resolveGuardDecision({ role, firstName: "Ada" }, false, meta)).toEqual(
        role === null
          ? { kind: "access-error", path: "/login", replace: true }
          : { kind: "redirect", path: "/", replace: false }
      );
      const { wrapper, fetchMock } = await mountPage(Benchmarks, {
        path: "/admin/capability/benchmarks",
        sessionRole: role,
        actor: { ...context, disciplineIds: [5], canManageSettings: true },
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(wrapper.findComponent(autocomplete).exists()).toBe(false);
      wrapper.unmount();
    }
  );
  it("confirms discard before switching a role or Capability section without implicit writes", async () => {
    const { wrapper, router, fetchMock } = await mountBenchmarks();
    await wrapper.get('select[aria-label="Saved job role"]').setValue("0");
    await flushPromises();
    await wrapper.get('select[aria-label="Benchmark framework"]').setValue("1");
    await wrapper
      .get('input[aria-label="Desired recorded depth · DELIVERY: Delivery"]')
      .setValue("3");
    await wrapper.get('select[aria-label="Saved job role"]').setValue("1");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
    expect(wrapper.getComponent(autocomplete).props("modelValue")).toBe(7);
    await press(wrapper, "Cancel");
    expect(
      wrapper.get('input[aria-label="Desired recorded depth · DELIVERY: Delivery"]').element
    ).toHaveProperty("value", "3");
    await wrapper.get('select[aria-label="Saved job role"]').setValue("1");
    await press(wrapper, "Discard edits and continue");
    expect(wrapper.getComponent(autocomplete).props("modelValue")).toBe(8);
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe("/api/admin/roles/8/analytics-benchmark");
    await wrapper.get('select[aria-label="Benchmark framework"]').setValue("1");
    const cancelled = router.push("/capability/reviews");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/admin/capability/benchmarks");
    await press(wrapper, "Cancel");
    await cancelled;
    expect(router.currentRoute.value.path).toBe("/admin/capability/benchmarks");
    const accepted = router.push("/capability/reviews");
    await flushPromises();
    await press(wrapper, "Discard edits and continue");
    await accepted;
    expect(router.currentRoute.value.path).toBe("/capability/reviews");
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
  it("blocks role changes, section/root unmount and browser unload until a write and its readback finish", async () => {
    let finishWrite!: (value: Response) => void;
    let finishReadback!: (value: Response) => void;
    let writeStarted = false;
    const { wrapper, router, fetchMock } = await mountBenchmarks({
      fetch: (url, init) => {
        if (init?.method === "PUT") {
          writeStarted = true;
          return new Promise<Response>((resolve) => {
            finishWrite = resolve;
          });
        }
        if (url.endsWith("/analytics-benchmark") && writeStarted)
          return new Promise<Response>((resolve) => {
            finishReadback = resolve;
          });
        return fetchData(url);
      },
    });
    await wrapper.get('select[aria-label="Saved job role"]').setValue("0");
    await flushPromises();
    await press(wrapper, "Save analytics benchmark");
    expect(wrapper.getComponent(autocomplete).props("disabled")).toBe(true);
    wrapper.getComponent(autocomplete).vm.$emit("update:modelValue", 8);
    await flushPromises();
    expect(wrapper.getComponent(autocomplete).props("modelValue")).toBe(7);
    await router.push("/capability/reviews");
    await router.push("/outside");
    expect(router.currentRoute.value.path).toBe("/admin/capability/benchmarks");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    finishWrite(response({ ...configuration, version: 7 }));
    await flushPromises();
    expect(wrapper.getComponent(autocomplete).props("disabled")).toBe(true);
    await router.push("/outside");
    expect(router.currentRoute.value.path).toBe("/admin/capability/benchmarks");
    finishReadback(response({ ...configuration, version: 7 }));
    await flushPromises();
    expect(wrapper.text()).toContain("Analytics version 7");
    expect(wrapper.getComponent(autocomplete).props("disabled")).toBe(false);
    await wrapper.get('select[aria-label="Saved job role"]').setValue("1");
    expect(wrapper.getComponent(autocomplete).props("modelValue")).toBe(8);
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/admin/roles/7/analytics-benchmark",
        method: "PUT",
        body: { frameworkVersionId: null, settings: [], version: 6 },
      },
    ]);
    await router.push("/outside");
    expect(router.currentRoute.value.path).toBe("/outside");
    const after = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
    wrapper.unmount();
  });
  it("clears the navigation dirty signal after saving the exact unchanged draft and reads back only the benchmark", async () => {
    let saved = false;
    const persisted: CapabilityBenchmarkConfiguration = {
      ...configuration,
      state: "configured",
      version: 7,
      framework: published,
      settings: [{ criterionId: 30, critical: null, desiredDepth: null }],
    };
    const { wrapper, router, fetchMock } = await mountBenchmarks({
      fetch: (url, init) => {
        if (init?.method === "PUT") {
          saved = true;
          return response(persisted);
        }
        if (saved && url.endsWith("/analytics-benchmark")) return response(persisted);
        return fetchData(url);
      },
    });
    await wrapper.get('select[aria-label="Saved job role"]').setValue("0");
    await flushPromises();
    await wrapper.get('select[aria-label="Benchmark framework"]').setValue("1");
    const dirtyUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);
    await press(wrapper, "Save analytics benchmark");
    expect(wrapper.text()).toContain("Analytics version 7");
    const cleanUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
    await router.push("/outside");
    expect(router.currentRoute.value.path).toBe("/outside");
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/admin/roles/7/analytics-benchmark",
        method: "PUT",
        body: {
          frameworkVersionId: 40,
          settings: [{ criterionId: 30, critical: null, desiredDepth: null }],
          version: 6,
        },
      },
    ]);
    expect(
      fetchMock.mock.calls.filter(([url]) => url.endsWith("/analytics-benchmark"))
    ).toHaveLength(3);
    wrapper.unmount();
  });
  it("keeps coded save errors and local edits through explicit version comparison and never writes a role prerequisite", async () => {
    const pinned: CapabilityBenchmarkConfiguration = {
      ...configuration,
      state: "configured",
      framework: published,
      settings: [{ criterionId: 30, critical: null, desiredDepth: 2 }],
    };
    let puts = 0,
      reads = 0;
    const { wrapper, router, fetchMock } = await mountBenchmarks({
      fetch: (url, init) => {
        if (init?.method === "PUT") {
          puts++;
          return puts === 1
            ? response({ error: "Benchmark changed elsewhere", code: "stale_version" }, 409)
            : response({ ...pinned, version: 8 });
        }
        if (url.endsWith("/analytics-benchmark")) {
          reads++;
          return response(
            reads === 1
              ? pinned
              : {
                  ...pinned,
                  version: puts === 2 ? 8 : 7,
                  settings: [{ criterionId: 30, critical: null, desiredDepth: puts === 2 ? 4 : 9 }],
                }
          );
        }
        return fetchData(url);
      },
    });
    await wrapper.get('select[aria-label="Saved job role"]').setValue("0");
    await flushPromises();
    await wrapper
      .get('input[aria-label="Desired recorded depth · DELIVERY: Delivery"]')
      .setValue("4");
    await press(wrapper, "Save analytics benchmark");
    expect(wrapper.text()).toContain("Benchmark changed elsewhere");
    const cancelled = router.push("/outside");
    await flushPromises();
    await press(wrapper, "Cancel");
    await cancelled;
    expect(wrapper.text()).toContain("Benchmark changed elsewhere");
    await press(wrapper, "Refresh and compare benchmark");
    expect(wrapper.text()).toContain("Latest analytics version 7");
    expect(
      wrapper.get('input[aria-label="Desired recorded depth · DELIVERY: Delivery"]').element
    ).toHaveProperty("value", "4");
    await press(wrapper, "Keep edits using refreshed version");
    await press(wrapper, "Save analytics benchmark");
    expect(writes(fetchMock)).toEqual(
      [6, 7].map((version) => ({
        url: "/api/admin/roles/7/analytics-benchmark",
        method: "PUT",
        body: {
          frameworkVersionId: 40,
          settings: [{ criterionId: 30, critical: null, desiredDepth: 4 }],
          version,
        },
      }))
    );
    expect(wrapper.text()).toContain("Analytics version 8");
    await router.push("/outside");
    expect(router.currentRoute.value.path).toBe("/outside");
    wrapper.unmount();
  });
  it("recovers role-list errors without a permanent refresh control", async () => {
    let failed = true;
    const { wrapper, router, fetchMock } = await mountBenchmarks({
      fetch: (url) =>
        url === "/api/admin"
          ? failed
            ? response({ error: "Roles temporarily unavailable" }, 503)
            : response({ ...adminData, roles: [] })
          : fetchData(url),
    });
    expect(wrapper.text()).toContain("Roles temporarily unavailable");
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/analytics-benchmark"))).toBe(false);
    failed = false;
    await router.push("/outside");
    await router.push("/admin/capability/benchmarks");
    await flushPromises();
    expect(wrapper.text()).not.toContain("Roles temporarily unavailable");
    expect(wrapper.getComponent(autocomplete).props("items")).toEqual([]);
    expect(wrapper.findAll("button").map((button) => button.text().trim())).not.toContain(
      "Refresh"
    );
    expect(wrapper.text()).not.toContain("Retry roles");
    wrapper.unmount();
  });
  it("rejects nonnumeric or unknown role IDs and confirms clearing a dirty selection", async () => {
    const { wrapper, fetchMock } = await mountBenchmarks();
    const selector = wrapper.getComponent(autocomplete);
    for (const invalid of ["7", "007", -1, 999]) selector.vm.$emit("update:modelValue", invalid);
    await flushPromises();
    expect(selector.props("modelValue")).toBe(null);
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/analytics-benchmark"))).toBe(false);
    selector.vm.$emit("update:modelValue", 7);
    await flushPromises();
    await wrapper.get('select[aria-label="Benchmark framework"]').setValue("1");
    selector.vm.$emit("update:modelValue", null);
    await flushPromises();
    expect(selector.props("modelValue")).toBe(7);
    await press(wrapper, "Discard edits and continue");
    expect(selector.props("modelValue")).toBe(null);
    expect(wrapper.text()).not.toContain("Capability analytics benchmark");
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
  it("discards only local benchmark edits before clean role navigation", async () => {
    const { wrapper, router, fetchMock } = await mountBenchmarks();
    await wrapper.get('select[aria-label="Saved job role"]').setValue("0");
    await flushPromises();
    await wrapper.get('select[aria-label="Benchmark framework"]').setValue("1");
    await press(wrapper, "Discard benchmark edits");
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
    await router.push("/outside");
    expect(router.currentRoute.value.path).toBe("/outside");
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
  it("registers an admin settings route and selects an existing role by numeric identity without role CRUD", async () => {
    const { wrapper, router, fetchMock } = await mountBenchmarks();
    expect(router.currentRoute.value.matched).toHaveLength(2);
    expect(router.currentRoute.value.meta.requiresPermission).toBe("manage:settings");
    expect(wrapper.text()).toContain("Benchmarks");
    const selector = wrapper.getComponent(autocomplete);
    expect(selector.props("itemValue")).toBe("id");
    expect(selector.props("filterKeys")).toEqual(["title"]);
    expect(selector.props("clearable")).toBe(true);
    expect(selector.props("noDataText")).toBe("No saved job roles found");
    expect(selector.props("items")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 7, label: expect.stringContaining("Delivery engineer") }),
        expect.objectContaining({ id: 8, label: expect.stringContaining("Systems engineer") }),
      ])
    );
    for (const item of selector.props("items")) {
      expect(item.label).toContain(`#${item.id}`);
      expect(item.label).toContain(item.disciplineName);
    }
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/capability/context",
      "/api/admin",
    ]);
    expect(wrapper.text()).not.toContain("Save role");
    expect(wrapper.text()).not.toContain("Add role");
    await wrapper.get('select[aria-label="Saved job role"]').setValue("1");
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe("/api/admin/roles/8/analytics-benchmark");
    expect(wrapper.text()).toContain("Capability analytics benchmark");
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
});
