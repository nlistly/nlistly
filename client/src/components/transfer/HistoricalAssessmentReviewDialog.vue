<template>
  <v-dialog
    :model-value="modelValue"
    @update:model-value="updateOpen"
    :persistent="writeLocked"
    scrollable
    max-width="1280"
    aria-labelledby="historical-review-title">
    <v-card>
      <v-card-title id="historical-review-title" class="text-wrap">
        Review historical assessments
      </v-card-title>
      <v-stepper
        :model-value="step"
        @update:model-value="goToStep"
        class="flex-shrink-0"
        flat
        hide-actions
        :mobile="mobile"
        :disabled="writeLocked || checking"
        data-test="historical-review-steps">
        <v-stepper-header>
          <template v-for="(item, index) in steps" :key="item.value">
            <v-divider v-if="index" />
            <v-stepper-item
              class="px-3"
              :title="item.title"
              :value="item.value"
              :complete="stepComplete(item.value)"
              :editable="canVisitStep(item.value)"
              :disabled="writeLocked || checking || !canVisitStep(item.value)"
              :aria-current="step === item.value ? 'step' : undefined"
              :aria-label="`Step ${item.value}: ${item.title}`"
              :data-test="`historical-review-step-${item.value}`"
              @click="goToStep(item.value)" />
          </template>
        </v-stepper-header>
      </v-stepper>
      <v-card-text>
        <v-select
          :disabled="writeLocked"
          :model-value="activeKey"
          @update:model-value="selectFile"
          :items="drafts.map((file) => ({ title: file.filename, value: file.key }))"
          label="Selected file"
          density="compact"
          data-test="selected-file" />

        <notice-message
          v-for="result in results.filter((result) => result.status === 'invalid')"
          :key="result.employeeId"
          type="error">
          <strong>{{ result.name }} - not imported.</strong>
          <p v-for="error in result.errors" :key="error">{{ error }}</p>
        </notice-message>

        <div v-if="active" class="mb-4">
          <v-btn
            color="warning"
            variant="tonal"
            :disabled="writeLocked"
            class="mb-2 mr-2"
            @click="actions.removeFile(active.key)">
            Remove file
          </v-btn>

          <v-btn
            v-if="!active.inspection && !active.loading"
            variant="tonal"
            :disabled="writeLocked"
            class="mb-2"
            @click="actions.reinspect(active)">
            Retry inspection
          </v-btn>

          <p v-if="active.loading" role="status">Reading and inspecting workbook…</p>

          <notice-message v-if="active.error" type="error">{{ active.error }}</notice-message>
        </div>
        <h3
          id="historical-review-current-step"
          ref="stepHeading"
          tabindex="-1"
          class="text-title-large mb-2"
          data-test="historical-review-step-title">
          {{ steps[step - 1]!.title }}
        </h3>
        <p class="text-body-small text-medium-emphasis mb-4" role="status">
          Step {{ step }} of {{ steps.length }}{{ step === 4 ? " · All selected files" : "" }}
        </p>
        <notice-message v-if="currentErrors.length" type="info">
          <p>Before continuing:</p>
          <ul class="pl-5">
            <li v-for="error in currentErrors" :key="error">{{ error }}</li>
          </ul>
        </notice-message>
        <template v-if="active">
          <section
            v-show="step === 1"
            aria-labelledby="historical-review-current-step"
            data-test="historical-review-source">
            <notice-message
              v-for="warning in active.inspection?.warnings ?? []"
              :key="warning"
              type="warning">
              {{ warning }}
            </notice-message>
            <v-select
              :disabled="writeLocked"
              :model-value="active.frameworkVersionId"
              :items="frameworkOptions"
              label="Pinned qualification / framework revision"
              density="compact"
              data-test="framework"
              @update:model-value="actions.changeFramework(active, $event)" />

            <v-divider />

            <h3 class="text-title-medium">Source columns</h3>

            <v-row density="compact">
              <v-col v-for="column in columnFields" :key="column.key" cols="12" sm="3">
                <v-text-field
                  :disabled="writeLocked"
                  :model-value="active.mapping.columns[column.key]"
                  :label="column.label"
                  variant="outlined"
                  density="compact"
                  :data-test="`column-${column.key}`"
                  @update:model-value="actions.changeColumn(active, column.key, $event)" />
              </v-col>
            </v-row>

            <v-row density="compact" class="align-center mb-2">
              <v-btn
                variant="tonal"
                :loading="active.loading"
                :disabled="writeLocked || !actions.validColumns(active)"
                @click="actions.reinspect(active)">
                Re-inspect source columns
              </v-btn>
              <p
                v-if="active.inspectedColumns !== JSON.stringify(active.mapping.columns)"
                class="text-body-small">
                Columns changed. Re-inspect before confirming the mapping and checking the import.
              </p>
            </v-row>

            <v-divider />

            <h3 class="text-title-medium">Reusable discipline mapping</h3>

            <notice-message v-if="profileError" type="error">{{ profileError }}</notice-message>

            <notice-message v-if="profileNotice" type="info">{{ profileNotice }}</notice-message>

            <v-row density="compact">
              <v-col cols="12" sm="6">
                <v-select
                  :model-value="active.profileId"
                  :disabled="writeLocked"
                  :items="actions.profileChoices(active)"
                  label="Saved profile in selected discipline"
                  clearable
                  density="compact"
                  data-test="mapping-profile"
                  @update:model-value="actions.applyProfile(active, $event)" />
              </v-col>
              <v-col cols="12" sm="6">
                <v-text-field
                  :model-value="active.profileName"
                  @update:model-value="actions.updateField(active, 'profileName', $event)"
                  :disabled="writeLocked"
                  label="Profile name (create new or update selected)"
                  maxlength="100"
                  density="compact"
                  data-test="profile-name" />
              </v-col>
            </v-row>

            <v-row density="compact" class="align-center mb-2">
              <v-btn
                :disabled="!canSaveProfile"
                :loading="profileSaving"
                @click="actions.saveProfile">
                Save mapping profile
              </v-btn>

              <v-btn
                v-if="profileNeedsRefresh"
                :disabled="writeLocked"
                @click="actions.refreshProfiles">
                Refresh profiles
              </v-btn>
            </v-row>

            <v-divider />
          </section>
          <section
            v-show="step === 2"
            aria-labelledby="historical-review-current-step"
            data-test="historical-review-people">
            <template v-if="active.inspection">
              <v-row density="compact" class="mt-6">
                <v-col cols="12" sm="6">
                  <v-text-field
                    :disabled="writeLocked"
                    :model-value="active.employeeQuery"
                    label="Employee namecode (exact, case-insensitive)"
                    variant="outlined"
                    density="compact"
                    data-test="employee-query"
                    @update:model-value="actions.editEmployeeQuery(active, $event)" />
                  <v-btn
                    size="small"
                    variant="text"
                    :loading="active.matchingEmployee"
                    :disabled="writeLocked || !active.employeeQuery"
                    @click="actions.matchIdentity(active, 'employee')">
                    Match employee
                  </v-btn>
                </v-col>
                <v-col cols="12" sm="6">
                  <v-select
                    :disabled="writeLocked"
                    :model-value="active.employeeId"
                    @update:model-value="actions.updateField(active, 'employeeId', $event)"
                    :items="active.employeeChoices"
                    item-title="name"
                    item-value="id"
                    label="Matched employee"
                    variant="outlined"
                    density="compact"
                    data-test="employee-choice" />
                </v-col>
                <v-col cols="12" sm="4">
                  <v-text-field
                    :disabled="writeLocked"
                    :model-value="active.assessmentDate"
                    @update:model-value="actions.updateField(active, 'assessmentDate', $event)"
                    type="date"
                    label="Historical assessment date"
                    variant="outlined"
                    density="compact"
                    data-test="assessment-date" />
                </v-col>
              </v-row>

              <v-checkbox
                density="compact"
                :disabled="writeLocked"
                :model-value="active.qualificationConfirmed"
                @update:model-value="
                  actions.updateField(active, 'qualificationConfirmed', $event === true)
                "
                label="I confirm the selected historical qualification."
                data-test="qualification-confirmed" />

              <v-checkbox
                density="compact"
                :disabled="writeLocked"
                :model-value="active.validityConfirmed"
                @update:model-value="
                  actions.updateField(active, 'validityConfirmed', $event === true)
                "
                label="I confirm the assessment date and validity of this historical source."
                data-test="validity-confirmed" />

              <v-row density="compact">
                <v-col cols="12" sm="6">
                  <v-text-field
                    :disabled="writeLocked"
                    :model-value="active.assessorLabel"
                    @update:model-value="actions.updateField(active, 'assessorLabel', $event)"
                    label="Original assessor source text (unverified unless matched)"
                    variant="outlined"
                    density="compact"
                    data-test="assessor-label" />
                </v-col>
                <v-col cols="12" sm="6">
                  <v-row density="compact">
                    <v-text-field
                      :disabled="writeLocked"
                      :model-value="active.assessorQuery"
                      label="Original assessor namecode (optional)"
                      variant="outlined"
                      density="compact"
                      data-test="assessor-query"
                      @update:model-value="actions.editAssessorQuery(active, $event)" />
                    <v-btn
                      variant="tonal"
                      :loading="active.matchingAssessor"
                      :disabled="writeLocked || !active.assessorQuery"
                      @click="actions.matchIdentity(active, 'assessor')">
                      Match original assessor
                    </v-btn>
                  </v-row>
                </v-col>
                <v-col cols="12">
                  <v-select
                    :disabled="writeLocked"
                    :model-value="active.assessorEmployeeId"
                    @update:model-value="actions.updateField(active, 'assessorEmployeeId', $event)"
                    :items="active.assessorChoices"
                    item-title="name"
                    item-value="id"
                    label="Verified original assessor (optional)"
                    variant="outlined"
                    density="compact"
                    clearable
                    data-test="assessor-choice" />
                </v-col>
              </v-row>
            </template>
          </section>
          <section
            v-show="step === 3"
            aria-labelledby="historical-review-current-step"
            data-test="historical-review-scores">
            <template v-if="active.inspection">
              <h3 class="text-title-medium">Criterion and level mapping</h3>

              <v-row
                v-for="code in Object.keys(active.mapping.criteria)"
                :key="code"
                density="compact"
                class="align-center">
                <v-col cols="12" sm="8">
                  <v-select
                    :disabled="writeLocked"
                    :model-value="active.mapping.criteria[code]"
                    @update:model-value="actions.updateCriterion(active, code, $event)"
                    :items="actions.criterionOptions(active)"
                    :label="`Source ${code} → compatible criterion`"
                    clearable
                    variant="outlined"
                    density="compact"
                    :data-test="`criterion-${code}`" />
                </v-col>
                <v-col cols="12" sm="4">
                  <v-checkbox
                    :disabled="writeLocked"
                    :model-value="active.mapping.excludedCodes.includes(code)"
                    :label="`Exclude source code ${code}`"
                    @update:model-value="actions.excludeCode(active, code, $event === true)" />
                </v-col>
              </v-row>

              <notice-message
                v-for="warning in active.mappingWarnings"
                :key="warning"
                type="warning">
                {{ warning }}
              </notice-message>

              <v-row density="compact">
                <v-col
                  v-for="score in Object.keys(active.mapping.levels)"
                  :key="score"
                  cols="12"
                  sm="6">
                  <v-select
                    :disabled="writeLocked"
                    :model-value="active.mapping.levels[score]"
                    @update:model-value="actions.updateLevel(active, score, $event)"
                    :items="actions.levelOptions(active)"
                    :label="`Source score ${score} → configured level`"
                    clearable
                    variant="outlined"
                    density="compact"
                    :data-test="`level-${score}`" />
                </v-col>
              </v-row>

              <v-checkbox
                :disabled="writeLocked"
                :model-value="active.mappingConfirmed"
                @update:model-value="
                  actions.updateField(active, 'mappingConfirmed', $event === true)
                "
                label="I have reviewed and confirm this file's criterion, score and exclusion mappings."
                data-test="mapping-confirmed" />

              <h3 class="text-title-medium mt-6 mb-3">Inspected source rows</h3>
              <v-data-table
                :headers="sourceHeaders"
                :items="active.inspection.rows"
                item-value="row"
                :items-per-page="10"
                density="compact"
                data-test="source-rows">
                <template #item="{ item }">
                  <tr>
                    <td>{{ item.row }} · {{ item.area }}</td>
                    <td>{{ criterionLabel({ code: item.code, name: item.title }) }}</td>
                    <td>{{ item.selfScore ?? "Unassessed" }}</td>
                    <td class="historical-narrative">{{ item.evidence }}</td>
                    <td>{{ item.assessorScore ?? "Unassessed" }}</td>
                    <td class="historical-narrative">{{ item.notes }}</td>
                  </tr>
                </template>
                <template #no-data>
                  <p class="py-6">No source criteria found. Check the selected columns.</p>
                </template>
              </v-data-table>
            </template>
          </section>
        </template>
        <section
          v-show="step === 4"
          aria-labelledby="historical-review-current-step"
          data-test="historical-review-batch">
          <v-list aria-label="Selected file readiness" class="mb-4">
            <v-list-item
              v-for="file in drafts"
              :key="file.key"
              :value="file.key"
              :title="file.filename"
              :subtitle="fileReadiness(file.key)">
              <template #title>
                <span class="historical-narrative">{{ file.filename }}</span>
              </template>
              <template #append>
                <v-btn
                  variant="text"
                  size="small"
                  :disabled="writeLocked || checking"
                  :aria-label="`Review ${file.filename}`"
                  @click="reviewFile(file.key)">
                  Review file
                </v-btn>
              </template>
            </v-list-item>
          </v-list>
          <template v-if="employeeGroups.length">
            <h3 class="text-title-medium mt-6 mb-3">
              Qualification backfill - one decision per employee
            </h3>
            <p class="text-body-small mb-3">
              Fill only when no qualification is recorded. Existing recognition and primary
              qualification are never overwritten; revoked recognition is not automatically
              reinstated. A confirmed upload matching the existing profile qualification can record
              its missing formal award without changing the profile.
            </p>
            <div v-for="group in employeeGroups" :key="group.id">
              <v-select
                :disabled="writeLocked"
                :model-value="backfill[String(group.id)]"
                @update:model-value="actions.updateBackfill(group.id, $event)"
                :items="[
                  { title: 'Leave unchanged (no backfill)', value: null },
                  ...group.qualifications,
                ]"
                :label="`${group.name} · confirmed backfill qualification`"
                variant="outlined"
                density="compact"
                :data-test="`backfill-${group.id}`" />
              <v-checkbox
                v-if="backfill[String(group.id)] != null"
                :disabled="writeLocked"
                :model-value="reaward[String(group.id)] === backfill[String(group.id)]"
                @update:model-value="actions.updateReaward(group.id, $event === true)"
                :label="`${group.name} · I confirm re-awarding this qualification if previously revoked, using a new assessment. The previous revocation will remain in history.`"
                :data-test="`reaward-${group.id}`" />
            </div>
          </template>

          <notice-message v-if="checkError" type="error">{{ checkError }}</notice-message>

          <p v-if="checking" role="status">Checking proposed imports…</p>

          <ul v-if="validationErrors.length" class="text-body-small mt-3 pl-5">
            <li v-for="error in validationErrors" :key="error">{{ error }}</li>
          </ul>

          <section v-if="preview" class="mt-6" data-test="import-preview">
            <h3 class="text-title-medium mb-3">Proposed actions - not yet imported</h3>
            <p class="text-body-small">
              Each employee's selected files are atomic; the whole batch is not. Remove invalid
              employees or files and check again before importing.
            </p>
            <v-card
              v-for="(file, index) in preview.files"
              :key="`${file.filename}-${index}`"
              variant="outlined"
              class="mt-3">
              <v-card-text>
                <strong>{{ file.filename }}</strong>
                · {{ actions.employeeName(file.employeeId) }} ·
                {{ actions.qualificationName(file.competencyId) }} · {{ file.assessmentDate }} ·
                {{ file.criteria }} criteria
                <v-chip
                  class="ml-2"
                  size="small"
                  variant="outlined"
                  :color="
                    file.status === 'invalid'
                      ? 'error'
                      : file.status === 'duplicate'
                        ? 'warning'
                        : 'info'
                  ">
                  {{
                    file.status === "new"
                      ? "New historical record"
                      : file.status === "duplicate"
                        ? "Duplicate - skip"
                        : file.status === "supplement"
                          ? "Add omitted evidence"
                          : "Invalid"
                  }}
                </v-chip>
                <p v-for="error in file.errors" :key="error" class="text-error mt-2">{{ error }}</p>
                <p v-for="warning in file.warnings" :key="warning" class="mt-2">{{ warning }}</p>
              </v-card-text>
            </v-card>
            <div v-for="employee in preview.employees" :key="employee.employeeId" class="mt-4">
              <strong>{{ actions.employeeName(employee.employeeId) }}</strong>
              · {{ employee.status === "imported" ? "Ready" : "Invalid" }} ·
              {{ employee.imported }} new / {{ employee.skipped }} duplicates skipped ·
              <span v-if="employee.supplemented">
                {{ employee.supplemented }} existing assessment(s) supplemented ·
              </span>
              {{ actions.qualificationAction(employee.qualification) }}
              <p v-for="error in employee.errors" :key="error" class="text-error">{{ error }}</p>
              <v-btn
                variant="text"
                size="small"
                color="warning"
                :disabled="writeLocked"
                @click="actions.removeEmployee(employee.employeeId)">
                Remove employee from batch
              </v-btn>
            </div>
          </section>
        </section>
      </v-card-text>
      <v-card-actions class="flex-wrap ga-2">
        <v-btn variant="text" :disabled="writeLocked" @click="updateOpen(false)">
          Close review
        </v-btn>
        <v-spacer />
        <v-btn
          v-if="step > 1"
          variant="text"
          :disabled="writeLocked || checking"
          data-test="historical-review-back"
          @click="goToStep(step - 1)">
          Back
        </v-btn>
        <v-btn
          v-if="step < 4"
          color="primary"
          variant="flat"
          :disabled="!canNext"
          data-test="historical-review-next"
          @click="goToStep(step + 1)">
          Next
        </v-btn>
        <template v-else>
          <v-btn color="primary" :loading="checking" :disabled="!canCheck" @click="checkBatch">
            Check import
          </v-btn>
          <v-btn
            v-if="preview"
            color="secondary"
            :disabled="!canImportChecked"
            @click="confirmBatch">
            Review and import
          </v-btn>
        </template>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { criterionLabel, type HistoricalColumns } from "@nlistly/shared";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import { useDisplay } from "@/composables/common/useDisplay";
import type {
  HistoricalAssessmentReviewState,
  HistoricalAssessmentReviewActions,
  HistoricalAssessmentFileStep,
  HistoricalAssessmentStepErrors,
} from "./historicalAssessmentReview";

const props = defineProps<
  HistoricalAssessmentReviewState & {
    modelValue: boolean;
    activeKey: number | null;
    actions: HistoricalAssessmentReviewActions;
  }
>();
const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  "update:activeKey": [value: number | null];
}>();
const { mobile } = useDisplay();
function updateOpen(value: boolean) {
  if (!props.writeLocked) emit("update:modelValue", value);
}
function selectFile(value: number | null) {
  if (props.writeLocked || props.checking) return;
  batchReview.value = false;
  emit("update:activeKey", value);
}

type WizardStep = HistoricalAssessmentFileStep | 4;
const steps = [
  { value: 1, title: "Source" },
  { value: 2, title: "People" },
  { value: 3, title: "Scores" },
  { value: 4, title: "Batch review" },
] as const;
const fileSteps: readonly HistoricalAssessmentFileStep[] = [1, 2, 3];
const positions = ref<Partial<Record<number, HistoricalAssessmentFileStep>>>({});
const batchReview = ref(false);
const stepHeading = ref<HTMLElement | null>(null);
const step = computed<WizardStep>(() =>
  batchReview.value ? 4 : props.activeKey === null ? 1 : (positions.value[props.activeKey] ?? 1)
);
function errorsFor(key: number): HistoricalAssessmentStepErrors {
  return props.fileValidation[key] ?? { 1: ["Finish inspecting this file."], 2: [], 3: [] };
}
const currentErrors = computed(() =>
  step.value === 4 || props.activeKey === null ? [] : errorsFor(props.activeKey)[step.value]
);
function canVisitStep(target: WizardStep): boolean {
  if (!props.active) return false;
  if (target <= step.value) return true;
  const errors = errorsFor(props.active.key);
  return fileSteps.filter((value) => value < target).every((value) => !errors[value].length);
}
const canNext = computed(
  () =>
    !props.writeLocked &&
    !props.checking &&
    step.value < 4 &&
    canVisitStep((step.value + 1) as WizardStep)
);
function goToStep(value: unknown) {
  if (
    props.writeLocked ||
    props.checking ||
    typeof value !== "number" ||
    !steps.some((item) => item.value === value)
  )
    return;
  const target = value as WizardStep;
  if (!canVisitStep(target)) return;
  batchReview.value = target === 4;
  if (target !== 4 && props.activeKey !== null) positions.value[props.activeKey] = target;
}
function stepComplete(value: WizardStep) {
  return value === 4
    ? props.canImportChecked
    : props.activeKey !== null && !errorsFor(props.activeKey)[value].length;
}
function fileReadiness(key: number) {
  const missing = fileSteps
    .filter((value) => errorsFor(key)[value].length)
    .map((value) => steps[value - 1]!.title);
  return missing.length ? `Needs ${missing.join(", ")}` : "Ready for check";
}
function reviewFile(key: number) {
  if (props.writeLocked || props.checking) return;
  const first = fileSteps.find((value) => errorsFor(key)[value].length);
  positions.value[key] = first ?? positions.value[key] ?? 3;
  selectFile(key);
}
function checkBatch() {
  if (step.value === 4 && !props.writeLocked && props.canCheck) void props.actions.checkImport();
}
function confirmBatch() {
  if (step.value === 4 && !props.writeLocked && props.canImportChecked)
    props.actions.openConfirmation();
}
watch(
  () => props.activeKey,
  () => {
    batchReview.value = false;
  }
);
watch(
  () => props.drafts.map((draft) => draft.key),
  (keys, oldKeys) => {
    positions.value = Object.fromEntries(
      keys
        .filter((key) => positions.value[key] !== undefined)
        .map((key) => [key, positions.value[key]])
    );
    if (!keys.length || (oldKeys?.length && !keys.some((key) => oldKeys.includes(key))))
      batchReview.value = false;
  }
);
watch([step, () => props.modelValue], async ([, open]) => {
  if (!open) return;
  await nextTick();
  stepHeading.value?.closest(".v-card-text")?.scrollTo?.({ top: 0, behavior: "instant" });
  stepHeading.value?.focus({ preventScroll: true });
  stepHeading.value?.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "instant" });
});

const columnFields: Array<{ key: keyof HistoricalColumns; label: string }> = [
  { key: "area", label: "Area column" },
  { key: "code", label: "Code column" },
  { key: "title", label: "Title column" },
  { key: "selfScore", label: "Self score column" },
  { key: "evidence", label: "Evidence column" },
  { key: "assessorScore", label: "Assessor score column" },
  { key: "notes", label: "Assessor notes column" },
];
const sourceHeaders = [
  { title: "Row / area", key: "row" },
  { title: "Code / title", key: "code" },
  { title: "Self score", key: "selfScore" },
  { title: "Self evidence", key: "evidence" },
  { title: "Assessor score", key: "assessorScore" },
  { title: "Assessor comment", key: "notes" },
];
</script>

<style scoped>
.historical-narrative {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
