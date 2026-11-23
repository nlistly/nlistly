import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import Org from "../Org.vue";
import { person, syntheticOrg } from "@/lib/organisation/__tests__/orgFixtures";
import type { OrgDirectoryPerson, OrgDirectoryResponse } from "@nlistly/shared";

const SLOT = { template: '<div v-bind="$attrs"><slot /></div>' };
const STUBS = {
  "v-card": { template: '<section><slot name="title"/><slot name="append"/><slot/></section>' },
  "v-card-text": SLOT,
  "v-row": SLOT,
  "v-col": SLOT,
  "v-chip": SLOT,
  "v-btn": { template: '<button v-bind="$attrs"><slot /></button>' },
  "v-text-field": {
    props: ["modelValue"],
    template:
      '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  "v-data-table": {
    props: ["items"],
    template:
      '<table><slot name="item" v-for="item in items" :item="item" /><slot v-if="!items.length" name="no-data" /></table>',
  },
  "notice-message": SLOT,
  "loading-indicator": { template: '<div role="status">Loading directory</div>' },
};
function response(people: OrgDirectoryPerson[]): OrgDirectoryResponse {
  return {
    people,
    units: [{ id: 1, name: "SDG", parentId: null }],
    revision: 17,
    generatedAt: "2026-11-12T01:00:00Z",
  };
}
function success(people: OrgDirectoryPerson[]) {
  return { ok: true, json: async () => response(people) } as Response;
}
function page() {
  return mount(Org, { global: { stubs: STUBS } });
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsText(blob);
  });
}

describe("Org page scale and failure states", () => {
  it("progressively paints the 1200-person fixture, then explicitly expands all without a hidden depth cap", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(success(syntheticOrg())));
    const wrapper = page();
    await flushPromises();
    expect(wrapper.findAll("[data-person-id]").length).toBeLessThan(1200);
    expect(wrapper.get('[data-test="visible-count"]').text()).toContain("of 1200");
    await wrapper.get('[data-test="expand-scope"]').trigger("click");
    expect(wrapper.findAll("[data-person-id]")).toHaveLength(1200);
    expect(wrapper.find('[data-person-id="16"]').exists()).toBe(true);
    expect(wrapper.find('[data-person-id="7"]').text()).toContain("Inactive");
  });

  it("discloses empty and malformed directories rather than an incomplete successful chart, and aborts on unmount", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(success([]))
      .mockResolvedValueOnce(success([person(1, { lineManagerId: 1 })]));
    vi.stubGlobal("fetch", fetcher);
    const empty = page();
    await flushPromises();
    expect(empty.text()).toContain("No employees in the organisation directory");
    expect(empty.get('[data-test="export-expanded"]').attributes("disabled")).toBeDefined();
    empty.unmount();
    expect((fetcher.mock.calls[0]![1] as RequestInit).signal?.aborted).toBe(true);
    const invalid = page();
    await flushPromises();
    expect(invalid.text()).toContain("Could not load organisation directory");
    expect(invalid.find("[data-person-id]").exists()).toBe(false);
  });

  it("shows a download error, removes the anchor and revokes its URL even when the browser refuses the click", async () => {
    const NativeURL = URL;
    const revokeObjectURL = vi.fn();
    vi.stubGlobal(
      "URL",
      Object.assign(class extends NativeURL {}, {
        createObjectURL: () => "blob:failed",
        revokeObjectURL,
      })
    );
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
      throw new Error("Browser blocked download");
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(success([person(1)])));
    const wrapper = page();
    await flushPromises();
    await wrapper.get('[data-test="export-expanded"]').trigger("click");
    expect(wrapper.text()).toContain("Could not export SVG");
    expect(document.querySelector("a[download]")).toBeNull();
    wrapper.unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:failed");
  });
});

describe("Org page SVG downloads", () => {
  it("downloads native expanded/full-selected SVG from the loaded snapshot without changing the view, cleaning anchors and URLs", async () => {
    const NativeURL = URL;
    const createObjectURL = vi
      .fn()
      .mockReturnValueOnce("blob:expanded")
      .mockReturnValueOnce("blob:full");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal(
      "URL",
      Object.assign(class extends NativeURL {}, { createObjectURL, revokeObjectURL })
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        success([
          person(1),
          person(2, { lineManagerId: 1, teamId: 5, teamName: "R&D" }),
          person(3, { lineManagerId: 2 }),
        ])
      );
    vi.stubGlobal("fetch", fetcher);
    const wrapper = page();
    await flushPromises();
    await wrapper.get('[data-person-id="2"]').trigger("click");
    const before = wrapper.get('[data-test="org-chart"]').attributes("viewBox");
    await wrapper.get('[data-test="export-expanded"]').trigger("click");
    await wrapper.get('[data-test="export-full"]').trigger("click");
    const expanded = new DOMParser().parseFromString(
      await blobText(createObjectURL.mock.calls[0]![0] as Blob),
      "image/svg+xml"
    );
    const full = new DOMParser().parseFromString(
      await blobText(createObjectURL.mock.calls[1]![0] as Blob),
      "image/svg+xml"
    );
    expect(
      [...expanded.querySelectorAll("[data-person-id]")].map((n) =>
        n.getAttribute("data-person-id")
      )
    ).toEqual(["1", "2"]);
    expect(
      [...full.querySelectorAll("[data-person-id]")].map((n) => n.getAttribute("data-person-id"))
    ).toEqual(["2", "3"]);
    expect(full.documentElement.textContent).toContain("Revision 17");
    expect(full.querySelector("foreignObject, script, image")).toBeNull();
    expect(wrapper.get('[data-test="org-chart"]').attributes("viewBox")).toBe(before);
    expect(wrapper.get('[data-person-id="2"]').attributes("aria-pressed")).toBe("true");
    expect(click).toHaveBeenCalledTimes(2);
    expect(document.querySelector("a[download]")).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(revokeObjectURL.mock.calls).toEqual([["blob:expanded"], ["blob:full"]]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("Org page viewport and keyboard", () => {
  it("pans and zooms without changing the expansion or leaking selection, including keyboard deep navigation", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          success([person(1), person(2, { lineManagerId: 1 }), person(3, { lineManagerId: 2 })])
        )
    );
    const wrapper = page();
    await flushPromises();
    const chart = wrapper.get('[data-test="org-chart"]');
    const before = chart.attributes("viewBox");
    await wrapper.get('[data-test="zoom-in"]').trigger("click");
    expect(chart.attributes("viewBox")).not.toBe(before);
    const zoomed = chart.attributes("viewBox");
    await chart.trigger("keydown", { key: "ArrowRight" });
    expect(chart.attributes("viewBox")).not.toBe(zoomed);
    const panned = chart.attributes("viewBox");
    await chart.trigger("pointerdown", { clientX: 100, clientY: 100, button: 0, pointerId: 1 });
    await chart.trigger("pointermove", { clientX: 170, clientY: 130, pointerId: 1 });
    await chart.trigger("pointerup", { pointerId: 1 });
    expect(chart.attributes("viewBox")).not.toBe(panned);
    await wrapper.get('[data-person-id="2"]').trigger("keydown", { key: "Enter" });
    expect(wrapper.get('[data-person-id="2"]').attributes("aria-pressed")).toBe("true");
    expect(wrapper.get('[data-person-id="2"]').attributes("aria-expanded")).toBe("false");
    await wrapper.get('[data-person-id="2"]').trigger("keydown", { key: "ArrowRight" });
    expect(wrapper.get('[data-person-id="2"]').attributes("aria-expanded")).toBe("true");
    expect(wrapper.find('[data-person-id="3"]').exists()).toBe(true);
    await wrapper.get('[data-test="fit-chart"]').trigger("click");
    expect(wrapper.findAll("[data-person-id]")).toHaveLength(3);
  });
});

describe("Org page discovery and branch controls", () => {
  it("searches the whole directory, exposes the path, focuses and toggles any deep manager, then resets scope", async () => {
    const rows = Array.from({ length: 14 }, (_, i) =>
      person(i + 1, { lineManagerId: i || null, disabled: i === 6 })
    );
    rows[10] = person(11, {
      lineManagerId: 10,
      firstName: "Zoë",
      lastName: "李",
      title: "R&D Engineer",
      teamId: 8,
      teamName: "Platform",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        success(
          rows.map((p) => ({
            ...p,
            email: "PRIVATE",
            securityRole: "admin",
            awards: ["SECRET"],
          }))
        )
      )
    );
    const wrapper = page();
    await flushPromises();
    expect(wrapper.find('[data-person-id="11"]').exists()).toBe(false);
    await wrapper.get('[data-test="org-search"]').setValue("platform");
    expect(wrapper.get('[data-test="search-count"]').text()).toContain("Showing 1 of 14");
    await wrapper.get('[data-test="show-person-11"]').trigger("click");
    expect(wrapper.find('[data-person-id="11"]').exists()).toBe(true);
    expect(wrapper.get('[aria-label="Reporting path"]').findAll("button")).toHaveLength(11);
    expect(wrapper.find('[data-person-id="7"]').text()).toContain("Inactive");
    await wrapper.get('[data-test="focus-branch"]').trigger("click");
    expect(wrapper.findAll("[data-person-id]").map((n) => n.attributes("data-person-id"))).toEqual([
      "11",
      "12",
      "13",
      "14",
    ]);
    await wrapper.get('[data-test="toggle-selected"]').trigger("click");
    expect(wrapper.findAll("[data-person-id]")).toHaveLength(1);
    await wrapper.get('[data-test="toggle-selected"]').trigger("click");
    expect(wrapper.findAll("[data-person-id]")).toHaveLength(4);
    await wrapper.get('[data-test="reset-scope"]').trigger("click");
    expect(wrapper.findAll("[data-person-id]").map((n) => n.attributes("data-person-id"))).toEqual([
      "1",
      "2",
    ]);
    expect(wrapper.text()).not.toMatch(/PRIVATE|SECRET|admin|Refresh/);
    expect(wrapper.get('[data-test="org-search"]').element).toHaveProperty("value", "");
  });
});

describe("Org page directory boundary", () => {
  it("loads only the basic directory, shows loading and error-only retry, then recovers without a permanent refresh", async () => {
    let resolve!: (value: Response) => void;
    const fetcher = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((r) => {
            resolve = r;
          })
      )
      .mockResolvedValueOnce(success([person(1)]));
    vi.stubGlobal("fetch", fetcher);
    const wrapper = page();
    expect(wrapper.text()).toContain("Loading directory");
    resolve({ ok: false, status: 403 } as Response);
    await flushPromises();
    expect(wrapper.text()).toContain("Could not load organisation directory");
    await wrapper.get('[data-test="retry"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-person-id="1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="retry"]').exists()).toBe(false);
    expect(wrapper.text()).not.toMatch(/Refresh/);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.every(([url]) => url === "/api/org")).toBe(true);
  });
});
