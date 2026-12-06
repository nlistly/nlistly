<template>
  <PageHeader
    title="Induction settings"
    subtitle="Configure checklist categories and phase-specific tasks." />
  <v-alert v-if="error && !editor && !confirming" type="error" variant="tonal" class="mb-4">
    {{ error }}
    <v-btn v-if="allowed" variant="text" @click="load">Retry</v-btn>
  </v-alert>
  <v-alert v-else-if="!allowed" type="warning">Induction settings are unavailable.</v-alert>
  <v-progress-linear v-if="loading" indeterminate />
  <template v-if="allowed && settings">
    <v-tabs v-model="tab" class="mb-4">
      <v-tab value="categories">Categories</v-tab>
      <v-tab value="templates">Checklist tasks</v-tab>
    </v-tabs>
    <v-window v-model="tab">
      <v-window-item value="categories">
        <v-card variant="outlined">
          <template #title>Categories</template>
          <template #append>
            <v-btn color="primary" :disabled="mutationBlocked" @click="editCategory()">
              Add category
            </v-btn>
          </template>
          <v-data-table
            :items="settings.categories"
            :headers="categoryHeaders"
            no-data-text="No categories configured">
            <template #[`item.enabled`]="{ item }">
              {{ item.enabled ? "Enabled" : "Disabled" }}
            </template>
            <template #[`item.actions`]="{ item }">
              <v-btn variant="text" :disabled="mutationBlocked" @click="editCategory(item)">
                Edit
              </v-btn>
            </template>
          </v-data-table>
        </v-card>
      </v-window-item>
      <v-window-item value="templates">
        <v-card variant="outlined">
          <template #title>Checklist tasks</template>
          <template #append>
            <v-btn
              color="primary"
              :disabled="mutationBlocked || !settings.categories.length"
              @click="editTemplate()">
              Add task
            </v-btn>
          </template>
          <v-card-text v-if="!settings.categories.length">
            Create a category before adding a checklist task.
          </v-card-text>
          <v-data-table
            :items="settings.templates"
            :headers="templateHeaders"
            no-data-text="No checklist tasks configured">
            <template #[`item.phase`]="{ item }">{{ inductionPhaseLabels[item.phase] }}</template>
            <template #[`item.categoryId`]="{ item }">
              {{ settings.categories.find((category) => category.id === item.categoryId)?.name }}
            </template>
            <template #[`item.enabled`]="{ item }">
              {{ item.enabled ? "Enabled" : "Disabled" }}
            </template>
            <template #[`item.actions`]="{ item }">
              <v-btn variant="text" :disabled="mutationBlocked" @click="editTemplate(item)">
                Edit
              </v-btn>
            </template>
          </v-data-table>
        </v-card>
      </v-window-item>
    </v-window>
    <v-dialog
      v-if="editor"
      :model-value="!confirming"
      :persistent="busy"
      max-width="680"
      @update:model-value="
        (open) => {
          if (!open && !busy && !confirming) editor = null;
        }
      ">
      <v-card>
        <v-card-title>{{ title }}</v-card-title>
        <v-card-text>
          <v-alert v-if="error" type="error" variant="tonal" class="mb-4">{{ error }}</v-alert>
          <template v-if="editor.kind === 'categories'">
            <v-text-field v-model="editor.input.name" label="Category name" :disabled="busy" />
            <v-text-field
              v-model="sortOrder"
              label="Display order"
              type="number"
              step="1"
              :disabled="busy" />
            <v-switch v-model="editor.input.enabled" label="Enabled" :disabled="busy" />
          </template>
          <template v-else>
            <v-text-field v-model="editor.input.title" label="Task title" :disabled="busy" />
            <v-textarea
              v-model="editor.input.description"
              label="Instructions (optional)"
              auto-grow
              :disabled="busy" />
            <v-select
              v-model="editor.input.phase"
              :items="phases"
              label="Phase (required)"
              :disabled="busy" />
            <v-select
              v-model="editor.input.categoryId"
              :items="settings.categories"
              item-title="name"
              item-value="id"
              label="Category (required)"
              :disabled="busy" />
            <p class="mb-3">
              With no selections, the task is universal. All populated groups must match; any
              selection within a group matches.
            </p>
            <v-autocomplete
              v-model="editor.input.targets.roleIds"
              :items="settings.options.roles"
              item-title="name"
              item-value="id"
              label="Target roles"
              multiple
              chips
              clearable
              :disabled="busy" />
            <v-autocomplete
              v-model="editor.input.targets.disciplineIds"
              :items="settings.options.disciplines"
              item-title="name"
              item-value="id"
              label="Target disciplines"
              multiple
              chips
              clearable
              :disabled="busy" />
            <v-autocomplete
              v-model="editor.input.targets.teamIds"
              :items="settings.options.teams"
              item-title="name"
              item-value="id"
              label="Target teams"
              multiple
              chips
              clearable
              :disabled="busy" />
            <v-switch v-model="editor.input.enabled" label="Enabled" :disabled="busy" />
          </template>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn :disabled="busy" @click="editor = null">Cancel</v-btn>
          <v-btn
            color="primary"
            :loading="busy"
            :disabled="!valid || mutationBlocked"
            @click="review">
            Review save
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
    <ConfirmDialog
      :model-value="confirming"
      :title="title"
      :message="confirmMessage"
      :loading="busy"
      :disabled="mutationBlocked"
      :error="error"
      @update:model-value="
        (open) => {
          if (!open && !busy) confirming = false;
        }
      "
      @confirm="save" />
  </template>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  INDUCTION_PHASES,
  inductionPhaseLabels,
  type InductionAdminSettings,
  type InductionCategory,
  type InductionCategoryInput,
  type InductionTemplate,
  type InductionTemplateInput,
} from "@nlistly/shared";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import { useInductionSession } from "./useInductionSession";

const api = "/api/admin/induction";
const settings = ref<InductionAdminSettings | null>(null);
const tab = ref("categories"),
  loading = ref(false),
  confirming = ref(false),
  sortOrder = ref("0");
type Editor =
  | { kind: "categories"; input: InductionCategoryInput; original?: InductionCategory }
  | { kind: "templates"; input: InductionTemplateInput; original?: InductionTemplate };
const editor = ref<Editor | null>(null);
const { contextKey, allowed, busy, error, run } = useInductionSession(
  "manage:settings",
  () => "settings",
  () => {
    settings.value = null;
    editor.value = null;
    confirming.value = false;
    sortOrder.value = "0";
    loading.value = false;
  }
);
// Keep reads and writes from replacing the same settings snapshot concurrently.
const mutationBlocked = computed(
  () => !allowed.value || !settings.value || loading.value || busy.value
);
const phases = INDUCTION_PHASES.map((value) => ({ title: inductionPhaseLabels[value], value }));
const actionHeader = { title: "Actions", key: "actions", sortable: false };
const categoryHeaders = [
  { title: "Category", key: "name" },
  { title: "Display order", key: "sortOrder" },
  { title: "Status", key: "enabled" },
  actionHeader,
];
const templateHeaders = [
  { title: "Task", key: "title" },
  { title: "Phase", key: "phase" },
  { title: "Category", key: "categoryId" },
  { title: "Status", key: "enabled" },
  actionHeader,
];

const title = computed(() => {
  if (!editor.value) return "";
  return `${editor.value.original ? "Save" : "Add"} ${editor.value.kind === "categories" ? "category" : "checklist task"}`;
});
const confirmMessage = computed(() =>
  editor.value?.kind === "templates"
    ? "Newly matching tasks may be added to open inductions. Existing assigned task snapshots and completed work are retained."
    : "Existing assigned tasks retain their recorded category snapshot."
);
const valid = computed(() => {
  const value = editor.value;
  if (!value) return false;
  if (value.kind === "templates")
    return (
      !!value.input.title.trim() &&
      value.input.categoryId > 0 &&
      INDUCTION_PHASES.includes(value.input.phase)
    );
  return (
    !!value.input.name.trim() &&
    /^-?\d+$/.test(sortOrder.value) &&
    Number.isSafeInteger(Number(sortOrder.value))
  );
});
let loadSequence = 0;
async function load() {
  if (!allowed.value || loading.value || busy.value) return;
  const sequence = ++loadSequence;
  loading.value = true;
  await run<InductionAdminSettings>(`${api}/settings`, (value) => {
    settings.value = value;
  });
  if (sequence === loadSequence) loading.value = false;
}
watch(
  [contextKey, allowed],
  () => {
    void load();
  },
  { immediate: true }
);
function editCategory(original?: InductionCategory) {
  if (mutationBlocked.value) return;
  error.value = "";
  sortOrder.value = String(original?.sortOrder ?? 0);
  editor.value = {
    kind: "categories",
    original,
    input: {
      name: original?.name ?? "",
      enabled: original?.enabled ?? true,
      sortOrder: original?.sortOrder ?? 0,
    },
  };
}
function editTemplate(original?: InductionTemplate) {
  if (mutationBlocked.value) return;
  error.value = "";
  editor.value = {
    kind: "templates",
    original,
    input: {
      title: original?.title ?? "",
      description: original?.description ?? null,
      phase: original?.phase ?? "pre-induction",
      categoryId: original?.categoryId ?? settings.value?.categories[0]?.id ?? 0,
      enabled: original?.enabled ?? true,
      targets: {
        roleIds: [...(original?.targets.roleIds ?? [])],
        disciplineIds: [...(original?.targets.disciplineIds ?? [])],
        teamIds: [...(original?.targets.teamIds ?? [])],
      },
    },
  };
}

function review() {
  if (valid.value && !mutationBlocked.value) {
    error.value = "";
    confirming.value = true;
  }
}
function upsert<T extends { id: number }>(rows: T[], value: T) {
  return rows.some(({ id }) => id === value.id)
    ? rows.map((item) => (item.id === value.id ? value : item))
    : [...rows, value];
}
function save() {
  const current = editor.value;
  const base = settings.value;
  if (!current || !base || !valid.value || !confirming.value || mutationBlocked.value) return;
  const original = current.original;
  const path = `${api}/${current.kind}${original ? `/${original.id}` : ""}`;
  const method = original ? "PATCH" : "POST";
  const saved = () => {
    confirming.value = false;
    editor.value = null;
  };
  if (current.kind === "categories") {
    const body = {
      ...current.input,
      name: current.input.name.trim(),
      sortOrder: Number(sortOrder.value),
      ...(current.original ? { expectedVersion: current.original.version } : {}),
    };
    void run<InductionCategory>(
      path,
      (item) => {
        base.categories = upsert(base.categories, item);
        saved();
      },
      { method, body }
    );
  } else {
    const body = {
      ...current.input,
      title: current.input.title.trim(),
      description: current.input.description?.trim() || null,
      ...(current.original ? { expectedVersion: current.original.version } : {}),
    };
    void run<InductionTemplate>(
      path,
      (item) => {
        base.templates = upsert(base.templates, item);
        saved();
      },
      { method, body }
    );
  }
}
</script>
