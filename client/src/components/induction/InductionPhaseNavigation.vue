<template>
  <v-card
    tag="nav"
    aria-label="Induction record"
    variant="flat"
    border
    rounded="lg"
    class="pa-2 pa-md-3">
    <h2 class="text-title-medium font-weight-bold px-2 mt-0 mb-1 mb-md-2">Induction phases</h2>
    <v-tabs
      v-model="selected"
      aria-label="Induction data"
      :direction="mdAndUp ? 'vertical' : 'horizontal'"
      :aria-orientation="mdAndUp ? 'vertical' : 'horizontal'"
      hide-slider
      :show-arrows="false"
      class="phase-tabs h-auto"
      :class="{ 'compact-tabs': !mdAndUp }">
      <v-tab
        v-for="{ phase, pending, resolved, total } in phaseItems"
        :id="`${tabsId}-tab-${phase}`"
        :key="phase"
        :aria-controls="`${tabsId}-panel-${phase}`"
        :value="phase"
        :color="selected === phase ? 'primary' : undefined"
        :variant="selected === phase ? 'tonal' : 'text'"
        height="auto"
        min-width="0"
        rounded="lg"
        class="phase-tab py-1 py-md-2 px-1 px-sm-2 px-md-3 text-start"
        @focus="selected = phase">
        <span class="d-flex flex-wrap align-center justify-space-between ga-1">
          <span class="phase-name text-label-medium text-md-title-small font-weight-bold">
            {{ inductionPhaseLabels[phase] }}
          </span>
          <v-chip v-if="activePhase === phase" size="x-small" color="primary" variant="outlined">
            Active
          </v-chip>
        </span>
        <span class="phase-progress mt-1">
          <span class="text-body-small text-medium-emphasis text-no-wrap">
            {{ pending }} pending
          </span>
          <v-progress-linear
            aria-hidden="true"
            :model-value="resolved"
            :max="Math.max(1, total)"
            height="4"
            rounded
            :color="selected === phase ? 'primary' : 'secondary'" />
        </span>
        <span class="d-sr-only">
          {{ total ? `${resolved} of ${total} resolved` : "No assigned items" }}
        </span>
      </v-tab>
      <v-tab
        v-for="tab in recordTabs"
        :id="`${tabsId}-tab-${tab.value}`"
        :key="tab.value"
        :aria-controls="`${tabsId}-panel-${tab.value}`"
        :value="tab.value"
        :prepend-icon="tab.icon"
        :color="selected === tab.value ? 'primary' : undefined"
        :variant="selected === tab.value ? 'tonal' : 'text'"
        min-width="0"
        rounded="lg"
        height="36"
        class="record-tab justify-start"
        @focus="selected = tab.value">
        {{ tab.label }}
      </v-tab>
    </v-tabs>
  </v-card>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useDisplay } from "vuetify";
import {
  INDUCTION_PHASES,
  inductionPhaseLabels,
  type InductionDetail,
  type InductionPhase,
} from "@nlistly/shared";

const props = defineProps<{
  activePhase: InductionPhase;
  progress: InductionDetail["phaseProgress"];
  tabsId: string;
}>();
const selected = defineModel<InductionPhase | "notes" | "history" | null>({ required: true });
const { mdAndUp } = useDisplay();
const phaseItems = computed(() =>
  INDUCTION_PHASES.map((phase) => {
    const { pending, done, notApplicable } = props.progress[phase];
    const resolved = done + notApplicable;
    return { phase, pending, resolved, total: pending + resolved };
  })
);
const recordTabs = [
  { value: "notes", label: "Notes", icon: "mdi-note-text-outline" },
  { value: "history", label: "History", icon: "mdi-history" },
] as const;
</script>

<style scoped>
.phase-tabs :deep(.v-slide-group__content) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
}
.phase-tabs :deep(.v-slide-group__content)::after {
  content: "";
  grid-column: 1 / -1;
  order: 1;
  margin-block: 4px;
  border-top: thin solid rgba(var(--v-border-color), var(--v-border-opacity));
}
.phase-tab {
  border: thin solid transparent;
}
.phase-tab[aria-selected="true"] {
  border-color: rgba(var(--v-theme-primary), 0.45);
}
.phase-tab :deep(.v-btn__content) {
  display: block;
  flex: 1 1 0;
  min-width: 0;
  white-space: normal;
}
.phase-name {
  overflow-wrap: anywhere;
}
.phase-progress {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.phase-progress .v-progress-linear {
  width: 40%;
}
.record-tab {
  order: 2;
}
.compact-tabs :deep(.v-slide-group__content) {
  flex: 1 1 0;
  min-width: 0;
  grid-template-columns: repeat(6, minmax(0, 1fr));
}
.compact-tabs .phase-tab {
  grid-column: span 2;
}
.compact-tabs .record-tab {
  grid-column: span 3;
}
.compact-tabs .phase-progress {
  display: grid;
  gap: 4px;
}
.compact-tabs .v-progress-linear {
  width: 100%;
}
</style>
