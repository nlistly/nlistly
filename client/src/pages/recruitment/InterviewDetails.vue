<template>
  <page-header :title="candidateTitle" />

  <v-btn
    variant="text"
    size="small"
    prepend-icon="mdi-arrow-left"
    :to="homeActionBackLink('/interviews', route)"
    class="mb-2"
    data-test="back-to-interviews">
    {{ homeActionBackLabel("Interviews", route) }}
  </v-btn>

  <loading-indicator v-if="loading" />

  <notice-message type="error" v-if="errorMessage">{{ errorMessage }}</notice-message>

  <div v-else-if="interview" class="pt-2">
    <notice-message v-if="isReviewDecided" type="info" class="mb-4">
      A review decision has been recorded. Notes, ratings and chat are now read-only. Unsubmitted
      drafts remain private and have not been published.
    </notice-message>
    <interview-calendar-download :interview-id="interview.id" class="mb-4" />
    <v-card class="mb-6 rounded-lg" elevation="1">
      <v-card-text class="pa-4">
        <div class="summary-grid">
          <div>
            <div
              class="meta-label d-flex align-center text-body-small font-weight-bold text-uppercase mb-1 text-medium-emphasis">
              <v-icon size="small" color="primary">mdi-calendar-clock</v-icon>
              When
            </div>
            <div class="text-body-medium text-high-emphasis">
              {{ formatDate(interview.scheduledAt) }}
            </div>
          </div>
          <div>
            <div
              class="meta-label d-flex align-center text-body-small font-weight-bold text-uppercase mb-1 text-medium-emphasis">
              <v-icon size="small" color="primary">mdi-map-marker</v-icon>
              Where
            </div>
            <div class="text-body-medium text-high-emphasis">
              {{ interview.locationName }} - {{ interview.roomName }}
            </div>
          </div>
          <div>
            <div
              class="meta-label d-flex align-center text-body-small font-weight-bold text-uppercase mb-1 text-medium-emphasis">
              <v-icon size="small" color="primary">mdi-briefcase-variant-outline</v-icon>
              Role
            </div>
            <v-btn
              v-if="can('manage:rar')"
              size="small"
              color="primary"
              variant="text"
              :to="`/rar/${interview.rarId}`">
              {{ interview.roleName || "(no role)" }}
            </v-btn>
            <div v-else-if="canOpenJobSummary">
              <span>{{ interview.roleName || "(no role)" }}</span>
              <v-btn size="small" color="primary" variant="text" @click="showRarInfo = true">
                RAR Info
              </v-btn>
            </div>
            <span v-else>{{ interview.roleName || "(no role)" }}</span>
          </div>
          <div>
            <div
              class="meta-label d-flex align-center text-body-small font-weight-bold text-uppercase mb-1 text-medium-emphasis">
              <v-icon size="small" color="primary">mdi-message-text-outline</v-icon>
              Type
            </div>
            <div class="d-flex flex-wrap">
              <v-chip
                size="small"
                :color="interview.interviewType === 'technical' ? 'primary' : 'info'"
                variant="outlined"
                class="mr-1">
                {{ interviewTypeLabel }}
              </v-chip>
              <v-chip v-if="isInterviewComplete" size="small" color="success" variant="tonal">
                <v-icon size="small" class="mr-1">mdi-check-all</v-icon>
                Complete
              </v-chip>
            </div>
          </div>
          <div>
            <div
              class="meta-label d-flex align-center text-body-small font-weight-bold text-uppercase mb-1 text-medium-emphasis">
              <v-icon size="small" color="primary">mdi-account-group</v-icon>
              Panel
              <span
                v-if="publishedCount > 0 && !isInterviewComplete"
                class="text-body-small text-medium-emphasis">
                ({{ publishedCount }}/{{ panelMemberCount }} published)
              </span>
            </div>
            <div class="d-flex flex-wrap">
              <v-chip
                v-for="member in interview.panelMembers"
                :key="member.id"
                size="small"
                color="secondary"
                variant="tonal"
                class="mr-1 mb-1">
                {{ `${member.firstName} ${member.lastName}`.trim() }}
                <v-icon v-if="member.published" size="small" color="success" class="ml-1">
                  mdi-check
                </v-icon>
              </v-chip>
              <span
                v-if="!interview.panelMembers || interview.panelMembers.length === 0"
                class="text-body-small text-medium-emphasis">
                No panel members assigned
              </span>
            </div>
          </div>
        </div>
      </v-card-text>
    </v-card>

    <v-card class="v-card--questions rounded-lg" elevation="1">
      <div class="question-header bg-surface">
        <div class="question-header-row d-flex align-center ga-2 flex-wrap">
          <v-icon color="primary">mdi-message-text-outline</v-icon>
          <span class="text-title-large font-weight-medium">Interview Questions</span>
          <v-spacer />
          <span class="text-body-medium text-medium-emphasis">
            {{ answeredCount }} answered{{ skippedCount ? ` · ${skippedCount} skipped` : "" }} of
            {{ questions.length }}
            <span class="progress-pct text-body-medium font-weight-bold ms-1">
              {{ progressPct }}%
            </span>
          </span>
        </div>

        <v-progress-linear
          :modelValue="progressPct"
          height="8"
          rounded
          color="primary"
          class="question-header-progress" />
      </div>

      <div v-if="showEarlyEntry" class="px-4 pt-3">
        <notice-message type="info">
          This interview hasn't started yet - questions, notes and ratings are disabled by default
          until it does.
        </notice-message>
        <v-btn
          variant="tonal"
          size="small"
          prepend-icon="mdi-lock-open-outline"
          class="mb-3"
          @click="requestEarlyEntry()">
          Enable early entry
        </v-btn>
      </div>

      <v-card-text v-if="questions.length > 0" class="pt-4">
        <div
          v-for="(question, index) in questions"
          :key="question.id"
          class="question-block"
          :class="{
            'question-completed': isAnswered(question),
            'question-skipped': isSkipped(question),
          }">
          <div class="d-flex align-center mb-1 flex-wrap">
            <v-chip
              size="x-small"
              variant="tonal"
              :color="
                isAnswered(question) ? 'success' : isSkipped(question) ? 'warning' : 'primary'
              "
              class="mr-2">
              {{ index + 1 }}
            </v-chip>
            <span class="text-body-large font-weight-medium">{{ question.question }}</span>
            <v-chip
              v-if="isSkipped(question)"
              size="x-small"
              color="warning"
              variant="tonal"
              class="ml-2">
              <v-icon size="small" class="mr-1">mdi-skip-next</v-icon>
              Skipped
            </v-chip>
            <v-spacer />
            <v-chip size="x-small" variant="outlined" color="secondary">
              <v-icon size="small" class="mr-1">mdi-scale-balance</v-icon>
              {{ question.weight }}
            </v-chip>
          </div>
          <div
            v-if="!question.appliesToAllRoles && question.roleNames.length > 0"
            class="text-body-small text-medium-emphasis mb-1">
            Applies to: {{ question.roleNames.join(", ") }}
          </div>
          <div v-if="question.expectedAnswer">
            <v-btn
              variant="text"
              size="small"
              class="mt-1"
              @click="showAnswer[question.id] = !showAnswer[question.id]">
              <v-icon size="small" class="mr-1">mdi-eye</v-icon>
              {{ showAnswer[question.id] ? "Hide" : "Show" }} expected answer
            </v-btn>
            <v-expand-transition>
              <div v-show="showAnswer[question.id]" class="answer-reveal text-body-medium">
                {{ question.expectedAnswer }}
              </div>
            </v-expand-transition>
          </div>

          <div class="d-flex align-center flex-wrap mt-3 rating-row">
            <span class="text-body-small font-weight-bold text-uppercase text-medium-emphasis">
              Rate answer
            </span>
            <div class="d-flex align-center ml-1">
              <v-btn
                v-for="star in 5"
                :key="star"
                variant="text"
                density="compact"
                icon
                size="small"
                :color="(ratingDrafts[question.id] ?? 0) >= star ? 'warning' : undefined"
                :disabled="fieldsLocked"
                :aria-label="`${star} of 5 stars`"
                :title="(ratingDrafts[question.id] ?? 0) >= star ? 'Clear rating' : `${star} of 5`"
                @click="
                  setRating(question.id, (ratingDrafts[question.id] ?? 0) === star ? null : star)
                ">
                <v-icon size="small">
                  {{ (ratingDrafts[question.id] ?? 0) >= star ? "mdi-star" : "mdi-star-outline" }}
                </v-icon>
              </v-btn>
            </div>
            <v-btn
              size="small"
              variant="tonal"
              class="ml-2"
              :color="(ratingDrafts[question.id] ?? null) === 0 ? 'error' : 'default'"
              :disabled="fieldsLocked"
              :aria-pressed="(ratingDrafts[question.id] ?? null) === 0"
              :title="
                (ratingDrafts[question.id] ?? null) === 0
                  ? 'Clear no-score'
                  : 'Mark this answer as a 0 (no score)'
              "
              @click="setRating(question.id, (ratingDrafts[question.id] ?? null) === 0 ? null : 0)">
              <v-icon size="small" class="mr-1">
                {{
                  (ratingDrafts[question.id] ?? null) === 0
                    ? "mdi-thumb-down"
                    : "mdi-thumb-down-outline"
                }}
              </v-icon>
              No score
            </v-btn>
            <v-spacer />
            <v-btn
              size="small"
              variant="tonal"
              :color="isSkipped(question) ? 'warning' : 'default'"
              :disabled="fieldsLocked"
              @click="toggleSkipped(question.id)">
              <v-icon size="small" class="mr-1">
                {{ isSkipped(question) ? "mdi-check" : "mdi-skip-next" }}
              </v-icon>
              {{ isSkipped(question) ? "Skipped" : "Mark skipped" }}
            </v-btn>
          </div>

          <v-textarea
            v-model="noteDrafts[question.id]"
            label="Your note (private to you, for this interview)"
            rows="3"
            density="compact"
            hide-details="auto"
            class="mt-2"
            :readonly="fieldsLocked"
            @update:model-value="onNoteInput(question.id)" />
          <div class="d-flex align-center note-status">
            <template v-if="noteState[question.id] === 'saving'">
              <v-icon size="small" class="mr-1">mdi-sync</v-icon>
              <span class="text-body-small text-medium-emphasis">Saving…</span>
            </template>
            <template v-else-if="noteState[question.id] === 'error'">
              <v-icon size="small" color="error" class="mr-1">mdi-alert-circle</v-icon>
              <span class="text-body-small text-error mr-2">Couldn't save your response</span>
              <v-btn
                size="x-small"
                variant="text"
                density="compact"
                color="error"
                @click="saveNow(question.id)">
                Retry
              </v-btn>
            </template>
            <template v-else-if="isDirty(question)">
              <span class="text-body-small text-medium-emphasis">Unsaved…</span>
            </template>
            <template
              v-else-if="
                (noteDrafts[question.id] ?? '').trim() !== '' ||
                (ratingDrafts[question.id] ?? null) !== null
              ">
              <v-icon size="small" color="success" class="mr-1">mdi-check</v-icon>
              <span class="text-body-small text-medium-emphasis">Saved</span>
            </template>
          </div>
        </div>
      </v-card-text>
      <v-card-text v-else>
        <p class="text-body-large text-medium-emphasis mb-2">
          No questions apply to this interview yet.
        </p>
        <notice-message v-if="questionsError" type="error">
          {{ questionsError }}
        </notice-message>
      </v-card-text>

      <v-card-actions>
        <v-spacer></v-spacer>
        <v-btn color="primary" @click="goBack">
          <v-icon size="24" class="mr-2">mdi-arrow-left</v-icon>
          Back
        </v-btn>
      </v-card-actions>
    </v-card>

    <v-card v-if="questions.length > 0" class="mt-6 rounded-lg" elevation="1">
      <div class="score-header">
        <div class="question-header-row d-flex align-center ga-2 flex-wrap">
          <v-icon color="primary">mdi-scale-balance</v-icon>
          <span class="text-title-large font-weight-medium">Score Summary</span>
          <v-spacer />
          <div
            class="score-total"
            :class="totalTone === 'primary' ? undefined : `score-total-${totalTone}`">
            <span class="score-total-value text-display-small font-weight-bold">
              {{ totalScore }}
            </span>
            <span class="score-total-max text-title-large font-weight-bold">
              / {{ maxPossible }}
            </span>
            <span class="score-total-pct text-body-medium font-weight-bold">{{ scorePct }}%</span>
          </div>
        </div>
      </div>
      <v-card-text class="pt-2">
        <v-table density="compact" class="score-table w-100">
          <thead>
            <tr>
              <th class="text-center" style="width: 6%">#</th>
              <th class="text-left" style="width: 54%">Question</th>
              <th class="text-center" style="width: 14%">Rating</th>
              <th class="text-center" style="width: 10%">Weight</th>
              <th class="text-right" style="width: 12%">Points</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in scoreRows"
              :key="row.id"
              :class="
                scoreSeverity(row.rating)
                  ? `score-row-${scoreSeverity(row.rating)}`
                  : row.status === 'skipped'
                    ? 'score-row-skipped'
                    : undefined
              ">
              <td class="text-center text-medium-emphasis">{{ row.index }}</td>
              <td class="text-left score-q text-no-wrap">{{ row.question }}</td>
              <td class="text-center">
                <template v-if="row.status === 'rated'">
                  <span
                    :class="
                      scoreSeverity(row.rating)
                        ? `score-row-${scoreSeverity(row.rating)}-rating`
                        : undefined
                    ">
                    {{ row.rating }}/5
                  </span>
                </template>
                <span v-else-if="row.status === 'skipped'" class="text-medium-emphasis">
                  skipped
                </span>
                <span v-else class="text-medium-emphasis">not rated</span>
              </td>
              <td class="text-center">{{ row.weight }}</td>
              <td
                class="text-right"
                :class="
                  row.points == null
                    ? 'text-medium-emphasis'
                    : scoreSeverity(row.rating) != null
                      ? `score-row-${scoreSeverity(row.rating)}-points`
                      : 'font-weight-medium'
                ">
                {{ row.points == null ? "-" : row.points }}
              </td>
            </tr>
          </tbody>
        </v-table>
      </v-card-text>
    </v-card>

    <v-card class="rounded-lg mt-6" data-test="v-card--summary" elevation="1">
      <div class="score-header">
        <div class="question-header-row mb-0 d-flex align-center ga-2 flex-wrap">
          <v-icon color="primary">mdi-note-text</v-icon>
          <span class="text-title-large font-weight-medium">Interview Notes</span>
          <v-chip
            v-if="isNotesPublished"
            size="x-small"
            color="success"
            variant="tonal"
            class="ml-2">
            <v-icon size="small" class="mr-1">mdi-check-all</v-icon>
            Published
          </v-chip>
          <v-spacer />
          <div class="d-flex align-center note-status">
            <template v-if="!isNotesPublished && notesState === 'saving'">
              <v-icon size="small" class="mr-1">mdi-sync</v-icon>
              <span class="text-body-small text-medium-emphasis">Saving…</span>
            </template>
            <template v-else-if="!isNotesPublished && notesState === 'error'">
              <v-icon size="small" color="error" class="mr-1">mdi-alert-circle</v-icon>
              <span class="text-body-small text-error mr-2">Couldn't save your notes</span>
              <v-btn
                size="x-small"
                variant="text"
                density="compact"
                color="error"
                @click="saveNotesNow()">
                Retry
              </v-btn>
            </template>
            <template v-else-if="!isNotesPublished && isNotesDirty()">
              <span class="text-body-small text-medium-emphasis">Unsaved…</span>
            </template>
            <template
              v-else-if="
                !isNotesPublished &&
                (notesDraft.trim() !== '' || (myPanelMember?.finalSummary ?? '') !== '')
              ">
              <v-icon size="small" color="success" class="mr-1">mdi-check</v-icon>
              <span class="text-body-small text-medium-emphasis">Saved</span>
            </template>
          </div>
        </div>
      </div>
      <v-card-text>
        <notice-message v-if="notesError" type="error">{{ notesError }}</notice-message>
        <v-textarea
          v-model="notesDraft"
          rows="5"
          auto-grow
          :readonly="fieldsLocked"
          :placeholder="
            isNotesPublished
              ? 'Your notes are final - no further edits.'
              : 'Add your overall notes on the interview - strengths, concerns, and your recommendation.'
          "
          data-test="final-summary-textarea"
          @update:modelValue="onNotesInput" />
      </v-card-text>
      <v-card-actions class="justify-start">
        <v-btn
          v-if="!fieldsLocked"
          color="secondary"
          class="ml-2"
          data-test="complete-notes"
          size="large"
          elevation="2"
          @click="openCompleteDialog()">
          <v-icon size="large" class="mr-2">mdi-check-all</v-icon>
          Complete
        </v-btn>
      </v-card-actions>
    </v-card>
    <interview-chat
      v-if="canOpenJobSummary && user?.employeeId"
      :key="`${interview.id}:${user.employeeId}`"
      :interview-id="interview.id"
      :employee-id="user.employeeId"
      :read-only="isReviewDecided || isNotesPublished || publishing" />
  </div>

  <v-card v-else>
    <v-card-text class="py-12 text-center">
      <h3 class="text-headline-small font-weight-bold mb-2">Interview Not Found</h3>
      <p class="text-body-large text-medium-emphasis">
        The interview you are looking for does not exist.
      </p>
      <v-btn color="primary" class="mt-4" @click="goBack">Return to Interviews</v-btn>
    </v-card-text>
  </v-card>

  <interview-job-summary
    v-if="showRarInfo && canOpenJobSummary && interview"
    :interview-id="String(interview.id)"
    @close="showRarInfo = false" />

  <confirm-dialog
    v-model="showCompleteDialog"
    title="Complete your interview notes?"
    message="Your notes and ratings will be finalised and locked, and you will no longer be able to send chat messages. You won't be able to change your notes afterwards."
    confirm-label="Complete"
    :loading="publishing"
    :error="publishError"
    @confirm="confirmComplete" />

  <confirm-dialog
    v-model="showEarlyEntryDialog"
    title="Enable early entry?"
    :message="earlyEntryMessage"
    confirm-label="Enable early entry"
    @confirm="confirmEarlyEntry" />
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, computed } from "vue";
import { useRouter, useRoute } from "vue-router";
import { homeActionBackLink, homeActionBackLabel } from "@/lib/home/homeActionNavigation";
import type { InterviewWithPanelMemberInfo, InterviewQuestionWithNote } from "@nlistly/shared";
import { isPanelMember, useCurrentUser } from "@/composables/platform/useCurrentUser";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import InterviewCalendarDownload from "@/components/recruitment/InterviewCalendarDownload.vue";
import InterviewChat from "@/components/recruitment/InterviewChat.vue";
import InterviewJobSummary from "@/pages/recruitment/InterviewJobSummary.vue";
import {
  buildScoreRows,
  totalScore as scoreTotal,
  maxPossible as scoreMax,
  scorePct as scorePctOf,
  totalTone as scoreTone,
  scoreSeverity,
  type ScoreRow,
} from "@/lib/recruitment/interviewScoring";

type SaveStatus = "saving" | "error";

const router = useRouter();
const route = useRoute();
const { user, getMe, can } = useCurrentUser();
const loading = ref(true);
const errorMessage = ref("");
const interview = ref<InterviewWithPanelMemberInfo | null>(null);
const showRarInfo = ref(false);
const canOpenJobSummary = computed(
  () => !!interview.value && isPanelMember(user.value?.employeeId, interview.value.panelMembers)
);

const questions = ref<InterviewQuestionWithNote[]>([]);
const noteDrafts = ref<Record<number, string>>({});
const ratingDrafts = ref<Record<number, number | null>>({});
const skippedDrafts = ref<Record<number, boolean>>({});
const savedNotes = ref<Record<number, string>>({});
const savedRatings = ref<Record<number, number | null>>({});
const savedSkipped = ref<Record<number, boolean>>({});

/** Draft ratings take precedence so chips and scores update before autosave completes. */
function currentRating(question: InterviewQuestionWithNote): number | null {
  const draft = ratingDrafts.value[question.id];
  return draft === undefined ? question.rating : draft;
}

const noteState = ref<Record<number, SaveStatus>>({});
const showAnswer = ref<Record<number, boolean>>({});
const questionsError = ref("");
const saveTimers: Record<number, ReturnType<typeof setTimeout>> = {};
const questionSaves = new Map<number, Promise<boolean>>();

const id = Number(route.params.id);

onMounted(async () => {
  // Re-evaluate early-entry locking while the page stays open across the start time.
  earlyEntryTimer = setInterval(() => {
    now.value = new Date();
  }, 30_000);
  try {
    const me = await getMe();
    if (!me) {
      router.replace("/");
      return;
    }

    const response = await fetch(`/api/interviews/${id}`);
    if (response.ok) {
      interview.value = await response.json();
      hydrateNotes();
      await loadQuestions();
    } else {
      errorMessage.value = "Unable to load interview details.";
      console.error("Failed to load interview:", response.statusText);
    }
  } catch (error) {
    errorMessage.value = "Unable to load interview details.";
    console.error("Error loading interview:", error);
  } finally {
    loading.value = false;
  }
});

onBeforeUnmount(() => {
  if (earlyEntryTimer) {
    clearInterval(earlyEntryTimer);
    earlyEntryTimer = undefined;
  }
  // Flush dirty drafts on unmount so pending debounce timers cannot discard edits.
  // Requests are fire-and-forget and may complete after unmount.
  for (const key of Object.keys(saveTimers)) {
    clearTimeout(saveTimers[Number(key)]);
  }
  if (notesSaveTimer) {
    clearTimeout(notesSaveTimer);
  }
  for (const question of questions.value) {
    if (isDirty(question)) void saveNow(question.id);
  }
  if (isNotesDirty() && !isNotesPublished.value) void saveNotesNow();
});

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

const interviewTypeLabel = computed(() => {
  if (!interview.value) return "";
  if (interview.value.interviewType === "technical") return "Technical";
  if (interview.value.interviewType === "soft-skills") return "Soft skills";
  return interview.value.interviewType;
});

const candidateTitle = computed(() => {
  if (!interview.value) return "Interview Details";
  const name = [interview.value.applicantFirstName, interview.value.applicantLastName]
    .filter(Boolean)
    .join(" ");
  return name || "Interview Details";
});

function isSkipped(question: InterviewQuestionWithNote): boolean {
  return !!skippedDrafts.value[question.id];
}

function isAnswered(question: InterviewQuestionWithNote): boolean {
  if (isSkipped(question)) return false;
  const hasNote = (noteDrafts.value[question.id] ?? "").trim() !== "";
  const hasRating = (ratingDrafts.value[question.id] ?? null) !== null;
  return hasNote || hasRating;
}

function isDirty(question: InterviewQuestionWithNote): boolean {
  const noteChanged =
    (noteDrafts.value[question.id] ?? "").trim() !== (savedNotes.value[question.id] ?? "");
  const ratingChanged =
    (ratingDrafts.value[question.id] ?? null) !== (savedRatings.value[question.id] ?? null);
  const skippedChanged = !!skippedDrafts.value[question.id] !== !!savedSkipped.value[question.id];
  return noteChanged || ratingChanged || skippedChanged;
}

const answeredCount = computed(() => questions.value.filter(isAnswered).length);

const skippedCount = computed(
  () => questions.value.filter((question) => isSkipped(question)).length
);

const progressPct = computed(() =>
  questions.value.length === 0
    ? 0
    : Math.round(((answeredCount.value + skippedCount.value) / questions.value.length) * 100)
);

const scoreRows = computed<ScoreRow[]>(() =>
  buildScoreRows(questions.value, currentRating, isSkipped)
);

const totalScore = computed(() => scoreTotal(scoreRows.value));

const maxPossible = computed(() => scoreMax(questions.value, isSkipped));
const scorePct = computed(() => scorePctOf(totalScore.value, maxPossible.value));

const totalTone = computed(() => scoreTone(scoreRows.value));

// Each panellist owns an independently autosaved draft; publishing makes it read-only.
const myPanelMember = computed(() => {
  if (!interview.value || user.value?.employeeId == null) return null;
  return interview.value.panelMembers.find((m) => m.id === user.value!.employeeId) ?? null;
});

const isNotesPublished = computed(() => myPanelMember.value?.published ?? false);
const isReviewDecided = computed(() => interview.value?.reviewDecided ?? false);

// Early entry requires confirmation more than 30 minutes before start.
// Consent is page-local; reload restores the lock. Published notes remain read-only.
const now = ref(new Date());
let earlyEntryTimer: ReturnType<typeof setInterval> | undefined;

const editingEnabled = ref(false);
const showEarlyEntryDialog = ref(false);

const isNotYetStarted = computed(() => {
  if (!interview.value) return false;
  return new Date(interview.value.scheduledAt).getTime() - now.value.getTime() > 30 * 60 * 1000;
});

const draftWritesLocked = computed(
  () =>
    isReviewDecided.value ||
    isNotesPublished.value ||
    (isNotYetStarted.value && !editingEnabled.value)
);
const fieldsLocked = computed(() => draftWritesLocked.value || publishing.value);

const showEarlyEntry = computed(
  () =>
    isNotYetStarted.value &&
    !editingEnabled.value &&
    !isNotesPublished.value &&
    !isReviewDecided.value
);

const earlyEntryMessage = computed(() =>
  interview.value
    ? `This interview hasn't started yet (scheduled for ${formatDate(interview.value.scheduledAt)}). Questions, notes and ratings are disabled by default - enabling early entry lets you work on them now.`
    : "This interview hasn't started yet."
);

function requestEarlyEntry() {
  showEarlyEntryDialog.value = true;
}

function confirmEarlyEntry() {
  editingEnabled.value = true;
  showEarlyEntryDialog.value = false;
}

const publishedCount = computed(() => interview.value?.publishedCount ?? 0);
const panelMemberCount = computed(() => interview.value?.panelMembers.length ?? 0);
const isInterviewComplete = computed(() => interview.value?.isComplete ?? false);

const notesDraft = ref("");
const notesState = ref<"idle" | "saving" | "error">("idle");
const notesError = ref("");
const publishing = ref(false);
const publishError = ref("");
const showCompleteDialog = ref(false);
let notesSaveTimer: ReturnType<typeof setTimeout> | undefined;
let notesSave: Promise<boolean> | undefined;

function hydrateNotes() {
  notesDraft.value = myPanelMember.value?.finalSummary ?? "";
  notesState.value = "idle";
  notesError.value = "";
  publishError.value = "";

  errorMessage.value = "";
}

function isNotesDirty(): boolean {
  const existing = myPanelMember.value?.finalSummary ?? "";
  return notesDraft.value.trim() !== existing;
}

function commitSummary(summary: string | null) {
  if (!myPanelMember.value) return;
  myPanelMember.value.finalSummary = summary;
}

function onNotesInput() {
  if (fieldsLocked.value) return;
  if (notesState.value === "error") {
    notesState.value = "idle";
  }
  if (notesSaveTimer) {
    clearTimeout(notesSaveTimer);
  }
  notesSaveTimer = setTimeout(() => saveNotesNow(), 800);
}

function saveNotesNow(): Promise<boolean> {
  if (notesSave) return notesSave;
  if (!interview.value || !isNotesDirty() || draftWritesLocked.value) return Promise.resolve(true);
  notesSave = saveSummaryDrafts().finally(() => {
    notesSave = undefined;
  });
  return notesSave;
}

function adoptReviewDecision(status: number, payload: { code?: string } | null) {
  if (status !== 409 || payload?.code !== "interview_review_decided" || !interview.value) return;
  interview.value.reviewDecided = true;
  showCompleteDialog.value = false;
  showEarlyEntryDialog.value = false;
}

async function saveSummaryDrafts(): Promise<boolean> {
  while (isNotesDirty()) {
    const notes = notesDraft.value.trim();
    notesState.value = "saving";
    notesError.value = "";
    try {
      const response = await fetch(`/api/interviews/${id}/final-summary`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },

        body: JSON.stringify({ summary: notes === "" ? null : notes }),
      });
      if (!response.ok) {
        notesState.value = "error";
        const payload = (await response.json().catch(() => null)) as {
          error?: string;
          code?: string;
        } | null;
        adoptReviewDecision(response.status, payload);
        notesError.value = payload?.error ?? "Unable to save the interview notes.";
        return false;
      }
      commitSummary(notes === "" ? null : notes);
    } catch {
      notesState.value = "error";
      notesError.value = "Unable to save the interview notes.";
      return false;
    }
  }
  notesState.value = "idle";
  return true;
}

/**
 * Freeze editing, drain all pending/latest drafts, then irreversibly publish.
 * A failed save leaves drafts editable and the confirmation open for retry.
 */
async function publishNotes(): Promise<boolean> {
  if (!interview.value || fieldsLocked.value || publishing.value) {
    return false;
  }
  publishError.value = "";
  publishing.value = true;
  try {
    for (const key of Object.keys(saveTimers)) {
      clearTimeout(saveTimers[Number(key)]);
      delete saveTimers[Number(key)];
    }
    if (notesSaveTimer) {
      clearTimeout(notesSaveTimer);
      notesSaveTimer = undefined;
    }
    const saved = await Promise.all([
      ...questions.value.map((question) => saveNow(question.id)),
      saveNotesNow(),
    ]);
    if (saved.some((success) => !success)) {
      publishError.value =
        notesError.value ||
        "Couldn't save all your responses and notes. Please retry before completing.";
      return false;
    }
    const summary = notesDraft.value.trim();
    const response = await fetch(`/api/interviews/${interview.value.id}/publish-notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ summary: summary === "" ? null : summary }),
    });
    if (response.ok) {
      if (myPanelMember.value) {
        myPanelMember.value.published = true;
      }
      commitSummary(summary === "" ? null : summary);

      if (interview.value) {
        const members = interview.value.panelMembers;
        interview.value.publishedCount = members.filter((m) => m.published).length;
        interview.value.isComplete =
          members.length > 0 && interview.value.publishedCount === members.length;
      }
      notesState.value = "idle";
      return true;
    }
    const payload = (await response.json().catch(() => null)) as {
      error?: string;
      code?: string;
    } | null;
    adoptReviewDecision(response.status, payload);
    publishError.value = payload?.error ?? "Unable to publish your notes.";
    return false;
  } catch (error) {
    publishError.value = "Unable to publish your notes.";
    console.error("Error publishing notes:", error);
    return false;
  } finally {
    publishing.value = false;
  }
}

function openCompleteDialog() {
  publishError.value = "";
  showCompleteDialog.value = true;
}

async function confirmComplete() {
  if (publishing.value) return;
  const published = await publishNotes();
  if (published) {
    showCompleteDialog.value = false;
    router.push(homeActionBackLink("/interviews", route));
  }
}

async function loadQuestions() {
  try {
    const response = await fetch(`/api/interviews/${id}/questions`);
    if (response.ok) {
      const loaded = (await response.json()) as InterviewQuestionWithNote[];
      questions.value = loaded;
      const drafts: Record<number, string> = {};
      const ratings: Record<number, number | null> = {};
      const skipped: Record<number, boolean> = {};
      const saved: Record<number, string> = {};
      const savedRating: Record<number, number | null> = {};
      const savedSkip: Record<number, boolean> = {};
      const reveal: Record<number, boolean> = {};
      for (const question of loaded) {
        const note = question.note ?? "";
        drafts[question.id] = note;
        saved[question.id] = note.trim();
        const effectiveRating = question.skipped ? null : (question.rating ?? null);
        ratings[question.id] = effectiveRating;
        savedRating[question.id] = effectiveRating;
        skipped[question.id] = !!question.skipped;
        savedSkip[question.id] = !!question.skipped;
        reveal[question.id] = false;
      }
      noteDrafts.value = drafts;
      ratingDrafts.value = ratings;
      skippedDrafts.value = skipped;
      savedNotes.value = saved;
      savedRatings.value = savedRating;
      savedSkipped.value = savedSkip;
      showAnswer.value = reveal;
    } else if (response.status !== 401) {
      questionsError.value = "Unable to load interview questions.";
      console.error("Failed to load questions:", response.statusText);
    }
  } catch (error) {
    questionsError.value = "Unable to load interview questions.";
    console.error("Error loading questions:", error);
  }
}

function onNoteInput(questionId: number) {
  if (fieldsLocked.value) return;
  if (noteState.value[questionId] === "error") {
    delete noteState.value[questionId];
  }
  if (saveTimers[questionId]) {
    clearTimeout(saveTimers[questionId]);
  }
  saveTimers[questionId] = setTimeout(() => saveNow(questionId), 800);
}

function setRating(questionId: number, value: number | null) {
  if (fieldsLocked.value) return;
  if (noteState.value[questionId] === "error") {
    delete noteState.value[questionId];
  }
  // Rating and skip are mutually exclusive.
  if (value !== null && skippedDrafts.value[questionId]) {
    skippedDrafts.value[questionId] = false;
  }
  ratingDrafts.value[questionId] = value;
  void saveNow(questionId);
}

function toggleSkipped(questionId: number) {
  if (fieldsLocked.value) return;
  if (noteState.value[questionId] === "error") {
    delete noteState.value[questionId];
  }
  const next = !skippedDrafts.value[questionId];
  skippedDrafts.value[questionId] = next;
  if (next) {
    ratingDrafts.value[questionId] = null;
  }
  void saveNow(questionId);
}

/** Share one drain per question; acknowledge snapshots, never rewrite live drafts. */
function saveNow(questionId: number): Promise<boolean> {
  if (draftWritesLocked.value) return Promise.resolve(false);
  const pending = questionSaves.get(questionId);
  if (pending) return pending;
  const question = questions.value.find((item) => item.id === questionId);
  if (!question || !isDirty(question)) return Promise.resolve(true);
  const save = saveQuestionDrafts(question).finally(() => questionSaves.delete(questionId));
  questionSaves.set(questionId, save);
  return save;
}

async function saveQuestionDrafts(question: InterviewQuestionWithNote): Promise<boolean> {
  const questionId = question.id;
  while (isDirty(question)) {
    const notes = (noteDrafts.value[questionId] ?? "").trim();
    const skipped = !!skippedDrafts.value[questionId];
    const rating = skipped ? null : (ratingDrafts.value[questionId] ?? null);
    noteState.value[questionId] = "saving";
    try {
      const response = await fetch(`/api/interviews/${id}/questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ questionId, notes, rating, skipped }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { code?: string } | null;
        adoptReviewDecision(response.status, payload);
        noteState.value[questionId] = "error";
        return false;
      }
      savedNotes.value[questionId] = notes;
      savedRatings.value[questionId] = rating;
      savedSkipped.value[questionId] = skipped;
    } catch {
      noteState.value[questionId] = "error";
      return false;
    }
  }
  delete noteState.value[questionId];
  return true;
}

function goBack() {
  router.push(homeActionBackLink("/interviews", route));
}
</script>

<style scoped>
.question-header {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 10px 20px;
}

.question-header-row {
  min-height: 28px;
}

.question-header-progress {
  margin-top: 6px;
}

.progress-pct {
  color: rgb(var(--v-theme-primary));
}

.score-header {
  padding: 10px 20px;
}

.score-q {
  max-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.score-table th,
.score-table td {
  vertical-align: middle;
}

.score-total {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
  white-space: nowrap;
  padding: 10px 20px;
  background: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-on-primary));
}

.score-total-error {
  background: rgb(var(--v-theme-error));
  color: rgb(var(--v-theme-on-error));
}

.score-total-success {
  background: rgb(var(--v-theme-success));
  color: rgb(var(--v-theme-on-success));
}

.score-total-value {
  line-height: 1;
}

.score-total-max {
  opacity: 0.85;
}

.score-total-pct {
  background: rgba(var(--v-theme-on-primary), 0.18);
  padding: 2px 8px;
}

.score-row-skipped td {
  opacity: 0.55;
}

.score-row-low-0 {
  background: rgba(var(--v-theme-error), 0.08);
}

.score-row-low-1 {
  background: rgba(var(--v-theme-error), 0.16);
}

.score-row-low-2 {
  background: rgba(var(--v-theme-error), 0.28);
}

.score-row-high-0 {
  background: rgba(var(--v-theme-success), 0.08);
}

.score-row-high-1 {
  background: rgba(var(--v-theme-success), 0.16);
}

.score-row-high-2 {
  background: rgba(var(--v-theme-success), 0.28);
}

.score-row-low-0-rating,
.score-row-low-0-points {
  color: rgba(var(--v-theme-error), 0.85);
  font-weight: 600;
}

.score-row-low-1-rating,
.score-row-low-1-points {
  color: rgba(var(--v-theme-error), 0.9);
  font-weight: 700;
}

.score-row-low-2-rating,
.score-row-low-2-points {
  color: rgb(var(--v-theme-error));
  font-weight: 800;
}

.score-row-high-0-rating,
.score-row-high-0-points {
  color: rgba(var(--v-theme-success), 0.85);
  font-weight: 600;
}

.score-row-high-1-rating,
.score-row-high-1-points {
  color: rgba(var(--v-theme-success), 0.9);
  font-weight: 700;
}

.score-row-high-2-rating,
.score-row-high-2-points {
  color: rgb(var(--v-theme-success));
  font-weight: 800;
}

.v-card--questions {
  overflow: visible;
}

.summary-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 16px 24px;
}

@media (min-width: 960px) {
  .summary-grid {
    grid-template-columns: repeat(5, 1fr);
  }
}

.meta-label {
  gap: 6px;
}

.rating-row {
  min-height: 40px;
}

.question-block {
  padding: 28px 8px 28px 0;
  border-bottom: 1px solid rgba(var(--v-theme-on-surface), 0.12);
}

.question-block:last-child {
  border-bottom: none;
  padding-bottom: 4px;
}

.question-completed {
  padding-left: 10px;
  border-left: 3px solid rgba(var(--v-theme-primary), 0.55);
}

.question-skipped {
  opacity: 0.55;
  padding-left: 10px;
  border-left: 3px solid rgba(var(--v-theme-on-surface), 0.6);
}

.answer-reveal {
  margin-top: 6px;
  padding: 10px 14px;
  border-left: 3px solid rgb(var(--v-theme-secondary));
}

.note-status {
  min-height: 28px;
}
</style>
