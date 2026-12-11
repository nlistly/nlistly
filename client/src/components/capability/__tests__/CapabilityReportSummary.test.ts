import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import CapabilityReportSummary from "../CapabilityReportSummary.vue";
import { copy, stubs, teamSnapshot } from "@/pages/capability/__tests__/helpers";
import { composeCapabilityPng } from "@/lib/capability/capabilityPng";

const palette = { text: "#000", surface: "#fff" };
function summary() {
  const team = copy(teamSnapshot);
  team.workflow.actions.acceptedTotal = { state: "band", lower: 10, upper: 14, unit: "actions" };
  team.workflow.reviews.total = { state: "suppressed", reason: "complementary" };
  return mount(CapabilityReportSummary, { props: { team }, global: { stubs } });
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe("CapabilityReportSummary", () => {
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
    await composeCapabilityPng(["qualification ".repeat(30)], palette);
    expect(
      rows
        .filter(Boolean)
        .flatMap((s) => s.trim().split(/\s+/))
        .every((word) => word === "qualification")
    ).toBe(true);
    rows.length = 0;
    await composeCapabilityPng(["x".repeat(1000)], palette);
    expect(rows.every((s) => s.length <= 124)).toBe(true);
  });

  it("exports the displayed whole-team coverage and protected activity without individual data", async () => {
    const rows: string[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      measureText: (s: string) => ({ width: s.length * 8 }),
      fillText: (s: string) => rows.push(s),
      fillRect: vi.fn(),
      scale: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,REPORT"
    );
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
    const caption = rows.join(" ");
    for (const value of [
      "Product · Team 7",
      teamSnapshot.asAt,
      "Active employees: 8",
      "Exact required qualification recognised: 4",
      "Total: Hidden for complementary protection",
      "Draft: Hidden for small cells",
      "Accepted actions: 10–14 actions",
      "Counts are shown in bands",
    ])
      expect(caption).toContain(value);
    expect(caption).not.toMatch(/Employee 1|benchmark|criterion/i);
    expect(downloads).toEqual([expect.stringMatching(/^capability-team-7-2026-11-09.*\.png$/)]);
    expect(fetch).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it("prints only the scoped summary with expanded whole-team activity and restores the page", async () => {
    const wrapper = summary();
    const print = vi.spyOn(window, "print").mockImplementation(() => {
      expect(document.body.classList.contains("capability-print")).toBe(true);
      expect(wrapper.get("details").element.open).toBe(true);
    });
    await wrapper.get('[data-test="print-summary"]').trigger("click");
    expect(print).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("afterprint"));
    expect(document.body.classList.contains("capability-print")).toBe(false);
    expect(wrapper.get("details").element.open).toBe(false);
    wrapper.unmount();
  });
  it("keeps export errors in the active summary without a fake download", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const wrapper = summary();
    await wrapper.get('[data-test="export-summary-png"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Unable to export summary");
    expect(click).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});
