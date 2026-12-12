<template>
  <PageHeader title="Graduates" subtitle="Manage graduate programmes, rotations and placement." />
  <notice-message v-if="error" type="error">{{ error }}</notice-message>
  <loading-indicator v-if="loading && !data" />

  <v-tabs v-if="data" v-model="tab" class="mb-4" aria-label="Graduate rotations">
    <v-tab value="all" :disabled="!!editor || disabled">All graduates</v-tab>
    <v-tab
      v-for="position in rotationPositions"
      :key="position"
      :value="position"
      :disabled="!!editor || disabled">
      {{ rotationTabLabel(position) }}
    </v-tab>
  </v-tabs>
  <section v-if="data" aria-label="Graduate list">
    <v-card>
      <v-card-item>
        <template #append>
          <v-btn color="primary" :disabled="disabled || !!editor" @click="openEnrol">
            Enrol employee
          </v-btn>
        </template>
      </v-card-item>
      <v-card-text>
        <v-row density="compact">
          <v-col cols="12" md="6">
            <v-text-field v-model="query" label="Search graduates" maxlength="100" clearable />
          </v-col>
          <v-col cols="12" sm="6" md="3">
            <v-select
              v-model="placementFilter"
              :items="placementOptions"
              item-title="name"
              item-value="id"
              label="Placement"
              clearable />
          </v-col>
          <v-col cols="12" sm="6" md="3">
            <v-select
              v-model="rotationFilter"
              :items="rotationOptions"
              item-title="name"
              item-value="id"
              label="Rotation"
              clearable />
          </v-col>
        </v-row>
      </v-card-text>
      <v-data-table
        :items="graduateRows"
        :headers="graduateHeaders"
        :search="query ?? ''"
        :filter-keys="['name']"
        :items-per-page="20"
        :items-per-page-options="[20]"
        :loading="loading"
        :row-props="
          ({ item }) => ({
            class: selectedId === item.id ? 'graduate-row-selected' : undefined,
          })
        "
        :no-data-text="
          visibleGraduates.length
            ? 'No graduates match your filters.'
            : tab === 'all'
              ? 'No graduates have been enrolled.'
              : 'No graduates currently active in this rotation.'
        "
        hover
        @click:row="selectGraduateRow">
        <template #[`item.name`]="{ item }">
          <button
            type="button"
            class="text-primary text-start font-weight-medium"
            aria-haspopup="dialog"
            :disabled="disabled || !!editor">
            {{ item.name }}
          </button>
        </template>
      </v-data-table>
    </v-card>
  </section>

  <RecordDetailDrawer
    :model-value="!!graduate"
    :title="graduate?.name ?? ''"
    close-label="Close graduate details"
    @update:model-value="updateDrawer"
    @after-enter="scrollToTargetRotation">
    <template #heading>
      <template v-if="graduate">
        <v-avatar color="primary" variant="tonal" size="44" aria-hidden="true">
          {{ nameInitials(graduate.name) }}
        </v-avatar>
        <div class="text-break">
          <p class="ma-0 text-body-small text-medium-emphasis">Graduate details</p>
          <h2 class="ma-0 text-title-large font-weight-bold">{{ graduate.name }}</h2>
        </div>
      </template>
    </template>
    <div v-if="graduate" :key="graduate.id" class="px-sm-2 text-break">
      <section class="pb-4 mb-4 border-b" aria-label="Programme">
        <p class="ma-0 text-label-medium text-medium-emphasis">Programme</p>
        <h3 class="mt-1 mb-0 text-title-large font-weight-bold">
          {{ graduate.templateName ?? "No programme assigned" }}
        </h3>
        <p class="text-body-medium text-medium-emphasis mt-1 mb-0">
          {{ departmentName(graduate.programmeOrgUnitId) }} ·
          {{ graduate.inductionCohortName ?? "No induction cohort" }}
        </p>
        <p v-if="graduate.withdrawal" class="mt-3">
          Withdrawn {{ dateLabel(graduate.withdrawal.at) }} · {{ graduate.withdrawal.reason }}
        </p>
        <div v-else-if="!graduate.employeeId && !graduate.placedAt" class="mt-3">
          <notice-message type="info">
            An active employee record is required before this graduate can start a rotation.
          </notice-message>
          <v-btn
            v-if="linkableProfileId"
            color="primary"
            variant="tonal"
            aria-haspopup="dialog"
            :disabled="disabled || !!editor"
            @click="employeeLinkOpen = true">
            Link employee
          </v-btn>
        </div>
        <template v-if="!graduate.rotations.length && programmeOpen">
          <v-btn
            class="mt-3"
            color="primary"
            :disabled="disabled || !!editor || !enabledTemplates.length"
            @click="openPlan">
            Assign programme
          </v-btn>
          <p v-if="!enabledTemplates.length" class="mt-2 text-body-medium">
            No active programme template for this department.
          </p>
        </template>
      </section>
      <GraduateRotationTimeline
        v-if="graduate.rotations.length"
        :graduate="graduate"
        :preferred-rotation-id="
          targetRotationId ?? (programmeOpen ? (nextRotation?.id ?? null) : null)
        "
        :placement-label="rotationPlacement"
        :lead-label="rotationLeadName"
        v-slot="{ rotation }">
        <div v-if="programmeOpen && !rotation.completedAt" class="d-flex flex-wrap ga-2 mt-3">
          <v-btn
            v-if="!rotation.startedAt"
            color="primary"
            :variant="graduate.placementDueRotationId === rotation.id ? 'flat' : 'tonal'"
            :disabled="disabled || !!editor"
            @click="reschedule(rotation)">
            {{
              graduate.placementDueRotationId === rotation.id
                ? "Assign placement"
                : "Edit planned rotation"
            }}
          </v-btn>
          <v-btn
            v-if="nextRotation?.id === rotation.id"
            variant="tonal"
            color="primary"
            :disabled="
              disabled ||
              !!editor ||
              (!rotation.startedAt && (!graduate.employeeId || rotation.leadId === null))
            "
            @click="confirmRotation(rotation.id, rotation.startedAt ? 'complete' : 'start')">
            {{ rotation.startedAt ? "Complete rotation" : "Start rotation" }}
          </v-btn>
        </div>
      </GraduateRotationTimeline>
      <v-btn
        v-if="readyForPlacement"
        class="mb-4"
        color="primary"
        :disabled="disabled || !!editor || !graduate.employeeId"
        @click="openPlacement">
        Set permanent placement
      </v-btn>
      <details
        class="graduate-record"
        :class="{ 'border-t': graduate.rotations.length }"
        :open="!graduate.rotations.length || !!graduate.placedAt">
        <summary
          class="d-flex align-center justify-space-between ga-2 py-3 cursor-pointer text-title-small font-weight-bold">
          Graduate record
          <v-icon icon="mdi-chevron-down" size="small" />
        </summary>
        <dl class="record-fields ma-0 pb-4 text-body-medium">
          <div>
            <dt class="text-body-small text-medium-emphasis">Recruitment source</dt>
            <dd class="ma-0">
              {{
                graduate.sourceApplicationId === null
                  ? "Manual enrolment"
                  : graduate.sourceRarLink?.trim() || "Accepted graduate offer"
              }}
            </dd>
          </div>
          <div>
            <dt class="text-body-small text-medium-emphasis">Employee record</dt>
            <dd class="ma-0">{{ graduate.employeeId ? "Linked" : "Unlinked" }}</dd>
          </div>
          <div>
            <dt class="text-body-small text-medium-emphasis">Programme department</dt>
            <dd class="ma-0">{{ departmentName(graduate.programmeOrgUnitId) }}</dd>
          </div>
          <div>
            <dt class="text-body-small text-medium-emphasis">Induction cohort</dt>
            <dd class="ma-0">{{ graduate.inductionCohortName ?? "Not assigned" }}</dd>
          </div>
          <div>
            <dt class="text-body-small text-medium-emphasis">Permanent placement</dt>
            <dd v-if="graduate.placement" class="ma-0">
              {{ teamName(graduate.placement.teamId, graduate.placement.orgUnitId) }} · Line manager
              {{ personName(graduate.placement.leadId) }}
            </dd>
            <dd v-else class="ma-0">Not recorded</dd>
          </div>
        </dl>
        <p v-if="inductionAvailabilityMessage" class="mb-3 text-body-medium">
          {{ inductionAvailabilityMessage }}
        </p>
        <div v-if="canAssignInductionCohort || canWithdraw" class="d-flex flex-wrap ga-2 pb-4">
          <v-btn
            v-if="canAssignInductionCohort"
            variant="tonal"
            :disabled="disabled || !!editor || !data?.cohorts.length"
            @click="openInductionCohort">
            Enroll into induction
          </v-btn>
          <v-btn
            v-if="canWithdraw"
            variant="text"
            :disabled="disabled || !!editor"
            @click="openWithdrawal">
            Withdraw enrolment
          </v-btn>
        </div>
      </details>
    </div>
  </RecordDetailDrawer>

  <ApplicantEmployeeDialog
    v-if="employeeLinkOpen && linkableProfileId"
    :key="linkableProfileId"
    :profile-id="linkableProfileId"
    link-only
    @close="closeEmployeeLink"
    @saved="closeEmployeeLink(true)" />

  <v-dialog
    :model-value="!!editor"
    :persistent="busy"
    max-width="800"
    @update:model-value="closeEditor">
    <v-card v-if="editor && data">
      <v-card-title>{{ editorTitle }}</v-card-title>
      <v-card-text>
        <notice-message v-if="error" type="error">{{ error }}</notice-message>
        <v-form @submit.prevent="submit">
          <template v-if="editor === 'enrol'">
            <v-autocomplete
              v-model="enrolEmployee"
              :items="people"
              item-title="label"
              item-value="id"
              label="Active employee"
              :disabled="disabled" />
            <v-checkbox
              v-model="startInduction"
              label="Enroll into induction"
              :disabled="disabled" />
          </template>

          <v-select
            v-if="(editor === 'enrol' && startInduction) || editor === 'assign-induction-cohort'"
            v-model="cohortId"
            :items="data.cohorts"
            item-title="name"
            item-value="id"
            label="Induction cohort"
            :disabled="disabled" />

          <template v-if="editor === 'plan' || editor === 'reschedule'">
            <v-select
              v-if="editor === 'plan'"
              v-model="planTemplateId"
              :items="enabledTemplates"
              item-title="name"
              item-value="id"
              label="Programme template"
              :disabled="disabled"
              @update:model-value="loadPlan" />
            <p v-if="plan.length" class="mb-3">Only the first rotation needs a placement.</p>
            <v-card v-for="(row, index) in plan" :key="index" variant="outlined" class="mb-3">
              <v-card-title class="text-wrap">
                {{ editor === "plan" ? `${index + 1}. ` : "" }}{{ row.title }} ({{ row.months }}
                months)
              </v-card-title>
              <v-card-text>
                <v-row density="compact">
                  <v-col cols="12">
                    <v-select
                      v-model="row.placementKind"
                      :items="placementKinds"
                      item-title="name"
                      item-value="id"
                      label="Placement type"
                      :disabled="disabled"
                      @update:model-value="row.teamId = row.leadId = null" />
                  </v-col>
                  <v-col v-if="row.placementKind === 'internal'" cols="12" sm="6">
                    <v-autocomplete
                      v-model="row.teamId"
                      :items="teams"
                      item-title="label"
                      item-value="id"
                      label="Team and department"
                      clearable
                      :disabled="disabled"
                      @update:model-value="row.leadId = null" />
                  </v-col>
                  <v-col cols="12" sm="6">
                    <v-autocomplete
                      v-model="row.leadId"
                      :items="leads(row)"
                      item-title="label"
                      item-value="id"
                      label="Rotation lead"
                      :disabled="disabled || (row.placementKind === 'internal' && !row.teamId)" />
                  </v-col>
                  <v-col cols="12" sm="6">
                    <v-text-field
                      v-model="row.startsOn"
                      label="Start date"
                      type="date"
                      required
                      :disabled="disabled"
                      @update:model-value="suggestDates(index)" />
                  </v-col>
                  <v-col cols="12" sm="6">
                    <v-text-field
                      v-model="row.endsOn"
                      label="End date"
                      type="date"
                      required
                      :disabled="disabled"
                      @update:model-value="useNextStart(index)" />
                  </v-col>
                </v-row>
              </v-card-text>
            </v-card>
          </template>

          <template v-else-if="editor === 'place'">
            <p class="mb-3">
              This updates the employee's details and closes the active grad programme enrolment.
            </p>
            <v-autocomplete
              v-model="finalTeamId"
              :items="teams"
              item-title="label"
              item-value="id"
              label="Permanent team and department"
              :disabled="disabled" />
            <v-autocomplete
              v-model="finalManagerId"
              :items="people.filter((person) => person.id !== graduate?.employeeId)"
              item-title="label"
              item-value="id"
              label="Permanent line manager"
              :disabled="disabled" />
          </template>

          <template v-else-if="editor === 'withdraw'">
            <p class="mb-3">This closes the active grad programme enrolment.</p>
            <v-textarea
              v-model="withdrawalReason"
              label="Reason for withdrawal"
              maxlength="1000"
              :disabled="disabled"
              required />
          </template>

          <div class="d-flex flex-wrap ga-2 mt-4">
            <v-btn type="submit" color="primary" :loading="busy" :disabled="disabled || !valid">
              {{ editorTitle }}
            </v-btn>
            <v-btn variant="text" :disabled="busy" @click="closeEditor(false)">Cancel</v-btn>
          </div>
        </v-form>
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, inject, ref, watch } from "vue";
import { routeLocationKey, routerKey } from "vue-router";
import type {
  GraduateCommand,
  GraduateRotation,
  GraduateRotationInput,
  GraduateTemplateStep,
  GraduateWorkspace,
} from "@nlistly/shared";
import { useGraduateSurface } from "@/composables/graduates/useGraduateSurface";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import ApplicantEmployeeDialog from "@/components/recruitment/ApplicantEmployeeDialog.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import RecordDetailDrawer from "@/components/common/RecordDetailDrawer.vue";
import GraduateRotationTimeline from "@/components/graduates/GraduateRotationTimeline.vue";
import { noteInitials as nameInitials } from "@/lib/recruitment/applicantNotes";

type Editor =
  | "enrol"
  | "assign-induction-cohort"
  | "plan"
  | "reschedule"
  | "start"
  | "complete"
  | "place"
  | "withdraw";
const placementKinds = [
  { id: "internal", name: "Internal team" },
  { id: "outside", name: "Outside department" },
] as const;
type DraftRotation = GraduateTemplateStep & {
  placementKind: (typeof placementKinds)[number]["id"];
  teamId: number | null;
  leadId: number | null;
  startsOn: string;
  endsOn: string;
};
const route = inject(routeLocationKey, undefined);
const router = inject(routerKey, undefined);
const { can } = useCurrentUser();
const tab = ref<"all" | number>("all");
const selectedId = ref<number | null>(null);
const query = ref<string | null>(null);
const placementOptions = [
  { id: "pending", name: "Pending" },
  { id: "placed", name: "Placed" },
] as const;
const placementFilter = ref<(typeof placementOptions)[number]["id"] | null>(null);
const rotationStates = {
  upcoming: "Upcoming",
  between: "Between rotations",
  completed: "Completed",
  withdrawn: "Withdrawn",
} as const;
type RotationStatus = number | keyof typeof rotationStates;
const rotationFilter = ref<RotationStatus | null>(null);
const editor = ref<Editor | null>(null);
const employeeLinkOpen = ref(false);
const enrolEmployee = ref<number | null>(null);
const startInduction = ref(false);
const cohortId = ref<number | null>(null);
const inductionGraduateId = ref<number | null>(null);
const planTemplateId = ref<number | null>(null);
const plan = ref<DraftRotation[]>([]);
const activeRotationId = ref<number | null>(null);
const originalRotation = ref<GraduateRotationInput | null>(null);
const finalTeamId = ref<number | null>(null);
const finalManagerId = ref<number | null>(null);
const withdrawalReason = ref("");
function reset() {
  withdrawalReason.value = "";
  tab.value = "all";
  selectedId.value = null;
  query.value = null;
  placementFilter.value = rotationFilter.value = null;
  editor.value = null;
  employeeLinkOpen.value = false;
  enrolEmployee.value =
    cohortId.value =
    planTemplateId.value =
    activeRotationId.value =
    finalTeamId.value =
    finalManagerId.value =
      null;
  startInduction.value = false;
  inductionGraduateId.value = null;
  plan.value = [];
  originalRotation.value = null;
}
const { data, loading, busy, error, save, refresh } = useGraduateSurface(reset);
const disabled = computed(() => loading.value || busy.value || employeeLinkOpen.value);
const graduateHeaders = [
  { title: "Graduate", key: "name" },
  { title: "Status", key: "status" },
  { title: "Induction cohort", key: "inductionCohort" },
  { title: "Placement", key: "placement" },
  { title: "Rotation", key: "rotation" },
];
const activeTemplates = computed(
  () => data.value?.templates.filter((row) => row.enabled && row.orgUnitId !== null) ?? []
);
const allGraduates = computed(() => data.value?.graduates ?? []);
const activePosition = (row: GraduateWorkspace["graduates"][number]) =>
  row.placedAt || row.withdrawal
    ? undefined
    : row.rotations.find((rotation) => rotation.startedAt && !rotation.completedAt)?.position;
const rotationPositions = computed(() => {
  const positions = new Set<number>();
  for (const template of activeTemplates.value)
    template.steps.forEach((_step, index) => positions.add(index + 1));
  for (const graduate of allGraduates.value) {
    const position = activePosition(graduate);
    if (position !== undefined) positions.add(position);
  }
  return [...positions].sort((a, b) => a - b);
});
function rotationTabLabel(position: number) {
  const suffix =
    position >= 11 && position <= 13
      ? "th"
      : ({ 1: "st", 2: "nd", 3: "rd" }[position % 10] ?? "th");
  return `${position}${suffix} rotation`;
}
function rotationStatus(row: GraduateWorkspace["graduates"][number]): RotationStatus {
  if (row.withdrawal) return "withdrawn";
  const position = activePosition(row);
  if (position !== undefined) return position;
  if (row.placedAt) return "completed";
  if (!row.rotations.some((rotation) => rotation.startedAt)) return "upcoming";
  return row.rotations.every((rotation) => rotation.completedAt) ? "completed" : "between";
}
const rotationOptions = computed(() => [
  { id: "upcoming", name: rotationStates.upcoming },
  ...rotationPositions.value.map((id) => ({ id, name: rotationTabLabel(id) })),
  { id: "between", name: rotationStates.between },
  { id: "completed", name: rotationStates.completed },
  { id: "withdrawn", name: rotationStates.withdrawn },
]);
const visibleGraduates = computed(() =>
  tab.value === "all"
    ? allGraduates.value
    : allGraduates.value.filter((row) => activePosition(row) === tab.value)
);
watch(rotationPositions, (positions) => {
  if (tab.value !== "all" && !positions.includes(tab.value)) tab.value = "all";
  if (typeof rotationFilter.value === "number" && !positions.includes(rotationFilter.value))
    rotationFilter.value = null;
});
watch(visibleGraduates, (rows) => {
  if (
    tab.value !== "all" &&
    selectedId.value !== null &&
    !rows.some((row) => row.id === selectedId.value)
  )
    selectedId.value = null;
});
const graduateRows = computed(() =>
  visibleGraduates.value.flatMap((row) => {
    const placement = placementOptions[row.templateName === null ? 0 : 1];
    const rotation = rotationStatus(row);
    if (placementFilter.value !== null && placement.id !== placementFilter.value) return [];
    if (rotationFilter.value !== null && rotation !== rotationFilter.value) return [];
    return {
      id: row.id,
      name: row.name,
      inductionCohort: row.inductionCohortName ?? "Not assigned",
      status: row.withdrawal
        ? "Withdrawn"
        : row.placedAt
          ? "Placed"
          : row.rotations.some((rotation) => rotation.startedAt)
            ? "In programme"
            : "Enrolled",
      placement: placement.name,
      rotation:
        typeof rotation === "number" ? rotationTabLabel(rotation) : rotationStates[rotation],
    };
  })
);
function selectGraduateRow(event: MouseEvent, { item }: { item: { id: number } }) {
  if (disabled.value || editor.value) return;
  if (event.currentTarget instanceof HTMLTableRowElement) {
    event.currentTarget.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }
  selectedId.value = item.id;
}
function updateDrawer(open: boolean) {
  if (open || editor.value || employeeLinkOpen.value) return;
  selectedId.value = null;
  if (route?.query.graduate && router) {
    const query = { ...route.query };
    delete query.graduate;
    const hash = /^#rotation-\d+$/.test(route.hash) ? "" : route.hash;
    void router.replace({ path: route.path, query, hash });
  }
}
const graduate = computed(() => visibleGraduates.value.find((row) => row.id === selectedId.value));
const linkableProfileId = computed(() =>
  can("manage:applicants") && can("manage:people")
    ? graduate.value?.linkableApplicantProfileId
    : undefined
);
watch([selectedId, linkableProfileId], () => {
  employeeLinkOpen.value = false;
});
function closeEmployeeLink(linkWritten: boolean) {
  if (!employeeLinkOpen.value) return;
  employeeLinkOpen.value = false;
  if (linkWritten) void refresh();
}
const canAssignInductionCohort = computed(
  () =>
    graduate.value?.inductionCohortName === null &&
    !graduate.value.withdrawal &&
    graduate.value.inductionCohortAssignment === "available"
);
const inductionAvailabilityMessage = computed(() => {
  const row = graduate.value;
  if (!row || row.inductionCohortName !== null) return "";
  switch (row.inductionCohortAssignment) {
    case "available":
      return data.value?.cohorts.length ? "" : "No induction cohorts are available.";
    case "withdrawn":
      return "Withdrawn graduates cannot enroll into induction.";
    case "previously-assigned":
      return "A cohort has already been set through Graduate Workspace.";
    case "closed":
      return "The existing induction is closed.";
    case "recruitment-unavailable":
      return "There is no eligible induction for this recruitment application.";
    case "inactive-employee":
      return "An active employee is required to start a new induction.";
    default:
      return "";
  }
});
watch(graduate, (row) => {
  if (editor.value === "assign-induction-cohort" && row?.id !== inductionGraduateId.value)
    closeEditor(false);
});
const routeId = (value: unknown) =>
  typeof value === "string" && /^[1-9][0-9]{0,9}$/.test(value) ? Number(value) : null;
watch(
  () => [data.value, route?.query.graduate] as const,
  ([workspace, requested], previous) => {
    if (workspace && (!previous?.[0] || requested !== previous[1])) {
      const id = routeId(requested);
      if (id !== null && workspace.graduates.some((row) => row.id === id)) {
        if (!visibleGraduates.value.some((row) => row.id === id)) tab.value = "all";
        selectedId.value = id;
      }
    }
  },
  { flush: "post" }
);
const targetRotationId = computed(() => {
  if (graduate.value?.id !== routeId(route?.query.graduate)) return null;
  const id = routeId(route?.hash.match(/^#rotation-(\d+)$/)?.[1]);
  return graduate.value?.rotations.some((row) => row.id === id) ? id : null;
});
function scrollToTargetRotation() {
  if (targetRotationId.value === null) return;
  const entry = document.getElementById(`rotation-${targetRotationId.value}`);
  if (entry instanceof HTMLDetailsElement) {
    entry.open = true;
    entry.scrollIntoView?.({ block: "nearest" });
  }
}
watch(targetRotationId, scrollToTargetRotation, { flush: "post" });
const enabledTemplates = computed(() =>
  activeTemplates.value.filter((row) => row.orgUnitId === graduate.value?.programmeOrgUnitId)
);
function departmentName(id: number) {
  return data.value?.departments.find((row) => row.id === id)?.name ?? `Department #${id}`;
}
const nextRotation = computed(() => graduate.value?.rotations.find((row) => !row.completedAt));
const programmeOpen = computed(
  () => !!graduate.value && !graduate.value.placedAt && !graduate.value.withdrawal
);
const canWithdraw = computed(
  () => programmeOpen.value && !graduate.value?.rotations.some((row) => row.startedAt)
);
const readyForPlacement = computed(
  () => programmeOpen.value && graduate.value?.rotations.length && !nextRotation.value
);
const selectedRotation = computed(() =>
  graduate.value?.rotations.find((row) => row.id === activeRotationId.value)
);
const people = computed(() =>
  (data.value?.employees ?? []).map((row) => ({ ...row, label: `${row.name} · #${row.id}` }))
);
const teams = computed(() =>
  (data.value?.teams ?? []).map((row) => ({ ...row, label: `${row.name} · ${row.department}` }))
);
const nameWithCode = (name: string, namecode: string | null | undefined) =>
  namecode?.trim() ? `${name} · ${namecode}` : name;
const leads = (draft: DraftRotation) =>
  people.value
    .filter(
      (row) =>
        row.id !== graduate.value?.employeeId &&
        (draft.placementKind === "outside" ||
          (draft.teamId !== null && row.teamId === draft.teamId))
    )
    .map((row) => ({ ...row, label: nameWithCode(row.name, row.namecode) }));
const rotationLeadName = (rotation: GraduateRotation) => {
  const person = people.value.find((row) => row.id === rotation.leadId);
  return nameWithCode(
    rotation.leadName ?? person?.name ?? "Unavailable employee",
    rotation.leadNamecode ?? person?.namecode
  );
};
const rotationPlacement = (rotation: GraduateRotation) =>
  rotation.outsideDepartment
    ? "Outside department"
    : teamName(rotation.teamId!, rotation.orgUnitId!);
const teamName = (id: number, orgUnitId: number) => {
  const team = teams.value.find((row) => row.id === id)?.name ?? `Team #${id}`;
  const department =
    data.value?.departments.find((row) => row.id === orgUnitId)?.name ?? `Department #${orgUnitId}`;
  return `${team} · ${department}`;
};
const personName = (id: number) =>
  people.value.find((row) => row.id === id)?.name ?? `Employee #${id}`;
const dateLabel = (instant: string) => new Date(instant).toLocaleDateString();
const titles: Record<Editor, string> = {
  enrol: "Enrol employee",
  "assign-induction-cohort": "Enroll into induction",
  plan: "Assign programme",
  reschedule: "Save planned rotation",
  start: "Start rotation",
  complete: "Complete rotation",
  place: "Confirm permanent placement",
  withdraw: "Withdraw enrolment",
};
const editorTitle = computed(() => (editor.value ? titles[editor.value] : ""));
function openEditor(value: Editor) {
  error.value = "";
  editor.value = value;
}
function closeEditor(open: boolean) {
  if (!open && !busy.value) editor.value = null;
}
function openEnrol() {
  enrolEmployee.value = cohortId.value = null;
  startInduction.value = false;
  openEditor("enrol");
}
function openInductionCohort() {
  if (
    !canAssignInductionCohort.value ||
    disabled.value ||
    editor.value ||
    !data.value?.cohorts.length
  )
    return;
  inductionGraduateId.value = graduate.value!.id;
  cohortId.value = null;
  openEditor("assign-induction-cohort");
}
function openPlan() {
  planTemplateId.value = enabledTemplates.value.length === 1 ? enabledTemplates.value[0]!.id : null;
  loadPlan();
  openEditor("plan");
}
function loadPlan() {
  const row = enabledTemplates.value.find((item) => item.id === planTemplateId.value);
  plan.value =
    row?.steps.map((step) => ({
      ...step,
      placementKind: "internal",
      teamId: null,
      leadId: null,
      startsOn: "",
      endsOn: "",
    })) ?? [];
}
function addMonths(date: string, months: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  const start = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(+start)) return "";
  const day = start.getUTCDate();
  start.setUTCDate(1);
  start.setUTCMonth(start.getUTCMonth() + months);
  const end = new Date(start);
  end.setUTCMonth(start.getUTCMonth() + 1, 0);
  start.setUTCDate(Math.min(day, end.getUTCDate()));
  return start.toISOString().slice(0, 10);
}
function suggestDates(index: number) {
  const row = plan.value[index];
  if (row) {
    row.endsOn = addMonths(row.startsOn, row.months);
    useNextStart(index);
  }
}
function useNextStart(index: number) {
  const row = plan.value[index];
  const following = plan.value[index + 1];
  if (row?.endsOn && following && !following.startsOn) {
    following.startsOn = row.endsOn;
    suggestDates(index + 1);
  }
}
function reschedule(rotation: GraduateRotation) {
  const { teamId, orgUnitId, leadId, startsOn, endsOn, title, months, outsideDepartment } =
    rotation;
  originalRotation.value = {
    teamId,
    orgUnitId,
    leadId,
    startsOn,
    endsOn,
    ...(outsideDepartment ? { outsideDepartment: true } : {}),
  };
  activeRotationId.value = rotation.id;
  plan.value = [
    {
      title,
      months,
      teamId,
      leadId,
      startsOn,
      endsOn,
      placementKind: outsideDepartment ? "outside" : "internal",
    },
  ];
  openEditor("reschedule");
}
function draftRotation(
  row: DraftRotation,
  requirePlacement: boolean
): GraduateRotationInput | undefined {
  const { startsOn, endsOn, leadId } = row;
  if (!startsOn || !endsOn || startsOn >= endsOn) return;
  if (row.placementKind === "outside")
    return leadId
      ? { teamId: null, orgUnitId: null, leadId, outsideDepartment: true, startsOn, endsOn }
      : undefined;
  const team = teams.value.find((item) => item.id === row.teamId);
  if (team && leadId)
    return { teamId: team.id, orgUnitId: team.orgUnitId, leadId, startsOn, endsOn };
  if (!requirePlacement && row.teamId === null && leadId === null)
    return { teamId: null, orgUnitId: null, leadId: null, startsOn, endsOn };
}
function confirmRotation(id: number, kind: "start" | "complete") {
  activeRotationId.value = id;
  openEditor(kind);
}
function openWithdrawal() {
  withdrawalReason.value = "";
  openEditor("withdraw");
}
function openPlacement() {
  finalTeamId.value = finalManagerId.value = null;
  openEditor("place");
}

function buildCommand(): GraduateCommand | undefined {
  const id = graduate.value?.id;
  switch (editor.value) {
    case "assign-induction-cohort":
      if (
        id &&
        id === inductionGraduateId.value &&
        canAssignInductionCohort.value &&
        cohortId.value !== null &&
        data.value?.cohorts.some((cohort) => cohort.id === cohortId.value)
      )
        return { kind: editor.value, id, inductionCohortId: cohortId.value };
      break;
    case "enrol":
      if (enrolEmployee.value && (!startInduction.value || cohortId.value))
        return {
          kind: "enrol",
          employeeId: enrolEmployee.value,
          ...(startInduction.value && cohortId.value ? { inductionCohortId: cohortId.value } : {}),
        };
      break;
    case "plan": {
      const selectedTemplate = enabledTemplates.value.find(
        (item) => item.id === planTemplateId.value
      );
      if (!id || !selectedTemplate || !plan.value.length) break;
      const rotations = plan.value.map((row, index) => draftRotation(row, index === 0));
      if (rotations.every((row) => row !== undefined))
        return {
          kind: "plan",
          id,
          templateId: selectedTemplate.id,
          revision: selectedTemplate.revision,
          rotations,
        };
      break;
    }
    case "reschedule": {
      const row = plan.value[0];
      const rotation = row && draftRotation(row, selectedRotation.value?.position === 1);
      if (id && activeRotationId.value && originalRotation.value && rotation)
        return {
          kind: "reschedule",
          id,
          rotationId: activeRotationId.value,
          expected: originalRotation.value,
          rotation,
        };
      break;
    }
    case "start":
    case "complete":
      if (id && activeRotationId.value)
        return { kind: editor.value, id, rotationId: activeRotationId.value };
      break;
    case "withdraw":
      if (id && canWithdraw.value && withdrawalReason.value.trim())
        return { kind: "withdraw", id, reason: withdrawalReason.value.trim() };
      break;
    case "place": {
      const team = teams.value.find((item) => item.id === finalTeamId.value);
      if (id && team && finalManagerId.value)
        return {
          kind: "place",
          id,
          placement: { teamId: team.id, orgUnitId: team.orgUnitId, leadId: finalManagerId.value },
        };
      break;
    }
  }
}
const valid = computed(() => !!buildCommand());
function submit() {
  const command = buildCommand();
  if (command)
    void save(command, (id) => {
      editor.value = null;
      if (command.kind === "enrol") {
        tab.value = "all";
        selectedId.value = id;
      }
    });
}
</script>

<style scoped>
:deep(tr.graduate-row-selected > td) {
  background-color: rgba(var(--v-theme-primary), 0.14);
}

:deep(tr.graduate-row-selected > td:first-child) {
  border-inline-start: 4px solid rgb(var(--v-theme-primary));
}

.graduate-record summary::-webkit-details-marker {
  display: none;
}
.graduate-record[open] > summary .v-icon {
  transform: rotate(180deg);
}
.record-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
  gap: 16px;
}
</style>
