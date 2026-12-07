<template>
  <PageHeader
    title="Grad Programme Settings"
    subtitle="Manage department templates for new graduate programme assignments." />
  <notice-message v-if="error && !editorOpen" type="error">{{ error }}</notice-message>
  <loading-indicator v-if="loading && !data" />

  <v-card v-if="canConfigure" title="Programme templates">
    <template #append>
      <v-btn color="primary" :disabled="disabled || editorOpen" @click="openEditor(null)">
        Create template
      </v-btn>
    </template>
    <v-card-text v-if="!data?.templates.length">
      No programme templates have been created.
    </v-card-text>
    <v-list v-else lines="two">
      <v-list-item
        v-for="row in data?.templates"
        :key="row.id"
        :title="row.name"
        :subtitle="templateStatus(row)">
        <template #append>
          <v-btn
            variant="text"
            :aria-label="`${row.orgUnitId === null ? 'View' : 'Edit'} ${row.name}`"
            :disabled="disabled || editorOpen"
            @click="openEditor(row)">
            {{ row.orgUnitId === null ? "View" : "Edit" }}
          </v-btn>
        </template>
      </v-list-item>
    </v-list>
  </v-card>

  <v-dialog
    :model-value="editorOpen"
    :persistent="busy"
    max-width="800"
    @update:model-value="closeEditor">
    <v-card v-if="editorOpen && data && canConfigure">
      <v-card-title>
        {{
          legacyTemplate
            ? "Historical template"
            : editTemplate
              ? "Edit template"
              : "Create template"
        }}
      </v-card-title>
      <v-card-text>
        <notice-message v-if="error" type="error">{{ error }}</notice-message>
        <v-form @submit.prevent="submit">
          <v-select
            v-model="template.orgUnitId"
            :items="data.departments"
            item-title="name"
            item-value="id"
            label="Programme department"
            :disabled="disabled || editTemplate !== null" />
          <v-text-field
            v-model="template.name"
            label="Programme name"
            maxlength="150"
            :disabled="disabled || legacyTemplate"
            required />
          <v-checkbox
            v-model="template.enabled"
            label="Available for new assignments"
            :disabled="disabled || legacyTemplate" />
          <v-checkbox
            v-if="replacement"
            :key="replacementKey ?? undefined"
            :model-value="acknowledgedReplacement === replacementKey"
            :label="`I confirm replacing ${replacement.name} as the active template for ${departmentName(replacement.orgUnitId!)}.`"
            :disabled="disabled"
            @update:model-value="acknowledgedReplacement = $event ? replacementKey : null" />
          <div
            v-for="(step, index) in template.steps"
            :key="index"
            class="d-flex flex-wrap align-start ga-2">
            <v-text-field
              v-model="step.title"
              :label="`Rotation ${index + 1} title`"
              maxlength="150"
              required
              :disabled="disabled || legacyTemplate" />
            <v-text-field
              v-model.number="step.months"
              label="Default months"
              type="number"
              min="1"
              max="36"
              step="1"
              required
              :disabled="disabled || legacyTemplate" />
            <v-btn
              icon="mdi-arrow-up"
              variant="text"
              size="small"
              :aria-label="`Move rotation ${index + 1} up`"
              :disabled="disabled || legacyTemplate || index === 0"
              @click="moveStep(index)" />
            <v-btn
              icon="mdi-close"
              variant="text"
              size="small"
              :aria-label="`Remove rotation ${index + 1}`"
              :disabled="disabled || legacyTemplate || template.steps.length < 2"
              @click="template.steps.splice(index, 1)" />
          </div>
          <v-btn
            variant="text"
            :disabled="disabled || legacyTemplate || template.steps.length >= 12"
            @click="template.steps.push({ title: '', months: 6 })">
            Add rotation
          </v-btn>
          <div class="d-flex flex-wrap ga-2 mt-4">
            <v-btn
              v-if="!legacyTemplate"
              type="submit"
              color="primary"
              :loading="busy"
              :disabled="disabled || !command">
              Save template
            </v-btn>
            <v-btn variant="text" :disabled="busy" @click="closeEditor(false)">
              {{ legacyTemplate ? "Close" : "Cancel" }}
            </v-btn>
          </div>
        </v-form>
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import type { GraduateCommand, GraduateTemplate, GraduateTemplateInput } from "@nlistly/shared";
import { useGraduateSurface } from "@/composables/graduates/useGraduateSurface";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import PageHeader from "@/components/common/PageHeader.vue";

const editorOpen = ref(false);
const editTemplate = shallowRef<GraduateTemplate | null>(null);
const blankTemplate = (): Omit<GraduateTemplateInput, "orgUnitId"> & {
  orgUnitId: number | null;
} => ({
  orgUnitId: null,
  name: "",
  enabled: true,
  steps: [{ title: "", months: 6 }],
});
const template = ref(blankTemplate());
const acknowledgedReplacement = ref<string | null>(null);
function reset() {
  editorOpen.value = false;
  editTemplate.value = null;
  template.value = blankTemplate();
  acknowledgedReplacement.value = null;
}
const { data, loading, busy, error, save } = useGraduateSurface(reset, "manage:settings");
const canConfigure = computed(() => data.value?.canConfigureTemplates === true);
const disabled = computed(() => busy.value || loading.value);
const legacyTemplate = computed(() => editTemplate.value?.orgUnitId === null);
const activeTemplates = computed(
  () => data.value?.templates.filter((row) => row.enabled && row.orgUnitId !== null) ?? []
);
const seenActive = computed(() =>
  activeTemplates.value.find((row) => row.orgUnitId === template.value.orgUnitId)
);
const replacement = computed(() =>
  template.value.enabled && seenActive.value?.id !== editTemplate.value?.id
    ? seenActive.value
    : undefined
);
const replacementKey = computed(() =>
  replacement.value
    ? `${replacement.value.orgUnitId}/${replacement.value.id}/${replacement.value.revision}`
    : null
);
watch(
  replacementKey,
  () => {
    acknowledgedReplacement.value = null;
  },
  { flush: "sync" }
);
function departmentName(id: number) {
  return data.value?.departments.find((row) => row.id === id)?.name ?? `Department #${id}`;
}
function templateStatus(row: GraduateTemplate) {
  if (row.orgUnitId === null) return "Historical (unscoped)";
  return `${departmentName(row.orgUnitId)} · ${row.enabled ? "Active" : "Disabled"}`;
}
function openEditor(row: GraduateTemplate | null) {
  if (!canConfigure.value || disabled.value || editorOpen.value) return;
  error.value = "";
  editTemplate.value = row;
  template.value = row
    ? {
        orgUnitId: row.orgUnitId,
        name: row.name,
        enabled: row.enabled,
        steps: row.steps.map((step) => ({ ...step })),
      }
    : blankTemplate();
  editorOpen.value = true;
}
function closeEditor(open: boolean) {
  if (!open && !busy.value) {
    error.value = "";
    reset();
  }
}
function moveStep(index: number) {
  if (index > 0) {
    const [step] = template.value.steps.splice(index, 1);
    if (step) template.value.steps.splice(index - 1, 0, step);
  }
}
const command = computed<GraduateCommand | undefined>(() => {
  if (!editorOpen.value) return undefined;
  const draft = template.value;
  const row = editTemplate.value;
  const active = seenActive.value;
  if (
    canConfigure.value &&
    !legacyTemplate.value &&
    draft.orgUnitId !== null &&
    (!replacement.value || acknowledgedReplacement.value === replacementKey.value) &&
    draft.name.trim() &&
    draft.steps.every(
      (step) =>
        step.title.trim() && Number.isInteger(step.months) && step.months >= 1 && step.months <= 36
    )
  )
    return {
      kind: "template",
      template: { ...draft, orgUnitId: draft.orgUnitId },
      ...(draft.enabled && !row?.enabled
        ? { expectedActive: active ? { id: active.id, revision: active.revision } : null }
        : {}),
      ...(row ? { id: row.id, revision: row.revision } : {}),
    };
  return undefined;
});
function submit() {
  if (command.value) void save(command.value, reset);
}
</script>
