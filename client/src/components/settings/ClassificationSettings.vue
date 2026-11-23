<template>
  <v-card>
    <template #title>{{ plural }}</template>
    <template #append>
      <v-btn color="secondary" size="small" @click="edit(null)">Add {{ singular }}</v-btn>
    </template>
    <v-card-text>
      <v-row>
        <v-col cols="12">
          <v-text-field v-model="search" label="Search" density="compact" clearable hide-details />
        </v-col>
      </v-row>
      <p class="text-medium-emphasis text-body-medium mt-3 mb-0">
        Showing {{ filtered.length }} of {{ items.length }}
      </p>
    </v-card-text>
    <v-data-table
      v-model:sort-by="sortBy"
      :headers="headers"
      :items="filtered"
      item-value="id"
      :items-per-page="-1"
      hide-default-footer
      hover>
      <template #[`item.actions`]="{ item }">
        <div class="text-right text-no-wrap">
          <v-btn size="small" @click="edit(item)">Edit</v-btn>
        </div>
      </template>
      <template #no-data>
        <div class="text-center py-10">
          <p class="text-body-large">No {{ plural.toLowerCase() }} found.</p>
          <v-btn v-if="search" @click="search = ''">Clear filters</v-btn>
        </div>
      </template>
    </v-data-table>
  </v-card>

  <v-dialog v-model="showForm" max-width="560" :persistent="busy">
    <v-card>
      <v-card-title>{{ editingId === null ? "Add" : "Edit" }} {{ singular }}</v-card-title>
      <v-form @submit.prevent="requestSave">
        <v-card-text>
          <notice-message v-if="dialogError" type="error">{{ dialogError }}</notice-message>
          <v-text-field
            v-model="name"
            label="Name"
            :maxlength="maxNameLength"
            required
            :disabled="busy" />
          <v-select
            v-if="entity === 'competencies'"
            v-model="disciplineId"
            label="Discipline"
            :items="disciplines"
            item-title="name"
            item-value="id"
            required
            :disabled="busy" />
        </v-card-text>
        <v-card-actions class="px-4 pb-4">
          <v-btn
            v-if="editingId !== null"
            color="error"
            variant="text"
            :disabled="busy"
            @click="requestDelete">
            Delete
          </v-btn>
          <v-spacer />
          <v-btn variant="text" :disabled="busy" @click="showForm = false">Cancel</v-btn>
          <v-btn color="primary" type="submit" :disabled="busy">Save {{ singular }}</v-btn>
        </v-card-actions>
      </v-form>
    </v-card>
  </v-dialog>
  <confirm-dialog
    v-model="showConfirm"
    :title="`${pendingAction === 'delete' ? 'Delete' : 'Save'} ${singular}?`"
    :message="confirmMessage"
    :confirm-label="pendingAction === 'delete' ? 'Delete' : 'Save'"
    :confirm-color="pendingAction === 'delete' ? 'error' : 'primary'"
    :loading="busy"
    :error="confirmError"
    @confirm="commit" />
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import type { Discipline } from "@nlistly/shared";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";

type Setting = { id: number; name: string; disciplineId?: number; disciplineName?: string | null };
const props = defineProps<{
  entity: "disciplines" | "competencies" | "pay-bands";
  items: Setting[];
  disciplines: Discipline[];
}>();
const emit = defineEmits<{ changed: [] }>();
const singular = computed(
  () =>
    ({ disciplines: "discipline", competencies: "competency", "pay-bands": "pay band" })[
      props.entity
    ]
);
const plural = computed(
  () =>
    ({ disciplines: "Disciplines", competencies: "Competencies", "pay-bands": "Pay bands" })[
      props.entity
    ]
);
const maxNameLength = computed(() => (props.entity === "pay-bands" ? 50 : 100));
const headers = computed(() => [
  { title: "Name", key: "name" },
  ...(props.entity === "competencies" ? [{ title: "Discipline", key: "disciplineName" }] : []),
  { title: "Actions", key: "actions", sortable: false },
]);
const sortBy = ref<Array<{ key: string; order: "asc" | "desc" }>>([{ key: "name", order: "asc" }]);
const search = ref("");
const filtered = computed(() => {
  const term = (search.value ?? "").trim().toLowerCase();
  return props.items.filter((item) =>
    `${item.name} ${item.disciplineName ?? ""}`.toLowerCase().includes(term)
  );
});
const showForm = ref(false);
const editingId = ref<number | null>(null);
const name = ref("");
const disciplineId = ref<number | null>(null);
const dialogError = ref("");
const showConfirm = ref(false);
const pendingAction = ref<"save" | "delete">("save");
const busy = ref(false);
const confirmError = ref("");
const confirmMessage = computed(() =>
  pendingAction.value === "delete"
    ? `“${name.value}” will be removed permanently. Linked ${props.entity === "disciplines" ? "competencies, roles or employees" : "roles or employees"} prevent deletion.`
    : `Save “${name.value.trim()}”?${props.entity === "competencies" && editingId.value !== null ? " Changing its discipline also changes the discipline of its linked roles and employees." : ""}`
);

function edit(item: Setting | null) {
  editingId.value = item?.id ?? null;
  name.value = item?.name ?? "";
  disciplineId.value = item?.disciplineId ?? null;
  dialogError.value = "";
  confirmError.value = "";
  showForm.value = true;
}
function requestSave() {
  if (
    !name.value.trim() ||
    name.value.length > maxNameLength.value ||
    (props.entity === "competencies" && !props.disciplines.some((d) => d.id === disciplineId.value))
  ) {
    dialogError.value = `Enter a name of 1–${maxNameLength.value} characters${props.entity === "competencies" ? " and select a discipline for a competency" : ""}.`;
    return;
  }
  dialogError.value = "";
  pendingAction.value = "save";
  confirmError.value = "";
  showConfirm.value = true;
}
function requestDelete() {
  pendingAction.value = "delete";
  confirmError.value = "";
  showConfirm.value = true;
}
async function commit() {
  if (busy.value) return;
  busy.value = true;
  confirmError.value = "";
  try {
    const deleting = pendingAction.value === "delete";
    const response = await fetch(
      `/api/admin/${props.entity}${editingId.value === null ? "" : `/${editingId.value}`}`,
      {
        method: deleting ? "DELETE" : editingId.value === null ? "POST" : "PATCH",
        ...(deleting
          ? {}
          : {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                name: name.value.trim(),
                ...(props.entity === "competencies" ? { disciplineId: disciplineId.value } : {}),
              }),
            }),
      }
    );
    if (!response.ok) throw new Error((await response.json()).error ?? "Unable to update setting.");
    showConfirm.value = false;
    showForm.value = false;
    emit("changed");
  } catch (error) {
    confirmError.value = error instanceof Error ? error.message : "Unable to update setting.";
  } finally {
    busy.value = false;
  }
}
</script>
