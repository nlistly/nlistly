<template>
  <section ref="root" class="capability-report-summary mb-6">
    <h3>Public qualification coverage</h3>
    <p class="my-2">Team {{ team.team.name }}</p>
    <v-row :gap="16" class="mb-4">
      <v-col v-for="tile in coverageTiles" :key="tile.label" cols="1/2" lg="1/5">
        <v-card class="pa-4 h-100">
          <p :aria-label="`${tile.label}: ${tile.value}`" class="d-flex flex-column-reverse ga-2">
            <span class="text-body-small text-medium-emphasis">{{ tile.label }}:</span>
            <strong class="text-headline-medium">{{ tile.value }}</strong>
          </p>
        </v-card>
      </v-col>
    </v-row>
    <details class="mb-4" data-test="team-activity">
      <summary class="cursor-pointer">Activity</summary>
      <p class="my-2">{{ activityScope }}</p>
      <v-row :gap="16">
        <v-col v-for="group in activity" :key="group.title" cols="12" md="6">
          <h4>{{ group.title }}</h4>
          <dl>
            <div v-for="row in group.rows" :key="row.label" class="d-flex flex-wrap ga-2 my-1">
              <dt>{{ row.label }}:</dt>
              <dd>{{ row.value }}</dd>
            </div>
          </dl>
        </v-col>
      </v-row>
      <p class="mt-2">{{ acceptedActions }}</p>
    </details>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import type { CapabilityTeam } from "@nlistly/shared";
import { capabilityStateLabel } from "@/lib/capability/capabilityDisplay";
import { protectedCountText } from "@/lib/capability/capabilityReport";

const props = defineProps<{ team: CapabilityTeam }>();
const coverageTiles = computed(() => [
  { label: "Active employees", value: props.team.coverage.activeEmployees },
  { label: "With a role", value: props.team.coverage.withRole },
  {
    label: "Exact required qualification recognised",
    value: props.team.coverage.requiredQualificationRecognised,
  },
  {
    label: "Required qualification not recorded",
    value: props.team.coverage.requiredQualificationNotRecorded,
  },
  { label: "No role assigned", value: props.team.coverage.roleless },
]);
const activityScope =
  "All-time activity for the current active team. Counts are shown in bands. Some counts are hidden to protect individual activity.";
const acceptedActions = "Accepted actions include planned, in-progress and completed actions.";
const activity = computed(() =>
  [
    { title: "Reviews", counts: props.team.workflow.reviews },
    { title: "Development actions", counts: props.team.workflow.actions },
  ].map(({ title, counts }) => ({
    title,
    rows: Object.entries(counts).map(([state, count]) => ({
      label: state === "acceptedTotal" ? "Accepted actions" : capabilityStateLabel(state),
      value: protectedCountText(count),
    })),
  }))
);
const root = ref<HTMLElement | null>(null);
</script>
