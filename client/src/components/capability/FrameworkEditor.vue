<template>
  <v-dialog
    :model-value="true"
    fullscreen
    scrollable
    persistent
    class="capability-dialog"
    :aria-label="`Edit expectations for ${name}`">
    <v-card class="framework-editor">
      <v-card-title>
        {{ versions.length ? "Edit competency expectations" : "Set competency expectations" }} ·
        {{ name }}
        <span class="text-body-medium ml-4" aria-live="polite">
          {{
            busy || libraryBusy ? "Saving…" : dirty || libraryDirty ? "Unsaved changes" : "Saved"
          }}
        </span>
      </v-card-title>
      <v-card-text>
        <notice-message v-if="error" type="error">{{ error }}</notice-message>
        <loading-indicator v-if="loading" />
        <template v-else>
          <details
            v-show="workView !== 'library'"
            :open="!scaleId || !available.length || !!error || sourceConflict"
            data-test="framework-setup"
            class="mb-4">
            <summary>Setup and reusable definitions</summary>
            <div class="framework-controls my-4">
              <v-select
                :model-value="selectedId"
                :items="
                  versions.map((v) => ({ id: v.id, title: `Revision ${v.revision} · ${v.state}` }))
                "
                item-title="title"
                item-value="id"
                label="Framework revision"
                density="compact"
                variant="outlined"
                hide-details
                :disabled="busy || dirty"
                @update:model-value="chooseVersion" />
              <v-select
                v-if="editable"
                :model-value="scaleId"
                :items="
                  scales.map((s) => ({ id: s.id, title: `Published scale revision ${s.revision}` }))
                "
                item-title="title"
                item-value="id"
                label="Framework proficiency scale"
                density="compact"
                variant="outlined"
                hide-details
                :disabled="busy || !authorised"
                @update:model-value="changeScale" />
            </div>
            <v-btn
              v-if="editable"
              :disabled="busy || !authorised || !scaleId"
              class="mr-2"
              @click="openLibrary(null)">
              Create or edit reusable criteria
            </v-btn>
            <v-btn :disabled="busy" @click="refreshCompare">Refresh and compare</v-btn>
          </details>
          <p v-if="saved && saved.state !== 'draft'">
            Published content is immutable. Create a new draft for revisions. Retirement preserves
            reviews and awards.
          </p>
          <v-btn
            v-if="!versions.some((v) => v.state === 'draft') && !creating"
            :disabled="busy || !authorised"
            @click="newDraft">
            New revision draft
          </v-btn>
          <section v-show="workView === 'criteria'">
            <template v-if="editable">
              <p v-if="!scales.length">
                An administrator must publish an organisation proficiency scale before expectations
                can be saved. Your current selections are retained while configuration is refreshed.
              </p>
              <v-btn
                v-if="!scales.length && capability?.context.value?.canManageSettings"
                :disabled="busy || !authorised"
                @click="configurationMounted = true">
                Configure proficiency scale
              </v-btn>
              <capability-appointments v-if="configurationMounted" @changed="refreshSources" />
              <p v-if="!scaleId">Choose a published scale to see matching reusable criteria.</p>
              <p v-else-if="!available.length">
                No active reusable criteria match this scale. Create criteria using setup above.
              </p>
              <p v-if="sourceConflict">
                Criteria changed. Your selections and expected levels are retained. Save and inspect
                a rebuilt trusted preview before publication.
              </p>
              <criteria-workbench
                :criteria="available"
                :levels="scales.find((s) => s.id === scaleId)?.levels ?? []"
                :selections="selections"
                :disabled="busy || !authorised"
                @toggle="toggle"
                @target="setTarget"
                @edit="openLibrary" />
              <p v-if="selections.some((s) => !available.some((c) => c.id === s.criterionId))">
                Some selected criteria are archived or no longer match this scale. Remove them
                before saving.
              </p>
              <v-btn
                v-if="selections.some((s) => !available.some((c) => c.id === s.criterionId))"
                @click="
                  selections = selections.filter((s) =>
                    available.some((c) => c.id === s.criterionId)
                  )
                ">
                Remove unavailable selections
              </v-btn>
            </template>
          </section>
          <section v-show="workView === 'library'">
            <v-btn
              :disabled="libraryDirty || libraryBusy || busy"
              @click="workView = 'criteria'"
              prepend-icon="mdi-arrow-left">
              Back to criterion selection
            </v-btn>
            <p v-if="libraryDirty" class="my-3">
              Save or close the criterion editor before returning. Your competency selections are
              retained.
            </p>
            <criterion-library
              v-if="criteriaMounted"
              :key="libraryKey"
              embedded
              :initial-criterion-id="libraryCriterionId"
              :disciplines="authorised ? [{ id: disciplineId, name: disciplineName }] : []"
              :current="authorised && !busy"
              :scale-version-id="scaleId"
              @dirty-change="libraryDirty = $event"
              @busy-change="libraryBusy = $event"
              @changed="refreshSources" />
          </section>
          <section v-if="saved && workView === 'review'" class="mt-6" data-test="framework-preview">
            <h3>
              Saved {{ saved.state }} revision {{ saved.revision }} · Version {{ saved.version }}
            </h3>
            <p v-if="dirty">
              Selection has unsaved changes. Save and inspect the rebuilt preview before
              publication.
            </p>
            <p>Scale version {{ saved.snapshot.scaleVersionId }}</p>
            <expectation-criteria
              :snapshot="saved.snapshot"
              show-revisions
              label="Saved publication preview" />
          </section>
          <section v-if="compared" class="mt-4">
            <h3>Latest stored revision {{ compared.revision }} · Version {{ compared.version }}</h3>
            <p>
              Your selections are retained. Compare the latest source anchors above and saved
              preview before explicitly rebuilding.
            </p>
            <v-btn
              v-if="compared.state === 'draft'"
              :disabled="busy || !authorised"
              @click="rebuild">
              Keep selections and rebuild preview
            </v-btn>
          </section>
        </template>
      </v-card-text>
      <v-card-actions data-test="framework-footer">
        <v-btn :disabled="busy || libraryBusy" @click="close">Close framework</v-btn>
        <v-spacer />
        <v-btn
          v-if="editable"
          :disabled="busy || libraryBusy || libraryDirty || !authorised"
          :loading="busy"
          color="primary"
          variant="tonal"
          @click="save">
          Save draft
        </v-btn>
        <v-btn
          v-if="editable && workView !== 'review'"
          :disabled="busy || libraryBusy || libraryDirty || !authorised"
          color="primary"
          @click="review">
          Review and publish
        </v-btn>
        <v-btn
          v-if="editable && workView === 'review'"
          :disabled="busy"
          @click="workView = 'criteria'">
          Back to criteria
        </v-btn>
        <v-btn
          v-if="saved?.state === 'draft' && workView === 'review'"
          :disabled="busy || dirty || sourceConflict || !verified || !authorised"
          color="primary"
          @click="confirm = 'publish'">
          Publish revision {{ saved.revision }}
        </v-btn>
        <v-btn
          v-if="saved?.state === 'published'"
          color="error"
          :disabled="busy || !authorised"
          @click="confirm = 'retire'">
          Retire revision {{ saved.revision }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <confirm-dialog
    :model-value="confirm !== null"
    :title="
      confirm === 'publish'
        ? `Publish immutable revision ${saved?.revision}?`
        : `Retire revision ${saved?.revision}?`
    "
    :message="
      confirm === 'publish'
        ? 'Freeze exactly the saved preview. Existing reviews retain their pinned revisions.'
        : 'Stop new reviews using this revision. Existing reviews, awards and history remain unchanged.'
    "
    :confirm-label="confirm === 'publish' ? 'Confirm publication' : 'Confirm retirement'"
    :loading="busy"
    :error="error"
    @update:model-value="confirm = null"
    @confirm="transition" />

  <confirm-dialog
    v-model="discard"
    title="Discard unsaved expectations and criterion changes?"
    confirm-label="Discard selections"
    @confirm="emit('close')" />
</template>

<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from "vue";
import { onBeforeRouteLeave } from "vue-router";
import type { CapabilityCriterion, CapabilityFramework, CapabilityScale } from "@nlistly/shared";
import {
  capabilityError,
  capabilityRequest,
  CapabilityRequestError,
  useCapability,
} from "@/composables/capability/useCapability";
import ExpectationCriteria from "./ExpectationCriteria.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import CriterionLibrary from "./CriterionLibrary.vue";
import CriteriaWorkbench from "./CriteriaWorkbench.vue";
import CapabilityAppointments from "./CapabilityAppointments.vue";
const props = defineProps<{
  competencyId: number;
  disciplineId: number;
  disciplineName: string;
  name: string;
}>();
const emit = defineEmits<{ close: []; changed: [] }>();
const capability = useCapability();
const authorised = computed(
  () =>
    !!capability?.contextCurrent.value &&
    !!capability.context.value?.disciplineIds.includes(props.disciplineId)
);
const versions = ref<CapabilityFramework[]>([]),
  criteria = ref<CapabilityCriterion[]>([]),
  scales = ref<CapabilityScale[]>([]);
const criteriaMounted = ref(false),
  configurationMounted = ref(false);
const workView = ref<"criteria" | "review" | "library">("criteria");
const libraryDirty = ref(false),
  libraryBusy = ref(false),
  libraryKey = ref(0),
  libraryCriterionId = ref<number | null>(null);
function openLibrary(id: number | null) {
  if (busy.value || libraryBusy.value || libraryDirty.value || !authorised.value) return;
  libraryCriterionId.value = id;
  libraryKey.value++;
  criteriaMounted.value = true;
  workView.value = "library";
}
const saved = ref<CapabilityFramework | null>(null),
  compared = ref<CapabilityFramework | null>(null),
  selectedId = ref<number | null>(null);
const scaleId = ref<number | null>(null),
  selections = ref<Array<{ criterionId: number; targetRank: number | null }>>([]);
const baseline = ref(""),
  loading = ref(true),
  busy = ref(false),
  creating = ref(false),
  verified = ref(false),
  sourceConflict = ref(false),
  error = ref(""),
  discard = ref(false),
  confirm = ref<"publish" | "retire" | null>(null);
const signature = () =>
  JSON.stringify({ scaleVersionId: scaleId.value, criteria: selections.value });
const dirty = computed(() => editable.value && baseline.value !== signature());
const editable = computed(() => creating.value || saved.value?.state === "draft");
const available = computed(() =>
  criteria.value.filter((c) => !c.archivedAt && c.scaleVersionId === scaleId.value)
);
let knownCriteria = new Set<number>();
watch(available, (rows) => {
  if (!creating.value) return;
  const added = rows.filter((row) => !knownCriteria.has(row.id));
  for (const row of rows) knownCriteria.add(row.id);
  selections.value = [
    ...selections.value,
    ...added.map((row) => ({ criterionId: row.id, targetRank: null })),
  ];
});
function seed(row: CapabilityFramework | null) {
  workView.value = row && row.state !== "draft" ? "review" : "criteria";
  saved.value = row;
  selectedId.value = row?.id ?? null;
  creating.value = !row;
  scaleId.value = row?.snapshot.scaleVersionId ?? null;
  selections.value =
    row?.snapshot.criteria.map((c) => ({ criterionId: c.criterionId, targetRank: c.targetRank })) ??
    [];
  knownCriteria = new Set(available.value.map((criterion) => criterion.id));
  baseline.value = signature();
  verified.value = !!row;
  sourceConflict.value = false;
  compared.value = null;
}
function chooseVersion(id: number) {
  if (dirty.value) return;
  seed(versions.value.find((v) => v.id === id) ?? null);
}
function newDraft() {
  workView.value = "criteria";
  creating.value = true;
  selectedId.value = null;
  saved.value = null;
  baseline.value = "";
  verified.value = false;
}
function changeScale(id: number | null) {
  if (id === scaleId.value) return;
  scaleId.value = id;
  knownCriteria = new Set(available.value.map((criterion) => criterion.id));
  selections.value = available.value.map((criterion) => ({
    criterionId: criterion.id,
    targetRank: null,
  }));
}
function toggle(id: number, on: boolean) {
  if (busy.value || !authorised.value || !available.value.some((c) => c.id === id)) return;
  if (on && selections.value.some((s) => s.criterionId === id)) return;
  selections.value = on
    ? [...selections.value, { criterionId: id, targetRank: null }]
    : selections.value.filter((s) => s.criterionId !== id);
}
function setTarget(id: number, rank: number | null) {
  if (busy.value || !authorised.value) return;
  selections.value = selections.value.map((s) =>
    s.criterionId === id ? { ...s, targetRank: rank } : s
  );
}
async function discovery() {
  const [defs, rows, levels] = await Promise.all([
    capabilityRequest<CapabilityFramework[]>(`/competencies/${props.competencyId}/frameworks`),
    capabilityRequest<CapabilityCriterion[]>(`/disciplines/${props.disciplineId}/criteria`),
    capabilityRequest<CapabilityScale[]>("/scales/published"),
  ]);
  versions.value = defs;
  criteria.value = rows;
  scales.value = levels;
}
async function refreshSources() {
  if (busy.value || !authorised.value) return;
  busy.value = true;
  error.value = "";
  sourceConflict.value = true;
  try {
    const [rows, levels] = await Promise.all([
      capabilityRequest<CapabilityCriterion[]>(`/disciplines/${props.disciplineId}/criteria`),
      capabilityRequest<CapabilityScale[]>("/scales/published"),
    ]);
    criteria.value = rows;
    scales.value = levels;
  } catch (cause) {
    error.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
async function canonical(id: number) {
  const row = await capabilityRequest<CapabilityFramework>(`/frameworks/${id}`);
  seed(row);
  versions.value = [row, ...versions.value.filter((v) => v.id !== row.id)];
  emit("changed");
}
async function save() {
  if (busy.value || libraryBusy.value || libraryDirty.value || !authorised.value) return;
  const scale = scales.value.find((s) => s.id === scaleId.value);
  if (
    !scale ||
    !selections.value.length ||
    selections.value.some(
      (s) =>
        !available.value.some((c) => c.id === s.criterionId) ||
        !scale.levels.some((l) => l.rank === s.targetRank)
    )
  ) {
    error.value =
      "Select active criteria and an explicit target level on the selected published scale for each.";
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    const row = saved.value;
    const value = await capabilityRequest<CapabilityFramework>(
      row ? `/frameworks/${row.id}` : `/competencies/${props.competencyId}/frameworks`,
      row ? "PUT" : "POST",
      {
        scaleVersionId: scaleId.value,
        criteria: selections.value,
        ...(row ? { version: row.version } : {}),
      }
    );
    saved.value = value;
    selectedId.value = value.id;
    creating.value = false;
    baseline.value = signature();
    verified.value = false;
    await canonical(value.id);
  } catch (cause) {
    error.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
async function refreshCompare() {
  if (busy.value || !authorised.value) return;
  busy.value = true;
  error.value = "";
  try {
    await discovery();
    if (saved.value) {
      compared.value = await capabilityRequest<CapabilityFramework>(
        `/frameworks/${saved.value.id}`
      );
      if (!verified.value && !dirty.value) seed(compared.value);
    }
  } catch (cause) {
    error.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
async function review() {
  if (busy.value || libraryBusy.value || libraryDirty.value || !authorised.value) return;
  if (saved.value && !verified.value && !dirty.value && !sourceConflict.value)
    await refreshCompare();
  else if (dirty.value || !saved.value || sourceConflict.value) await save();
  if (saved.value && verified.value && !dirty.value && !sourceConflict.value && !error.value)
    workView.value = "review";
}
async function rebuild() {
  if (!compared.value || compared.value.state !== "draft") return;
  saved.value = compared.value;
  sourceConflict.value = false;
  await save();
}
async function transition() {
  const row = saved.value,
    action = confirm.value;
  if (
    !row ||
    !action ||
    busy.value ||
    !authorised.value ||
    !verified.value ||
    sourceConflict.value ||
    dirty.value
  )
    return;
  busy.value = true;
  error.value = "";
  try {
    saved.value = await capabilityRequest<CapabilityFramework>(
      `/frameworks/${row.id}/${action}`,
      "POST",
      {
        version: row.version,
      }
    );
    verified.value = false;
    confirm.value = null;
    await canonical(row.id);
  } catch (cause) {
    if (cause instanceof CapabilityRequestError && cause.status === 409)
      sourceConflict.value = true;
    error.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
function close() {
  if (busy.value || libraryBusy.value) return;
  if (dirty.value || libraryDirty.value) discard.value = true;
  else emit("close");
}
function beforeUnload(e: BeforeUnloadEvent) {
  if (dirty.value || libraryDirty.value || busy.value || libraryBusy.value) {
    e.preventDefault();
    e.returnValue = "";
  }
}
onBeforeRouteLeave(() => !dirty.value && !libraryDirty.value && !busy.value && !libraryBusy.value);
onMounted(async () => {
  window.addEventListener("beforeunload", beforeUnload);
  try {
    await discovery();
    seed(versions.value.find((v) => v.state === "draft") ?? versions.value[0] ?? null);
  } catch (cause) {
    error.value = capabilityError(cause);
  } finally {
    loading.value = false;
  }
});
onBeforeUnmount(() => window.removeEventListener("beforeunload", beforeUnload));
</script>

<style scoped>
.framework-editor > .v-card-title,
.framework-editor > .v-card-actions {
  flex-shrink: 0;
  flex-wrap: wrap;
  white-space: normal;
}
.framework-editor > .v-card-text {
  min-height: 0;
  overflow: auto;
}
.framework-controls {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
@media (max-width: 599px) {
  .framework-controls {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
