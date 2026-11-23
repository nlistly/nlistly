<template>
  <page-header title="Employees" subtitle="Create, edit, and manage employees." />
  <notice-message type="error" v-if="pageError">{{ pageError }}</notice-message>
  <loading-indicator v-if="loading" />

  <v-card v-else>
    <template #append>
      <v-btn v-if="can('manage:people')" color="secondary" size="small" @click="startNewEmployee">
        Add employee
      </v-btn>
    </template>

    <v-card-text>
      <v-row class="align-center" density="compact">
        <v-col cols="12" sm="3">
          <v-text-field v-model="search" label="Name or Name Code" clearable density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="filters.orgUnitIds"
            :items="departmentFilters"
            item-title="name"
            item-value="id"
            label="Department"
            data-test="department-filter"
            multiple
            clearable
            density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="filters.teamName"
            :items="teamNameOptions"
            label="Team"
            clearable
            multiple
            density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="filters.roleName"
            :items="roleNameOptions"
            label="Role"
            clearable
            multiple
            density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="filters.competencyIds"
            :items="competencyChoices"
            item-title="title"
            item-value="id"
            label="Competency"
            data-test="competency-filter"
            clearable
            multiple
            density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="filters.locationName"
            :items="locationNameOptions"
            label="Location"
            clearable
            multiple
            density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="statusFilter"
            :items="statusOptions"
            item-title="title"
            item-value="value"
            label="Status"
            density="compact" />
        </v-col>
      </v-row>
      <v-btn color="warning" size="small" @click="clearFilters">Clear filters</v-btn>
      <p class="text-medium-emphasis text-body-medium mx-0 my-3 pa-0">
        Showing {{ filteredData.length }} of {{ employees.length }} employees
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
          <td>
            {{ item.namecode }}
            <v-chip v-if="item.disabled" size="small" color="error" class="ml-1">Disabled</v-chip>
          </td>
          <td>{{ item.teamName ?? "-" }}</td>
          <td>{{ item.roleName ?? "-" }}</td>
          <td>
            <v-chip v-if="item.competencyId != null" size="small">
              {{ competencyLabel(item) }}
            </v-chip>
            <span v-else>-</span>
          </td>
          <td>{{ item.locationName ?? "-" }}</td>
          <td>{{ departmentLabel(item) }}</td>
          <td class="text-right text-no-wrap">
            <v-btn size="small" color="warning" class="mr-1" @click="viewHistory(item)">
              History
            </v-btn>
            <v-btn size="small" color="secondary" class="mr-1" @click="openAvailability(item)">
              Availability
            </v-btn>
            <v-btn
              :disabled="
                !can('manage:people') ||
                !canEditEmployee(currentRole, item.securityRole) ||
                isCurrentUser(item)
              "
              size="small"
              color="primary"
              @click="editEmployee(item)">
              Edit
            </v-btn>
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

  <v-dialog v-if="can('manage:people')" v-model="showForm" max-width="720px">
    <v-card>
      <v-card-title class="text-headline-small">
        {{ editingEmployeeId ? "Edit employee" : "Add employee" }}
      </v-card-title>
      <v-card-text>
        <notice-message type="error" v-if="formError">{{ formError }}</notice-message>
        <notice-message v-if="formOrgError" type="error">{{ formOrgError }}</notice-message>
        <notice-message v-else-if="!formOrgLoading && !formOrgUnits.length" type="warning">
          Explicit department scope is required to create an employee. Ask an administrator to grant
          the appropriate scope.
        </notice-message>
        <v-form @submit.prevent="submitEmployee">
          <v-row density="compact">
            <v-col cols="12" md="6">
              <v-text-field v-model="form.firstName" label="First name *" required />
            </v-col>

            <v-col cols="12" md="6">
              <v-text-field v-model="form.lastName" label="Last name *" required />
            </v-col>

            <v-col cols="12" md="4">
              <v-text-field
                v-model="form.namecode"
                label="Namecode"
                :readonly="!canEditIdentity"
                :clearable="canEditIdentity" />
            </v-col>

            <v-col cols="8">
              <v-text-field
                v-model="form.email"
                label="Email"
                type="email"
                :maxlength="254"
                :readonly="!canEditIdentity"
                :clearable="canEditIdentity" />
            </v-col>

            <v-col cols="12" md="6">
              <v-autocomplete
                :model-value="selectedOrgUnitId"
                @update:model-value="changeDepartment"
                :items="formOrgUnits"
                item-title="name"
                item-value="id"
                label="Department *"
                required
                :disabled="isSaving || formOrgLoading || !!formOrgError" />
            </v-col>

            <v-col cols="12" md="6">
              <v-select
                v-model="form.locationId"
                :items="employeeOptions.locations"
                item-title="name"
                item-value="id"
                label="Location"
                clearable />
            </v-col>

            <v-col cols="12" md="6">
              <v-select
                v-model="form.teamId"
                :items="teamChoices"
                item-title="name"
                item-value="id"
                label="Team"
                clearable />
            </v-col>

            <v-col cols="12" md="6">
              <v-select
                v-model="form.roleId"
                :items="employeeOptions.roles"
                item-title="name"
                item-value="id"
                label="Role"
                clearable />
            </v-col>

            <v-col cols="12">
              <v-autocomplete
                v-model="form.lineManagerId"
                :items="lineManagerChoices"
                item-title="title"
                item-value="id"
                :filter-keys="['title']"
                label="Line manager"
                no-data-text="No eligible employees match this name."
                clearable
                :disabled="isSaving" />
            </v-col>
          </v-row>

          <v-row density="compact" class="align-center mt-1" v-if="editingEmployeeId">
            <v-col cols="12">
              <v-switch
                v-if="can('manage:people')"
                :model-value="editingDisabled"
                :label="editingDisabled ? 'Disabled' : 'Enabled'"
                color="primary"
                hide-details
                @update:model-value="setDisabled" />
            </v-col>
          </v-row>

          <v-btn
            color="secondary"
            :loading="isSaving"
            :disabled="formOrgLoading || !!formOrgError"
            type="submit">
            Save
          </v-btn>
          <v-btn class="ml-2" variant="text" @click="cancelForm">Cancel</v-btn>

          <v-tooltip
            v-if="editingEmployeeId && can('delete:people') && deleteBlockedReason"
            location="top"
            :text="deleteBlockedReason">
            <template #activator="{ props }">
              <span v-bind="props">
                <v-btn class="ml-2" color="error" variant="text" disabled>Delete</v-btn>
              </span>
            </template>
          </v-tooltip>
          <v-btn
            v-else-if="editingEmployeeId && can('delete:people')"
            class="ml-2"
            color="error"
            variant="text"
            @click="deleteEditingEmployee">
            Delete
          </v-btn>
        </v-form>
      </v-card-text>
    </v-card>
  </v-dialog>

  <v-dialog v-model="showHistory" max-width="720">
    <v-card>
      <v-card-title>History for {{ historyEmployeeName }}</v-card-title>
      <v-card-text>
        <notice-message type="error" v-if="historyError">{{ historyError }}</notice-message>
        <loading-indicator v-if="isLoadingHistory" />
        <p v-else-if="!historyEntries.length" class="text-medium-emphasis">
          No history recorded for this employee.
        </p>
        <v-timeline v-else density="compact" side="end">
          <v-timeline-item
            v-for="(entry, index) in historyEntries"
            :key="index"
            size="small"
            dot-color="secondary">
            <div class="font-weight-bold">{{ entry.description }}</div>
            <div class="text-body-small text-medium-emphasis">
              {{ formatHistoryDate(entry.occurredAt) }}
              <span v-if="entry.changedBy">&middot; by {{ entry.changedBy }}</span>
            </div>
            <ul v-if="entry.details.length" class="text-body-medium mt-1 mb-0 pl-4">
              <li v-for="(detail, detailIndex) in entry.details" :key="detailIndex">
                {{ detail }}
              </li>
            </ul>
          </v-timeline-item>
        </v-timeline>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="showHistory = false">Close</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-model="showConfirm"
    :title="confirmTitle"
    :message="confirmMessage"
    :confirm-label="confirmLabel"
    :confirm-color="confirmColor"
    :loading="isConfirming"
    :error="confirmError"
    @confirm="runConfirm" />

  <employee-availability-dialog v-model="showAvailability" :employee="availabilityEmployee" />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { canEditEmployee } from "@nlistly/shared";
import type {
  Employee,
  EmployeeHistoryEntry,
  EmployeeInput,
  EmployeeOptions,
  Permission,
  OrganisationOptions,
  OrgUnit,
} from "@nlistly/shared";
import { hasPermission } from "@nlistly/shared";
import EmployeeAvailabilityDialog from "@/components/recruitment/EmployeeAvailabilityDialog.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";

import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";

const router = useRouter();
const route = useRoute();
const focusedEmployeeId = ref<number | null>(null);

function focusEmployeeQuery() {
  focusedEmployeeId.value = null;
  const token = route.query.employeeId;
  if (
    typeof token !== "string" ||
    !/^[1-9]\d*$/.test(token) ||
    !Number.isSafeInteger(Number(token))
  )
    return;
  const employee = employees.value.find((item) => item.id === Number(token));
  if (employee) {
    clearFilters();
    focusedEmployeeId.value = employee.id;
    statusFilter.value = "all";
  }
}

watch(() => route.query.employeeId, focusEmployeeQuery);

const loading = ref(true);
const pageError = ref("");
const employees = ref<Employee[]>([]);
const lineManagerChoices = computed(() =>
  employees.value
    .filter((p) => p.id !== editingEmployeeId.value && !p.disabled)
    .map((p) => ({ id: p.id, title: `${p.firstName} ${p.lastName}` }))
);

const employeeOptions = ref<EmployeeOptions>({
  teams: [],
  roles: [],
  locations: [],
  competencies: [],
});

const orgUnits = ref<OrgUnit[]>([]);

function departmentLabel(employee: Employee): string {
  if (employee.orgUnitId == null) return "Unassigned";
  return (
    employee.orgUnitName ??
    orgUnits.value.find((unit) => unit.id === employee.orgUnitId)?.name ??
    `Department #${employee.orgUnitId}`
  );
}

const departmentFilters = computed(() => {
  const choices = new Map(
    orgUnits.value.map((unit) => [unit.id, { id: unit.id, name: unit.name }])
  );
  for (const employee of employees.value) {
    if (employee.orgUnitId != null)
      choices.set(employee.orgUnitId, { id: employee.orgUnitId, name: departmentLabel(employee) });
  }
  return [...choices.values()].sort((a, b) => a.name.localeCompare(b.name));
});

const formOrgUnits = ref<OrgUnit[]>([]);
const formOrgLoading = ref(false);
const formOrgError = ref("");
let formOrgSequence = 0;

async function loadFormOrganisationOptions() {
  const sequence = ++formOrgSequence;
  formOrgUnits.value = [];
  formOrgError.value = "";
  formOrgLoading.value = true;
  try {
    const response = await fetch(
      `/api/organisation/options${editingEmployeeId.value ? `?employeeId=${editingEmployeeId.value}` : ""}`
    );
    if (!response.ok)
      throw new Error((await response.json()).error ?? "Unable to load department options.");
    const payload = (await response.json()) as OrganisationOptions;
    if (sequence === formOrgSequence && showForm.value) formOrgUnits.value = payload.units;
  } catch (cause) {
    if (sequence === formOrgSequence && showForm.value)
      formOrgError.value =
        cause instanceof Error ? cause.message : "Unable to load department options.";
  } finally {
    if (sequence === formOrgSequence) formOrgLoading.value = false;
  }
}

const selectedOrgUnitId = ref<number | null>(null);

const teamChoices = computed(() => {
  const choices = employeeOptions.value.teams.filter(
    (team) => team.orgUnitId === selectedOrgUnitId.value
  );
  const employee = editingEmployee.value;
  if (
    showForm.value &&
    !formOrgLoading.value &&
    !formOrgError.value &&
    employee?.teamId != null &&
    employee.orgUnitId === selectedOrgUnitId.value &&
    formOrgUnits.value.some((unit) => unit.id === selectedOrgUnitId.value) &&
    !choices.some((team) => team.id === employee.teamId)
  ) {
    return [
      ...choices,
      {
        id: employee.teamId,
        name: employee.teamName ?? `Team #${employee.teamId}`,
        orgUnitId: employee.orgUnitId,
      },
    ];
  }
  return choices;
});

function changeDepartment(id: number | null) {
  if (id === selectedOrgUnitId.value) return;
  selectedOrgUnitId.value = id;
  if (
    form.value.teamId !== null &&
    !teamChoices.value.some((team) => team.id === form.value.teamId)
  )
    form.value.teamId = null;
}

async function loadOrganisationOptions() {
  const response = await fetch("/api/organisation/options");
  if (!response.ok) throw new Error("Unable to load department options.");
  orgUnits.value = ((await response.json()) as OrganisationOptions).units;
}

const competencyChoices = computed(() =>
  employeeOptions.value.competencies.map((c) => ({
    id: c.id,
    title: c.disciplineName ? `${c.name} - ${c.disciplineName}` : c.name,
  }))
);

function competencyLabel(employee: Employee): string {
  return (
    competencyChoices.value.find((c) => c.id === employee.competencyId)?.title ??
    employee.competencyName ??
    "-"
  );
}

const { getMe, employeeId, role } = useCurrentUser();
const currentUserId = computed(() => employeeId.value);
const currentRole = computed(() => role.value);
const showForm = ref(false);

watch(showForm, (isOpen) => {
  if (!isOpen) {
    ++formOrgSequence;
    formOrgUnits.value = [];
    formOrgLoading.value = false;
  }
});

const editingEmployeeId = ref<number | null>(null);
const canEditIdentity = computed(
  () => editingEmployeeId.value === null || currentRole.value === "admin"
);
const editingDisabled = ref(false);
const statusFilter = ref<"all" | "enabled" | "disabled">("enabled");
const statusOptions = [
  { title: "All", value: "all" },
  { title: "Enabled", value: "enabled" },
  { title: "Disabled", value: "disabled" },
];
const isSaving = ref(false);
const formError = ref("");
const form = ref<EmployeeInput>({
  firstName: "",
  lastName: "",
  namecode: null,
  email: null,
  teamId: null,
  roleId: null,
  locationId: null,
});
const search = ref("");

const filters = ref({
  orgUnitIds: [] as number[],
  teamName: [] as string[],
  roleName: [] as string[],
  competencyIds: [] as number[],
  locationName: [] as string[],
});
const showConfirm = ref(false);
const confirmTitle = ref("");
const confirmMessage = ref("");
const confirmLabel = ref("Confirm");
const confirmColor = ref("primary");
const confirmError = ref("");
const isConfirming = ref(false);
const confirmAction = ref<(() => Promise<string | null>) | null>(null);

function openConfirm(
  title: string,
  message: string,
  action: () => Promise<string | null>,
  opts?: { label?: string; color?: string }
) {
  confirmTitle.value = title;
  confirmMessage.value = message;
  confirmLabel.value = opts?.label ?? "Confirm";
  confirmColor.value = opts?.color ?? "primary";
  confirmError.value = "";
  isConfirming.value = false;
  confirmAction.value = action;
  showConfirm.value = true;
}

async function runConfirm() {
  if (!confirmAction.value || isConfirming.value) return;
  isConfirming.value = true;
  confirmError.value = "";
  const error = await confirmAction.value();
  isConfirming.value = false;
  if (error) {
    confirmError.value = error;
    return;
  }
  showConfirm.value = false;
}

const headers: Array<
  { title: string; key: string } | { title: string; key: string; sortable: false; fixed: "end" }
> = [
  { title: "First name", key: "firstName" },
  { title: "Last name", key: "lastName" },
  { title: "Name Code", key: "namecode" },
  { title: "Team", key: "teamName" },
  { title: "Role", key: "roleName" },
  { title: "Competency", key: "competencyName" },
  { title: "Location", key: "locationName" },
  { title: "Department", key: "orgUnitName" },
  { title: "Actions", key: "actions", sortable: false, fixed: "end" },
];

const sortBy = ref<Array<{ key: string; order: "asc" | "desc" }>>([
  { key: "lastName", order: "asc" },
]);

function isCurrentUser(employee: Employee) {
  return currentUserId.value !== null && employee.id === currentUserId.value;
}

const can = (permission: Permission) => hasPermission(currentRole.value, permission);

const teamNameOptions = computed(() =>
  [
    ...new Set(
      employees.value.map((employee) => employee.teamName).filter((name): name is string => !!name)
    ),
  ].sort()
);

const locationNameOptions = computed(() =>
  [
    ...new Set(
      employees.value
        .map((employee) => employee.locationName)
        .filter((name): name is string => !!name)
    ),
  ].sort((a, b) => a.localeCompare(b))
);

const roleNameOptions = computed(() =>
  [
    ...new Set(
      employees.value.map((employee) => employee.roleName).filter((name): name is string => !!name)
    ),
  ].sort()
);

const filteredData = computed(() => {
  const query = (search.value ?? "").trim().toLowerCase();
  const matching = employees.value.filter((employee) => {
    if (focusedEmployeeId.value !== null && employee.id !== focusedEmployeeId.value) return false;
    if (statusFilter.value === "enabled" && employee.disabled) return false;
    if (statusFilter.value === "disabled" && !employee.disabled) return false;

    if (
      filters.value.orgUnitIds.length &&
      !filters.value.orgUnitIds.includes(employee.orgUnitId ?? 0)
    )
      return false;
    if (query) {
      const haystack =
        `${employee.firstName} ${employee.lastName} ${employee.namecode ?? ""} ${departmentLabel(employee)}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    if (filters.value.teamName.length && !filters.value.teamName.includes(employee.teamName ?? ""))
      return false;
    if (filters.value.roleName.length && !filters.value.roleName.includes(employee.roleName ?? ""))
      return false;
    if (
      filters.value.competencyIds.length &&
      !filters.value.competencyIds.includes(employee.competencyId ?? 0)
    )
      return false;
    if (
      filters.value.locationName.length &&
      !filters.value.locationName.includes(employee.locationName ?? "")
    )
      return false;
    return true;
  });
  return matching;
});

function clearFilters() {
  search.value = "";
  filters.value = {
    orgUnitIds: [],
    teamName: [],
    roleName: [],
    competencyIds: [],
    locationName: [],
  };
  focusedEmployeeId.value = null;
  statusFilter.value = "enabled";
}

function startNewEmployee() {
  editingEmployeeId.value = null;
  selectedOrgUnitId.value = null;
  form.value = {
    firstName: "",
    lastName: "",
    namecode: null,
    email: null,
    teamId: null,
    roleId: null,
    locationId: null,
  };
  formError.value = "";
  showForm.value = true;
  void loadFormOrganisationOptions();
}

const editingEmployee = computed(
  () => employees.value.find((employee) => employee.id === editingEmployeeId.value) ?? null
);

const deleteBlockedReason = computed(() => {
  const employee = editingEmployee.value;
  if (!employee) return "";
  if (isCurrentUser(employee)) return "You cannot delete your own employee record.";

  return "";
});

function editEmployee(employee: Employee) {
  if (isCurrentUser(employee) || !canEditEmployee(currentRole.value, employee.securityRole)) return;
  editingEmployeeId.value = employee.id;
  selectedOrgUnitId.value = employee.orgUnitId ?? null;
  editingDisabled.value = employee.disabled;
  form.value = {
    firstName: employee.firstName,
    lastName: employee.lastName,
    namecode: employee.namecode,
    email: employee.email ?? null,
    teamId: employee.teamId,
    roleId: employee.roleId,

    locationId: employee.locationId,
    lineManagerId: employee.lineManagerId ?? null,
  };
  formError.value = "";
  showForm.value = true;
  void loadFormOrganisationOptions();
}

const showAvailability = ref(false);
const availabilityEmployee = ref<Employee | null>(null);

function openAvailability(employee: Employee) {
  availabilityEmployee.value = employee;
  showAvailability.value = true;
}

function deleteEditingEmployee() {
  const employee = editingEmployee.value;
  if (employee) openDeleteEmployee(employee);
}

async function setDisabled(value: boolean | null) {
  const disabled = value === true;
  const employee = editingEmployee.value;
  if (!employee) return;
  formError.value = "";
  const previous = editingDisabled.value;
  editingDisabled.value = disabled;
  try {
    const response = await fetch(`/api/employees/${employee.id}/disabled`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ disabled }),
    });
    if (!response.ok) {
      editingDisabled.value = previous;
      formError.value = (await response.json()).error ?? "Unable to change this employee.";
      return;
    }
    await loadEmployees();
  } catch (error) {
    editingDisabled.value = previous;
    formError.value = error instanceof Error ? error.message : "Unable to change this employee.";
  }
}

function cancelForm() {
  showForm.value = false;
}

async function loadEmployees() {
  const response = await fetch("/api/employees");
  if (!response.ok) throw new Error("Unable to load employees.");
  employees.value = await response.json();
}

async function loadEmployeeOptions() {
  const response = await fetch("/api/employee-options");
  if (!response.ok) throw new Error("Unable to load team and role options.");
  employeeOptions.value = await response.json();
}

function employeePayload(): EmployeeInput {
  const { lineManagerId, ...payload } = form.value;
  if (!canEditIdentity.value && editingEmployee.value) {
    payload.namecode = editingEmployee.value.namecode;
    payload.email = editingEmployee.value.email ?? null;
  }
  if ((lineManagerId ?? null) !== (editingEmployee.value?.lineManagerId ?? null))
    return {
      ...payload,
      orgUnitId: selectedOrgUnitId.value!,
      lineManagerId: lineManagerId ?? null,
    };
  return { ...payload, orgUnitId: selectedOrgUnitId.value! };
}

function submitEmployee() {
  if (formOrgLoading.value || formOrgError.value || isSaving.value) return;
  formError.value = "";
  if (!formOrgUnits.value.some((unit) => unit.id === selectedOrgUnitId.value)) {
    formError.value = "Choose a department.";
    return;
  }

  if (
    form.value.teamId !== null &&
    !teamChoices.value.some((team) => team.id === form.value.teamId)
  ) {
    formError.value = "Choose a team in the selected department.";
    return;
  }

  if (!form.value.firstName.trim() || !form.value.lastName.trim()) {
    formError.value = "First name and last name are required.";
    return;
  }

  const action = editingEmployeeId.value ? "save changes to" : "create";

  const name = `${form.value.firstName} ${form.value.lastName}`;
  const contextSequence = formOrgSequence;
  const departmentId = selectedOrgUnitId.value;
  const teamId = form.value.teamId;

  openConfirm(
    "Confirm save",
    `Are you sure you want to ${action} ${name}?`,
    async () => {
      if (
        !showForm.value ||
        contextSequence !== formOrgSequence ||
        departmentId !== selectedOrgUnitId.value ||
        teamId !== form.value.teamId
      )
        return "The employee assignment context changed. Review and confirm again.";
      if (
        form.value.teamId !== null &&
        !teamChoices.value.some((team) => team.id === form.value.teamId)
      )
        return "Choose a team in the selected department.";
      if (
        formOrgLoading.value ||
        formOrgError.value ||
        !formOrgUnits.value.some((unit) => unit.id === selectedOrgUnitId.value)
      )
        return "Reload the department options before saving.";
      isSaving.value = true;
      try {
        const url = editingEmployeeId.value
          ? `/api/employees/${editingEmployeeId.value}`
          : "/api/employees";
        const response = await fetch(url, {
          method: editingEmployeeId.value ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(employeePayload()),
        });
        if (!response.ok) {
          formError.value = (await response.json()).error ?? "Unable to save employee.";
          return null;
        }
        await loadEmployees();
        showForm.value = false;
        return null;
      } catch (error) {
        formError.value = error instanceof Error ? error.message : "Unable to save employee.";
        return null;
      } finally {
        isSaving.value = false;
      }
    },
    { label: "Save employee" }
  );
}

function openDeleteEmployee(employee: Employee) {
  openConfirm(
    "Confirm deletion",
    `Delete ${employee.firstName} ${employee.lastName}?`,
    async () => {
      try {
        const response = await fetch(`/api/employees/${employee.id}`, { method: "DELETE" });
        if (!response.ok) return (await response.json()).error ?? "Unable to delete employee.";
        showForm.value = false;
        await loadEmployees();
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : "Unable to delete employee.";
      }
    },
    { label: "Delete", color: "error" }
  );
}

const showHistory = ref(false);
const historyEmployeeName = ref("");
const historyEntries = ref<EmployeeHistoryEntry[]>([]);
const isLoadingHistory = ref(false);
const historyError = ref("");
let historyRequest = 0;
watch(
  showHistory,
  (open) => {
    if (!open) historyRequest++;
  },
  { flush: "sync" }
);
onBeforeUnmount(() => {
  historyRequest++;
});

function formatHistoryDate(value: string) {
  return new Date(value).toLocaleString();
}

async function viewHistory(employee: Employee) {
  const request = ++historyRequest;
  historyEmployeeName.value = `${employee.firstName} ${employee.lastName}`;
  historyEntries.value = [];
  historyError.value = "";
  showHistory.value = true;
  isLoadingHistory.value = true;
  try {
    const response = await fetch(`/api/employees/${employee.id}/history`);
    if (!response.ok) throw new Error((await response.json()).error ?? "Unable to load history.");
    const history: EmployeeHistoryEntry[] = await response.json();
    if (request === historyRequest) historyEntries.value = history;
  } catch (error) {
    if (request === historyRequest)
      historyError.value = error instanceof Error ? error.message : "Unable to load history.";
  } finally {
    if (request === historyRequest) isLoadingHistory.value = false;
  }
}

onMounted(async () => {
  try {
    const me = await getMe();
    if (!me) {
      await router.replace("/");
      return;
    }
    if (!can("manage:people")) {
      await router.replace("/");
      return;
    }
    await Promise.all([loadEmployees(), loadEmployeeOptions(), loadOrganisationOptions()]);
    focusEmployeeQuery();
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : "Unable to load employees.";
  } finally {
    loading.value = false;
  }
});
</script>
