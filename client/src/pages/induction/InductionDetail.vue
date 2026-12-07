<template>
  <v-btn to="/induction" variant="tonal" prepend-icon="mdi-arrow-left" class="mb-2">
    Induction management
  </v-btn>
  <PageHeader
    :title="detail?.starterName ?? 'Induction'"
    :subtitle="
      detail ? `${detail.lifecycle} · ${inductionPhaseLabels[detail.activePhase]}` : undefined
    " />

  <v-alert
    v-if="error && !dialog && !confirmation && !phaseActionsOpen"
    type="error"
    variant="tonal"
    class="mb-4">
    {{ error }}
  </v-alert>

  <v-alert v-else-if="!allowed" type="warning">Induction is unavailable.</v-alert>

  <v-progress-linear v-if="loading" indeterminate />

  <template v-if="detail && allowed">
    <v-card class="mb-4">
      <v-card-title>Induction Details</v-card-title>
      <v-card-text>
        <v-row density="compact">
          <v-col cols="12" sm="6">
            <strong>Employment start date:</strong>
            {{ display(detail.dates.plannedEmploymentStartDate) }}
          </v-col>
          <v-col cols="12" sm="6">
            <strong>Induction start date:</strong>
            {{ display(detail.dates.plannedInductionStartDate) }}
          </v-col>
          <v-col cols="12" sm="6">
            <strong>Department:</strong>
            {{ detail.orgUnit.name }}
          </v-col>
          <v-col cols="12" sm="6">
            <strong>Planned team:</strong>
            {{ display(detail.team?.name) }}
          </v-col>
          <v-col cols="12" sm="6">
            <strong>Planned role:</strong>
            {{ display(detail.role?.name) }}
          </v-col>
          <v-col cols="12" sm="6">
            <strong>Discipline:</strong>
            {{ display(detail.discipline?.name) }}
          </v-col>
          <v-col cols="12" sm="6">
            <strong>Cohort:</strong>
            {{ display(detail.cohort?.name) }}
          </v-col>
          <v-col cols="12" sm="6">
            <strong>Source:</strong>
            {{
              detail.source.kind === "manual"
                ? "Manual enrolment"
                : detail.source.rarLink?.trim()
                  ? detail.source.rarLink
                  : "Recruitment"
            }}
          </v-col>
        </v-row>

        <div class="d-flex flex-wrap ga-2 mt-3">
          <template v-if="detail.capabilities.canEditPlanning">
            <v-btn color="primary" variant="flat" :disabled="blocked" @click="openEdit">Edit</v-btn>
            <v-btn color="secondary" variant="flat" :disabled="blocked" @click="openCohort">
              Change cohort
            </v-btn>
          </template>
          <v-btn v-if="recruitmentHref" :to="recruitmentHref" variant="tonal">Open RAR</v-btn>
          <v-btn
            v-if="can('manage:people') && detail.source.kind === 'manual'"
            :to="{ path: '/employees', query: { employeeId: String(detail.source.employeeId) } }"
            variant="tonal">
            Manage employee
          </v-btn>
          <v-btn
            v-if="linkProfileId"
            :disabled="blocked"
            @click="linkEmployee = true"
            variant="flat"
            color="primary">
            Link to employee
          </v-btn>
        </div>
      </v-card-text>
    </v-card>

    <ApplicantEmployeeDialog
      v-if="linkEmployee && linkProfileId"
      :key="linkProfileId"
      :profile-id="linkProfileId"
      @close="linkEmployee = false"
      @saved="
        linkEmployee = false;
        load();
      " />

    <v-fab
      :id="phaseActionsId"
      app
      extended
      location="bottom end"
      color="primary"
      prepend-icon="mdi-clipboard-check-outline"
      text="Manage induction"
      :disabled="actionBlocked"
      @click="openPhaseActions" />

    <v-tabs v-model="selectedTab" show-arrows aria-label="Induction data">
      <v-tab
        v-for="phase in INDUCTION_PHASES"
        :key="phase"
        :id="`${tabsId}-tab-${phase}`"
        :aria-controls="`${tabsId}-panel-${phase}`"
        :value="phase">
        {{ inductionPhaseLabels[phase] }}
      </v-tab>
      <v-tab :id="`${tabsId}-tab-notes`" :aria-controls="`${tabsId}-panel-notes`" value="notes">
        Notes
      </v-tab>
      <v-tab
        :id="`${tabsId}-tab-history`"
        :aria-controls="`${tabsId}-panel-history`"
        value="history">
        History
      </v-tab>
    </v-tabs>

    <v-window v-model="selectedTab" :touch="false" class="mt-4">
      <v-window-item
        v-for="phase in INDUCTION_PHASES"
        :key="phase"
        :id="`${tabsId}-panel-${phase}`"
        :aria-labelledby="`${tabsId}-tab-${phase}`"
        :value="phase"
        role="tabpanel">
        <v-card class="mb-4">
          <v-card-title class="text-wrap">
            {{ inductionPhaseLabels[phase] }} · {{ detail.phaseProgress[phase].pending }} pending
          </v-card-title>
          <v-card-text>
            <p v-if="!groups(phase).length">No assigned items in this phase.</p>
            <section v-for="group in groups(phase)" :key="group.id" class="mb-4">
              <h3 class="text-title-medium mb-2">{{ group.name }}</h3>
              <div
                v-for="task in group.tasks"
                :key="task.id"
                class="d-flex align-center ga-2 py-1 border-b">
                <v-checkbox-btn
                  density="compact"
                  class="flex-grow-0 flex-shrink-0"
                  :aria-label="`Mark ${task.title} done`"
                  :model-value="task.state === 'done'"
                  :indeterminate="task.state === 'not_applicable'"
                  :disabled="blocked || detail.lifecycle !== 'open' || task.superseded"
                  @update:model-value="setTaskChecked(task, $event)" />
                <div class="checklist-copy flex-grow-1">
                  <strong>{{ task.title }}</strong>
                  <span v-if="task.description">{{ ` · ${task.description}` }}</span>
                  <span v-if="task.superseded">{{ " · Superseded" }}</span>
                  <span v-if="task.state === 'not_applicable'">{{ " · Not applicable" }}</span>
                  <span v-if="task.reason">{{ ` · Reason: ${task.reason}` }}</span>
                </div>
                <v-btn
                  v-if="detail.lifecycle === 'open' && !task.superseded"
                  size="small"
                  variant="text"
                  class="flex-shrink-0"
                  :disabled="blocked"
                  :aria-label="
                    task.state === 'not_applicable'
                      ? `Mark ${task.title} pending`
                      : `Mark ${task.title} not applicable`
                  "
                  @click="
                    task.state === 'not_applicable' ? setTask(task, 'pending') : waiveTask(task)
                  ">
                  {{ task.state === "not_applicable" ? "Mark pending" : "Not applicable" }}
                </v-btn>
              </div>
            </section>
          </v-card-text>
        </v-card>
      </v-window-item>

      <v-window-item
        :id="`${tabsId}-panel-notes`"
        :aria-labelledby="`${tabsId}-tab-notes`"
        value="notes"
        role="tabpanel">
        <v-card class="mb-4">
          <v-card-text>
            <p v-if="!detail.notes.length" class="mb-3">No notes yet.</p>
            <v-card
              v-for="note in detail.notes"
              :key="note.id"
              class="mb-2 pa-2"
              variant="outlined">
              <p class="text-body-small my-0">
                {{ note.author.name }} · {{ timestamp(note.createdAt) }}
                <span v-if="note.editedAt">· Edited {{ timestamp(note.editedAt) }}</span>
              </p>
              <p class="text-break" style="white-space: pre-wrap">{{ note.body }}</p>
              <v-btn
                v-if="note.canEdit"
                variant="tonal"
                size="small"
                :disabled="blocked"
                @click="openNote(note)">
                Edit note
              </v-btn>
              <v-btn
                v-if="note.canDelete"
                variant="tonal"
                size="small"
                color="error"
                class="ml-2"
                :disabled="blocked"
                @click="
                  !blocked &&
                  ask({
                    title: 'Delete note',
                    message: 'The note will no longer appear here. The change remains in history.',
                    path: `/notes/${note.id}`,
                    method: 'DELETE',
                    body: { expectedEditedAt: note.editedAt },
                  })
                ">
                Delete note
              </v-btn>
            </v-card>
            <template v-if="detail.capabilities.canAddNote">
              <v-divider color="primary" class="border-opacity-100 my-2" />
              <v-textarea
                v-model="newNote"
                label="New note"
                :maxlength="INDUCTION_NOTE_MAX_LENGTH"
                counter
                auto-grow
                :disabled="blocked" />
              <v-btn
                color="primary"
                :loading="busy && !dialog && !confirmation"
                :disabled="blocked || !newNote.trim()"
                @click="
                  !blocked &&
                  send('/notes', 'POST', { body: newNote.trim() }, () => {
                    newNote = '';
                  })
                ">
                Add note
              </v-btn>
            </template>
          </v-card-text>
        </v-card>
      </v-window-item>

      <v-window-item
        :id="`${tabsId}-panel-history`"
        :aria-labelledby="`${tabsId}-tab-history`"
        value="history"
        role="tabpanel">
        <v-card class="mb-4">
          <v-card-text>
            <p v-if="!detail.history.length">No events recorded.</p>
            <ul v-else class="pl-5">
              <li v-for="entry in detail.history" :key="entry.id" class="mb-2">
                {{ entry.summary }} · {{ entry.actor.name }} · {{ timestamp(entry.createdAt) }}
              </li>
            </ul>
          </v-card-text>
        </v-card>
      </v-window-item>
    </v-window>
  </template>

  <v-dialog
    v-if="detail && allowed"
    :model-value="phaseActionsOpen"
    :activator="`#${phaseActionsId} button`"
    :open-on-click="false"
    :aria-labelledby="phaseActionsTitleId"
    :persistent="busy"
    max-width="640"
    @update:model-value="
      (open) => {
        if (!open) closePhaseActions();
      }
    ">
    <v-card>
      <v-card-title :id="phaseActionsTitleId">Mange induction</v-card-title>
      <v-card-text>
        <v-alert v-if="error" type="error" variant="tonal" class="mb-4">{{ error }}</v-alert>
        <p>Active phase: {{ inductionPhaseLabels[detail.activePhase] }}.</p>
        <ul v-if="detail.lifecycle === 'open' && detail.capabilities.completionBlockers.length">
          <li v-for="blocker in detail.capabilities.completionBlockers" :key="blocker">
            {{ blockers[blocker] }}
          </li>
        </ul>
        <p v-if="detail.lifecycle === 'open' && detail.capabilities.requiresEmptyChecklistReason">
          Checklist is empty.
        </p>
        <div class="d-flex flex-wrap ga-2 mt-3">
          <v-btn
            v-if="detail.capabilities.canMovePhase && previousPhase"
            :disabled="actionBlocked"
            variant="outlined"
            @click="beginPhaseReason('back')">
            Move to {{ inductionPhaseLabels[previousPhase] }}
          </v-btn>
          <v-btn
            v-if="detail.capabilities.canMovePhase && nextPhase"
            :disabled="actionBlocked"
            color="primary"
            @click="advancePhase">
            Advance to {{ inductionPhaseLabels[nextPhase] }}
          </v-btn>
          <v-btn
            v-if="detail.lifecycle === 'open'"
            color="success"
            :disabled="actionBlocked || !detail.capabilities.canComplete"
            @click="complete">
            Complete induction
          </v-btn>
          <v-btn
            v-if="detail.capabilities.canCancel"
            color="error"
            :disabled="actionBlocked"
            @click="beginPhaseReason('cancel')">
            Cancel induction
          </v-btn>
          <v-btn
            v-if="detail.capabilities.canReopen"
            :disabled="actionBlocked"
            variant="outlined"
            @click="openReopen">
            Re-open induction
          </v-btn>
        </div>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn :disabled="busy" @click="closePhaseActions">Close</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <v-dialog
    v-if="detail && dialog"
    :model-value="!confirmation"
    :persistent="busy"
    max-width="640"
    @update:model-value="
      (open) => {
        if (!open && !busy && !confirmation) dialog = null;
      }
    ">
    <v-card>
      <v-card-title class="text-wrap">{{ dialogTitles[dialog.kind] }}</v-card-title>
      <v-card-text>
        <v-alert v-if="error" type="error" variant="tonal" class="mb-4">{{ error }}</v-alert>
        <template v-if="dialog.kind === 'cohort'">
          <v-select
            v-model="cohortId"
            :items="cohortOptions"
            item-title="name"
            item-value="id"
            label="Cohort"
            clearable
            :loading="busy || optionsLoading"
            :disabled="busy" />
          <v-btn
            v-if="moreCohorts"
            :disabled="optionsLoading || busy"
            variant="text"
            @click="loadCohorts">
            Load more cohorts
          </v-btn>
          <v-btn
            v-if="error && !optionsLoading && !cohortOffset"
            variant="text"
            @click="loadCohorts">
            Retry loading cohorts
          </v-btn>
          <v-btn
            v-if="detail.cohort"
            variant="text"
            :disabled="busy || cohortId === null"
            @click="cohortId = null">
            Remove from current cohort
          </v-btn>
          <p v-if="detail.cohort && cohortId === null">This starter will have no cohort.</p>
          <p>Resulting planned induction start date: {{ display(cohortDate) }}</p>
        </template>
        <template v-else-if="dialog.kind === 'edit'">
          <v-text-field
            v-model="employment"
            label="Planned employment start date"
            type="date"
            :disabled="busy" />
          <v-progress-linear v-if="optionsLoading" indeterminate class="mb-3" />
          <v-btn v-if="!placementOptions && !optionsLoading" variant="text" @click="loadPlacement">
            Retry loading placement options
          </v-btn>
          <template v-if="placementOptions">
            <v-select
              v-if="detail.capabilities.canChangeRoleDepartment"
              v-model="orgUnitId"
              :items="placementOptions.orgUnits"
              item-title="name"
              item-value="id"
              label="Planned department"
              :disabled="busy" />
            <v-select
              v-if="detail.capabilities.canChangeRoleDepartment"
              v-model="roleId"
              :items="placementOptions.roles"
              item-title="name"
              item-value="id"
              label="Planned role"
              clearable
              :disabled="busy" />
            <v-select
              v-model="teamId"
              :items="teams"
              item-title="name"
              item-value="id"
              label="Planned team"
              clearable
              :disabled="busy" />
            <p v-if="!validPlacement">
              Choose a team in the planned department, or explicitly clear the team.
            </p>
          </template>
        </template>
        <v-textarea
          v-else-if="dialog.kind === 'note'"
          v-model="text"
          label="Note"
          :maxlength="INDUCTION_NOTE_MAX_LENGTH"
          counter
          auto-grow
          :disabled="busy" />
        <template v-else>
          <p v-if="dialog.kind === 'back'">
            Move back to {{ inductionPhaseLabels[dialog.phase] }}. Existing checklist work is
            retained.
          </p>
          <p v-if="dialog.kind === 'waive'">Mark {{ dialog.task.title }} not applicable.</p>
          <p v-if="dialog.kind === 'reopen'">
            Reopened planned induction date:
            {{ display(dialog.preview.dates.plannedInductionStartDate) }}.
          </p>
          <ul v-if="dialog.kind === 'reopen' && dialog.preview.add.length" class="pl-5 mb-3">
            <li v-for="task in dialog.preview.add" :key="task.templateId">
              Add {{ task.title }} · {{ inductionPhaseLabels[task.phase] }}
            </li>
          </ul>
          <v-textarea
            v-model="text"
            label="Reason (required)"
            :maxlength="INDUCTION_REASON_MAX_LENGTH"
            counter
            auto-grow
            :disabled="busy" />
        </template>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn :disabled="busy" @click="dialog = null">Cancel</v-btn>
        <v-btn
          color="primary"
          :loading="busy"
          :disabled="!dialogValid || busy"
          @click="submitDialog">
          {{ dialog.kind === "edit" ? "Preview changes" : "Continue" }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <ConfirmDialog
    :model-value="!!confirmation"
    :title="confirmation?.title ?? ''"
    :message="confirmation?.message"
    :items="confirmation?.items"
    :error="error"
    :loading="busy"
    @update:model-value="
      (open) => {
        if (!open && !busy) confirmation = null;
      }
    "
    @confirm="confirm" />
</template>

<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import ApplicantEmployeeDialog from "@/components/recruitment/ApplicantEmployeeDialog.vue";
import { useRoute } from "vue-router";
import {
  INDUCTION_NOTE_MAX_LENGTH,
  INDUCTION_REASON_MAX_LENGTH,
  INDUCTION_PHASES,
  inductionPhaseLabels,
  type InductionCohort,
  type InductionCompletionBlocker,
  type InductionDetail,
  type InductionNote,
  type InductionPage,
  type InductionPhase,
  type InductionPlacementOptions,
  type InductionPlacementPreview,
  type InductionReopenPreview,
  type InductionTask,
} from "@nlistly/shared";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import { inductionQuery, useInductionSession } from "./useInductionSession";

const route = useRoute();
const { can } = useCurrentUser();
const id = computed(() =>
  typeof route.params.id === "string" &&
  /^[1-9]\d*$/.test(route.params.id) &&
  Number.isSafeInteger(Number(route.params.id))
    ? route.params.id
    : ""
);
const api = computed(() => `/api/induction/${id.value}`);
const detail = ref<InductionDetail | null>(null);
const selectedTab = ref<InductionPhase | "notes" | "history" | null>(null);
const phaseActionsOpen = ref(false);
const phaseActionsId = useId();
const phaseActionsTitleId = useId();
const tabsId = useId();
const loading = ref(false),
  optionsLoading = ref(false);
const newNote = ref(""),
  text = ref(""),
  employment = ref("");
const cohortId = ref<number | null>(null);
const cohortOptions = ref<InductionCohort[]>([]),
  cohortTotal = ref(0),
  cohortOffset = ref(0);
const orgUnitId = ref(0),
  roleId = ref<number | null>(null),
  teamId = ref<number | null>(null);
const placementOptions = ref<InductionPlacementOptions | null>(null);
type Dialog =
  | { kind: "cohort" | "edit" | "cancel" | "complete" }
  | { kind: "back"; phase: InductionPhase }
  | { kind: "waive"; task: InductionTask }
  | { kind: "reopen"; preview: InductionReopenPreview }
  | { kind: "note"; note: InductionNote };
type Confirmation = {
  title: string;
  path: string;
  method: string;
  body: unknown;
  message?: string;
  items?: string[];
};
const linkEmployee = ref(false);
const dialog = ref<Dialog | null>(null),
  confirmation = ref<Confirmation | null>(null);
const { contextKey, allowed, busy, error, run } = useInductionSession(
  "manage:induction",
  () => id.value,
  () => {
    detail.value = null;
    linkEmployee.value = false;
    selectedTab.value = null;
    phaseActionsOpen.value = false;
    dialog.value = null;
    confirmation.value = null;
    newNote.value = "";
    text.value = "";
    employment.value = "";
    cohortOptions.value = [];
    placementOptions.value = null;
    cohortId.value = null;
    orgUnitId.value = 0;
    roleId.value = null;
    teamId.value = null;
    loading.value = false;
    optionsLoading.value = false;
  }
);
let lastRead = 0;
const actionBlocked = computed(
  () => !allowed.value || busy.value || loading.value || !!dialog.value || !!confirmation.value
);
const blocked = computed(() => actionBlocked.value || phaseActionsOpen.value || linkEmployee.value);
async function load() {
  if (
    !id.value ||
    !allowed.value ||
    busy.value ||
    dialog.value ||
    confirmation.value ||
    phaseActionsOpen.value
  )
    return;
  const sequence = ++lastRead;
  loading.value = true;
  await run<InductionDetail>(
    api.value,
    (value) => {
      selectedTab.value ??= value.activePhase;
      detail.value = value;
    },
    { current: () => sequence === lastRead }
  );
  if (sequence === lastRead) loading.value = false;
}
watch(
  [contextKey, allowed],
  () => {
    void load();
  },
  { immediate: true }
);
const previousPhase = computed(
  () => detail.value && INDUCTION_PHASES[INDUCTION_PHASES.indexOf(detail.value.activePhase) - 1]
);
const nextPhase = computed(
  () => detail.value && INDUCTION_PHASES[INDUCTION_PHASES.indexOf(detail.value.activePhase) + 1]
);
const teams = computed(
  () => placementOptions.value?.teams.filter((team) => team.orgUnitId === orgUnitId.value) ?? []
);
const validPlacement = computed(
  () =>
    !!placementOptions.value &&
    !!orgUnitId.value &&
    (teamId.value == null || teams.value.some(({ id }) => id === teamId.value))
);
const moreCohorts = computed(() => cohortOffset.value < cohortTotal.value);
const cohortDate = computed(() =>
  cohortId.value === null
    ? null
    : (cohortOptions.value.find(({ id }) => id === cohortId.value)?.plannedInductionStartDate ??
      (detail.value?.cohort?.id === cohortId.value
        ? detail.value?.dates.plannedInductionStartDate
        : null))
);
const recruitmentHref = computed(() => {
  const source = detail.value?.source;
  return can("manage:applicants") && source?.kind === "recruitment" ? source.recruitmentHref : null;
});
const linkProfileId = computed(() =>
  recruitmentHref.value && can("manage:people") && detail.value?.source.kind === "recruitment"
    ? detail.value.source.applicantProfileId
    : null
);
const blockers: Record<InductionCompletionBlocker, string> = {
  post_phase_required: "Move to Post-induction.",
  induction_date_required: "Set the planned induction start date.",
  employment_date_required: "Set the planned employment start date.",
  team_required: "Choose a planned team.",
  pending_tasks: "Resolve applicable pending tasks in all phases.",
};
const dialogTitles: Record<Dialog["kind"], string> = {
  edit: "Edit induction",
  cohort: "Change cohort",
  cancel: "Cancel induction",
  complete: "Explain empty checklist sign-off",
  back: "Move active phase backwards",
  waive: "Mark task not applicable",
  reopen: "Review reopening",
  note: "Edit note",
};
const placementChanged = computed(
  () =>
    orgUnitId.value !== detail.value?.orgUnit.id ||
    roleId.value !== (detail.value?.role?.id ?? null) ||
    teamId.value !== (detail.value?.team?.id ?? null)
);
const dateChanged = computed(
  () => (employment.value || null) !== detail.value?.dates.plannedEmploymentStartDate
);
const dialogValid = computed(() => {
  const kind = dialog.value?.kind;
  if (kind === "edit") return placementChanged.value ? validPlacement.value : dateChanged.value;
  if (kind === "cohort") return cohortId.value !== (detail.value?.cohort?.id ?? null);
  return !!text.value.trim();
});
function display(value?: string | null) {
  return value || "Not set";
}
function timestamp(value: string) {
  return new Date(value).toLocaleString();
}
function groups(phase: InductionPhase) {
  const grouped = new Map<
    string,
    { id: string; name: string; sort: number; tasks: InductionTask[] }
  >();
  for (const task of detail.value?.tasksByPhase[phase] ?? []) {
    const id = `${task.categoryId}:${task.categoryVersion}`;
    if (!grouped.has(id))
      grouped.set(id, { id, name: task.categoryName, sort: task.categorySortOrder, tasks: [] });
    grouped.get(id)!.tasks.push(task);
  }
  return [...grouped.values()].sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
}
function revision(body: object = {}) {
  return { expectedRevision: detail.value?.revision, ...body };
}
function begin(value: Dialog) {
  phaseActionsOpen.value = false;
  error.value = "";
  text.value = "";
  dialog.value = value;
}
function ask(value: Confirmation) {
  phaseActionsOpen.value = false;
  error.value = "";
  confirmation.value = value;
}
function send(path: string, method: string, body: unknown, saved?: () => void) {
  return run<InductionDetail>(
    `${api.value}${path}`,
    (value) => {
      detail.value = value;
      saved?.();
    },
    { method, body }
  );
}
function confirm() {
  const pending = confirmation.value;
  if (!pending) return;
  void send(pending.path, pending.method, pending.body, () => {
    confirmation.value = null;
    dialog.value = null;
    text.value = "";
  });
}
function openCohort() {
  if (blocked.value) return;
  cohortId.value = detail.value?.cohort?.id ?? null;
  cohortOptions.value = [];
  cohortOffset.value = 0;
  cohortTotal.value = 0;
  begin({ kind: "cohort" });
  void loadCohorts();
}
async function loadCohorts() {
  const active = dialog.value;
  optionsLoading.value = true;
  await run<InductionPage<InductionCohort>>(
    inductionQuery("/api/induction/cohorts", { offset: cohortOffset.value, limit: 50 }),
    (value) => {
      cohortOptions.value = [...cohortOptions.value, ...value.items];
      cohortOffset.value += value.items.length;
      cohortTotal.value = value.total;
    },
    { current: () => dialog.value === active }
  );
  if (dialog.value === active) optionsLoading.value = false;
}
function openEdit() {
  if (blocked.value) return;
  employment.value = detail.value?.dates.plannedEmploymentStartDate ?? "";
  orgUnitId.value = detail.value?.orgUnit.id ?? 0;
  roleId.value = detail.value?.role?.id ?? null;
  teamId.value = detail.value?.team?.id ?? null;
  placementOptions.value = null;
  begin({ kind: "edit" });
  void loadPlacement();
}
async function loadPlacement() {
  const active = dialog.value;
  optionsLoading.value = true;
  await run<InductionPlacementOptions>(
    `${api.value}/placement-options`,
    (value) => {
      placementOptions.value = value;
    },
    { current: () => dialog.value === active }
  );
  if (dialog.value === active) optionsLoading.value = false;
}
function openPhaseActions() {
  if (!blocked.value && detail.value) phaseActionsOpen.value = true;
}
function closePhaseActions() {
  if (!busy.value) phaseActionsOpen.value = false;
}
function phaseActionsAvailable() {
  return phaseActionsOpen.value && !actionBlocked.value;
}
function advancePhase() {
  const phase = nextPhase.value;
  if (!phaseActionsAvailable() || !detail.value?.capabilities.canMovePhase || !phase) return;
  ask({
    title: `Advance to ${inductionPhaseLabels[phase]}`,
    message: "Earlier unfinished items remain editable and must still be resolved before sign-off.",
    path: "/phase",
    method: "POST",
    body: revision({ to: phase }),
  });
}
function beginPhaseReason(kind: "back" | "cancel") {
  if (!phaseActionsAvailable()) return;
  if (kind === "back" && detail.value?.capabilities.canMovePhase && previousPhase.value)
    begin({ kind, phase: previousPhase.value });
  else if (kind === "cancel" && detail.value?.capabilities.canCancel) begin({ kind });
}
function openReopen() {
  if (!phaseActionsAvailable() || !detail.value?.capabilities.canReopen) return;
  void run<InductionReopenPreview>(
    `${api.value}/reopen/preview`,
    (preview) => begin({ kind: "reopen", preview }),
    { method: "POST", body: {}, preview: true }
  );
}
function openNote(note: InductionNote) {
  if (blocked.value) return;
  begin({ kind: "note", note });
  text.value = note.body;
}
function complete() {
  if (!phaseActionsAvailable() || !detail.value?.capabilities.canComplete) return;
  if (detail.value.capabilities.requiresEmptyChecklistReason) return begin({ kind: "complete" });
  ask({
    title: "Complete induction",
    message: "This records sign-off and freezes planning and checklist changes.",
    path: "/complete",
    method: "POST",
    body: revision(),
  });
}
function taskEditable(task: InductionTask) {
  return (
    !blocked.value &&
    detail.value?.lifecycle === "open" &&
    !task.superseded &&
    detail.value.tasksByPhase[task.phase].includes(task)
  );
}
function setTaskChecked(task: InductionTask, checked: unknown) {
  if (typeof checked === "boolean") setTask(task, checked ? "done" : "pending");
}
function setTask(task: InductionTask, state: "done" | "pending") {
  if (!taskEditable(task) || task.state === state) return;
  void send(`/tasks/${task.id}/state`, "PUT", revision({ state }));
}
function waiveTask(task: InductionTask) {
  if (taskEditable(task) && task.state !== "not_applicable") begin({ kind: "waive", task });
}
function submitDialog() {
  const current = dialog.value;
  if (!current || !dialogValid.value || busy.value) return;
  const reason = text.value.trim();
  switch (current.kind) {
    case "cohort":
      return ask({
        title: "Save cohort membership",
        message: `Resulting planned induction start date: ${display(cohortDate.value)}.`,
        path: "/cohort",
        method: "PUT",
        body: revision({ cohortId: cohortId.value }),
      });
    case "edit": {
      const date = employment.value || null;
      if (!placementChanged.value)
        return ask({
          title: "Save induction changes",
          message: `Planned employment start date: ${display(date)}.`,
          path: "/dates",
          method: "PATCH",
          body: revision({ plannedEmploymentStartDate: date }),
        });
      const placement = {
        orgUnitId: orgUnitId.value,
        roleId: roleId.value,
        teamId: teamId.value,
        ...(dateChanged.value ? { plannedEmploymentStartDate: date } : {}),
      };
      return void run<InductionPlacementPreview>(
        `${api.value}/placement/preview`,
        (preview) => {
          const items = [
            ...preview.add.map((task) => `Add ${task.title} · ${inductionPhaseLabels[task.phase]}`),
            ...preview.restore.map(
              (task) => `Restore ${task.title} · ${inductionPhaseLabels[task.phase]}`
            ),
            ...preview.supersede.map(
              (task) => `Supersede ${task.title} · ${inductionPhaseLabels[task.phase]}`
            ),
          ];
          ask({
            title: "Save induction changes",
            message: items.length
              ? "Review the checklist changes below. This does not edit employee records."
              : "No checklist changes. This does not edit employee records.",
            items: [
              ...(placement.plannedEmploymentStartDate !== undefined
                ? [`Planned employment start date: ${display(date)}`]
                : []),
              ...items,
            ],
            path: "/placement/confirm",
            method: "POST",
            body: { placement: preview.placement, previewToken: preview.previewToken },
          });
        },
        { method: "POST", body: { placement }, preview: true }
      );
    }
    case "back":
      return ask({
        title: "Move active phase backwards",
        path: "/phase",
        method: "POST",
        body: revision({ to: current.phase, reason }),
      });
    case "waive":
      return ask({
        title: "Mark task not applicable",
        path: `/tasks/${current.task.id}/state`,
        method: "PUT",
        body: revision({ state: "not_applicable", reason }),
      });
    case "complete":
      return ask({
        title: "Complete induction",
        path: "/complete",
        method: "POST",
        body: revision({ emptyChecklistReason: reason }),
      });
    case "cancel":
      return ask({
        title: "Cancel induction",
        message: "Planning and checklist changes will be frozen. Notes and history are retained.",
        path: "/cancel",
        method: "POST",
        body: revision({ reason }),
      });
    case "reopen":
      return ask({
        title: "Reopen induction",
        path: "/reopen/confirm",
        method: "POST",
        body: { previewToken: current.preview.previewToken, reason },
      });
    case "note":
      return void send(
        `/notes/${current.note.id}`,
        "PATCH",
        { body: reason, expectedEditedAt: current.note.editedAt },
        () => {
          dialog.value = null;
          text.value = "";
        }
      );
  }
}
</script>

<style scoped>
.checklist-copy {
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
