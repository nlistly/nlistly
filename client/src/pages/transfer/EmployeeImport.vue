<template>
  <page-header title="Employee import" subtitle="Import new employees from a CSV file." />
  <v-alert v-if="!allowed" type="warning" variant="tonal">
    Administrator access is required.
  </v-alert>
  <template v-else>
    <v-alert v-if="success" type="success" variant="tonal" class="mb-4" role="status">
      {{ success }}
    </v-alert>
    <v-alert v-if="error" type="error" variant="tonal" class="mb-4" role="alert">
      {{ error }}
    </v-alert>
    <v-card class="mb-4">
      <v-card-title class="text-wrap">1. Upload employees</v-card-title>
      <v-card-text>
        <p class="mb-4">
          Create new employees only. Existing employees are never overwritten. Imported employees
          have no application access until an administrator assigns a security role separately.
        </p>
        <p class="mb-4">
          Use a UTF-8, comma-separated CSV with headers (up to 5 MB, 2,000 employee rows and 100
          columns). Namecode, first name, last name and department are required.
        </p>
        <v-file-input
          :model-value="file"
          label="Employee CSV"
          accept=".csv,text/csv"
          show-size
          :disabled="importing"
          @update:model-value="chooseFile" />
        <v-btn variant="tonal" href="/api/data-transfer/employees/template" :disabled="importing">
          Download CSV template
        </v-btn>
        <p v-if="inspecting" class="mt-3" role="status">Reading CSV…</p>
      </v-card-text>
    </v-card>
    <v-card v-if="inspection" class="mb-4">
      <v-card-title class="text-wrap">2. Map CSV columns</v-card-title>
      <v-card-text>
        <p class="mb-4">
          {{ inspection.rowCount }} employee rows found. Match each Nlistly field to a CSV column.
          Unmapped optional fields are left blank; other CSV columns are ignored.
        </p>
        <p class="mb-4">
          Departments, job roles, locations and teams must already exist. Match their names
          (case-insensitive) or use #ID. Teams must belong to the employee's department. Line
          managers use an existing namecode or #ID, or a new namecode anywhere in this CSV.
        </p>
        <v-row>
          <v-col v-for="field in EMPLOYEE_IMPORT_FIELDS" :key="field.key" cols="12" md="6" lg="4">
            <v-select
              :model-value="mapping[field.key] ?? null"
              :label="field.label + (field.required ? ' *' : '')"
              :items="columnOptions"
              item-title="title"
              item-value="value"
              variant="outlined"
              density="compact"
              :disabled="importing"
              :hint="sample(field.key)"
              persistent-hint
              @update:model-value="mapping[field.key] = $event" />
          </v-col>
        </v-row>
        <v-alert v-if="mappingIssue" type="info" variant="tonal" class="mb-4">
          {{ mappingIssue }}
        </v-alert>
        <div class="d-flex flex-wrap ga-3">
          <v-btn
            color="primary"
            :loading="checking"
            :disabled="!!mappingIssue || importing || inspecting || checking"
            @click="checkCsv">
            Check CSV
          </v-btn>
          <v-btn color="primary" variant="tonal" :disabled="!canImport" @click="confirmOpen = true">
            Import employees
          </v-btn>
        </div>
      </v-card-text>
    </v-card>
    <v-card v-if="preview">
      <v-card-title class="text-wrap">3. Review employees</v-card-title>
      <v-card-text>
        <p class="mb-4">
          {{ preview.ready }} of {{ preview.total }} employees are ready to import.
        </p>
        <v-alert v-if="!preview.valid" type="error" variant="tonal" class="mb-4">
          Correct the CSV, upload it again and recheck. No employees will be imported while any row
          has an error.
        </v-alert>
        <v-text-field
          v-model="search"
          label="Search preview"
          variant="outlined"
          density="compact"
          clearable />
        <p class="mb-2">Showing {{ filteredRows.length }} of {{ preview.total }} rows</p>
        <v-data-table
          :headers="headers"
          :items="filteredRows"
          item-value="row"
          :items-per-page="10"
          :sort-by="[{ key: 'row', order: 'asc' }]">
          <template #[`item.issues`]="{ item }">
            <ul v-if="item.issues.length" class="pl-4">
              <li v-for="issue in item.issues" :key="issue">{{ issue }}</li>
            </ul>
            <span v-else>Ready</span>
          </template>
        </v-data-table>
      </v-card-text>
    </v-card>
    <confirm-dialog
      v-model="showConfirm"
      title="Import employees?"
      :message="`Create ${preview?.total ?? 0} employees. Existing records will not change. Application access is not granted.`"
      confirm-label="Import employees"
      :loading="importing"
      :disabled="!canImport"
      :persistent="importing"
      :error="importError"
      @confirm="importCsv" />
  </template>
</template>
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { onBeforeRouteLeave } from "vue-router";
import {
  EMPLOYEE_IMPORT_FIELDS,
  type EmployeeCsvInspection,
  type EmployeeImportField,
  type EmployeeImportMapping,
  type EmployeeImportPreview,
} from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";

const { can, user } = useCurrentUser();
const allowed = computed(() => can("import:employees"));
const file = ref<File | null>(null);
const csv = ref("");
const inspection = ref<EmployeeCsvInspection | null>(null);
const mapping = ref<EmployeeImportMapping>({});
const preview = ref<EmployeeImportPreview | null>(null);
const search = ref<string | null>("");
const inspecting = ref(false);
const checking = ref(false);
const importing = ref(false);
const confirmOpen = ref(false);
const error = ref("");
const importError = ref("");
const success = ref("");
let generation = 0;
let checkedDraft: string | null = null;
const showConfirm = computed({
  get: () => confirmOpen.value && allowed.value,
  set: (value) => {
    if (!importing.value) {
      confirmOpen.value = value;
      importError.value = "";
    }
  },
});
const columnOptions = computed(() => [
  { title: "Not mapped", value: null },
  ...(inspection.value?.columns.map((column) => ({
    title: `${column.index + 1}: ${column.label || "(unnamed column)"}`,
    value: column.index,
  })) ?? []),
]);
const mappingIssue = computed(() => {
  const selected = new Set<number>();
  for (const field of EMPLOYEE_IMPORT_FIELDS) {
    const index = mapping.value[field.key];
    if (index == null) {
      if (field.required) return `Map ${field.label} before checking.`;
      else continue;
    }
    if (selected.has(index)) return "Each CSV column can be mapped to only one field.";
    selected.add(index);
  }
  return "";
});
const canImport = computed(
  () =>
    allowed.value &&
    preview.value?.valid === true &&
    !!checkedDraft &&
    !checking.value &&
    !inspecting.value &&
    !importing.value
);
const headers = [
  { title: "CSV row", key: "row" },
  ...EMPLOYEE_IMPORT_FIELDS.map((field) => ({ title: field.label, key: `values.${field.key}` })),
  { title: "Checks", key: "issues", sortable: false },
];
const filteredRows = computed(() => {
  const query = search.value?.trim().toLowerCase() ?? "";
  return (
    preview.value?.rows.filter((row) =>
      `${row.row} ${Object.values(row.values).join(" ")} ${row.issues.join(" ")}`
        .toLowerCase()
        .includes(query)
    ) ?? []
  );
});
function sample(field: EmployeeImportField) {
  const column = inspection.value?.columns.find((column) => column.index === mapping.value[field]);
  return column ? `Example: ${column.samples.filter(Boolean).join(" · ") || "(blank)"}` : "";
}
function invalidate() {
  generation++;
  preview.value = null;
  checkedDraft = null;
  checking.value = false;
  confirmOpen.value = false;
  error.value = "";
  importError.value = "";
  success.value = "";
}
watch(mapping, invalidate, { deep: true, flush: "sync" });
watch([() => user.value?.username, () => user.value?.employeeId, () => user.value?.role], () => {
  invalidate();
  file.value = null;
  csv.value = "";
  inspection.value = null;
  mapping.value = {};
  inspecting.value = false;
  importing.value = false;
});
onBeforeUnmount(() => {
  generation++;
});
onBeforeRouteLeave(() => !importing.value);
async function responseBody(response: Response) {
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "The request failed. Please try again.");
  return body;
}
async function chooseFile(value: File | File[] | null) {
  if (!allowed.value || importing.value) return;
  invalidate();
  file.value = Array.isArray(value) ? (value[0] ?? null) : value;
  inspection.value = null;
  csv.value = "";
  mapping.value = {};
  inspecting.value = false;
  const selected = file.value;
  if (!selected) return;
  if (selected.size > 5 * 1024 * 1024) {
    error.value = "The CSV is larger than 5 MB.";
    return;
  }
  const version = generation;
  inspecting.value = true;
  try {
    const text = await selected.text();
    if (version !== generation) return;
    const result = await responseBody(
      await fetch("/api/data-transfer/employees/inspect", {
        method: "POST",
        headers: { "Content-Type": "text/csv" },
        body: text,
      })
    );
    if (version !== generation) return;
    inspecting.value = false;
    csv.value = text;
    mapping.value = result.mapping;
    inspection.value = result;
  } catch (cause) {
    if (version === generation)
      error.value = cause instanceof Error ? cause.message : "Unable to read the CSV.";
  } finally {
    if (version === generation) inspecting.value = false;
  }
}
async function checkCsv() {
  if (
    !allowed.value ||
    !inspection.value ||
    mappingIssue.value ||
    checking.value ||
    importing.value
  )
    return;
  invalidate();
  const version = generation;
  const draft = JSON.stringify({ csv: csv.value, mapping: mapping.value });
  checking.value = true;
  try {
    const result = await responseBody(
      await fetch("/api/data-transfer/employees/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: draft,
      })
    );
    if (version !== generation) return;
    preview.value = result;
    checkedDraft = result.valid ? draft : null;
  } catch (cause) {
    if (version === generation)
      error.value = cause instanceof Error ? cause.message : "Unable to check the CSV.";
  } finally {
    if (version === generation) checking.value = false;
  }
}
async function importCsv() {
  if (!canImport.value || !confirmOpen.value || !checkedDraft) return;
  const version = generation;
  const draft = checkedDraft;
  importing.value = true;
  importError.value = "";
  try {
    const response = await fetch("/api/data-transfer/employees/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: draft,
    });
    const result = await response.json();
    if (version !== generation) return;
    if (!response.ok) {
      if (result.status === "invalid" && result.preview) {
        preview.value = result.preview;
        checkedDraft = null;
        confirmOpen.value = false;
        error.value = result.error;
      } else
        importError.value =
          result.error ||
          "Import failed. Check the employee list before retrying if the outcome is uncertain.";
      return;
    }
    checkedDraft = null;
    preview.value = null;
    confirmOpen.value = false;
    success.value = `Imported ${result.created} employee${result.created === 1 ? "" : "s"}.`;
  } catch (cause) {
    if (version === generation)
      importError.value =
        cause instanceof Error
          ? `${cause.message}. Check the employee list before retrying: the import may have completed.`
          : "Unable to confirm the import outcome. Check the employee list before retrying.";
  } finally {
    if (version === generation) importing.value = false;
  }
}
</script>
