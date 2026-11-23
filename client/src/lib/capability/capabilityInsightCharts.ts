import type {
  CapabilityAnalyticsCriterion,
  CapabilityRoleAnalytics,
  ProtectedCount,
} from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";
import type { ChartPalette, ReportChart } from "../recruitment/reportCharts";
/** No numeric fallback: hidden cells remain text, including in exports. */
export function protectedCountText(count: ProtectedCount): string {
  if (count.state === "band") return `${count.lower}–${count.upper} ${count.unit}`;
  return count.reason === "small_cohort"
    ? "Hidden for small teams"
    : count.reason === "small_cell"
      ? "Hidden for small cells"
      : "Hidden for complementary protection";
}
export function escapeChartText(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!
  );
}
type Metric = "validated" | "depth" | "observedGap" | "aboveBenchmark" | "sharedNeeds";
const labels: Record<Metric, string> = {
  validated: "Validated evidence",
  depth: "At / above target",
  observedGap: "Observed below target",
  aboveBenchmark: "Above benchmark",
  sharedNeeds: "Shared development needs",
};
/** Each pair of bars plots the two disclosed BAND ENDPOINTS, not an observed
 * count or a midpoint. Suppressed rows have no numeric series value. No union,
 * percentage, ordinal average, private sort or new cohort is computed here. */
export function buildCapabilityInsightCharts(
  cohort: CapabilityRoleAnalytics,
  palette: ChartPalette,
  criteria: readonly CapabilityAnalyticsCriterion[] = cohort.criteria
): ReportChart[] {
  const groups: Array<{ id: string; title: string; metrics: Metric[] }> = [
    {
      id: "coverage-depth",
      title: "Comparable evidence and recorded depth",
      metrics: ["validated", "depth"],
    },
    {
      id: "gaps-opportunities",
      title: "Gaps, above benchmark and shared needs",
      metrics: ["observedGap", "aboveBenchmark", "sharedNeeds"],
    },
  ];
  return groups.map((group) => {
    const rows = criteria.flatMap((c) =>
      group.metrics.flatMap((metric) => {
        const count = c.metrics[metric];
        return count.state === "band"
          ? [{ label: `${labels[metric]} · ${criterionLabel(c)}`, count }]
          : [];
      })
    );
    const subtitle = `${cohort.role.name} · ${cohort.state === "configured" ? `Framework revision ${cohort.framework.revision}` : "Benchmark not configured"} · Analytics revision ${cohort.benchmarkRevision}. Band endpoints, not exact counts; hidden rows omitted. Employees per criterion, not additive.`;
    return {
      id: `role-${cohort.role.id}-${group.id}`,
      title: group.title,
      subtitle,
      empty: !rows.length,
      option: {
        animation: false,
        textStyle: { fontFamily: "Roboto, sans-serif", color: palette.text },
        grid: { left: 246, right: 35, top: 38, bottom: 48, containLabel: false },
        legend: { top: 0, textStyle: { color: palette.textMuted } },
        xAxis: {
          type: "value",
          name: "Disclosed band endpoints (employees)",
          nameLocation: "middle",
          nameGap: 22,
          nameTextStyle: { color: palette.textMuted },
          axisLabel: { color: palette.textMuted },
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { lineStyle: { color: palette.textMuted, opacity: 0.16 } },
        },
        yAxis: {
          type: "category",
          inverse: true,
          data: rows.map((r) => r.label),
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: palette.text, width: 230, overflow: "truncate" },
        },
        tooltip: {
          trigger: "axis",
          backgroundColor: palette.surface,
          borderWidth: 0,
          textStyle: { color: palette.text },
          formatter: (params: unknown) => {
            const first: unknown = Array.isArray(params) ? params[0] : params;
            const index =
              first && typeof first === "object"
                ? (first as { dataIndex?: unknown }).dataIndex
                : undefined;
            const row = typeof index === "number" ? rows[index] : undefined;
            return row
              ? `${escapeChartText(row.label)}<br/>${protectedCountText(row.count)}<br/>Disclosed interval, not an exact observed count.`
              : "";
          },
        },
        series: rows.length
          ? [
              {
                type: "bar",
                name: "Band lower endpoint",
                data: rows.map((r) => r.count.lower),
                itemStyle: { color: palette.primary, borderRadius: [0, 5, 5, 0] },
                barMaxWidth: 14,
                cursor: "default",
              },
              {
                type: "bar",
                name: "Band upper endpoint",
                data: rows.map((r) => r.count.upper),
                itemStyle: { color: palette.accent, borderRadius: [0, 5, 5, 0] },
                barMaxWidth: 14,
                cursor: "default",
              },
            ]
          : [],
      },
    };
  });
}
