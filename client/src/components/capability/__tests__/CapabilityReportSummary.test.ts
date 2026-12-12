import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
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
describe("composeCapabilityPng", () => {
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

  it("rejects an unavailable canvas before encoding a PNG", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const encode = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL");
    await expect(composeCapabilityPng(["Product"], palette)).rejects.toThrow(
      "Canvas is unavailable"
    );
    expect(encode).not.toHaveBeenCalled();
  });
});

describe("CapabilityReportSummary", () => {
  it("shows the displayed team's public qualification coverage", () => {
    const wrapper = summary();
    expect(wrapper.text()).toContain("Team Product");
    for (const [label, value] of [
      ["Active employees", 8],
      ["With a role", 7],
      ["Exact required qualification recognised", 4],
      ["Required qualification not recorded", 3],
      ["No role assigned", 1],
    ] as const) {
      expect(wrapper.get(`[aria-label="${label}: ${value}"]`).get("strong").text()).toBe(
        String(value)
      );
    }
  });

  it("discloses banded and suppressed activity without fetching or revealing individual data", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const wrapper = summary();
    const activity = wrapper.get("details");
    const toggle = activity.get("summary");
    expect(toggle.text()).toBe("Activity");
    expect(activity.element.open).toBe(false);
    await toggle.trigger("click");
    expect(activity.element.open).toBe(true);
    expect(activity.text()).toContain("All-time activity for the current active team");
    expect(activity.text()).toContain("Counts are shown in bands");
    const entries = activity
      .findAll("dl > div")
      .map((row) => [row.get("dt").text(), row.get("dd").text()]);
    expect(entries).toEqual(
      expect.arrayContaining([
        ["Total:", "Hidden for complementary protection"],
        ["Draft:", "Hidden for small groups"],
        ["Accepted actions:", "10–14 actions"],
      ])
    );
    expect(activity.text()).toContain(
      "Accepted actions include planned, in-progress and completed actions."
    );
    expect(wrapper.text()).not.toMatch(/Employee \d|Software role|Engineer/);
    expect(fetch).not.toHaveBeenCalled();
  });
});
