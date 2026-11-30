import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import Org from "../Org.vue";
import { person, syntheticOrg } from "@/lib/organisation/__tests__/orgFixtures";
import type { OrgDirectoryPerson, OrgDirectoryResponse } from "@nlistly/shared";

const SLOT = { template: '<div v-bind="$attrs"><slot /></div>' };
const STUBS = {
  "v-card": { template: '<section><slot name="title"/><slot name="append"/><slot/></section>' },
  "v-card-text": SLOT,

  "v-menu": {
    name: "VMenuStub",
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template: `<div><slot name="activator" :props="{ onClick: () => $emit('update:modelValue', !modelValue) }"/><slot/></div>`,
  },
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
  it("unfolds results and their native shadow envelope while respecting reduced motion", () => {
    const source = readFileSync("src/pages/organisation/Org.vue", "utf8");
    expect(source.length).toBeGreaterThan(0);
    expect(source).toContain('<Transition name="org-results">');
    for (const selector of ["enter-active", "leave-active"]) {
      const rule = source.match(
        new RegExp(`[.]org-search-results[.]org-results-${selector}\\s*[{]([^}]+)[}]`)
      )?.[1];
      expect(rule).toBeDefined();
      expect(rule).toMatch(/opacity/);
      expect(rule).toMatch(/transform/);
      expect(rule).toMatch(/clip-path/);
    }
    expect(source).toMatch(/translateY\([^)]*\) scale\(/);
    expect(source).toMatch(/clip-path:\s*inset\(-\d+px -\d+px calc\(100% \+ \d+px\) -\d+px\)/);
    expect(source).toMatch(/clip-path:\s*inset\(-\d+px\)/);
    expect(source).toMatch(/clip-path:\s*none/);
    expect(source).toMatch(/prefers-reduced-motion:\s*reduce/);
    expect(source).toMatch(/transition:\s*none/);
  });

  it.each([
    [390, 156],
    [1600, 6],
  ])("positions help independently at viewport width %i", async (width, expectedBottom) => {
    vi.spyOn(SVGSVGElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 64, width, 780)
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement
    ) {
      if (this.dataset.test === "org-branch-controls")
        return new DOMRect(12, 700, Math.min(620, width - 100), 132);
      if (this.dataset.test === "org-zoom-controls") return new DOMRect(width - 68, 712, 56, 120);
      if (this.id === "org-chart-help") return new DOMRect(width / 2 - 133, 822, 266, 16);
      return new DOMRect();
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(success([person(1)])));
    const wrapper = page();
    await flushPromises();
    expect(wrapper.get('[data-test="org-stage"]').attributes("style")).toContain(
      `--org-help-bottom: ${expectedBottom}px`
    );
  });

  it("keeps both bottom corner controls at their original 12px edge spacing", () => {
    const source = readFileSync("src/pages/organisation/Org.vue", "utf8");
    expect(source.length).toBeGreaterThan(0);
    for (const selector of [/\.org-branch-panel\s*\{([^}]*)\}/, /\.org-zoom-panel\s*\{([^}]*)\}/]) {
      const rule = source.match(selector)?.[1];
      expect(rule).toBeDefined();
      expect(rule).toMatch(/bottom:\s*12px/);
    }
  });

  it("keeps help directly over the bottom of the chart without the Enter instruction", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(success([person(1)])));
    const wrapper = page();
    await flushPromises();
    const help = wrapper.get("#org-chart-help");
    expect(help.element.parentElement).toBe(wrapper.get('[data-test="org-stage"]').element);
    expect(help.text()).not.toMatch(/enter/i);
    expect(help.text()).toContain("Drag to pan");
    expect(wrapper.get('[data-test="org-branch-controls"]').find("#org-chart-help").exists()).toBe(
      false
    );
  });

  it("floats four independent control panels over the same chart without intercepting chart navigation", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(success([person(1)])));
    const wrapper = page();
    await flushPromises();
    const stage = wrapper.get('[data-test="org-stage"]');
    const chart = wrapper.get('[data-test="org-chart"]');
    expect(chart.element.parentElement).toBe(stage.element);
    for (const corner of ["search", "export", "branch", "zoom"]) {
      const controls = wrapper.get(`[data-test="org-${corner}-controls"]`);
      expect(controls.element.parentElement).toBe(stage.element);
      const before = chart.attributes("viewBox");
      await controls.trigger("keydown", { key: "ArrowRight" });
      await controls.trigger("pointerdown", { clientX: 50, clientY: 50, button: 0, pointerId: 2 });
      await controls.trigger("pointermove", { clientX: 100, clientY: 100, pointerId: 2 });
      expect(chart.attributes("viewBox")).toBe(before);
    }
    await chart.trigger("keydown", { key: "ArrowRight" });
    await wrapper.get('[data-test="org-search"]').setValue("Person");
    expect(
      wrapper.get('[data-test="org-search-controls"]').find('[data-test="search-count"]').exists()
    ).toBe(true);
    expect(chart.element.parentElement).toBe(stage.element);
  });

  it("measures the actual chart font and rewraps after fonts finish loading", async () => {
    let advance = 6;
    const context = {
      font: "",
      measureText: vi.fn((text: string) => ({ width: text.length * advance })),
    };
    vi.stubGlobal("CanvasRenderingContext2D", class {});
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      context as unknown as CanvasRenderingContext2D
    );
    const fonts = Object.assign(new EventTarget(), { ready: Promise.resolve() });
    const original = Object.getOwnPropertyDescriptor(document, "fonts");
    Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(success([person(1, { title: "Senior Software Team Leader" })]))
      );
      const wrapper = page();
      await flushPromises();
      const details = () =>
        wrapper.findAll('[data-person-id="1"] text.detail').map((e) => e.text());
      expect(details()).toContain("Senior Software Team Leader");
      expect(context.measureText).toHaveBeenCalledWith("Senior Software Team Leader");
      advance = 12;
      fonts.dispatchEvent(new Event("loadingdone"));
      await flushPromises();
      expect(details()).not.toContain("Senior Software Team Leader");
      wrapper.unmount();
    } finally {
      if (original) Object.defineProperty(document, "fonts", original);
      else Reflect.deleteProperty(document, "fonts");
    }
  });

  it("uses the rendered chart width and height for fitting and zooming after resize", async () => {
    let measure: (() => void) | undefined;
    let frame: FrameRequestCallback | undefined;
    const requestFrame = vi.fn((callback: FrameRequestCallback) => {
      frame = callback;
      return 1;
    });
    vi.stubGlobal("requestAnimationFrame", requestFrame);
    const cancelFrame = vi.fn();
    vi.stubGlobal("cancelAnimationFrame", cancelFrame);
    let width = 1280;
    let height = 740;
    vi.spyOn(SVGSVGElement.prototype, "getBoundingClientRect").mockImplementation(
      () => ({ width, height, top: 320, left: 0 }) as DOMRect
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          measure = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(success([person(1)])));
    const wrapper = page();
    await flushPromises();
    const box = () =>
      wrapper.get('[data-test="org-chart"]').attributes("viewBox")!.split(" ").map(Number);
    expect(box().slice(2)).toEqual([1280, 740]);
    width = 900;
    height = 620;
    measure!();
    measure!();
    await flushPromises();
    expect(box().slice(2)).toEqual([1280, 740]);
    expect(requestFrame).toHaveBeenCalledTimes(1);
    frame!(0);
    await flushPromises();
    await wrapper.get('[data-test="fit-chart"]').trigger("click");
    expect(box().slice(2)).toEqual([900, 620]);
    await wrapper.get('[data-test="zoom-in"]').trigger("click");
    expect(box().slice(2)).toEqual([900 / 1.25, 620 / 1.25]);
    measure!();
    wrapper.unmount();
    expect(cancelFrame).toHaveBeenCalledWith(1);
  });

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
  it.each(["aria-controls", "aria-owns"])(
    "keeps results open for active pagination menus linked by %s, but not unrelated overlays",
    async (ownershipAttribute) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(success([person(1)])));
      const wrapper = mount(Org, { attachTo: document.body, global: { stubs: STUBS } });
      const menu = document.createElement("div");
      menu.id = "org-page-size-menu";
      const option = document.createElement("button");
      option.textContent = "10";
      menu.append(option);
      const unrelated = document.createElement("button");
      unrelated.setAttribute("role", "option");
      document.body.append(menu, unrelated);
      try {
        await flushPromises();
        await wrapper.get('[data-test="org-search"]').setValue("Person");
        const control = document.createElement("input");
        control.setAttribute("role", "combobox");
        control.setAttribute("aria-expanded", "true");
        control.setAttribute(ownershipAttribute, menu.id);
        wrapper.get('[data-test="org-search-results"]').element.append(control);
        option.click();
        await flushPromises();
        expect(wrapper.find('[data-test="org-search-results"]').exists()).toBe(true);
        unrelated.click();
        await flushPromises();
        expect(wrapper.find('[data-test="org-search-results"]').exists()).toBe(false);
      } finally {
        wrapper.unmount();
        menu.remove();
        unrelated.remove();
      }
    }
  );

  it("dismisses the export menu on a chart click even when pan handling prevents native mouse-down", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(success([person(1)])));
    const wrapper = mount(Org, { attachTo: document.body, global: { stubs: STUBS } });
    try {
      await flushPromises();
      await wrapper.get('[data-test="export-menu"]').trigger("click");
      const menu = wrapper.getComponent({ name: "VMenuStub" });
      expect(menu.props("modelValue")).toBe(true);
      await wrapper.get('[data-test="org-chart"]').trigger("click");
      expect(menu.props("modelValue")).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });

  it("dismisses search results on outside clicks or Escape without losing the query, and reopens on focus", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(success([person(1)])));
    const wrapper = mount(Org, { attachTo: document.body, global: { stubs: STUBS } });
    try {
      await flushPromises();
      const input = wrapper.get('[data-test="org-search"]');
      await input.setValue("Person");
      expect(wrapper.find('[data-test="org-search-results"]').exists()).toBe(true);
      await input.trigger("click");
      expect(wrapper.find('[data-test="org-search-results"]').exists()).toBe(true);
      document.body.click();
      await flushPromises();
      expect(wrapper.find('[data-test="org-search-results"]').exists()).toBe(false);
      expect(input.element).toHaveProperty("value", "Person");
      await input.trigger("focus");
      expect(wrapper.find('[data-test="org-search-results"]').exists()).toBe(true);
      await input.trigger("keydown", { key: "Escape" });
      expect(wrapper.find('[data-test="org-search-results"]').exists()).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });

  it("toggles a manager's reports directly by pointer and keyboard without changing selection, zoom or other managers", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        success([
          person(1),
          person(2, { lineManagerId: 1 }),
          person(3, { lineManagerId: 2 }),
          person(4, { lineManagerId: 1 }),
          person(5, { lineManagerId: 4 }),
        ])
      );
    vi.stubGlobal("fetch", fetcher);
    const wrapper = page();
    await flushPromises();
    const button = () => wrapper.get('[data-report-toggle="2"]');
    expect(button().attributes("role")).toBe("button");
    expect(button().attributes("tabindex")).toBe("0");
    expect(button().attributes("aria-expanded")).toBe("false");
    const dimensions = () =>
      wrapper.get('[data-test="org-chart"]').attributes("viewBox")!.split(" ").slice(2);
    await wrapper.get('[data-test="zoom-in"]').trigger("click");
    const before = dimensions();
    await button().trigger("click");
    expect(button().attributes("aria-expanded")).toBe("true");
    expect(wrapper.find('[data-person-id="3"]').exists()).toBe(true);
    expect(wrapper.find('[data-person-id="5"]').exists()).toBe(false);
    expect(wrapper.get('[data-person-id="2"]').attributes("aria-pressed")).toBe("false");
    expect(dimensions()).toEqual(before);
    await button().trigger("keydown", { key: "Enter" });
    expect(wrapper.find('[data-person-id="3"]').exists()).toBe(false);
    await button().trigger("keydown", { key: " " });
    expect(wrapper.find('[data-person-id="3"]').exists()).toBe(true);
    await button().trigger("click");
    expect(wrapper.find('[data-person-id="3"]').exists()).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps compact search and the current branch controls without removed page or card headings", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(success([person(1)])));
    const wrapper = page();
    await flushPromises();
    expect(wrapper.findComponent({ name: "PageHeader" }).exists()).toBe(false);
    expect(wrapper.find("h1, h2").exists()).toBe(false);
    expect(
      wrapper.get('[data-test="org-search-controls"]').find('[data-test="org-search"]').exists()
    ).toBe(true);
    expect(
      wrapper
        .get('[data-test="org-branch-controls"] .org-tools')
        .findAll("button")
        .map((button) => button.attributes("data-test"))
    ).toEqual(["reset-scope", "focus-branch", "expand-scope"]);
  });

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
  it("fails closed on a directory read error and recovers by leaving and re-entering the route", async () => {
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
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/org", component: Org },
        { path: "/elsewhere", component: { template: "<div>Other page</div>" } },
      ],
    });
    await router.push("/org");
    await router.isReady();
    const wrapper = mount(RouterView, { global: { plugins: [router], stubs: STUBS } });
    expect(wrapper.text()).toContain("Loading directory");
    resolve({ ok: false, status: 403 } as Response);
    await flushPromises();
    expect(wrapper.text()).toContain("Could not load organisation directory");
    expect(wrapper.find("[data-person-id]").exists()).toBe(false);
    expect(wrapper.find('[data-test="retry"]').exists()).toBe(false);
    await router.push("/elsewhere");
    await flushPromises();
    expect(wrapper.findComponent(Org).exists()).toBe(false);
    expect((fetcher.mock.calls[0]![1] as RequestInit).signal?.aborted).toBe(true);
    await router.push("/org");
    await flushPromises();
    expect(wrapper.find('[data-person-id="1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="retry"]').exists()).toBe(false);
    expect(wrapper.text()).not.toMatch(/Refresh/);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.every(([url]) => url === "/api/org")).toBe(true);
    wrapper.unmount();
  });
});
