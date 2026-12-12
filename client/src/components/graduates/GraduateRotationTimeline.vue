<template>
  <section aria-labelledby="graduate-timeline-title">
    <div class="d-flex flex-wrap align-center justify-space-between ga-2">
      <h3 id="graduate-timeline-title" class="ma-0 text-title-medium font-weight-bold">
        Rotation timeline
      </h3>
      <div class="d-flex align-center ga-2 text-body-small text-medium-emphasis">
        <v-progress-linear
          class="rotation-progress d-none d-sm-block"
          color="success"
          :model-value="completedCount"
          :max="graduate.rotations.length"
          :chunk-count="graduate.rotations.length"
          :chunk-gap="2"
          height="4"
          rounded
          aria-hidden="true" />
        <span>{{ completedCount }} of {{ graduate.rotations.length }} completed</span>
      </div>
    </div>
    <v-timeline
      class="mt-4 mb-2"
      role="list"
      density="compact"
      side="end"
      align="start"
      truncate-line="both"
      fill-dot
      size="small">
      <v-timeline-item
        v-for="rotation in graduate.rotations"
        :key="rotation.id"
        role="listitem"
        width="100%"
        min-width="0"
        dot-color="surface-light">
        <template #icon>
          <span
            aria-hidden="true"
            class="d-flex align-center justify-center w-100 h-100 rounded-circle text-label-medium"
            :class="{
              'border border-primary font-weight-bold': rotation.id === preferredRotationId,
            }">
            {{ rotation.position }}
          </span>
        </template>
        <details
          :id="`rotation-${rotation.id}`"
          class="rotation rounded-lg"
          :class="{ 'border-primary': rotation.id === preferredRotationId }"
          :open="rotation.id === preferredRotationId">
          <summary
            class="d-flex align-center justify-space-between ga-2 pa-3 rounded-lg cursor-pointer">
            <span>
              <span class="d-flex flex-wrap align-center ga-2">
                <span class="text-title-small font-weight-bold">
                  <span class="d-sr-only">{{ `Rotation ${rotation.position}. ` }}</span>
                  {{ rotation.title }}
                </span>
                <v-chip
                  size="small"
                  :color="
                    rotation.completedAt ? 'success' : rotation.startedAt ? 'primary' : undefined
                  ">
                  <span class="rotation-state-label text-high-emphasis">
                    {{
                      rotation.completedAt ? "Completed" : rotation.startedAt ? "Active" : "Planned"
                    }}
                  </span>
                </v-chip>
              </span>
              <span class="d-block text-body-small text-medium-emphasis mt-1">
                <span class="d-sr-only">{{ "Planned dates " }}</span>
                {{ plannedDates(rotation) }}
              </span>
            </span>
            <v-icon class="rotation-chevron flex-shrink-0" icon="mdi-chevron-down" size="small" />
          </summary>
          <div class="mx-3 pb-3 pt-3 border-t">
            <dl class="rotation-fields ma-0 text-body-medium">
              <div>
                <dt class="text-body-small text-medium-emphasis">Placement</dt>
                <dd class="ma-0">
                  {{ rotation.leadId === null ? "Unassigned" : placementLabel(rotation) }}
                </dd>
              </div>
              <div>
                <dt class="text-body-small text-medium-emphasis">Rotation lead</dt>
                <dd class="ma-0">
                  {{ rotation.leadId === null ? "Unassigned" : leadLabel(rotation) }}
                </dd>
              </div>
              <div>
                <dt class="text-body-small text-medium-emphasis">Template duration</dt>
                <dd class="ma-0">
                  {{ rotation.months }} {{ rotation.months === 1 ? "month" : "months" }}
                </dd>
              </div>
              <div v-if="rotation.startedAt">
                <dt class="text-body-small text-medium-emphasis">Started</dt>
                <dd class="ma-0">{{ new Date(rotation.startedAt).toLocaleDateString() }}</dd>
              </div>
              <div v-if="rotation.completedAt">
                <dt class="text-body-small text-medium-emphasis">Completed</dt>
                <dd class="ma-0">{{ new Date(rotation.completedAt).toLocaleDateString() }}</dd>
              </div>
            </dl>
            <p
              v-if="graduate.placementDueRotationId === rotation.id"
              class="d-flex align-start ga-2 mt-3 mb-0 text-body-small">
              <v-icon icon="mdi-calendar-alert" size="small" />
              Assign a placement and lead before this rotation starts.
            </p>
            <slot :rotation="rotation" />
          </div>
        </details>
      </v-timeline-item>
    </v-timeline>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import type { GraduateRotation, GraduateSummary } from "@nlistly/shared";

const props = defineProps<{
  graduate: GraduateSummary;
  preferredRotationId: number | null;
  placementLabel: (rotation: GraduateRotation) => string;
  leadLabel: (rotation: GraduateRotation) => string;
}>();
defineSlots<{ default(props: { rotation: GraduateRotation }): unknown }>();
const completedCount = computed(
  () => props.graduate.rotations.filter((row) => row.completedAt).length
);
const calendar = new Intl.DateTimeFormat("en-AU", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
function plannedDates({ startsOn, endsOn }: GraduateRotation) {
  return calendar.formatRange(new Date(startsOn), new Date(endsOn));
}
</script>

<style scoped>
.rotation-progress {
  width: 2.5rem;
}
.rotation {
  border: thin solid transparent;
  overflow-wrap: anywhere;
}
.v-theme--morph .v-chip--variant-flat .rotation-state-label {
  color: inherit;
}
.rotation[open] {
  border-color: rgba(var(--v-border-color), var(--v-border-opacity));
}
.rotation.border-primary {
  background: rgba(var(--v-theme-primary), 0.05);
}
.rotation summary::-webkit-details-marker {
  display: none;
}
.rotation[open] > summary .rotation-chevron {
  transform: rotate(180deg);
}
.rotation-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
</style>
