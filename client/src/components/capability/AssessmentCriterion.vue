<template>
  <section
    class="assessment-criterion"
    :data-assessment-criterion="criterion.criterionId"
    :class="{ 'py-5 border-b': !embedded, 'assessment-criterion--embedded': embedded && !viewOnly }"
    :aria-label="`${label} ${criterionLabel(criterion)}`">
    <h3 v-if="!embedded">{{ criterionLabel(criterion) }}</h3>
    <p v-if="!embedded" class="text-pre-wrap my-3">{{ criterion.description }}</p>
    <div class="my-4" data-assessment-field="rating">
      <v-slider
        :model-value="displayRank ?? 0"
        :min="0"
        :max="Math.max(1, ...levels.map((level) => level.rank))"
        :step="1"
        :ticks="ticks"
        show-ticks="always"
        :value-format="({ value }) => levelText(value === 0 ? null : value)"
        :aria-label="`${label} proficiency for ${criterionLabel(criterion)}`"
        :aria-describedby="targetId"
        :readonly="viewOnly"
        :disabled="disabled"
        color="primary"
        hide-details
        density="compact"
        @update:model-value="setRank">
        <template #tick-label="{ tick }">
          <span
            v-if="tick.value === criterion.targetRank"
            class="text-primary font-weight-bold"
            data-test="assessment-target-tick">
            {{ tick.label }}
            <span class="d-block">Target</span>
          </span>
          <span v-else>{{ tick.label }}</span>
        </template>
      </v-slider>
    </div>
    <div v-if="!viewOnly" class="assessment-comment" :class="{ 'mt-4': embedded }">
      <v-textarea
        data-assessment-field="narrative"
        :model-value="modelValue.narrative"
        :label="`${label} narrative for ${criterionLabel(criterion)}`"
        :maxlength="4000"
        :rows="embedded ? 3 : 5"
        :auto-grow="embedded"
        counter="4000"
        @update:model-value="update({ narrative: $event ?? '' })" />
      <div
        v-for="(link, index) in modelValue.links"
        :key="index"
        class="reference-row d-flex ga-3 align-center">
        <v-text-field
          data-assessment-field="reference"
          :data-reference-index="index"
          :model-value="link"
          :label="`${label} reference link ${index + 1} for ${criterionLabel(criterion)}`"
          :maxlength="2000"
          @update:model-value="replaceLink(index, $event ?? '')" />
        <v-btn
          variant="text"
          :aria-label="`Remove reference link ${index + 1}`"
          @click="removeLink(index)">
          Remove link
        </v-btn>
      </div>
      <v-btn
        variant="text"
        :disabled="modelValue.links.length >= 10"
        @click="update({ links: [...modelValue.links, ''] })">
        Add reference link
      </v-btn>
      <p v-if="answerError(modelValue)" role="alert">{{ answerError(modelValue) }}</p>
    </div>
    <template v-else-if="!expectationsOnly">
      <p class="text-pre-wrap my-3">{{ modelValue.narrative || "No narrative recorded" }}</p>
      <ul>
        <li v-for="(link, index) in modelValue.links" :key="index">
          <a v-if="safeEvidenceLink(link)" :href="link" target="_blank" rel="noopener noreferrer">
            {{ link }}
          </a>
          <span v-else>{{ link }}</span>
        </li>
      </ul>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, useId } from "vue";
import type { AssessmentAnswer, CriterionSnapshot, ProficiencyLevel } from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";
import { answerError, safeEvidenceLink } from "@/lib/capability/capabilityForms";
const props = withDefaults(
  defineProps<{
    criterion: CriterionSnapshot;
    levels: ProficiencyLevel[];
    modelValue: AssessmentAnswer;
    readonly?: boolean;
    disabled?: boolean;
    label?: string;
    expectationsOnly?: boolean;
    embedded?: boolean;
  }>(),
  {
    readonly: false,
    disabled: false,
    label: "Assessment",
    expectationsOnly: false,
    embedded: false,
  }
);
const viewOnly = computed(() => props.readonly || props.expectationsOnly);
const targetId = useId();
const emit = defineEmits<{ "update:modelValue": [value: AssessmentAnswer] }>();
const displayRank = computed(() =>
  props.expectationsOnly ? props.criterion.targetRank : props.modelValue.rank
);
const ticks = computed(() =>
  Object.fromEntries([
    [0, "Not assessed"],
    ...props.levels.map((level) => [level.rank, level.label]),
  ])
);
function levelText(rank: number | null) {
  return rank === null
    ? "Not assessed"
    : (props.levels.find((level) => level.rank === rank)?.label ?? "Unavailable level");
}
function setRank(rank: number) {
  if (rank === 0 || props.levels.some((level) => level.rank === rank))
    update({ rank: rank === 0 ? null : rank });
}
function update(change: Partial<AssessmentAnswer>) {
  if (!viewOnly.value && !props.disabled)
    emit("update:modelValue", { ...props.modelValue, ...change });
}
function replaceLink(index: number, value: string) {
  const links = [...props.modelValue.links];
  links[index] = value;
  update({ links });
}
function removeLink(index: number) {
  update({ links: props.modelValue.links.filter((_, i) => i !== index) });
}
</script>

<style scoped>
.assessment-criterion {
  overflow-wrap: anywhere;
}
.assessment-comment {
  min-width: 0;
}
@media (min-width: 960px) {
  .assessment-criterion--embedded {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 24px;
  }
}
.assessment-criterion :deep(.v-slider--has-labels) {
  margin-bottom: 56px;
}
.reference-row > :first-child {
  min-width: 0;
}
</style>
