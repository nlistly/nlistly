<template>
  <page-header title="Final assessment" subtitle="Pick the applicants who get an offer." />

  <notice-message type="error" v-if="pageError">{{ pageError }}</notice-message>

  <loading-indicator v-if="isLoading" />

  <template v-else>
    <div class="d-flex flex-wrap align-center justify-space-between mb-2">
      <v-btn
        size="small"
        prepend-icon="mdi-arrow-left"
        :to="homeActionBackLink(`/rar/${rarId}`, route)">
        {{ homeActionBackLabel("Applicant board", route) }}
      </v-btn>
    </div>
    <v-card v-if="selectedRar" class="mb-2">
      <v-card-text class="py-2">
        <div class="d-flex flex-wrap align-center ga-2">
          <v-chip :color="selectedRar?.statusColor || 'grey'">
            {{ selectedRar?.statusName }}
          </v-chip>
          <requisition-identifier
            kind="rar"
            class="mx-1"
            :identifier="selectedRar?.link"
            :template="rarOptions.requisitionLinks?.rar" />
          <requisition-identifier
            kind="req"
            class="mx-1"
            :identifier="selectedRar?.req"
            :template="rarOptions.requisitionLinks?.req" />
          <div>
            <span class="text-body-large">{{ `${selectedRar?.quantity}x ` }}</span>
            <span class="text-body-large text-secondary">{{ selectedRar?.roleName }}</span>
            <span class="text-body-large">{{ " in " }}</span>
            <span class="text-body-large text-secondary">{{ selectedRar?.locationName }}</span>
          </div>
          <v-spacer />
          <v-divider v-if="!isDesktop" />
          <v-alert density="compact" type="info" variant="tonal" max-height="3.2em">
            {{ selectedRar?.why ?? "-" }}
          </v-alert>
        </div>
      </v-card-text>
    </v-card>
    <notice-message type="error" v-if="moveError" class="mb-2">{{ moveError }}</notice-message>
    <notice-message type="success" v-if="successMessage" class="mb-2">
      {{ successMessage }}
    </notice-message>

    <div class="award-board ga-4" @dragover.prevent @drop.prevent>
      <v-card class="award-column rounded-lg d-flex flex-column" elevation="1">
        <div class="section-header">
          <div class="question-header-row d-flex align-center ga-2 flex-wrap">
            <v-icon color="primary">mdi-clipboard-list-outline</v-icon>
            <span class="text-title-large font-weight-medium">In final assessment</span>
            <v-chip size="x-small" variant="tonal" color="primary" class="ml-2">
              {{ finalAssessmentApplicants.length }}
            </v-chip>
          </div>
        </div>
        <v-card-text class="pa-3 flex-grow-1">
          <div
            v-if="finalAssessmentApplicants.length === 0"
            class="text-medium-emphasis py-6 px-0 text-center">
            No applicants are in final assessment on this RAR.
          </div>
          <div v-else class="d-flex flex-wrap ga-3">
            <div
              v-for="applicant in finalAssessmentApplicants"
              :key="applicant.id"
              class="award-card-wrap"
              :data-test="`fa-${applicant.id}`">
              <applicant-card
                :applicant="applicant"
                :stage-name="applicant.workflowStateName ?? FINAL_ASSESSMENT_STATE"
                :dragging="draggedApplicant?.id === applicant.id"
                :chips="[]"
                :scores="{
                  technical: applicant.technicalAverage,
                  softSkills: applicant.softSkillsAverage,
                }"
                @open="openScoreDialog(applicant)"
                @dragstart="startDragging(applicant)"
                @dragend="endDragging" />
              <v-btn
                class="mt-2"
                color="primary"
                size="small"
                :disabled="!canMoveToOffer(applicant)"
                :loading="movingId === applicant.id"
                @click="moveToOffer(applicant)">
                Select for offer
              </v-btn>
            </div>
          </div>
        </v-card-text>
      </v-card>

      <v-card class="award-column rounded-lg d-flex flex-column" elevation="1">
        <div class="section-header">
          <div class="question-header-row d-flex align-center ga-2 flex-wrap">
            <v-icon color="primary">mdi-briefcase-check-outline</v-icon>
            <span class="text-title-large font-weight-medium">Offers</span>
            <v-chip size="x-small" variant="tonal" color="primary" class="ml-2">
              {{ occupiedSlots.length }} / {{ slotCount }}
            </v-chip>
          </div>
        </div>
        <v-card-text class="pa-3 flex-grow-1">
          <div class="slot-hint text-body-small text-medium-emphasis">
            One applicant per slot. Select for offer or drop a card here to move them to Offer.
          </div>
          <div class="slot-list d-flex flex-column">
            <div
              v-for="slot in slots"
              :key="slot.index"
              class="offer-slot d-flex align-center"
              :class="{
                'offer-slot-filled': slot.applicant !== null,
                'offer-slot-target': dropSlotIndex === slot.index,
              }"
              :data-test="`slot-${slot.index}`"
              @dragover.prevent="onSlotDragOver(slot)"
              @dragleave="onSlotDragLeave(slot)"
              @drop.prevent="onSlotDrop(slot)">
              <div
                class="slot-index d-inline-flex align-center justify-center text-body-small font-weight-bold text-medium-emphasis">
                {{ slot.index + 1 }}
              </div>
              <div
                v-if="slot.applicant"
                class="slot-body slot-score-control d-flex align-center cursor-pointer"
                role="button"
                tabindex="0"
                :aria-label="`View interview scores for ${fullName(slot.applicant)}`"
                @click="openScoreDialog(slot.applicant)"
                @keydown.enter.prevent="openScoreDialog(slot.applicant)"
                @keydown.space.prevent="openScoreDialog(slot.applicant)">
                <span
                  class="slot-avatar rounded-circle d-inline-flex align-center justify-center text-body-small font-weight-bold"
                  :style="{ background: stageHex(OFFER_STATE) }">
                  {{ initials(slot.applicant) }}
                </span>
                <div class="slot-name-wrap">
                  <div class="slot-name font-weight-bold text-body-medium text-no-wrap">
                    {{ fullName(slot.applicant) }}
                  </div>
                  <div class="slot-role text-body-small text-medium-emphasis text-no-wrap">
                    {{
                      [slot.applicant.currentRole, slot.applicant.currentOrganisation]
                        .filter(Boolean)
                        .join(" · ") || "-"
                    }}
                  </div>
                </div>
                <v-chip size="x-small" variant="tonal" color="success" class="slot-state">
                  Offer
                </v-chip>
              </div>
              <div
                v-else
                class="slot-body slot-empty text-medium-emphasis d-flex align-center justify-center text-body-medium">
                <v-icon size="small">mdi-arrow-down-bold-outline</v-icon>
                <span>Drop an applicant here</span>
              </div>
            </div>
          </div>
        </v-card-text>
      </v-card>
    </div>

    <v-card class="rounded-lg mt-4" elevation="1">
      <div class="section-header">
        <div class="question-header-row d-flex align-center ga-2 flex-wrap">
          <v-icon color="primary">mdi-account-multiple-outline</v-icon>
          <span class="text-title-large font-weight-medium">Still progressing</span>
          <v-chip size="x-small" variant="tonal" color="primary" class="ml-2">
            {{ progressingApplicants }}
          </v-chip>
        </div>
      </div>
      <v-card-text class="pt-2">
        <div
          v-if="progressingGroups.length === 0"
          class="text-medium-emphasis py-6 px-0 text-center">
          No other applicants are progressing on this RAR.
        </div>
        <div v-for="group in progressingGroups" :key="group.stateId" class="mb-3">
          <div
            class="group-label d-flex align-center ga-2 text-body-small font-weight-bold text-uppercase text-medium-emphasis">
            <span
              class="state-dot rounded-circle"
              :style="{ '--chip-mark': stageHex(group.stateName) }"></span>
            {{ group.stateName }}
            <v-chip size="x-small" variant="tonal" color="primary">{{ group.items.length }}</v-chip>
          </div>
          <div class="d-flex flex-column">
            <div
              v-for="applicant in group.items"
              :key="applicant.id"
              class="applicant-row d-flex align-center ga-3">
              <span class="applicant-name font-weight-bold">{{ fullName(applicant) }}</span>
              <span class="applicant-meta text-medium-emphasis text-no-wrap">
                {{ applicant.currentRole || "-" }}
                <template v-if="applicant.currentOrganisation">
                  · {{ applicant.currentOrganisation }}
                </template>
              </span>
            </div>
          </div>
        </div>
      </v-card-text>
    </v-card>
  </template>

  <v-dialog v-model="showScoreDialog" max-width="760">
    <v-card v-if="scoreApplicant" data-test="score-dialog">
      <v-card-title class="text-title-large font-weight-bold pb-0">
        {{ fullName(scoreApplicant) }} - interview scores
      </v-card-title>
      <v-card-text>
        <div v-for="round in dialogRounds" :key="round.type" class="round-block">
          <div class="d-flex align-baseline justify-space-between ga-3">
            <span class="font-weight-bold">{{ round.label }}</span>
            <span
              class="round-average text-title-large font-weight-bold"
              :class="scoreToneClass(round.average)">
              {{ formatAverage(round.average) }}
            </span>
          </div>
          <div class="round-meta text-body-small text-medium-emphasis d-flex flex-wrap">
            <span>
              <template v-if="round.breakdown">
                {{ round.breakdown.ratedCount }} rating{{
                  round.breakdown.ratedCount === 1 ? "" : "s"
                }}
                across {{ round.breakdown.panelSize }} panel member{{
                  round.breakdown.panelSize === 1 ? "" : "s"
                }}
              </template>
              <template v-else>No {{ round.shortLabel }} interview recorded.</template>
            </span>
            <span v-if="round.breakdown" class="round-total">
              Points total:
              <strong>{{ formatTotal(round.breakdown) }}</strong>
            </span>
          </div>
          <v-table v-if="round.breakdown" class="w-100 mt-2" data-test="round-table">
            <thead>
              <tr>
                <th class="text-left">Question</th>
                <th class="text-right">Weight</th>
                <th class="text-right">Average</th>
                <th class="text-right">Points</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="question in round.breakdown.questions" :key="question.questionId">
                <td>{{ question.question }}</td>
                <td class="text-right">{{ question.weight }}</td>
                <td class="text-right">
                  <span :class="scoreToneClass(question.average)">
                    {{ formatAverage(question.average) }}
                  </span>
                  <span
                    v-if="question.skippedCount > 0"
                    class="score-flag font-weight-bold text-medium-emphasis cursor-help"
                    :title="`${question.skippedCount} panel member${question.skippedCount === 1 ? '' : 's'} skipped this question`">
                    *
                  </span>
                </td>
                <td class="text-right">{{ formatPoints(question) }}</td>
              </tr>
            </tbody>
          </v-table>
        </div>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="showScoreDialog = false">Close</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { homeActionBackLink, homeActionBackLabel } from "@/lib/home/homeActionNavigation";
import type {
  ApplicantWithScores,
  Rar,
  RarOptions,
  RoundQuestionScore,
  RoundScoreBreakdown,
  WorkflowOptions,
} from "@nlistly/shared";
import { FINAL_ASSESSMENT_STATE, HIRED_STATE, OFFER_STATE } from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ApplicantCard from "@/components/recruitment/ApplicantCard.vue";
import RequisitionIdentifier from "@/components/recruitment/RequisitionIdentifier.vue";
import { initials, stageHex } from "@/lib/recruitment/applicantDisplay";
import { questionPoints } from "@/lib/recruitment/interviewScoring";
import { useDisplay } from "@/composables/common/useDisplay";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";

const router = useRouter();
const route = useRoute();
const { can } = useCurrentUser();
const rarId = Number(route.params.rarId);

const isLoading = ref(true);
const pageError = ref("");
const applicants = ref<ApplicantWithScores[]>([]);
const rars = ref<Rar[]>([]);
const workflowOptions = ref<WorkflowOptions>({ states: [] });
const rarOptions = ref<RarOptions>({ roles: [], locations: [], statuses: [] });

const { mdAndUp: isDesktop } = useDisplay();
const moveError = ref("");
const successMessage = ref("");
/** A pending move blocks concurrent offer assignments. */
const movingId = ref<number | null>(null);
const draggedApplicant = ref<ApplicantWithScores | null>(null);
const dropSlotIndex = ref<number | null>(null);

const offerStateId = computed(() => {
  const state = workflowOptions.value.states.find((s) => s.name === OFFER_STATE);
  return state?.id ?? null;
});

const selectedRar = computed(() => rars.value.find((rar) => rar.id === rarId) ?? null);

const finalAssessmentApplicants = computed(() =>
  applicants.value.filter((applicant) => applicant.workflowStateName === FINAL_ASSESSMENT_STATE)
);

const offeredApplicants = computed(() =>
  applicants.value
    .filter((applicant) => applicant.workflowStateName === OFFER_STATE)
    .sort((a, b) => a.id - b.id)
);

/** Never hide offers that exceed the requested headcount. */
const slotCount = computed(() =>
  Math.max(selectedRar.value?.quantity ?? 0, offeredApplicants.value.length)
);

const slots = computed(() =>
  Array.from({ length: slotCount.value }, (_, index) => ({
    index,
    applicant: offeredApplicants.value[index] ?? null,
  }))
);

const rejectedStateNames = computed(
  () =>
    new Set(
      workflowOptions.value.states
        .filter((state) => state.section === "rejected")
        .map((state) => state.name)
    )
);

const occupiedSlots = computed(() => slots.value.filter((slot) => slot.applicant !== null));

const progressingGroups = computed(() => {
  const groups = new Map<
    number,
    { stateId: number; stateName: string; items: ApplicantWithScores[] }
  >();
  for (const applicant of applicants.value) {
    if (applicant.workflowStateName === FINAL_ASSESSMENT_STATE) continue;
    if (applicant.workflowStateName === OFFER_STATE) continue;
    if (rejectedStateNames.value.has(applicant.workflowStateName ?? "")) continue;
    const stateId = applicant.workflowStateId;
    const group = groups.get(stateId) ?? {
      stateId,
      stateName: applicant.workflowStateName ?? "(no state)",
      items: [],
    };
    group.items.push(applicant);
    groups.set(stateId, group);
  }

  const order = new Map(workflowOptions.value.states.map((s, index) => [s.id, index]));
  return [...groups.values()].sort(
    (a, b) => (order.get(a.stateId) ?? 0) - (order.get(b.stateId) ?? 0)
  );
});

const progressingApplicants = computed(() =>
  progressingGroups.value.reduce((total, group) => total + group.items.length, 0)
);

function fullName(applicant: ApplicantWithScores) {
  return `${applicant.firstName ?? ""} ${applicant.lastName ?? ""}`.trim() || "(unknown)";
}

const showScoreDialog = ref(false);
const scoreApplicant = ref<ApplicantWithScores | null>(null);

function formatAverage(value: number | null): string {
  return value == null ? "-" : `${value.toFixed(1)} / 5`;
}

function formatPoints(question: RoundQuestionScore): string {
  const points = questionPoints(question.average, question.weight);
  return points == null ? "-" : points.toFixed(1);
}

function formatTotal(breakdown: RoundScoreBreakdown): string {
  const total = breakdown.questions.reduce(
    (sum, question) => sum + (questionPoints(question.average, question.weight) ?? 0),
    0
  );
  return total.toFixed(1);
}

function scoreToneClass(value: number | null): string {
  if (value == null) return "score-none";
  if (value < 2.5) return "score-low";
  if (value > 3.5) return "score-high";
  return "score-mid";
}

const dialogRounds = computed(() => {
  const rounds = scoreApplicant.value?.rounds;
  return [
    {
      type: "technical" as const,
      label: "Technical interview",
      shortLabel: "technical",
      average: rounds?.technical?.average ?? null,
      breakdown: rounds?.technical ?? null,
    },
    {
      type: "soft-skills" as const,
      label: "Soft-skills interview",
      shortLabel: "soft-skills",
      average: rounds?.["soft-skills"]?.average ?? null,
      breakdown: rounds?.["soft-skills"] ?? null,
    },
  ];
});

function openScoreDialog(applicant: ApplicantWithScores) {
  scoreApplicant.value = applicant;
  showScoreDialog.value = true;
}

function startDragging(applicant: ApplicantWithScores) {
  draggedApplicant.value = applicant;
}

function endDragging() {
  draggedApplicant.value = null;
  dropSlotIndex.value = null;
}

type Slot = { index: number; applicant: ApplicantWithScores | null };

const hasOfferCapacity = computed(
  () =>
    applicants.value.filter(
      (applicant) =>
        applicant.workflowStateName === OFFER_STATE || applicant.workflowStateName === HIRED_STATE
    ).length < (selectedRar.value?.quantity ?? 0)
);

function canMoveToOffer(applicant: ApplicantWithScores) {
  return (
    can("manage:applicants") &&
    movingId.value === null &&
    offerStateId.value !== null &&
    hasOfferCapacity.value &&
    finalAssessmentApplicants.value.some((row) => row.id === applicant.id)
  );
}

function onSlotDragOver(slot: Slot) {
  dropSlotIndex.value =
    slot.applicant === null && draggedApplicant.value && canMoveToOffer(draggedApplicant.value)
      ? slot.index
      : null;
}

function onSlotDragLeave(slot: Slot) {
  if (dropSlotIndex.value === slot.index) dropSlotIndex.value = null;
}

function onSlotDrop(slot: Slot) {
  const applicant = draggedApplicant.value;
  endDragging();
  if (!applicant || slot.applicant !== null) return;
  void moveToOffer(applicant);
}

async function moveToOffer(applicant: ApplicantWithScores) {
  if (!canMoveToOffer(applicant)) return;
  movingId.value = applicant.id;
  moveError.value = "";
  successMessage.value = "";
  try {
    const response = await fetch(`/api/rars/${rarId}/applicants/workflow-state`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ applicantIds: [applicant.id], workflowStateId: offerStateId.value }),
    });
    if (!response.ok) {
      throw new Error((await response.json()).error ?? "Unable to move the applicant to Offer.");
    }
    // The bulk response omits scores; preserve them while adopting refreshed state.
    const refreshed = (await response.json()) as ApplicantWithScores[];
    applicants.value = refreshed.map((row) => {
      const known = applicants.value.find((existing) => existing.id === row.id);
      return { ...known, ...row };
    });
    successMessage.value = `${fullName(applicant)} moved to Offer.`;
  } catch (error) {
    moveError.value =
      error instanceof Error ? error.message : "Unable to move the applicant to Offer.";
  } finally {
    movingId.value = null;
  }
}

onMounted(async () => {
  try {
    if (!Number.isSafeInteger(rarId) || rarId < 1) {
      await router.replace("/");
      return;
    }
    const [applicantsResponse, rarsResponse, optionsResponse, rarOptionsResponse] =
      await Promise.all([
        fetch(`/api/rars/${rarId}/final-assessment`),
        fetch("/api/rars"),
        fetch("/api/workflow-options"),
        fetch("/api/rar-options"),
      ]);
    if (
      !applicantsResponse.ok ||
      !rarsResponse.ok ||
      !optionsResponse.ok ||
      !rarOptionsResponse.ok
    ) {
      throw new Error("Unable to load final-assessment data.");
    }
    const payload = (await applicantsResponse.json()) as { applicants: ApplicantWithScores[] };
    applicants.value = payload.applicants;
    rars.value = (await rarsResponse.json()) as Rar[];
    workflowOptions.value = (await optionsResponse.json()) as WorkflowOptions;
    rarOptions.value = (await rarOptionsResponse.json()) as RarOptions;
  } catch (error) {
    pageError.value =
      error instanceof Error ? error.message : "Unable to load final-assessment data.";
  } finally {
    isLoading.value = false;
  }
});
</script>

<style scoped>
.award-board {
  display: grid;
  grid-template-columns: 1fr;
}

@media (min-width: 960px) {
  .award-board {
    grid-template-columns: minmax(0, 1.6fr) minmax(320px, 1fr);
  }
}

.award-column {
  min-width: 0;
}

.section-header {
  padding: 10px 20px 0;
}

.question-header-row {
  min-height: 28px;
}

.award-card-wrap {
  flex: 0 0 250px;
  max-width: 100%;
}

.round-block + .round-block {
  margin-top: 20px;
}

.round-average {
  font-variant-numeric: tabular-nums;
}

.score-none {
  color: rgba(var(--v-theme-on-surface), 0.6);
  font-weight: 500;
}

.score-low {
  color: rgb(var(--v-theme-error));
}

.score-mid {
  color: rgb(var(--v-theme-on-surface));
}

.score-high {
  color: rgb(var(--v-theme-success));
}

.round-meta {
  margin-top: 2px;
}

.score-flag {
  margin-left: 2px;
}

.round-total {
  margin-left: auto;
}

.round-total strong {
  font-variant-numeric: tabular-nums;
}

.slot-hint {
  margin-bottom: 10px;
}

.slot-list {
  gap: 10px;
}

.offer-slot {
  gap: 10px;
  min-height: 74px;
  padding: 10px 12px;
  border: 1.5px dashed rgba(var(--v-theme-on-surface), 0.2);
}

.offer-slot-filled {
  border-style: solid;
  border-color: transparent;
}

.offer-slot-target {
  border-color: rgb(var(--v-theme-primary));
  border-style: solid;
}

.slot-index {
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
}

.slot-body {
  gap: 10px;
  min-width: 0;
  flex: 1 1 auto;
}

.slot-score-control:hover .slot-name {
  text-decoration: underline;
}

.slot-score-control:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 4px;
}

.slot-empty {
  gap: 6px;
}

.slot-avatar {
  width: 30px;
  height: 30px;
  color: #fff;
  flex: 0 0 auto;
}

.slot-name-wrap {
  flex: 1 1 auto;
  min-width: 0;
}

.slot-name {
  overflow: hidden;
  text-overflow: ellipsis;
}

.slot-role {
  overflow: hidden;
  text-overflow: ellipsis;
}

.slot-state {
  flex: 0 0 auto;
}

.applicant-row {
  padding: 8px 10px;
}

.applicant-name {
  flex: 0 0 auto;
}

.applicant-meta {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.group-label {
  margin-bottom: 2px;
}

.state-dot {
  width: 9px;
  height: 9px;
  background: var(--chip-mark, rgba(var(--v-theme-on-surface), 0.6));
}
</style>
