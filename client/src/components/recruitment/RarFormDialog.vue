<template>
  <v-dialog v-model="open" max-width="720px" :persistent="isSaving || isDeleting">
    <v-card>
      <v-card-title>{{ isEdit ? "Edit RAR" : "Create RAR" }}</v-card-title>
      <v-card-text>
        <notice-message type="error" v-if="error">{{ error }}</notice-message>
        <v-form @submit.prevent="save">
          <v-row density="compact">
            <v-col cols="12" md="6">
              <v-autocomplete
                v-model="form.orgUnitId"
                :items="ownership.units"
                item-title="name"
                item-value="id"
                label="Department *"
                required
                :disabled="isSaving || ownershipLoading" />
            </v-col>
            <v-col cols="12" md="6">
              <v-select
                v-model="form.locationId"
                :items="options.locations"
                item-title="name"
                item-value="id"
                label="Location *"
                required />
            </v-col>
            <v-col cols="12" md="6">
              <v-text-field v-model="form.link" label="RAR *" required />
            </v-col>
            <v-col cols="12" md="6">
              <v-text-field v-model="form.req" label="REQ" />
            </v-col>
            <v-col cols="12" md="6">
              <v-select
                v-model="form.roleId"
                :items="options.roles"
                item-title="name"
                item-value="id"
                label="Role *"
                required />
            </v-col>
            <v-col cols="12" md="2">
              <v-text-field
                v-model.number="form.quantity"
                :rules="[quantityRule]"
                label="Quantity *"
                type="number"
                min="1"
                max="99"
                step="1"
                required />
            </v-col>
            <v-col cols="12" md="4">
              <v-select
                v-model="form.statusId"
                :items="options.statuses"
                :item-title="(status) => `${status.sortOrder}: ${status.name}`"
                item-value="id"
                label="Status *"
                required />
            </v-col>
            <v-col cols="12">
              <v-checkbox v-model="form.isGraduate" label="Graduate requisition" hide-details />
              <v-text-field v-model="form.why" label="Why" />
            </v-col>
            <v-col cols="12" md="6">
              <v-autocomplete
                v-model="form.hiringManagerEmployeeId"
                :items="managerChoices"
                item-title="title"
                item-value="id"
                label="Hiring manager *"
                required
                :disabled="isSaving || ownershipLoading"
                clearable />
            </v-col>
            <v-col cols="12" md="6">
              <v-autocomplete
                v-model="form.recruiterEmployeeIds"
                :items="recruiterChoices"
                item-title="title"
                item-value="id"
                label="Recruiters *"
                multiple
                chips
                closable-chips
                required
                :disabled="isSaving || ownershipLoading" />
            </v-col>
            <v-col cols="12">
              <v-textarea v-model="form.notes" auto-grow label="Notes" rows="3" />
            </v-col>
          </v-row>
          <v-btn
            color="primary"
            :loading="isSaving"
            :disabled="ownershipLoading || !!ownershipError || isDeleting"
            type="submit">
            Save RAR
          </v-btn>
          <v-btn class="ml-2" :disabled="isSaving || isDeleting" @click="cancel">Cancel</v-btn>
          <v-btn
            v-if="isEdit"
            class="ml-2"
            color="error"
            :disabled="isSaving || isDeleting"
            @click="openDeleteDialog">
            Delete
          </v-btn>
        </v-form>
      </v-card-text>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-if="isEdit"
    v-model="showDeleteDialog"
    title="Delete this RAR?"
    message="This will permanently remove the RAR."
    confirm-label="Delete"
    confirm-color="error"
    :loading="isDeleting"
    :error="deleteError"
    @confirm="confirmDelete" />
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { Rar, RarInput, RarOptions, OrganisationOptions } from "@nlistly/shared";
import NoticeMessage from "../common/NoticeMessage.vue";
import ConfirmDialog from "../common/ConfirmDialog.vue";

type RarForm = Omit<
  RarInput,
  "roleId" | "locationId" | "statusId" | "updatedAt" | "orgUnitId" | "hiringManagerEmployeeId"
> & {
  roleId: number | null;
  locationId: number | null;
  statusId: number | null;
  orgUnitId: number | null;
  hiringManagerEmployeeId: number | null;
  recruiterEmployeeIds: number[];
};

const props = defineProps<{
  modelValue: boolean;
  rar: Rar | null;
  options: RarOptions;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "saved"): void;
  (e: "deleted"): void;
}>();

const open = computed({
  get: () => props.modelValue,
  set: (value) => emit("update:modelValue", value),
});

const isEdit = computed(() => props.rar !== null);
const error = ref("");
const isSaving = ref(false);
const isDeleting = ref(false);
const deleteError = ref("");
const showDeleteDialog = ref(false);
const ownership = ref<OrganisationOptions>({ units: [], employees: [] });
const ownershipLoading = ref(false);
const ownershipError = ref("");
const ownerChoices = computed(() =>
  ownership.value.employees.map((employee) => ({
    ...employee,
    title: `${employee.firstName} ${employee.lastName}${employee.namecode ? ` · ${employee.namecode}` : ""}`,
  }))
);
const managerChoices = computed(() => ownerChoices.value.filter((employee) => employee.canReview));
const recruiterChoices = computed(() =>
  ownerChoices.value.filter((employee) => employee.canRecruit)
);
let ownershipSequence = 0;
async function loadOwnership() {
  const sequence = ++ownershipSequence;
  ownership.value = { units: [], employees: [] };
  ownershipLoading.value = true;
  ownershipError.value = "";
  try {
    const response = await fetch(
      `/api/organisation/options${props.rar ? `?rarId=${props.rar.id}` : ""}`
    );
    if (!response.ok)
      throw new Error((await response.json()).error ?? "Unable to load ownership options.");
    const payload = (await response.json()) as OrganisationOptions;
    if (sequence === ownershipSequence && open.value) ownership.value = payload;
  } catch (cause) {
    if (sequence === ownershipSequence && open.value)
      ownershipError.value =
        cause instanceof Error ? cause.message : "Unable to load ownership options.";
  } finally {
    if (sequence === ownershipSequence) ownershipLoading.value = false;
  }
}

const form = ref<RarForm>({
  orgUnitId: null,
  hiringManagerEmployeeId: null,
  recruiterEmployeeIds: [],
  isGraduate: false,
  link: "",
  req: "",
  why: "",
  notes: "",
  roleId: null,
  quantity: 1,
  locationId: null,
  statusId: null,
});

function emptyForm(): RarForm {
  return {
    orgUnitId: null,
    hiringManagerEmployeeId: null,
    recruiterEmployeeIds: [],
    isGraduate: false,
    link: "",
    req: "",
    why: "",
    notes: "",
    roleId: null,
    quantity: 1,
    locationId: null,
    statusId: props.options.statuses[0]?.id ?? null,
  };
}

function quantityRule(value: number) {
  return (
    (Number.isInteger(value) && value >= 1 && value <= 99) ||
    "Quantity must be a whole number between 1 and 99."
  );
}

// Reset on open so a previous entry's draft cannot leak into another form.
watch(
  () => [props.modelValue, props.rar?.id] as const,
  ([isOpen]) => {
    if (!isOpen) {
      ++ownershipSequence;
      ownership.value = { units: [], employees: [] };
      ownershipLoading.value = false;
      return;
    }
    error.value = "";
    showDeleteDialog.value = false;
    deleteError.value = "";
    void loadOwnership();
    if (props.rar) {
      form.value = {
        orgUnitId: props.rar.orgUnitId ?? null,
        hiringManagerEmployeeId: props.rar.hiringManagerEmployeeId ?? null,
        recruiterEmployeeIds: [...(props.rar.recruiterEmployeeIds ?? [])],
        isGraduate: props.rar.isGraduate ?? false,
        link: props.rar.link,
        req: props.rar.req ?? "",
        why: props.rar.why ?? "",
        notes: props.rar.notes ?? "",
        roleId: props.rar.roleId,
        quantity: props.rar.quantity,
        locationId: props.rar.locationId,
        statusId: props.rar.statusId,
      };
    } else {
      form.value = emptyForm();
    }
  },
  { immediate: true }
);

function cancel() {
  if (isSaving.value || isDeleting.value) return;
  open.value = false;
}

async function save() {
  if (isSaving.value || isDeleting.value || ownershipLoading.value || ownershipError.value) return;
  error.value = "";
  if (
    !ownership.value.units.some((unit) => unit.id === form.value.orgUnitId) ||
    !managerChoices.value.some((employee) => employee.id === form.value.hiringManagerEmployeeId) ||
    !form.value.recruiterEmployeeIds.length ||
    form.value.recruiterEmployeeIds.some(
      (id) => !recruiterChoices.value.some((employee) => employee.id === id)
    )
  ) {
    error.value =
      "Choose a department, an eligible hiring manager and at least one eligible recruiter.";
    return;
  }
  if (quantityRule(form.value.quantity) !== true) {
    error.value = "Quantity must be a whole number between 1 and 99.";
    return;
  }
  isSaving.value = true;
  try {
    const url = props.rar ? `/api/rars/${props.rar.id}` : "/api/rars";
    const response = await fetch(url, {
      method: props.rar ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(form.value),
    });
    if (!response.ok) throw new Error((await response.json()).error ?? "Unable to save RAR.");
    emit("saved");
    open.value = false;
  } catch (err) {
    error.value = err instanceof Error ? err.message : "Unable to save RAR.";
  } finally {
    isSaving.value = false;
  }
}

function openDeleteDialog() {
  if (!props.rar || isSaving.value || isDeleting.value || !open.value) return;
  deleteError.value = "";
  isDeleting.value = false;
  showDeleteDialog.value = true;
}

async function confirmDelete() {
  if (!props.rar || isDeleting.value || isSaving.value || !open.value || !showDeleteDialog.value)
    return;
  isDeleting.value = true;
  deleteError.value = "";
  try {
    const response = await fetch(`/api/rars/${props.rar.id}`, { method: "DELETE" });
    if (!response.ok) throw new Error((await response.json()).error ?? "Unable to delete RAR.");
    emit("deleted");
    showDeleteDialog.value = false;
    open.value = false;
  } catch (err) {
    deleteError.value = err instanceof Error ? err.message : "Unable to delete RAR.";
  } finally {
    isDeleting.value = false;
  }
}
</script>
