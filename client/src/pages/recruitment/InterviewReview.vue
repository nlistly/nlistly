<template>
  <page-header :title="candidateName" />

  <v-btn
    v-if="review"
    variant="text"
    size="small"
    prepend-icon="mdi-arrow-left"
    :to="homeActionBackLink(`/rar/${review.rarId}`, route)"
    class="back-to-applicants mb-2">
    {{ homeActionBackLabel("Applicant board", route) }}
  </v-btn>

  <loading-indicator v-if="loading" />

  <notice-message type="error" v-else-if="loadError">{{ loadError }}</notice-message>

  <div v-else-if="review" class="pt-2">
    <v-card class="mb-4 rounded-lg" elevation="1">
      <v-card-text class="pa-4">
        <div class="summary-grid">
          <div>
            <div
              class="meta-label d-flex align-center text-body-small font-weight-bold text-uppercase mb-1 text-medium-emphasis">
              <v-icon size="small" color="primary">mdi-briefcase-variant-outline</v-icon>
              Role
            </div>
            <div class="text-body-medium text-high-emphasis">
              {{ review.roleName || "(no role)" }}
            </div>
          </div>
          <div>
            <div
              class="meta-label d-flex align-center text-body-small font-weight-bold text-uppercase mb-1 text-medium-emphasis">
              <v-icon size="small" color="primary">mdi-calendar-clock</v-icon>
              Interview
            </div>
            <div class="text-body-medium text-high-emphasis">
              {{ formatDate(review.interview.scheduledAt) }}
            </div>
            <div class="text-body-small text-medium-emphasis">
              {{ review.interview.locationName ?? "-" }} · {{ review.interview.roomName }}
            </div>
          </div>
          <div>
            <div
              class="meta-label d-flex align-center text-body-small font-weight-bold text-uppercase mb-1 text-medium-emphasis">
              <v-icon size="small" color="primary">mdi-flag-outline</v-icon>
              Current state
            </div>
            <div class="text-body-medium text-high-emphasis">
              {{ review.workflowStateName || "(none)" }}
            </div>
          </div>
          <div>
            <div
              class="meta-label d-flex align-center text-body-small font-weight-bold text-uppercase mb-1 text-medium-emphasis">
              <v-icon size="small" color="primary">mdi-reference</v-icon>
              RAR
            </div>

            <div class="text-body-medium text-high-emphasis">
              <v-btn
                variant="text"
                color="primary"
                size="small"
                class="rar-link text-body-medium text-none pa-0 ma-0"
                :to="carryHomeActionContext(`/rar/${review.rarId}`, route)">
                {{ review.rarReq || "(no req)" }}
              </v-btn>
            </div>
          </div>
        </div>
      </v-card-text>
    </v-card>

    <v-card
      v-if="review.decision"
      class="mb-4 rounded-lg"
      elevation="1"
      :class="
        review.decision.decision === 'proceed'
          ? 'decision-banner-proceed'
          : 'decision-banner-rejected'
      ">
      <v-card-text class="pa-4">
        <div class="d-flex align-center flex-wrap">
          <v-icon size="28" color="primary" class="mr-3">mdi-clipboard-check-outline</v-icon>
          <div class="flex-grow-1">
            <div class="text-body-large font-weight-medium">
              {{ review.decision.decision === "proceed" ? stage.proceedLabel : "Do not proceed" }}
            </div>
            <div class="text-body-medium text-medium-emphasis">
              Decided by {{ review.decision.decidedByName }} on
              {{ formatDate(review.decision.decidedAt) }}
            </div>
            <div v-if="review.decision.note" class="text-pre-wrap mt-1">
              {{ review.decision.note }}
            </div>
          </div>
        </div>
      </v-card-text>
    </v-card>

    <notice-message :type="review.decision ? 'info' : review.allSubmitted ? 'success' : 'warning'">
      <template v-if="review.decision">
        Review closed: {{ review.submittedCount }} of {{ review.panelSize }} panel members
        submitted. Notes and chat are now read-only. Unsubmitted drafts remain private.
      </template>
      <template v-else-if="review.allSubmitted">
        All {{ review.panelSize }} panel member{{ review.panelSize === 1 ? "" : "s" }} have
        submitted - a decision can be made.
      </template>
      <template v-else-if="review.panelSize === 0">
        No panel members are assigned to this interview - a decision cannot be made yet.
      </template>
      <template v-else>
        Waiting on the panel: {{ review.submittedCount }} of {{ review.panelSize }} have submitted.
        {{
          review.reviewOverride
            ? "Review is open despite outstanding submissions."
            : "The decision is enabled once everyone has."
        }}
      </template>
    </notice-message>

    <notice-message v-if="review.reviewOverride" type="info" class="mb-4">
      Opened for review by {{ review.reviewOverride.openedByName }} on
      {{ formatDate(review.reviewOverride.openedAt) }}.
      <div class="text-pre-wrap">{{ review.reviewOverride.reason }}</div>
      <div>
        {{ outstandingMembers.length }} outstanding:
        {{ outstandingMembers.map(memberName).join(", ") || "None" }}
      </div>
    </notice-message>
    <v-btn
      v-if="canForceReview"
      data-test="force-review"
      variant="outlined"
      color="primary"
      class="mb-4"
      :disabled="forcing || submitting !== null"
      @click="openForceDialog">
      Force interview review
    </v-btn>

    <!-- Separate summary rows keep expanded notes from enlarging sticky panellist headings. -->
    <v-card class="rounded-lg" elevation="1">
      <div class="matrix-header">
        <div class="question-header-row d-flex align-center ga-2 flex-wrap">
          <v-icon color="primary">mdi-clipboard-check-outline</v-icon>
          <span class="text-title-large font-weight-medium">Panel comparison</span>
          <v-spacer />
          <span class="text-body-medium text-medium-emphasis">
            {{ review.questions.length }} question{{ review.questions.length === 1 ? "" : "s" }}
          </span>
        </div>
      </div>
      <div class="overflow-x-auto">
        <v-table class="matrix-table w-100" fixed-header height="min(65vh, 720px)">
          <thead>
            <tr>
              <th scope="col" class="matrix-question-col bg-surface border-e text-left">
                Question
              </th>
              <th
                v-for="member in review.panelMembers"
                :key="member.id"
                scope="col"
                class="matrix-member-col text-left">
                <div class="font-weight-bold text-body-medium">
                  {{ memberName(member) }}
                  <v-icon
                    v-if="member.submitted"
                    size="x-small"
                    color="success"
                    class="ml-1"
                    title="Submitted">
                    mdi-check
                  </v-icon>
                </div>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="review.panelMembers.length" data-test="summary-row">
              <th
                scope="row"
                class="matrix-question-col bg-surface border-e text-left text-body-medium font-weight-medium">
                Final summaries
              </th>
              <td
                v-for="member in review.panelMembers"
                :key="member.id"
                class="matrix-summary-col py-3">
                <template v-if="member.finalSummary?.trim()">
                  <v-btn
                    variant="text"
                    size="small"
                    color="primary"
                    class="summary-toggle text-none px-0 mb-1"
                    :aria-expanded="!!expandedSummaries[member.id]"
                    :aria-controls="`review-summary-${member.id}`"
                    :aria-label="`${expandedSummaries[member.id] ? 'Collapse' : 'Show full'} summary for ${memberName(member)}`"
                    :data-test="`summary-toggle-${member.employeeId}`"
                    @click="expandedSummaries[member.id] = !expandedSummaries[member.id]">
                    {{ expandedSummaries[member.id] ? "Collapse summary" : "Show full summary" }}
                  </v-btn>
                  <div
                    :id="`review-summary-${member.id}`"
                    class="member-summary text-body-small text-medium-emphasis"
                    :class="{ 'member-summary-expanded': expandedSummaries[member.id] }">
                    {{ member.finalSummary }}
                  </div>
                </template>
                <span v-else class="text-body-small text-medium-emphasis">
                  {{ member.submitted ? "No summary provided." : "Not submitted." }}
                </span>
              </td>
            </tr>
            <tr v-if="review.questions.length === 0">
              <td colspan="1 + review.panelMembers.length" class="text-medium-emphasis py-4">
                No questions apply to this interview yet.
              </td>
            </tr>
            <tr v-for="(question, rowIdx) in review.questions" :key="question.questionId">
              <th
                scope="row"
                class="matrix-question-col bg-surface border-e text-left font-weight-regular">
                <div class="d-flex align-center flex-wrap">
                  <v-chip size="x-small" variant="tonal" class="mr-2">{{ rowIdx + 1 }}</v-chip>
                  <span class="text-body-medium">{{ question.question }}</span>
                </div>
                <div class="text-body-small text-medium-emphasis mt-1">
                  <v-icon size="x-small" class="mr-1">mdi-scale-balance</v-icon>
                  Weight {{ question.weight }}
                </div>
              </th>
              <td v-for="member in review.panelMembers" :key="member.id">
                <!-- Answers can be sparse or unordered: join the explicit
                     panel-row identity, never the array position or employee ID. -->
                <div
                  v-if="cellAnswer(rowIdx, member) != null"
                  class="matrix-cell d-inline-flex align-center ga-1 font-weight-bold text-body-medium cursor-pointer"
                  :class="cellClass(rowIdx, member)"
                  :data-test="`cell-${rowIdx}-${member.employeeId}`"
                  @click="toggleCell(rowIdx, member)">
                  <template v-if="cellSkipped(rowIdx, member)">
                    <v-icon size="x-small" class="mr-1">mdi-skip-next</v-icon>
                    Skipped
                  </template>
                  <template v-else-if="cellRating(rowIdx, member) != null">
                    <span>{{ cellRating(rowIdx, member) }}/5</span>
                    <v-icon
                      v-if="hasNote(rowIdx, member)"
                      size="x-small"
                      class="ml-2"
                      @click.stop="toggleCell(rowIdx, member)">
                      mdi-message-text-outline
                    </v-icon>
                  </template>
                  <template v-else>
                    <span class="text-medium-emphasis">Not rated</span>
                  </template>
                </div>
                <div
                  v-else
                  class="matrix-cell matrix-cell-empty d-inline-flex align-center ga-1 font-weight-bold text-body-medium cursor-pointer"
                  :data-test="`cell-empty-${rowIdx}-${member.employeeId}`">
                  <v-icon size="x-small" class="mr-1">mdi-minus-circle-outline</v-icon>
                  <span class="text-body-small text-medium-emphasis">No answer recorded</span>
                </div>
                <v-expand-transition>
                  <div
                    v-if="cellNoteVisible(rowIdx, member) && hasNote(rowIdx, member)"
                    class="cell-note text-body-small mt-2 py-2 px-3"
                    :data-test="`note-${rowIdx}-${member.employeeId}`">
                    {{ cellNote(rowIdx, member) }}
                  </div>
                </v-expand-transition>
              </td>
            </tr>
          </tbody>
        </v-table>
      </div>
    </v-card>

    <v-card v-if="!review.decision" class="mt-6 rounded-lg" elevation="1">
      <div class="score-header">
        <div class="question-header-row mb-0 d-flex align-center ga-2 flex-wrap">
          <v-icon color="primary">mdi-clipboard-check-outline</v-icon>
          <span class="text-title-large font-weight-medium">Manager decision</span>
          <v-spacer />
        </div>
      </div>
      <v-card-text>
        <notice-message type="error" v-if="decisionError" class="mt-0">
          {{ decisionError }}
        </notice-message>
        <v-textarea
          v-model="noteDraft"
          label="Note (optional) - recorded with the decision"
          rows="3"
          density="compact"
          hide-details="auto"
          maxlength="5000"
          :disabled="submitting !== null"
          :placeholder="stage.notePlaceholder" />
        <div class="d-flex flex-wrap align-center mt-3">
          <v-btn
            color="primary"
            variant="flat"
            :disabled="!canDecide || submitting !== null || forcing"
            :loading="submitting === 'proceed'"
            @click="openDecisionDialog('proceed')">
            <v-icon size="small" class="mr-2">mdi-check-all</v-icon>
            {{ stage.proceedLabel }}
          </v-btn>
          <v-btn
            color="secondary"
            variant="outlined"
            class="ml-2"
            :disabled="!canDecide || submitting !== null || forcing"
            :loading="submitting === 'not_proceed'"
            @click="openDecisionDialog('not_proceed')">
            <v-icon size="small" class="mr-2">mdi-close</v-icon>
            Do not proceed
          </v-btn>
          <span v-if="!canDecide" class="text-body-small text-medium-emphasis ml-3">
            Enabled once all {{ review.panelSize }} panel members have submitted.
          </span>
        </div>
      </v-card-text>
    </v-card>
  </div>

  <v-dialog v-model="showForceDialog" max-width="560" :persistent="forcing">
    <v-card>
      <v-card-title class="text-wrap">Force interview review?</v-card-title>
      <v-card-text>
        <p>
          Pending drafts remain private; late notes and chat stay open until a review decision. This
          opens review only - it does not proceed or reject the applicant.
        </p>
        <p class="my-3">
          {{ outstandingMembers.length }} outstanding:
          {{ outstandingMembers.map(memberName).join(", ") }}
        </p>
        <v-textarea
          v-model="forceReason"
          data-test="force-review-reason"
          label="Reason (required)"
          rows="3"
          maxlength="5000"
          counter="5000"
          :disabled="forcing" />
        <notice-message v-if="forceError" type="error">{{ forceError }}</notice-message>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn :disabled="forcing" @click="showForceDialog = false">Cancel</v-btn>
        <v-btn
          data-test="confirm-force-review"
          color="primary"
          :loading="forcing"
          :disabled="!validForceReason || forcing"
          @click="confirmForceReview">
          Open review
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-model="showDecisionDialog"
    :title="decisionDialogTitle"
    :message="decisionDialogMessage"
    :confirm-label="decisionDialogLabel"
    :confirm-color="pendingDecision === 'proceed' ? 'primary' : 'secondary'"
    :loading="submitting === pendingDecision"
    :error="decisionError"
    @confirm="confirmDecision" />
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from "vue";
import { useRouter, useRoute } from "vue-router";
import {
  carryHomeActionContext,
  homeActionBackLink,
  homeActionBackLabel,
} from "@/lib/home/homeActionNavigation";
import type {
  InterviewReview,
  InterviewReviewType,
  ReviewQuestionAnswer,
  ReviewPanelMember,
  ReviewDecision,
} from "@nlistly/shared";
import { interviewReviewStages, isInterviewReviewType } from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import { scoreSeverity } from "@/lib/recruitment/interviewScoring";

const router = useRouter();
const route = useRoute();
const applicantId = Number(route.params.applicantId);

// Stage-specific behavior comes from the shared review contract; invalid route types must not fetch.
const typeParam = route.params.type;
const reviewType: InterviewReviewType | null = isInterviewReviewType(typeParam) ? typeParam : null;
const stage = computed(() =>
  reviewType ? interviewReviewStages[reviewType] : interviewReviewStages.technical
);

const loading = ref(true);
const loadError = ref("");
const review = ref<InterviewReview | null>(null);

const showForceDialog = ref(false);
const forceReason = ref("");
const forceError = ref("");
const forcing = ref(false);
const outstandingMembers = computed(
  () => review.value?.panelMembers.filter((member) => !member.submitted) ?? []
);
const canDecide = computed(
  () =>
    !!review.value &&
    review.value.panelSize > 0 &&
    (review.value.allSubmitted || !!review.value.reviewOverride) &&
    !review.value.decision
);
const canForceReview = computed(
  () =>
    !!review.value &&
    review.value.panelSize > 0 &&
    !review.value.allSubmitted &&
    !review.value.reviewOverride &&
    !review.value.decision &&
    review.value.workflowStateName === stage.value.interviewLabel
);
const validForceReason = computed(
  () => forceReason.value.trim().length > 0 && forceReason.value.trim().length <= 5000
);

function openForceDialog() {
  if (!canForceReview.value || forcing.value || submitting.value) return;
  forceError.value = "";
  showForceDialog.value = true;
}

async function confirmForceReview() {
  if (
    !canForceReview.value ||
    !validForceReason.value ||
    forcing.value ||
    submitting.value ||
    !review.value ||
    !reviewType
  )
    return;
  forcing.value = true;
  forceError.value = "";
  try {
    const response = await fetch(
      `/api/applicants/${review.value.applicantId}/interview-review/${reviewType}/force-review`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: forceReason.value.trim() }),
      }
    );
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      forceError.value = payload?.error ?? "Unable to open interview review.";
      return;
    }
    review.value = payload as InterviewReview;
    showForceDialog.value = false;
    forceReason.value = "";
  } catch {
    forceError.value = "Unable to open interview review.";
  } finally {
    forcing.value = false;
  }
}

const noteDraft = ref("");
const decisionError = ref("");
const showDecisionDialog = ref(false);
const pendingDecision = ref<ReviewDecision | null>(null);
const submitting = ref<ReviewDecision | null>(null);
const openCells = ref<Record<string, boolean>>({});
const expandedSummaries = ref<Record<number, boolean>>({});

const candidateName = computed(() => {
  if (!review.value) return stage.value.reviewLabel;
  const name = [review.value.applicantFirstName, review.value.applicantLastName]
    .filter(Boolean)
    .join(" ");
  return name || stage.value.reviewLabel;
});

function memberName(member: ReviewPanelMember): string {
  return `${member.firstName} ${member.lastName}`.trim() || member.namecode || "Member";
}

function cellAnswer(rowIdx: number, member: ReviewPanelMember): ReviewQuestionAnswer | null {
  const question = review.value?.questions[rowIdx];
  if (!question) return null;
  return question.answers.find((answer) => answer.panelMemberId === member.panelMemberId) ?? null;
}

function cellRating(rowIdx: number, member: ReviewPanelMember): number | null {
  const answer = cellAnswer(rowIdx, member);
  return answer && !answer.skipped ? answer.rating : null;
}

function cellSkipped(rowIdx: number, member: ReviewPanelMember): boolean {
  return cellAnswer(rowIdx, member)?.skipped ?? false;
}

function cellNote(rowIdx: number, member: ReviewPanelMember): string {
  return cellAnswer(rowIdx, member)?.notes ?? "";
}

function hasNote(rowIdx: number, member: ReviewPanelMember): boolean {
  return (cellAnswer(rowIdx, member)?.notes ?? "").trim() !== "";
}

function cellNoteVisible(rowIdx: number, member: ReviewPanelMember): boolean {
  return !!openCells.value[`${rowIdx}:${member.id}`];
}

function toggleCell(rowIdx: number, member: ReviewPanelMember) {
  const key = `${rowIdx}:${member.id}`;
  openCells.value = { ...openCells.value, [key]: !openCells.value[key] };
}

function cellClass(rowIdx: number, member: ReviewPanelMember): string {
  const answer = cellAnswer(rowIdx, member);
  if (!answer || answer.skipped) return "matrix-cell-skipped";
  const severity = scoreSeverity(answer.rating);
  return severity ? `matrix-cell-${severity}` : "";
}

const decisionDialogTitle = computed(() =>
  pendingDecision.value === "proceed"
    ? `${stage.value.proceedLabel}?`
    : "Do not proceed with this applicant?"
);

const decisionDialogMessage = computed(() =>
  pendingDecision.value === "proceed"
    ? `The applicant will be moved to the ${stage.value.nextRoundLabel}. This decision is final and cannot be changed.`
    : "The applicant will be stopped on this path and marked rejected. This decision is final and cannot be changed."
);

const decisionDialogLabel = computed(() =>
  pendingDecision.value === "proceed" ? "Proceed" : "Do not proceed"
);

function openDecisionDialog(decision: ReviewDecision) {
  if (!canDecide.value || submitting.value || forcing.value) return;
  decisionError.value = "";
  pendingDecision.value = decision;
  showDecisionDialog.value = true;
}

async function confirmDecision() {
  if (
    !pendingDecision.value ||
    !review.value ||
    !canDecide.value ||
    submitting.value ||
    forcing.value ||
    !reviewType
  )
    return;
  const decision = pendingDecision.value;
  const trimmedNote = noteDraft.value.trim();
  submitting.value = decision;
  decisionError.value = "";
  try {
    const response = await fetch(
      `/api/applicants/${review.value.applicantId}/interview-review/${reviewType}/decision`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // null = no note; the endpoint rejects empty/whitespace strings.
        body: JSON.stringify({ decision, note: trimmedNote === "" ? null : trimmedNote }),
      }
    );
    const payload = (await response.json().catch(() => null)) as
      Partial<InterviewReview> | { error?: string } | null;
    if (response.ok) {
      // Adopt the terminal decision before navigating to avoid an undecided-state flicker.
      review.value = payload as InterviewReview;
      noteDraft.value = "";
      showDecisionDialog.value = false;
      submitting.value = null;
      void router.push(homeActionBackLink("/interviews", route));
      return;
    }
    // Preserve actionable server errors and keep the dialog open for retry.
    decisionError.value =
      (payload as { error?: string } | null)?.error ?? "Unable to record the decision.";
  } catch (error) {
    decisionError.value = "Unable to record the decision.";
    console.error("Error recording decision:", error);
  } finally {
    submitting.value = null;
  }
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

onMounted(async () => {
  if (!reviewType) {
    loadError.value = "Unknown interview review type.";
    loading.value = false;
    return;
  }
  try {
    const response = await fetch(`/api/applicants/${applicantId}/interview-review/${reviewType}`);
    if (response.ok) {
      review.value = (await response.json()) as InterviewReview;
    } else if (response.status === 401) {
      // Session expired: the guard handles the redirect to login.
      router.replace("/");
    } else {
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      loadError.value =
        payload?.error ??
        (response.status === 404
          ? `This applicant has no ${stage.value.interviewLabel.toLowerCase()} to review.`
          : "Unable to load the interview review.");
    }
  } catch (error) {
    loadError.value = "Unable to load the interview review.";
    console.error("Error loading review:", error);
  } finally {
    loading.value = false;
  }
});
</script>

<style scoped>
.summary-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 16px 24px;
}

@media (min-width: 960px) {
  .summary-grid {
    grid-template-columns: repeat(4, 1fr);
  }
}

.rar-link {
  min-width: 0;
  height: auto;
}

.rar-link:hover {
  text-decoration: underline;
}

.meta-label {
  gap: 6px;
}

.score-header {
  padding: 10px 20px;
}

.question-header-row {
  min-height: 28px;
}

.matrix-header {
  padding: 10px 20px 0;
}

.matrix-table {
  --matrix-question-min-width: 260px;
}

.summary-toggle {
  scroll-margin-inline-start: var(--matrix-question-min-width);
}

.matrix-question-col {
  position: sticky;
  left: 0;
  z-index: 1;
  min-width: var(--matrix-question-min-width);
  max-width: 380px;
}

thead .matrix-question-col {
  z-index: 3;
}

.matrix-member-col,
.matrix-summary-col {
  min-width: 170px;
  max-width: 220px;
}

.matrix-summary-col {
  vertical-align: top;
}

.member-summary {
  max-height: 72px;
  overflow: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.member-summary-expanded {
  max-height: none;
}

.matrix-cell {
  padding: 4px 10px;
  border: 1px solid rgba(var(--v-theme-on-surface), 0.15);
  background: rgba(var(--v-theme-on-surface), 0.04);
  user-select: none;
}

.matrix-cell:hover {
  background: rgba(var(--v-theme-primary), 0.08);
}

.matrix-cell-low-0 {
  background: rgba(var(--v-theme-error), 0.08);
  border-color: rgba(var(--v-theme-error), 0.3);
}

.matrix-cell-low-1 {
  background: rgba(var(--v-theme-error), 0.16);
  border-color: rgba(var(--v-theme-error), 0.5);
}

.matrix-cell-low-2 {
  background: rgba(var(--v-theme-error), 0.28);
  border-color: rgba(var(--v-theme-error), 0.7);
}

.matrix-cell-high-0 {
  background: rgba(var(--v-theme-success), 0.08);
  border-color: rgba(var(--v-theme-success), 0.3);
}

.matrix-cell-high-1 {
  background: rgba(var(--v-theme-success), 0.16);
  border-color: rgba(var(--v-theme-success), 0.5);
}

.matrix-cell-high-2 {
  background: rgba(var(--v-theme-success), 0.28);
  border-color: rgba(var(--v-theme-success), 0.7);
}

.matrix-cell-skipped {
  background: rgba(var(--v-theme-on-surface), 0.06);
  color: rgba(var(--v-theme-on-surface), 0.6);
}

.matrix-cell-empty {
  border: none;
  background: transparent;
  cursor: default;
}

.cell-note {
  border-left: 3px solid rgb(var(--v-theme-primary));
  background: rgba(var(--v-theme-primary), 0.07);
  white-space: pre-wrap;
}

.decision-banner-proceed {
  border-left: 4px solid rgb(var(--v-theme-success));
}

.decision-banner-rejected {
  border-left: 4px solid rgb(var(--v-theme-error));
}

.back-to-applicants {
  max-width: 100%;
}
</style>
