<template>
  <section class="mt-6" aria-labelledby="mapping-title">
    <h2 id="mapping-title" class="text-title-large mb-2">Map your columns</h2>
    <section class="mb-5" aria-labelledby="ownership-defaults-title">
      <h3 id="ownership-defaults-title" class="text-body-large mb-2">
        New requisition ownership defaults
      </h3>
      <p class="text-body-medium text-medium-emphasis mb-3">
        Explicit ownership applies to new requisitions only. Existing ownership is preserved. Names
        and CSV text never assign owners; select the actual employees and recheck the preview.
      </p>
      <v-row density="compact">
        <v-col cols="12" md="4">
          <v-autocomplete
            :model-value="orgUnitId"
            :items="ownershipOptions.units"
            item-title="name"
            item-value="id"
            label="Default department *"
            clearable
            :disabled="disabled"
            @update:model-value="setOwnership('department', $event)" />
        </v-col>
        <v-col cols="12" md="4">
          <v-autocomplete
            :model-value="managerId"
            :items="managerChoices"
            item-title="title"
            item-value="id"
            label="Default hiring manager *"
            clearable
            :disabled="disabled"
            @update:model-value="setOwnership('manager', $event)" />
        </v-col>
        <v-col cols="12" md="4">
          <v-autocomplete
            :model-value="recruiterIds"
            :items="recruiterChoices"
            item-title="title"
            item-value="id"
            label="Default recruiters *"
            multiple
            chips
            closable-chips
            :disabled="disabled"
            @update:model-value="setOwnership('recruiters', $event)" />
        </v-col>
      </v-row>
    </section>
    <p class="text-body-medium text-medium-emphasis mb-4">
      {{ inspection.rowCount }} data rows found. Choose the CSV column for each field. Defaults fill
      blank cells only; unmap a column to use its default throughout. Role and Location are needed
      only for new requisitions.
    </p>
    <v-alert
      v-for="warning in inspection.warnings"
      :key="warning"
      type="warning"
      variant="tonal"
      class="mb-3">
      {{ warning }}
    </v-alert>
    <v-alert v-if="!hasApplicantNames" type="info" variant="tonal" class="mb-4">
      No applicant name columns are mapped. This imports requisitions only. Map first and last
      names, or a full name, to import applicants.
    </v-alert>
    <div v-for="field in visibleFields" :key="field.key" class="mapping-row">
      <div class="mapping-label d-flex flex-column ga-1">
        <strong>{{ field.label }}</strong>
        <span v-if="field.required" class="text-body-small text-medium-emphasis">
          {{
            field.key === "req" ? "Required on every selected row" : "Required for new requisitions"
          }}
        </span>
      </div>
      <div>
        <v-select
          :model-value="modelValue.mapping?.[field.key] ?? -1"
          :items="columnItems"
          :label="`CSV column for ${field.label}`"
          variant="outlined"
          density="compact"
          hide-details
          :disabled="disabled"
          @update:model-value="setColumn(field.key, $event)" />
        <p
          class="ma-0 mt-2 text-truncate text-body-small text-medium-emphasis"
          :title="sample(field.key)">
          {{ sample(field.key) }}
        </p>
      </div>
      <div>
        <v-combobox
          v-if="workdayDefaultFields.includes(field.key)"
          :model-value="modelValue.defaults?.[field.key] ?? ''"
          :items="defaultItems(field.key)"
          :label="`Default ${field.label}`"
          variant="outlined"
          density="compact"
          hide-details
          clearable
          :disabled="disabled"
          @update:model-value="setDefault(field.key, $event)" />
        <span v-else class="text-body-small text-medium-emphasis">
          {{
            field.key === "req"
              ? "Identifiers must come from the CSV."
              : "Names are never invented or defaulted."
          }}
        </span>
      </div>
    </div>
    <v-btn
      size="small"
      variant="text"
      color="primary"
      :aria-expanded="showOptional"
      :disabled="disabled"
      @click="showOptional = !showOptional">
      Optional columns ({{ optionalCount }})
    </v-btn>
    <p class="text-body-small text-medium-emphasis mt-2">
      Unmapped optional fields keep their ordinary initial values. Extra CSV columns are ignored.
      Existing requisitions and applications are never updated.
    </p>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  workdayDefaultFields,
  workdayFields,
  type WorkdayCsvInspection,
  type WorkdayField,
  type WorkdayImportOptions,
  type OrganisationOptions,
} from "@nlistly/shared";
const props = withDefaults(
  defineProps<{
    inspection: WorkdayCsvInspection;
    modelValue: WorkdayImportOptions;
    disabled?: boolean;
    choices?: Partial<Record<WorkdayField, string[]>>;
    ownershipOptions?: OrganisationOptions;
  }>(),
  { disabled: false, choices: () => ({}), ownershipOptions: () => ({ units: [], employees: [] }) }
);
const emit = defineEmits<{ "update:modelValue": [value: WorkdayImportOptions] }>();
const showOptional = ref(false);
const orgUnitId = ref<number | null>(null),
  managerId = ref<number | null>(null),
  recruiterIds = ref<number[]>([]);
watch(
  () => props.modelValue.ownership,
  (ownership) => {
    if (!ownership) return;
    orgUnitId.value = ownership.orgUnitId;
    managerId.value = ownership.hiringManagerEmployeeId;
    recruiterIds.value = [...ownership.recruiterEmployeeIds];
  },
  { immediate: true }
);
const ownerChoices = computed(() =>
  props.ownershipOptions.employees.map((employee) => ({
    ...employee,
    title: `${employee.firstName} ${employee.lastName}${employee.namecode ? ` · ${employee.namecode}` : ""}`,
  }))
);
const managerChoices = computed(() => ownerChoices.value.filter((employee) => employee.canReview));
const recruiterChoices = computed(() =>
  ownerChoices.value.filter((employee) => employee.canRecruit)
);
function setOwnership(field: "department" | "manager" | "recruiters", value: unknown) {
  if (props.disabled) return;
  if (field === "recruiters") {
    recruiterIds.value = Array.isArray(value)
      ? value.filter(
          (id): id is number =>
            typeof id === "number" && recruiterChoices.value.some((employee) => employee.id === id)
        )
      : [];
  } else {
    const id = typeof value === "number" && Number.isSafeInteger(value) ? value : null;
    if (field === "department") orgUnitId.value = id;
    else managerId.value = id;
  }
  const valid =
    props.ownershipOptions.units.some((unit) => unit.id === orgUnitId.value) &&
    managerChoices.value.some((employee) => employee.id === managerId.value) &&
    recruiterIds.value.length > 0;
  emit("update:modelValue", {
    ...props.modelValue,
    ownership: valid
      ? {
          orgUnitId: orgUnitId.value!,
          hiringManagerEmployeeId: managerId.value!,
          recruiterEmployeeIds: [...new Set(recruiterIds.value)],
        }
      : undefined,
  });
}
const primaryFields: WorkdayField[] = [
  "req",
  "role",
  "location",
  "firstName",
  "lastName",
  "applicantName",
];
const optionalCount = workdayFields.length - primaryFields.length;
const visibleFields = computed(() =>
  workdayFields.filter((field) => showOptional.value || primaryFields.includes(field.key))
);
const hasApplicantNames = computed(() =>
  ["firstName", "lastName", "applicantName"].some(
    (field) => typeof props.modelValue.mapping?.[field as WorkdayField] === "number"
  )
);
const columnItems = computed(() => [
  { title: "Not imported / use default", value: -1 },
  ...props.inspection.columns.map((column) => ({
    title: `${column.index + 1} · ${column.label || "(unnamed column)"}${column.samples[0] ? ` · ${column.samples[0]}` : ""}`,
    value: column.index,
  })),
]);
function sample(field: WorkdayField): string {
  const index = props.modelValue.mapping?.[field];
  return typeof index === "number"
    ? props.inspection.columns.find((column) => column.index === index)?.samples.join(" · ") ||
        "No sample value"
    : "No CSV column selected";
}
function defaultItems(field: WorkdayField): string[] {
  return props.choices[field] ?? [];
}
function setColumn(field: WorkdayField, index: unknown) {
  if (typeof index !== "number") return;
  emit("update:modelValue", {
    ...props.modelValue,
    mapping: { ...props.modelValue.mapping, [field]: index < 0 ? null : index },
  });
}
function setDefault(field: WorkdayField, value: unknown) {
  if (value !== null && typeof value !== "string") return;
  const defaults = { ...props.modelValue.defaults };
  if (typeof value === "string" && value.trim()) defaults[field] = value;
  else delete defaults[field];
  emit("update:modelValue", { ...props.modelValue, defaults });
}
</script>

<style scoped>
.mapping-row {
  display: grid;
  grid-template-columns: minmax(140px, 0.65fr) minmax(0, 1.3fr) minmax(0, 1fr);
  align-items: start;
  gap: 24px;
  padding: 12px 0;
}
.mapping-label {
  padding-top: 6px;
}
@media (max-width: 800px) {
  .mapping-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    padding: 16px 0;
  }
}
</style>
