<template>
  <article
    ref="card"
    class="final-criterion pa-5 mb-5 border rounded"
    :data-test="`final-criterion-${criterion.criterionId}`"
    :aria-label="criterionLabel(criterion)">
    <h3 class="text-title-large font-weight-bold ma-0">{{ criterionLabel(criterion) }}</h3>
    <p class="text-pre-wrap text-body-medium text-medium-emphasis mt-2 mb-5">
      {{ criterion.description }}
    </p>
    <report-chart
      :id="`criterion-${criterion.criterionId}-ratings`"
      :title="`Rating comparison for ${criterionLabel(criterion)}`"
      :subtitle="comparison.summary"
      :option="comparison.option"
      :height="comparison.height"
      :show-download="false"
      embedded
      class="rating-comparison mx-auto mb-4"
      data-test="rating-comparison" />
    <v-row>
      <v-col v-for="source in evidencePanels" :key="source.key" cols="12" md="4">
        <section
          class="evidence-panel h-100 pa-4 rounded"
          :class="source.key === 'criterion-target' ? 'bg-surface-light' : 'border'"
          :data-test="source.key">
          <h4 class="text-title-small mt-0 mb-3">{{ source.title }}</h4>
          <p class="text-pre-wrap text-body-medium">
            {{
              source.key === "criterion-target"
                ? targetDescription
                : source.answer?.narrative || "No comment recorded."
            }}
          </p>
          <ul v-if="source.answer?.links.length" class="capability-wrap mt-3 pl-4">
            <li v-for="(link, index) in source.answer.links" :key="index">
              <a
                v-if="safeEvidenceLink(link)"
                :href="link"
                target="_blank"
                rel="noopener noreferrer">
                {{ link }}
              </a>
              <span v-else>{{ link }}</span>
            </li>
          </ul>
        </section>
      </v-col>
    </v-row>
    <div class="mt-6">
      <h4 class="text-title-medium font-weight-bold mt-0 mb-3">
        {{ readonly ? "Discipline lead's final assessment" : "Your final assessment" }}
      </h4>
      <assessment-criterion
        :criterion="criterion"
        :levels="levels"
        :model-value="modelValue"
        :disabled="disabled"
        :readonly="readonly"
        label="Lead"
        embedded
        @update:model-value="update" />
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import type { AssessmentAnswer, CriterionSnapshot, ProficiencyLevel } from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";
import AssessmentCriterion from "./AssessmentCriterion.vue";
import ReportChart from "@/components/recruitment/ReportChart.vue";
import { safeEvidenceLink } from "@/lib/capability/capabilityForms";
import { buildAssessmentComparisonChart } from "@/lib/capability/capabilityAssessmentChart";
import { readChartPalette } from "@/lib/recruitment/reportCharts";
import { useTheme } from "@/composables/platform/useTheme";

const props = withDefaults(
  defineProps<{
    criterion: CriterionSnapshot;
    levels: ProficiencyLevel[];
    selfAnswer: AssessmentAnswer | null;
    reviewerAnswer: AssessmentAnswer | null;
    modelValue: AssessmentAnswer;
    disabled?: boolean;
    readonly?: boolean;
  }>(),
  { disabled: false, readonly: false }
);
const emit = defineEmits<{ "update:modelValue": [value: AssessmentAnswer] }>();
const card = ref<HTMLElement | null>(null);
const palette = ref(readChartPalette(() => ""));
function refreshPalette() {
  const styles = getComputedStyle(
    card.value?.closest(".v-application") ?? document.documentElement
  );
  palette.value = readChartPalette((name) => styles.getPropertyValue(name));
}
onMounted(refreshPalette);
const { themeName } = useTheme();
watch(
  themeName,
  async () => {
    await nextTick();
    refreshPalette();
  },
  { flush: "post" }
);
const comparison = computed(() =>
  buildAssessmentComparisonChart(
    props.levels,
    {
      target: props.criterion.targetRank,
      employee: props.selfAnswer?.rank ?? null,
      manager: props.reviewerAnswer?.rank ?? null,
    },
    palette.value
  )
);
const evidencePanels = computed(() => [
  { key: "employee-evidence", title: "Employee self-assessment", answer: props.selfAnswer },
  { key: "criterion-target", title: "Target", answer: null },
  { key: "manager-evidence", title: "Line manager assessment", answer: props.reviewerAnswer },
]);
const targetDescription = computed(
  () =>
    props.criterion.anchors.find((anchor) => anchor.rank === props.criterion.targetRank)?.text ??
    "Target description unavailable."
);
function update(answer: AssessmentAnswer) {
  if (!props.disabled && !props.readonly) emit("update:modelValue", answer);
}
</script>

<style scoped>
.rating-comparison {
  width: 100%;
  max-width: 28rem;
}
.final-criterion,
.evidence-panel {
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
