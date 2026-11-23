<template>
  <notice-message v-if="!current" type="info">
    Refresh capability access before viewing reviews.
  </notice-message>
  <notice-message v-if="error" type="error">{{ error }}</notice-message>
  <loading-indicator v-if="loading" />

  <v-card v-else-if="current">
    <template #title>{{ title }}</template>
    <template #append>
      <v-btn v-if="workspace === 'personal'" color="primary" size="small" to="/capability/me">
        Start a review
      </v-btn>
    </template>
    <v-card-text>
      <p class="mb-4 text-body-medium text-medium-emphasis">
        {{ description }}
      </p>
      <v-row class="mb-0" density="compact">
        <v-col cols="12" sm="5">
          <v-text-field
            v-model="search"
            label="Search reviews"
            clearable
            density="compact"
            variant="outlined" />
        </v-col>
        <v-col cols="12" sm="4">
          <v-select
            v-model="view"
            label="Review view"
            :items="viewOptions"
            item-title="title"
            item-value="value"
            density="compact"
            variant="outlined" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="status"
            label="Review status"
            :items="statusOptions"
            item-title="title"
            item-value="value"
            density="compact"
            variant="outlined" />
        </v-col>
      </v-row>
      <p class="text-medium-emphasis mt-2">
        Showing {{ visible.length }} of {{ scoped.length }}
        {{ workspace === "personal" ? "personal" : "assigned" }} reviews
      </p>
    </v-card-text>
    <div class="overflow-x-auto">
      <v-data-table
        v-model:sort-by="sortBy"
        :headers="headers"
        :items="visible"
        :items-per-page="10"
        item-value="id">
        <template #item="{ item }">
          <tr>
            <td class="text-wrap capability-wrap">{{ participantName(item.subject) }}</td>
            <td class="text-wrap capability-wrap">
              {{ item.competencyName }}
              <p class="text-medium-emphasis mt-2">{{ item.disciplineName }}</p>
            </td>
            <td class="text-wrap capability-wrap">
              <capability-status :state="item.state" />
            </td>
            <td class="text-wrap capability-wrap">{{ nextActor(item) }}</td>
            <td class="text-wrap capability-wrap">
              <v-btn
                variant="tonal"
                color="primary"
                size="small"
                :to="capabilityReviewLink(item.id, workspace)"
                :aria-label="`Open review ${item.id} for ${item.subject.firstName} ${item.subject.lastName}`">
                {{ actionLabel(item) }}
              </v-btn>
            </td>
          </tr>
        </template>
        <template #no-data>
          <div class="pa-6">
            <p>
              {{
                view === "attention" && !search && status === "all"
                  ? "Nothing needs your attention right now."
                  : "No reviews match your filters."
              }}
            </p>
            <p class="text-medium-emphasis mb-3">
              Use In progress for ongoing reviews or History for completed reviews.
            </p>
            <v-btn variant="text" @click="clearFilters">Clear filters</v-btn>
          </div>
        </template>
      </v-data-table>
    </div>
  </v-card>
  <nav
    v-if="current && workspace === 'personal'"
    class="d-flex flex-wrap ga-2 mt-4"
    aria-label="Other review responsibilities">
    <v-btn
      v-if="reviews.some((r) => r.reviewerEmployeeId === capability?.context.value?.employeeId)"
      to="/capability/team"
      variant="text">
      Reviews assigned to me
    </v-btn>
    <v-btn
      v-if="reviews.some((r) => r.approverEmployeeId === capability?.context.value?.employeeId)"
      to="/capability/discipline"
      variant="text">
      My approval reviews
    </v-btn>
  </nav>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute } from "vue-router";
import type { CapabilityReviewSummary, ReviewState } from "@nlistly/shared";
import {
  capabilityRequest,
  capabilityError,
  useCapability,
} from "@/composables/capability/useCapability";

import {
  participantName,
  reviewStateLabels,
  reviewStates,
  routingLabels,
} from "@/lib/capability/capabilityDisplay";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import CapabilityStatus from "@/components/capability/CapabilityStatus.vue";
import {
  capabilityWorkspace,
  capabilityReviewLink,
  reviewComplete,
  reviewInWorkspace,
  reviewNeedsAttention,
  reviewActionLabel,
} from "@/lib/capability/capabilityWorkspace";

const capability = useCapability();
const route = useRoute();
const workspace = computed(() => capabilityWorkspace(route.path));
const current = computed(() => !!capability?.contextCurrent.value);
const title = computed(() =>
  workspace.value === "manager"
    ? "Reviews to assess"
    : workspace.value === "lead"
      ? "Review decisions"
      : "My reviews"
);
const description = computed(() =>
  workspace.value === "manager"
    ? "Assessments waiting for you"
    : workspace.value === "lead"
      ? "Decisions and routing issues waiting for you."
      : "Continue your self-assessments, follow their progress, or revisit completed reviews."
);
const sortBy = ref([{ key: "competencyName", order: "asc" as const }]);

const reviews = ref<CapabilityReviewSummary[]>([]);
const loading = ref(false);
const error = ref("");
const search = ref<string | null>("");
const view = ref("attention");
const status = ref<ReviewState | "all">("all");
const viewOptions = [
  { title: "Needs attention", value: "attention" },
  { title: "In progress", value: "progress" },
  { title: "History", value: "history" },
  { title: "All reviews", value: "all" },
];
const statusOptions = [
  { title: "All statuses", value: "all" },
  ...reviewStates.map((value) => ({ title: reviewStateLabels[value], value })),
];
const headers = [
  { title: "Employee", key: "subject.lastName" },
  { title: "Qualification", key: "competencyName" },
  { title: "Status", key: "state" },
  { title: "Next step", key: "nextActor", sortable: false },
  { title: "Actions", key: "actions", sortable: false },
];
const scoped = computed(() => {
  const actor = capability?.context.value;
  return actor && current.value
    ? reviews.value.filter((review) => reviewInWorkspace(review, workspace.value, actor))
    : [];
});
const visible = computed(() =>
  scoped.value.filter((review) => {
    const actor = capability?.context.value;
    const query = (search.value ?? "").toLowerCase();
    return (
      (status.value === "all" || review.state === status.value) &&
      `${review.competencyName} ${review.disciplineName} ${participantName(review.subject)}`
        .toLowerCase()
        .includes(query) &&
      (view.value === "all" ||
        (view.value === "attention" &&
          actor &&
          reviewNeedsAttention(review, workspace.value, actor)) ||
        (view.value === "progress" && !reviewComplete(review)) ||
        (view.value === "history" && reviewComplete(review)))
    );
  })
);
function nextActor(review: CapabilityReviewSummary) {
  if (review.routingBlockers.length && !reviewComplete(review))
    return review.routingBlockers.map((code) => routingLabels[code]).join("; ");
  return review.nextActor === "subject"
    ? `Self-assessment · ${participantName(review.subject)}`
    : review.nextActor === "reviewer"
      ? `Reviewer · ${participantName(review.reviewer)}`
      : review.nextActor === "approver"
        ? `Decision · ${participantName(review.approver)}`
        : review.nextActor === "routing"
          ? "Resolve routing"
          : "Complete";
}
function actionLabel(review: CapabilityReviewSummary) {
  const actor = capability?.context.value;
  return actor ? reviewActionLabel(review, workspace.value, actor) : "View review";
}
function clearFilters() {
  search.value = "";
  view.value = "attention";
  status.value = "all";
}
let generation = 0;
async function load() {
  const request = ++generation;
  reviews.value = [];
  if (!current.value) {
    loading.value = false;
    return;
  }
  loading.value = true;
  error.value = "";
  try {
    const result = await capabilityRequest<CapabilityReviewSummary[]>("/reviews");
    if (request === generation && current.value) reviews.value = result;
  } catch (cause) {
    if (request === generation) error.value = capabilityError(cause);
  } finally {
    if (request === generation) loading.value = false;
  }
}
watch(workspace, clearFilters);
watch(
  [
    current,
    () => capability?.context.value?.employeeId,
    () => capability?.context.value?.disciplineIds.join(","),
    workspace,
  ],
  load,
  { immediate: true }
);
onBeforeUnmount(() => {
  generation++;
});
</script>
