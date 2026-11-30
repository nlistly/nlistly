<template>
  <section aria-label="Competency gaps">
    <v-switch
      v-model="showMet"
      label="Show met criteria"
      color="primary"
      density="compact"
      hide-details />
    <p
      v-if="rows.length && !visibleRows.length"
      class="text-body-small text-medium-emphasis"
      role="status">
      All criteria meet the target. Turn on Show met criteria to view them.
    </p>
    <div
      v-for="row in visibleRows"
      :key="row.criterion.criterionId"
      :data-criterion-id="row.criterion.criterionId"
      class="py-2 border-b">
      <div class="d-flex align-center justify-space-between flex-wrap ga-2">
        <span class="text-body-medium">{{ criterionLabel(row.criterion) }}</span>
        <span v-if="row.met" class="text-medium-emphasis text-body-small">✓ Target met</span>
        <span
          v-else
          class="text-body-small"
          :class="row.rank !== null ? 'text-error' : 'text-medium-emphasis'">
          Current: {{ levelLabel(row.rank) }} · Target:
          {{ levelLabel(row.criterion.targetRank) }}
        </span>
        <v-btn
          v-if="canPlan && row.eligible"
          size="small"
          variant="text"
          color="primary"
          :disabled="disabled"
          @click="emit('plan', row.criterion.criterionId)">
          Plan an action
        </v-btn>
      </div>
      <v-range-slider
        v-if="!row.met && row.rank !== null"
        :model-value="[row.rank, row.criterion.targetRank]"
        :min="0"
        :max="maxRank"
        :step="1"
        :ticks="ticks"
        show-ticks="always"
        :start-thumb-aria-label="`Current proficiency · ${criterionLabel(row.criterion)}`"
        :end-thumb-aria-label="`Target proficiency · ${criterionLabel(row.criterion)}`"
        :value-format="({ value }) => levelLabel(value)"
        readonly
        hide-details
        density="compact"
        track-color="surface-variant"
        track-fill-color="error"
        thumb-color="error"
        color="error"
        data-test="gap-range" />
      <v-slider
        v-else-if="!row.met"
        :model-value="row.criterion.targetRank"
        :min="0"
        :max="maxRank"
        :step="1"
        :ticks="ticks"
        show-ticks="always"
        :aria-label="`Target proficiency · ${criterionLabel(row.criterion)}`"
        :value-format="({ value }) => levelLabel(value)"
        readonly
        hide-details
        density="compact"
        track-color="surface-variant"
        track-fill-color="error"
        thumb-color="error"
        color="error" />
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import type { FrameworkSnapshot, CapabilityPersonalGap } from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";
const props = defineProps<{
  snapshot: FrameworkSnapshot;
  gaps: CapabilityPersonalGap[];
  canPlan?: boolean;
  disabled?: boolean;
}>();
const emit = defineEmits<{ plan: [criterionId: number] }>();
const showMet = ref(false);
const rows = computed(() =>
  props.snapshot.criteria.map((criterion) => {
    const gap = props.gaps.find((g) => g.criterionId === criterion.criterionId)?.gap;
    const rank =
      gap &&
      gap.state !== "not_assessed" &&
      props.snapshot.levels.some((level) => level.rank === gap.rank)
        ? gap.rank
        : null;
    return {
      criterion,
      rank,
      met: rank !== null && rank >= criterion.targetRank,
      eligible: gap?.state === "below_target" || gap?.state === "not_assessed",
    };
  })
);
const maxRank = computed(() => Math.max(1, ...props.snapshot.levels.map((level) => level.rank)));
const visibleRows = computed(() => rows.value.filter((row) => showMet.value || !row.met));
const ticks = computed(() =>
  Object.fromEntries(props.snapshot.levels.map((level) => [level.rank, level.label]))
);
function levelLabel(rank: number | null) {
  return rank === null
    ? "Not assessed"
    : (props.snapshot.levels.find((level) => level.rank === rank)?.label ?? "Unavailable level");
}
</script>
