<template>
  <v-card data-test="data-quality" class="mb-4">
    <v-card-text>
      <div class="d-flex align-center justify-space-between flex-wrap gr-3 gc-5 mb-2">
        <h3>Data quality and benchmark context</h3>
        <v-chip
          variant="tonal"
          size="small"
          :color="cohort?.state === 'configured' ? 'info' : 'warning'">
          {{ cohort?.state === "configured" ? "Pinned benchmark" : "Benchmark not configured" }}
        </v-chip>
      </div>
      <p class="my-2 capability-wrap">
        {{ team.team.name }} · {{ cohort?.role.name ?? "No role selected" }} · Compatible approved
        reviewer or confirmed historical assessor evidence only. Missing / hidden is not zero.
      </p>
      <v-row :gap="[20, 0]">
        <v-col
          v-for="c in criteria"
          :key="c.criterionId"
          tag="p"
          cols="12"
          lg="6"
          class="my-2 capability-wrap">
          {{ c.code }} · Validated: {{ protectedCountText(c.quality.stages.validated) }} · Not
          assessed: {{ protectedCountText(c.quality.stages.not_assessed) }} · Validation years:
          {{
            c.quality.validationYears.state === "calendar_years"
              ? c.quality.validationYears.years.join(", ")
              : protectedCountText(c.quality.validationYears)
          }}
        </v-col>
      </v-row>
      <details>
        <summary class="cursor-pointer">Definitions, assessment stages and limitations</summary>
        <p v-for="line in scopeLines" :key="line" class="my-2 capability-wrap">{{ line }}</p>
        <section v-for="criterion in criteria" :key="criterion.criterionId" class="mt-4 border-t">
          <p
            v-for="line in criterionQualityLines(
              criterion,
              cohort?.state === 'configured' ? cohort.framework.snapshot.levels : []
            )"
            :key="line"
            class="my-2 capability-wrap">
            {{ line }}
          </p>
        </section>
      </details>
      <p v-if="!criteria.length" class="my-2 capability-wrap">
        Assessment quality: benchmark not configured, or no criterion selected. No assessment counts
        are inferred.
      </p>
      <p class="my-2 capability-wrap">
        Read time is not evidence freshness; validation years are coarsened context, not an expiry
        or confidence score. Self submissions and pending reviewer evidence remain separate.
      </p>
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
import type {
  CapabilityAnalyticsCriterion,
  CapabilityRoleAnalytics,
  CapabilityTeam,
} from "@nlistly/shared";
import { criterionQualityLines, reportScopeLines } from "@/lib/capability/capabilityReport";
import { computed } from "vue";
import { protectedCountText } from "@/lib/capability/capabilityInsightCharts";
const props = defineProps<{
  team: CapabilityTeam;
  cohort: CapabilityRoleAnalytics | null;
  criteria: CapabilityAnalyticsCriterion[];
  filterLabel: string;
}>();
const scopeLines = computed(() => reportScopeLines(props.team, props.cohort, props.filterLabel));
</script>

<style scoped>
@media print {
  details > * {
    display: block !important;
  }
}
</style>
