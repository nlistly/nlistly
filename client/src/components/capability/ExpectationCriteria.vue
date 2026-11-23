<template>
  <section
    v-for="criterion in snapshot.criteria"
    :key="criterion.criterionId"
    :aria-label="`${label} ${criterionLabel(criterion)}`"
    class="py-5 border-b">
    <h3>{{ criterionLabel(criterion) }}</h3>
    <p v-if="showRevisions" class="text-medium-emphasis text-body-small">
      Pinned criterion revision {{ criterion.criterionRevision }}
    </p>
    <p class="text-pre-wrap capability-wrap">{{ criterion.description }}</p>
    <v-slider
      :model-value="criterion.targetRank"
      :min="0"
      :max="maxRank"
      :step="1"
      :ticks="ticks"
      show-ticks="always"
      :value-format="({ value }) => levelText(value)"
      :aria-label="`Expected proficiency · ${criterionLabel(criterion)}`"
      readonly
      hide-details
      density="compact"
      color="primary" />
    <p class="text-pre-wrap capability-wrap mt-3">
      {{
        criterion.anchors.find((anchor) => anchor.rank === criterion.targetRank)?.text ??
        "Target-level description unavailable."
      }}
    </p>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import type { CapabilityFramework } from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";

const props = withDefaults(
  defineProps<{
    snapshot: CapabilityFramework["snapshot"];
    label?: string;
    showRevisions?: boolean;
  }>(),
  { label: "Published expectations", showRevisions: false }
);
const maxRank = computed(() => Math.max(1, ...props.snapshot.levels.map((level) => level.rank)));
const ticks = computed(() =>
  Object.fromEntries([
    [0, "Not set"],
    ...props.snapshot.levels.map((level) => [level.rank, level.label]),
  ])
);
function levelText(rank: number) {
  return rank === 0
    ? "Not set"
    : (props.snapshot.levels.find((level) => level.rank === rank)?.label ?? "Unavailable level");
}
</script>
