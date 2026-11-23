import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import { mount, flushPromises } from "@vue/test-utils";
import CapabilityReportSummary from "../CapabilityReportSummary.vue";
import { analyticalTeam, cohort } from "@/pages/capability/__tests__/analyticsFixtures";
import { stubs } from "@/pages/capability/__tests__/helpers";
import { readChartPalette } from "@/lib/recruitment/reportCharts";
import { composeCapabilityPng } from "@/lib/capability/capabilityPng";
import { buildAnalyticsInsights } from "@nlistly/shared";
import { readFileSync } from "node:fs";
import { parse } from "vue/compiler-sfc";
const palette = readChartPalette(() => "");
const chartExport = vi.fn(() => "data:image/png;base64,CHART");
const Chart = defineComponent({
  props: ["id", "empty", "option"],
  setup(_, { expose }) {
    expose({ exportPng: chartExport });
  },
  template: '<div data-chart :data-id="id" :data-empty="empty" />',
});
function summary(protectedData = false) {
  return mount(CapabilityReportSummary, {
    props: {
      team: analyticalTeam(protectedData),
      cohort: cohort(protectedData),
      criteria: cohort(protectedData).criteria,
      filterLabel: "Software · All criteria",
      palette,
    },
    global: { stubs: { ...stubs, ReportChart: Chart } },
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe("CapabilityReportSummary", () => {
  it("delegates the responsive summary layout to Vuetify and keeps only print CSS", () => {
    const { descriptor } = parse(
      readFileSync("src/components/capability/CapabilityReportSummary.vue", "utf8")
    );
    expect(descriptor.template?.content).toContain("<v-row");
    expect(descriptor.template?.content).toContain('lg="1/5"');
    expect(descriptor.styles).toHaveLength(1);
    expect(descriptor.styles[0]?.scoped).toBeFalsy();
    expect(descriptor.styles[0]?.content.trim()).toMatch(/^\/\*[\s\S]*?\*\/\s*@media print/);
    expect(descriptor.template?.content).toContain("d-print-none");
    expect(descriptor.styles[0]?.content).toMatch(/canvas\s*\{[^}]*max-width:\s*100%/);
    expect(descriptor.styles[0]?.content).toMatch(/canvas\s*\{[^}]*height:\s*auto/);
  });
  it("retains server priority order and labels unset configuration and small-cohort protection", async () => {
    const wrapper = summary(true);
    const selected = cohort(true);
    selected.criteria[0]!.critical = null;
    selected.criteria[0]!.desiredDepth = null;
    selected.criteria[0]!.metrics.depth = { state: "suppressed", reason: "small_cohort" };
    const other = {
      ...selected.criteria[0]!,
      criterionId: 31,
      code: "AAA",
      name: "Alphabetically first but server second",
    };
    selected.criteria.push(other);
    selected.insights = buildAnalyticsInsights(selected.criteria, {
      teamId: 7,
      roleId: 1,
      benchmarkRevision: 3,
    }).reverse();
    await wrapper.setProps({ cohort: selected, criteria: selected.criteria });
    expect(wrapper.text()).toContain("Criticality: Unset · Desired depth: Unset");
    expect(wrapper.text()).toContain("Hidden for small teams");
    expect(
      wrapper
        .findAll('[data-test="priority-insights"] li strong')
        .map((e) => e.text().split(": ")[0])
    ).toEqual(selected.insights.map((i) => i.code));
    expect(wrapper.text()).not.toContain("single expert");
    wrapper.unmount();
  });
  it("wraps exported captions at word boundaries while bounding unbroken labels", async () => {
    const rows: string[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      measureText: (s: string) => ({ width: s.length * 9 }),
      fillText: (s: string) => rows.push(s),
      fillRect: vi.fn(),
      scale: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,UNIT_TEST_ONLY"
    );
    await composeCapabilityPng(["qualification ".repeat(30)], [], palette);
    expect(
      rows
        .filter(Boolean)
        .flatMap((s) => s.trim().split(/\s+/))
        .every((word) => word === "qualification")
    ).toBe(true);
    rows.length = 0;
    await composeCapabilityPng(["x".repeat(1000)], [], palette);
    expect(rows.every((s) => s.length <= 124)).toBe(true);
  });
  it("exports the authorised disclosure with scope benchmark timestamp and caveats", async () => {
    const text: string[] = [];
    const fillText = vi.fn((value: string) => text.push(value));
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      measureText: (s: string) => ({ width: s.length * 8 }),
      fillText,
      drawImage,
      fillRect: vi.fn(),
      scale: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,SUMMARY"
    );
    class ExportImage {
      naturalWidth = 1200;
      naturalHeight = 300;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("Image", ExportImage);
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      downloads.push(this.download);
    });
    vi.stubGlobal("fetch", vi.fn());
    const wrapper = summary();
    await wrapper.get('[data-test="export-summary-png"]').trigger("click");
    await flushPromises();
    const caption = text.join(" ");
    for (const value of [
      "Product",
      "DEL: Delivery",
      "ENG-1",
      "2026-11-09",
      "Framework revision 2",
      "Analytics revision 3",
      "Software · All criteria",
      "Hidden for complementary protection",
      "Validation years: 2025, 2026",
      "Cohort learning planning",
      "Above benchmark: 5–9 employees",
      "not exact counts",
    ])
      expect(caption).toContain(value);
    expect(drawImage).toHaveBeenCalledTimes(2);
    expect(downloads).toEqual([
      expect.stringMatching(/^capability-team-7-role-1-.*2026-11-09.*\.png$/),
    ]);
    expect(fetch).not.toHaveBeenCalled();
    wrapper.unmount();
    text.length = 0;
    const protectedSummary = summary(true);
    await protectedSummary.get('[data-test="export-summary-png"]').trigger("click");
    await flushPromises();
    expect(text.join(" ")).toContain("Disclosure protected");
    expect(text.join(" ")).toContain("Hidden for complementary protection");
    expect(drawImage).toHaveBeenCalledTimes(2);
    protectedSummary.unmount();
  });
  it("prints only the scoped summary with expanded caveats and restores the page", async () => {
    const wrapper = summary();
    const print = vi.spyOn(window, "print").mockImplementation(() => {
      expect(document.body.classList.contains("capability-print")).toBe(true);
    });
    await wrapper.get('[data-test="print-summary"]').trigger("click");
    expect(print).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("afterprint"));
    expect(document.body.classList.contains("capability-print")).toBe(false);
    wrapper.unmount();
  });
  it("reports asynchronous image decoding failure without downloading an incomplete report", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      measureText: (s: string) => ({ width: s.length * 8 }),
    } as unknown as CanvasRenderingContext2D);
    class FailedImage {
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.());
      }
    }
    vi.stubGlobal("Image", FailedImage);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const wrapper = summary();
    await wrapper.get('[data-test="export-summary-png"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Chart image could not be decoded");
    expect(click).not.toHaveBeenCalled();
    expect(wrapper.get('[data-test="export-summary-png"]').attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });
  it("keeps export errors in the active summary without a fake download", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const wrapper = summary(true);
    await wrapper.get('[data-test="export-summary-png"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Unable to export summary");
    expect(click).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it("renders source quality and explainable permitted priorities before concise charts", () => {
    vi.stubGlobal("fetch", vi.fn());
    const wrapper = summary();
    expect(wrapper.text()).toContain(
      "Applicable person–criterion pairs: Hidden for complementary protection"
    );
    expect(wrapper.text()).toContain("Public role headcount: 40 employees");
    expect(wrapper.text()).toContain("Validation years: 2025, 2026");
    expect(wrapper.text()).toContain("Retired pinned framework retained");
    expect(wrapper.text()).toContain("Guaranteed recorded-depth shortfall");
    expect(wrapper.text()).toContain("Desired depth: 20");
    expect(wrapper.text()).toContain("Recorded depth: 10–14 employees");
    expect(wrapper.text()).toContain("Observed gaps: 5–9 employees");
    expect(wrapper.text()).toContain("Cohort learning planning");
    expect(wrapper.findAll("[data-chart]")).toHaveLength(2);
    const html = wrapper.html();
    expect(html.indexOf("data-quality")).toBeLessThan(html.indexOf("priority-insights"));
    expect(html.indexOf("priority-insights")).toBeLessThan(html.indexOf("data-chart"));
    expect(wrapper.findAll('a[href*="reviews"]')).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it("preserves protection and unset configuration instead of inventing depth or confidence", () => {
    const wrapper = summary(true);
    expect(wrapper.text()).toContain("Disclosure protected");
    expect(wrapper.text()).toContain("Hidden for complementary protection");
    expect(wrapper.text()).not.toContain("Guaranteed recorded-depth shortfall");
    expect(wrapper.findAll('[data-chart][data-empty="true"]')).toHaveLength(2);
    wrapper.unmount();
  });
});
