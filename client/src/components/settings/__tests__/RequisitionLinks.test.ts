import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import RequisitionIdentifier from "@/components/recruitment/RequisitionIdentifier.vue";
import RequisitionLinkSettings from "@/components/settings/RequisitionLinkSettings.vue";

const slot = { template: "<div><slot/></div>" };
const stubs = {
  "v-card": { template: '<section><slot name="title"/><slot/><slot name="actions"/></section>' },
  "v-card-text": slot,
  "v-card-actions": slot,
  "v-row": slot,
  "v-col": slot,
  "v-spacer": true,
  "notice-message": slot,
  "loading-indicator": true,
  "v-form": { template: "<form><slot/></form>" },
  "v-btn": { template: '<button v-bind="$attrs"><slot/></button>' },
  "v-text-field": {
    props: ["modelValue", "label"],
    template:
      '<input :aria-label="label" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"/>',
  },
};
afterEach(() => vi.unstubAllGlobals());

describe("requisition identifier links", () => {
  it("opens the encoded identifier in a separate tab with opener and referrer isolation", () => {
    const wrapper = mount(RequisitionIdentifier, {
      props: { kind: "req", identifier: "001/02", template: "https://req.example.test/{#REQ}" },
    });
    const link = wrapper.get("a");
    expect(link.text()).toBe("001/02");
    expect(link.attributes()).toMatchObject({
      href: "https://req.example.test/001%2F02",
      target: "_blank",
      rel: "noopener noreferrer",
    });
  });
  it.each([null, "javascript:{#RAR}"])(
    "renders plain text when template %s is absent or unsafe",
    (template) => {
      const wrapper = mount(RequisitionIdentifier, {
        props: { kind: "rar", identifier: "RAR-003", template },
      });
      expect(wrapper.find("a").exists()).toBe(false);
      expect(wrapper.text()).toBe("RAR-003");
    }
  );
  it.each([".", ".."])(
    "renders dot identifier %s unchanged without a misleading path link",
    (identifier) => {
      const wrapper = mount(RequisitionIdentifier, {
        props: { kind: "rar", identifier, template: "https://rar.example.test/items/{#RAR}" },
      });
      expect(wrapper.find("a").exists()).toBe(false);
      expect(wrapper.text()).toBe(identifier);
    }
  );
});

describe("requisition link settings form", () => {
  async function page(failSave = false) {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? {
            ok: !failSave,
            json: async () =>
              failSave
                ? { error: "Settings changed. Reload before saving." }
                : { ...JSON.parse(init.body as string), version: 8 },
          }
        : { ok: true, json: async () => ({ rar: null, req: null, version: 7 }) }
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = mount(RequisitionLinkSettings, { global: { stubs } });
    await flushPromises();
    return { wrapper, fetch };
  }
  it("saves the two literal formats through the administrator endpoint", async () => {
    const { wrapper, fetch } = await page();
    expect(wrapper.text()).toContain("General settings");
    await wrapper
      .get('[aria-label="RAR link template"]')
      .setValue("https://rar.example.test/{#RAR}");
    await wrapper
      .get('[aria-label="REQ link template"]')
      .setValue("https://req.example.test/?id={#REQ}");
    expect(wrapper.get('[aria-label="RAR link template"]').attributes("hint")).toContain("{#RAR}");
    expect(wrapper.get('[aria-label="REQ link template"]').attributes("hint")).toContain("{#REQ}");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(fetch).toHaveBeenCalledWith(
      "/api/admin/requisition-links",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({
          rar: "https://rar.example.test/{#RAR}",
          req: "https://req.example.test/?id={#REQ}",
          version: 7,
        }),
      })
    );
    expect(wrapper.text()).toContain("Link templates saved");
  });
  it("rejects unsafe formats before making a write request", async () => {
    const { wrapper, fetch } = await page();
    await wrapper.get('[aria-label="RAR link template"]').setValue("javascript:{#RAR}");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("retains the entered format and exposes a save failure beside the form", async () => {
    const { wrapper } = await page(true);
    await wrapper
      .get('[aria-label="RAR link template"]')
      .setValue("https://rar.example.test/{#RAR}");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("Settings changed");
    expect(
      (wrapper.get('[aria-label="RAR link template"]').element as HTMLInputElement).value
    ).toBe("https://rar.example.test/{#RAR}");
  });
});
