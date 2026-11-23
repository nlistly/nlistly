import { describe, expect, it } from "vitest";
import { buildCapabilityInsightCharts, protectedCountText } from "../capabilityInsightCharts";
import { readChartPalette } from "../../recruitment/reportCharts";
import { cohort, hidden } from "@/pages/capability/__tests__/analyticsFixtures";
const palette = readChartPalette(() => "");
describe("Capability insight charts", () => {
  it("reserves the full truncated label width outside the plot at native zoom", () => {
    for (const chart of buildCapabilityInsightCharts(cohort(), palette)) {
      const grid = chart.option.grid as { left: number; containLabel: boolean };
      const axis = chart.option.yAxis as { axisLabel: { width: number } };
      expect(grid.left).toBeGreaterThan(axis.axisLabel.width);
      expect(grid.containLabel).toBe(false);
    }
  });
  it("keeps the metric visible before truncating a long criterion name", () => {
    const chart = buildCapabilityInsightCharts(cohort(), palette)[0]!;
    const axis = chart.option.yAxis as { data: string[] };
    expect(axis.data[0]).toMatch(/^Validated evidence · DEL: /);
    expect(axis.data[1]).toMatch(/^At \/ above target · DEL: /);
  });
  it("charts only disclosed bands with benchmark and quality context", () => {
    const charts = buildCapabilityInsightCharts(cohort(), palette);
    expect(charts.map((c) => c.id)).toEqual(["role-1-coverage-depth", "role-1-gaps-opportunities"]);
    expect(charts.every((c) => !c.empty && !c.links)).toBe(true);
    const series = charts[0]!.option.series as Array<{ name: string; data: number[] }>;
    expect(series.map((s) => s.data)).toEqual([
      [15, 10],
      [19, 14],
    ]);
    expect(series.map((s) => s.name)).toEqual(["Band lower endpoint", "Band upper endpoint"]);
    expect(charts[0]!.subtitle).toContain("Framework revision 2 · Analytics revision 3");
    const tooltip = charts[0]!.option.tooltip as { formatter: (value: unknown) => string };
    expect(tooltip.formatter([{ dataIndex: 0 }])).toContain("15–19 employees");
    expect(tooltip.formatter([{ dataIndex: 0 }])).toContain("DEL: ");
    expect(tooltip.formatter([{ dataIndex: 0 }])).toContain("&lt;script&gt; &amp;");
    expect(tooltip.formatter([{ dataIndex: 0 }])).not.toContain("<script>");
    expect(tooltip.formatter([])).toBe("");
    expect(tooltip.formatter({ dataIndex: 99 })).toBe("");
    expect(charts[0]!.option.yAxis).toMatchObject({
      inverse: true,
      axisLabel: { width: 230, overflow: "truncate" },
    });
  });
  it("keeps protected and unconfigured cards stable without zero series or hidden sort keys", () => {
    const c = cohort(true);
    const protectedCharts = buildCapabilityInsightCharts(c, palette);
    expect(protectedCharts.map((c) => c.id)).toEqual(
      buildCapabilityInsightCharts(cohort(), palette).map((c) => c.id)
    );
    expect(protectedCharts.every((c) => c.empty && JSON.stringify(c.option.series) === "[]")).toBe(
      true
    );
    expect(protectedCountText(hidden)).toBe("Hidden for complementary protection");
    expect(protectedCountText({ state: "suppressed", reason: "small_cohort" })).toBe(
      "Hidden for small teams"
    );
    expect(protectedCountText({ state: "suppressed", reason: "small_cell" })).toBe(
      "Hidden for small cells"
    );
    expect(
      buildCapabilityInsightCharts(
        {
          ...c,
          state: "not_configured",
          framework: null,
          quality: { state: "not_configured" },
          criteria: [],
          insights: [],
        },
        palette
      ).every((c) => c.empty)
    ).toBe(true);
  });
  it("uses the supplied live palette and selects entries without recomputing a cohort", () => {
    const c = cohort();
    const themed = {
      ...palette,
      primary: "#abcdef",
      accent: "#fedcba",
      text: "#eee",
      surface: "#111",
    };
    const charts = buildCapabilityInsightCharts(c, themed);
    expect(charts[0]!.option.series).toMatchObject([
      { itemStyle: { color: "#abcdef" } },
      { itemStyle: { color: "#fedcba" } },
    ]);
    expect(buildCapabilityInsightCharts(c, themed, []).every((c) => c.empty)).toBe(true);
    expect(c.headcount).toBe(40);
  });
});
