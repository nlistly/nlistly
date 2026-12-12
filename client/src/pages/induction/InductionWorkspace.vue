<template>
  <PageHeader
    title="Induction management"
    subtitle="Plan starter inductions and manage cohort membership." />
  <v-alert
    v-if="error && !selected && !cohortEditor && !assignment && !manual"
    type="error"
    variant="tonal"
    class="mb-4">
    {{ error }}
  </v-alert>
  <v-alert v-else-if="!allowed" type="warning">Induction management is unavailable.</v-alert>

  <template v-if="allowed">
    <v-tabs v-model="tab" class="mb-4">
      <v-tab value="starters">New Starters</v-tab>
      <v-tab value="cohorts">Induction Cohorts</v-tab>
    </v-tabs>

    <v-window v-model="tab">
      <v-window-item value="starters">
        <v-card>
          <v-card-text>
            <v-row density="compact">
              <v-col cols="12" md="3">
                <v-text-field v-model="query" label="Search starters" maxlength="100" clearable />
              </v-col>
              <v-col cols="12" md="2">
                <v-select
                  v-model="lifecycle"
                  label="Status"
                  :items="['open', 'completed', 'cancelled']"
                  clearable />
              </v-col>
              <v-col cols="12" md="2">
                <v-select v-model="phase" label="Phase" :items="phases" clearable />
              </v-col>
              <v-col cols="12" md="2">
                <v-select
                  v-model="source"
                  label="Source"
                  :items="['manual', 'recruitment']"
                  clearable />
              </v-col>
              <v-col cols="12" md="3">
                <v-select
                  v-model="cohortFilter"
                  label="Cohort"
                  :items="cohortFilterItems"
                  :loading="filterLoading"
                  @update:menu="
                    (open) => {
                      if (open) loadFilterCohorts();
                    }
                  " />
              </v-col>
            </v-row>
            <InductionStarterTable :result="starters" :loading="loading" v-model:page="page">
              <template #unassigned="{ starter }">
                <v-btn
                  v-if="starter.lifecycle === 'open'"
                  variant="text"
                  :disabled="loading"
                  @click="openAssignment(starter)">
                  Add to Cohort
                </v-btn>
              </template>
            </InductionStarterTable>
          </v-card-text>
        </v-card>
      </v-window-item>

      <v-window-item value="cohorts">
        <v-card>
          <template #title>Cohorts</template>
          <template v-if="canManageCohorts" #append>
            <v-btn color="primary" :disabled="cohortLaunchBlocked" @click="openCohort($event)">
              Add cohort
            </v-btn>
          </template>
          <v-card-text>
            <v-row density="compact">
              <v-col cols="12" sm="4" md="4" lg="6">
                <v-text-field v-model="cohortSearch" label="Search" maxlength="100" clearable />
              </v-col>
              <v-col cols="12" sm="4" md="4" lg="3">
                <v-select
                  v-model="cohortDate"
                  label="Date"
                  :items="[
                    { title: 'Scheduled', value: 'scheduled' },
                    { title: 'Not set', value: 'unset' },
                  ]"
                  clearable />
              </v-col>
              <v-col cols="12" sm="4" md="4" lg="3">
                <v-select
                  v-model="cohortMembers"
                  label="Members"
                  :items="[
                    { title: 'Has members', value: 'present' },
                    { title: 'No members', value: 'empty' },
                  ]"
                  clearable />
              </v-col>
            </v-row>
          </v-card-text>
          <v-data-table-server
            v-model:page="cohortPage"
            v-model:sort-by="cohortSort"
            :item-value="cohortKey"
            :expanded="selected ? [cohortKey(selected)] : []"
            expand-on-click
            expand-strategy="single"
            mobile-breakpoint="sm"
            must-sort
            :items-per-page="20"
            :headers="cohortHeaders"
            :items="cohorts.items"
            :row-props="{ class: 'subtable-parent-row' }"
            @update:expanded="setExpandedCohort"
            :items-length="cohorts.total"
            :loading="loading"
            :items-per-page-options="[20]"
            no-data-text="No cohorts found"
            hover>
            <template #[`item.name`]="{ item }">
              <TableRowExpandButton
                :id="`cohort-toggle-${item.id}`"
                :label="item.name"
                :expanded="selectedId === item.id"
                :controls="`cohort-members-${item.id}`" />
            </template>
            <template #[`item.plannedInductionStartDate`]="{ item }">
              {{ item.plannedInductionStartDate ?? "Not set" }}
            </template>
            <template #expanded-row="{ item, columns }">
              <tr>
                <td :colspan="columns.length" class="pa-0">
                  <section
                    :id="`cohort-members-${item.id}`"
                    :aria-label="`Members of ${item.name}`"
                    class="cohort-members pa-3 pa-sm-5">
                    <div class="d-flex align-center flex-wrap ga-2 mb-3">
                      <h3 class="text-title-medium me-auto">Members</h3>
                      <v-btn
                        variant="tonal"
                        color="secondary"
                        :disabled="!!cohortEditor || !!manual || busy"
                        @click="openManual($event, item)">
                        Add employee
                      </v-btn>
                      <v-btn
                        v-if="canManageCohorts"
                        variant="text"
                        :disabled="cohortLaunchBlocked"
                        @click="openCohort($event, item)">
                        Edit cohort
                      </v-btn>
                    </div>
                    <v-alert
                      v-if="error && !cohortEditor && !manual"
                      type="error"
                      variant="tonal"
                      class="mb-3">
                      {{ error }}
                    </v-alert>
                    <InductionStarterTable
                      v-model:page="memberPage"
                      :result="members"
                      :loading="memberLoading"
                      cohort-members
                      mobile-breakpoint="md"
                      no-data-text="No members in this cohort within your scope."
                      :hide-default-footer="members.total <= 20"
                      density="compact" />
                  </section>
                </td>
              </tr>
            </template>
          </v-data-table-server>
        </v-card>
      </v-window-item>
    </v-window>

    <v-dialog
      :model-value="!!assignment"
      :persistent="busy"
      max-width="560"
      @update:model-value="
        (open) => {
          if (!open && !busy) assignment = null;
        }
      ">
      <v-card v-if="assignment" :title="`Add ${assignment.starterName} to a cohort`">
        <v-card-text>
          <v-alert v-if="error" type="error">{{ error }}</v-alert>
          <v-radio-group v-model="assignmentId" label="Cohort" :disabled="busy || choicesLoading">
            <v-radio
              v-for="option in choices.items"
              :key="option.id"
              :value="option.id"
              :label="option.name" />
          </v-radio-group>
          <v-progress-linear v-if="choicesLoading" indeterminate />
          <p v-else-if="!choices.items.length && !error">No cohorts available.</p>
          <v-btn v-if="error && !choices.items.length" variant="text" @click="loadChoices">
            Retry loading cohorts
          </v-btn>
          <v-btn
            v-if="choices.items.length < choices.total"
            :disabled="choicesLoading || busy"
            variant="text"
            @click="loadChoices">
            Load more cohorts
          </v-btn>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn :disabled="busy" @click="assignment = null">Cancel</v-btn>
          <v-btn
            color="primary"
            :loading="busy"
            :disabled="!assignmentId || choicesLoading || busy"
            @click="assignCohort">
            Add to Cohort
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog
      :model-value="!!manual"
      :persistent="busy"
      max-width="640"
      @update:model-value="
        (open) => {
          if (!open && !busy) manual = null;
        }
      ">
      <v-card v-if="manual">
        <v-card-title class="text-wrap">Add employee to {{ manual.name }}</v-card-title>
        <v-card-text>
          <v-alert v-if="error" type="error" variant="tonal" class="mb-4">{{ error }}</v-alert>
          <p class="mb-3">
            Enrol an existing active employee without creating a recruitment record or changing
            their employment details.
          </p>
          <v-autocomplete
            v-model="employee"
            v-model:search="employeeSearch"
            :items="employeeOptions"
            item-value="id"
            :item-title="(item) => `${item.name} · ${item.orgUnit.name}`"
            return-object
            no-filter
            :loading="employeeLoading"
            label="Employee"
            clearable
            :disabled="busy" />
          <v-text-field
            v-model="employment"
            type="date"
            label="Employment start date (optional)"
            :disabled="busy" />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn :disabled="busy" @click="manual = null">Cancel</v-btn>
          <v-btn color="primary" :loading="busy" :disabled="!employee || busy" @click="enrol">
            Enrol employee
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog
      v-if="cohortEditor"
      :model-value="!confirmingCohort"
      :persistent="busy"
      max-width="640"
      @update:model-value="
        (open) => {
          if (!open && !confirmingCohort) closeCohortEditor();
        }
      ">
      <v-card>
        <v-card-title>{{ cohortTitle }}</v-card-title>
        <v-card-text>
          <v-alert v-if="error" type="error" variant="tonal" class="mb-4">{{ error }}</v-alert>
          <v-text-field v-model="cohortEditor.name" label="Cohort name" :disabled="busy" />
          <v-text-field
            v-model="cohortEditor.plannedInductionStartDate"
            label="Induction start date"
            type="date"
            :disabled="busy" />
        </v-card-text>
        <v-card-actions>
          <v-btn
            v-if="cohortEditor.original?.scopedMemberCount === 0"
            color="error"
            :disabled="cohortMutationBlocked"
            @click="reviewDelete">
            Delete cohort
          </v-btn>
          <v-spacer />
          <v-btn :disabled="busy" @click="closeCohortEditor">Cancel</v-btn>
          <v-btn color="primary" :disabled="cohortSaveBlocked" @click="reviewCohort">
            Review save
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <ConfirmDialog
      :model-value="!!confirmingCohort"
      :title="confirmingCohort === 'delete' ? 'Delete cohort' : cohortTitle"
      :message="
        confirmingCohort === 'delete'
          ? `Permanently delete ${cohortEditor?.original?.name}?`
          : cohortEditor?.original
            ? 'Save changes to this cohort?'
            : 'Are you sure you want to create this cohort?'
      "
      :confirm-label="confirmingCohort === 'delete' ? 'Delete' : 'Confirm'"
      :confirm-color="confirmingCohort === 'delete' ? 'error' : 'primary'"
      :loading="busy"
      :disabled="confirmingCohort === 'delete' ? cohortMutationBlocked : cohortSaveBlocked"
      :error="error"
      @update:model-value="
        (open) => {
          if (!open && !busy) confirmingCohort = null;
        }
      "
      @confirm="confirmingCohort === 'delete' ? deleteCohort() : saveCohort()" />
  </template>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  INDUCTION_PHASES,
  inductionPhaseLabels,
  type InductionAdminCohort,
  type InductionAdminCohortInput,
  type InductionCohort,
  type InductionDetail,
  type InductionManualEmployeeOption,
  type InductionPage,
  type InductionSummary,
} from "@nlistly/shared";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import TableRowExpandButton from "@/components/common/TableRowExpandButton.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import InductionStarterTable from "@/components/induction/InductionStarterTable.vue";
import { inductionQuery, useInductionSession } from "./useInductionSession";

const api = "/api/induction";
const adminCohorts = "/api/admin/induction/cohorts";
const session = useCurrentUser();

const tab = ref("starters");
const empty = () => ({ items: [], total: 0 });
const starters = ref<InductionPage<InductionSummary>>(empty());
const cohortFilter = ref<number | "all" | "none">("all");
const filterCohorts = ref<InductionCohort[]>([]);
const filterLoading = ref(false);
const cohortFilterItems = computed(() => [
  { title: "All cohorts", value: "all" },
  { title: "None", value: "none" },
  ...filterCohorts.value.map(({ id, name }) => ({ title: name, value: id })),
]);
let filterGeneration = 0;
async function loadFilterCohorts() {
  if (!allowed.value || filterLoading.value) return;
  const generation = ++filterGeneration;
  const current = () => generation === filterGeneration;
  filterLoading.value = true;
  const items: InductionCohort[] = [];
  let more = true;
  while (current() && more) {
    more = false;
    await run<InductionPage<InductionCohort>>(
      inductionQuery(`${api}/cohorts`, { offset: items.length, limit: 100 }),
      (result) => {
        items.push(...result.items);
        more = result.items.length > 0 && items.length < result.total;
        if (!more) filterCohorts.value = items;
      },
      { current }
    );
  }
  if (current()) filterLoading.value = false;
}
const cohorts = ref<InductionPage<InductionCohort>>(empty());
const members = ref<InductionPage<InductionSummary>>(empty());
const page = ref(1),
  cohortPage = ref(1),
  memberPage = ref(1);
const loading = ref(false),
  memberLoading = ref(false),
  employeeLoading = ref(false);
const query = ref<string | null>(null),
  lifecycle = ref<string | null>(null),
  phase = ref<string | null>(null),
  source = ref<string | null>(null);
const selected = ref<InductionCohort | null>(null),
  manual = ref<InductionCohort | null>(null);
const cohortEditor = ref<(InductionAdminCohortInput & { original?: InductionCohort }) | null>(null);
const confirmingCohort = ref<"save" | "delete" | null>(null);
const loadedCohortList = ref<string | null>(null);
const selectedId = computed(() => selected.value?.id);
const assignment = ref<InductionSummary | null>(null);
const assignmentId = ref<number | null>(null);
const choices = ref<InductionPage<InductionCohort>>(empty());
const choicesLoading = ref(false);
let pickerGeneration = 0;
const cohortTitle = computed(() => (cohortEditor.value?.original ? "Edit cohort" : "Add cohort"));
const employee = ref<InductionManualEmployeeOption | null>(null),
  employeeSearch = ref("");
const employeeOptions = ref<InductionManualEmployeeOption[]>([]);
const employment = ref("");
const phases = INDUCTION_PHASES.map((value) => ({ title: inductionPhaseLabels[value], value }));
function cohortKey(cohort: InductionCohort) {
  return String(cohort.id);
}
function setExpandedCohort(ids: string[]) {
  if (cohortEditor.value || manual.value) return;
  error.value = "";
  selected.value = cohorts.value.items.find((item) => cohortKey(item) === ids[0]) ?? null;
}
const cohortHeaders = [
  { title: "Cohort", key: "name" },
  { title: "Induction start date", key: "plannedInductionStartDate" },
  { title: "Scoped members", key: "scopedMemberCount" },
];
const cohortSearch = ref<string | null>(null),
  cohortDate = ref<string | null>(null),
  cohortMembers = ref<string | null>(null);
const defaultSort = () => [{ key: "name", order: "asc" as const }];
const cohortSort = ref<{ key: string; order?: boolean | "asc" | "desc" }[]>(defaultSort());
const { contextKey, allowed, busy, error, run } = useInductionSession(
  "manage:induction",
  () => "list",
  () => {
    starters.value = empty();
    ++filterGeneration;
    filterLoading.value = false;
    filterCohorts.value = [];
    cohorts.value = empty();
    members.value = empty();
    selected.value = null;
    assignment.value = null;
    ++pickerGeneration;
    manual.value = null;
    cohortEditor.value = null;
    confirmingCohort.value = null;
    loadedCohortList.value = null;
    employee.value = null;
    employeeOptions.value = [];
    employeeSearch.value = "";
    employment.value = "";
    loading.value = false;
    memberLoading.value = false;
    employeeLoading.value = false;
  }
);
// A save with an unreadable acknowledgement invalidates the data. Only a real context
// change resets navigation.
watch(
  contextKey,
  () => {
    query.value = null;
    lifecycle.value = null;
    phase.value = null;
    source.value = null;
    cohortFilter.value = "all";
    cohortSearch.value = cohortDate.value = cohortMembers.value = null;
    cohortSort.value = defaultSort();
    page.value = 1;
    cohortPage.value = 1;
    memberPage.value = 1;
    tab.value = "starters";
  },
  { flush: "sync" }
);
const refresh = ref(0);
const pickerRefresh = ref(0);
const canManageCohorts = computed(
  () => allowed.value && session.role.value === "admin" && session.can("manage:settings")
);
const cohortUrl = computed(() => {
  const sort = cohortSort.value[0];
  const customSort = sort && (sort.key !== "name" || sort.order === "desc");
  return inductionQuery(`${api}/cohorts`, {
    offset: (cohortPage.value - 1) * 20,
    limit: 20,
    q: cohortSearch.value?.trim(),
    date: cohortDate.value ?? undefined,
    members: cohortMembers.value ?? undefined,
    sort: customSort ? sort.key : undefined,
    order: customSort ? (sort.order === "desc" ? "desc" : "asc") : undefined,
  });
});
watch(
  [cohortSearch, cohortDate, cohortMembers, cohortSort],
  () => {
    cohortPage.value = 1;
  },
  { flush: "sync" }
);
const cohortListKey = computed(() => `${cohortUrl.value}:${refresh.value}`);
const cohortMutationBlocked = computed(
  () =>
    !canManageCohorts.value ||
    tab.value !== "cohorts" ||
    loading.value ||
    loadedCohortList.value !== cohortListKey.value ||
    busy.value ||
    !!manual.value
);
const cohortLaunchBlocked = computed(() => cohortMutationBlocked.value || !!cohortEditor.value);
const cohortSaveBlocked = computed(
  () => cohortMutationBlocked.value || !cohortEditor.value?.name.trim()
);
function reload() {
  ++refresh.value;
}
watch(
  [query, lifecycle, phase, source, cohortFilter],
  () => {
    page.value = 1;
  },
  { flush: "sync" }
);
watch(
  selectedId,
  () => {
    memberPage.value = 1;
    members.value = empty();
    memberLoading.value = false;
  },
  { flush: "sync" }
);
watch(
  [
    contextKey,
    allowed,
    tab,
    page,
    cohortUrl,
    query,
    lifecycle,
    phase,
    source,
    cohortFilter,
    refresh,
  ],
  async (_, _old, cleanup) => {
    if (!allowed.value) return;
    let active = true;
    cleanup(() => {
      active = false;
    });
    loading.value = true;
    const current = () => active;
    if (tab.value === "starters") {
      selected.value = null;
      await run<InductionPage<InductionSummary>>(
        inductionQuery(api, {
          q: query.value ?? undefined,
          lifecycle: lifecycle.value ?? undefined,
          phase: phase.value ?? undefined,
          source: source.value ?? undefined,
          cohortId: cohortFilter.value === "all" ? undefined : cohortFilter.value,
          offset: (page.value - 1) * 20,
          limit: 20,
        }),
        (result) => {
          starters.value = result;
        },
        { current }
      );
    } else {
      const listKey = cohortListKey.value;
      await run<InductionPage<InductionCohort>>(
        cohortUrl.value,
        (result) => {
          cohorts.value = result;
          loadedCohortList.value = listKey;
          const updatedSelection = result.items.find((item) => item.id === selectedId.value);
          selected.value = updatedSelection ?? null;
        },
        { current }
      );
    }
    if (active) loading.value = false;
  },
  { immediate: true }
);
watch([allowed, selectedId, memberPage, refresh], async (_, _old, cleanup) => {
  if (!allowed.value || !selectedId.value) return;
  let active = true;
  cleanup(() => {
    active = false;
  });
  memberLoading.value = true;
  await run<InductionPage<InductionSummary>>(
    inductionQuery(`${api}/cohorts/${selectedId.value}/members`, {
      offset: (memberPage.value - 1) * 20,
      limit: 20,
    }),
    (result) => {
      members.value = result;
    },
    { current: () => active, quiet: true }
  );
  if (active) memberLoading.value = false;
});
watch([allowed, manual, employeeSearch, pickerRefresh], async (_, _old, cleanup) => {
  if (!allowed.value || !manual.value) return;
  let active = true;
  cleanup(() => {
    active = false;
  });
  employeeOptions.value = employee.value ? [employee.value] : [];
  employeeLoading.value = true;
  await run<InductionPage<InductionManualEmployeeOption>>(
    inductionQuery(`${api}/manual/employee-options`, {
      q: employeeSearch.value?.slice(0, 100) ?? "",
      offset: 0,
      limit: 30,
    }),
    (result) => {
      employeeOptions.value =
        employee.value && !result.items.some((item) => item.id === employee.value?.id)
          ? [employee.value, ...result.items]
          : result.items;
    },
    { current: () => active, quiet: true }
  );
  if (active) employeeLoading.value = false;
});
function openAssignment(starter: InductionSummary) {
  if (
    !allowed.value ||
    busy.value ||
    loading.value ||
    assignment.value ||
    starter.cohort ||
    starter.lifecycle !== "open"
  )
    return;
  ++pickerGeneration;
  assignment.value = starter;
  assignmentId.value = null;
  choices.value = empty();
  choicesLoading.value = false;
  void loadChoices();
}
async function loadChoices() {
  if (!assignment.value || choicesLoading.value) return;
  const generation = pickerGeneration;
  const current = () => !!assignment.value && generation === pickerGeneration;
  choicesLoading.value = true;
  await run<InductionPage<InductionCohort>>(
    inductionQuery(`${api}/cohorts`, { offset: choices.value.items.length, limit: 20 }),
    (result) => {
      choices.value = { items: [...choices.value.items, ...result.items], total: result.total };
    },
    { current }
  );
  if (current()) choicesLoading.value = false;
}
function assignCohort() {
  const starter = assignment.value;
  if (!starter || !assignmentId.value || choicesLoading.value || busy.value) return;
  void run<InductionDetail>(
    `${api}/${starter.id}/cohort`,
    () => {
      assignment.value = null;
      reload();
    },
    { method: "PUT", body: { cohortId: assignmentId.value, expectedRevision: starter.revision } }
  );
}
let cohortActionTrigger: HTMLElement | null = null;
watch(
  () => !!cohortEditor.value || !!manual.value,
  (open) => {
    if (open) return;
    // A saved cohort is still expanded while its actions wait for the refreshed list.
    const target =
      cohortActionTrigger?.isConnected && !cohortActionTrigger.matches(":disabled")
        ? cohortActionTrigger
        : document.getElementById(`cohort-toggle-${selectedId.value}`);
    target?.focus({ preventScroll: true });
    cohortActionTrigger = null;
  },
  { flush: "post" }
);
function openCohort(event: MouseEvent, row?: InductionCohort) {
  if (cohortLaunchBlocked.value) return;
  const original =
    row && cohorts.value.items.find((item) => item.id === row.id && item.revision === row.revision);
  if (row && !original) return;
  cohortActionTrigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  error.value = "";
  cohortEditor.value = {
    original,
    name: original?.name ?? "",
    plannedInductionStartDate: original?.plannedInductionStartDate ?? null,
  };
}
function closeCohortEditor() {
  if (busy.value) return;
  cohortEditor.value = null;
  confirmingCohort.value = null;
  error.value = "";
}
function reviewCohort() {
  if (cohortSaveBlocked.value || confirmingCohort.value) return;
  error.value = "";
  confirmingCohort.value = "save";
}
function reviewDelete() {
  if (
    cohortMutationBlocked.value ||
    confirmingCohort.value ||
    cohortEditor.value?.original?.scopedMemberCount !== 0
  )
    return;
  error.value = "";
  confirmingCohort.value = "delete";
}
function deleteCohort() {
  const original = cohortEditor.value?.original;
  if (
    !original ||
    original.scopedMemberCount !== 0 ||
    confirmingCohort.value !== "delete" ||
    cohortMutationBlocked.value
  )
    return;
  void run<{ id: number }>(
    `${adminCohorts}/${original.id}`,
    (deleted) => {
      if (deleted?.id !== original.id) throw new Error("Invalid cohort deletion response");
      confirmingCohort.value = null;
      cohortEditor.value = null;
      if (selected.value?.id === original.id) selected.value = null;
      if (cohortFilter.value === original.id) cohortFilter.value = "all";
      filterCohorts.value = filterCohorts.value.filter((row) => row.id !== original.id);
      if (cohorts.value.items.length === 1 && cohortPage.value > 1) cohortPage.value--;
      reload();
    },
    { method: "DELETE", body: { expectedRevision: original.revision } }
  );
}
function saveCohort() {
  const draft = cohortEditor.value;
  if (!draft || confirmingCohort.value !== "save" || cohortSaveBlocked.value) return;
  const original = draft.original;
  const body = {
    name: draft.name.trim(),
    plannedInductionStartDate: draft.plannedInductionStartDate || null,
    ...(original ? { expectedRevision: original.revision } : {}),
  };
  void run<InductionAdminCohort>(
    original ? `${adminCohorts}/${original.id}` : adminCohorts,
    (saved) => {
      if (
        !saved ||
        !Number.isSafeInteger(saved.id) ||
        (original && saved.id !== original.id) ||
        !Number.isSafeInteger(saved.revision) ||
        typeof saved.name !== "string" ||
        (saved.plannedInductionStartDate !== null &&
          typeof saved.plannedInductionStartDate !== "string")
      )
        throw new Error("Invalid cohort save response");
      if (selected.value && selected.value.id === saved.id) {
        selected.value = {
          ...selected.value,
          name: saved.name,
          plannedInductionStartDate: saved.plannedInductionStartDate,
          revision: saved.revision,
        };
      }
      confirmingCohort.value = null;
      cohortEditor.value = null;
      reload();
    },
    { method: original ? "PATCH" : "POST", body }
  );
}
function openManual(event: MouseEvent, cohort: InductionCohort) {
  if (!allowed.value || busy.value || manual.value || cohortEditor.value) return;
  cohortActionTrigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  error.value = "";
  employee.value = null;
  employeeSearch.value = "";
  employment.value = "";
  manual.value = cohort;
}
function enrol() {
  if (!manual.value || !employee.value || busy.value) return;
  const input = {
    employeeId: employee.value.id,
    cohortId: manual.value.id,
    plannedEmploymentStartDate: employment.value || null,
  };
  void run<InductionDetail>(
    `${api}/manual`,
    () => {
      manual.value = null;
      reload();
    },
    { method: "POST", body: input }
  );
}
</script>

<style scoped>
.cohort-members {
  contain: inline-size;
  border-inline-start: 4px solid rgb(var(--v-theme-primary));
  background: rgb(var(--v-theme-surface));
}
</style>
