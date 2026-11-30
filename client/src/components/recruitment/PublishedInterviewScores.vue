<template>
  <section data-test="score-panel" aria-label="Published interview scores">
    <div v-for="round in rounds" :key="round.type" class="mb-6">
      <div class="d-flex align-baseline justify-space-between ga-3 mb-2">
        <h3 class="text-title-medium">{{ round.label }}</h3>
        <strong :class="scoreTone(round.breakdown?.average)">
          {{ formatAverage(round.breakdown?.average) }}
        </strong>
      </div>
      <template v-if="round.breakdown">
        <p class="text-body-small text-medium-emphasis mb-2">
          {{
            `${round.breakdown.ratedCount} rating${round.breakdown.ratedCount === 1 ? "" : "s"} across ${round.breakdown.panelSize} panel member${round.breakdown.panelSize === 1 ? "" : "s"}`
          }}
          {{ " · " }}
          <span data-test="round-total">{{ `Points total: ${total(round.breakdown)}` }}</span>
        </p>
        <v-table data-test="round-table" density="compact">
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
              <td class="question-text">{{ question.question }}</td>
              <td class="text-right">{{ question.weight }}</td>
              <td class="text-right">
                <span :class="scoreTone(question.average)">
                  {{ formatNumber(question.average) }}
                </span>
                <span
                  v-if="question.skippedCount"
                  data-test="score-flag"
                  :title="`${question.skippedCount} panel member${question.skippedCount === 1 ? '' : 's'} skipped this question`"
                  :aria-label="`${question.skippedCount} skipped ratings`">
                  *
                </span>
              </td>
              <td class="text-right">
                {{ formatNumber(questionPoints(question.average, question.weight)) }}
              </td>
            </tr>
          </tbody>
        </v-table>
      </template>
      <p v-else class="text-body-small text-medium-emphasis">
        No {{ round.shortLabel }} interview recorded.
      </p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import type { ApplicantWithScores, RoundScoreBreakdown } from "@nlistly/shared";
import { questionPoints } from "@/lib/recruitment/interviewScoring";
const props = defineProps<{ applicant: ApplicantWithScores }>();
const rounds = computed(() => [
  {
    type: "technical",
    label: "Technical interview",
    shortLabel: "technical",
    breakdown: props.applicant.rounds.technical,
  },
  {
    type: "soft-skills",
    label: "Soft-skills interview",
    shortLabel: "soft-skills",
    breakdown: props.applicant.rounds["soft-skills"],
  },
]);
const formatNumber = (value: number | null | undefined) => (value == null ? "-" : value.toFixed(1));
const formatAverage = (value: number | null | undefined) =>
  value == null ? "-" : `${value.toFixed(1)} / 5`;
const scoreTone = (value: number | null | undefined) =>
  value == null
    ? "text-medium-emphasis"
    : value < 2.5
      ? "text-error"
      : value > 3.5
        ? "text-success"
        : "text-primary";
const total = (round: RoundScoreBreakdown) =>
  round.questions
    .reduce((sum, question) => sum + (questionPoints(question.average, question.weight) ?? 0), 0)
    .toFixed(1);
</script>

<style scoped>
.question-text {
  min-width: 12rem;
  overflow-wrap: anywhere;
}
</style>
