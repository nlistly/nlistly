import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { defaultMenuSettings } from "@nlistly/shared";
import MenuConfiguration from "@/pages/platform/MenuConfiguration.vue";
import { useMenuSettings } from "@/composables/platform/useMenuSettings";
const slot = { template: "<div><slot/></div>" };
const stubs = {
  PageHeader: true,
  VCard: slot,
  VCardText: slot,
  VCardActions: slot,
  VAlert: slot,
  VListItem: slot,
  VBtn: {
    props: ["disabled", "loading"],
    emits: ["click"],
    template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot/></button>',
  },
  VTextField: true,
  VSelect: true,
  VAutocomplete: true,
  VSwitch: true,
  ConfirmDialog: {
    name: "ConfirmDialog",
    props: ["modelValue", "loading", "error"],
    template:
      '<div v-if="modelValue" role="dialog">{{ error }}<button :disabled="loading" data-confirm @click="$emit(\'confirm\')">Confirm reset</button></div>',
  },
};
const page = () => mount(MenuConfiguration, { global: { stubs } });
const button = (wrapper: ReturnType<typeof page>, text: string) =>
  wrapper.findAll("button").find((item) => item.text() === text)!;
afterEach(() => {
  useMenuSettings().reset();
  vi.unstubAllGlobals();
});
it("recovers from a load failure only after fetching the current version and confirming a reset", async () => {
  const settings = { ...defaultMenuSettings(), version: 43 };
  const fetch = vi.fn(async (url: string) =>
    url === "/api/navigation"
      ? new Response("{}", { status: 500 })
      : new Response(JSON.stringify(url.endsWith("reset-context") ? { version: 42 } : settings))
  );
  vi.stubGlobal("fetch", fetch);
  const wrapper = page();
  await flushPromises();
  expect(wrapper.text()).toContain("Unable to load menu configuration");
  expect(wrapper.get('[data-test="save-menu"]').attributes("disabled")).toBeDefined();
  await button(wrapper, "Restore defaults").trigger("click");
  await flushPromises();
  expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
  expect(fetch.mock.calls.some(([url]) => url.endsWith("/reset"))).toBe(false);
  await wrapper.get("[data-confirm]").trigger("click");
  await flushPromises();
  expect(fetch).toHaveBeenLastCalledWith(
    "/api/admin/menu/reset",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ version: 42 }) })
  );
  expect(wrapper.text()).toContain("Menu saved");
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  expect(wrapper.get('[data-test="save-menu"]').attributes("disabled")).toBeUndefined();
  expect(useMenuSettings().settings.value).toEqual(settings);
});
it("does not reset when the current version is unavailable and keeps ordinary save disabled", async () => {
  const fetch = vi.fn(async () => new Response("{}", { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const wrapper = page();
  await flushPromises();
  await button(wrapper, "Restore defaults").trigger("click");
  await flushPromises();
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  expect(wrapper.get('[data-test="save-menu"]').attributes("disabled")).toBeDefined();
  expect(fetch.mock.calls).toHaveLength(2);
});
it("closes stale reset confirmation and never overwrites a newer menu after a version conflict", async () => {
  const fetch = vi.fn(async (url: string) =>
    url === "/api/navigation"
      ? new Response("{}", { status: 500 })
      : url.endsWith("reset-context")
        ? new Response(JSON.stringify({ version: 42 }))
        : new Response(JSON.stringify({ error: "Menu changed; start again" }), { status: 409 })
  );
  vi.stubGlobal("fetch", fetch);
  const wrapper = page();
  await flushPromises();
  await button(wrapper, "Restore defaults").trigger("click");
  await flushPromises();
  await wrapper.get("[data-confirm]").trigger("click");
  await flushPromises();
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  expect(wrapper.text()).toContain("Menu changed; start again");
  expect(wrapper.get('[data-test="save-menu"]').attributes("disabled")).toBeDefined();
});
