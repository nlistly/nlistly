<template>
  <v-dialog
    :model-value="true"
    max-width="720"
    scrollable
    aria-labelledby="rar-info-title"
    @update:model-value="!$event && close()">
    <v-card>
      <v-card-title id="rar-info-title">RAR Info</v-card-title>
      <v-card-text>
        <loading-indicator v-if="loading" />
        <template v-else-if="errorMessage">
          <notice-message type="error">{{ errorMessage }}</notice-message>
          <v-btn v-if="validId" size="small" variant="tonal" @click="loadSummary()">Retry</v-btn>
        </template>
        <dl v-else-if="summary">
          <div v-for="field in fields" :key="field.label" class="mb-4">
            <dt class="text-body-small text-medium-emphasis">{{ field.label }}</dt>
            <dd class="ma-0 text-body-large">{{ field.value }}</dd>
          </div>
        </dl>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" data-test="rar-info-close" @click="close">Close</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { carryHomeActionContext } from "@/lib/home/homeActionNavigation";
import type { InterviewJobSummary } from "@nlistly/shared";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";

const route = useRoute();
const router = useRouter();
const props = defineProps<{ interviewId?: string }>();
const emit = defineEmits<{ close: [] }>();
const { getMe } = useCurrentUser();
const sourceId = computed(() => props.interviewId ?? route.params.id);
const validId = computed(
  () =>
    typeof sourceId.value === "string" &&
    /^[1-9][0-9]*$/.test(sourceId.value) &&
    Number.isSafeInteger(Number(sourceId.value))
);
const loading = ref(true);
const summary = ref<InterviewJobSummary | null>(null);
const errorMessage = ref("");
let generation = 0;
let controller: AbortController | undefined;
const fields = computed(() =>
  summary.value
    ? [
        { label: "REQ", value: summary.value.req ?? "Not assigned" },
        { label: "Role", value: summary.value.roleName },
        { label: "Role title", value: summary.value.roleTitle },
        { label: "Department", value: summary.value.departmentName },
        { label: "Work location", value: summary.value.locationName },
        { label: "RAR status", value: summary.value.statusName },
        { label: "Requested headcount", value: summary.value.quantity },
      ]
    : []
);

function close() {
  emit("close");
  if (props.interviewId === undefined)
    void router.replace(
      carryHomeActionContext(validId.value ? `/interviews/${sourceId.value}` : "/interviews", route)
    );
}

async function loadSummary() {
  const request = ++generation;
  controller?.abort();
  controller = new AbortController();
  const signal = controller.signal;
  const interviewId = sourceId.value;
  loading.value = true;
  summary.value = null;
  errorMessage.value = "";
  try {
    const me = await getMe();
    if (request !== generation || !me) return;
    if (!validId.value) {
      errorMessage.value = "Invalid interview identifier.";
      return;
    }
    const response = await fetch(`/api/interviews/${interviewId}/job-summary`, { signal });
    if (request !== generation) return;
    if (response.ok) {
      const result = await response.json();
      if (request === generation) summary.value = result;
    } else
      errorMessage.value =
        response.status === 404
          ? "RAR Info not found or no longer available to your panel."
          : "Unable to load RAR Info.";
  } catch {
    if (request === generation) errorMessage.value = "Unable to load RAR Info.";
  } finally {
    if (request === generation) loading.value = false;
  }
}
watch(sourceId, loadSummary, { immediate: true });
onBeforeUnmount(() => {
  ++generation;
  controller?.abort();
});
</script>
