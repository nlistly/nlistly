<template>
  <v-dialog
    v-if="can('manage:people')"
    v-model="showEmployee"
    :persistent="saving"
    aria-labelledby="employee-link-title"
    max-width="720">
    <v-card>
      <v-card-title id="employee-link-title">
        {{ linkOnly ? "Link employee" : "Create or link employee" }}
      </v-card-title>
      <v-card-text>
        <notice-message v-if="employeeError" type="error">{{ employeeError }}</notice-message>
        <p v-if="!linkOnly" class="text-body-medium mb-4">
          This explicit action preserves all applicant applications and workflow history. It does
          not grant app access or change application status.
        </p>
        <loading-indicator v-if="employeeLoading" />
        <v-btn v-else-if="!linkingApplicantId" variant="text" @click="showEmployee = false">
          Close
        </v-btn>
        <div v-else-if="employeeLinkWritten">
          <v-btn color="primary" :loading="saving" @click="saveEmployeeLink">Check link</v-btn>
          <v-btn class="ml-2" variant="text" :disabled="saving" @click="showEmployee = false">
            Close
          </v-btn>
        </div>
        <v-form v-else data-test="employee-form" @submit.prevent="requestEmployeeLink">
          <p v-if="linkOnly" class="text-body-medium mb-4">
            Select the active employee record for {{ applicantName }}.
          </p>
          <v-select
            v-else
            v-model="employeeMode"
            :items="employeeModes"
            label="Employee action"
            data-test="employee-mode" />
          <v-autocomplete
            v-if="employeeMode === 'link'"
            v-model="existingEmployeeId"
            :items="employeeChoices"
            item-title="title"
            item-value="id"
            label="Existing employee"
            placeholder="Search by name, employee ID or namecode"
            no-data-text="No matching employees"
            data-test="existing-employee"
            clearable />
          <v-row v-else>
            <v-col cols="12">
              <v-select
                v-model="employeeOrgUnitId"
                :items="employeeOrgUnits"
                item-title="name"
                item-value="id"
                label="Department *"
                data-test="employee-department"
                required
                density="compact"
                variant="outlined" />
              <notice-message v-if="!employeeOrgUnits.length" type="warning">
                Explicit department scope is required to create an employee. Ask an administrator to
                grant the appropriate scope, or explicitly link an authorised existing employee by
                ID.
              </notice-message>
            </v-col>
            <v-col cols="12" md="6">
              <v-text-field
                v-model="employeeForm.firstName"
                data-test="employee-first-name"
                label="First name *"
                required />
            </v-col>
            <v-col cols="12" md="6">
              <v-text-field v-model="employeeForm.lastName" label="Last name *" required />
            </v-col>
            <v-col cols="12" md="6">
              <v-text-field v-model="employeeForm.namecode" label="Namecode" clearable />
            </v-col>
            <v-col cols="12" md="6">
              <v-select
                v-model="employeeForm.teamId"
                :items="employeeTeamChoices"
                item-title="name"
                item-value="id"
                label="Team"
                data-test="employee-team"
                clearable />
            </v-col>
            <v-col cols="12">
              <p>
                Create the employee first, without a job role. Then use Employees to assign a role.
              </p>
            </v-col>
            <v-col cols="12" md="6">
              <v-select
                v-model="employeeForm.locationId"
                :items="employeeOptions.locations"
                item-title="name"
                item-value="id"
                label="Location"
                clearable />
            </v-col>
            <v-col cols="12">
              <p class="text-body-small text-medium-emphasis">
                Primary competency is managed by qualification awards. Create the employee without a
                role, then assign it explicitly.
              </p>
            </v-col>
          </v-row>
          <p
            v-if="employeeMode === 'link' && !linkOnly"
            class="text-body-small text-medium-emphasis mb-4">
            Select the correct employee by their ID. Linking does not edit their employee record;
            names are not used to merge identities.
          </p>
          <v-btn
            type="submit"
            color="secondary"
            :loading="saving"
            :disabled="linkOnly && (existingEmployeeId === null || !!employeeOptionsError)">
            {{ employeeMode === "link" ? "Link employee" : "Create employee" }}
          </v-btn>
          <v-btn class="ml-2" variant="text" :disabled="saving" @click="showEmployee = false">
            Cancel
          </v-btn>
        </v-form>
      </v-card-text>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-model="showEmployeeConfirm"
    :title="linkOnly ? 'Link this employee?' : 'Create or link this employee?'"
    :message="employeeConfirmMessage"
    confirm-label="Confirm"
    :loading="saving"
    :error="employeeError"
    @confirm="saveEmployeeLink" />
</template>
<script setup lang="ts">
import { computed, onScopeDispose, onMounted, ref, watch } from "vue";
import type {
  ApplicantProfile,
  ApplicantProfileDetail,
  ApplicantProfileEmployeeLinkInput,
  Employee,
  EmployeeInput,
  EmployeeOptions,
  OrganisationOptions,
  OrgUnit,
} from "@nlistly/shared";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";

const props = defineProps<{
  profileId: number;
  profile?: ApplicantProfileDetail;
  linkOnly?: boolean;
}>();
const emit = defineEmits<{
  close: [linkWritten: boolean];
  saved: [profile: ApplicantProfileDetail];
}>();
const { can } = useCurrentUser();
const saving = ref(false);
const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;
async function read<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok)
    throw new Error((await response.json()).error ?? "Unable to complete the applicant request.");
  return (await response.json()) as T;
}
const showEmployee = ref(true);
const showEmployeeConfirm = ref(false);
const employeeLinkWritten = ref(false);
const employeeMode = ref<"create" | "link">(props.linkOnly ? "link" : "create");
const employeeModes = [
  { title: "Create new employee", value: "create" },
  { title: "Link existing employee", value: "link" },
];
const employeeLoading = ref(false);
const employeeError = ref("");
const employeeOptionsError = ref("");
let employeeOptionsSequence = 0;
watch(showEmployee, (isOpen) => {
  if (!isOpen) {
    ++employeeOptionsSequence;
    emit("close", employeeLinkWritten.value);
  }
});
const employeeOptions = ref<EmployeeOptions>({
  teams: [],
  roles: [],
  locations: [],
  competencies: [],
});
const existingEmployees = ref<Employee[]>([]);
const existingEmployeeId = ref<number | null>(null);
const employeeOrgUnitId = ref<number | null>(null);
const employeeOrgUnits = ref<OrgUnit[]>([]);
const employeeTeamChoices = computed(() =>
  employeeOptions.value.teams.filter((team) => team.orgUnitId === employeeOrgUnitId.value)
);
watch(employeeOrgUnitId, () => {
  if (
    employeeForm.value.teamId !== null &&
    !employeeTeamChoices.value.some((team) => team.id === employeeForm.value.teamId)
  )
    employeeForm.value.teamId = null;
});
const employeeForm = ref<EmployeeInput>({
  firstName: "",
  lastName: "",
  namecode: null,
  teamId: null,
  roleId: null,
  locationId: null,
});
const applicantName = computed(() =>
  `${employeeForm.value.firstName} ${employeeForm.value.lastName}`.trim()
);
const employeeChoices = computed(() =>
  existingEmployees.value.map((employee) => ({
    id: employee.id,
    title: `${employee.firstName} ${employee.lastName} - #${employee.id}${employee.namecode ? ` (${employee.namecode})` : ""}`,
  }))
);

const pendingEmployeeLink = ref<ApplicantProfileEmployeeLinkInput | null>(null);
const linkingApplicantId = ref<number | null>(null);
const employeeConfirmMessage = ref("");
async function startEmployeeLink() {
  const sequence = ++employeeOptionsSequence;
  employeeLoading.value = true;
  try {
    const profile =
      props.profile ??
      (await read<ApplicantProfileDetail>(`/api/applicant-profiles/${props.profileId}`));
    if (sequence !== employeeOptionsSequence) return;
    if (
      profile.id !== props.profileId ||
      profile.employeeId !== null ||
      profile.availableForEmployeeLink === false
    )
      throw new Error("This applicant is not available for employee linking.");
    linkingApplicantId.value = profile.id;
    employeeForm.value.firstName = profile.firstName;
    employeeForm.value.lastName = profile.lastName;
    const [employees, options, organisation] = await Promise.all([
      read<Employee[]>("/api/employees"),
      props.linkOnly ? undefined : read<EmployeeOptions>("/api/employee-options"),
      props.linkOnly ? undefined : read<OrganisationOptions>("/api/organisation/options"),
    ]);
    if (sequence !== employeeOptionsSequence || !showEmployee.value) return;
    existingEmployees.value = props.linkOnly
      ? employees.filter((employee) => employee.disabled === false)
      : employees;
    if (options) employeeOptions.value = options;
    if (organisation) employeeOrgUnits.value = organisation.units;
  } catch (error) {
    if (sequence === employeeOptionsSequence && showEmployee.value) {
      employeeOptionsError.value = errorMessage(error, "Unable to load employee options.");
      employeeError.value = employeeOptionsError.value;
    }
  } finally {
    if (sequence === employeeOptionsSequence) employeeLoading.value = false;
  }
}
function requestEmployeeLink() {
  if (!can("manage:people") || saving.value || employeeLoading.value || employeeOptionsError.value)
    return;
  employeeError.value = "";
  if (employeeMode.value === "link") {
    const employee = existingEmployees.value.find((item) => item.id === existingEmployeeId.value);
    if (!employee) {
      employeeError.value = "Select an existing employee.";
      return;
    }
    pendingEmployeeLink.value = {
      employeeId: employee.id,
      ...(props.linkOnly ? { requireActiveEmployee: true as const } : {}),
    };
    const target = `${employee.firstName} ${employee.lastName} (#${employee.id})`;
    employeeConfirmMessage.value = props.linkOnly
      ? `Link ${applicantName.value} to ${target}?`
      : `Link to ${target} without changing their employee record? Applicant history and app access remain unchanged.`;
  } else {
    const input = employeeForm.value;
    if (!input.firstName.trim() || !input.lastName.trim()) {
      employeeError.value = "First name and last name are required.";
      return;
    }
    if (!employeeOrgUnits.value.some((unit) => unit.id === employeeOrgUnitId.value)) {
      employeeError.value = "Choose a department.";
      return;
    }
    if (
      input.teamId !== null &&
      !employeeTeamChoices.value.some((team) => team.id === input.teamId)
    ) {
      employeeError.value = "Choose a team in the selected department.";
      return;
    }
    // Explicit whitelist: never include a security role or applicant application fields.
    pendingEmployeeLink.value = {
      employee: {
        firstName: input.firstName.trim(),
        lastName: input.lastName.trim(),
        namecode: input.namecode?.trim() || null,
        orgUnitId: employeeOrgUnitId.value!,
        teamId: input.teamId,
        roleId: null,
        locationId: input.locationId,
      },
    };
    employeeConfirmMessage.value = `Create an employee for ${input.firstName} ${input.lastName}? No app access is granted. Applicant applications and history remain unchanged.`;
  }
  showEmployeeConfirm.value = true;
}
async function saveEmployeeLink() {
  const id = linkingApplicantId.value;
  const input = pendingEmployeeLink.value;
  if (!can("manage:people") || !input || id === null || saving.value) return;
  const sequence = employeeOptionsSequence;
  saving.value = true;
  employeeError.value = "";
  try {
    if (!employeeLinkWritten.value) {
      await read<ApplicantProfile>(`/api/applicant-profiles/${id}/employee`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (sequence !== employeeOptionsSequence) return;
      employeeLinkWritten.value = true;
    }
    // Read the exact identity back before presenting the persisted link as successful.
    const updated = await read<ApplicantProfileDetail>(`/api/applicant-profiles/${id}`);
    if (sequence !== employeeOptionsSequence) return;
    if (
      updated.id !== id ||
      updated.employeeId === null ||
      (input.employeeId !== undefined && updated.employeeId !== input.employeeId)
    )
      throw new Error("The applicant record does not show the expected employee link.");
    emit("saved", updated);
    showEmployeeConfirm.value = false;
    showEmployee.value = false;
  } catch (error) {
    if (sequence !== employeeOptionsSequence) return;
    if (employeeLinkWritten.value) {
      showEmployeeConfirm.value = false;
      employeeError.value = `The employee link was saved. ${errorMessage(error, "Unable to verify the link.")}`;
    } else {
      employeeError.value = errorMessage(error, "Unable to create or link employee.");
    }
  } finally {
    saving.value = false;
  }
}
onScopeDispose(() => {
  ++employeeOptionsSequence;
});
onMounted(startEmployeeLink);
</script>
