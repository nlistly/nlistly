<template>
  <v-card data-test="priority-insights" class="mb-4">
    <v-card-text>
      <h3>Explainable priorities</h3>
      <details>
        <summary class="cursor-pointer">How priorities are ordered</summary>
        <p class="my-2">
          Server-defined order: {{ ordering.join(" → ") }}. Only disclosed inputs affect this order;
          these are planning suggestions, not certification or private action edits.
        </p>
      </details>
      <v-row v-if="insights.length" tag="ol" :gap="24" class="pl-6">
        <v-col
          v-for="insight in insights"
          :key="insight.criterionId"
          tag="li"
          cols="12"
          lg="6"
          class="my-4 capability-wrap">
          <strong>{{ insightLines(insight)[0] }}</strong>
          <p class="my-2">{{ insightLines(insight)[1] }}</p>
          <p class="my-2">{{ insightLines(insight)[2] }}</p>
          <p class="my-2">{{ nextActionLabels[insight.permittedNextAction] }}</p>
          <details>
            <summary class="cursor-pointer">Why and limitations</summary>
            <p v-for="line in insightLines(insight).slice(3)" :key="line" class="my-2">
              {{ line }}
            </p>
          </details>
        </v-col>
      </v-row>
      <p v-else class="my-2">No criterion priorities are configured for this selection.</p>
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
import type { CapabilityAnalyticsInsight } from "@nlistly/shared";
import { insightLines, nextActionLabels } from "@/lib/capability/capabilityReport";
defineProps<{ insights: CapabilityAnalyticsInsight[]; ordering: string[] }>();
</script>

<style scoped>
@media print {
  details > * {
    display: block !important;
  }
}
</style>
