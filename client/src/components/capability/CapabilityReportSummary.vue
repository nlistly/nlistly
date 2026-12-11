<template>
  <section ref="root" class="capability-report-summary mb-6">
    <h3>Public qualification coverage</h3>
    <p class="my-2">{{ team.team.name }} · Team {{ team.team.id }} · As at {{ team.asAt }}</p>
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
    <details class="mb-4" data-test="team-activity">
      <summary class="cursor-pointer">Review and development activity</summary>
      <p class="my-2">{{ activityScope }}</p>
      <v-row :gap="16">
        <v-col v-for="group in activity" :key="group.title" cols="12" md="6">
          <h4>{{ group.title }}</h4>
          <dl>
            <div v-for="row in group.rows" :key="row.label" class="d-flex flex-wrap ga-2 my-1">
              <dt>{{ row.label }}:</dt>
              <dd>{{ row.value }}</dd>
            </div>
          </dl>
        </v-col>
      </v-row>
      <p class="mt-2">{{ acceptedActions }}</p>
    </details>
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
import { computed, onBeforeUnmount, ref } from "vue";
import type { CapabilityTeam } from "@nlistly/shared";
import { capabilityStateLabel } from "@/lib/capability/capabilityDisplay";
import { protectedCountText } from "@/lib/capability/capabilityReport";
import { composeCapabilityPng } from "@/lib/capability/capabilityPng";
import { readChartPalette } from "@/lib/recruitment/reportCharts";

const props = defineProps<{ team: CapabilityTeam }>();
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
const activityScope =
  "All-time activity for the current active team. Counts are shown in bands. Some counts are hidden to protect individual activity.";
const acceptedActions = "Accepted actions include planned, in-progress and completed actions.";
const activity = computed(() =>
  [
    { title: "Reviews", counts: props.team.workflow.reviews },
    { title: "Development actions", counts: props.team.workflow.actions },
  ].map(({ title, counts }) => ({
    title,
    rows: Object.entries(counts).map(([state, count]) => ({
      label: state === "acceptedTotal" ? "Accepted actions" : capabilityStateLabel(state),
      value: protectedCountText(count),
    })),
  }))
);
const root = ref<HTMLElement | null>(null);
const exporting = ref(false);
const exportError = ref("");
let active = true;

async function downloadSummary() {
  if (exporting.value) return;
  exporting.value = true;
  exportError.value = "";
  try {
    const { team, asAt } = props.team;
    const filename = `capability-team-${team.id}-${asAt.replace(/[:.]/g, "-")}.png`;
    const lines = [
      `${team.name} · Team ${team.id} · As at ${asAt}`,
      "Public qualification coverage for the current active team",
      ...coverageTiles.value.map((row) => `${row.label}: ${row.value}`),
      activityScope,
      ...activity.value.flatMap((group) => [
        group.title,
        ...group.rows.map((row) => `${row.label}: ${row.value}`),
      ]),
      acceptedActions,
    ];
    const styles = getComputedStyle(root.value ?? document.documentElement);
    const url = await composeCapabilityPng(
      lines,
      readChartPalette((name) => styles.getPropertyValue(name))
    );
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
  body.capability-print .capability-report-summary .v-row {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  body.capability-print .capability-report-summary .v-card {
    overflow: visible !important;
    box-shadow: none !important;
  }
}
</style>
