<template>
  <section aria-label="Criteria workbench">
    <div class="criteria-layout">
      <v-table
        fixed-header
        height="var(--criteria-pane-height)"
        density="compact"
        class="criteria-list">
        <thead>
          <tr>
            <th>Criterion</th>
            <th>Included</th>
            <th>Expected level</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="criterion in criteria"
            :key="criterion.id"
            :class="{ 'criterion-current': selected?.id === criterion.id }">
            <td class="criterion-name">
              <v-btn
                variant="text"
                :color="selected?.id === criterion.id ? 'primary' : undefined"
                :aria-current="selected?.id === criterion.id ? 'true' : undefined"
                class="text-none text-wrap"
                @click="selectedId = criterion.id">
                {{ criterionLabel(criterion) }}
              </v-btn>
            </td>
            <td>
              <v-switch
                :model-value="included(criterion.id)"
                :aria-label="`Include ${criterionLabel(criterion)}`"
                :disabled="disabled"
                color="primary"
                hide-details
                density="compact"
                @update:model-value="includeCriterion(criterion.id, $event === true)" />
            </td>
            <td class="criterion-target">
              <div class="text-body-medium">
                {{ included(criterion.id) ? levelText(target(criterion.id) ?? 0) : "Not included" }}
              </div>
              <v-slider
                :model-value="target(criterion.id) ?? 0"
                :min="0"
                :max="maxRank"
                :step="1"
                :ticks="ticks"
                show-ticks="always"
                thumb-label
                :value-format="({ value }) => levelText(value)"
                :aria-label="`Expected proficiency · ${criterionLabel(criterion)}`"
                :disabled="disabled || !included(criterion.id) || !levels.length"
                hide-details
                density="compact"
                color="primary"
                @update:model-value="setLevel(criterion.id, $event)" />
            </td>
          </tr>
          <tr v-if="!criteria.length">
            <td colspan="3" class="pa-4">No criteria available for this scale.</td>
          </tr>
        </tbody>
      </v-table>
      <section
        v-if="selected"
        aria-label="Selected criterion"
        class="criterion-details pa-4 border rounded">
        <h3>{{ criterionLabel(selected) }}</h3>
        <p class="text-body-small text-medium-emphasis">Definition {{ selected.revision }}</p>
        <p class="text-pre-wrap capability-wrap my-4">{{ selected.description }}</p>
        <v-btn
          variant="text"
          size="small"
          class="mb-4"
          :disabled="disabled"
          @click="emit('edit', selected.id)">
          Edit reusable definition
        </v-btn>
        <p v-if="!included(selected.id)" class="mb-4">
          Include this criterion to choose its expected level.
        </p>
        <fieldset class="pa-3">
          <legend>Expected proficiency</legend>
          <div
            v-for="level in levels"
            :key="level.rank"
            class="align-start d-flex ga-3 pa-3 mb-2 border rounded"
            :class="{ 'criterion-level--selected': target(selected.id) === level.rank }">
            <span>
              <strong>{{ level.label }}</strong>
              <span class="d-block text-pre-wrap capability-wrap">
                {{ selected.anchors.find((a) => a.rank === level.rank)?.text }}
              </span>
            </span>
          </div>
        </fieldset>
      </section>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import type { CapabilityCriterion, ProficiencyLevel } from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";
const props = defineProps<{
  criteria: CapabilityCriterion[];
  levels: ProficiencyLevel[];
  selections: Array<{ criterionId: number; targetRank: number | null }>;
  disabled: boolean;
}>();
const emit = defineEmits<{
  toggle: [id: number, on: boolean];
  target: [id: number, rank: number | null];
  edit: [id: number];
}>();
const selectedId = ref<number | null>(null);
const included = (id: number) => props.selections.some((s) => s.criterionId === id);
const target = (id: number) =>
  props.selections.find((s) => s.criterionId === id)?.targetRank ?? null;
const maxRank = computed(() => Math.max(1, ...props.levels.map((level) => level.rank)));
const ticks = computed(() =>
  Object.fromEntries([[0, "Not set"], ...props.levels.map((level) => [level.rank, level.label])])
);
function levelText(rank: number) {
  return rank === 0
    ? "Not set"
    : (props.levels.find((level) => level.rank === rank)?.label ?? "Unavailable level");
}
function includeCriterion(id: number, on: boolean) {
  if (props.disabled) return;
  selectedId.value = id;
  emit("toggle", id, on);
}
function setLevel(id: number, rank: number) {
  if (
    props.disabled ||
    !included(id) ||
    (rank !== 0 && !props.levels.some((level) => level.rank === rank))
  )
    return;
  selectedId.value = id;
  emit("target", id, rank === 0 ? null : rank);
}
const selected = computed(
  () => props.criteria.find((c) => c.id === selectedId.value) ?? props.criteria[0]
);
</script>

<style scoped>
[aria-label="Criteria workbench"] {
  --criteria-pane-height: max(280px, calc(100dvh - 230px));
}
.criteria-list td:first-child {
  border-inline-start: 3px solid transparent;
}
.criterion-current > td:first-child {
  border-inline-start-color: rgb(var(--v-theme-primary));
}
.criterion-level--selected {
  --v-border-color: var(--v-theme-primary);
  --v-border-opacity: 1;
}
.criteria-layout {
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(280px, 2fr);
  gap: 24px;
}
.criteria-list,
.criterion-details {
  min-width: 0;
}
.criterion-details {
  max-height: var(--criteria-pane-height);
  overflow: auto;
}
.criterion-name {
  min-width: 160px;
  overflow-wrap: anywhere;
}
.criterion-name .v-btn {
  height: auto;
  min-height: 36px;
  justify-content: flex-start;
  text-align: left;
}
.criterion-target {
  min-width: 240px;
  padding-top: 8px !important;
  padding-bottom: 12px !important;
}

@media (max-width: 959px) {
  [aria-label="Criteria workbench"] {
    --criteria-pane-height: 42vh;
  }
  .criteria-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .criterion-details {
    max-height: none;
  }
}
</style>
