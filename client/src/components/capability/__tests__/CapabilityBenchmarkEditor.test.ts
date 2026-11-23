import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import Benchmark from "@/components/capability/CapabilityBenchmarkEditor.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import {
  framework,
  mountPage,
  press,
  response,
  writes,
} from "@/pages/capability/__tests__/helpers";
const published = {
  id: 40,
  competencyId: 10,
  revision: 2,
  state: "published",
  snapshot: framework,
  version: 4,
  publishedAt: "2026-11-01",
};
const configuration = {
  roleId: 7,
  competencyId: 10,
  version: 6,
  state: "not_configured",
  framework: null,
  settings: [],
  availablePublished: [published],
};
const harness = defineComponent({
  components: { Benchmark },
  template: '<Benchmark :role-id="7" :requirement-unchanged="true" />',
});
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
describe("Existing role benchmark settings", () => {
  it("explicitly discards only benchmark edits without submitting a role write", async () => {
    const { wrapper, fetchMock } = await mountPage(harness, {
      sessionRole: "admin",
      fetch: () => response(configuration),
    });
    await wrapper.find('select[aria-label="Benchmark framework"]').setValue("1");
    await wrapper
      .find('input[aria-label="Desired recorded depth · DELIVERY: Delivery"]')
      .setValue("3");
    await press(wrapper, "Discard benchmark edits");
    expect(
      wrapper.find('input[aria-label="Desired recorded depth · DELIVERY: Delivery"]').exists()
    ).toBe(false);
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
  it("writes separately versioned explicit criticality and positive desired depth without changing RoleInput", async () => {
    const { wrapper, fetchMock } = await mountPage(harness, {
      sessionRole: "admin",
      fetch: () => response(configuration),
    });
    expect(wrapper.text()).toContain("Not configured");
    await wrapper.find('select[aria-label="Benchmark framework"]').setValue("1");
    expect(
      wrapper.find('input[aria-label="Desired recorded depth · DELIVERY: Delivery"]').element
    ).toHaveProperty("value", "");
    await wrapper
      .find('input[aria-label="Desired recorded depth · DELIVERY: Delivery"]')
      .setValue("0");
    await press(wrapper, "Save analytics benchmark");
    expect(writes(fetchMock)).toEqual([]);
    await wrapper.find('select[aria-label="Criticality · DELIVERY: Delivery"]').setValue("1");
    await wrapper
      .find('input[aria-label="Desired recorded depth · DELIVERY: Delivery"]')
      .setValue("3");
    await press(wrapper, "Save analytics benchmark");
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/admin/roles/7/analytics-benchmark",
        method: "PUT",
        body: {
          frameworkVersionId: 40,
          settings: [{ criterionId: 30, critical: true, desiredDepth: 3 }],
          version: 6,
        },
      },
    ]);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes("auth/me"))).toHaveLength(0);
    wrapper.unmount();
  });
  it("preserves edits on coded conflicts and explicitly unconfigures a retained retired pin", async () => {
    const configured = {
      ...configuration,
      state: "configured",
      framework: { ...published, state: "retired" },
      settings: [{ criterionId: 30, critical: null, desiredDepth: null }],
    };
    const { wrapper, fetchMock } = await mountPage(harness, {
      sessionRole: "admin",
      fetch: (_url, init) =>
        init?.method === "PUT"
          ? response({ error: "Benchmark changed", code: "stale_version" }, 409)
          : response(configured),
    });
    expect(wrapper.text()).toContain("Retired");
    await wrapper
      .find('input[aria-label="Desired recorded depth · DELIVERY: Delivery"]')
      .setValue("4");
    await press(wrapper, "Save analytics benchmark");
    expect(wrapper.text()).toContain("Benchmark changed");
    expect(
      wrapper.find('input[aria-label="Desired recorded depth · DELIVERY: Delivery"]').element
    ).toHaveProperty("value", "4");
    await press(wrapper, "Unconfigure benchmark");
    await press(wrapper, "Confirm unconfiguration");
    expect(writes(fetchMock).at(-1)).toEqual({
      url: "/api/admin/roles/7/analytics-benchmark",
      method: "PUT",
      body: { frameworkVersionId: null, settings: [], version: 6 },
    });
    wrapper.unmount();
  });
  it("does not grant benchmark discovery to a baseline discipline lead", async () => {
    const { wrapper, fetchMock } = await mountPage(harness);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain("settings");
    wrapper.unmount();
  });
});
