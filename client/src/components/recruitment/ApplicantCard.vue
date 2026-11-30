<template>
  <v-card
    class="applicant-card pa-3"
    :class="{ dragging }"
    :draggable="draggable"
    role="button"
    tabindex="0"
    @dragstart="$emit('dragstart')"
    @dragend="$emit('dragend')"
    @click="$emit('open')"
    @keydown.enter.prevent="$emit('open')"
    @keydown.space.prevent="$emit('open')">
    <div class="d-flex align-center ga-3">
      <v-avatar class="text-label-small" color="primary" size="30">
        {{ initials(applicant) }}
      </v-avatar>
      <div class="applicant-name-wrap">
        <div class="text-body-medium font-weight-bold text-truncate">
          {{ applicant.firstName }} {{ applicant.lastName }}
        </div>
        <div
          class="applicant-role text-body-small text-medium-emphasis text-truncate"
          v-if="applicant.currentOrganisation || applicant.currentRole">
          {{ [applicant.currentRole, applicant.currentOrganisation].filter(Boolean).join(" · ") }}
        </div>
      </div>
      <div
        v-if="$slots.actions"
        class="ml-auto align-self-start flex-shrink-0"
        data-test="card-actions"
        @click.stop
        @keydown.stop
        @dragstart.stop.prevent>
        <slot name="actions" />
      </div>
    </div>
    <div class="d-flex flex-column mt-2 pt-2" v-if="scores">
      <div class="d-flex align-baseline justify-space-between ga-2">
        <span class="text-label-small text-medium-emphasis">Technical</span>
        <span
          class="score-value text-body-small font-weight-bold"
          :class="scoreToneClass(scores.technical)">
          {{ formatScore(scores.technical) }}
        </span>
      </div>
      <div class="d-flex align-baseline justify-space-between ga-2">
        <span class="text-label-small text-medium-emphasis">Soft-skills</span>
        <span
          class="score-value text-body-small font-weight-bold"
          :class="scoreToneClass(scores.softSkills)">
          {{ formatScore(scores.softSkills) }}
        </span>
      </div>
    </div>
    <div class="d-flex flex-wrap ga-1 mt-2" v-if="chips.length">
      <v-chip
        v-for="chip in chips"
        :key="chip.label"
        size="x-small"
        :color="chip.color"
        variant="tonal">
        <v-icon v-if="chip.icon" :icon="chip.icon" size="12" class="mr-1" />
        {{ chip.label }}
      </v-chip>
    </div>
  </v-card>
</template>

<script setup lang="ts">
import type { Applicant } from "@nlistly/shared";
import { initials } from "@/lib/recruitment/applicantDisplay";

withDefaults(
  defineProps<{
    applicant: Applicant;
    stageName: string;
    dragging?: boolean;
    draggable?: boolean;
    interviewType?: "technical" | "soft-skills";
    interviewLabel?: string;
    chips: { label: string; color: string; icon?: string }[];
    scores?: { technical: number | null; softSkills: number | null };
  }>(),
  {
    dragging: false,
    draggable: true,
    interviewType: undefined,
    interviewLabel: undefined,
    scores: undefined,
  }
);

function formatScore(value: number | null | undefined): string {
  return value == null ? "-" : `${value.toFixed(1)} / 5`;
}

function scoreToneClass(value: number | null | undefined): string {
  if (value == null) return "text-medium-emphasis";
  if (value < 2.5) return "text-error";
  if (value > 3.5) return "text-success";
  return "";
}

defineEmits<{
  open: [];
  dragstart: [];
  dragend: [];
}>();
</script>

<style scoped>
.applicant-card {
  cursor: grab;
  user-select: none;
}

.applicant-card.dragging {
  opacity: 0.45;
}
.applicant-card[draggable="false"] {
  cursor: pointer;
}

.applicant-name-wrap {
  flex: 1 1 auto;
  min-width: 0;
}

.applicant-role {
  max-width: 160px;
}
.score-value {
  font-variant-numeric: tabular-nums;
}
</style>
