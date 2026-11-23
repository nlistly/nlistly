<template>
  <notice-message v-if="error" type="error">{{ error }}</notice-message>
  <loading-indicator v-if="loading" />
  <v-card v-if="!loading">
    <template #title>Competency expectations</template>
    <v-card-text>
      <section v-if="!readOnly" aria-label="Expectations setup" class="my-4">
        <notice-message v-if="prerequisitesError" type="error">
          {{ prerequisitesError }}
        </notice-message>
        <p v-else-if="publishedScales && !publishedScales.length">
          Publish an organisation proficiency scale in Capability settings before defining
          expectations.
        </p>
        <p v-if="leadDisciplines.length">
          Manage expectations for {{ leadDisciplines.map((d) => d.name).join(", ") }}. Choose a
          qualification below to set or update its expectations.
        </p>
      </section>
      <v-row density="compact">
        <v-col cols="12" md="6">
          <v-text-field
            v-model="search"
            label="Search qualifications"
            density="compact"
            variant="outlined"
            clearable />
        </v-col>
        <v-col cols="12" md="3">
          <v-select
            v-model="disciplineFilter"
            :items="availableDisciplines"
            item-title="name"
            item-value="id"
            label="Discipline"
            clearable
            density="compact"
            variant="outlined" />
        </v-col>
        <v-col cols="12" md="3">
          <v-select
            v-model="competencyFilter"
            :items="availableCompetencies"
            item-title="name"
            item-value="id"
            label="Qualification"
            clearable
            density="compact"
            variant="outlined" />
        </v-col>
      </v-row>
      <p class="text-medium-emphasis text-body-medium">
        Showing {{ visible.length }} of {{ availableCompetencies.length }} qualifications
      </p>
      <v-btn variant="text" @click="clearFilters">Clear filters</v-btn>
    </v-card-text>
    <v-data-table v-model:sort-by="sortBy" :headers="headers" :items="visible" :items-per-page="10">
      <template #item="{ item }">
        <tr>
          <td>{{ item.name }}</td>
          <td>{{ catalogue?.disciplines.find((d) => d.id === item.disciplineId)?.name }}</td>
          <td>
            {{
              item.framework
                ? `Published revision ${item.framework.revision}`
                : "Expectations not configured"
            }}
          </td>
          <td>
            <v-chip
              v-if="!readOnly && versions[item.id]?.some((f) => f.state === 'draft')"
              size="small"
              variant="tonal">
              Draft available
            </v-chip>
            <v-btn
              v-if="mayEdit(item.disciplineId)"
              color="primary"
              class="mr-2"
              @click="manageId = item.id">
              {{ item.framework ? "Edit expectations" : "Set expectations" }}
            </v-btn>
            <v-btn color="secondary" @click.stop="openExpectations(item.id, $event)">
              View expectations
            </v-btn>
          </td>
        </tr>
      </template>
      <template #no-data>
        <div class="pa-6">
          <p>No qualification definitions match your search.</p>
          <v-btn @click="clearFilters">Clear filters</v-btn>
        </div>
      </template>
    </v-data-table>
  </v-card>

  <v-dialog
    :model-value="viewId !== null"
    @update:model-value="!$event && (viewId = null)"
    :activator="viewActivator"
    :open-on-click="false"
    :aria-label="`${selected?.name ?? 'Competency'} expectations`"
    max-width="960"
    scrollable>
    <published-expectations
      v-if="selected"
      :name="selected.name"
      :configured="!!selected.framework"
      :published="published"
      :loading="detailLoading"
      :error="detailError">
      <template #actions>
        <v-spacer />
        <v-btn @click="viewId = null">Close expectations</v-btn>
      </template>
    </published-expectations>
  </v-dialog>

  <details v-if="authoringMounted && !readOnly" v-show="!managing" class="mt-6 py-4 px-5">
    <summary>Reusable criteria library · Your appointed disciplines</summary>
    <criterion-library
      :disciplines="leadDisciplines"
      :current="!!capability?.contextCurrent.value" />
  </details>

  <framework-editor
    v-if="managing && !readOnly"
    :competency-id="managing.id"
    :discipline-id="managing.disciplineId"
    :name="managing.name"
    :discipline-name="
      catalogue?.disciplines.find((d) => d.id === managing?.disciplineId)?.name ?? 'Discipline'
    "
    @close="manageId = null"
    @changed="refreshDefinitions" />
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import type { CapabilityCatalogue, CapabilityFramework, CapabilityScale } from "@nlistly/shared";
import {
  capabilityRequest,
  capabilityError,
  useCapability,
} from "@/composables/capability/useCapability";

import CriterionLibrary from "@/components/capability/CriterionLibrary.vue";
import FrameworkEditor from "@/components/capability/FrameworkEditor.vue";

import PublishedExpectations from "@/components/capability/PublishedExpectations.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
const route = useRoute();
const { readOnly = false } = defineProps<{ readOnly?: boolean }>();
const capability = useCapability();

const disciplineFilter = ref<number | null>(null),
  competencyFilter = ref<number | null>(null);
const sortBy = ref<Array<{ key: string; order: "asc" | "desc" }>>([{ key: "name", order: "asc" }]);
const versions = ref<Record<number, CapabilityFramework[]>>({});
const manageId = ref<number | null>(null);
const viewId = ref<number | null>(null);
const viewActivator = ref<HTMLElement>();
function openExpectations(id: number, event: MouseEvent) {
  viewActivator.value =
    event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
  viewId.value = id;
}
watch(
  () => route.fullPath,
  () => {
    viewId.value = null;
  }
);

const publishedScales = ref<CapabilityScale[] | null>(null),
  prerequisitesError = ref("");
async function refreshPrerequisites() {
  prerequisitesError.value = "";
  try {
    publishedScales.value = await capabilityRequest<CapabilityScale[]>("/scales/published");
  } catch (cause) {
    prerequisitesError.value = capabilityError(cause);
  }
}
const authoringMounted = ref(false);
const managing = computed(() => catalogue.value?.competencies.find((c) => c.id === manageId.value));
async function refreshDefinitions() {
  try {
    catalogue.value = await capabilityRequest<CapabilityCatalogue>("/catalogue");
    await loadVersions();
    await loadSelected();
  } catch (cause) {
    error.value = capabilityError(cause);
  }
}
const leadDisciplines = computed(
  () =>
    catalogue.value?.disciplines.filter(
      (d) => !readOnly && capability?.context.value?.disciplineIds.includes(d.id)
    ) ?? []
);
function mayEdit(disciplineId: number) {
  return (
    !readOnly &&
    !!capability?.contextCurrent.value &&
    !!capability.context.value?.disciplineIds.includes(disciplineId)
  );
}
function clearFilters() {
  search.value = "";
  disciplineFilter.value = null;
  competencyFilter.value = null;
}
async function loadVersions() {
  if (!capability?.contextCurrent.value || !catalogue.value) return;
  try {
    const rows = await Promise.all(
      catalogue.value.competencies
        .filter((c) => mayEdit(c.disciplineId))
        .map(
          async (c) =>
            [
              c.id,
              await capabilityRequest<CapabilityFramework[]>(`/competencies/${c.id}/frameworks`),
            ] as const
        )
    );
    versions.value = Object.fromEntries(rows);
  } catch (cause) {
    error.value = capabilityError(cause);
  }
}
const catalogue = ref<CapabilityCatalogue | null>(null);
const availableDisciplines = computed(() =>
  (catalogue.value?.disciplines ?? []).filter((d) => readOnly || mayEdit(d.id))
);
const availableCompetencies = computed(() =>
  (catalogue.value?.competencies ?? []).filter((c) => readOnly || mayEdit(c.disciplineId))
);
watch([availableDisciplines, availableCompetencies], ([disciplines, competencies]) => {
  if (!disciplines.some((d) => d.id === disciplineFilter.value)) disciplineFilter.value = null;
  if (!competencies.some((c) => c.id === competencyFilter.value)) competencyFilter.value = null;
});
const published = ref<CapabilityFramework | null>(null);
const loading = ref(false);
const error = ref("");
const detailLoading = ref(false);
const detailError = ref("");
const search = ref<string | null>("");
const headers = [
  { title: "Qualification", key: "name" },
  { title: "Discipline", key: "disciplineId" },
  { title: "Expectations", key: "framework" },
  { title: "Actions", key: "actions", sortable: false },
];
const visible = computed(() =>
  availableCompetencies.value.filter(
    (c) =>
      c.name.toLowerCase().includes((search.value ?? "").toLowerCase()) &&
      (disciplineFilter.value === null || c.disciplineId === disciplineFilter.value) &&
      (competencyFilter.value === null || c.id === competencyFilter.value)
  )
);
const selected = computed(() => catalogue.value?.competencies.find((c) => c.id === viewId.value));
let generation = 0;
async function loadSelected() {
  const request = ++generation;
  const definition = selected.value?.framework;
  published.value = null;
  detailError.value = "";
  detailLoading.value = false;
  if (!definition) return;
  detailLoading.value = true;
  try {
    const result = await capabilityRequest<CapabilityFramework>(`/frameworks/${definition.id}`);
    if (request === generation && result.state === "published") published.value = result;
  } catch (cause) {
    if (request === generation) detailError.value = capabilityError(cause);
  } finally {
    if (request === generation) detailLoading.value = false;
  }
}
async function load() {
  loading.value = true;
  error.value = "";
  try {
    catalogue.value = await capabilityRequest<CapabilityCatalogue>("/catalogue");
    if (!readOnly) await refreshPrerequisites();
    await loadVersions();
  } catch (cause) {
    error.value = capabilityError(cause);
  } finally {
    loading.value = false;
  }
}
watch(selected, loadSelected);
watch(
  leadDisciplines,
  (rows) => {
    if (rows.length) authoringMounted.value = true;
  },
  { immediate: true }
);
watch(() => capability?.contextCurrent.value, loadVersions);
watch(
  () => readOnly,
  () => {
    manageId.value = null;
    versions.value = {};
    publishedScales.value = null;
    void load();
  }
);
onMounted(load);
</script>
