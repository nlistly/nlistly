<template>
  <v-data-table-server
    v-model:page="page"
    :items-per-page="20"
    :items-per-page-options="[20]"
    :headers="cohortMembers ? memberHeaders : headers"
    :items="result.items"
    :items-length="result.total"
    :loading="loading"
    no-data-text="No starters found">
    <template #[`item.starterName`]="{ item }">
      <router-link v-if="cohortMembers" :to="`/induction/${item.id}`">
        {{ item.starterName }}
      </router-link>
      <v-btn v-else v-bind="recordButtonProps" @click="router.push(`/induction/${item.id}`)">
        <span class="text-wrap text-break">{{ item.starterName }}</span>
      </v-btn>
    </template>
    <template #[`item.source`]="{ item }">
      <template v-if="item.source.kind === 'manual'">Manual enrolment</template>
      <v-btn
        v-else-if="!cohortMembers && item.source.rarId && item.source.rarLink?.trim()"
        v-bind="recordButtonProps"
        @click="router.push(`/rar/${item.source.rarId}`)">
        <span class="text-wrap text-break">{{ item.source.rarLink }}</span>
      </v-btn>
      <template v-else>{{ item.source.rarLink?.trim() || "Recruitment" }}</template>
    </template>
    <template #[`item.cohort.name`]="{ item }">
      <template v-if="item.cohort">{{ item.cohort.name }}</template>
      <slot v-else name="unassigned" :starter="item" />
    </template>
    <template #[`item.activePhase`]="{ item }">
      {{ inductionPhaseLabels[item.activePhase] }}
    </template>
    <template #[`item.lifecycle`]="{ item }">
      <v-chip v-if="cohortMembers" size="small">{{ item.lifecycle }}</v-chip>
      <InductionLifecycleChip v-else :lifecycle="item.lifecycle" />
    </template>
    <template #[`item.progress`]="{ item }">
      <v-chip
        v-if="!cohortMembers && item.progress.pending > 0"
        size="small"
        variant="flat"
        color="amber"
        class="font-weight-bold">
        {{ item.progress.pending }} pending
      </v-chip>
      <span v-else>{{ item.progress.pending }} pending</span>
    </template>
  </v-data-table-server>
</template>

<script setup lang="ts">
import { useRouter } from "vue-router";
import { inductionPhaseLabels, type InductionPage, type InductionSummary } from "@nlistly/shared";
import InductionLifecycleChip from "./InductionLifecycleChip.vue";
defineProps<{
  result: InductionPage<InductionSummary>;
  loading: boolean;
  cohortMembers?: boolean;
}>();
const router = useRouter();
const page = defineModel<number>("page", { required: true });
const recordButtonProps = {
  type: "button",
  variant: "tonal",
  color: "primary",
  size: "small",
  height: "auto",
  minHeight: 28,
  class: "py-1",
} as const;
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
const memberHeaders = headers.filter(({ key }) => key !== "cohort.name");
</script>
