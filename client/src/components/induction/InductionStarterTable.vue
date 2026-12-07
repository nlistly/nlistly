<template>
  <v-data-table-server
    v-model:page="page"
    :items-per-page="20"
    :items-per-page-options="[20]"
    :headers="headers"
    :items="result.items"
    :items-length="result.total"
    :loading="loading"
    no-data-text="No starters found">
    <template #[`item.starterName`]="{ item }">
      <router-link :to="`/induction/${item.id}`">{{ item.starterName }}</router-link>
    </template>
    <template #[`item.source`]="{ item }">
      {{
        item.source.kind === "manual"
          ? "Manual enrolment"
          : item.source.rarLink?.trim()
            ? item.source.rarLink
            : "Recruitment"
      }}
    </template>
    <template #[`item.cohort.name`]="{ item }">
      <template v-if="item.cohort">{{ item.cohort.name }}</template>
      <slot v-else name="unassigned" :starter="item" />
    </template>
    <template #[`item.activePhase`]="{ item }">
      {{ inductionPhaseLabels[item.activePhase] }}
    </template>
    <template #[`item.lifecycle`]="{ item }">
      <v-chip size="small">{{ item.lifecycle }}</v-chip>
    </template>
    <template #[`item.progress`]="{ item }">
      <span>{{ item.progress.pending }} pending</span>
    </template>
  </v-data-table-server>
</template>

<script setup lang="ts">
import { inductionPhaseLabels, type InductionPage, type InductionSummary } from "@nlistly/shared";
defineProps<{ result: InductionPage<InductionSummary>; loading: boolean }>();
const page = defineModel<number>("page", { required: true });
const headers = [
  ["Name", "starterName"],
  ["Source", "source"],
  ["Department", "orgUnit.name"],
  ["Team", "team.name"],
  ["Cohort", "cohort.name"],
  ["Start date", "dates.plannedEmploymentStartDate"],
  ["Status", "lifecycle"],
  ["Active phase", "activePhase"],
  ["Checklist progress", "progress"],
].map(([title, key]) => ({ title, key, sortable: false }));
</script>
