<template>
  <section ref="root" class="capability-report-summary">
    <CapabilityDataQuality
      :team="team"
      :cohort="cohort"
      :criteria="criteria"
      :filter-label="filterLabel" />
    <h3>Whole current active team · Public qualification coverage</h3>
    <v-row :gap="16" class="mb-4">
      <v-col v-for="tile in coverageTiles" :key="tile.label" cols="1/2" lg="1/5">
        <v-card class="pa-4 h-100">
          <p :aria-label="`${tile.label}: ${tile.value}`" class="d-flex flex-column-reverse ga-2">
            <span class="text-body-small text-medium-emphasis">{{ tile.label }}:</span>
            <strong class="text-headline-medium">{{ tile.value }}</strong>
          </p>
        </v-card>
      </v-col>
    </v-row>
    <CapabilityInsightList :insights="insights" :ordering="team.analytics.context.ordering" />
    <v-row :gap="16" class="mb-4 d-print-block">
      <v-col v-for="chart in charts" :key="chart.id" cols="12" lg="6" class="report-chart-column">
        <ReportChart
          :ref="(el) => bindChart(chart.id, el)"
          :id="chart.id"
          :title="chart.title"
          :subtitle="chart.subtitle"
          :option="chart.option"
          :empty="chart.empty"
          :background="palette.surface"
          :height="chartHeight"
          :show-download="false"
          empty-text="No disclosed bands to plot - hidden values are not zero; benchmark / selected criteria may be unconfigured." />
      </v-col>
    </v-row>
    <div class="d-flex flex-wrap ga-3 mb-4 d-print-none">
      <v-btn data-test="print-summary" :disabled="exporting" @click="printSummary">
        Print scoped summary
      </v-btn>
      <v-btn data-test="export-summary-png" :disabled="exporting" @click="downloadSummary">
        {{ exporting ? "Rendering PNG…" : "Summary PNG" }}
      </v-btn>
      <p v-if="exportError" role="alert">{{ exportError }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, type ComponentPublicInstance } from "vue";
import type {
  CapabilityAnalyticsCriterion,
  CapabilityRoleAnalytics,
  CapabilityTeam,
} from "@nlistly/shared";
import type { ChartPalette } from "@/lib/recruitment/reportCharts";
import { buildCapabilityInsightCharts } from "@/lib/capability/capabilityInsightCharts";
import CapabilityDataQuality from "./CapabilityDataQuality.vue";
import CapabilityInsightList from "./CapabilityInsightList.vue";
import ReportChart from "@/components/recruitment/ReportChart.vue";
import {
  criterionQualityLines,
  insightLines,
  reportScopeLines,
} from "@/lib/capability/capabilityReport";
import { composeCapabilityPng } from "@/lib/capability/capabilityPng";
const props = defineProps<{
  team: CapabilityTeam;
  cohort: CapabilityRoleAnalytics | null;
  criteria: CapabilityAnalyticsCriterion[];
  filterLabel: string;
  palette: ChartPalette;
}>();
const insights = computed(
  () =>
    props.cohort?.insights.filter((i) =>
      props.criteria.some((c) => c.criterionId === i.criterionId)
    ) ?? []
);
const charts = computed(() =>
  props.cohort ? buildCapabilityInsightCharts(props.cohort, props.palette, props.criteria) : []
);
const chartHeight = computed(() => Math.max(280, props.criteria.length * 140));
const coverageTiles = computed(() => [
  { label: "Active employees", value: props.team.coverage.activeEmployees },
  { label: "With a role", value: props.team.coverage.withRole },
  {
    label: "Exact required qualification recognised",
    value: props.team.coverage.requiredQualificationRecognised,
  },
  {
    label: "Required qualification not recorded",
    value: props.team.coverage.requiredQualificationNotRecorded,
  },
  { label: "No role assigned", value: props.team.coverage.roleless },
]);
const root = ref<HTMLElement | null>(null);
const exporting = ref(false);
const exportError = ref("");
type ChartHandle = { exportPng: () => string | null };
const handles = new Map<string, ChartHandle>();
function bindChart(id: string, value: Element | ComponentPublicInstance | null) {
  if (value && "exportPng" in value && typeof value.exportPng === "function")
    handles.set(id, value as unknown as ChartHandle);
  else handles.delete(id);
}
let active = true;
async function downloadSummary() {
  if (exporting.value) return;
  exporting.value = true;
  exportError.value = "";
  // Snapshot text and pixels before awaiting decoding; never mix two scopes.
  const filename = `capability-team-${props.team.team.id}-role-${props.cohort?.role.id ?? "none"}-${props.criteria.map((c) => c.criterionId).join("-") || "none"}-${props.team.asAt.replace(/[:.]/g, "-")}.png`;
  try {
    const lines = [
      ...reportScopeLines(props.team, props.cohort, props.filterLabel),
      `Priority order: ${props.team.analytics.context.ordering.join(" → ")}`,
      ...props.criteria.flatMap((criterion) =>
        criterionQualityLines(
          criterion,
          props.cohort?.state === "configured" ? props.cohort.framework.snapshot.levels : []
        )
      ),
      ...insights.value.flatMap(insightLines),
    ];
    const snapshots = charts.value.map((c) => {
      const url = c.empty ? null : handles.get(c.id)?.exportPng();
      if (!c.empty && !url) throw new Error("A chart is not ready; retry once drawn");
      return { title: c.title, subtitle: c.subtitle, url: url ?? null };
    });
    const url = await composeCapabilityPng(lines, snapshots, { ...props.palette });
    if (!active) return;
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
    }
  } catch (cause) {
    if (active)
      exportError.value = `Unable to export summary. ${cause instanceof Error ? cause.message : "Please retry."}`;
  } finally {
    if (active) exporting.value = false;
  }
}
function cleanupPrint() {
  document.body.classList.remove("capability-print");
}
function printSummary() {
  exportError.value = "";
  const details = Array.from(root.value?.querySelectorAll("details") ?? []);
  const states = details.map((d) => d.open);
  details.forEach((d) => {
    d.open = true;
  });
  document.body.classList.add("capability-print");
  try {
    window.print();
  } catch {
    exportError.value = "Unable to print summary. Please retry.";
  } finally {
    cleanupPrint();
    details.forEach((d, i) => {
      d.open = states[i]!;
    });
  }
}
onBeforeUnmount(() => {
  active = false;
  cleanupPrint();
});
</script>

<style>
/* The normal shell scrolls inside a fixed-height v-main. Visibility alone
   leaves that clipping boundary in print and silently loses later pages. */
@media print {
  body.capability-print > :not(#app) {
    display: none !important;
  }
  html:has(body.capability-print),
  body.capability-print {
    background: white !important;
  }
  body.capability-print #app,
  body.capability-print .v-application {
    background: transparent !important;
  }
  html:has(body.capability-print),
  body.capability-print,
  body.capability-print #app,
  body.capability-print .v-application,
  body.capability-print .v-application__wrap,
  body.capability-print .v-main,
  body.capability-print .v-container,
  body.capability-print .v-window {
    position: static !important;
    display: block !important;
    height: auto !important;
    min-height: 0 !important;
    max-height: none !important;
    overflow: visible !important;
    width: auto !important;
    max-width: none !important;
    padding: 0 !important;
    margin: 0 !important;
  }
  body.capability-print
    #app
    *:not(.capability-report-summary):not(.capability-report-summary *):not(
      :has(.capability-report-summary)
    ) {
    display: none !important;
  }
  body.capability-print .capability-report-summary {
    position: static;
    width: 100%;
  }
  body.capability-print .report-chart-column {
    width: 100%;
    max-width: none;
    break-inside: avoid;
    margin-bottom: 16px;
  }
  body.capability-print .capability-report-summary [role="img"] > div {
    max-width: 100% !important;
  }
  body.capability-print .capability-report-summary canvas {
    max-width: 100% !important;
    height: auto !important;
  }
  body.capability-print .capability-report-summary .v-card {
    overflow: visible !important;
    box-shadow: none !important;
  }
}
</style>
