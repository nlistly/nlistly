<template>
  <notice-message v-if="!allowed" type="info">
    Settings administration and current appointment context are required for capability
    configuration.
  </notice-message>
  <section v-else aria-label="Capability configuration" class="mt-6">
    <v-card>
      <template #title>Capability administration · Appointments</template>
      <v-card-text>
        <notice-message v-if="error" type="error">{{ error }}</notice-message>
        <section data-test="discipline-lead-summary" class="my-4">
          <h3>Discipline Leads</h3>
          <notice-message v-if="leadError" type="error">{{ leadError }}</notice-message>
          <p v-else-if="leadSummary === null" role="status">Loading discipline leads…</p>
          <ul v-else-if="leadSummary.length" class="pl-5 mb-2">
            <li v-for="discipline in leadSummary" :key="discipline.disciplineId">
              {{ discipline.name }} - {{ discipline.leadName ?? "No current lead" }}
            </li>
          </ul>
          <p v-else>No disciplines configured.</p>
        </section>
        <section data-test="mobility-coordinator-summary" class="my-4">
          <h3>Mobility Coordinators</h3>
          <notice-message v-if="mobilityError" type="error">{{ mobilityError }}</notice-message>
          <p v-else-if="mobilitySummary === null" role="status">Loading Mobility appointments…</p>
          <ul v-else-if="mobilitySummary.length" class="pl-5 mb-2">
            <li v-for="person in mobilitySummary" :key="person.employeeId">
              {{ person.name }} - {{ person.appEnabled ? "Active" : "App access unavailable" }} ·
              {{ person.departmentIds.length }}
              {{ person.departmentIds.length === 1 ? "department" : "departments" }}
            </li>
          </ul>
          <p v-else>No Mobility Coordinators assigned.</p>
          <router-link to="/admin/roles">
            Manage appointments in Roles &amp; permissions
          </router-link>
        </section>
      </v-card-text>
    </v-card>
    <v-card class="mt-6">
      <template #title>Organisation proficiency scale</template>
      <template #append>
        <v-btn :disabled="!!busy" @click="editScale(null)">New proficiency scale</v-btn>
      </template>
      <v-data-table :headers="scaleHeaders" :items="scales" :items-per-page="10">
        <template #item="{ item }">
          <tr>
            <td>Revision {{ item.revision }}</td>
            <td>
              <capability-status :state="item.state" />
            </td>
            <td>{{ item.levels.map((l) => l.label).join("; ") }}</td>
            <td>
              <v-btn @click="editScale(item)">
                {{ item.state === "draft" ? "Edit scale" : "View scale" }}
              </v-btn>
            </td>
          </tr>
        </template>
        <template #no-data>
          <p class="pa-6">No proficiency scale configured.</p>
        </template>
      </v-data-table>
    </v-card>

    <v-dialog v-model="scaleOpen" max-width="800" persistent class="capability-dialog">
      <v-card>
        <v-card-title>
          Proficiency scale ({{ scaleEditing ? `revision ${scaleEditing.revision}` : "draft" }})
        </v-card-title>
        <v-card-text>
          <notice-message v-if="scaleError" type="error">{{ scaleError }}</notice-message>
          <p v-if="scaleEditing && scaleEditing.state !== 'draft'">
            Published content is immutable.
          </p>
          <v-text-field
            v-for="(level, index) in labels"
            :key="index"
            v-model="labels[index]"
            :label="`Level ${index + 1} label`"
            maxlength="200"
            :disabled="
              !!busy || scaleEditing?.state === 'published' || scaleEditing?.state === 'retired'
            " />
          <template v-if="!scaleEditing || scaleEditing.state === 'draft'">
            <v-btn class="mr-2" color="secondary" :disabled="!!busy" @click="labels.push('')">
              Add level
            </v-btn>
            <v-btn
              class="mr-2"
              color="error"
              :disabled="!!busy || labels.length <= 2"
              @click="labels.pop()">
              Remove last level
            </v-btn>
            <v-btn class="mr-2" :disabled="!!busy" color="primary" @click="saveScale">
              Save scale draft
            </v-btn>
            <v-spacer />
            <v-btn
              v-if="scaleEditing"
              class="mr-2 mt-2"
              :disabled="!!busy || scaleDirty"
              @click="publishOpen = true">
              Publish scale revision {{ scaleEditing.revision }}
            </v-btn>
          </template>
          <v-btn v-if="scaleEditing" class="mr-2 mt-2" :disabled="!!busy" @click="compareScale">
            Compare latest scale
          </v-btn>
          <section v-if="scaleCompared">
            <h3>Latest scale version {{ scaleCompared.version }} · {{ scaleCompared.state }}</h3>
            <p v-for="level in scaleCompared.levels" :key="level.rank">
              {{ level.label }}
            </p>
            <v-btn
              :disabled="!!busy || scaleCompared.state !== 'draft'"
              @click="
                scaleEditing = scaleCompared;
                scaleCompared = null;
              ">
              Keep labels using refreshed version
            </v-btn>
          </section>
          <v-btn class="mt-2" :disabled="!!busy" @click="scaleOpen = false">Close scale</v-btn>
        </v-card-text>
      </v-card>
    </v-dialog>

    <confirm-dialog
      v-model="publishOpen"
      :title="`Publish immutable scale revision ${scaleEditing?.revision}?`"
      message="Freeze the saved labels. Existing criteria and reviews retain their selected scale versions."
      confirm-label="Confirm scale publication"
      :error="scaleError"
      :loading="!!busy"
      @confirm="publishScale" />
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type {
  CapabilityAppointments,
  DisciplineLeadOption,
  CapabilityScale,
} from "@nlistly/shared";
import {
  capabilityError,
  capabilityRequest,
  useCapability,
} from "@/composables/capability/useCapability";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import CapabilityStatus from "./CapabilityStatus.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
const emit = defineEmits<{ changed: [] }>();
const capability = useCapability();
const allowed = computed(
  () => !!capability?.contextCurrent.value && capability.context.value?.canManageSettings === true
);
const leadSummary = ref<DisciplineLeadOption[] | null>(null);
const leadError = ref("");
const scales = ref<CapabilityScale[]>([]);
const mobilitySummary = ref<CapabilityAppointments["mobilityCoordinators"] | null>(null);
const busy = ref(""),
  error = ref(""),
  mobilityError = ref("");
const scaleOpen = ref(false),
  scaleEditing = ref<CapabilityScale | null>(null),
  labels = ref<string[]>(["", ""]),
  scaleError = ref(""),
  publishOpen = ref(false),
  scaleSeed = ref("");
const scaleDirty = computed(() => JSON.stringify(labels.value) !== scaleSeed.value);
const scaleCompared = ref<CapabilityScale | null>(null);
async function compareScale() {
  if (!scaleEditing.value || busy.value || !allowed.value) return;
  busy.value = "scale";
  scaleError.value = "";
  try {
    const rows = await capabilityRequest<CapabilityScale[]>("/scales");
    scaleCompared.value = rows.find((s) => s.id === scaleEditing.value?.id) ?? null;
    if (!scaleCompared.value) scaleError.value = "Scale no longer available.";
  } catch (cause) {
    scaleError.value = capabilityError(cause);
  } finally {
    busy.value = "";
  }
}
const scaleHeaders = [
  { title: "Revision", key: "revision" },
  { title: "State", key: "state" },
  { title: "Levels", key: "levels" },
  { title: "Actions", key: "actions", sortable: false },
];

async function loadScales(current: () => boolean) {
  error.value = "";
  try {
    const versions = await capabilityRequest<CapabilityScale[]>("/scales");
    if (current()) scales.value = versions;
  } catch (cause) {
    if (current()) error.value = capabilityError(cause);
  }
}
async function loadMobilitySummary(current: () => boolean) {
  mobilitySummary.value = null;
  mobilityError.value = "";
  try {
    const data = await capabilityRequest<CapabilityAppointments>("/appointments");
    if (
      !Array.isArray(data?.mobilityCoordinators) ||
      data.mobilityCoordinators.some(
        (row) =>
          !row ||
          !Number.isSafeInteger(row.employeeId) ||
          row.employeeId <= 0 ||
          typeof row.name !== "string" ||
          typeof row.appEnabled !== "boolean" ||
          !Array.isArray(row.departmentIds) ||
          !row.departmentIds.length ||
          row.departmentIds.some((id) => !Number.isSafeInteger(id) || id <= 0) ||
          new Set(row.departmentIds).size !== row.departmentIds.length
      )
    )
      throw new Error("Unable to load current Mobility appointments.");
    if (current()) mobilitySummary.value = data.mobilityCoordinators;
  } catch (cause) {
    if (current()) mobilityError.value = capabilityError(cause);
  }
}
function editScale(row: CapabilityScale | null) {
  scaleCompared.value = null;
  scaleEditing.value = row;
  labels.value = row ? row.levels.map((l) => l.label) : ["", ""];
  scaleSeed.value = JSON.stringify(labels.value);
  scaleError.value = "";
  scaleOpen.value = true;
}
async function readScales() {
  scales.value = await capabilityRequest<CapabilityScale[]>("/scales");
  const canonical = scales.value.find((s) => s.id === scaleEditing.value?.id);
  if (!canonical)
    throw new Error("Saved scale could not be read back. Refresh configuration before continuing.");
  scaleEditing.value = canonical;
}
async function saveScale() {
  if (busy.value || !allowed.value) return;
  const clean = labels.value.map((l) => l.trim());
  if (
    clean.length < 2 ||
    clean.some((l) => !l || l.length > 200) ||
    new Set(clean.map((l) => l.toLowerCase())).size !== clean.length
  ) {
    scaleError.value = "Provide at least two distinct nonblank level labels.";
    return;
  }
  busy.value = "scale";
  scaleError.value = "";
  try {
    const row = scaleEditing.value;
    scaleEditing.value = await capabilityRequest<CapabilityScale>(
      row ? `/scales/${row.id}` : "/scales",
      row ? "PUT" : "POST",
      {
        levels: clean.map((label, i) => ({ rank: i + 1, label })),
        ...(row ? { version: row.version } : {}),
      }
    );
    labels.value = clean;
    scaleSeed.value = JSON.stringify(clean);
    await readScales();
  } catch (cause) {
    scaleError.value = capabilityError(cause);
  } finally {
    busy.value = "";
  }
}
async function publishScale() {
  const row = scaleEditing.value;
  if (!row || row.state !== "draft" || busy.value || !allowed.value || scaleDirty.value) return;
  busy.value = "scale";
  scaleError.value = "";
  try {
    scaleEditing.value = await capabilityRequest<CapabilityScale>(
      `/scales/${row.id}/publish`,
      "POST",
      { version: row.version }
    );
    publishOpen.value = false;
    emit("changed");
    await readScales();
  } catch (cause) {
    scaleError.value = capabilityError(cause);
  } finally {
    busy.value = "";
  }
}
watch(
  allowed,
  (value, _previous, onCleanup) => {
    if (!value) return;
    let current = true;
    onCleanup(() => {
      current = false;
    });
    void loadScales(() => current);
    void loadMobilitySummary(() => current);
    leadSummary.value = null;
    leadError.value = "";
    void (async () => {
      try {
        const response = await fetch("/api/employees/discipline-lead-options");
        if (!response.ok) throw new Error("Unable to load current discipline leads.");
        const rows = (await response.json()) as DisciplineLeadOption[];
        if (!Array.isArray(rows)) throw new Error("Unable to load current discipline leads.");
        if (current) leadSummary.value = rows;
      } catch (cause) {
        if (current) leadError.value = capabilityError(cause);
      }
    })();
  },
  { immediate: true }
);
</script>
