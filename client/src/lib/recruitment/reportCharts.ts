/** Build chart data from the report snapshot; ageing severity follows days, not status labels. */
import type { BarSeriesOption } from "echarts/charts";
import type {
  GridComponentOption,
  LegendComponentOption,
  TooltipComponentOption,
} from "echarts/components";
import type { ComposeOption } from "echarts/core";
import type { PipelineReport } from "@nlistly/shared";
import { stageHex } from "./applicantDisplay";

export type ReportChartOption = ComposeOption<
  BarSeriesOption | GridComponentOption | TooltipComponentOption | LegendComponentOption
>;

export type ChartPalette = {
  primary: string;
  accent: string;
  text: string;
  textStrong: string;
  textMuted: string;
  surface: string;
  error?: string;
  stageHex: (name: string | null | undefined) => string;
};

export const AGEING_DAYS = 90;

export const FLAGGED_HEX = "#B00020";

export function isFlaggedAgeing(days: number): boolean {
  return days >= AGEING_DAYS;
}

export function readChartPalette(get: (name: string) => string): ChartPalette {
  const color = (name: string, fallback: string) => {
    const channels = get(`--v-theme-${name}`).trim();
    return channels ? `rgb(${channels})` : fallback;
  };
  const onSurface = get("--v-theme-on-surface").trim() || "0, 0, 0";
  const high = get("--v-high-emphasis-opacity").trim() || "0.87";
  const medium = get("--v-medium-emphasis-opacity").trim() || "0.6";
  return {
    primary: color("primary", "#1867C0"),
    accent: color("secondary", "#48A9A6"),
    text: `rgba(${onSurface}, ${high})`,
    textStrong: `rgba(${onSurface}, ${high})`,
    textMuted: `rgba(${onSurface}, ${medium})`,
    surface: color("surface", "#FFFFFF"),
    error: color("error", FLAGGED_HEX),
    stageHex,
  };
}

export type ReportChart = {
  id: string;
  title: string;
  subtitle: string;
  empty: boolean;
  option: ReportChartOption;
  links?: string[];
};

function tooltipStyle(palette: ChartPalette): TooltipComponentOption {
  return {
    trigger: "axis",
    axisPointer: { type: "shadow", shadowStyle: { color: palette.textMuted, opacity: 0.08 } },
    backgroundColor: palette.surface,
    borderWidth: 0,
    padding: [8, 12],
    textStyle: { color: palette.text, fontSize: 12 },
  };
}

function baseOption(
  palette: ChartPalette,
  categories: string[],
  options: { legend: boolean; axisName?: string; categoryWidth?: number }
): ReportChartOption {
  return {
    animationDuration: 600,
    animationEasing: "cubicOut",
    textStyle: { fontFamily: "Roboto, sans-serif", color: palette.text },
    grid: { left: 4, right: 56, top: options.legend ? 34 : 8, bottom: 4, containLabel: true },
    legend: options.legend
      ? {
          show: true,
          top: 0,
          right: 0,
          icon: "roundRect",
          itemWidth: 10,
          itemHeight: 10,
          itemGap: 14,
          textStyle: { color: palette.textMuted, fontSize: 12 },
        }
      : { show: false },
    tooltip: tooltipStyle(palette),
    xAxis: {
      type: "value",
      name: options.axisName,
      nameTextStyle: { color: palette.textMuted, fontSize: 11, padding: [0, 0, 4, 0] },
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: palette.textMuted, fontSize: 11 },
      splitLine: { lineStyle: { color: palette.textMuted, opacity: 0.16 } },
    },
    yAxis: {
      type: "category",
      data: categories,
      inverse: true,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: palette.text,
        fontSize: 11,
        width: options.categoryWidth ?? 190,
        overflow: "truncate",
      },
    },
  };
}

function barStyle(
  palette: ChartPalette,
  color: string,
  options: { pointer?: boolean } = {}
): Partial<BarSeriesOption> {
  return {
    type: "bar",
    barMaxWidth: 18,
    cursor: options.pointer ? "pointer" : "default",
    itemStyle: { color, borderRadius: [0, 5, 5, 0] },
    label: {
      show: true,
      position: "right",
      color: palette.textStrong,
      fontSize: 11,
      fontWeight: 600,
    },
    emphasis: { itemStyle: { opacity: 0.85 } },
  };
}

function emptyOption(palette: ChartPalette): ReportChartOption {
  return { ...baseOption(palette, [], { legend: false }), series: [] };
}

/** Return charts in display order; empty charts use the card's empty state instead of blank axes. */
export function buildPipelineCharts(report: PipelineReport, palette: ChartPalette): ReportChart[] {
  const charts: ReportChart[] = [];

  const statuses = report.rarStatuses.filter((row) => row.stage !== "end" && row.rarCount > 0);
  charts.push({
    id: "requests-by-status",
    title: "Open requests by status",
    subtitle: "Where the requests in flight sit, and the headcount behind each status.",
    empty: statuses.length === 0,
    option:
      statuses.length === 0
        ? emptyOption(palette)
        : {
            ...baseOption(
              palette,
              statuses.map((row) => row.statusName),
              { legend: true }
            ),
            series: [
              {
                ...barStyle(palette, palette.primary),
                name: "Requests",
                data: statuses.map((row) => row.rarCount),
              },
              {
                ...barStyle(palette, palette.accent),
                name: "Headcount",
                data: statuses.map((row) => row.requestedQuantity),
              },
            ] as BarSeriesOption[],
          },
  });

  const byRole = new Map<string, { rarCount: number; requestedQuantity: number }>();
  for (const row of report.rarAgeing) {
    const name = row.roleName ?? "-";
    const entry = byRole.get(name) ?? { rarCount: 0, requestedQuantity: 0 };
    entry.rarCount += 1;
    entry.requestedQuantity += row.requestedQuantity;
    byRole.set(name, entry);
  }
  const roles = [...byRole.entries()]
    .map(([roleName, counts]) => ({ roleName, ...counts }))
    .sort(
      (a, b) => b.requestedQuantity - a.requestedQuantity || a.roleName.localeCompare(b.roleName)
    );
  charts.push({
    id: "requests-by-role",
    title: "Open requests by role",
    subtitle:
      "Which roles the open work is for, heaviest headcount first. Closed requests are excluded.",
    empty: roles.length === 0,
    option:
      roles.length === 0
        ? emptyOption(palette)
        : {
            ...baseOption(
              palette,
              roles.map((row) => row.roleName),
              { legend: true }
            ),
            series: [
              {
                ...barStyle(palette, palette.primary),
                name: "Requests",
                data: roles.map((row) => row.rarCount),
              },
              {
                ...barStyle(palette, palette.accent),
                name: "Headcount",
                data: roles.map((row) => row.requestedQuantity),
              },
            ] as BarSeriesOption[],
          },
  });

  const ageing = report.rarAgeing;
  const ageingDetails = ageing.map((row) =>
    [
      `<b>${row.req ?? `RAR ${row.rarId}`}</b>`,
      `Role: ${row.roleName ?? "-"}`,
      `Location: ${row.locationName ?? "-"}`,
      `Status: ${row.statusName ?? "-"}`,
      `Requested headcount: ${row.requestedQuantity}`,
      `Applicants: ${row.applicantCount}`,
      `Days open: ${row.daysOpen}`,
    ].join("<br/>")
  );
  const ageingTooltip = (params: unknown) => {
    const list = Array.isArray(params) ? params : [params];
    const { dataIndex } = (list[0] ?? {}) as { dataIndex?: number };
    return dataIndex === undefined ? "" : (ageingDetails[dataIndex] ?? "");
  };
  charts.push({
    id: "request-ageing",
    title: "Days open per request",
    subtitle:
      "Oldest first - anything past 90 days is red. Hover for the details, click to open the request.",
    empty: ageing.length === 0,
    links: ageing.map((row) => `/rar/${row.rarId}`),
    option:
      ageing.length === 0
        ? emptyOption(palette)
        : {
            ...baseOption(
              palette,
              ageing.map((row) => row.req ?? `RAR ${row.rarId}`),
              { legend: false }
            ),
            tooltip: {
              ...tooltipStyle(palette),
              formatter: ageingTooltip,
            },
            series: [
              {
                ...barStyle(palette, palette.primary, { pointer: true }),
                name: "Days open",
                data: ageing.map((row) => ({
                  value: row.daysOpen,
                  itemStyle: {
                    borderRadius: [0, 5, 5, 0],
                    color: isFlaggedAgeing(row.daysOpen)
                      ? (palette.error ?? FLAGGED_HEX)
                      : palette.primary,
                  },
                })),
              },
            ] as BarSeriesOption[],
          },
  });

  const durations = report.stageDurations;
  charts.push({
    id: "time-in-stage",
    title: "Days in stage: median vs average",
    subtitle:
      "A wide gap between the two means one applicant has been parked far longer than the rest.",
    empty: durations.length === 0,
    option:
      durations.length === 0
        ? emptyOption(palette)
        : {
            ...baseOption(
              palette,
              durations.map((row) => row.stateName),
              { legend: true }
            ),
            series: [
              {
                ...barStyle(palette, palette.primary),
                name: "Median days",
                data: durations.map((row) => row.medianDays),
              },
              {
                ...barStyle(palette, palette.accent),
                name: "Average days",
                data: durations.map((row) => row.averageDays),
              },
            ] as BarSeriesOption[],
          },
  });

  const locations = report.locations;
  charts.push({
    id: "open-by-location",
    title: "Open work by location",
    subtitle: "Open requests, the headcount behind them, and the applicants already on them.",
    empty: locations.length === 0,
    option:
      locations.length === 0
        ? emptyOption(palette)
        : {
            ...baseOption(
              palette,
              locations.map((row) => row.locationName),
              { legend: true, categoryWidth: 140 }
            ),
            series: [
              {
                ...barStyle(palette, palette.primary),
                name: "Requests",
                data: locations.map((row) => row.openRarCount),
              },
              {
                ...barStyle(palette, palette.accent),
                name: "Headcount",
                data: locations.map((row) => row.requestedQuantity),
              },
              {
                ...barStyle(palette, palette.textMuted),
                name: "Applicants",
                data: locations.map((row) => row.applicantCount),
              },
            ] as BarSeriesOption[],
          },
  });

  return charts;
}
