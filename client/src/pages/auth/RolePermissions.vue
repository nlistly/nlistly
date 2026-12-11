<template>
  <page-header
    title="Roles &amp; permissions"
    subtitle="Manage employee app access and view base roles and specialist permissions." />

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
                <v-chip
                  v-for="assignment in item.specialistAssignments ?? []"
                  :key="assignment.role"
                  class="ml-1"
                  size="small">
                  {{ roleLabels[assignment.role] }}
                </v-chip>
              </td>
              <td>
                <v-chip size="small" variant="tonal" :color="item.disabled ? 'error' : 'primary'">
                  {{ item.disabled ? "Disabled" : "Enabled" }}
                </v-chip>
              </td>
              <td class="text-right">
                <v-btn
                  color="primary"
                  :disabled="!canChangeRole(item)"
                  :title="
                    item.id === employeeId
                      ? 'You cannot change your own employee record.'
                      : undefined
                  "
                  :aria-label="`Edit employee access for ${item.firstName} ${item.lastName}`"
                  aria-haspopup="dialog"
                  @click="editAccess(item, $event)">
                  Edit employee access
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
            Each employee has one base role or no app access. Recruiter, Induction Coordinator and
            Graduate Coordinator are independent assignments with their own scopes. Managers can
            operate graduate programmes in delegated departments. Global programme settings are
            administrator-only.
          </p>
          <p class="mt-3">
            Capability adds no LDAP security groups. All app roles can access the workspace; this
            requires an active employee record matching the signed-in account and an assigned app
            role. Additional authority comes from an assignment or appointment, not a higher
            security role.
          </p>
          <ul class="mt-3 pl-5">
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
              Mobility Coordinator: can read and act on private interests submitted by employees
              currently in the exact departments selected for this appointment.
            </li>
          </ul>
          <p class="mt-3">
            Private review access remains restricted to assigned participants, with assessment
            drafts visible only to their author. A discipline appointment does not upgrade the
            employee's security role.
          </p>
        </v-card-text>

        <h2 id="permission-matrix-heading" class="text-title-large px-4 mb-2">Permission matrix</h2>
        <p class="px-4 mb-3">
          A check marks a right granted by that column, subject to scope and workflow rules.
          Specialist rights are additional and require base app access. Recruiter, Graduate
          Coordinator and Induction Coordinator rights follow their department, organisation or
          retained legacy scope. Discipline Lead rights apply only to each named discipline the
          employee currently leads.
        </p>
        <v-table density="compact">
          <template #wrapper>
            <div
              class="v-table__wrapper permission-scroll"
              role="region"
              aria-labelledby="permission-matrix-heading"
              tabindex="0">
              <table data-test="role-table">
                <caption class="d-sr-only">Rights by base role and specialist assignment</caption>
                <colgroup span="1"></colgroup>
                <colgroup :span="baseSecurityRoles.length"></colgroup>
                <colgroup :span="matrixColumns.length - baseSecurityRoles.length"></colgroup>
                <thead>
                  <tr>
                    <th rowspan="2" scope="col" class="permission-label text-start">Right</th>
                    <th scope="colgroup" :colspan="baseSecurityRoles.length" class="text-center">
                      Base roles
                    </th>
                    <th
                      scope="colgroup"
                      :colspan="matrixColumns.length - baseSecurityRoles.length"
                      class="text-center">
                      Specialist assignments
                    </th>
                  </tr>
                  <tr>
                    <th
                      v-for="column in matrixColumns"
                      :key="column.id"
                      :data-role="column.id"
                      scope="col"
                      class="role-cell text-center font-weight-bold">
                      {{ column.label }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="right in matrixRights" :key="right.id" :data-right="right.id">
                    <th scope="row" class="text-start font-weight-medium py-2">
                      {{ right.label }}
                      <small v-if="right.note" class="d-block text-medium-emphasis">
                        {{ right.note }}
                      </small>
                    </th>
                    <td
                      v-for="column in matrixColumns"
                      :key="column.id"
                      :data-role="column.id"
                      class="role-cell text-center">
                      <v-icon
                        v-if="right.grants.includes(column.id)"
                        size="small"
                        color="primary"
                        aria-hidden="true"
                        data-test="perm-check">
                        mdi-check
                      </v-icon>
                      <span v-else aria-hidden="true" class="text-medium-emphasis">-</span>
                      <span class="d-sr-only">
                        {{ right.grants.includes(column.id) ? "Granted" : "Not granted" }}
                      </span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </template>
        </v-table>
      </v-card>
    </v-window-item>
  </v-window>

  <v-dialog
    v-model="showEditor"
    :activator="editorActivator"
    :open-on-click="false"
    aria-labelledby="employee-access-title"
    max-width="892"
    :fullscreen="mobile"
    scrollable
    :persistent="isSaving">
    <v-card v-if="editingEmployee" class="access-editor-card">
      <header class="access-editor-header d-flex align-center ga-3 border-b px-4 px-md-6 py-4">
        <v-avatar size="42" color="primary" variant="tonal" aria-hidden="true">
          {{ editingEmployee.firstName.charAt(0) }}{{ editingEmployee.lastName.charAt(0) }}
        </v-avatar>
        <div class="access-editor-identity flex-grow-1">
          <h2 id="employee-access-title" class="text-title-large ma-0">Edit employee access</h2>
          <p class="text-body-medium text-medium-emphasis ma-0">
            {{
              `${editingEmployee.firstName} ${editingEmployee.lastName} · ${editingEmployee.namecode ?? "No namecode"}`
            }}
          </p>
        </div>
        <v-btn
          icon="mdi-close"
          variant="text"
          density="comfortable"
          aria-label="Close access editor"
          :disabled="isSaving"
          @click="showEditor = false" />
      </header>
      <div v-show="mobile" class="px-4 pt-4 flex-shrink-0">
        <v-select
          v-model="activeSection"
          label="Access section"
          :items="editorSections"
          :prepend-inner-icon="currentSection.icon"
          :item-props="
            (section) => ({
              prependIcon: section.icon,
              subtitle: section.edited ? `${section.summary} · Edited` : section.summary,
            })
          "
          item-title="title"
          item-value="id"
          variant="outlined"
          density="compact"
          hide-details />
      </div>
      <div class="access-editor-body">
        <nav v-show="!mobile" class="access-editor-nav border-e pa-3" aria-label="Access sections">
          <v-list-item
            v-for="section in editorSections"
            :key="section.id"
            tag="button"
            type="button"
            class="w-100 text-start px-3 mb-1"
            slim
            rounded="lg"
            color="primary"
            :active="activeSection === section.id"
            :aria-current="activeSection === section.id ? 'true' : undefined"
            :data-test="`access-section-${section.id}`"
            :data-edited="section.edited"
            :title="section.title"
            :subtitle="section.summary"
            @click="activeSection = section.id">
            <template #prepend><v-icon :icon="section.icon" size="20" /></template>
            <template v-if="section.edited" #append>
              <span class="access-edit-dot text-primary" role="img" aria-label="Edited" />
            </template>
          </v-list-item>
        </nav>
        <v-form
          id="employee-access-form"
          class="access-editor-form"
          @submit.prevent="reviewAccessChange">
          <section
            :key="activeSection"
            class="access-editor-pane px-4 px-md-7 py-5"
            aria-labelledby="access-section-title">
            <div class="d-flex align-center ga-3 mb-1">
              <h3 id="access-section-title" class="text-title-large ma-0">
                {{ currentSection.title }}
              </h3>
              <span
                v-if="currentSection.edited"
                class="d-inline-flex align-center ga-2 text-label-medium text-primary">
                <span class="access-edit-dot" aria-hidden="true" />
                Edited
              </span>
            </div>
            <p class="text-body-medium text-medium-emphasis mb-5">
              {{ currentSection.description }}
            </p>
            <template v-if="activeSection === 'base'">
              <v-select
                :model-value="selectedRole"
                @update:model-value="setBaseRole"
                :items="securityRoleOptions"
                label="Base role"
                variant="outlined"
                density="compact"
                hide-details
                :disabled="isSaving" />
            </template>
            <template v-else-if="activeSection === 'departments'">
              <notice-message v-if="scopeError" type="error" class="mb-3">
                {{ scopeError }}
                <template v-if="!accessConflict">
                  Department scopes will be left untouched. You can still review unrelated changes
                  or revoke app access.
                </template>
              </notice-message>
              <p v-if="scopeLoading" role="status">Loading department scopes…</p>
              <p v-if="scopeReviewRequired && !scopeLoading" role="status">
                Review department scopes before changing to an app-enabled base role.
              </p>
              <template v-if="scopeReview">
                <div class="d-flex align-center ga-2">
                  <v-autocomplete
                    v-model="scopeUnitId"
                    :items="scopeChoices"
                    item-title="title"
                    item-value="id"
                    label="Department scope"
                    variant="outlined"
                    density="compact"
                    hide-details
                    clearable
                    :disabled="isSaving || showConfirm" />
                  <v-btn
                    color="primary"
                    variant="tonal"
                    :disabled="isSaving || showConfirm || scopeUnitId === null"
                    @click="addScope">
                    Add scope
                  </v-btn>
                </div>
                <p v-if="!scopeGrants.length" class="text-body-medium text-medium-emphasis my-4">
                  No department grants.
                </p>
                <div v-for="grant in scopeGrants" :key="grant.orgUnitId" class="border-b py-3">
                  <div class="text-title-small">{{ unitPath(grant.orgUnitId) }}</div>
                  <div class="d-flex align-center justify-space-between flex-wrap ga-2">
                    <v-checkbox
                      v-model="grant.includeDescendants"
                      label="Include descendants"
                      :disabled="isSaving || showConfirm"
                      hide-details
                      density="compact" />
                    <v-btn
                      variant="text"
                      size="small"
                      :disabled="isSaving || showConfirm"
                      :aria-label="`Remove scope ${unitPath(grant.orgUnitId)}`"
                      @click="
                        scopeGrants = scopeGrants.filter((row) => row.orgUnitId !== grant.orgUnitId)
                      ">
                      Remove
                    </v-btn>
                  </div>
                </div>
              </template>
              <details
                v-if="showEditor"
                data-test="department-scope-help"
                class="text-body-medium mt-4">
                <summary class="cursor-pointer">What does department scope allow?</summary>
                <p class="mt-3 mb-2">
                  Scope extends which records an employee can access, including viewing and editing
                  allowed by their existing security role. Grants stay inactive without app access.
                  Specialist assignments set to “Selected departments” or “Organisation-wide” use
                  their own scope.
                </p>
                <ul class="pl-5 mb-3">
                  <li v-for="column in matrixColumns" :key="column.id" class="mb-1">
                    <strong>{{ column.label }}</strong>
                    {{ ` - ${departmentGrantHelp[column.id]}` }}
                  </li>
                </ul>
                <p class="mb-2">
                  Grants cover the selected department only unless "Include descendants" is enabled.
                  Department membership and RAR assignment do not grant department scope. Existing
                  reporting-chain access remains unchanged.
                </p>
                <p>
                  This does not unlock private Capability reviews, personal development or mobility,
                  reporting-line-only Skills &amp; Interests, or unpublished interview notes. It
                  does not grant security administration or system settings permissions.
                </p>
              </details>
            </template>
            <template v-else-if="activeSection === 'specialists'">
              <notice-message v-if="specialistError" type="error" class="mb-3">
                {{ specialistError }}
              </notice-message>
              <div v-if="selectedRole" class="d-flex flex-column ga-5">
                <div
                  v-for="{ role, assignment } in specialistRows"
                  :key="role"
                  class="d-flex flex-column ga-3"
                  role="group"
                  :aria-label="specialistLabels[role]">
                  <v-select
                    :model-value="assignment?.scope ?? 'none'"
                    :label="`${specialistLabels[role]} scope`"
                    :items="specialistOptions(role)"
                    variant="outlined"
                    density="compact"
                    hide-details
                    :disabled="isSaving"
                    @update:model-value="setSpecialistScope(role, $event)" />
                  <v-autocomplete
                    v-if="assignment?.scope === 'departments'"
                    v-model="assignment.departmentIds"
                    :label="`${specialistLabels[role]} departments`"
                    :items="departmentChoices"
                    item-title="title"
                    item-value="id"
                    multiple
                    chips
                    closable-chips
                    variant="outlined"
                    density="compact"
                    :hint="
                      assignment.departmentIds.length
                        ? undefined
                        : 'Choose one or more departments.'
                    "
                    persistent-hint
                    hide-details="auto"
                    :loading="!assignmentUnitsLoaded && !specialistError"
                    :disabled="isSaving || !assignmentUnitsLoaded" />
                </div>
              </div>
              <p v-else class="text-body-medium">
                {{
                  clearingAccess
                    ? "Clearing app access removes all specialist assignments."
                    : "Choose a base role to assign specialist access."
                }}
              </p>
            </template>
            <div v-else class="d-flex flex-column ga-5">
              <div role="group" aria-label="Discipline Lead">
                <p v-if="disciplineLoading" role="status">Loading discipline leads…</p>
                <notice-message v-else-if="disciplineError" type="error">
                  {{ disciplineError }}
                </notice-message>
                <template v-else-if="disciplineOptions">
                  <v-select
                    v-if="!clearingAccess && (selectedRole || ownedDisciplines.length)"
                    v-model="selectedDisciplines"
                    label="Discipline Lead"
                    placeholder="Select disciplines"
                    :items="disciplineChoices"
                    item-title="title"
                    item-value="disciplineId"
                    multiple
                    chips
                    closable-chips
                    variant="outlined"
                    density="compact"
                    hide-details
                    :disabled="isSaving">
                    <template #chip="{ item, props }">
                      <v-chip v-bind="props" :text="item.name" />
                    </template>
                  </v-select>
                  <p v-else-if="clearingAccess && ownedDisciplines.length">
                    {{
                      `Clearing app access will release: ${ownedDisciplines.map((row) => row.name).join(", ")}.`
                    }}
                  </p>
                  <p v-else class="text-body-medium text-medium-emphasis">
                    No disciplines assigned.
                  </p>
                </template>
              </div>
              <div role="group" aria-label="Mobility Coordinator">
                <p v-if="mobilityLoading" role="status">Loading Mobility appointment…</p>
                <notice-message v-else-if="mobilityError" type="error">
                  {{ mobilityError }}
                </notice-message>
                <template v-else-if="mobilityExpected !== null">
                  <p v-if="clearingAccess">
                    {{
                      mobilityExpected.length
                        ? "Clearing app access will remove the Mobility Coordinator appointment."
                        : "No Mobility Coordinator appointment."
                    }}
                  </p>
                  <v-autocomplete
                    v-else-if="mobilityEligible"
                    v-model="mobilityDepartments"
                    label="Mobility Coordinator departments"
                    :items="departmentChoices"
                    item-title="title"
                    item-value="id"
                    multiple
                    chips
                    closable-chips
                    variant="outlined"
                    density="compact"
                    persistent-hint
                    :loading="optionsLoading || scopeLoading"
                    :disabled="isSaving || showConfirm || !assignmentUnitsLoaded" />
                  <template v-else-if="mobilityExpected.length">
                    <h4 class="text-title-small mb-2">Mobility Coordinator departments</h4>
                    <p v-if="mobilityDepartments.length" class="text-body-medium">
                      {{ mobilityDepartments.map(unitPath).join(", ") }}
                    </p>
                    <p v-else class="text-body-medium">Appointment marked for removal.</p>
                  </template>
                  <p v-else class="text-body-medium text-medium-emphasis">
                    This employee is ineligible for a Mobility Coordinator appointment.
                  </p>
                  <p
                    v-if="
                      mobilityEligible &&
                      !clearingAccess &&
                      specialistError &&
                      !assignmentUnitsLoaded
                    "
                    role="status"
                    class="text-body-small mt-2">
                    Department options could not be loaded. Reopen the editor to select Mobility
                    Coordinator departments.
                  </p>
                  <v-btn
                    v-if="
                      !clearingAccess &&
                      mobilityExpected.length &&
                      (!mobilityEligible ||
                        (!assignmentUnitsLoaded && !scopeLoading && !optionsLoading))
                    "
                    class="mt-2"
                    variant="tonal"
                    :disabled="isSaving || showConfirm"
                    @click="
                      mobilityDepartments = mobilityDepartments.length ? [] : [...mobilityExpected]
                    ">
                    {{
                      mobilityDepartments.length
                        ? "Remove Mobility Coordinator appointment"
                        : "Undo removal"
                    }}
                  </v-btn>
                </template>
              </div>
            </div>
          </section>
        </v-form>
      </div>
      <footer class="access-editor-footer border-t px-4 px-md-6 py-3">
        <p v-if="reviewBlocker" role="status" class="access-review-blocker text-body-small">
          {{ reviewBlocker }}
        </p>
        <span
          class="d-inline-flex align-center ga-2 text-body-small text-medium-emphasis"
          role="status">
          <span v-if="editedSectionCount" class="access-edit-dot text-primary" aria-hidden="true" />
          {{
            editedSectionCount
              ? `${editedSectionCount} ${editedSectionCount === 1 ? "section" : "sections"} edited`
              : "No changes"
          }}
        </span>
        <div class="d-flex flex-wrap justify-end ga-1">
          <v-btn variant="text" :disabled="isSaving" @click="showEditor = false">Cancel</v-btn>
          <v-btn
            type="submit"
            form="employee-access-form"
            color="primary"
            variant="flat"
            :disabled="isSaving || !accessChanged || Boolean(reviewBlocker)">
            Review changes
          </v-btn>
        </div>
      </footer>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-model="showConfirm"
    title="Apply access changes?"
    :message="confirmationMessage"
    :items="confirmationItems"
    confirm-label="Apply access changes"
    :confirm-color="pendingChange?.after === null ? 'error' : 'primary'"
    :loading="isSaving"
    :disabled="accessConflict"
    :error="saveError"
    @confirm="saveAccess" />
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import type {
  BaseSecurityRole,
  MobilityCoordinatorUpdate,
  CapabilityAppointments,
  DisciplineLeadOption,
  DisciplineLeadUpdate,
  Employee,
  SpecialistAssignment,
  SpecialistRole,
  SecurityAccessSnapshot,
  SecurityRoleInput,
  Permission,
  SecurityRole,
  DepartmentScopesUpdate,
  OrgUnit,
  OrgScopeGrantInput,
  OrgScopeReviewResponse,
} from "@nlistly/shared";
import {
  baseSecurityRoles,
  canonicalSpecialistAssignments,
  hasPermission,
  specialistRoles,
  specialistForPermission,
} from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import { useDisplay } from "@/composables/common/useDisplay";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";

const { mobile } = useDisplay();
const { can, getMe, employeeId, sessionRevision } = useCurrentUser();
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
type AccessSection = "base" | "departments" | "specialists" | "appointments";
const activeSection = ref<AccessSection>("base");
const showEditor = ref(false);
const editorActivator = ref<HTMLElement>();
const editingEmployee = ref<Employee | null>(null);
const accessSnapshot = ref<SecurityAccessSnapshot | null>(null);
const selectedRole = ref<BaseSecurityRole | null>(null);
const showConfirm = ref(false);
const isSaving = ref(false);
const saveError = ref("");
const accessConflict = ref(false);
const savedMessage = ref("");
const assignments = ref<SpecialistAssignment[]>([]);
const assignmentUnits = ref<OrgUnit[]>([]);
const assignmentUnitsLoaded = ref(false);
const specialistError = ref("");
const optionsLoading = ref(false);
const disciplineOptions = ref<DisciplineLeadOption[] | null>(null);
const selectedDisciplines = ref<number[]>([]);
const disciplineError = ref("");
const disciplineLoading = ref(false);
let editorGeneration = 0;
let editorSession = 0;
const mobilityExpected = ref<number[] | null>(null);
const mobilityDepartments = ref<number[]>([]);
const mobilityLoading = ref(false);
const mobilityError = ref("");
const mobilityEligible = computed(() => {
  const employee = editingEmployee.value;
  const namecode = employee?.namecode;
  return Boolean(
    employee &&
    !employee.disabled &&
    namecode &&
    namecode === namecode.trim() &&
    hasPermission(selectedRole.value, "view:capability")
  );
});
const restoringAccess = computed(
  () =>
    accessSnapshot.value?.securityRole === null &&
    hasPermission(selectedRole.value, "view:capability")
);
const mobilityReadRequired = computed(
  () => (clearingAccess.value || restoringAccess.value) && mobilityExpected.value === null
);
const selectedMobilityDepartments = computed(() =>
  [...mobilityDepartments.value].sort((a, b) => a - b)
);
const mobilityChanged = computed(
  () =>
    !clearingAccess.value &&
    mobilityExpected.value !== null &&
    JSON.stringify(selectedMobilityDepartments.value) !== JSON.stringify(mobilityExpected.value)
);
const invalidMobilitySelection = computed(
  () =>
    !clearingAccess.value &&
    mobilityChanged.value &&
    mobilityDepartments.value.length > 0 &&
    (!mobilityEligible.value ||
      !assignmentUnitsLoaded.value ||
      mobilityDepartments.value.some((id) => !assignmentUnits.value.some((unit) => unit.id === id)))
);
async function loadMobilityAppointment() {
  const employee = editingEmployee.value;
  if (
    !employee ||
    !showEditor.value ||
    mobilityLoading.value ||
    showConfirm.value ||
    !canChangeRole(employee)
  )
    return;
  const generation = editorGeneration;
  const current = () => generation === editorGeneration && editorSession === sessionRevision.value;
  mobilityExpected.value = null;
  mobilityError.value = "";
  mobilityLoading.value = true;
  try {
    const response = await scopeRequest("/api/capability/appointments", { cache: "no-store" });
    const data = (await response.json()) as CapabilityAppointments;
    const rows = data?.mobilityCoordinators;
    const ids = data?.mobilityCoordinatorIds;
    if (
      !Array.isArray(rows) ||
      !Array.isArray(ids) ||
      rows.length !== ids.length ||
      new Set(ids).size !== ids.length ||
      new Set(rows.map((row) => row?.employeeId)).size !== rows.length ||
      rows.some(
        (row) =>
          !row ||
          !validUnitId(row.employeeId) ||
          !ids.includes(row.employeeId) ||
          !Array.isArray(row.departmentIds) ||
          !row.departmentIds.length ||
          !row.departmentIds.every(validUnitId) ||
          new Set(row.departmentIds).size !== row.departmentIds.length
      )
    )
      throw new Error("The Mobility appointment list is incomplete.");
    if (!current() || !showEditor.value) return;
    const selected = rows.find((row) => row.employeeId === employee.id)?.departmentIds ?? [];
    mobilityExpected.value = [...selected].sort((a, b) => a - b);
    mobilityDepartments.value = [...mobilityExpected.value];
  } catch {
    if (current()) mobilityError.value = "Unable to load the current Mobility appointment.";
  } finally {
    if (current()) mobilityLoading.value = false;
  }
}
const ownedDisciplines = computed(
  () =>
    disciplineOptions.value?.filter((row) => row.leadEmployeeId === editingEmployee.value?.id) ?? []
);
const disciplineChoices = computed(
  () =>
    disciplineOptions.value?.map((row) => ({
      disciplineId: row.disciplineId,
      name: row.name,
      title: `${row.name} - ${row.leadName ?? "No current lead"}`,
      props: {
        disabled:
          (!selectedRole.value || editingEmployee.value?.disabled) &&
          row.leadEmployeeId !== editingEmployee.value?.id,
      },
    })) ?? []
);
const clearingAccess = computed(
  () => selectedRole.value === null && accessSnapshot.value?.securityRole != null
);
const disciplineChanged = computed(() =>
  Boolean(
    !clearingAccess.value &&
    disciplineOptions.value &&
    (selectedDisciplines.value.length !== ownedDisciplines.value.length ||
      ownedDisciplines.value.some((row) => !selectedDisciplines.value.includes(row.disciplineId)))
  )
);
async function loadDisciplineLeads() {
  if (!showEditor.value || disciplineLoading.value || !can("manage:security")) return;
  const generation = editorGeneration;
  const current = () => generation === editorGeneration && editorSession === sessionRevision.value;
  disciplineError.value = "";
  disciplineLoading.value = true;
  try {
    const response = await scopeRequest("/api/employees/discipline-lead-options");
    const options = (await response.json()) as DisciplineLeadOption[];
    if (
      !Array.isArray(options) ||
      options.some(
        (row) =>
          !Number.isSafeInteger(row.disciplineId) ||
          row.disciplineId <= 0 ||
          typeof row.name !== "string" ||
          (row.leadEmployeeId !== null &&
            (!Number.isSafeInteger(row.leadEmployeeId) ||
              row.leadEmployeeId <= 0 ||
              !row.leadName?.trim()))
      )
    )
      throw new Error("The discipline lead list is incomplete.");
    if (!current() || !showEditor.value) return;
    disciplineOptions.value = options;
    selectedDisciplines.value = ownedDisciplines.value.map((row) => row.disciplineId);
  } catch (cause) {
    if (current())
      disciplineError.value =
        cause instanceof Error ? cause.message : "Unable to load discipline leads.";
  } finally {
    if (current()) disciplineLoading.value = false;
  }
}
const assignmentFor = (role: SpecialistRole) =>
  assignments.value.find((item) => item.role === role);
const specialistRows = computed(() =>
  specialistRoles.map((role) => ({ role, assignment: assignmentFor(role) }))
);
const invalidAssignments = computed(() =>
  Boolean(
    selectedRole.value &&
    assignments.value.some(
      (item) =>
        item.scope === "departments" &&
        (!item.departmentIds.length ||
          (!assignmentUnitsLoaded.value &&
            !accessSnapshot.value?.specialistAssignments.some(
              (old) =>
                old.role === item.role &&
                old.scope === item.scope &&
                JSON.stringify(old.departmentIds) === JSON.stringify(item.departmentIds)
            )))
    )
  )
);
const baseChanged = computed(() =>
  Boolean(accessSnapshot.value && selectedRole.value !== accessSnapshot.value.securityRole)
);
const specialistsChanged = computed(() =>
  Boolean(
    accessSnapshot.value &&
    JSON.stringify(selectedRole.value ? canonicalSpecialistAssignments(assignments.value) : []) !==
      JSON.stringify(accessSnapshot.value.specialistAssignments)
  )
);
const appointmentsChanged = computed(() =>
  clearingAccess.value
    ? ownedDisciplines.value.length > 0 || Boolean(mobilityExpected.value?.length)
    : disciplineChanged.value || mobilityChanged.value
);
const accessChanged = computed(
  () =>
    !accessConflict.value &&
    (baseChanged.value ||
      specialistsChanged.value ||
      scopeChanged.value ||
      appointmentsChanged.value)
);
function setBaseRole(role: BaseSecurityRole | null) {
  selectedRole.value = role;
  if (role !== null || accessSnapshot.value?.securityRole !== null) return;
  // Returning a roleless employee to their original state cancels draft appointments
  // that require app access. An explicit removal of a retained appointment still applies.
  selectedDisciplines.value = selectedDisciplines.value.filter((id) =>
    ownedDisciplines.value.some((row) => row.disciplineId === id)
  );
  if (mobilityDepartments.value.length)
    mobilityDepartments.value = [...(mobilityExpected.value ?? [])];
  assignments.value = canonicalSpecialistAssignments(accessSnapshot.value.specialistAssignments);
}
function specialistOptions(role: SpecialistRole) {
  return [
    { title: "Not assigned", value: "none" },
    { title: "Organisation-wide", value: "organisation" },
    { title: "Selected departments", value: "departments" },
    ...(accessSnapshot.value?.specialistAssignments.some(
      (item) => item.role === role && item.scope === "legacy"
    )
      ? [{ title: "Retain previous access", value: "legacy" }]
      : []),
  ];
}
function setSpecialistScope(role: SpecialistRole, scope: string) {
  if (scope !== "none" && scope !== "organisation" && scope !== "departments" && scope !== "legacy")
    return;
  if (assignmentFor(role)?.scope === scope) return;
  assignments.value = assignments.value.filter((item) => item.role !== role);
  if (scope !== "none") assignments.value.push({ role, scope, departmentIds: [] });
}
const pendingChange = ref<{
  id: number;
  name: string;
  expected: SecurityAccessSnapshot;
  after: BaseSecurityRole | null;
  assignments: SpecialistAssignment[];
  departmentScopes?: DepartmentScopesUpdate;
  disciplineLead?: DisciplineLeadUpdate;
  mobilityCoordinator?: MobilityCoordinatorUpdate;
  prompt: string;
  items: string[];
} | null>(null);
const securityRoleOptions = computed(() => [
  { title: "None (no app access)", value: null },
  ...roles.map((value) => ({ title: roleLabels[value], value })),
]);
const confirmationMessage = computed(() => pendingChange.value?.prompt ?? "");
const confirmationItems = computed(() => pendingChange.value?.items ?? []);

function specialistScopeText(assignment: SpecialistAssignment): string {
  if (assignment.scope === "organisation") return "organisation-wide";
  if (assignment.scope === "legacy") return "retained legacy scope";
  return assignment.departmentIds.map(unitPath).join(", ");
}

function specialistChanges(previous: SpecialistAssignment[], selected: SpecialistAssignment[]) {
  const summary: string[] = [];
  for (const role of specialistRoles) {
    const before = previous.find((assignment) => assignment.role === role);
    const after = selected.find((assignment) => assignment.role === role);
    const label = specialistLabels[role];
    if (after && !before) {
      summary.push(`Add ${label} (${specialistScopeText(after)}).`);
    } else if (before && !after) {
      summary.push(`Remove ${label} (${specialistScopeText(before)}).`);
    } else if (before && after) {
      if (
        before.scope !== after.scope ||
        before.departmentIds.length !== after.departmentIds.length ||
        before.departmentIds.some((id) => !after.departmentIds.includes(id))
      ) {
        summary.push(
          `Change ${label} scope from ${specialistScopeText(before)} to ${specialistScopeText(after)}.`
        );
      } else if (after.scope === "legacy") {
        summary.push(`Keep ${label} (retained legacy scope).`);
      }
    }
  }
  return summary;
}

function mobilityChanges(
  name: string,
  current: number[] | null,
  command: MobilityCoordinatorUpdate | undefined
) {
  if (!current) return [];
  const selected = command?.selected ?? current;
  const paths = (ids: number[]) => ids.map(unitPath).join(", ");
  if (!current.length) {
    return selected.length
      ? [`Set ${name}'s Mobility Coordinator departments to ${paths(selected)}.`]
      : [];
  }
  if (!selected.length) {
    return [
      `Remove ${name}'s Mobility Coordinator appointment. This removes coverage for ${paths(current)}.`,
    ];
  }
  const lines: string[] = [];
  const added = selected.filter((id) => !current.includes(id));
  const removed = current.filter((id) => !selected.includes(id));
  if (added.length || removed.length)
    lines.push(`Current Mobility Coordinator coverage is ${paths(current)}.`);
  if (added.length) lines.push(`Add Mobility Coordinator coverage for ${paths(added)}.`);
  if (removed.length) lines.push(`Remove Mobility Coordinator coverage for ${paths(removed)}.`);
  if (restoringAccess.value) {
    lines.push(
      `Restoring app access will restore ${name}'s Mobility inbox access for ${paths(selected)} when their account is active.`
    );
  } else if (!added.length && !removed.length) {
    lines.push(`Keep Mobility Coordinator coverage for ${paths(selected)}.`);
  }
  return lines;
}
function canChangeRole(employee: Employee): boolean {
  return can("manage:security") && employee.id !== employeeId.value;
}
const scopeLoading = ref(false);
const scopeError = ref("");
const scopeUnitId = ref<number | null>(null);
const scopeReview = ref<{
  descriptor: OrgScopeReviewResponse["review"];
  units: OrgUnit[];
  expected: OrgScopeGrantInput[];
} | null>(null);
const appRoleChanging = computed(
  () => selectedRole.value !== null && selectedRole.value !== accessSnapshot.value?.securityRole
);
const scopeReviewRequired = computed(() => appRoleChanging.value && !scopeReview.value);
const scopeGrants = ref<OrgScopeGrantInput[]>([]);
const canonicalScopes = (grants: OrgScopeGrantInput[]) =>
  grants
    .map(({ orgUnitId, includeDescendants }) => ({ orgUnitId, includeDescendants }))
    .sort((a, b) => a.orgUnitId - b.orgUnitId);
const scopeChanged = computed(
  () =>
    scopeReview.value !== null &&
    JSON.stringify(canonicalScopes(scopeGrants.value)) !==
      JSON.stringify(scopeReview.value.expected)
);
const reviewBlocker = computed(() => {
  if (accessConflict.value)
    return scopeError.value || "Reopen the access editor to review the latest permissions.";
  if (scopeReviewRequired.value) return "Review department grants before changing the base role.";
  if (invalidAssignments.value)
    return "Choose departments for each department-scoped specialist assignment.";
  if (invalidMobilitySelection.value)
    return "Review the Mobility Coordinator departments in Appointments.";
  if (mobilityReadRequired.value)
    return restoringAccess.value
      ? "Load the current Mobility appointment before restoring app access."
      : "Load the current Mobility appointment before clearing app access.";
  if (clearingAccess.value && !disciplineOptions.value)
    return "Load current discipline leads before clearing app access.";
  return "";
});
function countLabel(count: number, singular: string, plural: string) {
  return `${count} ${count === 1 ? singular : plural}`;
}
const editorSections = computed(() => {
  const appointmentCount = clearingAccess.value
    ? 0
    : selectedDisciplines.value.length + Number(mobilityDepartments.value.length > 0);
  return [
    {
      id: "base",
      title: "Base role",
      icon: "mdi-key-outline",
      summary: roleLabel(selectedRole.value),
      edited: baseChanged.value,
      description: "Choose the employee’s level of app access.",
    },
    {
      id: "departments",
      title: "Department grants",
      icon: "mdi-sitemap-outline",
      summary: scopeLoading.value
        ? "Loading…"
        : scopeReview.value
          ? countLabel(scopeGrants.value.length, "grant", "grants")
          : "Unavailable",
      edited: scopeChanged.value,
      description: "Extend the employee’s existing permissions to other departments.",
    },
    {
      id: "specialists",
      title: "Assignments",
      icon: "mdi-briefcase-outline",
      summary: `${selectedRole.value ? assignments.value.length : 0} assigned`,
      edited: specialistsChanged.value,
      description: "Choose the scope for each specialist role.",
    },
    {
      id: "appointments",
      title: "Appointments",
      icon: "mdi-medal-outline",
      summary:
        disciplineLoading.value || mobilityLoading.value
          ? "Loading…"
          : disciplineError.value || mobilityError.value
            ? "Details unavailable"
            : countLabel(appointmentCount, "appointment", "appointments"),
      edited: appointmentsChanged.value,
      description: `Choose the disciplines the employee leads and/or the departments they are mobility coordinators for.`,
    },
  ] as const;
});
const currentSection = computed(() =>
  editorSections.value.find((section) => section.id === activeSection.value)!
);
const editedSectionCount = computed(
  () => editorSections.value.filter((section) => section.edited).length
);
const departmentChoices = computed(() =>
  assignmentUnits.value.map(({ id }) => ({ id, title: unitPath(id) }))
);
function validUnitId(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 4294967295
  );
}
function scopeReadCurrent(generation: number) {
  return (
    showEditor.value && generation === editorGeneration && editorSession === sessionRevision.value
  );
}
function unitPath(id: number): string {
  const parts: string[] = [],
    seen = new Set<number>();
  let current: number | null = id;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const unit = assignmentUnits.value.find((row) => row.id === current);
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
  (scopeReview.value?.units ?? [])
    .filter((unit) => !scopeGrants.value.some((grant) => grant.orgUnitId === unit.id))
    .map((unit) => ({ id: unit.id, title: unitPath(unit.id) }))
);
async function scopeRequest(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  if (!response.ok)
    throw new Error((await response.json()).error ?? "Unable to load access details.");
  return response;
}
function departmentUnits(units: unknown): OrgUnit[] {
  if (
    !Array.isArray(units) ||
    units.some(
      (unit) =>
        !unit ||
        !validUnitId(unit.id) ||
        typeof unit.name !== "string" ||
        !unit.name.trim() ||
        (unit.parentId !== null && !validUnitId(unit.parentId))
    )
  )
    throw new Error("The department options are incomplete.");
  const parents = new Map(units.map(({ id, parentId }) => [id, parentId]));
  const checked = new Set<number>();
  if (parents.size !== units.length) throw new Error("The department options contain duplicates.");
  for (const { id } of units) {
    const path = new Set<number>();
    let next: number | null = id;
    while (next !== null && !checked.has(next)) {
      const parent: number | null | undefined = parents.get(next);
      if (parent === undefined || path.has(next))
        throw new Error("The department hierarchy is incomplete or invalid.");
      path.add(next);
      next = parent;
    }
    for (const unitId of path) checked.add(unitId);
  }
  return units as OrgUnit[];
}
async function loadDepartmentOptions() {
  if (optionsLoading.value || assignmentUnitsLoaded.value) return;
  const generation = editorGeneration;
  optionsLoading.value = true;
  specialistError.value = "";
  try {
    const options = await (await scopeRequest("/api/organisation/options")).json();
    const units = departmentUnits(options?.units);
    if (!scopeReadCurrent(generation) || scopeReview.value || accessConflict.value) return;
    assignmentUnits.value = units;
    assignmentUnitsLoaded.value = true;
  } catch (cause) {
    if (scopeReadCurrent(generation) && !scopeReview.value && !accessConflict.value)
      specialistError.value =
        cause instanceof Error ? cause.message : "Unable to load departments.";
  } finally {
    if (scopeReadCurrent(generation)) optionsLoading.value = false;
  }
}
async function loadScopes() {
  const employee = editingEmployee.value;
  if (!employee || !canChangeRole(employee) || scopeLoading.value || scopeReview.value !== null)
    return;
  const generation = editorGeneration;
  scopeLoading.value = true;
  scopeError.value = "";
  try {
    const result = (await (
      await scopeRequest(`/api/employees/${employee.id}/org-scopes`, { cache: "no-store" })
    ).json()) as Partial<OrgScopeReviewResponse> | null;
    if (result?.employeeId !== employee.id)
      throw new Error("The returned scopes do not identify this employee.");
    const descriptor = result.review;
    if (
      !descriptor ||
      !validUnitId(descriptor.revision) ||
      !validUnitId(descriptor.actorEmployeeId) ||
      typeof descriptor.binding !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(descriptor.binding) ||
      Object.keys(descriptor).some(
        (key) => !["revision", "actorEmployeeId", "binding"].includes(key)
      )
    )
      throw new Error("The department scope review is incomplete or invalid.");
    if (!scopeReadCurrent(generation)) return;
    if (descriptor.actorEmployeeId !== employeeId.value) {
      discardScopeReviewForIdentityChange(
        "The signed-in employee changed. Reopen the access editor to continue."
      );
      return;
    }
    const units = departmentUnits(result.units);
    const unitIds = new Set(units.map((unit) => unit.id));
    if (
      !Array.isArray(result.grants) ||
      result.grants.some(
        (grant) =>
          !grant ||
          grant.employeeId !== employee.id ||
          !unitIds.has(grant.orgUnitId) ||
          typeof grant.includeDescendants !== "boolean"
      ) ||
      new Set(result.grants.map((grant) => grant.orgUnitId)).size !== result.grants.length
    )
      throw new Error("The department scope grants are incomplete or invalid.");
    if (!scopeReadCurrent(generation)) return;
    scopeReview.value = { descriptor, units, expected: canonicalScopes(result.grants) };
    assignmentUnits.value = units;
    assignmentUnitsLoaded.value = true;
    scopeGrants.value = canonicalScopes(result.grants);
    specialistError.value = "";
  } catch (cause) {
    if (scopeReadCurrent(generation))
      scopeError.value =
        cause instanceof Error ? cause.message : "Unable to load department scopes.";
  } finally {
    if (scopeReadCurrent(generation)) {
      scopeLoading.value = false;
      if (!scopeReview.value && !accessConflict.value) void loadDepartmentOptions();
    }
  }
}
function discardScopeReviewForIdentityChange(message: string) {
  accessConflict.value = true;
  scopeReview.value = null;
  scopeGrants.value = [];
  scopeUnitId.value = null;
  scopeError.value = message;
  assignmentUnits.value = [];
  assignmentUnitsLoaded.value = false;
  pendingChange.value = null;
  showConfirm.value = false;
}
function retryScopes() {
  void loadScopes();
}
function addScope() {
  if (
    isSaving.value ||
    showConfirm.value ||
    scopeUnitId.value === null ||
    !scopeChoices.value.some((unit) => unit.id === scopeUnitId.value)
  )
    return;
  scopeGrants.value.push({ orgUnitId: scopeUnitId.value, includeDescendants: false });
  scopeUnitId.value = null;
}
function editAccess(employee: Employee, event: MouseEvent) {
  if (!canChangeRole(employee) || isSaving.value) return;
  editorActivator.value =
    event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
  ++editorGeneration;
  editorSession = sessionRevision.value;
  showConfirm.value = false;
  disciplineOptions.value = null;
  selectedDisciplines.value = [];
  disciplineError.value = "";
  disciplineLoading.value = false;
  mobilityExpected.value = null;
  activeSection.value = "base";
  mobilityDepartments.value = [];
  mobilityError.value = "";
  mobilityLoading.value = false;
  editingEmployee.value = employee;
  accessConflict.value = false;
  accessSnapshot.value = {
    securityRole: baseSecurityRoles.find((role) => role === employee.securityRole) ?? null,
    specialistAssignments: canonicalSpecialistAssignments(employee.specialistAssignments ?? []),
  };
  selectedRole.value = accessSnapshot.value.securityRole;
  assignments.value = canonicalSpecialistAssignments(accessSnapshot.value.specialistAssignments);
  assignmentUnits.value = [];
  assignmentUnitsLoaded.value = false;
  optionsLoading.value = false;
  scopeLoading.value = false;
  scopeReview.value = null;
  scopeGrants.value = [];
  scopeError.value = "";
  scopeUnitId.value = null;
  specialistError.value = "";
  savedMessage.value = "";
  saveError.value = "";
  pendingChange.value = null;
  showEditor.value = true;
  void loadDisciplineLeads();
  void loadMobilityAppointment();
  retryScopes();
}
function reviewAccessChange() {
  const employee = editingEmployee.value;
  const expected = accessSnapshot.value;
  if (
    !employee ||
    !expected ||
    !canChangeRole(employee) ||
    editorSession !== sessionRevision.value ||
    !accessChanged.value ||
    reviewBlocker.value ||
    isSaving.value
  )
    return;
  let disciplineLead: DisciplineLeadUpdate | undefined;
  const disciplineSummary: string[] = [];
  if (disciplineOptions.value && (disciplineChanged.value || clearingAccess.value)) {
    const selected = clearingAccess.value ? [] : [...selectedDisciplines.value];
    const viewed = disciplineOptions.value.filter(
      (row) => row.leadEmployeeId === employee.id || selected.includes(row.disciplineId)
    );
    disciplineLead = {
      expected: viewed.map(({ disciplineId, leadEmployeeId }) => ({
        disciplineId,
        leadEmployeeId,
      })),
      selected,
    };
    for (const row of viewed) {
      if (!selected.includes(row.disciplineId))
        disciplineSummary.push(
          `Release ${row.name} from ${employee.firstName} ${employee.lastName}’s Discipline Lead appointments.`
        );
      else if (row.leadEmployeeId !== employee.id) {
        disciplineSummary.push(
          row.leadEmployeeId === null
            ? `Appoint ${employee.firstName} ${employee.lastName} as lead for ${row.name}.`
            : `Transfer ${row.name} from ${row.leadName} to ${employee.firstName} ${employee.lastName}.`
        );
      }
    }
  }
  const name = `${employee.firstName} ${employee.lastName}`;
  if (restoringAccess.value) {
    if (!disciplineOptions.value) {
      disciplineSummary.push(
        "Current Discipline Lead appointments could not be reviewed. Restoring app access may reactivate them when the account is active."
      );
    } else {
      const retained = ownedDisciplines.value.filter((row) =>
        selectedDisciplines.value.includes(row.disciplineId)
      );
      if (retained.length) {
        disciplineSummary.push(
          `Restoring app access will reactivate ${name}'s Discipline Lead access for ${retained.map((row) => row.name).join(", ")} when their account is active.`
        );
      }
    }
  }
  const departmentScopes =
    (scopeChanged.value || appRoleChanging.value) && scopeReview.value !== null
      ? {
          review: scopeReview.value.descriptor,
          expected: canonicalScopes(scopeReview.value.expected),
          selected: canonicalScopes(scopeGrants.value),
        }
      : undefined;
  const grantLabel = (grant: OrgScopeGrantInput) =>
    `${unitPath(grant.orgUnitId)} (${grant.includeDescendants ? "including descendants" : "this department only"})`;
  const removedGrants =
    departmentScopes?.expected.filter(
      (grant) =>
        !departmentScopes.selected.some(
          (selected) =>
            selected.orgUnitId === grant.orgUnitId &&
            selected.includeDescendants === grant.includeDescendants
        )
    ) ?? [];
  const departmentSummary = departmentScopes
    ? `${scopeChanged.value ? `Set ${name}'s explicit department grants to ` : `Retain ${name}'s explicit department grants: `}${
        departmentScopes.selected.length
          ? departmentScopes.selected.map(grantLabel).join(", ")
          : "no explicit department grants"
      }.`
    : scopeReview.value === null
      ? "Department scopes could not be reviewed and will be left untouched."
      : "Existing department grants will be kept.";
  const scopeEffect =
    selectedRole.value !== expected.securityRole
      ? selectedRole.value === null
        ? "Any stored department grants are inactive without app access."
        : "Stored department grants apply only to actions allowed by the resulting base role or compatible legacy assignments."
      : "";
  const after = selectedRole.value;
  const nextAssignments = after ? canonicalSpecialistAssignments(assignments.value) : [];
  const mobilityCoordinator =
    mobilityExpected.value !== null &&
    (clearingAccess.value || restoringAccess.value || mobilityChanged.value)
      ? {
          expected: [...mobilityExpected.value],
          selected: clearingAccess.value ? [] : [...selectedMobilityDepartments.value],
        }
      : undefined;
  const baseSummary =
    after === expected.securityRole
      ? `Apply these access changes for ${name}?`
      : `Change ${name}'s base role from ${roleLabel(expected.securityRole)} to ${roleLabel(after)}?`;
  pendingChange.value = {
    id: employee.id,
    name,
    expected,
    after,
    assignments: nextAssignments,
    departmentScopes,
    disciplineLead,
    mobilityCoordinator,
    prompt: baseSummary,
    items: [
      ...specialistChanges(expected.specialistAssignments, nextAssignments),
      ...disciplineSummary,
      ...mobilityChanges(name, mobilityExpected.value, mobilityCoordinator),
      ...(removedGrants.length
        ? [`Remove explicit department grants for ${removedGrants.map(grantLabel).join(", ")}.`]
        : []),
      departmentSummary,
      scopeEffect,
    ].filter(Boolean),
  };
  saveError.value = "";
  showConfirm.value = true;
}
async function saveAccess() {
  const change = pendingChange.value;
  if (
    !change ||
    !showConfirm.value ||
    isSaving.value ||
    accessConflict.value ||
    editorSession !== sessionRevision.value
  )
    return;
  if (!can("manage:security") || change.id === employeeId.value) {
    saveError.value = "Security administration is required to change another employee's access.";
    return;
  }
  const generation = editorGeneration;
  isSaving.value = true;
  saveError.value = "";
  try {
    const response = await fetch(`/api/employees/${change.id}/security-role`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        securityRole: change.after,
        specialistAssignments: change.assignments,
        expected: change.expected,
        disciplineLead: change.disciplineLead,
        mobilityCoordinator: change.mobilityCoordinator,
        departmentScopes: change.departmentScopes,
      } satisfies SecurityRoleInput),
    });
    if (!scopeReadCurrent(generation)) return;
    if (!response.ok) {
      accessConflict.value = response.status === 409;
      const failure = await response.json();
      if (!scopeReadCurrent(generation)) return;
      if (failure.code === "org_scope_review_identity_conflict") {
        discardScopeReviewForIdentityChange(failure.error ?? "The signed-in session changed.");
        return;
      }
      throw new Error(failure.error ?? "Unable to update security role.");
    }
    const updated = (await response.json()) as Pick<
      Employee,
      "id" | "securityRole" | "specialistAssignments"
    >;
    if (!scopeReadCurrent(generation)) return;
    const employee = employees.value.find((person) => person.id === updated.id);
    if (employee) {
      employee.securityRole = updated.securityRole;
      employee.specialistAssignments = updated.specialistAssignments;
    }
    showConfirm.value = false;
    showEditor.value = false;
    savedMessage.value =
      change.departmentScopes && change.expected.securityRole === change.after
        ? `Employee access updated for ${change.name}.`
        : `Security role updated for ${change.name}.`;
    await loadEmployees();
  } catch (cause) {
    if (scopeReadCurrent(generation))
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
watch([sessionRevision, employeeId], () => {
  ++editorGeneration;
  showConfirm.value = false;
  showEditor.value = false;
  pendingChange.value = null;
  scopeReview.value = null;
  scopeGrants.value = [];
  assignmentUnits.value = [];
  assignmentUnitsLoaded.value = false;
  disciplineOptions.value = null;
  mobilityExpected.value = null;
});
onMounted(async () => {
  await getMe();
  if (can("manage:security")) {
    tab.value = "employees";
    await loadEmployees();
  }
});

const roles = [...baseSecurityRoles];

const roleLabels: Record<SecurityRole, string> = {
  user: "User",
  induction: "Induction coordinator",
  graduate: "Graduate coordinator",
  recruiter: "Recruiter",
  manager: "Manager",
  admin: "Admin",
};

const specialistLabels: Record<SpecialistRole, string> = {
  recruiter: "Recruiter",
  graduate: "Graduate Coordinator",
  induction: "Induction Coordinator",
};
const matrixColumns = [
  ...baseSecurityRoles.map((id) => ({ id, label: roleLabels[id] })),
  ...specialistRoles.map((id) => ({ id, label: specialistLabels[id] })),
  { id: "discipline", label: "Discipline Lead" } as const,
  { id: "mobility", label: "Mobility Coordinator" } as const,
];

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
  "manage:offer-outcomes",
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
  "import:historical-assessments": "Import historical competency assessments",
  "export:data": "Export a sensitive full-data backup",
  "view:org": "View the company-wide basic Org directory",
  "view:capability": "Access the capability workspace",
  "view:reports": "View pipeline reports",
  "manage:rar": "Manage recruitment requests",
  "manage:applicants": "Manage applicants and applications",
  "manage:interviews": "Schedule and edit interviews",
  "manage:induction": "Manage inductions within scope",
  "manage:graduates": "Manage graduate programmes within scope",
  "manage:people": "Manage employees",
  "manage:question-bank": "Manage the question bank",
  "manage:review-decisions": "Review interview decisions",
  "delete:people": "Delete employee records",
  "delete:questions": "Delete interview questions",
  "view:settings": "View application settings",
  "manage:settings": "Edit application settings",
  "manage:offer-outcomes": "Record candidate offer outcomes",
  "manage:security": "Assign security roles",
};

type MatrixColumn = (typeof matrixColumns)[number]["id"];
const departmentGrantHelp: Record<MatrixColumn, string> = {
  user: "Can view employee names, roles and recognised qualifications in the granted department, plus Team insights for its teams.",
  manager:
    "Can manage eligible employees, teams, recruitment requests, question-bank items, hiring reviews, inductions and graduate programmes in the granted department.",
  admin:
    "Already has access to ordinary records in all departments. A grant adds no access to this role.",
  recruiter:
    "With “Retain previous access”, the grant covers recruitment requests in the department and their applications and interviews.",
  graduate:
    "Graduate access follows the assignment’s own scope and each programme’s department at intake.",
  induction:
    "With “Retain previous access”, the coordinator can manage inductions whose planned department is covered by the grant.",
  discipline:
    "Frameworks, review decisions and awards follow the appointed disciplines. Department grants do not expand that authority.",
  mobility:
    "Inbox access requires the submitting employee’s current department to match one selected on the appointment. Select child departments there individually.",
};
type MatrixRight = { id: string; label: string; note?: string; grants: MatrixColumn[] };

const matrixRights: MatrixRight[] = [
  ...permissions.map((permission): MatrixRight => {
    const grants: MatrixColumn[] = baseSecurityRoles.filter((role) =>
      hasPermission(role, permission)
    );
    const specialist = specialistForPermission(permission);
    if (specialist) grants.push(specialist);
    const isHistoricalImport = permission === "import:historical-assessments";
    if (isHistoricalImport) grants.push("discipline");
    return {
      id: permission,
      label: permissionLabels[permission],
      note: isHistoricalImport
        ? "For Discipline Leads, appointed disciplines only. Preview, validation and award rules apply."
        : undefined,
      grants,
    };
  }),
  {
    id: "discipline-frameworks",
    label: "Maintain discipline expectations, criteria and competency frameworks",
    note: "Draft, publish or retire frameworks under the lifecycle rules.",
    grants: ["discipline"],
  },
  {
    id: "discipline-review-decisions",
    label: "Make discipline lead decisions on competency reviews",
    note: "Available only when bound as approver and the workflow permits.",
    grants: ["discipline"],
  },
  {
    id: "discipline-awards",
    label: "Grant or revoke competency awards in the appointed discipline",
    note: "Grant through an eligible review decision; revoke under the award workflow.",
    grants: ["discipline"],
  },
  {
    id: "mobility-inbox-read",
    label: "Read private Mobility inbox interests",
    note: "The employee’s current department must match an appointed department. Admin alone, other specialist or department grants, and access to your own interests do not grant inbox access.",
    grants: ["mobility"],
  },
  {
    id: "mobility-inbox-actions",
    label: "Acknowledge or close private Mobility inbox interests",
    note: "The employee’s current department must match an appointed department. Participant and workflow restrictions still apply.",
    grants: ["mobility"],
  },
];
</script>

<style scoped>
.role-intro {
  max-width: 52rem;
}

.role-cell {
  vertical-align: middle;
  min-width: 5.5rem;
}

.permission-label {
  min-width: 15rem;
}

.permission-scroll:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: -2px;
}

.access-editor-header,
.access-editor-footer {
  flex: 0 0 auto;
}

.access-editor-identity,
.access-editor-form {
  min-width: 0;
  overflow-wrap: anywhere;
}

.access-editor-card .access-editor-body {
  display: grid;
  grid-template-columns: 258px minmax(0, 1fr);
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.access-editor-nav,
.access-editor-pane {
  overflow-y: auto;
  overscroll-behavior: contain;
}

.access-editor-nav {
  --v-list-prepend-gap: 8px;
}

.access-editor-nav :deep(.v-list-item-title) {
  white-space: normal;
}

.access-editor-form {
  display: flex;
  min-height: 0;
}

.access-editor-pane {
  width: 100%;
  min-height: min(22rem, 48vh);
}

.access-edit-dot {
  display: inline-block;
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  background: currentColor;
  border-radius: 50%;
}

.access-editor-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.access-review-blocker {
  flex-basis: 100%;
}

@media (max-width: 839.98px) {
  .access-editor-card .access-editor-body {
    grid-template-columns: minmax(0, 1fr);
  }

  .access-editor-pane {
    min-height: 0;
  }
}
</style>
