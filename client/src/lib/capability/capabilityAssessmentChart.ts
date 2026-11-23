import type { ProficiencyLevel } from "@nlistly/shared";
import type { ChartPalette, ReportChartOption } from "../recruitment/reportCharts";

/** Compare only the three pinned, already-disclosed ratings; missing is not zero. */
export function buildAssessmentComparisonChart(
  levels: readonly ProficiencyLevel[],
  ratings: { target: number | null; employee: number | null; manager: number | null },
  palette: ChartPalette
): { option: ReportChartOption; summary: string; height: number } {
  const ordered = [...levels].sort((a, b) => a.rank - b.rank);
  const rows = [
    { name: "Employee", rank: ratings.employee, color: palette.accent },
    { name: "Target", rank: ratings.target, color: palette.textMuted },
    { name: "Manager", rank: ratings.manager, color: palette.primary },
  ].map((row) => {
    const index = ordered.findIndex((level) => level.rank === row.rank);
    return {
      ...row,
      value: index < 0 ? null : index + 1,
      label: row.rank === null ? "Not assessed" : (ordered[index]?.label ?? "Unavailable level"),
    };
  });
  const rowFor = (params: unknown) => {
    const index =
      params && typeof params === "object" && "dataIndex" in params ? params.dataIndex : undefined;
    return typeof index === "number" ? rows[index] : undefined;
  };
  return {
    summary: rows.map((row) => `${row.name}: ${row.label}`).join("; "),
    height: Math.max(184, ordered.length * 24 + 72),
    option: {
      animation: false,
      textStyle: { fontFamily: "Roboto, sans-serif", color: palette.text },
      grid: { left: 92, right: 16, top: 28, bottom: 64, containLabel: false },
      media: [
        {
          query: { maxWidth: 400 },
          option: {
            series: [{ type: "bar", label: { show: false } }],
          },
        },
        { option: { series: [{ type: "bar", label: { show: true } }] } },
      ],
      xAxis: {
        type: "category",
        data: rows.map((row) => (row.value === null ? `${row.name}\n${row.label}` : row.name)),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: palette.textMuted, opacity: 0.4 } },
        axisLabel: {
          interval: 0,
          color: palette.text,
          fontSize: 12,
          lineHeight: 16,
          width: 56,
          overflow: "break",
        },
      },
      yAxis: {
        type: "value",
        min: 0,
        max: Math.max(1, ordered.length),
        interval: 1,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: palette.textMuted,
          width: 80,
          overflow: "truncate",
          formatter: (value: number) => ordered[value - 1]?.label ?? "",
        },
        splitLine: { lineStyle: { color: palette.textMuted, opacity: 0.16 } },
      },
      tooltip: {
        trigger: "item",
        renderMode: "richText",
        backgroundColor: palette.surface,
        borderWidth: 0,
        textStyle: { color: palette.text },
        formatter: (params: unknown) => {
          const row = rowFor(params);
          return row ? `${row.name}: ${row.label}` : "";
        },
      },
      series: [
        {
          type: "bar",
          barMaxWidth: 80,
          cursor: "default",
          emphasis: { disabled: true },
          data: rows.map((row) => ({
            value: row.value,
            itemStyle: { color: row.color, borderRadius: [4, 4, 0, 0] },
          })),
          label: {
            show: true,
            position: "top",
            color: palette.text,
            fontSize: 12,
            width: 80,
            overflow: "truncate",
            formatter: (params: unknown) => rowFor(params)?.label ?? "",
          },
        },
      ],
    },
  };
}
