<template>
  <v-btn
    :to="importMode ? '/data-transfer/historical-assessments' : '/capability/development'"
    class="mb-4">
    {{ importMode ? "View private history" : "Back to My Development" }}
  </v-btn>
  <page-header
    :title="importMode ? 'Import historical assessments' : 'Historical competency assessments'"
    subtitle="Private historical evidence. Access follows the employee, verified original assessor and current discipline lead." />
  <notice-message v-if="contextError" type="error">{{ contextError }}</notice-message>

  <v-card v-if="results.length" class="mb-6" data-test="import-results">
    <template #title>Import results</template>
    <v-card-text>
      <div v-for="result in results" :key="result.employeeId" class="mb-3">
        <strong>{{ result.name }}</strong>
        · {{ result.status === "imported" ? `Imported ${result.imported}` : "Not imported" }} ·
        {{ result.skipped }} duplicates skipped · {{ qualificationAction(result.qualification) }}
        <span v-if="result.supplemented">
          · Added omitted evidence to {{ result.supplemented }} existing assessment(s)
        </span>
        <p v-for="error in result.errors" :key="error" class="text-error">{{ error }}</p>
      </div>
      <p v-if="drafts.length" class="text-body-small">
        Unsuccessful files remain selected for correction. Check them again before retrying.
      </p>
    </v-card-text>
  </v-card>

  <v-card v-if="importMode && context?.canImport" class="mb-6" data-test="import-section">
    <template #title>Import historical workbooks</template>
    <v-card-text>
      <p class="mb-3">
        Import original .xlsx assessments without fabricating a modern review or approval. Files are
        inspected by this application only; formulas are never executed.
      </p>
      <v-file-input
        :disabled="writeLocked"
        :model-value="selectedFiles"
        multiple
        accept=".xlsx"
        label="Historical .xlsx workbooks"
        show-size
        counter
        variant="outlined"
        density="compact"
        data-test="historical-files"
        @update:model-value="selectFiles" />
      <p class="text-body-small text-medium-emphasis">
        Up to 10 files · 5 MB each · 14 MB total. Selecting files replaces the current batch.
      </p>
      <notice-message v-if="fileError" type="error">{{ fileError }}</notice-message>
      <v-btn
        v-if="drafts.length"
        class="mt-3"
        variant="tonal"
        color="primary"
        @click="reviewOpen = true">
        Review selected files
      </v-btn>
      <v-btn
        v-if="selectedFiles.length"
        class="mt-3 ml-2"
        :disabled="writeLocked"
        variant="text"
        @click="selectFiles(null)">
        Reset batch
      </v-btn>
    </v-card-text>
  </v-card>

  <v-card>
    <template #title>Private history</template>
    <v-card-text>
      <notice-message v-if="recordsError" type="error">{{ recordsError }}</notice-message>
      <v-row density="compact" class="align-center">
        <v-col cols="12" sm="6">
          <v-text-field
            :disabled="writeLocked"
            v-model="search"
            label="Search employee, qualification or assessor"
            variant="outlined"
            density="compact"
            clearable
            data-test="history-search" />
        </v-col>
        <v-col cols="12" sm="6">
          <v-select
            :disabled="writeLocked"
            v-model="disciplineFilter"
            :items="disciplineOptions"
            label="Discipline"
            variant="outlined"
            density="compact"
            clearable />
        </v-col>
      </v-row>
      <v-btn variant="text" color="warning" size="small" @click="clearFilters">Clear filters</v-btn>
      <p class="text-medium-emphasis text-body-medium my-3">
        Showing {{ filteredRecords.length }} of {{ records.length }} records
      </p>
    </v-card-text>
    <v-data-table
      v-model:sort-by="sortBy"
      :headers="headers"
      :items="filteredRecords"
      :loading="loadingRecords"
      item-value="id"
      :items-per-page="10"
      hover>
      <template #item="{ item }">
        <tr>
          <td>{{ item.employeeName }}</td>
          <td>{{ item.competencyName }}</td>
          <td>
            <v-chip variant="outlined" color="primary" size="small">
              {{ item.disciplineName }}
            </v-chip>
          </td>
          <td>{{ item.assessmentDate.slice(0, 10) }}</td>
          <td>
            {{ item.assessorName }}
            <v-chip
              variant="outlined"
              :color="item.assessorVerified ? 'info' : 'warning'"
              size="small">
              {{ item.assessorVerified ? "Verified" : "Unverified" }}
            </v-chip>
          </td>
          <td>
            <v-btn
              :to="`/data-transfer/historical-assessments/${item.id}`"
              variant="tonal"
              color="primary"
              size="small">
              View
            </v-btn>
          </td>
        </tr>
      </template>
      <template #no-data>
        <div class="text-center py-10">
          <p>No permitted historical records match these filters.</p>
          <v-btn class="mt-2" variant="text" color="warning" @click="clearFilters">
            Clear filters
          </v-btn>
        </div>
      </template>
    </v-data-table>
  </v-card>

  <historical-assessment-review-dialog
    v-if="importMode"
    v-model="reviewModel"
    v-model:active-key="activeKey"
    v-bind="reviewDialogState"
    :actions="reviewDialogActions" />

  <confirm-dialog
    v-if="importMode"
    v-model="confirmationModel"
    title="Import the checked historical assessments?"
    message="Import the proposed historical records and confirmed fill-only qualification decisions. Add omitted evidence only from the identical original workbook; retained ratings and recognition are unchanged by supplements. Exact duplicates are skipped. Each employee is atomic, not the whole batch. This does not create a modern approval."
    confirm-label="Import historical records"
    :loading="importing"
    :persistent="importing"
    :disabled="!canImportChecked"
    :error="confirmError"
    @confirm="importBatch" />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { onBeforeRouteLeave } from "vue-router";
import type {
  CapabilityEmployeeChoice,
  HistoricalAssessmentSummary,
  HistoricalColumns,
  HistoricalImportContext,
  HistoricalInspection,
  HistoricalMapping,
  HistoricalImportRequest,
  HistoricalPreview,
  HistoricalEmployeeResult,
} from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import HistoricalAssessmentReviewDialog from "@/components/transfer/HistoricalAssessmentReviewDialog.vue";
import type {
  HistoricalAssessmentImportDraft as Draft,
  HistoricalAssessmentReviewState,
  HistoricalAssessmentReviewActions,
} from "@/components/transfer/historicalAssessmentReview";
import {
  defaultHistoricalColumns,
  historicalCriterionChoices,
  suggestHistoricalMapping,
} from "@/lib/transfer/historicalMapping";
import {
  historicalAssessmentStepErrors,
  historicalColumnsValid,
} from "@/lib/transfer/historicalAssessmentValidation";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";

const props = withDefaults(defineProps<{ importMode?: boolean }>(), { importMode: false });
const context = ref<HistoricalImportContext | null>(null);
const contextError = ref("");
const loadingContext = ref(false);
const records = ref<HistoricalAssessmentSummary[]>([]);
const recordsError = ref("");
const loadingRecords = ref(false);
const search = ref<string | null>("");
const disciplineFilter = ref<string | null>(null);
const sortBy = ref<Array<{ key: string; order: "asc" | "desc" }>>([
  { key: "assessmentDate", order: "desc" },
]);
const headers = [
  { title: "Employee", key: "employeeName" },
  { title: "Qualification", key: "competencyName" },
  { title: "Discipline", key: "disciplineName" },
  { title: "Assessment date", key: "assessmentDate" },
  { title: "Original assessor", key: "assessorName" },
  { title: "", key: "actions", sortable: false },
];
const disciplineOptions = computed(() =>
  [...new Set(records.value.map((record) => record.disciplineName))].sort()
);
const filteredRecords = computed(() =>
  records.value.filter(
    (record) =>
      (!disciplineFilter.value || record.disciplineName === disciplineFilter.value) &&
      [record.employeeName, record.competencyName, record.assessorName]
        .join(" ")
        .toLowerCase()
        .includes((search.value ?? "").toLowerCase())
  )
);
let alive = true;
let recordGeneration = 0;
let contextGeneration = 0;
const base = "/api/data-transfer/historical";
class HistoricalRequestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const result = await fetch(`${base}${path}`, { ...init, cache: "no-store" });
  const body: unknown = await result.json();
  if (!result.ok)
    throw new HistoricalRequestError(
      typeof body === "object" && body !== null && "error" in body && typeof body.error === "string"
        ? body.error
        : "Historical assessment request failed.",
      result.status
    );
  return body as T;
}
const message = (error: unknown) =>
  error instanceof Error ? error.message : "Historical assessment request failed.";
async function loadContext() {
  if (!props.importMode) return;
  const mine = ++contextGeneration;
  loadingContext.value = true;
  try {
    const value = await request<HistoricalImportContext>("/context");
    if (alive && mine === contextGeneration) {
      context.value = value;
      contextError.value = "";
    }
  } catch (error) {
    if (alive && mine === contextGeneration) contextError.value = message(error);
  } finally {
    if (alive && mine === contextGeneration) loadingContext.value = false;
  }
}
async function loadRecords() {
  const generation = ++recordGeneration;
  loadingRecords.value = true;
  recordsError.value = "";
  try {
    const value = await request<HistoricalAssessmentSummary[]>("/records");
    if (alive && generation === recordGeneration) records.value = value;
  } catch (error) {
    if (alive && generation === recordGeneration) recordsError.value = message(error);
  } finally {
    if (alive && generation === recordGeneration) loadingRecords.value = false;
  }
}

const selectedFiles = ref<File[]>([]);
const drafts = ref<Draft[]>([]);
const activeKey = ref<number | null>(null);
const active = computed(() => drafts.value.find((draft) => draft.key === activeKey.value) ?? null);
const reviewOpen = ref(false);
const fileError = ref("");
const frameworkOptions = computed(
  () =>
    context.value?.frameworks.map((framework) => ({
      title: `${framework.snapshot.disciplineName} · ${framework.snapshot.competencyName} · revision ${framework.revision}`,
      value: framework.id,
    })) ?? []
);

let generation = 0;
let fileKey = 0;
const current = (value: number) => alive && value === generation;
function frameworkFor(draft: Draft) {
  return context.value?.frameworks.find((framework) => framework.id === draft.frameworkVersionId);
}
function criterionOptions(draft: Draft) {
  const framework = frameworkFor(draft);
  return framework
    ? historicalCriterionChoices(framework.snapshot, context.value?.criteria ?? []).map(
        (criterion) => ({
          title:
            criterionLabel(criterion) +
            (criterion.outside ? " · Outside qualification targets" : ""),
          value: criterion.criterionId,
        })
      )
    : [];
}
function levelOptions(draft: Draft) {
  return [
    { title: "Not assessed", value: "unassessed" as const },
    ...(frameworkFor(draft)?.snapshot.levels.map((level) => ({
      title: level.label,
      value: level.rank,
    })) ?? []),
  ];
}
function updateField<
  K extends
    | "employeeId"
    | "assessmentDate"
    | "assessorLabel"
    | "assessorEmployeeId"
    | "qualificationConfirmed"
    | "validityConfirmed"
    | "mappingConfirmed"
    | "profileName",
>(draft: Draft, key: K, value: Draft[K]) {
  if (!writeLocked.value) draft[key] = value;
}
function updateCriterion(draft: Draft, code: string, value: number | null) {
  if (writeLocked.value) return;
  draft.mappingChoices.criteria = { ...draft.mappingChoices.criteria, [code]: value ?? null };
  draft.mapping.criteria[code] = value ?? null;
}
function updateLevel(draft: Draft, score: string, value: number | "unassessed" | null) {
  if (writeLocked.value) return;
  draft.mappingChoices.levels = { ...draft.mappingChoices.levels, [score]: value ?? null };
  draft.mapping.levels[score] = value ?? null;
}
function updateBackfill(id: number, value: number | null) {
  if (writeLocked.value) return;
  delete reaward.value[String(id)];
  backfill.value[String(id)] = value ?? null;
}
function updateReaward(id: number, confirmed: boolean) {
  if (writeLocked.value) return;
  const choice = backfill.value[String(id)];
  if (confirmed && choice != null) reaward.value[String(id)] = choice;
  else delete reaward.value[String(id)];
}
function excludeCode(draft: Draft, code: string, excluded: boolean) {
  if (writeLocked.value) return;
  draft.mapping.excludedCodes = excluded
    ? [...new Set([...draft.mapping.excludedCodes, code])]
    : draft.mapping.excludedCodes.filter((item) => item !== code);
  refreshMappingSuggestions(draft);
}
function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string" || !result.includes(","))
        reject(new Error("Unable to read workbook."));
      else resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error("Unable to read workbook."));
    reader.onabort = () => reject(new Error("Workbook reading was cancelled."));
    reader.readAsDataURL(file);
  });
}
async function selectFiles(value: File | File[] | null) {
  if (writeLocked.value) return;
  const files = value === null ? [] : Array.isArray(value) ? value : [value];
  const mine = ++generation;
  reviewOpen.value = false;
  invalidatePreview();
  fileError.value = "";
  drafts.value = [];
  activeKey.value = null;
  selectedFiles.value = files;
  if (
    files.length > 10 ||
    files.some((file) => !/\.xlsx$/i.test(file.name) || file.size > 5 * 1024 * 1024) ||
    files.reduce((sum, file) => sum + file.size, 0) > 14 * 1024 * 1024
  ) {
    fileError.value = "Use up to 10 .xlsx files, at most 5 MB each and 14 MB total.";
    return;
  }
  if (!files.length || !context.value?.canImport) return;
  drafts.value = files.map((file): Draft => ({
    key: ++fileKey,
    file,
    filename: file.name,
    content: "",
    loading: true,
    error: "",
    inspection: null,
    inspectSequence: 0,
    inspectedColumns: "",
    mapping: { columns: defaultHistoricalColumns(), criteria: {}, levels: {}, excludedCodes: [] },
    mappingChoices: { criteria: {}, levels: {} },
    mappingWarnings: [],
    mappingConfirmed: false,
    employeeQuery: "",
    employeeChoices: [],
    employeeId: null,
    matchingEmployee: false,
    employeeMatch: 0,
    assessorQuery: "",
    assessorChoices: [],
    assessorEmployeeId: null,
    matchingAssessor: false,
    assessorMatch: 0,
    frameworkVersionId: context.value?.frameworks[0]?.id ?? null,
    assessmentDate: "",
    assessorLabel: "",
    qualificationConfirmed: false,
    validityConfirmed: false,
    profileId: null,
    profileName: "",
    profileMapping: null,
  }));
  activeKey.value = drafts.value[0]?.key ?? null;
  reviewOpen.value = true;
  for (const draft of drafts.value) {
    if (!current(mine)) return;
    await reinspect(draft, true);
  }
}
function editEmployeeQuery(draft: Draft, value: string | null) {
  if (writeLocked.value) return;
  draft.employeeQuery = value ?? "";
  draft.employeeId = null;
  draft.employeeChoices = [];
  ++draft.employeeMatch;
  draft.matchingEmployee = false;
}
function editAssessorQuery(draft: Draft, value: string | null) {
  if (writeLocked.value) return;
  draft.assessorQuery = value ?? "";
  draft.assessorEmployeeId = null;
  draft.assessorChoices = [];
  ++draft.assessorMatch;
  draft.matchingAssessor = false;
}
async function matchIdentity(draft: Draft, kind: "employee" | "assessor") {
  if (writeLocked.value) return;
  const query = kind === "employee" ? draft.employeeQuery : draft.assessorQuery;
  if (!query) return;
  const sequence = kind === "employee" ? ++draft.employeeMatch : ++draft.assessorMatch;
  const mine = generation;
  const valid = () =>
    current(mine) && sequence === (kind === "employee" ? draft.employeeMatch : draft.assessorMatch);
  if (kind === "employee") draft.matchingEmployee = true;
  else draft.matchingAssessor = true;
  draft.error = "";
  try {
    const choices = await request<CapabilityEmployeeChoice[]>(
      `/employee-match?namecode=${encodeURIComponent(query)}`
    );
    if (!valid()) return;
    if (kind === "employee") {
      draft.employeeChoices = choices;
      draft.employeeId = choices.length === 1 ? choices[0]!.id : null;
    } else {
      draft.assessorChoices = choices;
      draft.assessorEmployeeId = choices.length === 1 ? choices[0]!.id : null;
    }
    if (!choices.length)
      draft.error =
        kind === "employee"
          ? "No exact employee match. Enter an authorised employee namecode."
          : "No exact assessor match. You may retain explicitly unverified source text.";
  } catch (error) {
    if (valid()) draft.error = message(error);
  } finally {
    if (valid()) {
      if (kind === "employee") draft.matchingEmployee = false;
      else draft.matchingAssessor = false;
    }
  }
}
const preview = ref<HistoricalPreview | null>(null);
const importing = ref(false);
const profileSaving = ref(false);
const writeLocked = computed(() => importing.value || profileSaving.value);
onBeforeRouteLeave(() => !writeLocked.value);
function preventPendingUnload(event: BeforeUnloadEvent) {
  if (!writeLocked.value) return;
  event.preventDefault();
  event.returnValue = "";
}
const confirmError = ref("");
const results = ref<Array<HistoricalEmployeeResult & { name: string }>>([]);
const checkedRequest = ref<HistoricalImportRequest | null>(null);
const checking = ref(false);
const checkError = ref("");
const confirmOpen = ref(false);
const reviewModel = computed({
  get: () => reviewOpen.value,
  set: (value: boolean) => {
    if (!writeLocked.value) {
      reviewOpen.value = value;
      if (!value) cancelPending();
    }
  },
});
const confirmationModel = computed({
  get: () => confirmOpen.value,
  set: (value: boolean) => {
    if (!writeLocked.value) confirmOpen.value = value;
  },
});
const backfill = ref<Record<string, number | null>>({});
const reaward = ref<Record<string, number>>({});
let revision = 0;
function invalidatePreview() {
  ++revision;
  preview.value = null;
  checkedRequest.value = null;
  checking.value = false;
  confirmOpen.value = false;
  checkError.value = "";
}
function cancelPending() {
  ++generation;
  invalidatePreview();
  for (const draft of drafts.value) {
    ++draft.inspectSequence;
    ++draft.employeeMatch;
    ++draft.assessorMatch;
    draft.loading = false;
    draft.matchingEmployee = false;
    draft.matchingAssessor = false;
  }
}
function removeFile(key: number) {
  if (writeLocked.value) return;
  cancelPending();
  drafts.value = drafts.value.filter((draft) => draft.key !== key);
  selectedFiles.value = drafts.value.map((draft) => draft.file);
  activeKey.value = drafts.value[0]?.key ?? null;
  if (!drafts.value.length) reviewOpen.value = false;
}
function removeEmployee(id: number) {
  if (writeLocked.value) return;
  cancelPending();
  drafts.value = drafts.value.filter((draft) => draft.employeeId !== id);
  selectedFiles.value = drafts.value.map((draft) => draft.file);
  activeKey.value = drafts.value[0]?.key ?? null;
  if (!drafts.value.length) reviewOpen.value = false;
}
function employeeName(id: number) {
  return (
    drafts.value.flatMap((draft) => draft.employeeChoices).find((choice) => choice.id === id)
      ?.name ?? `Employee ${id}`
  );
}
function qualificationName(id: number) {
  return (
    context.value?.frameworks.find((framework) => framework.snapshot.competencyId === id)?.snapshot
      .competencyName ?? `Qualification ${id}`
  );
}
function qualificationAction(action: string) {
  if (action === "reconciled") return "Record existing profile qualification as an award";
  if (action === "reawarded")
    return "Re-award revoked qualification - previous revocation retained";
  return action === "set"
    ? "Set missing qualification"
    : action === "revoked_conflict"
      ? "Revoked recognition conflict - no reinstatement"
      : "Leave qualification unchanged";
}
const employeeGroups = computed(() =>
  [
    ...new Set(
      drafts.value.flatMap((draft) => (draft.employeeId === null ? [] : [draft.employeeId]))
    ),
  ].map((id) => ({
    id,
    name: employeeName(id),
    qualifications: [
      ...new Set(
        drafts.value
          .filter((draft) => draft.employeeId === id)
          .flatMap((draft) => {
            const framework = frameworkFor(draft);
            return framework ? [framework.snapshot.competencyId] : [];
          })
      ),
    ].map((value) => ({ title: qualificationName(value), value })),
  }))
);
watch(
  employeeGroups,
  (groups) => {
    const next: Record<string, number | null> = {};
    for (const group of groups) {
      const key = String(group.id);
      const existing = backfill.value[key];
      next[key] =
        Object.hasOwn(backfill.value, key) &&
        (existing === null || group.qualifications.some((choice) => choice.value === existing))
          ? (existing ?? null)
          : (group.qualifications[0]?.value ?? null);
    }
    if (JSON.stringify(next) !== JSON.stringify(backfill.value)) backfill.value = next;
    for (const key of Object.keys(reaward.value))
      if (reaward.value[key] !== next[key]) delete reaward.value[key];
  },
  { flush: "sync" }
);
watch(
  () =>
    JSON.stringify({
      files: drafts.value.map((draft) => ({
        employeeId: draft.employeeId,
        employeeQuery: draft.employeeQuery,
        frameworkVersionId: draft.frameworkVersionId,
        assessmentDate: draft.assessmentDate,
        assessorEmployeeId: draft.assessorEmployeeId,
        assessorQuery: draft.assessorQuery,
        assessorLabel: draft.assessorLabel,
        qualificationConfirmed: draft.qualificationConfirmed,
        validityConfirmed: draft.validityConfirmed,
        mapping: draft.mapping,
        mappingConfirmed: draft.mappingConfirmed,
      })),
      backfill: backfill.value,
      reaward: reaward.value,
    }),
  invalidatePreview,
  { flush: "sync" }
);
watch(
  () =>
    drafts.value.map((draft) => ({
      key: draft.key,
      date: draft.assessmentDate,
      mapping: JSON.stringify(draft.mapping),
    })),
  (values, previous) => {
    for (const value of values) {
      const before = previous.find((item) => item.key === value.key);
      const draft = drafts.value.find((draft) => draft.key === value.key);
      if (!before || !draft) continue;
      if (before.mapping !== value.mapping) draft.mappingConfirmed = false;
      if (before.date !== value.date) draft.validityConfirmed = false;
    }
  },
  { flush: "sync" }
);
function validColumns(draft: Draft) {
  return historicalColumnsValid(draft.mapping.columns);
}
function draftErrors(draft: Draft): string[] {
  return [
    ...new Set(
      Object.values(
        historicalAssessmentStepErrors(
          draft,
          frameworkFor(draft)?.snapshot,
          context.value?.criteria ?? []
        )
      ).flat()
    ),
  ];
}
const validationErrors = computed(() =>
  drafts.value.flatMap((draft) => draftErrors(draft).map((error) => `${draft.filename}: ${error}`))
);
const canCheck = computed(
  () =>
    !!context.value?.canImport &&
    drafts.value.length > 0 &&
    !validationErrors.value.length &&
    !checking.value &&
    !writeLocked.value
);
function makeRequest(): HistoricalImportRequest {
  return JSON.parse(
    JSON.stringify({
      files: drafts.value.map((draft) => ({
        filename: draft.filename,
        content: draft.content,
        employeeId: draft.employeeId!,
        frameworkVersionId: draft.frameworkVersionId!,
        assessmentDate: draft.assessmentDate,
        assessorEmployeeId: draft.assessorEmployeeId,
        assessorLabel: draft.assessorLabel,
        qualificationConfirmed: draft.qualificationConfirmed,
        validityConfirmed: draft.validityConfirmed,
        mapping: draft.mapping,
      })),
      backfill: backfill.value,
      ...(Object.keys(reaward.value).length ? { reaward: reaward.value } : {}),
    })
  ) as HistoricalImportRequest;
}
async function checkImport() {
  if (!canCheck.value) return;
  invalidatePreview();
  const stamp = revision;
  const mine = generation;
  const payload = makeRequest();
  checking.value = true;
  try {
    const value = await request<HistoricalPreview>("/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (current(mine) && stamp === revision) {
      preview.value = value;
      checkedRequest.value = payload;
    }
  } catch (error) {
    if (current(mine) && stamp === revision) checkError.value = message(error);
  } finally {
    if (current(mine) && stamp === revision) checking.value = false;
  }
}
function refreshMappingSuggestions(draft: Draft) {
  const framework = frameworkFor(draft);
  if (!framework || !draft.inspection) return;
  // A prior suggestion (including an unmatched null) is not an operator's choice.
  const suggested = suggestHistoricalMapping(
    draft.inspection.rows,
    framework.snapshot,
    context.value?.criteria ?? [],
    {
      columns: draft.mapping.columns,
      excludedCodes: draft.mapping.excludedCodes,
      ...draft.mappingChoices,
    },
    draft.profileMapping ?? undefined
  );
  draft.mapping = suggested.mapping;
  draft.mappingWarnings = suggested.warnings;
}
function changeFramework(draft: Draft, id: number | null) {
  if (writeLocked.value) return;
  draft.frameworkVersionId = id;
  draft.qualificationConfirmed = false;
  draft.mappingConfirmed = false;
  const framework = frameworkFor(draft);
  if (
    !context.value?.profiles.some(
      (profile) =>
        profile.id === draft.profileId && profile.disciplineId === framework?.snapshot.disciplineId
    )
  ) {
    draft.profileId = null;
    draft.profileName = "";
    draft.profileMapping = null;
  }
  refreshMappingSuggestions(draft);
}
function changeColumn(draft: Draft, key: keyof HistoricalColumns, value: string | null) {
  if (writeLocked.value) return;
  ++draft.inspectSequence;
  draft.loading = false;
  draft.mapping.columns[key] = value ?? "";
  draft.inspectedColumns = "";
  draft.mappingConfirmed = false;
}
async function reinspect(draft: Draft, initial = false) {
  if (writeLocked.value || (!initial && draft.loading) || !validColumns(draft)) return;
  const mine = generation;
  const sequence = ++draft.inspectSequence;
  const columns = { ...draft.mapping.columns };
  const hadInspection = draft.inspection !== null;
  const valid = () => current(mine) && sequence === draft.inspectSequence;
  draft.loading = true;
  draft.error = "";
  draft.inspectedColumns = "";
  draft.mappingConfirmed = false;
  invalidatePreview();
  try {
    if (!draft.content) {
      const content = await readBase64(draft.file);
      if (!valid()) return;
      draft.content = content;
    }
    const value = await request<HistoricalInspection>("/inspect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: draft.filename, content: draft.content, columns }),
    });
    if (!valid()) return;
    draft.inspection = value;
    draft.inspectedColumns = JSON.stringify(columns);
    if (!hadInspection) {
      draft.assessmentDate = value.suggestedDate ?? "";
      draft.assessorLabel = value.suggestedAssessor ?? "";
      draft.employeeQuery = value.namecode ?? "";
    }
    refreshMappingSuggestions(draft);
    if (!hadInspection && draft.employeeQuery) await matchIdentity(draft, "employee");
  } catch (error) {
    if (valid()) draft.error = message(error);
  } finally {
    if (valid()) draft.loading = false;
  }
}
const profileError = ref("");
const profileNotice = ref("");
const profileNeedsRefresh = ref(false);
let profileWriteConfirmed = false;
let pendingProfile: {
  key: number;
  id: number | null;
  name: string;
  disciplineId: number;
  knownIds: number[];
} | null = null;
function profileChoices(draft: Draft) {
  const disciplineId = frameworkFor(draft)?.snapshot.disciplineId;
  return (
    context.value?.profiles
      .filter((profile) => profile.disciplineId === disciplineId)
      .map((profile) => ({
        title: `${profile.name} · version ${profile.version}`,
        value: profile.id,
      })) ?? []
  );
}
function adoptProfileMapping(draft: Draft, profile: HistoricalImportContext["profiles"][number]) {
  const framework = frameworkFor(draft);
  draft.profileId = profile.id;
  draft.profileName = profile.name;
  draft.profileMapping = JSON.parse(JSON.stringify(profile.mapping)) as HistoricalMapping;
  if (!framework) return;
  draft.mappingChoices = { criteria: {}, levels: {} };
  const suggested = suggestHistoricalMapping(
    draft.inspection?.rows ?? [],
    framework.snapshot,
    context.value?.criteria ?? [],
    draft.profileMapping
  );
  if (JSON.stringify(draft.mapping.columns) !== JSON.stringify(suggested.mapping.columns)) {
    ++draft.inspectSequence;
    draft.loading = false;
    draft.inspectedColumns = "";
  }
  draft.mapping = suggested.mapping;
  draft.mappingWarnings = suggested.warnings;
  draft.mappingConfirmed = false;
}
function applyProfile(draft: Draft, id: number | null) {
  if (writeLocked.value) return;
  const framework = frameworkFor(draft);
  const profile = context.value?.profiles.find(
    (profile) => profile.id === id && profile.disciplineId === framework?.snapshot.disciplineId
  );
  draft.profileId = profile?.id ?? null;
  draft.profileName = profile?.name ?? "";
  draft.profileMapping = null;
  profileError.value = "";
  profileNotice.value = "";
  invalidatePreview();
  if (profile) adoptProfileMapping(draft, profile);
}
const canSaveProfile = computed(
  () =>
    !!context.value?.canImport &&
    !writeLocked.value &&
    !profileNeedsRefresh.value &&
    !!active.value?.inspection &&
    !active.value.loading &&
    !!frameworkFor(active.value) &&
    !!active.value.profileName.trim() &&
    active.value.profileName.length <= 100 &&
    validColumns(active.value)
);
async function readProfiles(mine: number) {
  const value = await request<HistoricalImportContext>("/context");
  if (!current(mine)) return;
  context.value = value;
  const expected = pendingProfile;
  if (expected) {
    const candidates = value.profiles.filter(
      (profile) =>
        profile.disciplineId === expected.disciplineId &&
        (expected.id !== null
          ? profile.id === expected.id
          : !expected.knownIds.includes(profile.id) && profile.name === expected.name)
    );
    const draft = drafts.value.find((draft) => draft.key === expected.key);
    if (candidates.length !== 1)
      throw new Error(
        "Profile write may have succeeded. Choose the persisted profile after refreshing before saving again."
      );
    if (draft) adoptProfileMapping(draft, candidates[0]!);
  } else {
    for (const draft of drafts.value) {
      const profile = value.profiles.find(
        (profile) =>
          profile.id === draft.profileId &&
          profile.disciplineId === frameworkFor(draft)?.snapshot.disciplineId
      );
      if (profile) adoptProfileMapping(draft, profile);
    }
  }
  profileNeedsRefresh.value = false;
  pendingProfile = null;
  profileError.value = "";
  profileNotice.value = profileWriteConfirmed
    ? "Mapping profile saved and refreshed."
    : "Mapping profiles refreshed.";
  profileWriteConfirmed = false;
}
async function saveProfile() {
  const draft = active.value;
  if (!canSaveProfile.value || !draft) return;
  const framework = frameworkFor(draft);
  if (!framework) return;
  const profile = context.value?.profiles.find(
    (profile) =>
      profile.id === draft.profileId && profile.disciplineId === framework.snapshot.disciplineId
  );
  const name = draft.profileName.trim();
  const mine = generation;
  const payload = {
    id: profile?.id ?? null,
    version: profile?.version ?? 1,
    disciplineId: framework.snapshot.disciplineId,
    name,
    mapping: JSON.parse(JSON.stringify(draft.mapping)) as HistoricalMapping,
  };
  pendingProfile = {
    key: draft.key,
    id: profile?.id ?? null,
    name,
    disciplineId: framework.snapshot.disciplineId,
    knownIds: context.value?.profiles.map((profile) => profile.id) ?? [],
  };
  profileSaving.value = true;
  profileWriteConfirmed = false;
  profileError.value = "";
  profileNotice.value = "";
  invalidatePreview();
  try {
    await request<{ saved: true }>("/profiles", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!current(mine)) return;
    profileWriteConfirmed = true;
    profileNeedsRefresh.value = true;
    await readProfiles(mine);
  } catch (error) {
    if (current(mine)) {
      if (!profileWriteConfirmed && error instanceof HistoricalRequestError) pendingProfile = null;
      profileNeedsRefresh.value = true;
      profileError.value = `${message(error)} Refresh profiles before saving again; do not replay the write.`;
    }
  } finally {
    if (current(mine)) profileSaving.value = false;
  }
}
async function refreshProfiles() {
  if (writeLocked.value) return;
  const mine = generation;
  profileSaving.value = true;
  try {
    await readProfiles(mine);
  } catch (error) {
    if (current(mine)) profileError.value = message(error);
  } finally {
    if (current(mine)) profileSaving.value = false;
  }
}
const canImportChecked = computed(() => {
  const checked = checkedRequest.value;
  const plan = preview.value;
  if (
    !checked ||
    !plan?.token ||
    !context.value?.canImport ||
    validationErrors.value.length ||
    checking.value ||
    writeLocked.value
  )
    return false;
  const ids = new Set(checked.files.map((file) => file.employeeId));
  return (
    plan.files.length === checked.files.length &&
    plan.files.every((file) => file.status !== "invalid" && !file.errors.length) &&
    plan.employees.length === ids.size &&
    plan.employees.every(
      (employee) =>
        ids.has(employee.employeeId) && employee.status === "imported" && !employee.errors.length
    )
  );
});
function openConfirmation() {
  if (canImportChecked.value) {
    confirmError.value = "";
    confirmOpen.value = true;
  }
}
async function importBatch() {
  if (!confirmOpen.value || !canImportChecked.value || !checkedRequest.value || !preview.value)
    return;
  const mine = generation;
  const payload = { ...checkedRequest.value, token: preview.value.token };
  const names = new Map(employeeGroups.value.map((group) => [group.id, group.name]));
  importing.value = true;
  confirmError.value = "";
  try {
    const value = await request<HistoricalEmployeeResult[]>("/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!current(mine)) return;
    results.value = value.map((result) => ({
      ...result,
      name: names.get(result.employeeId) ?? `Employee ${result.employeeId}`,
    }));
    const completed = new Set(
      value.filter((result) => result.status === "imported").map((result) => result.employeeId)
    );
    drafts.value = drafts.value.filter(
      (draft) => draft.employeeId === null || !completed.has(draft.employeeId)
    );
    selectedFiles.value = drafts.value.map((draft) => draft.file);
    activeKey.value = drafts.value[0]?.key ?? null;
    invalidatePreview();
    confirmOpen.value = false;
    if (!drafts.value.length) reviewOpen.value = false;
    await loadRecords();
  } catch (error) {
    if (current(mine)) {
      preview.value = null;
      checkedRequest.value = null;
      confirmError.value = `${message(error)} Refresh history and check the remaining batch again before retrying.`;
    }
  } finally {
    if (current(mine)) importing.value = false;
  }
}
const reviewDialogState = computed<HistoricalAssessmentReviewState>(() => ({
  drafts: drafts.value,
  fileValidation: Object.fromEntries(
    drafts.value.map((draft) => [
      draft.key,
      historicalAssessmentStepErrors(
        draft,
        frameworkFor(draft)?.snapshot,
        context.value?.criteria ?? []
      ),
    ])
  ),
  results: results.value,
  active: active.value,
  frameworkOptions: frameworkOptions.value,
  writeLocked: writeLocked.value,
  profileError: profileError.value,
  profileNotice: profileNotice.value,
  canSaveProfile: canSaveProfile.value,
  profileSaving: profileSaving.value,
  profileNeedsRefresh: profileNeedsRefresh.value,
  employeeGroups: employeeGroups.value,
  backfill: backfill.value,
  reaward: reaward.value,
  checkError: checkError.value,
  checking: checking.value,
  validationErrors: validationErrors.value,
  preview: preview.value,
  canCheck: canCheck.value,
  canImportChecked: canImportChecked.value,
}));
const reviewDialogActions: HistoricalAssessmentReviewActions = {
  removeFile,
  reinspect,
  changeFramework,
  changeColumn,
  validColumns,
  profileChoices,
  applyProfile,
  updateField,
  saveProfile,
  refreshProfiles,
  editEmployeeQuery,
  matchIdentity,
  editAssessorQuery,
  updateCriterion,
  criterionOptions,
  excludeCode,
  updateLevel,
  levelOptions,
  updateBackfill,
  updateReaward,
  employeeName,
  qualificationName,
  qualificationAction,
  removeEmployee,
  checkImport,
  openConfirmation,
};
function clearFilters() {
  search.value = "";
  disciplineFilter.value = null;
}
onMounted(() => {
  window.addEventListener("beforeunload", preventPendingUnload);
  if (props.importMode) void loadContext();
  void loadRecords();
});
onBeforeUnmount(() => {
  window.removeEventListener("beforeunload", preventPendingUnload);
  alive = false;
  ++recordGeneration;
});
</script>
