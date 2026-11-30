<template>
  <loading-indicator v-if="loading" />
  <notice-message v-if="!current" type="info">
    Refresh capability access before continuing. Your unsaved form text is retained.
  </notice-message>
  <notice-message v-if="pageError" type="error">{{ pageError }}</notice-message>
  <template v-if="own && catalogue">
    <v-card v-if="overview" class="mb-6" aria-label="Needs attention">
      <template #title>Needs attention</template>
      <template #append>
        <v-btn
          color="primary"
          :disabled="!reviewOptions.length || saving"
          @click="
            reviewVisible = true;
            reviewError = '';
          ">
          New review
        </v-btn>
      </template>
      <v-card-text>
        <p v-if="!reviewOptions.length" class="text-medium-emphasis mb-3">
          No unrecognised qualification with published expectations is available for a new review.
        </p>
        <p v-if="!draftReviews.length && !nextActions.length" class="py-4">
          You're up to date. Start a review or choose a development action when you're ready.
        </p>
        <article
          v-for="review in draftReviews.slice(0, 5)"
          :key="`review-${review.id}`"
          class="capability-task d-flex align-center justify-space-between flex-wrap ga-4 border-b py-2">
          <div>
            <h3 class="text-title-medium">{{ review.competencyName }}</h3>
            <p class="text-medium-emphasis">{{ review.disciplineName }} · Self-assessment</p>
            <p v-if="review.routingBlockers.length" class="text-body-small mt-1">
              Submission blocked:
              {{ review.routingBlockers.map((code) => routingLabels[code]).join("; ") }}
            </p>
          </div>
          <v-btn color="primary" variant="tonal" :to="`/capability/reviews/${review.id}`">
            Continue self-assessment
          </v-btn>
        </article>
        <article
          v-for="action in nextActions.slice(0, 5)"
          :key="`action-${action.id}`"
          class="capability-task d-flex align-center justify-space-between flex-wrap ga-4 border-b py-2">
          <div>
            <h3 class="text-title-medium">{{ action.title }}</h3>
            <p v-if="action.skillItemId != null" class="text-medium-emphasis">
              {{ developmentSkillLabel(skillsCatalogue, action.skillItemId) }}
            </p>
            <p class="text-medium-emphasis">
              {{ capabilityStateLabel(action.state) }} ·
              {{ action.dueDate ? `Due ${capabilityDate(action.dueDate)}` : "No due date" }}
            </p>
          </div>
          <v-btn variant="tonal" color="primary" :disabled="saving" @click="openAction(action)">
            {{ action.state === "proposed" ? "Review proposal" : "Update action" }}
          </v-btn>
        </article>
        <div class="d-flex flex-wrap ga-2 mt-4">
          <v-btn to="/capability/reviews" variant="text" size="small">All my reviews</v-btn>
          <v-btn to="/capability/development" variant="text" size="small">
            View development actions
          </v-btn>
        </div>
      </v-card-text>
    </v-card>
    <div :class="{ 'capability-overview-secondary': overview }">
      <v-card v-if="overview">
        <v-card-text>
          <div class="d-flex align-center justify-space-between flex-wrap gr-3 gc-5 mb-2">
            <h2>Recognised qualifications</h2>
            <div class="d-flex flex-wrap ga-2">
              <v-btn variant="text" size="small" to="/data-transfer/historical-assessments">
                Historical assessments
              </v-btn>
            </div>
          </div>
          <p v-if="!own.activeAwards.length">No recognised competencies recorded</p>
          <div class="d-flex flex-wrap align-center gr-2 gc-3">
            <v-chip
              :variant="award.primary ? 'flat' : 'outlined'"
              v-for="award in own.activeAwards"
              :key="award.id"
              :color="award.primary ? 'success' : 'primary'"
              class="mr-2">
              {{ qualification(award.competencyId) }}
            </v-chip>
          </div>
        </v-card-text>
      </v-card>
      <div v-if="!overview">
        <div class="d-flex flex-wrap justify-end ga-2 mb-4">
          <v-btn to="/data-transfer/historical-assessments" variant="text" size="small">
            Historical assessments
          </v-btn>
        </div>
        <div class="development-grid ga-6">
          <v-card>
            <template #title>Career targets and gaps</template>
            <template #append>
              <v-btn color="primary" size="small" @click="openTarget()">Add target</v-btn>
            </template>
            <v-card-text>
              <p v-if="!own.targets.length">
                No career targets yet. Choose a qualification to explore its expectations.
              </p>
              <article v-for="target in own.targets" :key="target.id" class="py-5">
                <div class="mb-2 d-flex align-center justify-space-between flex-wrap gr-3 gc-5">
                  <h3>{{ qualification(target.competencyId) }}</h3>
                  <capability-status :state="target.state" />
                </div>
                <p class="text-medium-emphasis mt-3 text-body-medium">
                  Target date:
                  <time :datetime="target.targetDate ?? undefined">
                    {{ capabilityDate(target.targetDate) }}
                  </time>
                </p>
                <p class="mb-4 text-medium-emphasis mt-3 text-body-medium">
                  {{
                    own.activeAwards.some((a) => a.competencyId === target.competencyId)
                      ? "Qualification recognised"
                      : "Qualification not recorded"
                  }}
                </p>
                <p v-if="target.expectations.state === 'not_configured'">
                  Expectations not configured
                </p>
                <section v-else data-test="target-evidence">
                  <target-gaps
                    :snapshot="target.expectations.framework.snapshot"
                    :gaps="target.gaps"
                    :can-plan="target.state === 'active'"
                    :disabled="saving || !current"
                    @plan="planGapAction(target.id, $event)" />
                </section>
                <v-btn class="mt-3" color="secondary" size="small" @click="openTarget(target)">
                  Edit target
                </v-btn>
              </article>
            </v-card-text>
          </v-card>
          <v-card>
            <template #title>Development actions</template>
            <template #append>
              <v-btn color="primary" size="small" @click="openAction()">Add action</v-btn>
            </template>
            <v-card-text>
              <v-select
                v-model="actionStatus"
                label="Action status"
                :items="actionFilterOptions"
                item-title="title"
                item-value="value"
                variant="outlined"
                density="compact"
                hide-details
                class="mb-3" />
              <p class="mb-4 text-medium-emphasis mt-3 text-body-medium">
                Showing {{ visibleActions.length }} of {{ own.actions.length }} actions
                <span v-if="actionStatus === 'working' && closedActionCount">
                  · {{ closedActionCount }} completed or closed; choose a Status to include them.
                </span>
              </p>
              <p v-if="!own.actions.length" class="py-6 px-3 text-center text-medium-emphasis">
                No development actions recorded.
              </p>
              <div
                v-else-if="!visibleActions.length"
                class="py-6 px-3 text-center text-medium-emphasis">
                <strong>No actions in this view</strong>
                <p>Choose All statuses to include completed or closed actions.</p>
              </div>
              <article v-for="action in visibleActions" :key="action.id" class="pa-2 border my-2">
                <div class="mb-2 d-flex align-center justify-space-between flex-wrap gr-3 gc-5">
                  <h3>{{ action.title }}</h3>
                  <capability-status :state="action.state" />
                </div>
                <p class="mb-3">{{ action.description }}</p>
                <p
                  v-if="action.skillItemId != null"
                  class="text-medium-emphasis mt-3 text-body-medium">
                  {{ developmentSkillLabel(skillsCatalogue, action.skillItemId) }}
                </p>
                <p class="text-medium-emphasis mt-3 text-body-medium">
                  Due: {{ capabilityDate(action.dueDate)
                  }}{{
                    action.completedAt ? ` · Completed ${capabilityDate(action.completedAt)}` : ""
                  }}
                </p>
                <p v-if="action.careerTargetId" class="text-medium-emphasis mt-3 text-body-medium">
                  Target:
                  {{
                    qualification(
                      own.targets.find((t) => t.id === action.careerTargetId)?.competencyId ?? 0
                    )
                  }}
                </p>
                <p v-if="action.criterionId" class="text-medium-emphasis mt-3 text-body-medium">
                  Criterion: {{ actionCriterionName(action.criterionId) }}
                </p>
                <v-btn
                  v-if="action.reviewId"
                  variant="text"
                  size="small"
                  :to="`/capability/reviews/${action.reviewId}`">
                  Review {{ action.reviewId }} proposal
                </v-btn>
                <notice-message v-if="actionErrorId === action.id && actionError" type="error">
                  {{ actionError }}
                </notice-message>
                <div v-if="action.state === 'proposed'" class="d-flex flex-wrap ga-2">
                  <v-btn
                    variant="text"
                    :disabled="saving"
                    @click="transitionAction(action, 'planned')">
                    Accept proposal
                  </v-btn>
                  <v-btn
                    variant="text"
                    :disabled="saving"
                    @click="transitionAction(action, 'declined')">
                    Decline proposal
                  </v-btn>
                </div>
                <v-btn
                  v-if="!['declined', 'cancelled'].includes(action.state)"
                  color="primary"
                  size="small"
                  @click="openAction(action)">
                  Edit action
                </v-btn>
              </article>
            </v-card-text>
          </v-card>
        </div>
      </div>
      <v-card v-if="overview" aria-label="Reviews in progress">
        <template #title>Reviews in progress</template>
        <v-card-text>
          <p v-if="!waitingReviews.length">No reviews waiting on someone else.</p>
          <div
            v-for="review in waitingReviews"
            :key="review.id"
            class="py-5 d-flex flex-wrap align-center gr-2 gc-3">
            <v-btn color="secondary" :to="`/capability/reviews/${review.id}`">
              View review: {{ review.competencyName }}
            </v-btn>
            <capability-status :state="review.state" />
            <span class="text-medium-emphasis text-body-medium">
              {{ waitingFor(review) }}
            </span>
          </div>
        </v-card-text>
      </v-card>
    </div>
  </template>

  <v-dialog v-model="targetVisible" max-width="600" class="capability-dialog" scrollable>
    <v-card>
      <v-card-title>{{ targetEditing ? "Edit target" : "Add target" }}</v-card-title>
      <v-card-text>
        <notice-message v-if="targetError" type="error">{{ targetError }}</notice-message>
        <p v-if="targetEditing">{{ qualification(targetEditing.competencyId) }}</p>
        <v-select
          v-if="!targetEditing"
          v-model="targetForm.competencyId"
          label="Target qualification"
          :items="catalogue?.competencies ?? []"
          item-title="name"
          item-value="id" />
        <div class="d-flex align-center justify-space-between mt-3">
          <span>Target date · {{ capabilityDate(targetForm.targetDate || null) }}</span>
          <v-btn
            v-if="targetForm.targetDate"
            variant="text"
            size="small"
            :disabled="saving || !current"
            @click="targetForm.targetDate = ''">
            Clear date
          </v-btn>
        </div>
        <v-date-picker
          v-model="targetCalendarDate"
          :disabled="saving || !current"
          hide-header
          width="100%"
          title="Target date"
          data-test="target-calendar" />
        <v-select
          v-if="targetEditing"
          v-model="targetForm.state"
          label="Target state"
          :items="['active', 'archived']" />
        <p v-if="targetEditing">Archive or reactivate this same target.</p>
      </v-card-text>
      <v-card-actions class="px-4 pb-4">
        <v-btn :disabled="saving" @click="targetVisible = false">Cancel</v-btn>
        <v-btn color="primary" :disabled="saving || !current" @click="saveTarget">Save</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <v-dialog v-model="actionVisible" max-width="600" persistent class="capability-dialog" scrollable>
    <v-card>
      <v-card-title>{{ actionEditing ? "Edit action" : "Add action" }}</v-card-title>
      <v-card-text>
        <notice-message v-if="actionError" type="error">{{ actionError }}</notice-message>
        <v-text-field v-model="actionForm.title" label="Action title" :maxlength="200" />
        <v-textarea v-model="actionForm.description" label="Action description" :maxlength="4000" />
        <v-date-input
          v-model="actionDueDate"
          label="Action due date"
          variant="outlined"
          density="compact"
          clearable
          :disabled="saving || !current"
          :update-on="[]"
          data-test="action-due-date" />
        <p v-if="actionEditing?.skillItemId != null" class="text-body-medium mb-3">
          {{ developmentSkillLabel(skillsCatalogue, actionEditing.skillItemId) }}
        </p>
        <template v-if="!actionEditing">
          <v-select
            v-model="actionTargetType"
            label="Action target type"
            :items="actionTargetTypes"
            :disabled="saving || !current"
            variant="outlined"
            density="compact"
            @update:model-value="clearActionContext" />
          <template v-if="actionTargetType === 'criterion'">
            <v-select
              v-model="actionForm.careerTargetId"
              label="Action target"
              :items="actionTargetOptions"
              item-title="name"
              item-value="id"
              @update:model-value="actionForm.criterionId = null" />
            <v-select
              v-model="actionForm.criterionId"
              label="Action criterion"
              :items="actionCriterionOptions"
              item-title="name"
              item-value="id" />
          </template>
          <template v-else-if="actionTargetType === 'skill'">
            <notice-message v-if="skillsError" type="error">{{ skillsError }}</notice-message>
            <v-select
              v-model="skillCategoryId"
              label="Catalogue category"
              :items="skillCategoryOptions"
              item-title="name"
              item-value="id"
              :disabled="saving || !current || skillsLoading"
              variant="outlined"
              density="compact"
              @update:model-value="clearHiddenSkill" />
            <v-autocomplete
              v-model="actionForm.skillItemId"
              label="Skill to develop"
              :items="skillOptions"
              item-title="name"
              item-value="id"
              :loading="skillsLoading"
              :disabled="saving || !current || skillsLoading"
              variant="outlined"
              density="compact"
              clearable
              no-data-text="No active catalogue items match" />
          </template>
        </template>
        <v-select
          v-else
          v-model="actionForm.state"
          label="Action state"
          :items="
            actionStateOptions.map((value) => ({ title: capabilityStateLabel(value), value }))
          " />
      </v-card-text>
      <v-card-actions class="px-4 pb-4">
        <v-btn :disabled="saving" @click="actionVisible = false">Cancel</v-btn>
        <v-btn color="primary" :disabled="saving || !current" @click="saveAction">Save</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <v-dialog v-model="reviewVisible" max-width="600" class="capability-dialog" scrollable>
    <v-card>
      <v-card-title>New review</v-card-title>
      <v-card-text>
        <notice-message v-if="reviewError" type="error">{{ reviewError }}</notice-message>
        <v-select
          v-model="reviewCompetencyId"
          label="Review qualification"
          :items="reviewOptions"
          item-title="name"
          item-value="id" />
        <p>
          The latest published framework will be pinned. Your line manager and discipline lead must
          be distinct active participants before submission.
        </p>
      </v-card-text>
      <v-card-actions class="px-4 pb-4">
        <v-btn :disabled="saving" @click="reviewVisible = false">Cancel</v-btn>
        <v-btn
          color="primary"
          :disabled="saving || !current || !reviewCompetencyId"
          @click="startReview">
          Start review
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type {
  CapabilityCatalogue,
  CapabilityCareerTarget,
  CapabilityDevelopment,
  CapabilityDevelopmentAction,
  CapabilitySkillsCatalogue,
  CapabilitySkillsProfile,
  CapabilityReviewDetail,
  CapabilityReviewSummary,
  DevelopmentActionState,
} from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";

import { validCalendarDate } from "@/lib/capability/capabilityForms";
import {
  capabilityRequest,
  capabilityError,
  useCapability,
} from "@/composables/capability/useCapability";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import TargetGaps from "@/components/capability/TargetGaps.vue";
import CapabilityStatus from "@/components/capability/CapabilityStatus.vue";
import {
  capabilityDate,
  capabilityStateLabel,
  participantName,
  routingLabels,
} from "@/lib/capability/capabilityDisplay";
import { reviewComplete } from "@/lib/capability/capabilityWorkspace";
import {
  developmentSkillLabel,
  developmentSkillOptions,
  filterDevelopmentActions,
  type DevelopmentActionFilter,
} from "@/lib/capability/capabilityDevelopment";
const router = useRouter();
const route = useRoute();
const capability = useCapability();
const current = computed(() => !!capability?.contextCurrent.value);
const overview = computed(() => route.path === "/capability/me");
const own = ref<CapabilityDevelopment | null>(null);
const draftReviews = computed(
  () =>
    own.value?.reviews.filter(
      (review) => review.employeeId === own.value?.employeeId && review.state === "draft"
    ) ?? []
);
const waitingReviews = computed(
  () =>
    own.value?.reviews.filter(
      (review) =>
        review.employeeId === own.value?.employeeId &&
        review.state !== "draft" &&
        !reviewComplete(review)
    ) ?? []
);
const nextActions = computed(() =>
  filterDevelopmentActions(own.value?.actions ?? [], "working")
    .slice()
    .sort(
      (a, b) =>
        Number(b.state === "proposed") - Number(a.state === "proposed") ||
        (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") ||
        a.id - b.id
    )
);
function waitingFor(review: CapabilityReviewSummary) {
  return review.nextActor === "routing"
    ? "Waiting for routing to be resolved"
    : `Waiting for ${participantName(review.nextActor === "reviewer" ? review.reviewer : review.approver)}`;
}
const catalogue = ref<CapabilityCatalogue | null>(null);
const skillsCatalogue = ref<CapabilitySkillsCatalogue | null>(null);
const skillsLoading = ref(false);
const skillsError = ref("");
let skillsRequest: Promise<void> | null = null;
const loading = ref(false);
const pageError = ref("");
const saving = ref(false);
let generation = 0;
let disposed = false;
async function load() {
  const request = ++generation;
  own.value = null;
  skillsCatalogue.value = null;
  skillsRequest = null;
  skillsLoading.value = false;
  skillsError.value = "";
  if (!current.value) {
    loading.value = false;
    return;
  }
  loading.value = true;
  pageError.value = "";
  try {
    const [data, definitions] = await Promise.all([
      capabilityRequest<CapabilityDevelopment>("/me"),
      capabilityRequest<CapabilityCatalogue>("/catalogue"),
    ]);

    if (
      request === generation &&
      current.value &&
      data.employeeId === capability?.context.value?.employeeId
    ) {
      own.value = data;
      catalogue.value = definitions;
    }
  } catch (error) {
    if (request === generation) pageError.value = capabilityError(error);
  } finally {
    if (request === generation) loading.value = false;
  }
}
async function loadSkillsCatalogue() {
  if (!current.value || skillsCatalogue.value || skillsRequest) return skillsRequest;
  const request = generation;
  skillsLoading.value = true;
  skillsError.value = "";
  skillsRequest = (async () => {
    try {
      const data = await capabilityRequest<CapabilitySkillsCatalogue>("/skills/catalogue");
      if (request === generation && current.value) skillsCatalogue.value = data;
    } catch (error) {
      if (request === generation && current.value) skillsError.value = capabilityError(error);
    } finally {
      if (request === generation) {
        skillsLoading.value = false;
        skillsRequest = null;
      }
    }
  })();
  return skillsRequest;
}
async function refreshOwn() {
  const request = generation;
  const data = await capabilityRequest<CapabilityDevelopment>("/me");
  if (
    request !== generation ||
    !current.value ||
    data.employeeId !== capability?.context.value?.employeeId
  )
    throw new Error(
      "Capability access changed. Refresh before continuing; your entered text is retained."
    );
  own.value = data;
}
watch([current, () => capability?.context.value?.employeeId], load, { immediate: true });
onBeforeUnmount(() => {
  disposed = true;
  generation++;
});
const qualification = (id: number) =>
  catalogue.value?.competencies.find((c) => c.id === id)?.name ?? `Qualification ${id}`;
const actionStatus = ref<DevelopmentActionFilter>("working");
const actionFilterOptions = [
  { title: "Working set", value: "working" },
  { title: "All statuses", value: "all" },
  ...["proposed", "planned", "in_progress", "completed", "declined", "cancelled"].map((value) => ({
    title: capabilityStateLabel(value),
    value,
  })),
];
const visibleActions = computed(() =>
  filterDevelopmentActions(own.value?.actions ?? [], actionStatus.value)
);

const closedActionCount = computed(
  () =>
    (own.value?.actions.length ?? 0) -
    filterDevelopmentActions(own.value?.actions ?? [], "working").length
);

const targetVisible = ref(false);
const targetError = ref("");
const targetEditing = ref<CapabilityCareerTarget | null>(null);
const targetForm = reactive<{
  competencyId: number | null;
  targetDate: string;
  state: "active" | "archived";
}>({ competencyId: null, targetDate: "", state: "active" });
const targetCalendarDate = computed({
  get: () => (targetForm.targetDate ? new Date(`${targetForm.targetDate}T00:00:00`) : null),
  set: (value: unknown) => {
    if (saving.value || !current.value) return;
    if (value === null) {
      targetForm.targetDate = "";
      return;
    }
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return;
    targetForm.targetDate = `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  },
});
function openTarget(target?: CapabilityCareerTarget) {
  targetEditing.value = target ? { ...target } : null;
  Object.assign(targetForm, {
    competencyId: target?.competencyId ?? null,
    targetDate: target?.targetDate ?? "",
    state: target?.state ?? "active",
  });
  targetError.value = "";
  targetVisible.value = true;
}
const validDate = validCalendarDate;
async function saveTarget() {
  if (saving.value || !current.value) return;
  targetError.value = "";
  if (!targetForm.competencyId || !validDate(targetForm.targetDate)) {
    targetError.value =
      "Choose a qualification and a valid calendar date (YYYY-MM-DD), or leave the date blank.";
    return;
  }
  saving.value = true;
  let applied = false;
  try {
    const existing = targetEditing.value;
    const saved = await capabilityRequest<CapabilityCareerTarget>(
      existing ? `/targets/${existing.id}` : "/targets",
      existing ? "PATCH" : "POST",
      existing
        ? {
            state: targetForm.state,
            targetDate: targetForm.targetDate || null,
            version: existing.version,
          }
        : { competencyId: targetForm.competencyId, targetDate: targetForm.targetDate || null }
    );
    targetEditing.value = saved;
    applied = true;
    await refreshOwn();
    targetVisible.value = false;
  } catch (error) {
    targetError.value = `${applied ? "Target saved, but the snapshot could not refresh. " : ""}${capabilityError(error)}`;
  } finally {
    saving.value = false;
  }
}
const reviewVisible = ref(false);
const reviewError = ref("");
const reviewCompetencyId = ref<number | null>(null);
const actionVisible = ref(false);
const actionEditing = ref<CapabilityDevelopmentAction | null>(null);
const actionError = ref("");
const actionErrorId = ref<number | null>(null);
const actionTargetTypes = [
  { title: "General", value: "general" },
  { title: "Competency criterion", value: "criterion" },
  { title: "Skill", value: "skill" },
];
const actionTargetType = ref("general");
const actionForm = reactive({
  title: "",
  description: "",
  dueDate: "",
  careerTargetId: null as number | null,
  criterionId: null as number | null,
  skillItemId: null as number | null,
  state: "planned" as DevelopmentActionState,
});
const skillCategoryId = ref<number | null>(null);
const skillCategoryOptions = computed(() => [
  { id: null, name: "All categories" },
  ...(skillsCatalogue.value?.categories.filter((category) => category.active) ?? []),
]);
const skillOptions = computed(() =>
  developmentSkillOptions(skillsCatalogue.value, skillCategoryId.value)
);
function clearHiddenSkill() {
  if (!skillOptions.value.some((item) => item.id === actionForm.skillItemId))
    actionForm.skillItemId = null;
}
watch(
  [
    () =>
      current.value &&
      ((actionVisible.value && actionTargetType.value === "skill") ||
        (overview.value ? nextActions.value.slice(0, 5) : visibleActions.value).some(
          (action) => action.skillItemId != null
        )),
    () => capability?.context.value?.employeeId,
  ],
  ([needed]) => {
    if (needed) void loadSkillsCatalogue();
  }
);
function clearActionContext() {
  actionForm.careerTargetId = null;
  actionForm.criterionId = null;
  actionForm.skillItemId = null;
}
const actionDueDate = computed({
  get: () => (actionForm.dueDate ? new Date(`${actionForm.dueDate}T00:00:00`) : null),
  set: (value: unknown) => {
    if (saving.value || !current.value) return;
    if (value === null) {
      actionForm.dueDate = "";
      return;
    }
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return;
    actionForm.dueDate = `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  },
});
const actionTargetOptions = computed(() => [
  { id: null, name: "No target" },
  ...(own.value?.targets
    .filter((t) => t.state === "active")
    .map((t) => ({ id: t.id, name: qualification(t.competencyId) })) ?? []),
]);
const actionCriterionOptions = computed(() => {
  const target = own.value?.targets.find((t) => t.id === actionForm.careerTargetId);
  return [
    { id: null, name: "No criterion" },
    ...(target?.state === "active" && target.expectations.state === "configured"
      ? target.expectations.framework.snapshot.criteria
          .filter((c) =>
            target.gaps.some(
              (g) =>
                g.criterionId === c.criterionId &&
                (g.gap.state === "below_target" || g.gap.state === "not_assessed")
            )
          )
          .map((c) => ({
            id: c.criterionId,
            name: criterionLabel(c),
          }))
      : []),
  ];
});
const actionStateOptions = computed<DevelopmentActionState[]>(() =>
  actionEditing.value?.state === "proposed"
    ? ["proposed", "planned", "declined"]
    : ["planned", "in_progress", "completed", "cancelled"]
);
function actionCriterionName(id: number) {
  for (const target of own.value?.targets ?? []) {
    if (target.expectations.state === "configured") {
      const criterion = target.expectations.framework.snapshot.criteria.find(
        (c) => c.criterionId === id
      );
      if (criterion) return criterionLabel(criterion);
    }
  }
  return `Criterion ${id}`;
}
function planGapAction(targetId: number, criterionId: number) {
  if (!current.value || saving.value) return;
  const target = own.value?.targets.find((target) => target.id === targetId);
  if (
    target?.state !== "active" ||
    target.expectations.state !== "configured" ||
    !target.expectations.framework.snapshot.criteria.some((c) => c.criterionId === criterionId) ||
    !target.gaps.some(
      (g) =>
        g.criterionId === criterionId &&
        (g.gap.state === "below_target" || g.gap.state === "not_assessed")
    )
  )
    return;
  openAction();
  actionTargetType.value = "criterion";
  clearActionContext();
  actionForm.careerTargetId = targetId;
  actionForm.criterionId = criterionId;
}
function openAction(action?: CapabilityDevelopmentAction) {
  actionEditing.value = action ? { ...action } : null;
  skillCategoryId.value = null;
  actionError.value = "";
  actionErrorId.value = null;
  Object.assign(actionForm, {
    title: action?.title ?? "",
    description: action?.description ?? "",
    dueDate: action?.dueDate ?? "",
    careerTargetId: action
      ? action.careerTargetId
      : actionTargetOptions.value.length === 2
        ? actionTargetOptions.value[1]!.id
        : null,
    criterionId: action?.criterionId ?? null,
    skillItemId: action?.skillItemId ?? null,
    state: action?.state ?? "planned",
  });
  actionTargetType.value =
    action?.skillItemId != null
      ? "skill"
      : actionForm.careerTargetId !== null ||
          (own.value?.targets.some((target) => target.state === "active") ?? false)
        ? "criterion"
        : "general";
  actionVisible.value = true;
}
async function saveAction() {
  if (saving.value || !current.value) return;
  actionError.value = "";
  if (
    !actionForm.title.trim() ||
    actionForm.title.length > 200 ||
    actionForm.description.length > 4000 ||
    !validDate(actionForm.dueDate)
  ) {
    actionError.value =
      "Enter a title (maximum 200 characters), description (maximum 4000) and valid optional calendar date.";
    return;
  }
  if (
    !actionEditing.value &&
    actionTargetType.value === "skill" &&
    !skillOptions.value.some((item) => item.id === actionForm.skillItemId)
  ) {
    actionError.value = "Choose an active catalogue skill before saving.";
    return;
  }
  saving.value = true;
  try {
    const existing = actionEditing.value;
    const fields = {
      title: actionForm.title.trim(),
      description: actionForm.description,
      dueDate: actionForm.dueDate || null,
    };
    const saved = await capabilityRequest<CapabilityDevelopmentAction>(
      existing ? `/actions/${existing.id}` : "/actions",
      existing ? "PATCH" : "POST",
      existing
        ? {
            ...fields,
            ...(actionForm.state !== existing.state ? { state: actionForm.state } : {}),
            version: existing.version,
          }
        : {
            ...fields,
            careerTargetId: actionForm.careerTargetId,
            criterionId: actionForm.criterionId,
            reviewId: null,
            ...(actionTargetType.value === "skill" ? { skillItemId: actionForm.skillItemId } : {}),
          }
    );
    actionEditing.value = saved;
    await refreshOwn();
    actionVisible.value = false;
  } catch (error) {
    actionError.value = capabilityError(error);
  } finally {
    saving.value = false;
  }
}
async function transitionAction(
  action: CapabilityDevelopmentAction,
  state: DevelopmentActionState
) {
  if (saving.value || !current.value) return;
  saving.value = true;
  actionErrorId.value = action.id;
  actionError.value = "";
  try {
    await capabilityRequest<CapabilityDevelopmentAction>(`/actions/${action.id}`, "PATCH", {
      state,
      version: action.version,
    });
    await refreshOwn();
  } catch (error) {
    actionError.value = capabilityError(error);
  } finally {
    saving.value = false;
  }
}
// One consumer for development handoffs: never race target and interest dialogs.
let openingHandoff = false;
let dialogSequence = 0;
let navigationSequence = 0;
watch(
  [targetVisible, actionVisible, reviewVisible],
  () => {
    dialogSequence++;
  },
  { flush: "sync" }
);
watch(
  () => route.fullPath,
  () => {
    navigationSequence++;
  },
  { flush: "sync" }
);
async function openDevelopmentHandoff() {
  const key =
    route.query.developQualification !== undefined ? "developQualification" : "developInterest";
  const raw = route.query[key];
  if (
    disposed ||
    raw === undefined ||
    route.path !== "/capability/development" ||
    !current.value ||
    !own.value ||
    !catalogue.value ||
    loading.value ||
    openingHandoff
  )
    return;
  const request = generation;
  const employeeId = capability?.context.value?.employeeId;
  const draft = dialogSequence;
  const blocked = targetVisible.value || actionVisible.value || reviewVisible.value || saving.value;

  const navigation = navigationSequence;
  const query = { ...route.query };
  delete query[key];
  const destination = { path: route.path, query, hash: route.hash };
  const expectedPath = router.resolve(destination).fullPath;
  const valid = () =>
    request === generation &&
    current.value &&
    employeeId === capability?.context.value?.employeeId &&
    draft === dialogSequence &&
    !targetVisible.value &&
    !actionVisible.value &&
    !reviewVisible.value &&
    !saving.value &&
    route.fullPath === expectedPath &&
    navigationSequence === navigation + 1;
  openingHandoff = true;
  try {
    await router.replace(destination);
    if (blocked || !valid()) return;
    if (typeof raw !== "string" || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)))
      throw new Error(
        key === "developQualification"
          ? "This qualification is unavailable. Choose a qualification from the catalogue."
          : "This development interest is unavailable. Choose an active interest from your own profile."
      );

    if (!valid() || !own.value || own.value.employeeId !== employeeId) return;
    if (key === "developQualification") {
      const competencyId = Number(raw);
      if (!catalogue.value?.competencies.some((item) => item.id === competencyId))
        throw new Error(
          "This qualification is unavailable. Choose a qualification from the catalogue."
        );
      const matches = own.value.targets.filter(
        (target) => target.employeeId === employeeId && target.competencyId === competencyId
      );
      openTarget(matches.find((target) => target.state === "active") ?? matches[0]);
      targetForm.competencyId = competencyId;
      return;
    }
    const [profile] = await Promise.all([
      capabilityRequest<CapabilitySkillsProfile>(`/skills/profiles/${employeeId}`),
      loadSkillsCatalogue(),
    ]);
    if (!valid()) return;
    const entry = profile.entries.find(
      (entry) => entry.id === Number(raw) && entry.relationship === "interest"
    );
    if (
      profile.employeeId !== employeeId ||
      !profile.canEdit ||
      !entry ||
      !developmentSkillOptions(skillsCatalogue.value, null).some((item) => item.id === entry.itemId)
    )
      throw new Error(
        "This development interest is unavailable. Choose an active interest from your own profile."
      );
    openAction();
    actionTargetType.value = "skill";
    clearActionContext();
    actionForm.skillItemId = entry.itemId;
  } catch (error) {
    if (valid()) pageError.value = capabilityError(error);
  } finally {
    openingHandoff = false;
    // A newer navigation may have arrived while the previous handoff was awaiting a read.
    if (route.query.developQualification !== undefined || route.query.developInterest !== undefined)
      void openDevelopmentHandoff();
  }
}
watch(
  [() => route.fullPath, current, own],
  () => {
    void openDevelopmentHandoff();
  },
  { immediate: true }
);
const reviewOptions = computed(
  () =>
    catalogue.value?.competencies.filter(
      (c) => c.framework && !own.value?.activeAwards.some((a) => a.competencyId === c.id)
    ) ?? []
);
async function startReview() {
  if (!reviewCompetencyId.value || saving.value || !current.value) return;
  saving.value = true;
  reviewError.value = "";
  try {
    const review = await capabilityRequest<CapabilityReviewDetail>("/reviews", "POST", {
      competencyId: reviewCompetencyId.value,
    });
    reviewVisible.value = false;
    // The detail route reads back this exact review; an unrelated /me read
    // must not strand a successfully created review or cause another POST.
    await router.push(`/capability/reviews/${review.id}`);
  } catch (error) {
    reviewError.value = capabilityError(error);
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.capability-overview-secondary {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 24px;
  align-items: start;
}

.capability-task > div {
  min-width: 0;
  flex: 1 1 240px;
  overflow-wrap: anywhere;
}
.development-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(340px, 1fr);
}

.development-grid > * {
  min-width: 0;
}

@media (max-width: 1000px) {
  .development-grid,
  .capability-overview-secondary {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
