<template>
  <page-header
    title="Applicants"
    subtitle="Applicant identities and their recruitment applications." />
  <notice-message type="error" v-if="pageError">{{ pageError }}</notice-message>
  <loading-indicator v-if="loading" />

  <v-card v-else>
    <v-card-text>
      <v-row class="align-center" density="compact">
        <v-col cols="12">
          <v-text-field
            v-model="search"
            label="Search"
            prepend-inner-icon="mdi-magnify"
            density="compact" />
        </v-col>
      </v-row>
      <v-btn color="warning" size="small" @click="clearFilters">Clear filters</v-btn>
      <p class="text-medium-emphasis text-body-medium mx-0 my-3 pa-0">
        Showing {{ filteredData.length }} of {{ applicantProfiles.length }} applicants
      </p>
    </v-card-text>

    <v-data-table
      v-model:sort-by="sortBy"
      :headers="headers"
      :items="filteredData"
      item-value="id"
      :items-per-page="10"
      density="comfortable"
      hover>
      <template #item="{ item }">
        <tr>
          <td>{{ item.firstName }}</td>
          <td>{{ item.lastName }}</td>
          <td>{{ item.applicationCount }}</td>
          <td>
            <v-btn
              v-if="item.employeeId !== null && can('manage:people')"
              size="small"
              :to="employeeLink(item.employeeId)">
              {{ item.employeeName ?? `Employee #${item.employeeId}` }}
            </v-btn>
            <span v-else>
              {{
                item.employeeName ??
                (item.employeeId !== null ? `Employee #${item.employeeId}` : "Not linked")
              }}
            </span>
          </td>
          <td class="text-right text-no-wrap">
            <v-btn size="small" color="primary" @click="openDetail(item.id)">Details</v-btn>
          </td>
        </tr>
      </template>

      <template #no-data>
        <div class="text-center py-10">
          <p class="text-body-large">No results.</p>
          <v-btn class="mt-2" color="warning" @click="clearFilters">Clear filters</v-btn>
        </div>
      </template>
    </v-data-table>
  </v-card>

  <v-dialog v-if="can('manage:applicants')" v-model="showDetail" max-width="760">
    <v-card>
      <v-card-title>Applicant details</v-card-title>
      <v-card-text>
        <notice-message v-if="detailError" type="error">{{ detailError }}</notice-message>
        <loading-indicator v-if="detailLoading" />
        <template v-else-if="detail">
          <v-row density="compact">
            <v-col cols="12" md="6">
              <v-text-field v-model="form.firstName" label="First name *" required readonly />
            </v-col>
            <v-col cols="12" md="6">
              <v-text-field v-model="form.lastName" label="Last name *" required readonly />
            </v-col>
            <v-col cols="12" md="6">
              <h3>Applications ({{ detail.applications.length }})</h3>
              <p v-if="!detail.applications.length">No applications yet.</p>
              <div
                v-for="application in detail.applications"
                :key="application.id"
                class="d-flex align-center mb-2">
                <v-btn
                  data-test="application-link"
                  variant="text"
                  :to="`/rar/${application.rarId}?applicantId=${application.id}`">
                  {{ application.rarReq ?? `RAR #${application.rarId}` }}
                </v-btn>
                <v-chip size="small" variant="outlined">
                  {{ application.workflowStateName ?? "No workflow state" }}
                </v-chip>
              </div>
            </v-col>
            <v-col cols="12" md="6">
              <h3>Linked employee</h3>
              <v-btn
                v-if="detail.employeeId !== null && can('manage:people')"
                variant="text"
                :to="employeeLink(detail.employeeId)">
                View employee
              </v-btn>
              <v-btn
                v-if="detail.employeeId === null && can('manage:people')"
                data-test="employee-action"
                variant="outlined"
                color="secondary"
                @click="startEmployeeLink">
                Create or link employee
              </v-btn>
            </v-col>
          </v-row>
          <v-row>
            <v-col>
              <v-btn class="mr-2" @click="showDetail = false">Close</v-btn>
              <v-btn
                data-test="delete-applicant"
                color="error"
                :disabled="!!deleteBlockedReason"
                @click="requestDelete">
                Delete
              </v-btn>
            </v-col>
          </v-row>
        </template>
      </v-card-text>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-model="showDelete"
    title="Delete applicant?"
    message="This permanently removes this applicant identity. Applications and linked employees prevent deletion."
    confirm-label="Delete"
    confirm-color="error"
    :loading="saving"
    :error="deleteError"
    @confirm="deleteApplicant" />

  <v-dialog v-if="can('manage:people')" v-model="showEmployee" max-width="720">
    <v-card>
      <v-card-title>Create or link employee</v-card-title>
      <v-card-text>
        <notice-message v-if="employeeError" type="error">{{ employeeError }}</notice-message>
        <p class="text-body-medium mb-4">
          This explicit action preserves all applicant applications and workflow history. It does
          not grant app access or change application status.
        </p>
        <loading-indicator v-if="employeeLoading" />
        <v-form v-else data-test="employee-form" @submit.prevent="requestEmployeeLink">
          <v-select
            v-model="employeeMode"
            :items="employeeModes"
            label="Employee action"
            data-test="employee-mode" />
          <v-select
            v-if="employeeMode === 'link'"
            v-model="existingEmployeeId"
            :items="employeeChoices"
            item-title="title"
            item-value="id"
            label="Existing employee"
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
          <p v-if="employeeMode === 'link'" class="text-body-small text-medium-emphasis mb-4">
            Select the correct employee by their ID. Linking does not edit their employee record;
            names are not used to merge identities.
          </p>
          <v-btn type="submit" color="secondary" :loading="saving">
            {{ employeeMode === "link" ? "Link employee" : "Create employee" }}
          </v-btn>
          <v-btn class="ml-2" variant="text" @click="showEmployee = false">Cancel</v-btn>
        </v-form>
      </v-card-text>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-model="showEmployeeConfirm"
    title="Create or link this employee?"
    :message="employeeConfirmMessage"
    confirm-label="Confirm"
    :loading="saving"
    :error="employeeError"
    @confirm="saveEmployeeLink" />
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import type {
  ApplicantProfile,
  ApplicantProfileDetail,
  ApplicantProfileInput,
  ApplicantProfileEmployeeLinkInput,
  Employee,
  EmployeeInput,
  EmployeeOptions,
  OrganisationOptions,
  OrgUnit,
} from "@nlistly/shared";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";

const router = useRouter();
const { getMe, can } = useCurrentUser();
const applicantProfiles = ref<ApplicantProfile[]>([]);
const loading = ref(true);
const pageError = ref("");
const search = ref("");
const sortBy = ref<Array<{ key: string; order: "asc" | "desc" }>>([
  { key: "lastName", order: "asc" },
]);
const headers: Array<
  { title: string; key: string } | { title: string; key: string; sortable: false; fixed: "end" }
> = [
  { title: "First name", key: "firstName" },
  { title: "Last name", key: "lastName" },
  { title: "Applications", key: "applicationCount" },
  { title: "Linked employee", key: "employeeName" },
  { title: "Actions", key: "actions", sortable: false, fixed: "end" },
];
const filteredData = computed(() =>
  applicantProfiles.value.filter((candidate) =>
    `${candidate.firstName} ${candidate.lastName}`
      .toLowerCase()
      .includes((search.value ?? "").trim().toLowerCase())
  )
);
function clearFilters() {
  search.value = "";
}
const showDetail = ref(false);
const detail = ref<ApplicantProfileDetail | null>(null);
const detailLoading = ref(false);
const detailError = ref("");
const form = ref<ApplicantProfileInput>({ firstName: "", lastName: "" });
watch(showDetail, (isOpen) => {
  if (!isOpen) ++detailSequence;
});
const saving = ref(false);
const showDelete = ref(false);
const deleteError = ref("");
const deleteBlockedReason = computed(() =>
  detail.value?.employeeId != null
    ? "A linked employee prevents deletion."
    : (detail.value?.applicationCount ?? 0) > 0 || (detail.value?.applications.length ?? 0) > 0
      ? "Existing applications prevent deletion. Application history is retained."
      : ""
);
const employeeLink = (id: number) => `/employees?employeeId=${id}`;
const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;
async function read<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok)
    throw new Error((await response.json()).error ?? "Unable to complete the applicant request.");
  return (await response.json()) as T;
}
async function loadApplicantProfiles() {
  applicantProfiles.value = await read<ApplicantProfile[]>("/api/applicant-profiles");
}
let detailSequence = 0;
async function openDetail(id: number) {
  const sequence = ++detailSequence;
  detail.value = null;
  detailError.value = "";
  showDetail.value = true;
  detailLoading.value = true;
  try {
    const candidate = await read<ApplicantProfileDetail>(`/api/applicant-profiles/${id}`);
    if (sequence !== detailSequence) return;
    detail.value = candidate;
    form.value = { firstName: candidate.firstName, lastName: candidate.lastName };
  } catch (error) {
    if (sequence === detailSequence)
      detailError.value = errorMessage(error, "Unable to load applicant.");
  } finally {
    if (sequence === detailSequence) detailLoading.value = false;
  }
}
function requestDelete() {
  if (deleteBlockedReason.value || !detail.value) return;
  deleteError.value = "";
  showDelete.value = true;
}
async function deleteApplicant() {
  if (!detail.value || deleteBlockedReason.value || saving.value || !can("manage:applicants"))
    return;
  saving.value = true;
  try {
    const response = await fetch(`/api/applicant-profiles/${detail.value.id}`, {
      method: "DELETE",
    });
    if (!response.ok)
      throw new Error((await response.json()).error ?? "Unable to delete applicant.");
    await loadApplicantProfiles();
    showDelete.value = false;
    showDetail.value = false;
  } catch (error) {
    deleteError.value = errorMessage(error, "Unable to delete applicant.");
  } finally {
    saving.value = false;
  }
}
const showEmployee = ref(false);
const showEmployeeConfirm = ref(false);
const employeeMode = ref<"create" | "link">("create");
const employeeModes = [
  { title: "Create new employee", value: "create" },
  { title: "Link existing employee", value: "link" },
];
const employeeLoading = ref(false);
const employeeError = ref("");
const employeeOptionsError = ref("");
let employeeOptionsSequence = 0;
watch(showEmployee, (isOpen) => {
  if (!isOpen) ++employeeOptionsSequence;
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
  if (!can("manage:people") || !detail.value || detail.value.employeeId !== null) return;
  const sequence = ++employeeOptionsSequence;
  linkingApplicantId.value = detail.value.id;
  employeeMode.value = "create";
  existingEmployeeId.value = null;
  employeeOrgUnitId.value = null;
  employeeOrgUnits.value = [];
  existingEmployees.value = [];
  employeeOptions.value = { teams: [], roles: [], locations: [], competencies: [] };
  employeeOptionsError.value = "";
  employeeForm.value = {
    firstName: detail.value.firstName,
    lastName: detail.value.lastName,
    namecode: null,
    teamId: null,
    roleId: null,
    locationId: null,
  };
  employeeError.value = "";
  showEmployee.value = true;
  employeeLoading.value = true;
  try {
    const [options, employees, organisation] = await Promise.all([
      read<EmployeeOptions>("/api/employee-options"),
      read<Employee[]>("/api/employees"),
      read<OrganisationOptions>("/api/organisation/options"),
    ]);
    if (sequence !== employeeOptionsSequence || !showEmployee.value) return;
    employeeOptions.value = options;
    existingEmployees.value = employees;
    employeeOrgUnits.value = organisation.units;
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
    pendingEmployeeLink.value = { employeeId: employee.id };
    employeeConfirmMessage.value = `Link to ${employee.firstName} ${employee.lastName} (#${employee.id}) without changing their employee record? Applicant history and app access remain unchanged.`;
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
  if (!can("manage:people") || !pendingEmployeeLink.value || id === null || saving.value) return;
  saving.value = true;
  employeeError.value = "";
  try {
    await read<ApplicantProfile>(`/api/applicant-profiles/${id}/employee`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pendingEmployeeLink.value),
    });
    // Read the exact identity back before presenting the persisted link as successful.
    const updated = await read<ApplicantProfileDetail>(`/api/applicant-profiles/${id}`);
    if (updated.employeeId === null)
      throw new Error(
        "The employee link could not be verified. Reload the applicant before retrying."
      );
    await loadApplicantProfiles();
    detail.value = updated;
    showEmployeeConfirm.value = false;
    showEmployee.value = false;
  } catch (error) {
    employeeError.value = errorMessage(error, "Unable to create or link employee.");
  } finally {
    saving.value = false;
  }
}
onMounted(async () => {
  try {
    if (!(await getMe()) || !can("manage:applicants")) {
      await router.replace("/");
      return;
    }
    await loadApplicantProfiles();
  } catch (error) {
    pageError.value = errorMessage(error, "Unable to load applicants.");
  } finally {
    loading.value = false;
  }
});
</script>
