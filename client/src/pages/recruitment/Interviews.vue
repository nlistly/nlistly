<template>
  <page-header title="Interviews" :subtitle="subtitle" />
  <notice-message type="error" v-if="pageError">{{ pageError }}</notice-message>
  <loading-indicator v-if="loading" />

  <v-card v-else>
    <v-card-text>
      <v-row class="align-center" density="compact">
        <v-col cols="12" sm="3">
          <v-text-field
            v-model="filters.dateFrom"
            label="Date from"
            type="date"
            clearable
            density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-text-field
            v-model="filters.dateTo"
            label="Date to"
            type="date"
            clearable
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
          <v-text-field v-model="filters.applicant" label="Applicant" clearable density="compact" />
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
            v-model="filters.interviewType"
            :items="interviewTypeOptions"
            item-title="title"
            item-value="value"
            label="Interview Type"
            clearable
            multiple
            density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="filters.status"
            :items="statusOptions"
            item-title="title"
            item-value="value"
            label="Status"
            clearable
            multiple
            density="compact"
            data-test="status-filter" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="filters.panelMember"
            :items="panelMemberOptions"
            item-title="name"
            item-value="id"
            label="Panel member"
            clearable
            multiple
            density="compact" />
        </v-col>
      </v-row>
      <v-btn color="warning" size="small" @click="clearFilters">Clear filters</v-btn>
      <p class="text-medium-emphasis text-body-medium mx-0 my-3 pa-0">
        Showing {{ filteredData.length }} of {{ interviews.length }} interviews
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
          <td class="text-pre-line">
            {{ formatDate(item.scheduledAt) }}
          </td>
          <td>
            {{ item.locationName }}
            <br />
            {{ item.roomName }}
          </td>
          <td>{{ item.applicantFirstName }} {{ item.applicantLastName }}</td>
          <td>
            <v-btn v-if="canOpenRarBoard" size="small" color="primary" :to="`/rar/${item.rarId}`">
              {{ item.roleName ?? "(no role)" }}
            </v-btn>
            <v-chip v-else size="small">{{ item.roleName }}</v-chip>
          </td>
          <td>
            <v-chip
              size="small"
              :color="item.interviewType === 'technical' ? 'primary' : 'secondary'">
              {{ formatInterviewType(item.interviewType) }}
            </v-chip>
          </td>
          <td>
            <v-chip v-if="item.isComplete" size="small" color="success">
              <v-icon size="small" class="mr-1">mdi-check-all</v-icon>
              Complete
            </v-chip>
            <v-chip v-else-if="item.publishedCount > 0" size="small" color="warning">
              <v-icon size="small" class="mr-1">mdi-progress-clock</v-icon>
              {{ item.publishedCount }}/{{ item.panelMembers.length }} published
            </v-chip>
            <v-chip v-else size="small">
              <v-icon size="small" class="mr-1">mdi-pencil-outline</v-icon>
              In progress
            </v-chip>
          </td>
          <td>
            <v-chip
              v-for="member in item.panelMembers"
              :key="member.id"
              size="small"
              class="ma-1"
              :color="member.id === employeeId ? 'primary' : ''">
              {{ `${member.firstName} ${member.lastName}`.trim() }}
              <v-icon v-if="member.published" size="small" color="success" class="ml-1">
                mdi-check
              </v-icon>
            </v-chip>
            <span v-if="!item.panelMembers?.length" class="text-medium-emphasis">
              no panel members
            </span>
          </td>
          <td class="text-right text-no-wrap">
            <v-btn
              class="mr-1"
              size="small"
              color="primary"
              :disabled="!isOnPanel(item)"
              :to="isOnPanel(item) ? `/interviews/${item.id}` : undefined">
              <v-icon class="mr-1">mdi-eye</v-icon>
              View
            </v-btn>
            <interview-calendar-download
              :disabled="!(can('manage:interviews') || isOnPanel(item))"
              :interview-id="item.id" />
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
</template>

<script setup lang="ts">
import { ref, onMounted, computed } from "vue";
import { useRouter } from "vue-router";
import type { InterviewWithPanelMemberInfo } from "@nlistly/shared";
import { useCurrentUser, isPanelMember } from "@/composables/platform/useCurrentUser";
import { compareApplicantName, compareInterviewType } from "@/lib/common/tableSort";
import {
  COMPLETE_STATUS,
  IN_PROGRESS_STATUS,
  PUBLISHED_STATUS,
  emptyInterviewFilters,
  filterInterviews,
  type InterviewFilters,
} from "@/lib/recruitment/interviewFilter";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import InterviewCalendarDownload from "@/components/recruitment/InterviewCalendarDownload.vue";

const router = useRouter();
const { getMe, can, employeeId } = useCurrentUser();
const subtitle = computed(() =>
  can("manage:interviews")
    ? "Every interview across all recruitment requests."
    : "All your conducted and upcoming interviews."
);
const loading = ref(true);
const pageError = ref("");
const interviews = ref<InterviewWithPanelMemberInfo[]>([]);
const canOpenRarBoard = computed(() => can("manage:applicants"));

function isOnPanel(item: InterviewWithPanelMemberInfo) {
  return isPanelMember(employeeId.value, item.panelMembers);
}

type InterviewHeader =
  | { title: string; key: string }
  | {
      title: string;
      key: string;
      sortRaw: (a: InterviewWithPanelMemberInfo, b: InterviewWithPanelMemberInfo) => number;
    }
  | {
      title: string;
      key: string;
      sortable: false;
      fixed: "end";
      minWidth: string | number | undefined;
      maxWidth: string | number | undefined;
    };

const headers: InterviewHeader[] = [
  { title: "Date/Time", key: "scheduledAt", minWidth: "150px", maxWidth: "150px" },
  { title: "Location", key: "locationName", minWidth: "160px", maxWidth: "160px" },
  { title: "Applicant", key: "applicantName", sortRaw: compareApplicantName },
  { title: "Role", key: "roleName" },
  { title: "Interview Type", key: "interviewType", sortRaw: compareInterviewType },
  { title: "Status", key: "publishedCount" },
  { title: "Panel Members", key: "panelMembers" },
  {
    title: "Actions",
    key: "actions",
    sortable: false,
    fixed: "end",
    minWidth: "200px",
    maxWidth: "200px",
  },
];

const sortBy = ref<Array<{ key: string; order: "asc" | "desc" }>>([
  { key: "scheduledAt", order: "desc" },
]);

const filters = ref<InterviewFilters>(emptyInterviewFilters());

const locationNameOptions = computed(() =>
  [
    ...new Set(
      interviews.value.map((i) => i.locationName).filter((name): name is string => !!name)
    ),
  ].sort((a, b) => a.localeCompare(b))
);

const roleNameOptions = computed(() =>
  [
    ...new Set(interviews.value.map((i) => i.roleName).filter((name): name is string => !!name)),
  ].sort((a, b) => a.localeCompare(b))
);

const interviewTypeOptions = computed(() => {
  const types = [...new Set(interviews.value.map((i) => i.interviewType))].sort();
  return types.map((type) => ({ value: type, title: formatInterviewType(type) }));
});

const statusOptions = [
  { value: COMPLETE_STATUS, title: "Complete" },
  { value: PUBLISHED_STATUS, title: "Published" },
  { value: IN_PROGRESS_STATUS, title: "In progress" },
];

const panelMemberOptions = computed(() => {
  const names = new Map<number, string>();
  for (const interview of interviews.value) {
    for (const member of interview.panelMembers ?? []) {
      const name = `${member.firstName ?? ""} ${member.lastName ?? ""}`.trim();
      names.set(member.id, name || `#${member.id}`);
    }
  }
  return [...names.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
});

const filteredData = computed(() => filterInterviews(interviews.value, filters.value));

function clearFilters() {
  filters.value = emptyInterviewFilters();
}

onMounted(async () => {
  try {
    const me = await getMe();
    if (!me) {
      router.replace("/");
      return;
    }

    const response = await fetch("/api/interviews");
    if (response.ok) {
      interviews.value = await response.json();
    } else {
      pageError.value = "Unable to load interviews.";
      console.error("Failed to load interviews:", response.statusText);
    }
  } catch (error) {
    pageError.value = "Unable to load interviews.";
    console.error("Error loading interviews:", error);
  } finally {
    loading.value = false;
  }
});

const dateFormatter = new Intl.DateTimeFormat("en-AU", {
  weekday: "short",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const timeFormatter = new Intl.DateTimeFormat("en-AU", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

function formatDate(value: string): string {
  const date = new Date(value);
  return `${dateFormatter.format(date)}\n${timeFormatter.format(date)}`;
}

function formatInterviewType(type: string): string {
  if (type === "technical") return "Technical Interview";
  if (type === "soft-skills") return "Soft Skills Interview";
  return type;
}
</script>
