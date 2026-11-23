<template>
  <page-header title="RAR's" subtitle="Manage recruitment activity requests." />
  <notice-message type="error" v-if="pageError">{{ pageError }}</notice-message>
  <loading-indicator v-if="loading" />

  <v-card v-else>
    <template #append>
      <v-btn color="secondary" size="small" @click="startNewRar">Create RAR</v-btn>
    </template>

    <v-card-text>
      <v-row class="align-center" density="compact">
        <v-col cols="12" sm="3">
          <v-text-field v-model="rarFilters.link" label="RAR" clearable density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-text-field v-model="rarFilters.req" label="REQ" clearable density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-text-field v-model="rarFilters.why" label="Why" clearable density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="rarFilters.roleName"
            :items="rarOptions.roles"
            item-title="name"
            item-value="name"
            label="Role"
            clearable
            multiple
            density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="rarFilters.locationName"
            :items="rarOptions.locations"
            item-title="name"
            item-value="name"
            label="Location"
            clearable
            multiple
            density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="rarFilters.statusName"
            :items="rarOptions.statuses"
            :item-title="(status) => `${status.sortOrder}: ${status.name}`"
            item-value="name"
            label="Status"
            clearable
            multiple
            density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-text-field v-model="rarFilters.notes" label="Notes" clearable density="compact" />
        </v-col>
      </v-row>
      <v-btn color="warning" size="small" @click="clearFilters">Clear filters</v-btn>
      <p class="text-medium-emphasis text-body-medium mx-0 my-3 pa-0">
        Showing {{ filteredData.length }} of {{ rars.length }} RARs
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
          <td>
            <requisition-identifier
              kind="rar"
              :identifier="item.link"
              :template="rarOptions.requisitionLinks?.rar" />
          </td>
          <td>
            <requisition-identifier
              kind="req"
              :identifier="item.req"
              :template="rarOptions.requisitionLinks?.req" />
          </td>
          <td class="note-cell text-no-wrap" :title="item.why ?? undefined">
            {{ item.why ?? "-" }}
          </td>
          <td>{{ item.roleName }}</td>
          <td>{{ item.quantity }}</td>
          <td>{{ item.locationName }}</td>
          <td>
            <v-chip size="small" :color="item.statusColor || 'grey'">{{ item.statusName }}</v-chip>
          </td>
          <td class="note-cell text-no-wrap" :title="item.notes ?? undefined">
            {{ item.notes ?? "-" }}
          </td>
          <td class="text-right text-no-wrap">
            <v-btn size="small" color="primary" class="mr-2" :to="`/rar/${item.id}`">Manage</v-btn>
            <v-btn size="small" color="secondary" @click="editRar(item)">Edit</v-btn>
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

  <rar-form-dialog
    v-model="showRarForm"
    :rar="editingRar"
    :options="rarOptions"
    @saved="loadRars"
    @deleted="loadRars" />
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { Rar, RarOptions, WorkflowOptions } from "@nlistly/shared";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import { emptyRarFilters, filterRars, type RarFilters } from "@/lib/recruitment/rarFilter";
import { compareRarQuantity } from "@/lib/common/tableSort";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import RarFormDialog from "@/components/recruitment/RarFormDialog.vue";
import RequisitionIdentifier from "@/components/recruitment/RequisitionIdentifier.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";

const { getMe } = useCurrentUser();
const loading = ref(true);
const rars = ref<Rar[]>([]);
const rarOptions = ref<RarOptions>({ roles: [], locations: [], statuses: [] });
const workflowOptions = ref<WorkflowOptions>({ states: [] });
const showRarForm = ref(false);
const editingRar = ref<Rar | null>(null);
const pageError = ref("");
const rarFilters = ref<RarFilters>(emptyRarFilters());

type RarHeader =
  | { title: string; key: string }
  | { title: string; key: string; sortRaw: (a: Rar, b: Rar) => number }
  | { title: string; key: string; sortable: false; fixed: "end" };

const headers: RarHeader[] = [
  { title: "RAR", key: "link" },
  { title: "REQ", key: "req" },
  { title: "Why", key: "why" },
  { title: "Role", key: "roleName" },
  {
    title: "Quantity",
    key: "quantity",
    sortRaw: compareRarQuantity,
  },
  { title: "Location", key: "locationName" },
  { title: "Status", key: "statusName" },
  { title: "Notes", key: "notes" },
  { title: "Actions", key: "actions", sortable: false, fixed: "end" },
];

const sortBy = ref<Array<{ key: string; order: "asc" | "desc" }>>([{ key: "id", order: "desc" }]);

const filteredData = computed(() => filterRars(rars.value, rarFilters.value));

function clearFilters() {
  rarFilters.value = emptyRarFilters();
}

function startNewRar() {
  editingRar.value = null;
  showRarForm.value = true;
}

function editRar(rar: Rar) {
  editingRar.value = rar;
  showRarForm.value = true;
}

async function loadRars() {
  const response = await fetch("/api/rars");
  if (!response.ok) throw new Error("Unable to load RARs.");
  rars.value = await response.json();
}

async function loadRarOptions() {
  const response = await fetch("/api/rar-options");
  if (!response.ok) throw new Error("Unable to load RAR options.");
  rarOptions.value = await response.json();
}

async function loadWorkflowOptions() {
  try {
    const response = await fetch("/api/workflow-options");
    if (!response.ok) throw new Error("Unable to load workflow options.");
    workflowOptions.value = await response.json();
  } catch (error) {
    console.error("Unable to load workflow options:", error);
  }
}

onMounted(async () => {
  try {
    const me = await getMe();
    if (!me) {
      return;
    }

    await Promise.all([loadRars(), loadRarOptions(), loadWorkflowOptions()]);
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : "Unable to load recruitment data.";
  } finally {
    loading.value = false;
  }
});
</script>

<style scoped>
.note-cell {
  display: table-cell;
  vertical-align: middle;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
