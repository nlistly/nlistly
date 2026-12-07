<template>
  <page-header
    title="Roles &amp; permissions"
    subtitle="Manage employee app access and view the fixed security-role hierarchy." />

  <notice-message
    v-if="can('manage:security') && recruiterScopeEmployee"
    data-test="recruiter-scope-reminder"
    type="info"
    class="mb-4">
    Recruiter access granted to {{ recruiterScopeEmployee.firstName }}
    {{ recruiterScopeEmployee.lastName }}. Consider granting department scopes for the recruitment
    records and interviewers they need. Department membership and RAR assignment do not grant
    department scope automatically; only add the coverage they need.
    <v-btn
      size="small"
      variant="text"
      @click="recruiterScopeEmployee && editScopes(recruiterScopeEmployee)">
      Review department scopes
    </v-btn>
  </notice-message>

  <v-tabs
    v-if="can('manage:security')"
    v-model="tab"
    data-test="access-tabs"
    class="mb-4"
    density="comfortable">
    <v-tab value="employees">Employee access</v-tab>
    <v-tab value="permissions">Permission matrix</v-tab>
  </v-tabs>
  <v-window v-model="tab" class="mt-4">
    <v-window-item v-if="can('manage:security')" value="employees">
      <v-card variant="outlined">
        <template #title>Employee access</template>
        <v-card-text>
          <p class="mb-4">
            Security roles control app access, not job roles or capability appointments. Only
            administrators can assign or revoke access.
          </p>
          <p v-if="savedMessage" role="status" aria-live="polite" class="mb-3">
            {{ savedMessage }}
          </p>
          <notice-message v-if="pageError" type="error">
            {{ pageError }}
            <v-btn variant="text" @click="loadEmployees">Retry</v-btn>
          </notice-message>
          <v-row class="align-center" density="compact">
            <v-col cols="12" md="6">
              <v-text-field
                v-model="search"
                label="Search by name or namecode"
                prepend-inner-icon="mdi-magnify"
                density="compact"
                variant="outlined"
                clearable />
            </v-col>
            <v-col cols="12" md="3">
              <v-select
                v-model="securityRoleFilter"
                :items="securityRoleFilters"
                label="Security role filter"
                density="compact"
                variant="outlined" />
            </v-col>
            <v-col cols="12" md="3">
              <v-select
                v-model="statusFilter"
                :items="statusOptions"
                label="Status"
                density="compact"
                variant="outlined" />
            </v-col>
          </v-row>
          <v-btn variant="text" size="small" @click="clearFilters">Clear filters</v-btn>
          <p class="text-medium-emphasis text-body-medium mt-2 mb-1">
            Showing {{ filteredEmployees.length }} of {{ employees.length }} employees
            <span v-if="statusFilter === 'enabled' && hiddenDisabledCount">
              - {{ hiddenDisabledCount }} disabled hidden
            </span>
          </p>
        </v-card-text>
        <v-data-table
          v-model:sort-by="sortBy"
          :headers="employeeHeaders"
          :items="filteredEmployees"
          :loading="loading"
          item-value="id"
          :items-per-page="10">
          <template #item="{ item }">
            <tr>
              <td>{{ item.firstName }} {{ item.lastName }}</td>
              <td>{{ item.namecode ?? "-" }}</td>
              <td>{{ item.teamName ?? "-" }}</td>
              <td>
                <v-chip size="small" variant="outlined">{{ roleLabel(item.securityRole) }}</v-chip>
              </td>
              <td>
                <v-chip size="small" variant="tonal" :color="item.disabled ? 'error' : 'primary'">
                  {{ item.disabled ? "Disabled" : "Enabled" }}
                </v-chip>
              </td>
              <td class="text-right">
                <v-btn
                  size="small"
                  variant="text"
                  :disabled="!canChangeRole(item)"
                  :title="
                    item.id === employeeId
                      ? 'You cannot change your own employee record.'
                      : undefined
                  "
                  :aria-label="`Change security role for ${item.firstName} ${item.lastName}`"
                  @click="editAccess(item)">
                  Change security role
                </v-btn>
                <v-btn
                  size="small"
                  variant="text"
                  :disabled="!canChangeRole(item)"
                  :aria-label="`Manage department scopes for ${item.firstName} ${item.lastName}`"
                  @click="editScopes(item)">
                  Department scopes
                </v-btn>
              </td>
            </tr>
          </template>
          <template #no-data>
            <div class="text-center py-10">
              <p>
                {{
                  pageError
                    ? "Employee access could not be loaded."
                    : employees.length
                      ? "No employees match the current search or filter."
                      : "No employees have been created."
                }}
              </p>
              <v-btn v-if="employees.length" variant="text" @click="clearFilters">
                Clear filters
              </v-btn>
            </div>
          </template>
        </v-data-table>
      </v-card>
    </v-window-item>
    <v-window-item value="permissions">
      <v-card variant="outlined">
        <v-card-text class="role-intro">
          <p>
            Each employee has at most one security role. Recruiter, Induction coordinator and
            Graduate coordinator are separate roles with different rights. Rights are fixed by the
            application; administrators assign roles in the Employee access tab.
          </p>
          <p class="mt-3">
            Capability adds no LDAP security groups. All app roles can access the workspace; this
            requires an active employee record matching the signed-in account and an assigned app
            role. Additional authority comes from an assignment or appointment, not a higher
            security role.
          </p>
          <ul class="mt-3 pl-5">
            <li>
              Discipline lead: appointed per discipline to define expectations and approve assigned
              reviews.
            </li>
            <li>
              Competency assessment import: administrators have the role grant below; current
              discipline leads additionally receive import access within their appointed
              disciplines, without gaining other administrator permissions or private evidence
              access.
            </li>
            <li>
              Teams: all app-enabled roles can view basic team details across departments. Managers
              can create, edit and delete teams only in their authorised departments; administrators
              can manage all teams. This does not widen Capability insights.
            </li>
            <li>
              Team insights: line managers see everyone in teams containing an active direct report
              or indirect report; explicit department grants also apply. Team visibility does not
              disclose private evidence.
            </li>
            <li>
              Mobility coordinator: appointed centrally to receive private mobility interests.
            </li>
          </ul>
          <p class="mt-3">
            Private review access remains restricted to assigned participants, with assessment
            drafts visible only to their author. A discipline appointment does not upgrade the
            employee's security role.
          </p>
        </v-card-text>

        <v-table data-test="role-table" density="compact">
          <thead>
            <tr>
              <th class="text-left" style="width: 42%"></th>
              <th v-for="role in roles" :key="role" class="role-cell text-center">
                <div class="d-flex align-center justify-center ga-2">
                  <v-icon :icon="roleIcons[role]" />
                  <span class="font-weight-bold">{{ roleLabels[role] }}</span>
                  <v-chip size="x-small" color="primary" variant="tonal">
                    {{ rolePermissions[role].length }}
                    {{ rolePermissions[role].length === 1 ? "right" : "rights" }}
                  </v-chip>
                </div>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="permission in permissions" :key="permission">
              <td class="text-start font-weight-medium">
                {{ permissionLabels[permission] }}
              </td>
              <td v-for="role in roles" :key="role" class="role-cell text-center">
                <v-icon
                  v-if="hasPermission(role, permission)"
                  size="small"
                  color="primary"
                  class="d-inline-block"
                  data-test="perm-check">
                  mdi-check
                </v-icon>
                <span v-else class="perm-dash text-medium-emphasis">-</span>
              </td>
            </tr>
          </tbody>
        </v-table>
      </v-card>
    </v-window-item>
  </v-window>
  <v-dialog v-model="showEditor" max-width="520" :persistent="isSaving">
    <v-card>
      <v-card-title>Change security role</v-card-title>
      <v-card-text v-if="editingEmployee">
        <p class="mb-4">
          {{ editingEmployee.firstName }} {{ editingEmployee.lastName }} ·
          {{ editingEmployee.namecode ?? "No namecode" }}
        </p>
        <v-form @submit.prevent="reviewAccessChange">
          <v-select
            v-model="selectedRole"
            :items="securityRoleOptions"
            label="Security role"
            :disabled="isSaving" />
          <p class="text-body-small text-medium-emphasis mb-4">
            None revokes all app access without deleting the employee. Disabled employees remain
            disabled even if they have an assigned role.
          </p>
          <v-btn
            type="submit"
            color="primary"
            :disabled="isSaving || selectedRole === editingEmployee.securityRole">
            Review access change
          </v-btn>
          <v-btn class="ml-2" variant="text" :disabled="isSaving" @click="showEditor = false">
            Cancel
          </v-btn>
        </v-form>
      </v-card-text>
    </v-card>
  </v-dialog>
  <confirm-dialog
    v-model="showConfirm"
    title="Apply security role?"
    :message="confirmationMessage"
    confirm-label="Apply security role"
    :confirm-color="pendingChange?.after === null ? 'error' : 'primary'"
    :loading="isSaving"
    :error="saveError"
    @confirm="saveAccess" />
  <v-dialog v-model="showScopes" max-width="760" :persistent="scopeBusy">
    <v-card>
      <v-card-title>
        Department scopes · {{ scopeEmployee?.firstName }} {{ scopeEmployee?.lastName }}
      </v-card-title>
      <v-card-text>
        <details v-if="showScopes" data-test="department-scope-help" class="text-body-medium mb-4">
          <summary class="cursor-pointer">What does department scope allow?</summary>
          <p class="mt-3 mb-2">
            Scope extends which records an employee can access, including viewing and editing
            allowed by their existing security role. It does not promote them to another role.
          </p>
          <ul class="pl-5 mb-3">
            <li>
              <strong>User:</strong>
              no recruitment or management abilities are added.
            </li>
            <li>
              <strong>Induction coordinator:</strong>
              induction access is limited to explicitly granted departments. Their own department
              and reporting line do not grant induction access.
            </li>
            <li>
              <strong>Graduate coordinator:</strong>
              graduate programme access is organisation-wide. Department grants do not add People,
              Recruitment or Induction management rights.
            </li>
            <li>
              <strong>Recruiter:</strong>
              recruitment records, scheduling, eligible panellists and reporting across the granted
              departments, not just assigned RARs.
            </li>
            <li>
              <strong>Manager:</strong>
              Recruiter abilities plus permitted induction, employee, team, question-bank and
              interview-review management. Existing target and workflow restrictions still apply.
            </li>
            <li>
              <strong>Administrator:</strong>
              ordinary record scope is already global.
            </li>
          </ul>
          <p class="mb-2">
            Grants cover the selected department only unless Include descendants is enabled.
            Department membership and RAR assignment do not grant department scope. Existing
            reporting-chain access remains unchanged.
          </p>
          <p>
            This does not unlock private Capability reviews, personal development or mobility,
            reporting-line-only Skills &amp; Interests, or unpublished interview notes. It does not
            grant security administration or system settings permissions.
          </p>
        </details>
        <notice-message v-if="scopeError" type="error">
          {{ scopeError }}
          <v-btn v-if="!scopeLoaded" variant="text" @click="loadScopes">Retry scopes</v-btn>
        </notice-message>
        <p v-if="scopeBusy" role="status">Loading or saving department scopes…</p>
        <template v-if="scopeLoaded">
          <v-autocomplete
            v-model="scopeUnitId"
            :items="scopeChoices"
            item-title="title"
            item-value="id"
            label="Department scope"
            clearable
            :disabled="scopeBusy" />
          <v-btn
            size="small"
            variant="text"
            :disabled="scopeBusy || scopeUnitId === null"
            @click="addScope">
            Add scope
          </v-btn>
          <p v-if="!scopeGrants.length" class="my-3">
            No explicit department grants. No department scope will be added automatically.
          </p>
          <div v-for="grant in scopeGrants" :key="grant.orgUnitId" class="d-flex align-center">
            <v-checkbox
              v-model="grant.includeDescendants"
              :label="`Include descendants of ${unitPath(grant.orgUnitId)}`"
              :disabled="scopeBusy"
              hide-details
              density="compact" />
            <v-btn
              size="small"
              variant="text"
              :disabled="scopeBusy"
              :aria-label="`Remove scope ${unitPath(grant.orgUnitId)}`"
              @click="scopeGrants = scopeGrants.filter((row) => row.orgUnitId !== grant.orgUnitId)">
              Remove
            </v-btn>
          </div>
          <v-btn color="primary" class="mt-4" :disabled="scopeBusy" @click="reviewScopes">
            Review scope changes
          </v-btn>
        </template>
        <v-btn variant="text" class="mt-4 ml-2" :disabled="scopeBusy" @click="showScopes = false">
          Cancel
        </v-btn>
      </v-card-text>
    </v-card>
  </v-dialog>
  <confirm-dialog
    v-model="showScopeConfirm"
    title="Apply department scopes?"
    :message="scopeConfirmation"
    confirm-label="Apply department scopes"
    :loading="scopeBusy"
    :error="scopeError"
    @confirm="saveScopes" />
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type {
  Employee,
  Permission,
  SecurityRole,
  OrganisationOptions,
  OrgUnit,
  OrgScopeGrantInput,
  OrgScopeGrantsResponse,
} from "@nlistly/shared";
import { hasPermission, roleOrder, rolePermissions } from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";

const { can, getMe, employeeId } = useCurrentUser();
const tab = ref<"employees" | "permissions">("permissions");
const employees = ref<Employee[]>([]);
const loading = ref(false);
const pageError = ref("");
const search = ref("");
const securityRoleFilter = ref<"all" | "none" | SecurityRole>("all");
const statusFilter = ref<"all" | "enabled" | "disabled">("enabled");
const statusOptions = [
  { title: "All", value: "all" },
  { title: "Enabled", value: "enabled" },
  { title: "Disabled", value: "disabled" },
];
const sortBy = ref<Array<{ key: string; order: "asc" | "desc" }>>([
  { key: "lastName", order: "asc" },
]);
const employeeHeaders = [
  { title: "Employee", key: "lastName" },
  { title: "Namecode", key: "namecode" },
  { title: "Team", key: "teamName" },
  { title: "Security role", key: "securityRole" },
  { title: "Status", key: "disabled" },
  { title: "Actions", key: "actions", sortable: false },
];
const showEditor = ref(false);
const editingEmployee = ref<Employee | null>(null);
const selectedRole = ref<SecurityRole | null>(null);
const showConfirm = ref(false);
const isSaving = ref(false);
const saveError = ref("");
const savedMessage = ref("");
const recruiterScopeEmployee = ref<Employee | null>(null);
const pendingChange = ref<{
  id: number;
  name: string;
  before: SecurityRole | null;
  after: SecurityRole | null;
} | null>(null);
const securityRoleOptions = computed(() => [
  { title: "None (no app access)", value: null },
  ...roles.map((value) => ({ title: roleLabels[value], value })),
]);
const confirmationMessage = computed(() => {
  const change = pendingChange.value;
  return change
    ? `Change ${change.name}'s security role from ${roleLabel(change.before)} to ${roleLabel(change.after)}?`
    : "";
});
function canChangeRole(employee: Employee): boolean {
  return can("manage:security") && employee.id !== employeeId.value;
}
const showScopes = ref(false),
  scopeBusy = ref(false),
  scopeLoaded = ref(false),
  scopeError = ref("");
const scopeEmployee = ref<Employee | null>(null),
  scopeUnits = ref<OrgUnit[]>([]),
  scopeUnitId = ref<number | null>(null);
const scopeGrants = ref<OrgScopeGrantInput[]>([]),
  showScopeConfirm = ref(false);
function unitPath(id: number): string {
  const parts: string[] = [],
    seen = new Set<number>();
  let current: number | null = id;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const unit = scopeUnits.value.find((row) => row.id === current);
    if (!unit) {
      parts.unshift(`Unknown department #${current}`);
      break;
    }
    parts.unshift(unit.name);
    current = unit.parentId;
  }
  return parts.join(" / ");
}
const scopeChoices = computed(() =>
  scopeUnits.value
    .filter((unit) => !scopeGrants.value.some((grant) => grant.orgUnitId === unit.id))
    .map((unit) => ({ id: unit.id, title: unitPath(unit.id) }))
);
const scopeConfirmation = computed(
  () =>
    `Replace explicit department grants for ${scopeEmployee.value?.firstName ?? ""} ${scopeEmployee.value?.lastName ?? ""} with ${scopeGrants.value.length ? scopeGrants.value.map((grant) => `${unitPath(grant.orgUnitId)} (${grant.includeDescendants ? "including descendants" : "this department only"})`).join("; ") : "no explicit department grants"}? This change is audited.`
);
async function scopeRequest(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  if (!response.ok)
    throw new Error((await response.json()).error ?? "Unable to update department scopes.");
  return response;
}
async function editScopes(employee: Employee) {
  if (!canChangeRole(employee) || scopeBusy.value) return;
  scopeEmployee.value = employee;
  scopeGrants.value = [];
  scopeUnits.value = [];
  scopeUnitId.value = null;
  scopeLoaded.value = false;
  showScopeConfirm.value = false;
  showScopes.value = true;
  await loadScopes();
}
async function loadScopes() {
  const employee = scopeEmployee.value;
  if (!employee || !canChangeRole(employee) || scopeBusy.value) return;
  scopeBusy.value = true;
  scopeError.value = "";
  scopeLoaded.value = false;
  try {
    const [options, grants] = await Promise.all([
      scopeRequest("/api/organisation/options"),
      scopeRequest(`/api/employees/${employee.id}/org-scopes`),
    ]);
    scopeUnits.value = ((await options.json()) as OrganisationOptions).units;
    const result = (await grants.json()) as OrgScopeGrantsResponse;
    if (result.employeeId !== employee.id)
      throw new Error("The returned scopes belong to another employee. Reopen this editor.");
    scopeGrants.value = result.grants.map(({ orgUnitId, includeDescendants }) => ({
      orgUnitId,
      includeDescendants,
    }));
    scopeLoaded.value = true;
  } catch (cause) {
    scopeError.value = cause instanceof Error ? cause.message : "Unable to load department scopes.";
  } finally {
    scopeBusy.value = false;
  }
}
function addScope() {
  if (scopeBusy.value || !scopeChoices.value.some((unit) => unit.id === scopeUnitId.value)) return;
  scopeGrants.value.push({ orgUnitId: scopeUnitId.value!, includeDescendants: false });
  scopeUnitId.value = null;
}
function reviewScopes() {
  if (
    !scopeEmployee.value ||
    !canChangeRole(scopeEmployee.value) ||
    scopeBusy.value ||
    !scopeLoaded.value
  )
    return;
  scopeError.value = "";
  showScopeConfirm.value = true;
}
async function saveScopes() {
  const employee = scopeEmployee.value;
  if (
    !employee ||
    !canChangeRole(employee) ||
    scopeBusy.value ||
    !showScopeConfirm.value ||
    !scopeLoaded.value
  )
    return;
  scopeBusy.value = true;
  scopeError.value = "";
  try {
    const url = `/api/employees/${employee.id}/org-scopes`;
    await scopeRequest(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grants: scopeGrants.value.map(({ orgUnitId, includeDescendants }) => ({
          orgUnitId,
          includeDescendants,
        })),
      }),
    });
    const result = (await (await scopeRequest(url)).json()) as OrgScopeGrantsResponse;
    if (result.employeeId !== employee.id)
      throw new Error("Saved scopes could not be verified. Reopen this editor.");
    scopeGrants.value = result.grants.map(({ orgUnitId, includeDescendants }) => ({
      orgUnitId,
      includeDescendants,
    }));
    showScopeConfirm.value = false;
    showScopes.value = false;
    savedMessage.value = `Department scopes updated for ${employee.firstName} ${employee.lastName}.`;
    if (recruiterScopeEmployee.value?.id === employee.id) recruiterScopeEmployee.value = null;
  } catch (cause) {
    scopeError.value = cause instanceof Error ? cause.message : "Unable to save department scopes.";
  } finally {
    scopeBusy.value = false;
  }
}
function editAccess(employee: Employee) {
  if (!canChangeRole(employee)) return;
  editingEmployee.value = employee;
  selectedRole.value = employee.securityRole;
  savedMessage.value = "";
  saveError.value = "";
  pendingChange.value = null;
  showEditor.value = true;
}
function reviewAccessChange() {
  const employee = editingEmployee.value;
  if (
    !employee ||
    !canChangeRole(employee) ||
    selectedRole.value === employee.securityRole ||
    isSaving.value
  )
    return;
  pendingChange.value = {
    id: employee.id,
    name: `${employee.firstName} ${employee.lastName}`,
    before: employee.securityRole,
    after: selectedRole.value,
  };
  saveError.value = "";
  showConfirm.value = true;
}
async function saveAccess() {
  const change = pendingChange.value;
  if (!change || isSaving.value) return;
  if (!can("manage:security") || change.id === employeeId.value) {
    saveError.value = "Security administration is required to change another employee's access.";
    return;
  }
  isSaving.value = true;
  saveError.value = "";
  try {
    const response = await fetch(`/api/employees/${change.id}/security-role`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ securityRole: change.after }),
    });
    if (!response.ok)
      throw new Error((await response.json()).error ?? "Unable to update security role.");
    const updated = (await response.json()) as Pick<Employee, "id" | "securityRole">;
    const employee = employees.value.find((person) => person.id === updated.id);
    if (employee) employee.securityRole = updated.securityRole;
    recruiterScopeEmployee.value =
      change.after === "recruiter" && updated.securityRole === "recruiter" && employee
        ? { ...employee }
        : null;
    showConfirm.value = false;
    showEditor.value = false;
    savedMessage.value = `Security role updated for ${change.name}.`;
    await loadEmployees();
  } catch (cause) {
    saveError.value = cause instanceof Error ? cause.message : "Unable to update security role.";
  } finally {
    isSaving.value = false;
  }
}
const securityRoleFilters = computed(() => [
  { title: "All security roles", value: "all" },
  { title: "None (no app access)", value: "none" },
  ...roles.map((value) => ({ title: roleLabels[value], value })),
]);
function roleLabel(role: SecurityRole | null): string {
  return role === null ? "None (no app access)" : roleLabels[role];
}
const hiddenDisabledCount = computed(
  () => employees.value.filter((employee) => employee.disabled).length
);
const filteredEmployees = computed(() => {
  const query = (search.value ?? "").trim().toLowerCase();
  return employees.value.filter((employee) => {
    if (statusFilter.value === "enabled" && employee.disabled) return false;
    if (statusFilter.value === "disabled" && !employee.disabled) return false;
    if (
      securityRoleFilter.value !== "all" &&
      (employee.securityRole ?? "none") !== securityRoleFilter.value
    )
      return false;
    return (
      !query ||
      `${employee.firstName} ${employee.lastName} ${employee.namecode ?? ""}`
        .toLowerCase()
        .includes(query)
    );
  });
});
function clearFilters() {
  search.value = "";
  securityRoleFilter.value = "all";
  statusFilter.value = "enabled";
}
async function loadEmployees() {
  if (!can("manage:security") || loading.value) return;
  loading.value = true;
  pageError.value = "";
  try {
    const response = await fetch("/api/employees");
    if (!response.ok)
      throw new Error((await response.json()).error ?? "Unable to load employee access.");
    employees.value = await response.json();
  } catch (cause) {
    pageError.value = cause instanceof Error ? cause.message : "Unable to load employee access.";
  } finally {
    loading.value = false;
  }
}
onMounted(async () => {
  await getMe();
  if (can("manage:security")) {
    tab.value = "employees";
    await loadEmployees();
  }
});

const roles = [...roleOrder];

const roleLabels: Record<SecurityRole, string> = {
  user: "User",
  induction: "Induction coordinator",
  graduate: "Graduate coordinator",
  recruiter: "Recruiter",
  manager: "Manager",
  admin: "Admin",
};

const roleIcons: Record<SecurityRole, string> = {
  user: "mdi-account-outline",
  induction: "mdi-clipboard-check-outline",
  graduate: "mdi-school-outline",
  recruiter: "mdi-account-search-outline",
  manager: "mdi-account-group-outline",
  admin: "mdi-shield-account-outline",
};

// Stable feature-grouped permission order.
const permissions: Permission[] = [
  "view:teams",
  "manage:teams",
  "import:workday",
  "import:employees",
  "import:historical-assessments",
  "export:data",
  "view:org",
  "view:capability",
  "view:reports",
  "manage:rar",
  "manage:applicants",
  "manage:interviews",
  "manage:induction",
  "manage:graduates",
  "manage:people",
  "manage:question-bank",
  "manage:review-decisions",
  "delete:people",
  "delete:questions",
  "view:settings",
  "manage:settings",
  "manage:security",
];
const permissionLabels: Record<Permission, string> = {
  "view:teams": "View basic teams across departments",
  "manage:teams": "Create, edit and delete teams within department scope",
  "import:workday": "Import Workday recruitment data",
  "import:employees": "Bulk import new employees from CSV",
  "import:historical-assessments":
    "Import historical competency assessments (also appointed discipline leads)",
  "export:data": "Export a sensitive full-data backup",
  "view:org": "View the company-wide basic Org directory",
  "view:capability": "Access the capability workspace",
  "view:reports": "View pipeline reports",
  "manage:rar": "Manage recruitment requests",
  "manage:applicants": "Manage applicants and applications",
  "manage:interviews": "Schedule and edit interviews",
  "manage:induction": "Manage inductions within scope",
  "manage:graduates": "Manage graduates across the organisation",
  "manage:people": "Manage employees",
  "manage:question-bank": "Manage the question bank",
  "manage:review-decisions": "Review interview decisions",
  "delete:people": "Delete employee records",
  "delete:questions": "Delete interview questions",
  "view:settings": "View application settings",
  "manage:settings": "Edit application settings",
  "manage:security": "Assign security roles",
};
</script>

<style scoped>
.role-intro {
  max-width: 52rem;
}

.role-cell {
  vertical-align: middle;
}

.perm-dash {
  opacity: 0.5;
}
</style>
