<template>
  <notice-message v-if="error" type="error">{{ error }}</notice-message>
  <loading-indicator v-if="loading" />
  <p v-else-if="!events.length && !error" class="text-body-medium text-medium-emphasis">
    No recorded changes.
  </p>
  <article v-for="event in events" :key="event.id" class="mb-4">
    <p class="text-body-medium font-weight-medium">{{ summary(event) }}</p>
    <p class="text-body-small text-medium-emphasis">
      {{ `${event.changedBy} · ${formatTime(event.changedAt)}` }}
    </p>
  </article>
</template>

<script setup lang="ts">
import { ref, watch, onBeforeUnmount } from "vue";
import type { ApplicantHistoryEvent, WorkflowOptions } from "@nlistly/shared";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
const props = defineProps<{ applicantId: number; states: WorkflowOptions["states"] }>();
const { user, role, sessionRevision } = useCurrentUser();
const events = ref<ApplicantHistoryEvent[]>([]);
const loading = ref(false);
const error = ref("");
let generation = 0;
const formatTime = (value: string) =>
  Number.isNaN(Date.parse(value)) ? "Unknown time" : new Date(value).toLocaleString();
function stateName(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.workflowState === "string") return record.workflowState;
  return props.states.find((state) => state.id === record.workflowStateId)?.name;
}
function summary(event: ApplicantHistoryEvent) {
  if (event.action === "workflow_state_changed") {
    const before = stateName(event.details?.before),
      after = stateName(event.details?.after);
    return before && after
      ? `Moved from ${before} to ${after}`
      : `Changed to ${after ?? "a new stage"}`;
  }
  if (event.action === "created") return "Added to this recruitment";
  if (String(event.action) === "offer_updated") return "Offer discussion updated";
  return event.action === "deleted" ? "Application removed" : "Application details updated";
}
watch(
  [
    () => props.applicantId,
    sessionRevision,
    () => user.value?.username,
    () => user.value?.employeeId,
    role,
  ],
  async () => {
    const visit = ++generation;
    events.value = [];
    error.value = "";
    loading.value = true;
    try {
      const response = await fetch(`/api/applicants/${props.applicantId}/history`);
      const body = await response.json();
      if (visit !== generation) return;
      if (!response.ok) throw new Error(body.error ?? "Unable to load applicant history.");
      events.value = [...body].reverse();
    } catch (e) {
      if (visit === generation)
        error.value = e instanceof Error ? e.message : "Unable to load applicant history.";
    } finally {
      if (visit === generation) loading.value = false;
    }
  },
  { immediate: true, flush: "sync" }
);
onBeforeUnmount(() => {
  ++generation;
});
</script>
