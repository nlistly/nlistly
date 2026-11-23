<template>
  <page-header title="Teams" subtitle="View teams and their departments." />
  <notice-message type="error" v-if="pageError">{{ pageError }}</notice-message>
  <loading-indicator v-if="loading" />

  <v-card v-else-if="canView">
    <template #append>
      <v-btn v-if="canWrite && units.length" color="secondary" size="small" @click="edit(null)">
        Add team
      </v-btn>
    </template>

    <v-card-text>
      <v-row class="align-center" density="compact">
        <v-col cols="12">
          <v-text-field
            v-model="search"
            label="Search"
            prepend-inner-icon="mdi-magnify"
            density="compact" />
        </v-col>
      </v-row>
      <v-btn color="warning" size="small" @click="clearFilters">Clear filters</v-btn>
      <p class="text-medium-emphasis text-body-medium mx-0 my-3 pa-0">
        Showing {{ filteredData.length }} of {{ teams.length }} teams
      </p>
    </v-card-text>

    <v-data-table
      v-model:sort-by="sortBy"
      :headers="headers"
      :items="filteredData"
      item-value="id"
      :items-per-page="10"
      density="comfortable"
      hover>
      <template #item="{ item }">
        <tr>
          <td>{{ item.name }}</td>
          <td>{{ item.orgUnitName }}</td>
          <td class="text-right text-no-wrap">
            <v-btn
              v-if="canWrite && item.canManage && units.length"
              size="small"
              color="primary"
              @click="edit(item)">
              Edit
            </v-btn>
          </td>
        </tr>
      </template>

      <template #no-data>
        <div class="text-center py-10">
          <p class="text-body-large">No results.</p>
          <v-btn class="mt-2" color="warning" @click="clearFilters">Clear filters</v-btn>
        </div>
      </template>
    </v-data-table>
  </v-card>

  <v-dialog v-if="canManageSelection" v-model="showForm" max-width="560" :persistent="busy">
    <v-card>
      <v-card-title>{{ editingId === null ? "Add Team" : "Edit Team" }}</v-card-title>
      <v-form @submit.prevent="requestSave">
        <v-card-text>
          <notice-message v-if="dialogError" type="error">{{ dialogError }}</notice-message>
          <v-text-field v-model="name" label="Name" :maxlength="150" required :disabled="busy" />
          <v-autocomplete
            v-model="orgUnitId"
            :items="units"
            item-title="name"
            item-value="id"
            label="Department"
            required
            :disabled="busy" />
        </v-card-text>
        <v-card-actions class="px-4 pb-4">
          <v-btn
            v-if="editingId !== null"
            variant="tonal"
            color="error"
            :disabled="busy"
            @click="requestDelete">
            Delete
          </v-btn>
          <v-spacer />
          <v-btn variant="tonal" :disabled="busy" @click="showForm = false">Cancel</v-btn>
          <v-btn variant="tonal" color="success" :disabled="busy" type="submit">Save</v-btn>
        </v-card-actions>
      </v-form>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-if="canManageSelection"
    v-model="showConfirm"
    :title="pendingAction === 'delete' ? 'Delete Team?' : 'Save Team?'"
    :message="confirmMessage"
    :confirm-label="pendingAction === 'delete' ? 'Delete' : 'Save'"
    :confirm-color="pendingAction === 'delete' ? 'error' : 'primary'"
    :loading="busy"
    :error="confirmError"
    @confirm="commit" />
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { TeamManagementData, TeamManagementRow, TeamDepartmentChoice } from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";

type Team = TeamManagementRow;
const { can } = useCurrentUser();
const canView = computed(() => can("view:teams"));
const canWrite = computed(() => can("manage:teams"));
const teams = ref<Team[]>([]);
const units = ref<TeamDepartmentChoice[]>([]);
const orgUnitId = ref<number | null>(null);
const loading = ref(false);
const pageError = ref("");
const search = ref<string | null>("");
const filteredData = computed(() => {
  const term = (search.value ?? "").trim().toLowerCase();
  return teams.value.filter((team) =>
    `${team.name} ${team.orgUnitName ?? ""}`.toLowerCase().includes(term)
  );
});
const headers: Array<
  { title: string; key: string } | { title: string; key: string; sortable: false; fixed: "end" }
> = [
  { title: "Name", key: "name" },
  { title: "Department", key: "orgUnitName" },
  { title: "Actions", key: "actions", sortable: false, fixed: "end" },
];
const sortBy = ref<Array<{ key: string; order: "asc" | "desc" }>>([{ key: "name", order: "asc" }]);
const showForm = ref(false);
const editingId = ref<number | null>(null);
const canManageSelection = computed(
  () =>
    canWrite.value &&
    units.value.length > 0 &&
    (editingId.value === null ||
      teams.value.some((team) => team.id === editingId.value && team.canManage))
);
const name = ref("");
const dialogError = ref("");
const showConfirm = ref(false);
const pendingAction = ref<"save" | "delete">("save");
const busy = ref(false);
const confirmError = ref("");
const confirmMessage = computed(() =>
  pendingAction.value === "delete"
    ? `“${name.value}” will be removed permanently. Linked records may prevent deletion.`
    : `Save “${name.value.trim()}”?`
);
function clearFilters() {
  search.value = "";
}
async function load() {
  if (!canView.value) return;
  loading.value = true;
  pageError.value = "";
  try {
    const response = await fetch("/api/teams");
    if (!response.ok)
      throw new Error(
        response.status === 403 ? "Team viewing access required." : "Unable to load teams."
      );
    const result = (await response.json()) as TeamManagementData;
    units.value = result.departments;
    teams.value = result.teams;
  } catch (error) {
    teams.value = [];
    units.value = [];
    pageError.value = error instanceof Error ? error.message : "Unable to load teams.";
  } finally {
    loading.value = false;
  }
}
function edit(team: Team | null) {
  if (!canWrite.value || !units.value.length || (team && !team.canManage) || busy.value) return;
  editingId.value = team?.id ?? null;
  name.value = team?.name ?? "";
  orgUnitId.value = team?.orgUnitId ?? null;
  dialogError.value = "";
  confirmError.value = "";
  showForm.value = true;
}
function requestSave() {
  if (!canManageSelection.value || busy.value) return;
  if (!units.value.some((unit) => unit.id === orgUnitId.value)) {
    dialogError.value = "Choose a department.";
    return;
  }
  if (!name.value.trim() || name.value.trim().length > 150) {
    dialogError.value = "Enter a team name of 1–150 characters.";
    return;
  }
  dialogError.value = "";
  pendingAction.value = "save";
  confirmError.value = "";
  showConfirm.value = true;
}
function requestDelete() {
  if (!canManageSelection.value || busy.value || editingId.value === null) return;
  pendingAction.value = "delete";
  confirmError.value = "";
  showConfirm.value = true;
}
async function commit() {
  if (!canManageSelection.value || busy.value) return;
  busy.value = true;
  confirmError.value = "";
  try {
    const deleting = pendingAction.value === "delete";
    const response = await fetch(
      `/api/teams${editingId.value === null ? "" : `/${editingId.value}`}`,
      {
        method: deleting ? "DELETE" : editingId.value === null ? "POST" : "PATCH",
        ...(deleting
          ? {}
          : {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: name.value.trim(), orgUnitId: orgUnitId.value }),
            }),
      }
    );
    if (!response.ok) {
      const result = (await response.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(typeof result?.error === "string" ? result.error : "Unable to update team.");
    }
    showConfirm.value = false;
    showForm.value = false;
    await load();
    if (pageError.value)
      pageError.value = `The change was saved, but the team list could not be refreshed. ${pageError.value}`;
  } catch (error) {
    confirmError.value = error instanceof Error ? error.message : "Unable to update team.";
  } finally {
    busy.value = false;
  }
}
onMounted(load);
</script>
