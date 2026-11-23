<template>
  <page-header title="Reports" subtitle="See what's happening with your recruitment pipeline." />

  <loading-indicator v-if="loading" />

  <notice-message type="error" v-if="errorMessage">{{ errorMessage }}</notice-message>

  <template v-else-if="report">
    <v-row density="compact" class="mb-2">
      <v-col v-for="tile in tiles" :key="tile.label" cols="12" sm="6" md="4" lg="2">
        <v-card class="h-100 pa-4">
          <div class="text-body-small font-weight-bold text-uppercase text-medium-emphasis">
            {{ tile.label }}
          </div>
          <div class="text-headline-small font-weight-bold" :style="{ color: tile.accent }">
            {{ tile.value }}
          </div>
          <div class="text-body-small text-medium-emphasis">{{ tile.note }}</div>
        </v-card>
      </v-col>
    </v-row>

    <v-row density="compact" class="mb-4">
      <v-col v-for="chart in charts" :key="chart.id" cols="12" lg="6">
        <report-chart
          :id="chart.id"
          :title="chart.title"
          :subtitle="chart.subtitle"
          :option="chart.option"
          :empty="chart.empty"
          :links="chart.links"
          :background="palette.surface"
          :height="chartHeight" />
      </v-col>
    </v-row>
  </template>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import type { PipelineReport } from "@nlistly/shared";
import { useTheme } from "@/composables/platform/useTheme";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import {
  buildPipelineCharts,
  readChartPalette,
  type ChartPalette,
} from "@/lib/recruitment/reportCharts";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ReportChart from "@/components/recruitment/ReportChart.vue";

const router = useRouter();
const { getMe, can } = useCurrentUser();
const canViewReports = computed(() => can("view:reports"));

const loading = ref(true);
const errorMessage = ref("");
const report = ref<PipelineReport | null>(null);

const chartHeight = 280;

/** Read Vuetify tokens from the active application theme scope. */
function readLivePalette(): ChartPalette {
  const styles = getComputedStyle(
    document.querySelector(".v-application") ?? document.documentElement
  );
  return readChartPalette((name) => styles.getPropertyValue(name));
}

const palette = ref<ChartPalette>(readLivePalette());
const { themeName } = useTheme();
watch(
  themeName,
  async () => {
    await nextTick();
    palette.value = readLivePalette();
  },
  { flush: "post" }
);

const charts = computed(() =>
  report.value ? buildPipelineCharts(report.value, palette.value) : []
);

const tiles = computed(() => {
  const totals = report.value?.totals;
  if (!totals) return [];
  return [
    {
      label: "Open requests",
      value: String(totals.openRars),
      note: `of ${totals.rars} total`,
      accent: "rgb(var(--v-theme-primary))",
    },
    {
      label: "Open headcount",
      value: String(totals.openRequestedQuantity),
      note: "places to fill",
      accent: "rgb(var(--v-theme-primary))",
    },
    {
      label: "In the pipeline",
      value: String(totals.applicants),
      note: "applicants",
      accent: "rgb(var(--v-theme-secondary))",
    },
    {
      label: "Active",
      value: String(totals.activeApplicants),
      note: `${totals.rejected} rejected`,
      accent: "rgb(var(--v-theme-secondary))",
    },
    {
      label: "Hired",
      value: String(totals.hired),
      note: "placed from the pipeline",
      accent: "rgb(var(--v-theme-on-surface))",
    },
    {
      label: "Rejected",
      value: String(totals.rejected),
      note: "any stage",
      accent: "rgba(var(--v-theme-on-surface), 0.6)",
    },
  ];
});

onMounted(async () => {
  palette.value = readLivePalette();

  try {
    const me = await getMe();
    if (!me) {
      router.replace("/");
      return;
    }
    if (!canViewReports.value) {
      errorMessage.value = "You do not have permission to view reports.";
      return;
    }

    // Tiles and charts must describe the same report snapshot.
    const response = await fetch("/api/reports/pipeline");
    if (response.ok) {
      report.value = (await response.json()) as PipelineReport;
    } else {
      errorMessage.value = "Unable to load the report.";
      console.error("Failed to load the pipeline report:", response.statusText);
    }
  } catch (error) {
    errorMessage.value = "Unable to load the report.";
    console.error("Error loading the pipeline report:", error);
  } finally {
    loading.value = false;
  }
});
</script>
