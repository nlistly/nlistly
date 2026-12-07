<template>
  <notice-message v-if="error" type="error">{{ error }}</notice-message>
  <notice-message v-if="readError" type="warning">{{ readError }}</notice-message>
  <loading-indicator v-if="loading" />

  <section v-else-if="details" :aria-label="`Offer discussion for ${details.applicantName}`">
    <h3 class="text-title-medium">Offer discussion</h3>
    <v-alert
      v-if="details.workflowStateName === 'Rejected - Offer'"
      type="warning"
      variant="tonal"
      class="mb-3">
      <span class="text-high-emphasis">
        The candidate declined the offer. Their position was released. Consider other applicants in
        this RAR.
      </span>
    </v-alert>
    <p v-if="!details.events.length" class="text-body-medium text-medium-emphasis mb-3">
      No offer updates yet.
    </p>
    <article v-for="event in details.events" :key="event.id" class="mb-4">
      <div class="d-flex flex-wrap ga-2 align-center">
        <strong>{{ event.authorName }}</strong>
        <v-chip size="small">{{ labels[event.kind] }}</v-chip>
        <time class="text-body-small text-medium-emphasis" :datetime="event.createdAt">
          {{ new Date(event.createdAt).toLocaleString() }}
        </time>
      </div>
      <p class="offer-message mt-2">{{ event.body }}</p>
    </article>
    <template v-if="details.canManage && can('manage:applicants')">
      <v-textarea
        v-model="draft"
        label="Message or negotiation details"
        :maxlength="2000"
        counter="2000"
        :disabled="busy"
        auto-grow
        rows="3" />
      <div class="d-flex flex-wrap ga-2 mb-3">
        <v-btn :disabled="busy || !draft.trim()" @click="record('message')">Send message</v-btn>
        <v-btn v-if="canRecord" :disabled="busy || !draft.trim()" @click="record('negotiating')">
          Record negotiation
        </v-btn>
      </div>
      <template v-if="canRecord">
        <v-divider class="my-4" />
        <h3 class="text-title-medium mb-2">Record candidate response</h3>
        <div class="d-flex flex-wrap ga-2">
          <v-btn color="success" :disabled="busy" @click="confirmOutcome('accepted')">
            Candidate accepted
          </v-btn>
          <v-btn
            color="error"
            variant="outlined"
            :disabled="busy"
            @click="confirmOutcome('declined')">
            Candidate declined
          </v-btn>
        </div>
      </template>
      <p v-else class="text-body-small text-medium-emphasis">
        The recruiter records acceptance or decline. You can discuss terms here.
      </p>
    </template>
  </section>
  <confirm-dialog
    v-model="confirmationOpen"
    :title="pending === 'accepted' ? 'Confirm accepted offer' : 'Confirm declined offer'"
    :message="
      pending === 'accepted'
        ? 'Confirm that the candidate accepted. This moves the applicant to Hired and keeps their headcount position occupied.'
        : 'Confirm that the candidate declined. This moves the applicant to Rejected - Offer, releases the position and alerts the hiring manager to consider other applicants.'
    "
    :loading="busy"
    :disabled="pending === 'accepted' && !validStartDate"
    :error="error"
    @confirm="pending && record(pending)">
    <v-text-field
      v-if="pending === 'accepted'"
      v-model="employmentStartDate"
      label="Employment start date"
      type="date"
      required
      :disabled="busy"
      :error-messages="employmentStartDate && !validStartDate ? ['Enter a valid date.'] : []" />
  </confirm-dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch, onBeforeUnmount } from "vue";
import {
  canRecordOfferOutcome,
  isCalendarDate,
  type OfferDetails,
  type OfferEventInput,
  type OfferEventKind,
} from "@nlistly/shared";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
const props = withDefaults(defineProps<{ applicantId: number; active?: boolean }>(), {
  active: true,
});
const emit = defineEmits<{
  changed: [id: number];
  busy: [value: boolean];
  loaded: [details: OfferDetails];
  read: [id: number];
}>();
const { can, user, role, sessionRevision } = useCurrentUser();
const canRecord = computed(() => canRecordOfferOutcome(role.value));
const details = ref<OfferDetails | null>(null);
const error = ref("");
const readError = ref("");
const loading = ref(false);
const busy = ref(false);
const draft = ref("");
const pending = ref<"accepted" | "declined" | null>(null);
const employmentStartDate = ref("");
const validStartDate = computed(() => isCalendarDate(employmentStartDate.value));
function resetOutcome() {
  pending.value = null;
  employmentStartDate.value = "";
}
const confirmationOpen = computed({
  get: () => pending.value !== null,
  set: (open: boolean) => {
    if (!open && !busy.value) resetOutcome();
  },
});
let retry: OfferEventInput | null = null;
let generation = 0;
let readGeneration = 0;
const labels: Record<OfferEventKind, string> = {
  message: "Message",
  negotiating: "Negotiating",
  accepted: "Offer accepted",
  declined: "Offer declined",
};
async function load() {
  const visit = ++generation;
  details.value = null;
  error.value = "";
  draft.value = "";
  readError.value = "";
  busy.value = false;
  resetOutcome();
  retry = null;
  loading.value = true;
  await refresh(visit);
  if (visit === generation) loading.value = false;
}
async function refresh(visit: number) {
  const read = ++readGeneration;
  try {
    const response = await fetch(`/api/applicants/${props.applicantId}/offer`);
    const body = await response.json();
    if (visit !== generation || read !== readGeneration) return;
    if (!response.ok) {
      if ([401, 403, 404].includes(response.status)) {
        details.value = null;
        draft.value = "";
        resetOutcome();
        retry = null;
      }
      throw new Error(body.error ?? "Unable to load offer.");
    }
    details.value = body;
    emit("loaded", body as OfferDetails);
    error.value = "";
  } catch (e) {
    if (visit === generation && read === readGeneration)
      error.value = e instanceof Error ? e.message : "Unable to load offer.";
  }
}
function confirmOutcome(kind: "accepted" | "declined") {
  if (busy.value || !details.value?.canManage) return;
  error.value = "";
  if (pending.value !== kind) resetOutcome();
  pending.value = kind;
}
async function record(kind: OfferEventKind) {
  if (busy.value || !details.value?.canManage || !can("manage:applicants")) return;
  const body = draft.value.trim();
  if (kind !== "message" && !canRecord.value) return;
  if ((kind === "message" || kind === "negotiating") && !body) return;
  const date = kind === "accepted" ? employmentStartDate.value : undefined;
  if (kind === "accepted" && !isCalendarDate(date)) return;
  const visit = generation;
  const id = details.value.applicantId;
  ++readGeneration;
  if (
    !retry ||
    retry.kind !== kind ||
    retry.body !== body ||
    retry.plannedEmploymentStartDate !== date
  ) {
    const base = { body, requestId: crypto.randomUUID() };
    retry =
      kind === "accepted"
        ? { ...base, kind, plannedEmploymentStartDate: employmentStartDate.value }
        : { ...base, kind };
  }
  busy.value = true;
  error.value = "";
  try {
    const response = await fetch(`/api/applicants/${id}/offer/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(retry),
    });
    const result = await response.json();
    if (visit !== generation) return;
    if (!response.ok) throw new Error(result.error ?? "Unable to save offer update.");
    draft.value = "";
    resetOutcome();
    retry = null;
    // An acknowledged command is never replayed when its readback fails.
    if (kind === "accepted" || kind === "declined") {
      details.value = {
        ...details.value!,
        canManage: false,
        workflowStateName: kind === "accepted" ? "Hired" : "Rejected - Offer",
      };
    }
    await refresh(visit);
    if (visit === generation) emit("changed", id);
  } catch (e) {
    if (visit === generation)
      error.value = e instanceof Error ? e.message : "Unable to save offer update.";
  } finally {
    if (visit === generation) busy.value = false;
  }
}
watch(
  [
    () => props.applicantId,
    sessionRevision,
    () => user.value?.username,
    () => user.value?.employeeId,
    role,
  ],
  load,
  { immediate: true, flush: "sync" }
);
watch(
  [details, loading, () => props.active],
  async ([offer, isLoading, active]) => {
    const eventId = offer?.events.at(-1)?.id;
    if (!offer || isLoading || !active || !eventId) return;
    const visit = generation;
    await nextTick();
    if (visit !== generation) return;
    try {
      const response = await fetch(`/api/applicants/${offer.applicantId}/offer/read`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId }),
      });
      if (visit !== generation) return;
      if (!response.ok)
        throw new Error(
          "Unable to mark offer updates as read. Refresh the discussion to try again."
        );
      readError.value = "";
      emit("read", offer.applicantId);
    } catch {
      if (visit === generation)
        readError.value =
          "Unable to mark offer updates as read. Refresh the discussion to try again.";
    }
  },
  { flush: "post" }
);

onBeforeUnmount(() => {
  ++generation;
  emit("busy", false);
});

watch(busy, (value) => emit("busy", value), { flush: "sync" });
</script>

<style scoped>
.offer-message {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
