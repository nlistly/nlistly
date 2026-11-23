<template>
  <v-dialog
    :model-value="modelValue"
    max-width="860"
    class="capability-dialog"
    persistent
    @update:model-value="emit('update:modelValue', $event)">
    <v-card>
      <v-card-title>
        Assignment exception · {{ employee.firstName }} {{ employee.lastName }}
      </v-card-title>
      <v-card-text>
        <notice-message v-if="error" type="error">{{ error }}</notice-message>
        <p>
          Exact required qualification is not recorded or could not be verified. This changed role
          needs explicit approval from its named discipline lead, then a separate Save employee. A
          pending request does not save the employee or award a qualification.
        </p>
        <p>
          Target {{ targetRole.name }} · Required qualification ID {{ targetRole.competencyId }} ·
          Starting role {{ employee.roleId ?? "none" }}. All assignment and requirement revision
          bindings are captured and revalidated by the server.
        </p>
        <notice-message v-if="!mayEdit" type="info">
          Existing employee-edit authority is required. A capability appointment alone does not
          grant it.
        </notice-message>
        <v-textarea
          v-model="reason"
          label="Assignment exception reason"
          maxlength="4000"
          :disabled="busy || !mayEdit || !!active" />
        <v-btn :disabled="busy || !mayEdit || !!active || !fresh" @click="requestApproval">
          Request discipline lead approval
        </v-btn>
        <v-btn :disabled="busy" @click="refresh">Refresh exception status</v-btn>
        <section v-for="row in relevant" :key="row.id" class="my-4">
          <h3>Request {{ row.id }} · {{ row.state }} · Version {{ row.version }}</h3>
          <p>{{ row.requestReason }}</p>
          <p>
            Requested by {{ row.requestedByName ?? "Unverified historical requester" }} · Starting
            assignment revision {{ row.startingRoleRevision }} · Requirement revision
            {{ row.requiredCompetencyRevision }}
          </p>
          <p v-if="row.decisionReason">
            Decision: {{ row.decisionReason }} · {{ row.decidedByName ?? "Unknown employee" }}
          </p>
          <v-btn
            v-if="row.state === 'approved' && matches(row)"
            :disabled="busy || !fresh || !mayEdit"
            @click="useApproved(row.id)">
            Use approved exception
          </v-btn>
          <v-btn
            v-if="
              mayEdit &&
              row.requestedByEmployeeId !== null &&
              row.requestedByEmployeeId === employeeId &&
              ['pending', 'approved'].includes(row.state)
            "
            :disabled="busy || !fresh"
            @click="withdraw(row)">
            Withdraw exception
          </v-btn>
        </section>
        <p v-if="fresh && !relevant.length">
          No assignment exception recorded for this employee and target role.
        </p>
        <v-btn :disabled="busy" @click="emit('update:modelValue', false)">Close exception</v-btn>
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  canEditEmployee,
  type CapabilityAssignmentException,
  type Employee,
} from "@nlistly/shared";
import { capabilityError, capabilityRequest } from "@/composables/capability/useCapability";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
const props = defineProps<{
  modelValue: boolean;
  employee: Pick<Employee, "id" | "firstName" | "lastName" | "roleId" | "securityRole">;
  targetRole: { id: number; name: string; competencyId: number };
}>();
const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  approved: [row: CapabilityAssignmentException];
}>();
const { role, employeeId } = useCurrentUser();
const mayEdit = computed(
  () =>
    employeeId.value !== props.employee.id &&
    canEditEmployee(role.value, props.employee.securityRole)
);
const rows = ref<CapabilityAssignmentException[]>([]),
  reason = ref(""),
  error = ref(""),
  busy = ref(false),
  fresh = ref(false),
  created = ref<CapabilityAssignmentException | null>(null);
const relevant = computed(() =>
  rows.value.filter(
    (r) => r.employeeId === props.employee.id && r.targetRoleId === props.targetRole.id
  )
);
function matches(row: CapabilityAssignmentException) {
  return (
    row.employeeId === props.employee.id &&
    row.startingRoleId === props.employee.roleId &&
    row.targetRoleId === props.targetRole.id &&
    row.requiredCompetencyId === props.targetRole.competencyId
  );
}
const active = computed(
  () =>
    relevant.value.find((r) => matches(r) && ["pending", "approved"].includes(r.state)) ??
    (created.value &&
    matches(created.value) &&
    ["pending", "approved"].includes(created.value.state)
      ? created.value
      : null)
);
let generation = 0;
async function readStatus() {
  const request = ++generation;
  fresh.value = false;
  const result = await capabilityRequest<CapabilityAssignmentException[]>("/assignment-exceptions");
  if (request === generation) {
    rows.value = result;
    fresh.value = true;
    created.value = null;
  }
  return result;
}
async function refresh() {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await readStatus();
  } catch (cause) {
    error.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
async function requestApproval() {
  if (busy.value || !mayEdit.value || active.value || !fresh.value) return;
  if (!reason.value.trim() || reason.value.length > 4000) {
    error.value = "Provide a reason for the named discipline lead (maximum 4,000 characters).";
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    const saved = await capabilityRequest<CapabilityAssignmentException>(
      "/assignment-exceptions",
      "POST",
      { employeeId: props.employee.id, targetRoleId: props.targetRole.id, reason: reason.value }
    );
    created.value = saved;
    rows.value = [...rows.value, saved];
    await readStatus();
  } catch (cause) {
    error.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
async function useApproved(id: number) {
  if (busy.value || !mayEdit.value || !fresh.value) return;
  busy.value = true;
  error.value = "";
  try {
    const current = (await readStatus()).find((r) => r.id === id);
    if (!current || current.state !== "approved" || !matches(current))
      throw new Error(
        "This approval no longer matches the current assignment. Refresh and request a current binding."
      );
    emit("approved", current);
    emit("update:modelValue", false);
  } catch (cause) {
    error.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
async function withdraw(row: CapabilityAssignmentException) {
  if (
    busy.value ||
    !mayEdit.value ||
    row.requestedByEmployeeId === null ||
    row.requestedByEmployeeId !== employeeId.value
  )
    return;
  busy.value = true;
  error.value = "";
  try {
    const saved = await capabilityRequest<CapabilityAssignmentException>(
      `/assignment-exceptions/${row.id}/withdraw`,
      "POST",
      { version: row.version }
    );
    rows.value = rows.value.map((r) => (r.id === saved.id ? saved : r));
    created.value = null;
    await readStatus();
  } catch (cause) {
    error.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
watch(
  () => props.modelValue,
  (open) => {
    if (open) void refresh();
  },
  { immediate: true }
);
</script>
