<template>
  <page-header title="Teams" subtitle="View teams, their departments and current members." />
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
      v-model:expanded="expanded"
      :headers="headers"
      :items="filteredData"
      :item-value="teamKey"
      :row-props="{ class: 'subtable-parent-row' }"
      :expand-on-click="canViewMembers"
      expand-strategy="single"
      mobile-breakpoint="sm"
      @update:current-items="checkVisibleTeams"
      :items-per-page="10"
      density="comfortable"
      hover>
      <template #[`item.name`]="{ item }">
        <TableRowExpandButton
          v-if="canViewMembers"
          :label="item.name"
          :expanded="expanded.includes(teamKey(item))"
          :controls="`team-members-${item.id}`" />
        <template v-else>{{ item.name }}</template>
      </template>
      <template #[`item.actions`]="{ item }">
        <v-btn
          v-if="canWrite && item.canManage && units.length"
          size="small"
          color="primary"
          @click.stop="edit(item)">
          Edit
        </v-btn>
      </template>
      <template #expanded-row="{ item, columns }">
        <tr v-if="canViewMembers">
          <td :colspan="columns.length" class="pa-0">
            <TeamMemberTable :key="item.id" :team="item" />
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
import { computed, ref, watch } from "vue";
import type { TeamManagementData, TeamManagementRow, TeamDepartmentChoice } from "@nlistly/shared";
import TeamMemberTable from "@/components/organisation/TeamMemberTable.vue";
import TableRowExpandButton from "@/components/common/TableRowExpandButton.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";

type Team = TeamManagementRow;
const { can, sessionRevision, employeeId, role } = useCurrentUser();
const canView = computed(() => can("view:teams"));
const canViewMembers = computed(() => can("view:org"));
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
const expanded = ref<string[]>([]);
function teamKey(team: Team) {
  return String(team.id);
}
function checkVisibleTeams(items: { value: string }[]) {
  if (expanded.value.length && !items.some((item) => item.value === expanded.value[0])) {
    expanded.value = [];
  }
}
const headers = computed(() => [
  { title: "Name", key: "name" },
  { title: "Department", key: "orgUnitName" },
  ...(canWrite.value && units.value.length && teams.value.some((team) => team.canManage)
    ? [
        {
          title: "Actions",
          key: "actions",
          sortable: false,
          align: "end" as const,
          fixed: "end" as const,
        },
      ]
    : []),
]);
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
let session: AbortController;
async function load(signal: AbortSignal) {
  if (!canView.value) return;
  loading.value = true;
  pageError.value = "";
  try {
    const response = await fetch("/api/teams", { signal });
    if (!response.ok)
      throw new Error(
        response.status === 403 ? "Team viewing access required." : "Unable to load teams."
      );
    const result = (await response.json()) as TeamManagementData;
    if (signal.aborted) return;
    units.value = result.departments;
    teams.value = result.teams;
  } catch (error) {
    if (signal.aborted) return;
    teams.value = [];
    units.value = [];
    pageError.value = error instanceof Error ? error.message : "Unable to load teams.";
  } finally {
    if (!signal.aborted) loading.value = false;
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
  const { signal } = session;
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
    if (signal.aborted) return;
    showConfirm.value = false;
    showForm.value = false;
    await load(signal);
    if (!signal.aborted && pageError.value)
      pageError.value = `The change was saved, but the team list could not be refreshed. ${pageError.value}`;
  } catch (error) {
    if (!signal.aborted)
      confirmError.value = error instanceof Error ? error.message : "Unable to update team.";
  } finally {
    if (!signal.aborted) busy.value = false;
  }
}
watch(
  [sessionRevision, employeeId, role],
  (_, __, onCleanup) => {
    session = new AbortController();
    const controller = session;
    onCleanup(() => controller.abort());
    expanded.value = [];
    teams.value = [];
    units.value = [];
    showForm.value = false;
    showConfirm.value = false;
    busy.value = false;
    loading.value = false;
    pageError.value = "";
    if (canView.value) void load(controller.signal);
  },
  { immediate: true }
);
</script>
