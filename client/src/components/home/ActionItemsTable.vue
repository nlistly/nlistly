<template>
  <loading-indicator v-if="loading" />

  <notice-message type="error" v-else-if="errorMessage">
    {{ errorMessage }}
  </notice-message>

  <action-items-empty-state v-else-if="rows.length === 0" />

  <HomeActionDetailTable
    v-else-if="action.id === graduateEnrolmentAction.id"
    :title="`${rows.length} graduate${rows.length === 1 ? '' : 's'} to enrol`"
    hint="Open a graduate to complete the outstanding enrolment tasks."
    :headers="graduateEnrolmentHeaders"
    :items="graduateEnrolments"
    item-value="graduateId">
    <template #item="{ item }">
      <tr>
        <td>{{ item.graduateName }}</td>
        <td>{{ item.needs.map((need) => graduateEnrolmentLabels[need]).join(" · ") }}</td>
        <td>
          <v-btn
            size="small"
            color="primary"
            variant="tonal"
            prepend-icon="mdi-arrow-right"
            :to="homeActionTargetUrl(`/graduates?graduate=${item.graduateId}`, context)">
            Open graduate
          </v-btn>
        </td>
      </tr>
    </template>
  </HomeActionDetailTable>

  <HomeActionDetailTable
    v-else-if="
      action.id === graduatePlacementAction.id || action.id === graduateUpcomingRotationsAction.id
    "
    :title="rotationListTitle"
    :hint="actionHint"
    :headers="graduatePlacementHeaders"
    :items="graduatePlacements"
    item-value="rotationId">
    <template #item="{ item }">
      <tr>
        <td>{{ item.graduateName }}</td>
        <td>{{ item.title }}</td>
        <td>{{ item.startsOn }}</td>
        <td>
          <v-btn
            size="small"
            color="primary"
            variant="tonal"
            prepend-icon="mdi-arrow-right"
            :to="
              homeActionTargetUrl(
                `/graduates?graduate=${item.graduateId}#rotation-${item.rotationId}`,
                context
              )
            ">
            Open rotation
          </v-btn>
        </td>
      </tr>
    </template>
  </HomeActionDetailTable>

  <HomeActionDetailTable
    v-else-if="action.id === 'induction-work'"
    :title="`${rows.length} induction${rows.length === 1 ? '' : 's'} with pending tasks`"
    hint="Open an induction to review its outstanding checklist tasks."
    :headers="inductionHeaders"
    :items="inductionRows"
    item-value="id">
    <template #item="{ item }">
      <tr>
        <td>{{ item.starterName }}</td>
        <td>{{ item.plannedEmploymentStartDate ?? "Not set" }}</td>
        <td>{{ item.plannedInductionStartDate ?? "Not set" }}</td>
        <td>{{ item.pendingCount }} pending</td>
        <td>
          <v-btn
            size="small"
            color="primary"
            variant="tonal"
            prepend-icon="mdi-arrow-right"
            :to="`/induction/${item.id}`">
            Open checklist
          </v-btn>
        </td>
      </tr>
    </template>
  </HomeActionDetailTable>

  <HomeActionDetailTable
    v-else-if="kind === 'schedule'"
    :title="candidateListTitle"
    :hint="actionHint"
    :headers="scheduleHeaders"
    :items="scheduleRows"
    item-value="applicantId">
    <template #item="{ item }">
      <tr>
        <td>{{ fullName(item.firstName, item.lastName) }}</td>
        <td>{{ item.rarReq ?? "(no req)" }}</td>
        <td>{{ item.roleName ?? "(no role)" }}</td>
        <td>{{ item.workflowStateName ?? "(no state)" }}</td>
        <td>
          <v-btn
            size="small"
            color="primary"
            variant="tonal"
            prepend-icon="mdi-arrow-right"
            :to="homeActionTargetUrl(candidateRowLink(item), context, action.id)">
            {{ candidateActionLabel }}
          </v-btn>
        </td>
      </tr>
    </template>
  </HomeActionDetailTable>

  <HomeActionDetailTable
    v-else-if="kind === 'applicant'"
    :title="`${rows.length} RAR${rows.length === 1 ? '' : 's'} awaiting your action`"
    :hint="actionHint"
    :headers="applicantHeaders"
    :items="applicantRows"
    item-value="id">
    <template #item="{ item }">
      <tr>
        <td>{{ item.rarReq ?? "(no req)" }}</td>
        <td>{{ item.roleName ?? "(no role)" }}</td>
        <td>
          <v-chip size="small" :color="item.statusColor || 'grey'" variant="outlined">
            {{ item.statusName ?? "(no status)" }}
          </v-chip>
        </td>
        <td>{{ item.applicantCount }}</td>
        <td>
          <v-btn
            size="small"
            color="primary"
            variant="tonal"
            prepend-icon="mdi-arrow-right"
            :to="homeActionTargetUrl(applicantRowLink(item.id), context, action.id)">
            {{ applicantActionLabel }}
          </v-btn>
        </td>
      </tr>
    </template>
  </HomeActionDetailTable>

  <HomeActionDetailTable
    v-else
    :title="`${rows.length} awaiting your action`"
    :hint="actionHint"
    :headers="interviewHeaders"
    :items="interviewRows"
    item-value="id">
    <template #item="{ item }">
      <tr>
        <td>{{ formatDate(item.scheduledAt) }}</td>
        <td>{{ item.locationName ?? "-" }} · Room {{ item.roomName }}</td>
        <td>{{ fullName(item.firstName, item.lastName) }}</td>
        <td>{{ item.roleName ?? "(no role)" }}</td>
        <td>
          <v-chip size="small" color="primary" variant="outlined">
            {{ formatInterviewType(item.interviewType) }}
          </v-chip>
        </td>
        <td v-if="action.id === 'publish-notes'">
          <v-chip
            v-if="action.id === 'publish-notes' && item.mineUnpublished"
            size="small"
            color="warning"
            variant="tonal"
            class="mr-1">
            <v-icon size="small" class="mr-1">mdi-sync</v-icon>
            Notes unpublished
          </v-chip>
        </td>
        <td>
          <v-btn
            size="small"
            color="primary"
            variant="tonal"
            prepend-icon="mdi-arrow-right"
            :to="homeActionTargetUrl(rowLink(item), context, action.id)">
            {{ interviewActionLabel }}
          </v-btn>
        </td>
      </tr>
    </template>
  </HomeActionDetailTable>
</template>

<script setup lang="ts">
import { computed } from "vue";
import type { DataTableHeader } from "vuetify";
import type {
  HomeAction,
  HomeActionInductionItem,
  HomeActionContext,
  GraduateEnrolmentItem,
  GraduatePlacementReminder,
  HomeActionApplicantItem,
  HomeActionInterviewItem,
  HomeActionScheduleItem,
} from "@nlistly/shared";
import {
  graduateEnrolmentAction,
  graduatePlacementAction,
  graduateUpcomingRotationsAction,
} from "@nlistly/shared";
import LoadingIndicator from "../common/LoadingIndicator.vue";
import NoticeMessage from "../common/NoticeMessage.vue";
import ActionItemsEmptyState from "./ActionItemsEmptyState.vue";
import HomeActionDetailTable from "./HomeActionDetailTable.vue";
import { homeActionTargetUrl } from "@/lib/home/homeActionNavigation";

const props = withDefaults(
  defineProps<{
    action: HomeAction;
    context?: HomeActionContext;
    loading: boolean;
    errorMessage: string | null;
    items:
      | HomeActionApplicantItem[]
      | HomeActionInterviewItem[]
      | HomeActionScheduleItem[]
      | HomeActionInductionItem[]
      | GraduateEnrolmentItem[]
      | GraduatePlacementReminder[]
      | null;
  }>(),
  { items: null, context: "visible" }
);
const graduateEnrolments = computed(() => (props.items ?? []) as GraduateEnrolmentItem[]);
const graduateEnrolmentHeaders: DataTableHeader<GraduateEnrolmentItem>[] = [
  { title: "Graduate", key: "graduateName" },
  { title: "Outstanding work", key: "needs", sortable: false },
  { title: "Action", key: "action", sortable: false, fixed: "end" },
];
const graduateEnrolmentLabels = {
  "employee-link": "Link to an active employee",
  programme: "Assign programme",
  induction: "Enrol into induction",
} satisfies Record<GraduateEnrolmentItem["needs"][number], string>;
const graduatePlacements = computed(() => (props.items ?? []) as GraduatePlacementReminder[]);
const graduatePlacementHeaders: DataTableHeader<GraduatePlacementReminder>[] = [
  { title: "Graduate", key: "graduateName" },
  { title: "Rotation", key: "title" },
  { title: "Planned start", key: "startsOn" },
  { title: "Action", key: "action", sortable: false, fixed: "end" },
];
const inductionRows = computed(() => (props.items ?? []) as HomeActionInductionItem[]);

const actionHint = computed(() => {
  switch (props.action.id) {
    case graduatePlacementAction.id:
      return "Open a rotation to assign its placement.";
    case graduateUpcomingRotationsAction.id:
      return "Review the placement and planned start date for each upcoming rotation.";
    case "screen-cvs":
      return "Review these CVs and record your screen decision to move them on.";
    case "schedule-interviews":
      return "These applicants have passed the screen - book a date and panel for each.";
    case "offer-applicants":
      return "Record acceptance, discuss negotiations with the hiring manager, or close a declined offer.";
    case "offer-updates":
      return "Read the latest offer discussion or outcome. For declined offers, consider other applicants in the RAR.";
    case "upcoming-interviews":
      return "These are on the calendar. Open one to prepare and add your notes.";
    case "publish-notes":
      return "The interview is over but your notes aren't finalised yet - publish them so the panel is complete.";
    case "review-results":
      return "The interview is ready for review; make the proceed / not-proceed call.";
    case "final-assessments":
      return "These applicants cleared the interviews - review them and pick who gets an offer.";
    default:
      return "";
  }
});

const kind = computed<"applicant" | "interview" | "schedule">(() =>
  props.action.id === "screen-cvs" || props.action.id === "final-assessments"
    ? "applicant"
    : ["schedule-interviews", "offer-applicants", "offer-updates"].includes(props.action.id)
      ? "schedule"
      : "interview"
);

const rotationListTitle = computed(() => {
  const count = graduatePlacements.value.length;
  const rotations = count === 1 ? "rotation" : "rotations";
  return props.action.id === graduatePlacementAction.id
    ? `${count} ${rotations} awaiting placement`
    : `${count} upcoming ${rotations}`;
});

const candidateListTitle = computed(() =>
  props.action.id === "offer-updates"
    ? `${rows.value.length} applicant${rows.value.length === 1 ? "" : "s"} with offer updates`
    : props.action.id === "offer-applicants"
      ? `${rows.value.length} applicant${rows.value.length === 1 ? "" : "s"} at offer`
      : `${rows.value.length} applicant${rows.value.length === 1 ? "" : "s"} to schedule`
);

const candidateActionLabel = computed(() =>
  props.action.id === "offer-applicants"
    ? "Manage offer"
    : props.action.id === "offer-updates"
      ? "Read update"
      : "Schedule"
);

function candidateRowLink(item: HomeActionScheduleItem): string {
  if (["offer-applicants", "offer-updates"].includes(props.action.id))
    return `/hiring-decisions/${item.rarId}?applicantId=${item.applicantId}#${props.action.id}`;
  return `/rar/${item.rarId}?applicantId=${item.applicantId}`;
}

const applicantActionLabel = computed(() =>
  props.action.id === "schedule-interviews"
    ? "Schedule"
    : props.action.id === "final-assessments"
      ? "Review"
      : "Screen CV"
);

const applicantRowLink = computed(
  () => (id: number) =>
    props.action.id === "final-assessments"
      ? `/hiring-decisions/${id}#final-assessments`
      : `/rar/${id}`
);

const interviewActionLabel = computed(() =>
  props.action.id === "upcoming-interviews"
    ? "Open"
    : props.action.id === "publish-notes"
      ? "Publish notes"
      : "Review"
);

const reviewRow = computed(() => props.action.id === "review-results");

function rowLink(item: HomeActionInterviewItem): string {
  if (reviewRow.value) {
    const type = item.interviewType === "soft-skills" ? "soft-skills" : "technical";
    return `/interview-review/${type}/${item.applicantId}`;
  }
  return `/interviews/${item.id}`;
}

const applicantRows = computed<HomeActionApplicantItem[]>(() =>
  kind.value === "applicant" ? ((props.items as HomeActionApplicantItem[] | null) ?? []) : []
);

const interviewRows = computed<HomeActionInterviewItem[]>(() =>
  kind.value === "interview" ? ((props.items as HomeActionInterviewItem[] | null) ?? []) : []
);

const scheduleRows = computed<HomeActionScheduleItem[]>(() =>
  kind.value === "schedule" ? ((props.items as HomeActionScheduleItem[] | null) ?? []) : []
);

const rows = computed(() => props.items ?? []);
const inductionHeaders: DataTableHeader<HomeActionInductionItem>[] = [
  { title: "Member", key: "starterName" },
  { title: "Employment start date", key: "plannedEmploymentStartDate" },
  { title: "Induction start date", key: "plannedInductionStartDate" },
  { title: "Outstanding actions", key: "pendingCount" },
  { title: "Action", key: "action", sortable: false, fixed: "end" },
];

const scheduleHeaders: DataTableHeader<HomeActionScheduleItem>[] = [
  { title: "Applicant", key: "firstName" },
  { title: "RAR", key: "rarReq" },
  { title: "Role", key: "roleName" },
  { title: "State", key: "workflowStateName" },
  { title: "Action", key: "action", sortable: false, fixed: "end" },
];

const applicantHeaders: DataTableHeader<HomeActionApplicantItem>[] = [
  { title: "RAR", key: "rarReq" },
  { title: "Role", key: "roleName" },
  { title: "State", key: "statusName" },
  { title: "Applicants", key: "applicantCount" },
  { title: "Action", key: "action", sortable: false, fixed: "end" },
];

// Only publish-notes has status content; omit the empty column for other actions.
const interviewHeaders = computed<DataTableHeader<HomeActionInterviewItem>[]>(() => [
  { title: "Date/Time", key: "scheduledAt" },
  { title: "Location", key: "locationName" },
  { title: "Applicant", key: "name" },
  { title: "Role", key: "roleName" },
  { title: "Type", key: "interviewType" },
  ...(props.action.id === "publish-notes"
    ? [{ title: "Status", key: "status", sortable: false }]
    : []),
  { title: "Action", key: "action", sortable: false, fixed: "end" },
]);

function fullName(first: string | null, last: string | null): string {
  return `${first ?? ""} ${last ?? ""}`.trim() || "(unknown)";
}
function formatDate(value: string): string {
  return new Date(value).toLocaleString(undefined, {
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}
function formatInterviewType(value: string | null): string {
  if (!value) return "(untyped)";
  return value
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
</script>
