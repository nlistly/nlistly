<template>
  <section
    :id="`team-members-${team.id}`"
    :aria-label="`Members of ${team.name}`"
    class="team-members bg-surface pa-3 pa-sm-4">
    <h3 class="text-title-medium font-weight-bold mt-0 mb-2">Current team members</h3>
    <v-alert v-if="error" type="error" variant="tonal">
      {{ error }}
      <template #append>
        <v-btn variant="text" size="small" @click="load">Retry</v-btn>
      </template>
    </v-alert>
    <v-data-table
      v-else
      :headers="headers"
      :items="members ?? []"
      :loading="members === null"
      :items-per-page="10"
      :hide-default-footer="!members || members.length <= 10"
      item-value="id"
      density="compact"
      :mobile="false"
      loading-text="Loading team members…"
      no-data-text="No current members in this team.">
      <template #[`item.title`]="{ item }">{{ item.title || "—" }}</template>
    </v-data-table>
  </section>
</template>

<script setup lang="ts">
import { onScopeDispose, ref, watch } from "vue";
import type { TeamDirectoryMember, TeamManagementRow } from "@nlistly/shared";

const props = defineProps<{ team: TeamManagementRow }>();
const headers = [
  {
    title: "Name",
    key: "name",
    value: (member: TeamDirectoryMember) => `${member.firstName} ${member.lastName}`.trim(),
  },
  { title: "Job title", key: "title" },
];
const members = ref<TeamDirectoryMember[] | null>(null);
const error = ref("");
let request: AbortController | undefined;

async function load() {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  members.value = null;
  error.value = "";
  try {
    const response = await fetch(`/api/teams/${props.team.id}/members`, {
      signal: controller.signal,
    });
    if (!response.ok) throw new Error();
    const rows: TeamDirectoryMember[] = await response.json();
    if (!controller.signal.aborted) members.value = rows;
  } catch {
    if (!controller.signal.aborted) error.value = "Unable to load team members.";
  }
}

watch(() => props.team.id, load, { immediate: true });
onScopeDispose(() => request?.abort());
</script>

<style scoped>
.team-members {
  contain: inline-size;
  border-inline-start: 4px solid rgb(var(--v-theme-primary));
}
.team-members :deep(td) {
  overflow-wrap: anywhere;
}
</style>
