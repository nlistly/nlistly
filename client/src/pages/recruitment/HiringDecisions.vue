<template>
  <page-header
    title="Hiring decisions"
    :subtitle="
      selectedRar
        ? `${selectedRar.roleName ?? 'Recruitment'} in ${selectedRar.locationName ?? 'this location'}`
        : 'Final assessment, positions and offer discussion.'
    " />
  <notice-message v-if="pageError" type="error">{{ pageError }}</notice-message>
  <loading-indicator v-if="isLoading" />

  <template v-else-if="selectedRar">
    <div class="d-flex flex-wrap align-center ga-2 mb-4">
      <v-btn size="small" prepend-icon="mdi-arrow-left" :to="homeLink">Home</v-btn>
      <v-btn size="small" :to="`/rar/${rarId}`">Applicant board</v-btn>
    </div>
    <v-card class="mb-4">
      <v-card-text class="d-flex flex-wrap align-center ga-3 py-3">
        <v-chip :color="selectedRar.statusColor || 'grey'">{{ selectedRar.statusName }}</v-chip>
        <requisition-identifier
          kind="rar"
          :identifier="selectedRar.link"
          :template="rarOptions.requisitionLinks?.rar" />
        <requisition-identifier
          kind="req"
          :identifier="selectedRar.req"
          :template="rarOptions.requisitionLinks?.req" />
        <span>{{ `${selectedRar.quantity} positions` }}</span>
        <v-spacer />
        <v-chip color="success" variant="tonal">{{ `${hired.length} hired` }}</v-chip>
        <v-chip color="info" variant="tonal">{{ `${atOffer.length} at offer` }}</v-chip>
        <v-chip color="primary" variant="tonal">{{ `${available} available` }}</v-chip>
      </v-card-text>
      <v-card-text v-if="selectedRar.why" class="pt-0 text-body-small text-medium-emphasis">
        {{ selectedRar.why }}
      </v-card-text>
    </v-card>

    <notice-message v-if="closedOffers.length && available" type="warning" class="mb-4">
      <div class="text-high-emphasis">
        {{
          `A declined offer has released a position. ${available} position${available === 1 ? " is" : "s are"} available.`
        }}
        <v-btn
          v-if="canSelect"
          size="small"
          variant="text"
          color="primary"
          :disabled="busy || !finalists.length"
          @click="selectCandidate(finalists[0]!)">
          Review shortlist
        </v-btn>
        <span v-else>The hiring manager can select a replacement.</span>
      </div>
    </notice-message>
    <notice-message v-if="moveError" type="error" class="mb-3">{{ moveError }}</notice-message>
    <notice-message v-if="successMessage" type="success" class="mb-3">
      {{ successMessage }}
    </notice-message>

    <div class="handover-board">
      <div v-if="isDesktop || !selected" class="handover-lanes" data-test="handover-lanes">
        <section data-test="assessment-lane" aria-label="Final assessment">
          <div class="d-flex align-center justify-space-between ga-2 mb-3">
            <h2 class="text-title-large">Final assessment</h2>
            <v-chip size="small" color="primary" variant="tonal">{{ finalists.length }}</v-chip>
          </div>
          <p v-if="!finalists.length" class="text-body-medium text-medium-emphasis py-4">
            No applicants are in final assessment on this RAR.
          </p>
          <div
            v-for="applicant in finalists"
            :key="applicant.id"
            class="mb-4"
            :data-test="`fa-${applicant.id}`">
            <applicant-card
              :applicant="applicant"
              :stage-name="FINAL_ASSESSMENT_STATE"
              :chips="[]"
              :scores="{
                technical: applicant.technicalAverage,
                softSkills: applicant.softSkillsAverage,
              }"
              :dragging="dragged?.id === applicant.id"
              :draggable="canSelect && !busy"
              :aria-pressed="selected?.id === applicant.id"
              :aria-disabled="busy"
              @open="selectCandidate(applicant)"
              @dragstart="startDragging(applicant)"
              @dragend="endDragging">
              <template v-if="canSelect" #actions>
                <v-btn
                  size="small"
                  color="primary"
                  :disabled="!canOffer(applicant)"
                  :loading="movingId === applicant.id"
                  @click="prepareOffer(applicant)">
                  Select for offer
                </v-btn>
              </template>
            </applicant-card>
          </div>
        </section>

        <section data-test="positions-lane" aria-label="Positions">
          <div class="d-flex align-center justify-space-between ga-2 mb-3">
            <h2 class="text-title-large">Positions</h2>
            <v-chip size="small" variant="tonal">{{ `${occupied.length} / ${slotCount}` }}</v-chip>
          </div>
          <div
            v-for="slot in slots"
            :key="slot.index"
            class="mb-3"
            :data-test="`slot-${slot.index}`"
            @dragover.prevent="hoverSlot(slot)"
            @dragleave="dropSlot = null"
            @drop.prevent="dropOnSlot(slot)">
            <div class="text-body-small text-medium-emphasis mb-1">
              {{ `Position ${slot.index + 1}` }}
            </div>

            <v-card
              v-if="slot.applicant"
              :variant="selected?.id === slot.applicant.id ? 'tonal' : 'flat'"
              :color="selected?.id === slot.applicant.id ? 'primary' : undefined"
              class="slot-score-control pa-3"
              role="button"
              tabindex="0"
              :aria-label="`Open hiring details for ${fullName(slot.applicant)}`"
              :aria-pressed="selected?.id === slot.applicant.id"
              :aria-disabled="busy"
              @click="selectCandidate(slot.applicant)"
              @keydown.enter.prevent="selectCandidate(slot.applicant)"
              @keydown.space.prevent="selectCandidate(slot.applicant)">
              <div class="d-flex align-center ga-2">
                <v-avatar size="32" color="primary">{{ initials(slot.applicant) }}</v-avatar>
                <strong class="candidate-name">{{ fullName(slot.applicant) }}</strong>
              </div>
              <div class="d-flex flex-wrap align-center ga-2 mt-3">
                <v-chip
                  class="slot-state"
                  size="small"
                  :color="slot.applicant.workflowStateName === HIRED_STATE ? 'success' : 'info'">
                  {{
                    slot.applicant.workflowStateName === OFFER_STATE &&
                    slot.applicant.offerStatus === "negotiating"
                      ? "Negotiating"
                      : slot.applicant.workflowStateName
                  }}
                </v-chip>
                <v-chip v-if="slot.applicant.unreadOfferUpdates" size="small" color="amber">
                  Unread update
                </v-chip>
              </div>
            </v-card>

            <v-card
              v-else
              variant="outlined"
              :color="dropSlot === slot.index ? 'primary' : undefined"
              class="pa-4">
              <strong>Available position</strong>
              <p class="text-body-small text-medium-emphasis mt-1">
                {{
                  canSelect
                    ? "Select a candidate from final assessment, or drop their card here."
                    : "Awaiting the hiring manager's selection."
                }}
              </p>
            </v-card>
          </div>
        </section>
      </div>

      <v-card v-if="selected" class="candidate-detail" data-test="candidate-detail">
        <v-card-text>
          <v-btn
            v-if="!isDesktop"
            variant="text"
            prepend-icon="mdi-arrow-left"
            class="mb-3"
            :disabled="busy"
            @click="clearSelection">
            Back to candidates
          </v-btn>
          <div class="d-flex align-center ga-3">
            <v-avatar color="primary" size="40">{{ initials(selected) }}</v-avatar>
            <div class="candidate-name">
              <h2 class="text-title-large">{{ fullName(selected) }}</h2>
              <p class="text-body-small text-medium-emphasis">{{ selected.workflowStateName }}</p>
            </div>
          </div>

          <v-tabs
            v-model="detailTab"
            :disabled="busy"
            show-arrows
            class="my-3"
            density="compact"
            color="primary">
            <v-tab v-if="hasOffer" value="offer" @click="detailTab = 'offer'">
              Offer discussion
            </v-tab>
            <v-tab value="scores" @click="detailTab = 'scores'">Published scores</v-tab>
            <v-tab value="history" @click="detailTab = 'history'">History</v-tab>
          </v-tabs>

          <offer-discussion
            v-if="hasOffer && detailTab === 'offer'"
            :key="selected.id"
            :applicant-id="selected.id"
            :active="detailTab === 'offer'"
            @busy="discussionBusy = $event"
            @changed="offerChanged"
            @loaded="adoptOffer"
            @read="markLocalRead" />

          <published-interview-scores v-if="detailTab === 'scores'" :applicant="selected" />

          <candidate-history
            v-if="detailTab === 'history'"
            :key="selected.id"
            :applicant-id="selected.id"
            :states="workflowOptions.states" />
        </v-card-text>
      </v-card>

      <v-card v-else-if="isDesktop" class="candidate-detail pa-6">
        <h2 class="text-title-large mb-2">Candidate details</h2>
        <p class="text-medium-emphasis">
          Select a candidate to compare published scores, read their offer discussion or review
          history.
        </p>
      </v-card>
    </div>

    <section
      v-if="(isDesktop || !selected) && closedOffers.length"
      data-test="closed-offers"
      class="mt-6">
      <h2 class="text-title-large mb-3">Closed offers</h2>
      <div class="d-flex flex-wrap ga-2">
        <v-btn
          v-for="applicant in closedOffers"
          :key="applicant.id"
          variant="outlined"
          :disabled="busy"
          @click="selectCandidate(applicant)">
          {{ `${fullName(applicant)} · Declined` }}
          <v-chip v-if="applicant.unreadOfferUpdates" color="amber" size="x-small" class="ml-2">
            Unread
          </v-chip>
        </v-btn>
      </div>
    </section>
    <section v-if="(isDesktop || !selected) && progressing.length" class="mt-6">
      <h2 class="text-title-large mb-3">Still progressing</h2>
      <div class="d-flex flex-wrap ga-2">
        <v-btn
          v-for="applicant in progressing"
          :key="applicant.id"
          variant="text"
          :disabled="busy"
          @click="selectCandidate(applicant)">
          {{ `${fullName(applicant)} · ${applicant.workflowStateName}` }}
        </v-btn>
      </div>
    </section>
  </template>

  <confirm-dialog
    v-model="confirmOpen"
    title="Select candidate for offer"
    :message="
      pendingOffer
        ? `Move ${fullName(pendingOffer)} to Offer? This occupies one available position and gives the recruiter an offer to manage.`
        : ''
    "
    :loading="movingId !== null"
    :error="moveError"
    @confirm="confirmOffer" />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  FINAL_ASSESSMENT_STATE,
  HIRED_STATE,
  OFFER_STATE,
  REJECTED_OFFER_STATE,
  canSelectForOffer,
  type ApplicantWithScores,
  type OfferDetails,
  type Rar,
  type RarOptions,
  type WorkflowOptions,
} from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import ApplicantCard from "@/components/recruitment/ApplicantCard.vue";
import RequisitionIdentifier from "@/components/recruitment/RequisitionIdentifier.vue";
import OfferDiscussion from "@/components/recruitment/OfferDiscussion.vue";
import PublishedInterviewScores from "@/components/recruitment/PublishedInterviewScores.vue";
import CandidateHistory from "@/components/recruitment/CandidateHistory.vue";
import { initials } from "@/lib/recruitment/applicantDisplay";
import { homeActionBackLink } from "@/lib/home/homeActionNavigation";
import { useDisplay } from "@/composables/common/useDisplay";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
const route = useRoute();
const router = useRouter();
const { user, role, sessionRevision } = useCurrentUser();
const { mdAndUp: isDesktop } = useDisplay();
const rarId = computed(() => Number(route.params.rarId));
const applicants = ref<ApplicantWithScores[]>([]);
const rars = ref<Rar[]>([]);
const workflowOptions = ref<WorkflowOptions>({ states: [] });
const rarOptions = ref<RarOptions>({ roles: [], locations: [], statuses: [] });
const isLoading = ref(true);
const pageError = ref("");
const moveError = ref("");
const successMessage = ref("");
const selectedId = ref<number | null>(null);
const detailTab = ref("scores");
const movingId = ref<number | null>(null);
const discussionBusy = ref(false);
const pendingOffer = ref<ApplicantWithScores | null>(null);
const dragged = ref<ApplicantWithScores | null>(null);
const dropSlot = ref<number | null>(null);
let generation = 0;
let readGeneration = 0;
const selectedRar = computed(() => rars.value.find((r) => r.id === rarId.value));
const selected = computed(() => applicants.value.find((a) => a.id === selectedId.value) ?? null);
const finalists = computed(() =>
  applicants.value.filter((a) => a.workflowStateName === FINAL_ASSESSMENT_STATE)
);
const atOffer = computed(() => applicants.value.filter((a) => a.workflowStateName === OFFER_STATE));
const hired = computed(() => applicants.value.filter((a) => a.workflowStateName === HIRED_STATE));
const occupied = computed(() =>
  applicants.value
    .filter((a) => [OFFER_STATE, HIRED_STATE].includes(a.workflowStateName ?? ""))
    .sort((a, b) => a.id - b.id)
);
const closedOffers = computed(() =>
  applicants.value.filter((a) => a.workflowStateName === REJECTED_OFFER_STATE)
);
const progressing = computed(() =>
  applicants.value.filter(
    (a) =>
      ![FINAL_ASSESSMENT_STATE, OFFER_STATE, HIRED_STATE].includes(a.workflowStateName ?? "") &&
      workflowOptions.value.states.find((s) => s.id === a.workflowStateId)?.section !== "rejected"
  )
);
const slotCount = computed(() => Math.max(selectedRar.value?.quantity ?? 0, occupied.value.length));
const available = computed(() =>
  Math.max(0, (selectedRar.value?.quantity ?? 0) - occupied.value.length)
);
const slots = computed(() =>
  Array.from({ length: slotCount.value }, (_, index) => ({
    index,
    applicant: occupied.value[index] ?? null,
  }))
);
const canSelect = computed(() => canSelectForOffer(role.value));
const busy = computed(() => movingId.value !== null || discussionBusy.value);
const hasOffer = computed(
  () =>
    !!selected.value &&
    ([OFFER_STATE, HIRED_STATE, REJECTED_OFFER_STATE].includes(
      selected.value.workflowStateName ?? ""
    ) ||
      selected.value.hasOfferHistory === true)
);
const homeLink = computed(() =>
  homeActionBackLink(
    `/${["#final-assessments", "#offer-applicants", "#offer-updates"].includes(route.hash) ? route.hash : ""}`,
    route
  )
);
const confirmOpen = computed({
  get: () => pendingOffer.value !== null,
  set: (value: boolean) => {
    if (!value && movingId.value === null) pendingOffer.value = null;
  },
});
const fullName = (a: ApplicantWithScores) =>
  `${a.firstName ?? ""} ${a.lastName ?? ""}`.trim() || "(unknown)";
function pickFromQuery() {
  const previous = selectedId.value;
  const raw = route.query.applicantId;
  if (raw !== undefined) {
    const id = typeof raw === "string" && /^[1-9][0-9]{0,9}$/.test(raw) ? Number(raw) : NaN;
    const candidate = applicants.value.find((a) => a.id === id);
    selectedId.value = candidate?.id ?? null;
    if (!candidate) {
      pageError.value = "This candidate is not available on this RAR.";
      return;
    }
  } else
    selectedId.value = isDesktop.value
      ? (atOffer.value[0]?.id ?? finalists.value[0]?.id ?? occupied.value[0]?.id ?? null)
      : null;
  if (previous !== selectedId.value) detailTab.value = hasOffer.value ? "offer" : "scores";
}
function selectCandidate(a: ApplicantWithScores) {
  if (busy.value || selectedId.value === a.id) return;
  selectedId.value = a.id;
  detailTab.value =
    [OFFER_STATE, HIRED_STATE, REJECTED_OFFER_STATE].includes(a.workflowStateName ?? "") ||
    a.hasOfferHistory
      ? "offer"
      : "scores";
  void router.replace({ query: { ...route.query, applicantId: String(a.id) }, hash: route.hash });
}
function clearSelection() {
  if (busy.value) return;
  selectedId.value = null;
  const query = { ...route.query };
  delete query.applicantId;
  void router.replace({ query, hash: route.hash });
}
async function load() {
  const visit = ++generation;
  ++readGeneration;
  applicants.value = [];
  rars.value = [];
  selectedId.value = null;
  pendingOffer.value = null;
  discussionBusy.value = false;
  movingId.value = null;
  dragged.value = null;
  pageError.value = "";
  moveError.value = "";
  successMessage.value = "";
  isLoading.value = true;
  if (!Number.isSafeInteger(rarId.value) || rarId.value < 1 || rarId.value > 4294967295) {
    pageError.value = "A valid RAR is required.";
    isLoading.value = false;
    return;
  }
  try {
    const responses = await Promise.all([
      fetch(`/api/rars/${rarId.value}/final-assessment`),
      fetch("/api/rars"),
      fetch("/api/workflow-options"),
      fetch("/api/rar-options"),
    ]);
    const bodies = await Promise.all(responses.map((r) => r.json()));
    if (visit !== generation) return;
    if (responses.some((r) => !r.ok)) throw new Error("Unable to load hiring-decision data.");
    applicants.value = bodies[0].applicants;
    rars.value = bodies[1];
    workflowOptions.value = bodies[2];
    rarOptions.value = bodies[3];
    if (!selectedRar.value) throw new Error("RAR not found.");
    pickFromQuery();
  } catch (error) {
    if (visit === generation) {
      applicants.value = [];
      rars.value = [];
      pageError.value =
        error instanceof Error ? error.message : "Unable to load hiring-decision data.";
    }
  } finally {
    if (visit === generation) isLoading.value = false;
  }
}
async function refreshApplicants() {
  const visit = generation,
    read = ++readGeneration,
    id = rarId.value;
  try {
    const response = await fetch(`/api/rars/${id}/final-assessment`);
    const body = await response.json();
    if (visit !== generation || read !== readGeneration) return;
    if (!response.ok) {
      if ([401, 403, 404].includes(response.status)) {
        applicants.value = [];
        selectedId.value = null;
      }
      throw new Error(body.error ?? "Unable to refresh hiring decisions.");
    }
    applicants.value = body.applicants;
    pageError.value = "";
  } catch (error) {
    if (visit === generation && read === readGeneration)
      pageError.value =
        error instanceof Error ? error.message : "Unable to refresh hiring decisions.";
  }
}
function canOffer(a: ApplicantWithScores) {
  return (
    canSelect.value &&
    !busy.value &&
    available.value > 0 &&
    a.workflowStateName === FINAL_ASSESSMENT_STATE &&
    workflowOptions.value.states.some((s) => s.name === OFFER_STATE)
  );
}
function prepareOffer(a: ApplicantWithScores) {
  if (!canOffer(a)) return;
  pendingOffer.value = a;
  moveError.value = "";
}
function startDragging(a: ApplicantWithScores) {
  if (canOffer(a)) dragged.value = a;
}
function endDragging() {
  dragged.value = null;
  dropSlot.value = null;
}
type Slot = { index: number; applicant: ApplicantWithScores | null };
function hoverSlot(slot: Slot) {
  dropSlot.value = !slot.applicant && dragged.value && canOffer(dragged.value) ? slot.index : null;
}
function dropOnSlot(slot: Slot) {
  const a = dragged.value;
  endDragging();
  if (a && !slot.applicant) prepareOffer(a);
}
async function confirmOffer() {
  const a = pendingOffer.value;
  if (!a || !canOffer(a)) return;
  const visit = generation;
  ++readGeneration;
  movingId.value = a.id;
  moveError.value = "";
  successMessage.value = "";
  try {
    const response = await fetch(`/api/rars/${rarId.value}/applicants/workflow-state`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        applicantIds: [a.id],
        workflowStateId: workflowOptions.value.states.find((s) => s.name === OFFER_STATE)!.id,
      }),
    });
    const body = await response.json();
    if (visit !== generation) return;
    if (!response.ok) throw new Error(body.error ?? "Unable to move the applicant to Offer.");
    const known = new Map(applicants.value.map((row) => [row.id, row]));
    applicants.value = (body as ApplicantWithScores[]).map((row) => ({
      ...known.get(row.id),
      ...row,
    }));
    pendingOffer.value = null;
    selectedId.value = a.id;
    detailTab.value = "offer";
    successMessage.value = `${fullName(a)} moved to Offer.`;
    void router.replace({ query: { ...route.query, applicantId: String(a.id) }, hash: route.hash });
  } catch (error) {
    if (visit === generation)
      moveError.value =
        error instanceof Error ? error.message : "Unable to move the applicant to Offer.";
  } finally {
    if (visit === generation) movingId.value = null;
  }
}
async function offerChanged() {
  await refreshApplicants();
}
function adoptOffer(details: OfferDetails) {
  const applicant = applicants.value.find((a) => a.id === details.applicantId);
  if (!applicant) return;
  applicant.workflowStateName = details.workflowStateName;
  applicant.hasOfferHistory = details.events.length > 0;
  applicant.offerStatus =
    [...details.events].reverse().find((e) => e.kind !== "message")?.kind === "negotiating"
      ? "negotiating"
      : "pending";
}
function markLocalRead(id: number) {
  const a = applicants.value.find((a) => a.id === id);
  if (a) a.unreadOfferUpdates = false;
}
// Navigation revalidates /me even for selection-only query changes. A fresh
// profile object is not a new workspace; genuine session/authority changes are.
watch(
  [rarId, sessionRevision, () => user.value?.username, () => user.value?.employeeId, role],
  load,
  { immediate: true, flush: "sync" }
);
watch(
  () => route.query.applicantId,
  () => {
    if (!isLoading.value) pickFromQuery();
  }
);
onBeforeUnmount(() => {
  ++generation;
  ++readGeneration;
});
</script>

<style scoped>
.handover-board {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 24px;
  align-items: start;
}
.handover-lanes {
  display: grid;
  gap: 24px;
  min-width: 0;
}
.handover-lanes > section,
.candidate-detail {
  min-width: 0;
}
.candidate-name {
  min-width: 0;
  overflow-wrap: anywhere;
}
.slot-score-control {
  cursor: pointer;
}
@media (min-width: 960px) {
  .handover-board {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .handover-lanes {
    display: contents;
  }
  .candidate-detail {
    grid-column: 1/-1;
  }
}
@media (min-width: 1280px) {
  .handover-board {
    grid-template-columns: minmax(0, 0.85fr) minmax(0, 0.85fr) minmax(0, 1.3fr);
  }
  .candidate-detail {
    grid-column: auto;
  }
}
</style>
