<template>
  <v-card class="h-100" :variant="props.embedded ? 'flat' : undefined">
    <template v-if="!props.embedded" #title>
      <div class="chart-head d-flex align-start justify-space-between ga-3">
        <div>
          <div class="text-title-medium">{{ props.title }}</div>
          <div class="text-body-small text-medium-emphasis mt-1">
            {{ props.subtitle }}
          </div>
        </div>
        <v-btn
          v-if="!props.empty && props.showDownload"
          class="flex-0-0"
          size="small"
          variant="text"
          color="primary"
          prepend-icon="mdi-download-outline"
          data-test="download-png"
          @click="downloadPng">
          PNG
        </v-btn>
      </div>
    </template>

    <v-card-text :class="props.embedded ? 'pa-0' : 'pt-1'">
      <p v-if="exportError" role="alert">{{ exportError }}</p>
      <p v-if="props.empty" class="text-body-medium text-medium-emphasis mb-0">{{ emptyText }}</p>
      <div
        v-else
        ref="container"
        class="w-100"
        role="img"
        :aria-label="`${props.title}. ${props.subtitle}`"
        :style="{ height: `${props.height}px` }" />
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";

import * as echarts from "echarts/core";
import { BarChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsType } from "echarts/core";
import type { ReportChartOption } from "@/lib/recruitment/reportCharts";

echarts.use([BarChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

const props = withDefaults(
  defineProps<{
    id: string;
    title: string;
    subtitle: string;
    option: ReportChartOption;
    empty?: boolean;

    emptyText?: string;
    /** Card colour, used as the exported PNG's background (never transparent). */
    background?: string;
    height?: number;
    links?: string[];
    showDownload?: boolean;
    embedded?: boolean;
  }>(),
  {
    empty: false,
    emptyText: "Nothing to chart yet.",
    background: "#FFFFFF",
    height: 300,
    links: undefined,
    showDownload: true,
    embedded: false,
  }
);

const router = useRouter();
const container = ref<HTMLElement | null>(null);
const exportError = ref("");
let chart: EChartsType | null = null;
let observer: ResizeObserver | null = null;

function render() {
  if (props.empty) {
    observer?.disconnect();
    observer = null;
    chart?.dispose();
    chart = null;
    return;
  }
  if (!container.value || props.empty) return;
  if (!chart) {
    chart = echarts.init(container.value, undefined, { renderer: "canvas" });
    chart.on("click", (params: unknown) => {
      const { componentType, dataIndex } = (params ?? {}) as {
        componentType?: string;
        dataIndex?: number;
      };
      if (componentType !== "series" || dataIndex === undefined) return;
      const link = props.links?.[dataIndex];
      if (link) void router.push(link);
    });
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => chart?.resize());
      observer.observe(container.value);
    }
  }
  // Replace rather than merge so stale theme colours cannot survive.
  chart.setOption(props.option, { notMerge: true });
}

onMounted(render);

watch([() => props.option, () => props.empty], render, { flush: "post" });

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
  chart?.dispose();
  chart = null;
});

function downloadPng() {
  exportError.value = "";
  try {
    const url = exportPng();
    if (!url) return;
    const link = document.createElement("a");
    link.href = url;
    link.download = `nlistly-${props.id}.png`;
    document.body.appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
    }
  } catch {
    exportError.value = "Unable to export this chart. Please retry.";
  }
}
/** Export authorised rendered pixels; the parent must embed scope and caveats. */
function exportPng(): string | null {
  return chart && !props.empty
    ? chart.getDataURL({ type: "png", pixelRatio: 3, backgroundColor: props.background })
    : null;
}
defineExpose({ exportPng });
</script>

<style scoped>
.chart-head > div:first-child {
  min-width: 0;
  flex: 1;
  white-space: normal;
  overflow-wrap: anywhere;
}
</style>
