<template>
  <v-btn to="/data-transfer/historical-assessments" class="mb-4">
    Back to historical assessments
  </v-btn>
  <page-header
    :title="record?.employeeName ?? 'Historical competency assessment'"
    :subtitle="
      record
        ? `${record.competencyName} · ${record.disciplineName} · ${record.assessmentDate.slice(0, 10)}`
        : 'Private historical evidence'
    " />
  <p v-if="loading" role="status">Loading historical assessment…</p>
  <notice-message v-if="error" type="error">{{ error }}</notice-message>
  <template v-if="record">
    <v-card class="mb-6">
      <v-card-text>
        <v-row>
          <v-col cols="12" sm="4">
            <div class="text-body-small text-medium-emphasis">Historical qualification</div>
            <p>{{ record.competencyName }}</p>
          </v-col>
          <v-col cols="12" sm="4">
            <div class="text-body-small text-medium-emphasis">Discipline</div>
            <p>{{ record.disciplineName }}</p>
          </v-col>
          <v-col cols="12" sm="4">
            <div class="text-body-small text-medium-emphasis">Assessment date</div>
            <p>{{ record.assessmentDate.slice(0, 10) }}</p>
          </v-col>
          <v-col cols="12" sm="4">
            <div class="text-body-small text-medium-emphasis">Original assessor</div>
            <p class="historical-narrative">{{ record.assessorName }}</p>
            <v-chip
              variant="outlined"
              size="small"
              :color="record.assessorVerified ? 'info' : 'warning'">
              {{
                record.assessorVerified ? "Verified employee identity" : "Unverified source text"
              }}
            </v-chip>
          </v-col>
          <v-col cols="12" sm="4">
            <div class="text-body-small text-medium-emphasis">Original workbook</div>
            <p class="historical-narrative">{{ record.sourceFilename }}</p>
          </v-col>
          <v-col cols="12" sm="4">
            <div class="text-body-small text-medium-emphasis">Imported at</div>
            <p>{{ record.importedAt }}</p>
          </v-col>
        </v-row>
        <p v-if="record.sourceQualification" class="text-body-small mt-3">
          Original source qualification text (not a separate award):
          {{ record.sourceQualification }}
        </p>
        <p v-if="!record.assessorVerified" class="text-body-small mt-3">
          Unverified assessor text does not establish employee authorship, approval or access.
        </p>
      </v-card-text>
    </v-card>
    <v-card v-for="criterion in criteria" :key="criterion.criterionId" class="mb-6">
      <template #title>{{ criterionLabel(criterion) }}</template>
      <v-card-text>
        <p class="historical-narrative mb-3">{{ criterion.description }}</p>
        <p class="text-body-small text-medium-emphasis mb-3">
          Pinned criterion revision {{ criterion.criterionRevision }} ·
          <template v-if="criterion.targetRank !== null">
            framework target {{ levelName(criterion.targetRank) }} (target, not an observed score)
          </template>
          <template v-else>Outside qualification expectations</template>
        </p>
        <v-row>
          <v-col cols="12" sm="6" :data-test="`self-${criterion.criterionId}`">
            <h3 class="text-title-medium mb-2">Self assessment</h3>
            <p class="mb-2">{{ levelName(answer("self", criterion.criterionId)?.rank ?? null) }}</p>
            <div class="text-body-small text-medium-emphasis">Self evidence</div>
            <p class="historical-narrative">
              {{ answer("self", criterion.criterionId)?.narrative || "No self evidence recorded." }}
            </p>
            <p
              v-for="link in answer('self', criterion.criterionId)?.links ?? []"
              :key="link"
              class="historical-narrative">
              {{ link }}
            </p>
          </v-col>
          <v-col cols="12" sm="6" :data-test="`assessor-${criterion.criterionId}`">
            <h3 class="text-title-medium mb-2">Original assessor assessment</h3>
            <p class="mb-2">
              {{ levelName(answer("assessor", criterion.criterionId)?.rank ?? null) }}
            </p>
            <div class="text-body-small text-medium-emphasis">Assessor comment</div>
            <p class="historical-narrative">
              {{
                answer("assessor", criterion.criterionId)?.narrative ||
                "No assessor comment recorded."
              }}
            </p>
            <p
              v-for="link in answer('assessor', criterion.criterionId)?.links ?? []"
              :key="link"
              class="historical-narrative">
              {{ link }}
            </p>
          </v-col>
        </v-row>
      </v-card-text>
    </v-card>
  </template>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute } from "vue-router";
import type { HistoricalAssessmentDetail } from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";

const route = useRoute();
const record = ref<HistoricalAssessmentDetail | null>(null);
const criteria = computed(() => {
  if (!record.value) return [];
  const pinned = record.value.framework.criteria;
  return [
    ...pinned,
    ...record.value.sourceRows.flatMap((row) =>
      row.mappedCriterion &&
      !pinned.some((criterion) => criterion.criterionId === row.mappedCriterion!.criterionId)
        ? [{ ...row.mappedCriterion, targetRank: null }]
        : []
    ),
  ];
});
const error = ref("");
const loading = ref(false);
let alive = true;
let generation = 0;
async function load() {
  const mine = ++generation;
  const current = () => alive && mine === generation;
  record.value = null;
  error.value = "";
  loading.value = false;
  const id = route.params.id;
  if (typeof id !== "string" || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) {
    error.value = "Historical assessment not found or not permitted.";
    return;
  }
  loading.value = true;
  error.value = "";
  try {
    const response = await fetch(`/api/data-transfer/historical/records/${id}`, {
      cache: "no-store",
    });
    const body: unknown = await response.json();
    if (!response.ok)
      throw new Error(
        response.status === 403 || response.status === 404
          ? "Historical assessment not found or not permitted."
          : "Unable to load historical assessment. Retry shortly."
      );
    if (current()) record.value = body as HistoricalAssessmentDetail;
  } catch {
    if (current())
      error.value =
        "Historical assessment not found or not permitted. Retry if access is expected.";
  } finally {
    if (current()) loading.value = false;
  }
}
function answer(phase: "self" | "assessor", criterionId: number) {
  return (phase === "self" ? record.value?.selfAnswers : record.value?.assessorAnswers)?.find(
    (value) => value.criterionId === criterionId
  );
}
function levelName(rank: number | null) {
  if (rank === null) return "Not assessed";
  const level = record.value?.framework.levels.find((value) => value.rank === rank);
  return level?.label ?? "Recorded level unavailable in pinned scale";
}
watch(
  () => route.params.id,
  () => {
    void load();
  },
  { immediate: true }
);
onBeforeUnmount(() => {
  alive = false;
  ++generation;
});
</script>

<style scoped>
.historical-narrative {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
