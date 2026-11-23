<template>
  <v-card>
    <template #title>Organisation</template>
    <template #append>
      <v-btn
        size="small"
        color="secondary"
        :disabled="!canWrite || loading || busy"
        @click="edit(null)">
        Add department
      </v-btn>
    </template>
    <v-card-text>
      <notice-message v-if="pageError" type="error">{{ pageError }}</notice-message>
      <v-text-field v-model="search" label="Search" density="compact" clearable hide-details />
      <p class="text-body-small text-medium-emphasis mt-3">
        Showing {{ filtered.length }} of {{ units.length }}
      </p>
    </v-card-text>
    <v-data-table
      :headers="headers"
      :items="filtered"
      :items-per-page="10"
      item-value="id"
      :loading="loading"
      hover>
      <template #item="{ item }">
        <tr>
          <td>{{ item.name }}</td>
          <td>{{ path(item.parentId) || "Top level" }}</td>
          <td class="text-right">
            <v-btn size="small" :disabled="!canWrite || busy" @click="edit(item)">Edit</v-btn>
          </td>
        </tr>
      </template>
    </v-data-table>
    <v-card-text>
      <h3 class="text-body-large mb-2">Notification scheduling</h3>
      <v-form data-test="timezone-form" @submit.prevent="reviewTimeZone">
        <v-text-field
          v-model="timeZone"
          label="Organisation time zone"
          :disabled="!canWrite || loading || busy || !settings"
          hint="For example Australia/Adelaide"
          persistent-hint />
        <notice-message v-if="zoneError" type="error">{{ zoneError }}</notice-message>
        <v-btn
          type="submit"
          color="primary"
          class="mt-2"
          :disabled="!canWrite || busy || !settings">
          Save
        </v-btn>
      </v-form>
      <p v-if="saved" role="status" class="mt-3">{{ saved }}</p>
    </v-card-text>
  </v-card>

  <v-dialog v-model="showEditor" max-width="620" :persistent="busy">
    <v-card>
      <v-card-title>{{ editingId === null ? "Add department" : "Edit department" }}</v-card-title>
      <v-card-text>
        <notice-message v-if="formError" type="error">{{ formError }}</notice-message>
        <v-form data-test="unit-form" @submit.prevent="reviewUnit">
          <v-text-field
            v-model="name"
            label="Department name *"
            required
            :maxlength="150"
            :disabled="busy" />
          <v-autocomplete
            v-model="parentId"
            :items="parentChoices"
            item-title="title"
            item-value="id"
            label="Parent department"
            clearable
            :disabled="busy" />
          <v-btn
            v-if="editingId !== null"
            color="error"
            class="mr-2"
            :disabled="busy"
            @click="reviewDelete">
            Delete
          </v-btn>
          <v-btn type="submit" color="primary" class="mr-2" :disabled="busy">Save</v-btn>
          <v-btn :disabled="busy" @click="showEditor = false">Cancel</v-btn>
        </v-form>
      </v-card-text>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-model="showConfirm"
    :title="
      pending === 'delete'
        ? 'Delete department?'
        : pending === 'zone'
          ? 'Change organisation time zone?'
          : 'Save department?'
    "
    :message="confirmMessage"
    :confirm-label="pending === 'delete' ? 'Delete' : 'Save'"
    :confirm-color="pending === 'delete' ? 'error' : 'primary'"
    :loading="busy"
    :error="confirmError"
    @confirm="commit" />
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { OrganisationAdminData, OrganisationSettings, OrgUnit } from "@nlistly/shared";
import NoticeMessage from "../common/NoticeMessage.vue";
import ConfirmDialog from "../common/ConfirmDialog.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
const { can } = useCurrentUser();
const canWrite = computed(() => can("manage:settings"));
const units = ref<OrgUnit[]>([]),
  settings = ref<OrganisationSettings | null>(null);
const loading = ref(false),
  busy = ref(false),
  pageError = ref(""),
  saved = ref("");
const timeZone = ref(""),
  zoneError = ref(""),
  search = ref<string | null>("");
const showEditor = ref(false),
  editingId = ref<number | null>(null),
  parentId = ref<number | null>(null),
  name = ref(""),
  formError = ref("");
const showConfirm = ref(false),
  confirmError = ref(""),
  pending = ref<"unit" | "delete" | "zone">("unit");
const headers = [
  { title: "Department", key: "name" },
  { title: "Parent path", key: "parentId" },
  { title: "Actions", key: "actions", sortable: false },
];
// Iterative path construction also tolerates malformed legacy cycles without hanging.
function path(id: number | null): string {
  const parts: string[] = [],
    seen = new Set<number>();
  while (id !== null && !seen.has(id)) {
    seen.add(id);
    const unit = units.value.find((row) => row.id === id);
    if (!unit) break;
    parts.unshift(unit.name);
    id = unit.parentId;
  }
  return parts.join(" / ");
}
function isDescendant(id: number, ancestor: number): boolean {
  const seen = new Set<number>();
  let current: number | null = id;
  while (current !== null && !seen.has(current)) {
    if (current === ancestor) return true;
    seen.add(current);
    current = units.value.find((unit) => unit.id === current)?.parentId ?? null;
  }
  return false;
}
const parentChoices = computed(() =>
  units.value
    .filter((unit) => editingId.value === null || !isDescendant(unit.id, editingId.value))
    .map((unit) => ({ ...unit, title: path(unit.id) }))
);
const filtered = computed(() =>
  units.value.filter((unit) =>
    path(unit.id)
      .toLowerCase()
      .includes((search.value ?? "").trim().toLowerCase())
  )
);
const confirmMessage = computed(() =>
  pending.value === "zone"
    ? `Use ${timeZone.value.trim()} for every notification schedule?`
    : pending.value === "delete"
      ? `Permanently delete “${name.value}”? Linked records may prevent deletion.`
      : `Save “${name.value.trim()}” under ${path(parentId.value) || "Top level"}?`
);
async function request(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(result?.error ?? "Unable to update organisation.");
  }
  return response;
}
async function load() {
  if (!can("view:settings")) return;
  loading.value = true;
  pageError.value = "";
  try {
    const data = (await (await request("/api/organisation")).json()) as OrganisationAdminData;
    units.value = data.units;
    settings.value = data.settings;
    timeZone.value = data.settings.timeZone;
  } catch (cause) {
    pageError.value = cause instanceof Error ? cause.message : "Unable to load organisation.";
  } finally {
    loading.value = false;
  }
}
function edit(unit: OrgUnit | null) {
  if (!canWrite.value || busy.value) return;
  editingId.value = unit?.id ?? null;
  name.value = unit?.name ?? "";
  parentId.value = unit?.parentId ?? null;
  formError.value = "";
  saved.value = "";
  showEditor.value = true;
}
function reviewUnit() {
  if (!canWrite.value || busy.value) return;
  if (!name.value.trim() || name.value.trim().length > 150) {
    formError.value = "Enter a department name of 1–150 characters.";
    return;
  }
  if (parentId.value !== null && !parentChoices.value.some((unit) => unit.id === parentId.value)) {
    formError.value = "Choose a valid parent department; cycles are not allowed.";
    return;
  }
  formError.value = "";
  pending.value = "unit";
  confirmError.value = "";
  showConfirm.value = true;
}
function reviewDelete() {
  if (!canWrite.value || busy.value || editingId.value === null) return;
  pending.value = "delete";
  confirmError.value = "";
  showConfirm.value = true;
}
function reviewTimeZone() {
  if (!canWrite.value || busy.value || !settings.value) return;
  try {
    new Intl.DateTimeFormat("en", { timeZone: timeZone.value.trim() });
  } catch {
    zoneError.value = "Enter a valid IANA time zone, such as Australia/Adelaide.";
    return;
  }
  zoneError.value = "";
  pending.value = "zone";
  confirmError.value = "";
  showConfirm.value = true;
}
async function commit() {
  if (!canWrite.value || busy.value || !showConfirm.value) return;
  busy.value = true;
  confirmError.value = "";
  saved.value = "";
  try {
    const zone = pending.value === "zone",
      deleting = pending.value === "delete";
    if (zone && !settings.value) return;
    const payload = zone
      ? { timeZone: timeZone.value.trim(), revision: settings.value!.revision }
      : { name: name.value.trim(), parentId: parentId.value };
    await request(
      zone
        ? "/api/organisation/settings"
        : `/api/organisation/units${editingId.value === null ? "" : `/${editingId.value}`}`,
      {
        method: zone ? "PUT" : deleting ? "DELETE" : editingId.value === null ? "POST" : "PATCH",
        ...(deleting
          ? {}
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }),
      }
    );
    await load();
    showConfirm.value = false;
    if (!zone) showEditor.value = false;
    saved.value = pageError.value
      ? "Saved, but the latest organisation could not be read. Retry loading before another change."
      : "Organisation settings saved.";
  } catch (cause) {
    confirmError.value = cause instanceof Error ? cause.message : "Unable to update organisation.";
  } finally {
    busy.value = false;
  }
}
onMounted(load);
</script>
