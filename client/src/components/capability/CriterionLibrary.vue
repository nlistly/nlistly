<template>
  <v-card v-if="!embedded || !open" class="mt-6">
    <template #title>Reusable discipline criteria</template>
    <template #append>
      <v-btn :disabled="!current || !disciplineId" @click="edit(null)">Add criterion</v-btn>
    </template>
    <v-card-text>
      <notice-message v-if="error" type="error">
        {{ error }}
      </notice-message>
      <v-select
        v-model="disciplineId"
        :items="disciplines"
        item-title="name"
        item-value="id"
        label="Authoring discipline"
        density="compact"
        variant="outlined" />
      <p>
        Stable codes identify reusable definitions. Editing anchors creates a new definition
        revision; published snapshots remain unchanged.
      </p>
    </v-card-text>
    <v-data-table :headers="headers" :items="criteriaRows" :items-per-page="10">
      <template #item="{ item }">
        <tr>
          <td>{{ item.code }}</td>
          <td>{{ criterionLabel(item) }}</td>
          <td>
            <template v-if="item.scaleRevision !== null">
              Revision {{ item.scaleRevision }}
            </template>
            <template v-else>Scale #{{ item.scaleVersionId }} unavailable</template>
          </td>
          <td>Definition {{ item.revision }} · {{ item.archivedAt ? "Archived" : "Active" }}</td>
          <td>
            <v-btn
              :disabled="
                !current ||
                !disciplines.some((d) => d.id === item.disciplineId) ||
                !!item.archivedAt
              "
              @click="edit(item)">
              Edit criterion
            </v-btn>
          </td>
        </tr>
      </template>
      <template #no-data>
        <p class="pa-6">No reusable criteria configured for this discipline.</p>
      </template>
    </v-data-table>
  </v-card>

  <criterion-editor-surface v-if="open" :embedded="embedded">
    <v-card>
      <v-card-title>{{ editing ? "Edit criterion" : "Add criterion" }}</v-card-title>
      <v-card-text>
        <p v-if="embedded" class="mb-4">
          This edits a shared reusable definition, not its inclusion in this competency. Published
          expectations and existing reviews keep their saved definitions.
        </p>
        <notice-message v-if="formError" type="error">{{ formError }}</notice-message>
        <v-form
          data-test="criterion-form"
          :class="{ 'criterion-editor-form': embedded }"
          @submit.prevent="save">
          <v-text-field
            v-model="form.code"
            label="Stable code"
            :disabled="!!editing || busy || !canWrite"
            maxlength="50" />
          <v-text-field
            v-model="form.name"
            label="Criterion name"
            :disabled="busy || !canWrite"
            maxlength="200" />
          <v-textarea
            v-model="form.description"
            label="Criterion description"
            :disabled="busy || !canWrite"
            maxlength="4000" />
          <v-select
            :model-value="form.scaleVersionId"
            :items="scaleChoices"
            item-title="title"
            item-value="id"
            label="Published proficiency scale"
            :disabled="busy || !canWrite"
            @update:model-value="selectScale" />
          <v-textarea
            v-for="anchor in form.anchors"
            :key="anchor.rank"
            v-model="anchor.text"
            :label="`Anchor · ${selectedScale?.levels.find((l) => l.rank === anchor.rank)?.label ?? 'Unavailable level'}`"
            maxlength="4000"
            :disabled="busy || !canWrite" />
          <p v-if="!scales.length">
            An administrator must publish a proficiency scale before criteria can be saved.
          </p>
          <v-btn type="submit" color="secondary" :disabled="busy || !canWrite">
            Save criterion
          </v-btn>
          <v-btn
            v-if="editing"
            type="button"
            :disabled="busy || !canWrite"
            @click="compareCriterion">
            Compare latest criterion
          </v-btn>
          <section v-if="compared">
            <h3>
              Latest stored definition · {{ criterionLabel(compared) }} · Version
              {{ compared.version }}
            </h3>
            <p>{{ compared.description }}</p>
            <p v-for="anchor in compared.anchors" :key="anchor.rank">
              {{
                scales
                  .find((scale) => scale.id === compared?.scaleVersionId)
                  ?.levels.find((level) => level.rank === anchor.rank)?.label ?? "Unavailable level"
              }}
              · {{ anchor.text }}
            </p>
            <v-btn
              type="button"
              :disabled="busy || !canWrite || !!compared.archivedAt"
              @click="
                editing = compared;
                compared = null;
              ">
              Keep criterion edits with refreshed version
            </v-btn>
          </section>
          <v-btn :disabled="busy" @click="closeForm">
            {{ embedded ? "Back to library" : "Close" }}
          </v-btn>
          <v-btn
            v-if="editing"
            color="error"
            :disabled="busy || !canWrite"
            @click="archiveOpen = true">
            Archive criterion
          </v-btn>
        </v-form>
      </v-card-text>
    </v-card>
  </criterion-editor-surface>

  <confirm-dialog
    v-model="discardOpen"
    title="Discard unsaved reusable criterion changes?"
    confirm-label="Discard criterion changes"
    @confirm="discardEdits" />

  <confirm-dialog
    v-model="archiveOpen"
    title="Archive reusable criterion?"
    message="Future frameworks cannot select this criterion. Published snapshots and review history are retained."
    confirm-label="Archive criterion"
    confirm-color="error"
    :loading="busy"
    :error="formError"
    @confirm="archive" />
</template>

<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from "vue";
import { onBeforeRouteLeave } from "vue-router";
import CriterionEditorSurface from "./CriterionEditorSurface.vue";
import type { CapabilityCriterion, CapabilityScale } from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";
import { capabilityRequest, capabilityError } from "@/composables/capability/useCapability";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
const props = defineProps<{
  disciplines: Array<{ id: number; name: string }>;
  current: boolean;
  scaleVersionId?: number | null;
  embedded?: boolean;
  initialCriterionId?: number | null;
}>();
const emit = defineEmits<{
  changed: [];
  "dirty-change": [value: boolean];
  "busy-change": [value: boolean];
}>();
const disciplineId = ref<number | null>(props.disciplines[0]?.id ?? null);
const criteria = ref<CapabilityCriterion[]>([]),
  scales = ref<CapabilityScale[]>([]);
const error = ref(""),
  formError = ref(""),
  open = ref(false),
  busy = ref(false),
  archiveOpen = ref(false);
const editing = ref<CapabilityCriterion | null>(null);
const compared = ref<CapabilityCriterion | null>(null),
  formDisciplineId = ref<number | null>(null);
const canWrite = computed(
  () =>
    props.current &&
    props.disciplines.some((d) => d.id === (editing.value?.disciplineId ?? formDisciplineId.value))
);
async function compareCriterion() {
  const row = editing.value;
  if (!row || busy.value || !canWrite.value) return;
  busy.value = true;
  formError.value = "";
  try {
    const latest = await capabilityRequest<CapabilityCriterion[]>(
      `/disciplines/${row.disciplineId}/criteria`
    );
    compared.value = latest.find((c) => c.id === row.id) ?? null;
    if (!compared.value) formError.value = "Criterion no longer available.";
  } catch (cause) {
    formError.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
const blank = () => ({
  code: "",
  name: "",
  description: "",
  scaleVersionId: null as number | null,
  anchors: [] as Array<{ rank: number; text: string }>,
});
const form = ref(blank());
const formSeed = ref("");
const discardOpen = ref(false);
const formDirty = computed(() => open.value && JSON.stringify(form.value) !== formSeed.value);
watch(formDirty, (value) => emit("dirty-change", value), { flush: "sync", immediate: true });
watch(busy, (value) => emit("busy-change", value), { flush: "sync", immediate: true });
function closeForm() {
  if (busy.value) return;
  if (formDirty.value) discardOpen.value = true;
  else open.value = false;
}
function discardEdits() {
  discardOpen.value = false;
  open.value = false;
}
let openedInitial = false;
watch([() => props.initialCriterionId, criteria], ([id, rows]) => {
  const row = rows.find((c) => c.id === id && !c.archivedAt);
  if (row && props.current && !openedInitial) {
    openedInitial = true;
    edit(row);
  }
});
function beforeUnload(event: BeforeUnloadEvent) {
  if (formDirty.value || busy.value) {
    event.preventDefault();
    event.returnValue = "";
  }
}
onBeforeRouteLeave(() => !formDirty.value && !busy.value);
onMounted(() => window.addEventListener("beforeunload", beforeUnload));
onBeforeUnmount(() => window.removeEventListener("beforeunload", beforeUnload));
const selectedScale = computed(() => scales.value.find((s) => s.id === form.value.scaleVersionId));
const scaleChoices = computed(() =>
  scales.value.map((s) => ({ id: s.id, title: `Published scale revision ${s.revision}` }))
);
const headers = [
  { title: "Code", key: "code" },
  { title: "Criterion", key: "name" },
  { title: "Proficiency scale", key: "scaleRevision" },
  { title: "State", key: "revision" },
  { title: "Actions", key: "actions", sortable: false },
];
const criteriaRows = computed(() =>
  criteria.value.map((criterion) => ({
    ...criterion,
    scaleRevision:
      scales.value.find((scale) => scale.id === criterion.scaleVersionId)?.revision ?? null,
  }))
);
let generation = 0;
async function load() {
  const request = ++generation;
  if (
    !props.current ||
    !disciplineId.value ||
    !props.disciplines.some((d) => d.id === disciplineId.value)
  )
    return;
  error.value = "";
  try {
    const [rows, versions] = await Promise.all([
      capabilityRequest<CapabilityCriterion[]>(`/disciplines/${disciplineId.value}/criteria`),
      capabilityRequest<CapabilityScale[]>("/scales/published"),
    ]);
    if (request === generation) {
      criteria.value = rows;
      scales.value = versions;
    }
  } catch (cause) {
    if (request === generation) error.value = capabilityError(cause);
  }
}
function selectScale(id: number | null) {
  form.value.scaleVersionId = id;
  form.value.anchors =
    scales.value
      .find((s) => s.id === id)
      ?.levels.map((l) => ({
        rank: l.rank,
        text: form.value.anchors.find((a) => a.rank === l.rank)?.text ?? "",
      })) ?? [];
}
function edit(row: CapabilityCriterion | null) {
  editing.value = row;
  compared.value = null;
  formDisciplineId.value = row?.disciplineId ?? disciplineId.value;
  form.value = row
    ? {
        code: row.code,
        name: row.name,
        description: row.description,
        scaleVersionId: row.scaleVersionId,
        anchors: row.anchors.map((a) => ({ ...a })),
      }
    : blank();
  if (!row && props.scaleVersionId && scales.value.some((s) => s.id === props.scaleVersionId))
    selectScale(props.scaleVersionId);
  formError.value = "";
  formSeed.value = JSON.stringify(form.value);
  open.value = true;
}
async function save() {
  if (busy.value || !canWrite.value) return;
  if (
    !/^[A-Za-z0-9_-]{1,50}$/.test(form.value.code) ||
    !form.value.name.trim() ||
    !selectedScale.value ||
    form.value.anchors.some((a) => !a.text.trim()) ||
    form.value.anchors.length !== selectedScale.value.levels.length
  ) {
    formError.value =
      "Provide a stable code, name, published scale and a complete anchor for every level.";
    return;
  }
  busy.value = true;
  formError.value = "";
  try {
    const row = editing.value;
    const saved = await capabilityRequest<CapabilityCriterion>(
      row ? `/criteria/${row.id}` : `/disciplines/${formDisciplineId.value}/criteria`,
      row ? "PUT" : "POST",
      { ...form.value, ...(row ? { version: row.version } : {}) }
    );
    editing.value = saved;
    criteria.value = [...criteria.value.filter((c) => c.id !== saved.id), saved];
    open.value = false;
    emit("changed");
  } catch (cause) {
    formError.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
async function archive() {
  const row = editing.value;
  if (!row || busy.value || !canWrite.value) return;
  busy.value = true;
  formError.value = "";
  try {
    const saved = await capabilityRequest<CapabilityCriterion>(
      `/criteria/${row.id}/archive`,
      "POST",
      { version: row.version }
    );
    criteria.value = criteria.value.map((c) => (c.id === saved.id ? saved : c));
    archiveOpen.value = false;
    open.value = false;
    emit("changed");
  } catch (cause) {
    formError.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
watch(
  [disciplineId, () => props.current, () => props.disciplines],
  () => {
    if (!props.disciplines.some((d) => d.id === disciplineId.value))
      disciplineId.value = props.disciplines[0]?.id ?? null;
    void load();
  },
  { immediate: true }
);
</script>

<style scoped>
.criterion-editor-form {
  display: grid;
  align-items: start;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  max-width: 1200px;
}
.criterion-editor-form > .v-btn {
  justify-self: start;
}
.criterion-editor-form > p,
.criterion-editor-form > section {
  grid-column: 1 / -1;
}
@media (max-width: 767px) {
  .criterion-editor-form {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
