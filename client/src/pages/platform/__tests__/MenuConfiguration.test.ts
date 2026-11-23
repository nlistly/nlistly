import { describe, it, expect, vi, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { defaultMenuSettings } from "@nlistly/shared";
import MenuConfiguration from "@/pages/platform/MenuConfiguration.vue";
const slot = { template: "<div><slot /></div>" };
const stubs = Object.fromEntries(
  [
    "v-card",
    "v-card-text",
    "v-card-actions",
    "v-alert",
    "v-row",
    "v-col",
    "v-list",
    "v-list-item",
    "v-icon",
  ].map((n) => [n, slot])
);
stubs.ConfirmDialog = { template: "<div/>" };
describe("menu configuration editor", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("loads all destinations, reorders, groups, disables and saves a versioned layout", async () => {
    const initial = defaultMenuSettings();
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => ({
      ok: true,
      json: async () => (init ? { ...JSON.parse(String(init.body)), version: 2 } : initial),
    }));
    vi.stubGlobal("fetch", fetcher);
    const wrapper = mount(MenuConfiguration, {
      global: {
        stubs: {
          ...stubs,
          PageHeader: slot,
          "v-btn": { template: "<button><slot /></button>" },
          "v-text-field": {
            props: ["modelValue"],
            template:
              '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
          },
          "v-select": true,
          "v-switch": true,
          "v-autocomplete": true,
        },
      },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("Recruitment");
    await wrapper.get('[aria-label="Move Home down"]').trigger("click");
    await wrapper.get('[data-test="new-group-name"]').setValue("Operations");
    await wrapper.get('[data-test="add-group"]').trigger("click");
    const select = wrapper
      .findAllComponents({ name: "v-select" })
      .find((c) => c.attributes("aria-label") === "Group for Home");
    expect(select).toBeDefined();
    const group = wrapper
      .findAll("[data-node]")
      .find((n) => n.find('input[aria-label="Name for Operations"]').exists());
    expect(group).toBeDefined();
    const groupId = group!.attributes("data-node");
    const iconPicker = wrapper
      .findAllComponents({ name: "v-autocomplete" })
      .find((c) => c.attributes("aria-label") === "Icon for Operations");
    expect(iconPicker).toBeDefined();
    iconPicker!.vm.$emit("update:modelValue", "mdi-star-outline");
    const expansion = wrapper
      .findAllComponents({ name: "v-switch" })
      .find((c) => c.attributes("aria-label") === "Expand Operations by default");
    expect(expansion).toBeDefined();
    expansion!.vm.$emit("update:modelValue", true);
    select!.vm.$emit("update:modelValue", groupId);
    await flushPromises();
    await wrapper
      .findAllComponents({ name: "v-switch" })
      .find((c) => c.attributes("aria-label") === "Show Home")!
      .vm.$emit("update:modelValue", false);
    await wrapper.get('[data-test="save-menu"]').trigger("click");
    await flushPromises();
    const call = fetcher.mock.calls.find(([, init]) => init?.method === "PUT")!;
    const saved = JSON.parse(String(call[1]!.body));
    expect(saved.nodes.find((n: { id: string }) => n.id === "home").enabled).toBe(false);
    expect(saved.nodes.find((n: { id: string }) => n.id === "home").parentId).toBe(groupId);
    expect(saved.nodes.some((n: { title?: string }) => n.title === "Operations")).toBe(true);
    expect(saved.nodes.find((n: { id: string }) => n.id === groupId)).toMatchObject({
      icon: "mdi-star-outline",
      expanded: true,
    });
    expect(saved.nodes[0].id).toBe("recruitment");
    expect(saved.version).toBe(1);
    expect(wrapper.text()).toContain("Menu saved");
    wrapper
      .findAllComponents({ name: "v-switch" })
      .find((c) => c.attributes("aria-label") === "Show Home")!
      .vm.$emit("update:modelValue", true);
    await flushPromises();
    expect(wrapper.text()).not.toContain("Menu saved");
  });
  it("prevents saving defaults when the current menu could not be loaded", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false }))
    );
    const wrapper = mount(MenuConfiguration, {
      global: {
        stubs: {
          ...stubs,
          PageHeader: slot,
          "v-btn": { template: "<button><slot /></button>" },
          "v-text-field": true,
          "v-select": true,
          "v-switch": true,
          "v-autocomplete": true,
        },
      },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("Unable to load menu configuration");
    expect(wrapper.get('[data-test="save-menu"]').attributes("disabled")).toBeDefined();
  });
});
