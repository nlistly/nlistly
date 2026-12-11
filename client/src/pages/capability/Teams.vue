<template>
  <notice-message v-if="!appointed" type="info">
    This team is outside your current reporting or department scope.
  </notice-message>
  <template v-else>
    <notice-message v-if="error" type="error">{{ error }}</notice-message>
    <loading-indicator v-if="loading" />
    <v-card v-else class="mb-4">
      <template #title>Team insights</template>
      <v-card-text>
        <v-select
          :model-value="Number(route.params.teamId)"
          label="Team"
          :items="teams"
          item-title="name"
          item-value="id"
          density="compact"
          variant="outlined"
          hide-details
          @update:model-value="selectTeam" />
        <details class="mt-3 text-body-medium text-medium-emphasis">
          <summary class="cursor-pointer">Which teams and employees are included?</summary>
          <p class="mt-2">
            You can view teams in your department scope and teams with an active direct or indirect
            report. Administrators can view every team. Each report covers all active employees in
            the team, including those without a job role.
          </p>
        </details>
      </v-card-text>
    </v-card>
    <template v-if="team">
      <CapabilityReportSummary :team="team" />
      <CapabilityMatrix :team="team" />
    </template>
  </template>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { CapabilityTeam, CapabilityTeamSummary } from "@nlistly/shared";
import {
  capabilityRequest,
  capabilityError,
  useCapability,
} from "@/composables/capability/useCapability";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import CapabilityMatrix from "@/components/capability/CapabilityMatrix.vue";
import CapabilityReportSummary from "@/components/capability/CapabilityReportSummary.vue";

const route = useRoute();
const router = useRouter();
const capability = useCapability();
const teams = ref<CapabilityTeamSummary[]>([]);
const team = ref<CapabilityTeam | null>(null);
const loading = ref(false);
const error = ref("");
const appointed = computed(
  () =>
    capability?.contextCurrent.value &&
    /^[1-9]\d*$/.test(String(route.params.teamId)) &&
    capability.context.value?.teamIds.includes(Number(route.params.teamId)) === true
);
let generation = 0;
function selectTeam(value: number | null) {
  if (value && teams.value.some((t) => t.id === value))
    void router.push(`/capability/teams/${value}`);
}
async function load() {
  const request = ++generation;
  team.value = null;
  teams.value = [];
  if (!appointed.value) return;
  const id = route.params.teamId;
  loading.value = true;
  error.value = "";
  try {
    const list = await capabilityRequest<CapabilityTeamSummary[]>("/teams");
    if (request !== generation) return;
    teams.value = list.filter((t) => capability?.context.value?.teamIds.includes(t.id));
    if (!list.some((t) => String(t.id) === id))
      throw new Error(
        "This team is no longer in your reporting or department scope. Reopen Capability to refresh your available teams."
      );
    const result = await capabilityRequest<CapabilityTeam>(`/teams/${id}`);
    if (request === generation && appointed.value) team.value = result;
  } catch (cause) {
    if (request === generation) error.value = capabilityError(cause);
  } finally {
    if (request === generation) loading.value = false;
  }
}
watch([() => route.params.teamId, appointed], load, { immediate: true });
onBeforeUnmount(() => {
  generation++;
});
</script>
