<template>
  <loading-indicator v-if="loading" />
  <notice-message v-if="pageError" type="error">{{ pageError }}</notice-message>
  <template v-if="review">
    <v-btn class="mb-4" variant="text" size="small" prepend-icon="mdi-arrow-left" :to="back.to">
      {{ back.label }}
    </v-btn>
    <v-card class="mb-6">
      <template #title>
        <h1 class="text-headline-medium font-weight-bold">
          {{ review.subject.firstName }} {{ review.subject.lastName }}
        </h1>
        <p class="text-body-large text-medium-emphasis mt-2">
          {{ review.competencyName }} · {{ review.disciplineName }}
        </p>
      </template>
      <template #append><capability-status :state="review.state" /></template>
      <v-card-text>
        <ol
          v-if="!['approved', 'rejected', 'withdrawn'].includes(review.state)"
          class="review-stages d-flex flex-wrap gr-4 gc-8 pa-0 mb-6"
          data-test="review-stages"
          aria-label="Review stages">
          <li
            v-for="(stage, index) in stages"
            :key="stage"
            class="d-flex align-center"
            :class="{
              'text-primary font-weight-bold': index === stageIndex,
              'text-success': index < stageIndex,
            }"
            :aria-current="index === stageIndex ? 'step' : undefined">
            <v-avatar size="32">{{ index < stageIndex ? "✓" : index + 1 }}</v-avatar>
            <span>{{ stage }}</span>
          </li>
        </ol>
        <div class="d-flex flex-wrap align-center gr-4 gc-10 mb-3" data-test="review-people">
          <p>
            <span class="d-block text-body-small text-medium-emphasis font-weight-bold mb-1">
              Reviewer
            </span>
            {{ personName(review.reviewer) }}
          </p>
          <p>
            <span class="d-block text-body-small text-medium-emphasis font-weight-bold mb-1">
              Final approver
            </span>
            {{ personName(review.approver) }}
          </p>
        </div>
        <details class="text-body-small text-medium-emphasis mb-3">
          <summary>Review details</summary>
          <p>
            Pinned framework revision {{ review.framework.revision }} · Review version
            {{ review.version }}
          </p>
          <p v-if="review.reviewerAssessment?.submittedAt">
            Line manager submitted ·
            <time
              :datetime="review.reviewerAssessment.submittedAt"
              :title="review.reviewerAssessment.submittedAt">
              {{ capabilityDate(review.reviewerAssessment.submittedAt) }}
            </time>
          </p>
        </details>
        <p v-if="review.routingBlockers.length" role="alert">
          Routing blocked: {{ review.routingBlockers.map(blockerLabel).join("; ") }}. No
          administrator fallback.
        </p>
        <p v-if="review.routingBlockers.includes('participant_conflict')">
          Change the discipline-lead appointment to resolve a conflicted lead; no reassignment or
          administrator bypass is available here.
        </p>
        <p v-if="isBoundLead && !['draft', 'self_submitted'].includes(review.state)">
          Reviewer assignment is frozen after reviewer submission.
        </p>
        <v-btn
          v-if="canReassign"
          variant="text"
          :disabled="busy || !contextCurrent"
          @click="openReassignment">
          Reassign reviewer
        </v-btn>
        <v-btn
          v-if="canWithdraw"
          variant="text"
          color="error"
          :disabled="busy || !contextCurrent"
          @click="
            withdrawVisible = true;
            commandError = '';
          ">
          Withdraw review
        </v-btn>
        <p v-if="review.award">
          Qualification recognised{{ review.award.primary ? " · Primary" : "" }} ·
          <time :datetime="review.award.awardedAt" :title="review.award.awardedAt">
            {{ capabilityDate(review.award.awardedAt) }}
          </time>
        </p>
        <p v-if="review.decisionReason" class="text-pre-wrap capability-wrap">
          Decision reason: {{ review.decisionReason }}
        </p>
      </v-card-text>
    </v-card>
    <v-card v-if="editablePhase" class="mb-6 overflow-visible">
      <div
        ref="progressHeader"
        class="assessment-progress position-sticky top-0 bg-surface"
        :class="editablePhase === 'approver' ? 'pa-4' : 'pa-5'"
        data-test="assessment-progress">
        <div class="d-flex align-center justify-space-between flex-wrap gr-3 gc-5 mb-4">
          <div>
            <h2 :class="{ 'ma-0 text-title-large': editablePhase === 'approver' }">
              {{
                editablePhase === "self"
                  ? "Self assessment"
                  : editablePhase === "approver"
                    ? "Final assessment"
                    : "Reviewer assessment"
              }}
            </h2>
            <p
              class="text-body-medium text-medium-emphasis"
              :class="{ 'ma-0': editablePhase === 'approver' }">
              {{ progress.complete }} of {{ progress.total }} criteria ready · A level and narrative
              are required for each.
            </p>
          </div>
          <div class="d-flex align-center flex-wrap ga-3">
            <v-btn
              type="button"
              variant="text"
              size="small"
              prepend-icon="mdi-skip-next"
              :disabled="!canJumpToIncomplete"
              @click="nextIncompleteCriterion">
              Next incomplete criterion
            </v-btn>
            <strong class="progress-value text-primary text-headline-small">
              {{ progress.percentage }}%
            </strong>
          </div>
        </div>
        <v-progress-linear
          :model-value="progress.percentage"
          color="primary"
          height="8"
          rounded
          :aria-label="`${progress.complete} of ${progress.total} criteria ready`" />
      </div>
      <v-card-text>
        <p class="mb-5">
          <span>Private draft - only you can see this assessment</span>
          <span v-if="editablePhase === 'approver'">
            {{
              ". Review the submitted evidence below, then record your own rating and comments. Your submitted ratings will be the final ratings used for gaps and reporting."
            }}
          </span>
        </p>
        <template v-if="comparison">
          <h3>Server version {{ comparison.version }} · Local version {{ review.version }}</h3>
          <p>
            Your entered answers have not been replaced. Compare the current server assessment
            below.
          </p>
          <div
            v-for="assessment in [
              comparison.selfAssessment,
              comparison.reviewerAssessment,
              comparison.approverAssessment,
            ].filter(Boolean)"
            :key="assessment!.id">
            <p>
              {{
                assessment!.phase === "self"
                  ? "Self assessment"
                  : assessment!.phase === "approver"
                    ? "Final assessment"
                    : "Reviewer assessment"
              }}
              ·
              {{
                assessment!.submittedAt ? capabilityDate(assessment!.submittedAt) : "Private draft"
              }}
            </p>
            <p
              v-for="answer in assessment!.answers"
              :key="answer.criterionId"
              class="text-pre-wrap capability-wrap">
              Criterion {{ answer.criterionId }} · Level
              {{
                answer.rank == null
                  ? "Not assessed"
                  : (comparison.framework.snapshot.levels.find(
                      (level) => level.rank === answer.rank
                    )?.label ?? "Unavailable level")
              }}
              ·
              {{ answer.narrative }}
            </p>
          </div>
          <v-btn @click="discardAndReload">Discard local answers and load current</v-btn>
        </template>
        <fieldset
          ref="assessmentFields"
          class="assessment-fields border-0 pa-0"
          :disabled="busy || !contextCurrent"
          @focusin="trackCriterionFocus"
          aria-label="Assessment answers">
          <final-assessment-criterion
            v-for="(criterion, index) in editablePhase === 'approver'
              ? review.framework.snapshot.criteria
              : []"
            :key="criterion.criterionId"
            :criterion="criterion"
            :levels="review.framework.snapshot.levels"
            :self-answer="
              review.selfAssessment?.answers.find(
                (answer) => answer.criterionId === criterion.criterionId
              ) ?? null
            "
            :reviewer-answer="
              review.reviewerAssessment?.answers.find(
                (answer) => answer.criterionId === criterion.criterionId
              ) ?? null
            "
            :model-value="answers[index]!"
            :disabled="busy || !contextCurrent || !decisionContextReady"
            @update:model-value="answers[index] = $event" />
          <assessment-criterion
            v-for="(criterion, index) in editablePhase !== 'approver'
              ? review.framework.snapshot.criteria
              : []"
            :key="criterion.criterionId"
            :criterion="criterion"
            :levels="review.framework.snapshot.levels"
            :model-value="answers[index]!"
            :disabled="busy || !contextCurrent"
            :label="editablePhase === 'self' ? 'Self' : 'Reviewer'"
            @update:model-value="answers[index] = $event" />
        </fieldset>
      </v-card-text>
      <v-card-actions
        class="border-t assessment-actions position-sticky bottom-0 px-4 pb-4 d-flex flex-wrap ga-2 pt-4 bg-surface">
        <div class="assessment-feedback">
          <p v-if="formError" role="alert" class="ma-0 text-error">
            {{ formError }}
          </p>
          <span role="status" aria-live="polite">
            {{
              busy ? "Saving…" : dirty ? "Unsaved changes" : saveStatus || "Draft - not submitted"
            }}
          </span>
        </div>
        <v-spacer />
        <v-btn :disabled="busy || !contextCurrent" @click="saveDraft">Save draft</v-btn>
        <v-btn
          v-if="editablePhase !== 'approver'"
          color="primary"
          :disabled="busy || !contextCurrent || review.routingBlockers.length > 0"
          @click="prepareSubmit">
          Submit assessment
        </v-btn>
        <v-btn v-else color="primary" href="#final-decision">Review final decision</v-btn>
      </v-card-actions>
    </v-card>
    <section
      v-if="review.approverAssessment?.submittedAt"
      class="mb-6"
      aria-label="Submitted final assessment">
      <h2 class="text-title-large mb-2">Final assessment</h2>
      <p class="text-body-medium text-medium-emphasis mb-5">
        Submitted by {{ personName(review.approver) }} ·
        {{ capabilityDate(review.approverAssessment.submittedAt) }}. These are the final recorded
        ratings; earlier submissions are retained below for comparison.
      </p>
      <final-assessment-criterion
        v-for="criterion in review.framework.snapshot.criteria"
        :key="criterion.criterionId"
        :criterion="criterion"
        :levels="review.framework.snapshot.levels"
        :self-answer="
          review.selfAssessment?.answers.find(
            (answer) => answer.criterionId === criterion.criterionId
          ) ?? null
        "
        :reviewer-answer="
          review.reviewerAssessment?.answers.find(
            (answer) => answer.criterionId === criterion.criterionId
          ) ?? null
        "
        :model-value="
          review.approverAssessment.answers.find(
            (answer) => answer.criterionId === criterion.criterionId
          ) ?? emptyAnswer(criterion.criterionId)
        "
        readonly />
    </section>
    <v-card
      v-for="assessment in visibleReadOnly"
      :key="`${review.id}-${assessment.id}`"
      class="mb-6">
      <template v-if="!(assessment.phase === 'self' && editablePhase === 'reviewer')" #title>
        {{ assessment.phase === "self" ? "Self assessment" : "Reviewer assessment" }}
      </template>
      <component
        :is="assessment.phase === 'self' && editablePhase === 'reviewer' ? 'details' : 'div'"
        :data-test="
          assessment.phase === 'self' && editablePhase === 'reviewer'
            ? 'employee-self-assessment'
            : undefined
        ">
        <summary
          v-if="assessment.phase === 'self' && editablePhase === 'reviewer'"
          class="pa-4 font-weight-bold cursor-pointer">
          Employee self-assessment
        </summary>
        <v-card-text>
          <p>
            {{
              assessment.submittedAt
                ? "Submitted"
                : "Private draft - only you can see this assessment"
            }}
            · {{ authorName(assessment.authorEmployeeId) }}
            <time
              v-if="assessment.submittedAt"
              :datetime="assessment.submittedAt"
              :title="assessment.submittedAt">
              · {{ capabilityDate(assessment.submittedAt) }}
            </time>
            · Assessment version
            {{ assessment.version }}
          </p>
          <assessment-criterion
            v-for="criterion in review.framework.snapshot.criteria"
            :key="criterion.criterionId"
            :criterion="criterion"
            :levels="review.framework.snapshot.levels"
            :model-value="
              assessment.answers.find((a) => a.criterionId === criterion.criterionId) ??
              emptyAnswer(criterion.criterionId)
            "
            :label="assessment.phase === 'self' ? 'Self' : 'Reviewer'"
            readonly />
        </v-card-text>
      </component>
    </v-card>
    <v-card
      v-if="isBoundLead && review.state === 'reviewer_submitted'"
      id="final-decision"
      class="mb-6">
      <template #title>Final decision</template>
      <v-card-text>
        <notice-message v-if="decisionError" type="error">{{ decisionError }}</notice-message>
        <p v-if="!decisionContextReady" class="mb-4">
          A final assessment is blocked until all participants are distinct and active, routing is
          clear and every criterion has a valid submitted reviewer rating.
        </p>
        <p v-else-if="!decisionReady" class="mb-4">
          Rate every criterion and add your comments before submitting a final decision. You can
          save an incomplete draft.
        </p>
        <p v-else class="mb-4">
          All criteria are ready. Choose the outcome and submit your final assessment.
        </p>
        <notice-message v-if="belowCriteria.length" type="warning" class="mb-4">
          Your final assessment is below target for
          {{ belowCriteria.map(criterionLabel).join(", ") }}. Approving the qualification requires
          an overall justification; these ratings and gaps will remain below target.
        </notice-message>
        <v-select
          v-model="decisionChoice"
          label="Final outcome"
          :items="[
            { title: 'Approve qualification', value: 'approve' },
            { title: 'Reject review', value: 'reject' },
          ]"
          :disabled="busy || !decisionContextReady"
          variant="outlined"
          class="mb-4" />
        <v-textarea
          v-model="decisionReason"
          :label="decisionReasonLabel"
          :disabled="busy || !decisionContextReady"
          :maxlength="4000"
          rows="3"
          auto-grow
          counter="4000" />
        <v-checkbox
          v-if="decisionChoice === 'approve' && review.activeAwards.length"
          v-model="makePrimary"
          label="Make this qualification primary"
          :disabled="busy || !decisionContextReady" />
        <p v-if="decisionChoice === 'approve'" class="text-body-small text-medium-emphasis mt-3">
          {{
            review.activeAwards.length
              ? "Unchecked retains the existing primary qualification."
              : "The first active award necessarily becomes primary."
          }}
          Employee and line manager submissions remain unchanged. Your final ratings will be used
          for gaps and reporting.
        </p>
      </v-card-text>
      <v-card-actions class="border-t px-4 pb-4 d-flex flex-wrap ga-2">
        <v-spacer />
        <v-btn color="primary" :disabled="busy || !decisionReady" @click="prepareDecision">
          Submit final assessment
        </v-btn>
      </v-card-actions>
    </v-card>
    <notice-message v-if="comparison && !editablePhase" type="info">
      Server version {{ comparison.version }} · Local version {{ review.version }}. Your decision
      text is retained.
      <v-btn @click="discardAndReload">Load current review</v-btn>
    </notice-message>
    <v-card class="mb-6">
      <template #title>Review development actions</template>
      <template #append>
        <v-btn v-if="canPropose" color="secondary" size="small" @click="openProposal">
          Propose action
        </v-btn>
      </template>
      <v-card-text>
        <notice-message v-if="actionsError" type="error">{{ actionsError }}</notice-message>
        <p v-if="!reviewActions.length && !actionsError">No review-linked actions recorded.</p>
        <article
          v-for="action in reviewActions"
          :key="action.id"
          class="text-pre-wrap capability-wrap">
          <h3>{{ action.title }}</h3>
          <p>{{ action.description }}</p>
          <p>
            Criterion:
            {{ criterionName(action.criterionId) }}
            · Due: {{ capabilityDate(action.dueDate) }}
          </p>
          <capability-status :state="action.state" />
        </article>
        <p>
          Actions are employee-owned. The employee accepts or declines proposals and manages
          progress in My development. Completion does not certify proficiency.
        </p>
      </v-card-text>
    </v-card>
  </template>

  <v-dialog
    v-model="reassignVisible"
    max-width="600"
    persistent
    class="capability-dialog"
    scrollable>
    <v-card>
      <v-card-title>Reassign reviewer</v-card-title>
      <v-card-text>
        <notice-message v-if="commandError" type="error">{{ commandError }}</notice-message>
        <notice-message v-if="reviewerSearchError" type="error">
          {{ reviewerSearchError }}
        </notice-message>
        <v-autocomplete
          v-model="newReviewerId"
          :search="reviewerSearch"
          @update:search="searchReviewers"
          label="New reviewer"
          :items="reviewerCandidates"
          item-title="name"
          item-value="id"
          :filter-keys="['title']"
          no-filter
          :loading="reviewerSearching"
          clearable
          :no-data-text="
            reviewerSearch.trim().length < 2
              ? 'Type at least two characters to search eligible reviewers.'
              : reviewerSearchError
                ? 'Reviewer search unavailable.'
                : 'No eligible employees match this name.'
          "
          :disabled="busy || !contextCurrent" />
        <v-textarea v-model="reassignReason" label="Reassignment reason" :maxlength="4000" />
        <p>
          The server validates the new reviewer's current app access and active, distinct identity.
          No submitted assessment will be replaced.
        </p>
      </v-card-text>
      <v-card-actions class="px-4 pb-4">
        <v-btn :disabled="busy" @click="reassignVisible = false">Cancel</v-btn>
        <v-btn
          color="primary"
          :disabled="busy || !canReassign || reviewerSearching || !!reviewerSearchError"
          @click="reassign">
          Confirm reassignment
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-model="withdrawVisible"
    title="Withdraw review?"
    message="Withdrawal is final for this review. Submitted evidence remains in its history. Unsaved assessment changes will not be submitted."
    confirm-label="Confirm withdrawal"
    confirm-color="error"
    :loading="busy"
    :disabled="!contextCurrent"
    :error="commandError"
    @confirm="withdraw" />

  <v-dialog
    v-model="proposalVisible"
    max-width="600"
    persistent
    class="capability-dialog"
    scrollable>
    <v-card>
      <v-card-title>Propose development action</v-card-title>
      <v-card-text>
        <notice-message v-if="proposalError" type="error">{{ proposalError }}</notice-message>
        <v-select
          v-model="proposal.criterionId"
          :disabled="busy || proposalSaved"
          label="Proposal criterion"
          :items="review?.framework.snapshot.criteria ?? []"
          :item-title="criterionLabel"
          item-value="criterionId" />
        <v-text-field
          v-model="proposal.title"
          :disabled="busy || proposalSaved"
          label="Proposal title"
          :maxlength="200" />
        <v-textarea
          v-model="proposal.description"
          :disabled="busy || proposalSaved"
          label="Proposal description"
          :maxlength="4000" />
        <v-text-field
          v-model="proposal.dueDate"
          :disabled="busy || proposalSaved"
          label="Proposal due date (YYYY-MM-DD)" />
        <p>This is a proposal for the employee to accept or decline, not a proficiency award.</p>
      </v-card-text>
      <v-card-actions class="px-4 pb-4">
        <v-btn :disabled="busy" @click="proposalVisible = false">Cancel</v-btn>
        <v-btn color="primary" :disabled="busy || !contextCurrent" @click="sendProposal">
          {{ proposalSaved ? "Retry proposal list" : "Send proposal" }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-model="submitVisible"
    title="Submit assessment?"
    :message="`${dirty || !storedAssessment ? 'Your changed answers will be saved before submission.' : 'Your saved answers will be submitted.'} Submitted assessments are final and cannot be edited or returned for changes.`"
    :confirm-label="dirty || !storedAssessment ? 'Save and submit' : 'Confirm submission'"
    :loading="busy"
    :disabled="!contextCurrent"
    :error="formError"
    @confirm="submitAssessment" />

  <confirm-dialog
    :model-value="discardKind !== null"
    :title="
      discardKind === 'leave'
        ? 'Discard unsaved review changes?'
        : 'Discard local answers and load the current review?'
    "
    message="Your unsaved changes will be lost. Saved evidence and submitted assessments are unchanged."
    confirm-label="Discard changes"
    confirm-color="error"
    :disabled="busy"
    @update:model-value="cancelDiscard"
    @confirm="confirmDiscard" />

  <confirm-dialog
    :model-value="pendingDecision !== null"
    :title="
      pendingDecision === 'reject'
        ? 'Submit final assessment and reject review?'
        : 'Submit final assessment and approve qualification?'
    "
    message="Your ratings and comments will be submitted as the final assessment and cannot be edited afterwards. Employee and line manager submissions will remain unchanged."
    :confirm-label="pendingDecision === 'reject' ? 'Submit and reject' : 'Submit and approve'"
    :confirm-color="pendingDecision === 'reject' ? 'error' : 'primary'"
    :loading="busy"
    :disabled="!decisionReady"
    :error="decisionError"
    @update:model-value="!busy && (pendingDecision = null)"
    @confirm="pendingDecision && decide(pendingDecision)" />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from "vue-router";
import type {
  AssessmentAnswer,
  CapabilityAssessment,
  CapabilityParticipant,
  CapabilityReviewDetail,
  CapabilityEmployeeChoice,
  CapabilityDevelopmentAction,
} from "@nlistly/shared";
import { assessReviewerAnswers, criterionLabel, distinctReviewParticipants } from "@nlistly/shared";

import {
  capabilityRequest,
  capabilityError,
  CapabilityRequestError,
  useCapability,
} from "@/composables/capability/useCapability";
import {
  assessmentAnswerIssue,
  assessmentError,
  validCalendarDate,
} from "@/lib/capability/capabilityForms";
import AssessmentCriterion from "@/components/capability/AssessmentCriterion.vue";
import FinalAssessmentCriterion from "@/components/capability/FinalAssessmentCriterion.vue";
import CapabilityStatus from "@/components/capability/CapabilityStatus.vue";
import { assessmentProgress, capabilityDate } from "@/lib/capability/capabilityDisplay";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
const route = useRoute();
const router = useRouter();
const capability = useCapability();
// Commands use the module's authoritative server-resolved employee identity.
// Retain identity/forms during refresh failures, but disable their commands.
const actorEmployeeId = computed(() => capability?.context.value?.employeeId);
const contextCurrent = computed(() => capability?.contextCurrent.value === true);
const approvalReason = ref("");
const rejectionReason = ref("");
const decisionChoice = ref<"approve" | "reject">("approve");
const pendingDecision = ref<"approve" | "reject" | null>(null);
const decisionReason = computed({
  get: () => (decisionChoice.value === "approve" ? approvalReason.value : rejectionReason.value),
  set: (value: string) => {
    if (decisionChoice.value === "approve") approvalReason.value = value;
    else rejectionReason.value = value;
  },
});
const decisionReasonLabel = computed(() =>
  decisionChoice.value === "reject"
    ? "Rejection reason"
    : belowCriteria.value.length
      ? "Justification for approval below target"
      : "Approval reason (optional)"
);
const decisionError = ref("");
const makePrimary = ref(false);
const review = ref<CapabilityReviewDetail | null>(null);
function criterionName(id: number | null) {
  const criterion = review.value?.framework.snapshot.criteria.find((c) => c.criterionId === id);
  return criterion ? criterionLabel(criterion) : String(id ?? "");
}
const back = computed(() => {
  const actor = actorEmployeeId.value;
  if (review.value && review.value.employeeId !== actor) {
    if (review.value.reviewerEmployeeId === actor)
      return { to: "/capability/team", label: "Back to assigned reviews" };
    if (review.value.approverEmployeeId === actor)
      return { to: "/capability/discipline", label: "Back to review decisions" };
  }
  return { to: "/capability/reviews", label: "Back to my reviews" };
});
const comparison = ref<CapabilityReviewDetail | null>(null);
const loading = ref(false);
const pageError = ref("");
const formError = ref("");
const busy = ref(false);
const saveStatus = ref("");
const answers = ref<AssessmentAnswer[]>([]);
const progress = computed(() =>
  review.value
    ? assessmentProgress(review.value.framework.snapshot, answers.value)
    : { complete: 0, total: 0, percentage: 0 }
);
const progressHeader = ref<HTMLElement | null>(null);
const assessmentFields = ref<HTMLFieldSetElement | null>(null);
const focusedCriterionId = ref<number | null>(null);
const incompleteCriteria = computed(() => {
  const framework = review.value?.framework.snapshot;
  if (!framework) return [];
  return framework.criteria.flatMap((criterion) => {
    const issue = assessmentAnswerIssue(
      framework,
      answers.value.find((answer) => answer.criterionId === criterion.criterionId),
      true
    );
    return issue ? [{ criterionId: criterion.criterionId, issue }] : [];
  });
});
const canJumpToIncomplete = computed(() =>
  Boolean(
    editablePhase.value &&
    !busy.value &&
    contextCurrent.value &&
    incompleteCriteria.value.length &&
    (editablePhase.value !== "approver" || decisionContextReady.value)
  )
);
function trackCriterionFocus(event: FocusEvent) {
  if (!(event.target instanceof Element)) return;
  const criterion = event.target.closest<HTMLElement>("[data-assessment-criterion]");
  if (criterion) focusedCriterionId.value = Number(criterion.dataset.assessmentCriterion);
}
function nextIncompleteCriterion() {
  if (!canJumpToIncomplete.value || !review.value) return;
  const criteria = review.value.framework.snapshot.criteria;
  const currentIndex = criteria.findIndex(
    (criterion) => criterion.criterionId === focusedCriterionId.value
  );
  const next =
    incompleteCriteria.value.find(
      (candidate) =>
        criteria.findIndex((criterion) => criterion.criterionId === candidate.criterionId) >
        currentIndex
    ) ?? incompleteCriteria.value[0];
  if (!next) return;
  const field = assessmentFields.value?.querySelector<HTMLElement>(
    `[data-assessment-criterion="${next.criterionId}"] [data-assessment-field="${next.issue.field}"]` +
      (next.issue.field === "reference"
        ? `[data-reference-index="${next.issue.referenceIndex}"]`
        : "")
  );
  const target =
    field?.querySelector<HTMLElement>('[role="slider"]:not([aria-disabled="true"])') ??
    field?.querySelector<HTMLElement>(
      'textarea:not(:disabled):not([tabindex="-1"]), input:not(:disabled):not([type="hidden"]):not([tabindex="-1"])'
    );
  if (!target) return;
  target.style.scrollMarginTop = `${(progressHeader.value?.getBoundingClientRect().height ?? 0) + 16}px`;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: "start", inline: "nearest", behavior: "instant" });
}
const stages = ["Self assessment", "Reviewer assessment", "Final decision"];
const stageIndex = computed(() =>
  review.value?.state === "draft"
    ? 0
    : review.value?.state === "self_submitted"
      ? 1
      : review.value?.state === "approved"
        ? 3
        : 2
);
const baseline = ref("");
const submitVisible = ref(false);
const reassignVisible = ref(false);
const withdrawVisible = ref(false);
const commandError = ref("");
const reassignReason = ref("");
const newReviewerId = ref<number | null>(null);
const reviewerCandidates = ref<CapabilityEmployeeChoice[]>([]);
const reviewerSearch = ref("");
const reviewerSearchError = ref("");
const reviewerSearching = ref(false);
let reviewerGeneration = 0;
const reviewActions = ref<CapabilityDevelopmentAction[]>([]);
const actionsError = ref("");
const proposalVisible = ref(false);
const proposalSaved = ref(false);
const proposalError = ref("");
const proposal = reactive({
  criterionId: null as number | null,
  title: "",
  description: "",
  dueDate: "",
});
const canReassign = computed(
  () =>
    capability?.contextCurrent.value &&
    isBoundLead.value &&
    review.value &&
    ["draft", "self_submitted"].includes(review.value.state) &&
    !review.value.routingBlockers.includes("participant_conflict") &&
    review.value.approverEmployeeId !== review.value.employeeId &&
    review.value.approverEmployeeId !== review.value.reviewerEmployeeId
);
const canWithdraw = computed(
  () =>
    contextCurrent.value &&
    review.value?.employeeId === actorEmployeeId.value &&
    review.value &&
    ["draft", "self_submitted", "reviewer_submitted"].includes(review.value.state)
);
const canPropose = computed(
  () =>
    contextCurrent.value &&
    review.value &&
    review.value.reviewerEmployeeId === actorEmployeeId.value &&
    distinctReviewParticipants(review.value) &&
    ["self_submitted", "reviewer_submitted"].includes(review.value.state)
);
const emptyAnswer = (criterionId: number): AssessmentAnswer => ({
  criterionId,
  rank: null,
  narrative: "",
  links: [],
});
const editablePhase = computed(() => {
  const current = review.value;
  const actor = actorEmployeeId.value;
  if (
    current?.state === "draft" &&
    current.employeeId === actor &&
    (!current.selfAssessment ||
      (current.selfAssessment.authorEmployeeId === actor && !current.selfAssessment.submittedAt))
  )
    return "self";
  if (
    current?.state === "self_submitted" &&
    current.reviewerEmployeeId === actor &&
    (!current.reviewerAssessment ||
      (current.reviewerAssessment.authorEmployeeId === actor &&
        !current.reviewerAssessment.submittedAt))
  )
    return "reviewer";
  if (
    current?.state === "reviewer_submitted" &&
    isBoundLead.value &&
    (!current.approverAssessment ||
      (current.approverAssessment.authorEmployeeId === actor &&
        !current.approverAssessment.submittedAt))
  )
    return "approver";
  return null;
});
watch([() => review.value?.id, editablePhase], () => {
  focusedCriterionId.value = null;
});
const storedAssessment = computed(() =>
  editablePhase.value === "self"
    ? review.value?.selfAssessment
    : editablePhase.value === "reviewer"
      ? review.value?.reviewerAssessment
      : editablePhase.value === "approver"
        ? review.value?.approverAssessment
        : null
);
const dirty = computed(
  () => Boolean(editablePhase.value) && JSON.stringify(answers.value) !== baseline.value
);
const unsaved = computed(
  () =>
    dirty.value ||
    Boolean(approvalReason.value || rejectionReason.value) ||
    (reassignVisible.value && Boolean(reassignReason.value || newReviewerId.value)) ||
    (proposalVisible.value &&
      !proposalSaved.value &&
      Boolean(proposal.title || proposal.description || proposal.dueDate || proposal.criterionId))
);
const visibleReadOnly = computed(() =>
  (editablePhase.value === "approver" || review.value?.approverAssessment?.submittedAt
    ? []
    : [review.value?.selfAssessment, review.value?.reviewerAssessment]
  ).filter((a): a is CapabilityAssessment => Boolean(a) && a?.phase !== editablePhase.value)
);
const isBoundLead = computed(() =>
  Boolean(
    review.value &&
    actorEmployeeId.value === review.value.approverEmployeeId &&
    capability?.context.value?.disciplineIds.includes(review.value.disciplineId)
  )
);
const reviewerResult = computed(() =>
  review.value
    ? assessReviewerAnswers(
        review.value.framework.snapshot,
        review.value.reviewerAssessment?.answers ?? []
      )
    : null
);
const leadResult = computed(() =>
  review.value ? assessReviewerAnswers(review.value.framework.snapshot, answers.value) : null
);
const belowCriteria = computed(
  () =>
    review.value?.framework.snapshot.criteria.filter((c) =>
      leadResult.value?.belowTargetCriterionIds.includes(c.criterionId)
    ) ?? []
);
const decisionContextReady = computed(() =>
  Boolean(
    capability?.contextCurrent.value &&
    isBoundLead.value &&
    review.value?.state === "reviewer_submitted" &&
    review.value.reviewerAssessment?.submittedAt &&
    !review.value.routingBlockers.length &&
    distinctReviewParticipants(review.value) &&
    reviewerResult.value?.complete
  )
);
const decisionReady = computed(() =>
  Boolean(
    decisionContextReady.value &&
    editablePhase.value === "approver" &&
    review.value &&
    !assessmentError(review.value.framework.snapshot, answers.value, true)
  )
);
function validateDecision(decision: "approve" | "reject") {
  if (!review.value || !decisionReady.value || busy.value) return false;
  const reason = (decision === "approve" ? approvalReason.value : rejectionReason.value).trim();
  decisionError.value = "";
  if (
    reason.length > 4000 ||
    ((decision === "reject" || belowCriteria.value.length > 0) && !reason)
  ) {
    decisionError.value =
      decision === "approve"
        ? "Justification for approval below target is required (maximum 4000 characters)."
        : "A rejection reason is required (maximum 4000 characters).";
    return false;
  }
  return true;
}
function prepareDecision() {
  if (validateDecision(decisionChoice.value)) pendingDecision.value = decisionChoice.value;
}
async function decide(decision: "approve" | "reject") {
  if (!validateDecision(decision) || !review.value) return;
  const id = review.value.id;
  const reason = (decision === "approve" ? approvalReason.value : rejectionReason.value).trim();
  const primary = review.value.activeAwards.length ? makePrimary.value : true;
  let submitted = false;
  busy.value = true;
  try {
    if (dirty.value || !storedAssessment.value) {
      const saved = await capabilityRequest<CapabilityReviewDetail>(
        `/reviews/${id}/approver`,
        "PUT",
        {
          answers: answers.value,
          version: review.value.version,
        }
      );
      adopt(saved);
      adopt(await capabilityRequest<CapabilityReviewDetail>(`/reviews/${id}`));
      makePrimary.value = primary;
    }
    if (!decisionReady.value || review.value.id !== id)
      throw new Error("The review changed. Check the current review before submitting.");
    const current = review.value;
    const result = await capabilityRequest<CapabilityReviewDetail>(
      `/reviews/${current.id}/decision`,
      "POST",
      {
        decision,
        reason,
        ...(decision === "approve" ? { makePrimary: primary } : {}),
        version: current.version,
      }
    );
    adopt(result);
    pendingDecision.value = null;
    adopt(await capabilityRequest<CapabilityReviewDetail>(`/reviews/${current.id}`));
    approvalReason.value = "";
    rejectionReason.value = "";
    submitted = true;
  } catch (error) {
    if (review.value?.state === "approved" || review.value?.state === "rejected") {
      approvalReason.value = "";
      rejectionReason.value = "";
      pageError.value = `Final assessment submitted, but the latest review could not be loaded. Reload this page; do not submit again. ${capabilityError(error)}`;
    } else {
      decisionError.value = capabilityError(error);
      if (error instanceof CapabilityRequestError && error.status === 409) await compare();
    }
  } finally {
    busy.value = false;
  }
  if (submitted) await router.push("/capability/discipline");
}
function adopt(value: CapabilityReviewDetail) {
  const sameReview = review.value?.id === value.id;
  review.value = value;
  comparison.value = null;
  if (!sameReview) makePrimary.value = !value.activeAwards.length;
  initialiseAnswers();
}
function initialiseAnswers() {
  if (!review.value) return;
  answers.value = review.value.framework.snapshot.criteria.map((c) => {
    const answer = storedAssessment.value?.answers.find((a) => a.criterionId === c.criterionId);
    return answer ? { ...answer, links: [...answer.links] } : emptyAnswer(c.criterionId);
  });
  baseline.value = JSON.stringify(answers.value);
}
watch(editablePhase, (phase) => {
  // Context can arrive after the review. Seed the now-authorised phase once,
  // never treating a context refresh as permission to discard entered work.
  if (phase && JSON.stringify(answers.value) === baseline.value) initialiseAnswers();
});
let generation = 0;
async function load() {
  const request = ++generation;
  loading.value = true;
  review.value = null;
  reviewActions.value = [];
  actionsError.value = "";
  pageError.value = "";
  formError.value = "";
  submitVisible.value = false;
  pendingDecision.value = null;
  decisionChoice.value = "approve";
  try {
    const result = await capabilityRequest<CapabilityReviewDetail>(`/reviews/${route.params.id}`);
    if (request === generation) {
      adopt(result);
      approvalReason.value = "";
      rejectionReason.value = "";
      decisionError.value = "";
      reassignVisible.value = false;
      withdrawVisible.value = false;
      proposalVisible.value = false;
      await loadActions();
    }
  } catch (error) {
    if (request === generation) pageError.value = capabilityError(error);
  } finally {
    if (request === generation) loading.value = false;
  }
}
watch(() => route.params.id, load, { immediate: true });
async function loadActions() {
  const id = review.value?.id;
  if (!id) return;
  actionsError.value = "";
  try {
    const actions = await capabilityRequest<CapabilityDevelopmentAction[]>(
      `/reviews/${id}/actions`
    );
    if (review.value?.id === id) reviewActions.value = actions;
  } catch (error) {
    if (review.value?.id === id) actionsError.value = capabilityError(error);
  }
}
async function openReassignment() {
  if (!canReassign.value) return;
  reassignVisible.value = true;
  commandError.value = "";
  newReviewerId.value = null;
  reassignReason.value = "";
  reviewerSearch.value = "";
}
async function searchReviewers(value: string | null) {
  const name = value ?? "";
  if (
    newReviewerId.value &&
    reviewerCandidates.value.some((p) => p.id === newReviewerId.value && p.name === name)
  )
    return;
  reviewerSearch.value = name;
  const request = ++reviewerGeneration;
  const row = review.value;
  reviewerCandidates.value = [];
  newReviewerId.value = null;
  reviewerSearchError.value = "";
  reviewerSearching.value = false;
  if (!row || !reassignVisible.value || !canReassign.value || name.trim().length < 2) return;
  if (name.length > 80) {
    reviewerSearchError.value = "Search names using at most 80 characters.";
    return;
  }
  reviewerSearching.value = true;
  try {
    const people = await capabilityRequest<CapabilityEmployeeChoice[]>(
      `/reviews/${row.id}/eligible-reviewers?q=${encodeURIComponent(name.trim())}`
    );
    if (request === reviewerGeneration) reviewerCandidates.value = people;
  } catch (error) {
    if (request === reviewerGeneration) reviewerSearchError.value = capabilityError(error);
  } finally {
    if (request === reviewerGeneration) reviewerSearching.value = false;
  }
}
watch([canReassign, reassignVisible, () => route.params.id, () => review.value?.version], () => {
  ++reviewerGeneration;
  reviewerCandidates.value = [];
  newReviewerId.value = null;
  reviewerSearching.value = false;
  reviewerSearchError.value = "";
});
async function reviewCommand(suffix: string, fields: object) {
  if (!review.value) return;
  const id = review.value.id;
  const saved = await capabilityRequest<CapabilityReviewDetail>(
    `/reviews/${id}/${suffix}`,
    "POST",
    { ...fields, version: review.value.version }
  );
  adopt(saved);
  adopt(await capabilityRequest<CapabilityReviewDetail>(`/reviews/${id}`));
  await loadActions();
}
async function reassign() {
  if (!canReassign.value || busy.value || reviewerSearching.value || reviewerSearchError.value)
    return;
  commandError.value = "";
  if (
    !reviewerCandidates.value.some((p) => p.id === newReviewerId.value) ||
    !reassignReason.value.trim() ||
    reassignReason.value.length > 4000
  ) {
    commandError.value = "Select a new reviewer and provide a reason (maximum 4000 characters).";
    return;
  }
  busy.value = true;
  try {
    await reviewCommand("reassign", {
      reviewerEmployeeId: newReviewerId.value,
      reason: reassignReason.value.trim(),
    });
    reassignVisible.value = false;
  } catch (error) {
    commandError.value = capabilityError(error);
  } finally {
    busy.value = false;
  }
}
async function withdraw() {
  if (!canWithdraw.value || busy.value) return;
  busy.value = true;
  commandError.value = "";
  try {
    await reviewCommand("withdraw", {});
    withdrawVisible.value = false;
  } catch (error) {
    commandError.value = capabilityError(error);
  } finally {
    busy.value = false;
  }
}
function openProposal() {
  proposalVisible.value = true;
  proposalSaved.value = false;
  proposalError.value = "";
  Object.assign(proposal, { criterionId: null, title: "", description: "", dueDate: "" });
}
async function sendProposal() {
  if (!review.value || !canPropose.value || busy.value) return;
  proposalError.value = "";
  if (
    !proposal.criterionId ||
    !proposal.title.trim() ||
    proposal.title.length > 200 ||
    proposal.description.length > 4000 ||
    !validCalendarDate(proposal.dueDate)
  ) {
    proposalError.value =
      "Choose a criterion, a title (maximum 200 characters), description (maximum 4000) and a valid optional calendar date.";
    return;
  }
  busy.value = true;
  try {
    if (!proposalSaved.value) {
      await capabilityRequest<CapabilityDevelopmentAction>("/actions", "POST", {
        careerTargetId: null,
        criterionId: proposal.criterionId,
        reviewId: review.value.id,
        title: proposal.title.trim(),
        description: proposal.description,
        dueDate: proposal.dueDate || null,
      });
      proposalSaved.value = true;
    }
    await loadActions();
    if (actionsError.value) throw new Error(actionsError.value);
    proposalVisible.value = false;
  } catch (error) {
    proposalError.value = `${proposalSaved.value ? "Proposal saved; retry only refreshes the list. " : ""}${capabilityError(error)}`;
  } finally {
    busy.value = false;
  }
}
async function saveDraft(): Promise<boolean> {
  const current = review.value;
  const phase = editablePhase.value;
  if (!current || !phase || busy.value || !contextCurrent.value) return false;
  if (phase === "approver" && !decisionContextReady.value) return false;
  formError.value = assessmentError(current.framework.snapshot, answers.value);
  if (formError.value) return false;
  busy.value = true;
  try {
    const saved = await capabilityRequest<CapabilityReviewDetail>(
      `/reviews/${current.id}/${phase}`,
      "PUT",
      { answers: answers.value, version: current.version }
    );
    adopt(saved);
    adopt(await capabilityRequest<CapabilityReviewDetail>(`/reviews/${current.id}`));
    saveStatus.value = "Draft saved";
    return true;
  } catch (error) {
    formError.value = capabilityError(error);
    if (phase === "approver" && error instanceof CapabilityRequestError && error.status === 409)
      await compare();
    return false;
  } finally {
    busy.value = false;
  }
}
function prepareSubmit() {
  if (!review.value || !editablePhase.value || !contextCurrent.value) return;
  formError.value = assessmentError(review.value.framework.snapshot, answers.value, true);
  if (!formError.value) submitVisible.value = true;
}
async function submitAssessment() {
  if (busy.value || !review.value || !editablePhase.value || !contextCurrent.value) return;
  if ((dirty.value || !storedAssessment.value) && !(await saveDraft())) return;
  const current = review.value;
  const phase = editablePhase.value;
  if (!phase) return;
  let submitted = false;
  busy.value = true;
  formError.value = "";
  try {
    const result = await capabilityRequest<CapabilityReviewDetail>(
      `/reviews/${current.id}/${phase}/submit`,
      "POST",
      { version: current.version }
    );
    adopt(result);
    adopt(await capabilityRequest<CapabilityReviewDetail>(`/reviews/${current.id}`));
    submitVisible.value = false;
    submitted = true;
  } catch (error) {
    formError.value = capabilityError(error);
  } finally {
    busy.value = false;
  }
  if (submitted) await router.push(phase === "self" ? "/capability/me" : "/capability/team");
}
async function compare() {
  if (!review.value) return;
  try {
    comparison.value = await capabilityRequest<CapabilityReviewDetail>(
      `/reviews/${review.value.id}`
    );
  } catch (error) {
    formError.value = capabilityError(error);
  }
}
function discardAndReload() {
  if (comparison.value && !busy.value) discardKind.value = "reload";
}
const discardKind = ref<"leave" | "reload" | null>(null);
let resolveLeave: ((allowed: boolean) => void) | null = null;
function cancelDiscard() {
  discardKind.value = null;
  resolveLeave?.(false);
  resolveLeave = null;
}
function confirmDiscard() {
  if (busy.value) return;
  if (discardKind.value === "reload" && comparison.value) {
    adopt(comparison.value);
    formError.value = "";
  }
  discardKind.value = null;
  resolveLeave?.(true);
  resolveLeave = null;
}
function mayLeave() {
  if (busy.value) return false;
  if (!unsaved.value) return true;
  resolveLeave?.(false);
  discardKind.value = "leave";
  return new Promise<boolean>((resolve) => {
    resolveLeave = resolve;
  });
}
onBeforeRouteLeave(mayLeave);
onBeforeRouteUpdate((to, from) => to.params.id === from.params.id || mayLeave());
function beforeUnload(event: BeforeUnloadEvent) {
  if (unsaved.value || busy.value) {
    event.preventDefault();
    event.returnValue = "";
  }
}
onMounted(() => window.addEventListener("beforeunload", beforeUnload));
onBeforeUnmount(() => {
  generation++;
  reviewerGeneration++;
  resolveLeave?.(false);
  window.removeEventListener("beforeunload", beforeUnload);
});
function personName(person: CapabilityParticipant | null) {
  return person ? `${person.firstName} ${person.lastName}` : "Not assigned";
}
function authorName(id: number) {
  const current = review.value;
  return personName(
    [current?.subject, current?.reviewer, current?.approver].find((p) => p?.id === id) ?? null
  );
}
function blockerLabel(code: string) {
  return code.replaceAll("_", " ");
}
</script>

<style scoped>
.review-stages {
  list-style: none;
}

.review-stages li {
  gap: 10px;
}

.assessment-progress {
  z-index: 2;
}

.progress-value {
  font-variant-numeric: tabular-nums;
}

.assessment-actions {
  z-index: 2;
}

.assessment-feedback {
  flex: 1 1 260px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.assessment-fields {
  min-width: 0;
}
</style>
