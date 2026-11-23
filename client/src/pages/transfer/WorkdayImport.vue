<template>
  <page-header
    title="Workday import"
    subtitle="Preview and map a Workday CSV, then confirm the records to import." />

  <notice-message v-if="pageError" type="error">{{ pageError }}</notice-message>
  <notice-message v-if="successMessage" type="success">{{ successMessage }}</notice-message>

  <v-card v-if="can('import:workday')">
    <template #title>Import from Workday</template>
    <template #append>
      <v-btn
        size="small"
        variant="tonal"
        color="primary"
        prepend-icon="mdi-file-download-outline"
        :loading="downloadingTemplate"
        @click="downloadTemplate">
        CSV template
      </v-btn>
    </template>
    <v-card-text>
      <ol class="transfer-steps">
        <li>Choose a Workday CSV. Its column names do not have to match the template.</li>
        <li>Check the suggested mapping and set defaults for missing values.</li>
        <li>Review the rows, explicitly exclude any you do not want, then confirm the import.</li>
      </ol>
      <p class="text-body-medium text-medium-emphasis mb-4">
        Requisition ID is always required. New requisitions also need an existing Role and Location,
        from a CSV column or an explicit default. A row with no applicant names imports its
        requisition only. Nothing is written until confirmation.
      </p>

      <v-file-input
        v-model="workdayFile"
        accept=".csv,text/csv"
        label="Workday CSV"
        prepend-icon="mdi-file-delimited-outline"
        variant="outlined"
        density="comfortable"
        clearable
        :disabled="!canCheckWorkday || previewing || importing"
        show-size />

      <div class="mt-2 d-flex flex-wrap ga-3">
        <v-btn
          color="primary"
          prepend-icon="mdi-file-search-outline"
          :loading="previewing"
          :disabled="!canCheckWorkday || !workdayFile || importing"
          @click="openWorkdayDialog">
          Check CSV
        </v-btn>
      </div>
    </v-card-text>
  </v-card>

  <v-dialog
    v-model="showWorkdayDialog"
    max-width="1200"
    scrollable
    :persistent="importing || showImportConfirm"
    aria-labelledby="workday-dialog-title">
    <v-card>
      <v-card-title id="workday-dialog-title" class="text-title-large text-wrap">
        Import from Workday
      </v-card-title>
      <v-card-text :aria-busy="previewing">
        <notice-message v-if="workdayError" type="error">{{ workdayError }}</notice-message>
        <p v-if="previewing" role="status" aria-live="polite">Checking CSV…</p>
        <workday-column-mapping
          v-if="inspection"
          :inspection="inspection"
          :model-value="mappingOptions"
          :choices="mappingChoices"
          :ownership-options="ownershipOptions"
          :disabled="previewing || importing"
          @update:model-value="changeMapping" />
        <notice-message
          v-if="preview && preview.newRequisitions > 0 && !validOwnership"
          type="warning">
          Choose ownership defaults and recheck before importing new requisitions. No department or
          employee owner is guessed.
        </notice-message>
        <p
          v-if="preview && mappingOptions.ownership"
          data-test="ownership-preview"
          class="text-body-medium mt-3">
          New requisition ownership: {{ ownershipDescription }}. Existing requisition ownership
          remains unchanged.
        </p>
        <v-alert
          v-if="preview && preview.issues.length > 0"
          type="error"
          variant="tonal"
          class="mt-5">
          <div class="font-weight-bold mb-2">
            Correct the mapping or selected rows, or explicitly exclude the affected rows. Nothing
            has been imported.
          </div>
          <ul class="ps-5">
            <li v-for="(issue, index) in preview.issues" :key="`${issue.row}-${index}`">
              Row {{ issue.row }}: {{ issue.message }}
            </li>
          </ul>
          <p v-if="preview.issues.length === 100" class="mt-2 mb-0">
            Only the first 100 problems are shown.
          </p>
        </v-alert>

        <div v-else-if="preview" class="import-preview mt-5 ga-4" data-test="import-preview">
          <div
            v-for="metric in previewMetrics"
            :key="metric.label"
            class="preview-metric d-flex flex-column">
            <span class="text-primary text-headline-small font-weight-bold">
              {{ metric.value }}
            </span>
            <span class="text-medium-emphasis text-body-small">{{ metric.label }}</span>
          </div>
          <p class="preview-note ma-0 text-medium-emphasis">
            Existing records are left unchanged. Re-running the same file will not duplicate them.
            <strong v-if="!hasNewRecords">Everything in this file is already imported.</strong>
          </p>
        </div>

        <section v-if="rowResults.length" class="mt-6" aria-labelledby="workday-rows-title">
          <h2 id="workday-rows-title" class="text-title-large mb-3">Review rows</h2>
          <v-text-field
            v-model="rowSearch"
            label="Search CSV rows"
            density="compact"
            variant="outlined"
            clearable />
          <p class="text-body-medium text-medium-emphasis mb-3">
            Showing {{ filteredRows.length }} of {{ rowResults.length }} rows ·
            {{ mappingOptions.excludedRows?.length ?? 0 }} explicitly excluded. Every included row
            must pass validation.
          </p>
          <v-data-table
            v-model:sort-by="rowSort"
            :headers="rowHeaders"
            :items="filteredRows"
            :items-per-page="25"
            item-value="row"
            hover>
            <template #item="{ item }">
              <tr>
                <td>
                  <v-checkbox-btn
                    :model-value="!mappingOptions.excludedRows?.includes(item.row)"
                    :aria-label="`Include CSV row ${item.row}`"
                    :disabled="previewing || importing"
                    @update:model-value="setRowIncluded(item.row, $event)" />
                </td>
                <td>{{ item.row }}</td>
                <td>{{ item.requisition || "-" }}</td>
                <td>{{ item.applicant || "Requisition only" }}</td>
                <td>
                  <v-chip
                    size="small"
                    :color="item.excluded ? undefined : item.issues.length ? 'error' : 'primary'"
                    variant="outlined">
                    {{
                      item.excluded
                        ? "Excluded"
                        : item.issues.length
                          ? "Needs correction"
                          : "Included"
                    }}
                  </v-chip>
                  <p v-for="issue in item.issues" :key="issue" class="text-body-medium mb-0">
                    {{ issue }}
                  </p>
                </td>
              </tr>
            </template>
            <template #no-data>
              <p class="pa-4">
                No rows match this search.
                <v-btn variant="text" @click="rowSearch = ''">Clear search</v-btn>
              </p>
            </template>
          </v-data-table>
        </section>
      </v-card-text>
      <v-card-actions class="px-4 pb-4 pt-2 d-flex flex-wrap ga-3">
        <v-btn variant="text" :disabled="importing" @click="showWorkdayDialog = false">
          Cancel
        </v-btn>
        <v-spacer />
        <v-btn
          color="primary"
          :loading="previewing"
          :disabled="!canCheckWorkday || importing"
          @click="previewWorkday">
          Recheck CSV
        </v-btn>
        <v-btn
          v-if="canImportPreview"
          color="secondary"
          prepend-icon="mdi-database-import-outline"
          :disabled="previewing || importing"
          @click="showImportConfirm = true">
          Import new records
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-model="showImportConfirm"
    title="Import this Workday CSV?"
    :message="importConfirmation"
    confirm-label="Import"
    :persistent="importing"
    :loading="importing"
    :error="importError"
    @confirm="importWorkday" />
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type {
  RarOptions,
  WorkflowOptions,
  WorkdayCsvInspection,
  WorkdayField,
  WorkdayImportOptions,
  WorkdayImportPreview,
  WorkdayImportRow,
  WorkdayImportSummary,
  OrganisationOptions,
} from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import WorkdayColumnMapping from "@/components/transfer/WorkdayColumnMapping.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser.js";

const { can } = useCurrentUser();
const canCheckWorkday = computed(() => can("import:workday"));

const workdayFile = ref<File | null>(null);
const csvText = ref("");
const inspection = ref<WorkdayCsvInspection | null>(null);
const mappingOptions = ref<WorkdayImportOptions>({ mapping: {}, defaults: {}, excludedRows: [] });
const mappingChoices = ref<Partial<Record<WorkdayField, string[]>>>({});
const ownershipOptions = ref<OrganisationOptions>({ units: [], employees: [] });
const validOwnership = computed(() => {
  const value = mappingOptions.value.ownership;
  return (
    !!value &&
    ownershipOptions.value.units.some((unit) => unit.id === value.orgUnitId) &&
    ownershipOptions.value.employees.some(
      (employee) => employee.id === value.hiringManagerEmployeeId && employee.canReview
    ) &&
    value.recruiterEmployeeIds.length > 0 &&
    value.recruiterEmployeeIds.every((id) =>
      ownershipOptions.value.employees.some((employee) => employee.id === id && employee.canRecruit)
    )
  );
});
function ownerName(id: number): string {
  const employee = ownershipOptions.value.employees.find((person) => person.id === id);
  return employee ? `${employee.firstName} ${employee.lastName} (#${id})` : `Employee #${id}`;
}
const ownershipDescription = computed(() => {
  const value = mappingOptions.value.ownership;
  if (!value) return "";
  return `${ownershipOptions.value.units.find((unit) => unit.id === value.orgUnitId)?.name ?? "Department"} (#${value.orgUnitId}); hiring manager ${ownerName(value.hiringManagerEmployeeId)}; recruiters ${value.recruiterEmployeeIds.map(ownerName).join(", ")}`;
});
const rowResults = ref<WorkdayImportRow[]>([]);
const rowSearch = ref<string | null>("");
const rowSort = ref<Array<{ key: string; order: "asc" | "desc" }>>([{ key: "row", order: "asc" }]);
const rowHeaders = [
  { title: "Include", key: "include", sortable: false },
  { title: "CSV row", key: "row" },
  { title: "Requisition", key: "requisition" },
  { title: "Applicant", key: "applicant" },
  { title: "Checks", key: "checks", sortable: false },
];
const filteredRows = computed(() => {
  const query = rowSearch.value?.trim().toLowerCase() ?? "";
  return rowResults.value.filter((row) =>
    `${row.row} ${row.requisition} ${row.applicant} ${row.issues.join(" ")}`
      .toLowerCase()
      .includes(query)
  );
});
let previewRequest = 0;
const preview = ref<WorkdayImportPreview | null>(null);
const previewing = ref(false);
const importing = ref(false);
const downloadingTemplate = ref(false);
const workdayDialogOpen = ref(false);
const showWorkdayDialog = computed({
  get: () => canCheckWorkday.value && workdayDialogOpen.value,
  set: (open: boolean) => {
    if (open) workdayDialogOpen.value = canCheckWorkday.value;
    else closeWorkdayDialog();
  },
});
const importConfirmOpen = ref(false);
const showImportConfirm = computed({
  get: () => canCheckWorkday.value && importConfirmOpen.value,
  set: (open: boolean) => {
    if (!importing.value) {
      importConfirmOpen.value = open && canCheckWorkday.value;
      if (!open) importError.value = "";
    }
  },
});
const pageError = ref("");
const workdayError = ref("");
const importError = ref("");
const successMessage = ref("");

const hasNewRecords = computed(() =>
  Boolean(preview.value && (preview.value.newRequisitions > 0 || preview.value.newApplicants > 0))
);
const canImportPreview = computed(
  () =>
    !!preview.value &&
    !preview.value.issues.length &&
    hasNewRecords.value &&
    (preview.value.newRequisitions === 0 || validOwnership.value) &&
    can("import:workday")
);
const previewMetrics = computed(() => {
  const value = preview.value;
  if (!value) return [];
  return [
    { label: "requisitions in file", value: value.requisitions },
    { label: "applicants in file", value: value.applicants },
    { label: "new requisitions", value: value.newRequisitions },
    { label: "existing requisitions", value: value.existingRequisitions },
    { label: "new applicants", value: value.newApplicants },
    { label: "existing applicants", value: value.existingApplicants },
  ];
});
const importConfirmation = computed(() => {
  const value = preview.value;
  if (!value) return "";
  const excluded = value.rows?.excluded ?? 0;
  return `Add ${value.newRequisitions} requisition${value.newRequisitions === 1 ? "" : "s"} and ${value.newApplicants} applicant${value.newApplicants === 1 ? "" : "s"}. ${excluded} CSV row${excluded === 1 ? " is" : "s are"} explicitly excluded. Existing records will not be changed.${value.newRequisitions > 0 ? ` New requisition ownership: ${ownershipDescription.value}.` : ""}`;
});

function resetWorkdayCheck() {
  previewRequest++;
  previewing.value = false;
  inspection.value = null;
  mappingOptions.value = { mapping: {}, defaults: {}, excludedRows: [] };
  mappingChoices.value = {};
  ownershipOptions.value = { units: [], employees: [] };
  rowResults.value = [];
  rowSearch.value = "";
  importConfirmOpen.value = false;
  preview.value = null;
  csvText.value = "";
  importError.value = "";
  workdayError.value = "";
}

function closeWorkdayDialog() {
  if (importing.value) return;
  resetWorkdayCheck();
  workdayDialogOpen.value = false;
}

watch(
  canCheckWorkday,
  (allowed) => {
    if (allowed) return;
    resetWorkdayCheck();
    workdayDialogOpen.value = false;
  },
  { flush: "sync" }
);

watch(workdayFile, () => {
  resetWorkdayCheck();
  workdayDialogOpen.value = false;
  pageError.value = "";
  successMessage.value = "";
});

async function errorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string };
    return body.error ?? fallback;
  } catch {
    return fallback;
  }
}

function openWorkdayDialog() {
  if (!canCheckWorkday.value || !workdayFile.value || previewing.value || importing.value) return;
  showWorkdayDialog.value = true;
  void previewWorkday();
}

async function previewWorkday() {
  const file = workdayFile.value;
  if (
    !canCheckWorkday.value ||
    !showWorkdayDialog.value ||
    !file ||
    previewing.value ||
    importing.value
  )
    return;
  const request = ++previewRequest;
  workdayError.value = "";
  successMessage.value = "";
  preview.value = null;
  if (file.size > 5 * 1024 * 1024) {
    workdayError.value = "The CSV is larger than 5 MB. Split it into smaller imports.";
    return;
  }
  previewing.value = true;
  try {
    if (!inspection.value) {
      const csv = await file.text();
      if (!canCheckWorkday.value || request !== previewRequest || workdayFile.value !== file)
        return;
      const [inspectResponse, rarResponse, workflowResponse, ownershipResponse] = await Promise.all(
        [
          fetch("/api/data-transfer/workday/inspect", {
            method: "POST",
            headers: { "Content-Type": "text/csv; charset=utf-8" },
            body: csv,
          }),
          fetch("/api/rar-options"),
          fetch("/api/workflow-options"),
          fetch("/api/organisation/options"),
        ]
      );
      if (!inspectResponse.ok)
        throw new Error(await errorMessage(inspectResponse, "Unable to inspect the CSV."));
      if (!rarResponse.ok || !workflowResponse.ok)
        throw new Error("Unable to load the available roles, locations and statuses.");
      if (!ownershipResponse.ok)
        throw new Error(await errorMessage(ownershipResponse, "Unable to load ownership options."));
      const inspected = (await inspectResponse.json()) as WorkdayCsvInspection;
      const lookups = (await rarResponse.json()) as RarOptions;
      const workflow = (await workflowResponse.json()) as WorkflowOptions;
      const owners = (await ownershipResponse.json()) as OrganisationOptions;
      if (!canCheckWorkday.value || request !== previewRequest || workdayFile.value !== file)
        return;
      inspection.value = inspected;
      ownershipOptions.value = owners;
      csvText.value = csv;
      mappingOptions.value = { mapping: { ...inspected.mapping }, defaults: {}, excludedRows: [] };
      mappingChoices.value = {
        role: lookups.roles.map((role) => role.name),
        location: lookups.locations.map((location) => location.name),
        rarStatus: lookups.statuses.map((status) => status.name),
        workflowState: workflow.states.map((state) => state.name),
        defenceClearance: ["No/None Stated", "Previously Held", "Yes"],
        clearanceHeld: ["Baseline", "NV1", "NV2", "PV"],
        itarEligible: ["Yes", "No"],
        defenceExperience: ["None", "Some", "Experienced"],
        suitability: ["no", "low", "medium", "high"],
      };
    }
    if (!canCheckWorkday.value || request !== previewRequest) return;
    const response = await fetch("/api/data-transfer/workday/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ csv: csvText.value, options: mappingOptions.value }),
    });
    if (!response.ok)
      throw new Error(await errorMessage(response, "Unable to check the Workday CSV."));
    const result = (await response.json()) as WorkdayImportPreview;
    if (!canCheckWorkday.value || request !== previewRequest || workdayFile.value !== file) return;
    preview.value = result;
    rowResults.value = result.rowResults ?? [];
  } catch (error) {
    if (request === previewRequest)
      workdayError.value =
        error instanceof Error ? error.message : "Unable to check the Workday CSV.";
  } finally {
    if (request === previewRequest) previewing.value = false;
  }
}

function changeMapping(value: WorkdayImportOptions) {
  if (!showWorkdayDialog.value || importing.value) return;
  previewRequest++;
  previewing.value = false;
  mappingOptions.value = value;
  preview.value = null;
  rowResults.value = [];
  workdayError.value = "";
  importError.value = "";
  showImportConfirm.value = false;
}

async function setRowIncluded(row: number, included: boolean | null) {
  if (previewing.value || importing.value) return;
  const excluded = new Set(mappingOptions.value.excludedRows ?? []);
  if (included === true) excluded.delete(row);
  else excluded.add(row);
  mappingOptions.value = {
    ...mappingOptions.value,
    excludedRows: [...excluded].sort((a, b) => a - b),
  };
  await previewWorkday();
}

async function importWorkday() {
  if (
    !canCheckWorkday.value ||
    !showWorkdayDialog.value ||
    !showImportConfirm.value ||
    !csvText.value ||
    !canImportPreview.value ||
    previewing.value ||
    importing.value
  )
    return;
  const request = previewRequest;
  const file = workdayFile.value;
  const current = () =>
    request === previewRequest && workdayFile.value === file && showWorkdayDialog.value;
  importing.value = true;
  importError.value = "";
  try {
    const response = await fetch("/api/data-transfer/workday/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ csv: csvText.value, options: mappingOptions.value }),
    });
    if (!current()) return;
    if (!response.ok) {
      const failure = (await response.json().catch(() => null)) as
        (WorkdayImportPreview & { error?: string }) | null;
      if (!current()) return;
      if (response.status === 400 && Array.isArray(failure?.issues) && failure.issues.length > 0) {
        // The import revalidates current lookups inside its transaction. Replace
        // the obsolete successful check and return to row correction, not retry.
        preview.value = failure;
        rowResults.value = failure.rowResults ?? [];
        importConfirmOpen.value = false;
        workdayError.value =
          failure.error ??
          "Correct the selected rows and check the CSV again. Nothing was imported.";
        return;
      }
      throw new Error(failure?.error ?? "Unable to import the Workday CSV.");
    }
    const summary = (await response.json()) as WorkdayImportSummary;
    const importedOwnership = summary.newRequisitions > 0 ? ownershipDescription.value : "";
    if (!current()) return;
    importConfirmOpen.value = false;
    workdayFile.value = null;
    preview.value = null;
    csvText.value = "";
    // Set this after clearing the file: the file watcher deliberately resets
    // old status messages when a user chooses a different CSV.
    await nextTick();
    successMessage.value = `Imported ${summary.newRequisitions} requisition${summary.newRequisitions === 1 ? "" : "s"} and ${summary.newApplicants} applicant${summary.newApplicants === 1 ? "" : "s"}. ${summary.existingRequisitions + summary.existingApplicants} existing record${summary.existingRequisitions + summary.existingApplicants === 1 ? " was" : "s were"} left unchanged.${importedOwnership ? ` New requisition ownership: ${importedOwnership}.` : ""}`;
  } catch (error) {
    if (current())
      importError.value =
        error instanceof Error ? error.message : "Unable to import the Workday CSV.";
  } finally {
    importing.value = false;
  }
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function downloadTemplate() {
  if (!can("import:workday")) return;
  downloadingTemplate.value = true;
  pageError.value = "";
  try {
    const response = await fetch("/api/data-transfer/workday/template");
    if (!response.ok)
      throw new Error(await errorMessage(response, "Unable to download the CSV template."));
    saveBlob(await response.blob(), "workday-import-template.csv");
  } catch (error) {
    pageError.value =
      error instanceof Error ? error.message : "Unable to download the CSV template.";
  } finally {
    downloadingTemplate.value = false;
  }
}
</script>

<style scoped>
.transfer-steps {
  margin: 0 0 16px;
  padding-left: 22px;
}

.import-preview {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
}

.preview-metric {
  min-width: 0;
}

.preview-note {
  grid-column: 1 / -1;
}

@media (max-width: 960px) {
  .import-preview {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 520px) {
  .import-preview {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
