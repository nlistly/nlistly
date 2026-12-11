<template>
  <notice-message v-if="error" type="error">{{ error }}</notice-message>
  <loading-indicator v-if="loading" />
  <v-card v-else>
    <template #title>Explore role pathways</template>
    <v-card-text>
      <p class="mb-4 text-body-medium text-medium-emphasis">
        This is the existing job-role catalogue, not a vacancy list.
      </p>
      <div class="role-filters ga-4">
        <v-text-field
          v-model="search"
          label="Search role pathways"
          density="compact"
          variant="outlined"
          clearable />
        <v-select
          v-model="discipline"
          label="Discipline"
          :items="disciplines"
          item-title="name"
          item-value="id"
          density="compact"
          variant="outlined" />
        <v-select
          v-model="qualification"
          label="Exact required qualification"
          :items="qualifications"
          item-title="name"
          item-value="id"
          density="compact"
          variant="outlined" />
        <v-select
          v-model="readiness"
          label="Own exact recognition"
          :items="readinessOptions"
          item-title="name"
          item-value="id"
          density="compact"
          variant="outlined" />
      </div>
      <div class="d-flex align-center justify-space-between flex-wrap gr-3 gc-5 mb-0">
        <p class="text-body-medium text-medium-emphasis">
          Showing {{ visible.length }} of {{ roles.length }} role pathways
        </p>
        <v-btn size="small" variant="text" @click="clearFilters">Clear filters</v-btn>
      </div>
    </v-card-text>
    <v-data-table v-model:sort-by="sortBy" :headers="headers" :items="visible" :items-per-page="10">
      <template #item="{ item }">
        <tr>
          <td>
            <strong>{{ item.name }}</strong>
            <p v-if="item.title !== item.name" class="text-body-medium text-medium-emphasis">
              {{ item.title }}
            </p>
          </td>
          <td>{{ item.requiredQualification.disciplineName }}</td>
          <td>{{ item.requiredQualification.name }}</td>
          <td>
            <v-chip
              variant="tonal"
              size="small"
              :color="item.readiness.state === 'recognised' ? 'success' : 'warning'">
              {{ item.readiness.state === "recognised" ? "Recognised" : "Not recorded" }}
            </v-chip>
          </td>
          <td>
            <v-btn variant="text" size="small" @click="preview = item">View pathway</v-btn>
            <v-btn
              :disabled="busy"
              v-if="current && ownLoaded && !hasActive(item.id)"
              variant="tonal"
              color="primary"
              size="small"
              @click="openInterest(item)">
              Express interest
            </v-btn>
            <p v-if="hasActive(item.id)" class="text-body-medium text-medium-emphasis">
              Interest already recorded.
            </p>
          </td>
        </tr>
      </template>
      <template #no-data>
        <div class="py-6 px-3 text-center text-medium-emphasis">
          <p>No role pathways match your search.</p>
          <v-btn variant="text" @click="clearFilters">Clear filters</v-btn>
        </div>
      </template>
    </v-data-table>
  </v-card>
  <v-card class="mt-6">
    <template #title>My interests</template>
    <v-card-text>
      <p>
        Shared privately with you and the mobility coordinators appointed for your current
        department.
      </p>
      <p v-if="!own.length && ownLoaded">No interests recorded.</p>
      <article v-for="item in own" :key="item.id" class="interest-history py-4 px-0">
        <div class="d-flex align-center justify-space-between flex-wrap gr-3 gc-5 mb-2">
          <h3>{{ item.role.name }}</h3>
          <capability-status :state="item.state" />
        </div>
        <p v-if="item.role.title !== item.role.name" class="text-body-medium text-medium-emphasis">
          {{ item.role.title }}
        </p>
        <p class="text-body-medium text-medium-emphasis">
          Updated
          <time :datetime="item.updatedAt" :title="item.updatedAt">
            {{ capabilityDate(item.updatedAt) }}
          </time>
        </p>
        <details class="text-body-medium text-medium-emphasis">
          <summary>Record details</summary>
          <p>Version {{ item.version }} · {{ item.updatedAt }}</p>
        </details>
        <p class="text-pre-wrap capability-wrap">{{ item.message }}</p>
        <p class="text-pre-wrap capability-wrap">
          Coordinator note: {{ item.coordinatorNote ?? "No coordinator note" }}
        </p>
        <v-btn
          v-if="item.state === 'submitted' || item.state === 'acknowledged'"
          :disabled="!current || busy"
          @click="openWithdrawal(item)">
          Withdraw interest
        </v-btn>
      </article>
    </v-card-text>
  </v-card>

  <v-dialog
    :model-value="preview !== null"
    :aria-label="`${preview?.name} role pathway`"
    max-width="760"
    class="capability-dialog"
    scrollable
    @update:model-value="preview = null">
    <v-card v-if="preview">
      <v-card-title class="text-wrap">{{ preview.name }} · Role pathway</v-card-title>
      <v-card-text>
        <p>{{ preview.title }}</p>
        <p>
          Exact required qualification: {{ preview.requiredQualification.name }} ·
          {{ preview.requiredQualification.disciplineName }}
        </p>
        <p>
          Own exact recognition:
          {{ preview.readiness.state === "recognised" ? "Recognised" : "Not recorded" }}
        </p>
        <p v-if="preview.expectations.state === 'not_configured'">Expectations not configured</p>
        <template v-else>
          <p>Published expectations · Revision {{ preview.expectations.framework.revision }}</p>
          <expectation-criteria :snapshot="preview.expectations.framework.snapshot" />
        </template>
      </v-card-text>
      <v-card-actions class="px-4 pb-4 flex-wrap">
        <v-btn @click="preview = null">Close pathway</v-btn>
        <v-btn :disabled="!current" @click="planQualification">
          Add qualification as my target
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <v-dialog
    :model-value="withdrawItem !== null"
    persistent
    max-width="620"
    class="capability-dialog"
    scrollable>
    <v-card>
      <v-card-title>Withdraw this interest?</v-card-title>
      <v-card-text>
        <p>
          {{ withdrawItem?.role.name }} ·
          {{ withdrawItem ? capabilityStateLabel(withdrawItem.state) : "" }} · Version
          {{ withdrawItem?.version }}. The history remains recorded.
        </p>
        <notice-message v-if="withdrawError" type="error">{{ withdrawError }}</notice-message>
        <p v-if="withdrawSaved">Withdrawal saved. Retry the read, not the command.</p>
        <p v-if="comparedInterest">
          Refreshed status: {{ capabilityStateLabel(comparedInterest.state) }} · Version
          {{ comparedInterest.version }}
        </p>
      </v-card-text>
      <v-card-actions class="px-4 pb-4">
        <v-btn :disabled="busy" @click="withdrawItem = null">Cancel</v-btn>
        <v-btn v-if="withdrawSaved" :disabled="busy || !current" @click="finishWithdrawal">
          Retry withdrawal read
        </v-btn>
        <template v-else>
          <v-btn v-if="withdrawStale" :disabled="busy || !current" @click="compareWithdrawal">
            Refresh and compare withdrawal
          </v-btn>
          <v-btn v-if="comparedInterest" :disabled="busy || !current" @click="adoptWithdrawal">
            Use refreshed status
          </v-btn>
          <v-btn
            :disabled="
              busy ||
              !current ||
              withdrawStale ||
              !withdrawItem ||
              !['submitted', 'acknowledged'].includes(withdrawItem.state)
            "
            @click="withdrawInterest">
            Confirm withdrawal
          </v-btn>
        </template>
      </v-card-actions>
    </v-card>
  </v-dialog>
  <v-dialog
    :model-value="selected !== null"
    persistent
    max-width="620"
    class="capability-dialog"
    scrollable>
    <v-card>
      <v-card-title>Express interest · {{ selected?.name }}</v-card-title>
      <v-card-text>
        <p>An expression of interest is not an application or a role assignment</p>
        <p>
          Exact qualification recognition is not required to express interest. This does not award a
          qualification or establish all criterion targets.
        </p>
        <v-textarea
          v-model="message"
          label="Interest message"
          maxlength="2000"
          :disabled="busy || savedId !== null || !current" />
        <notice-message v-if="formError" type="error">{{ formError }}</notice-message>
        <p v-if="savedId !== null">
          Interest {{ savedId }} was saved. Retry the read, not the submission.
        </p>
      </v-card-text>
      <v-card-actions class="px-4 pb-4">
        <v-btn :disabled="busy" @click="selected = null">Cancel</v-btn>
        <v-btn v-if="savedId !== null" :disabled="busy || !current" @click="finishSaved">
          Retry saved interest read
        </v-btn>
        <v-btn
          v-else
          :disabled="busy || !current || !message.trim() || message.trim().length > 2000"
          @click="submitInterest">
          Submit interest
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { CapabilityMobilityInterest, CapabilityMobilityRole } from "@nlistly/shared";
import {
  capabilityRequest,
  capabilityError,
  useCapability,
} from "@/composables/capability/useCapability";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import CapabilityStatus from "@/components/capability/CapabilityStatus.vue";
import ExpectationCriteria from "@/components/capability/ExpectationCriteria.vue";
import { capabilityDate, capabilityStateLabel } from "@/lib/capability/capabilityDisplay";
const roles = ref<CapabilityMobilityRole[]>([]);
const router = useRouter();
const route = useRoute();
const preview = ref<CapabilityMobilityRole | null>(null);
function planQualification() {
  if (!current.value || !preview.value) return;
  void router.push({
    path: "/capability/development",
    query: { developQualification: String(preview.value.requiredQualification.id) },
  });
  preview.value = null;
}
const search = ref<string | null>("");
const discipline = ref(0);
const qualification = ref(0);
const readiness = ref("all");
const sortBy = ref([{ key: "name", order: "asc" as const }]);
function clearFilters() {
  search.value = "";
  discipline.value = 0;
  qualification.value = 0;
  readiness.value = "all";
}
const readinessOptions = [
  { id: "all", name: "All recognition states" },
  { id: "recognised", name: "Recognised" },
  { id: "not_recorded", name: "Not recorded" },
];
const disciplines = computed(() => [
  { id: 0, name: "All disciplines" },
  ...Array.from(
    new Map(
      roles.value.map((r) => [
        r.requiredQualification.disciplineId,
        { id: r.requiredQualification.disciplineId, name: r.requiredQualification.disciplineName },
      ])
    ).values()
  ),
]);
const qualifications = computed(() => [
  { id: 0, name: "All exact qualifications" },
  ...Array.from(
    new Map(
      roles.value.map((r) => [
        r.requiredQualification.id,
        {
          id: r.requiredQualification.id,
          name: `${r.requiredQualification.disciplineName} · ${r.requiredQualification.name}`,
        },
      ])
    ).values()
  ),
]);
const loading = ref(false);
const error = ref("");
const capability = useCapability();
const current = computed(() => capability?.contextCurrent.value === true);
watch(
  [() => route.fullPath, () => capability?.context.value?.employeeId, () => current.value],
  () => {
    preview.value = null;
  }
);
const own = ref<CapabilityMobilityInterest[]>([]);
const ownLoaded = ref(false);
const selected = ref<CapabilityMobilityRole | null>(null);
const message = ref("");
const savedId = ref<number | null>(null);
const formError = ref("");
const busy = ref(false);
const withdrawItem = ref<CapabilityMobilityInterest | null>(null);
const comparedInterest = ref<CapabilityMobilityInterest | null>(null);
const withdrawError = ref("");
const withdrawSaved = ref(false);
const withdrawStale = ref(false);
let generation = 0;
function openWithdrawal(item: CapabilityMobilityInterest) {
  withdrawItem.value = item;
  comparedInterest.value = null;
  withdrawError.value = "";
  withdrawSaved.value = false;
  withdrawStale.value = false;
}
async function finishWithdrawal() {
  if (!current.value || !withdrawItem.value) return;
  busy.value = true;
  withdrawError.value = "";
  try {
    await readOwn(withdrawItem.value.id);
    withdrawItem.value = null;
  } catch (cause) {
    withdrawError.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
async function withdrawInterest() {
  if (
    !current.value ||
    busy.value ||
    withdrawStale.value ||
    withdrawSaved.value ||
    !withdrawItem.value ||
    !["submitted", "acknowledged"].includes(withdrawItem.value.state)
  )
    return;
  busy.value = true;
  withdrawError.value = "";
  try {
    const result = await capabilityRequest<CapabilityMobilityInterest>(
      `/mobility/interests/${withdrawItem.value.id}/withdraw`,
      "POST",
      { version: withdrawItem.value.version }
    );
    withdrawSaved.value = true;
    own.value = own.value.map((i) => (i.id === result.id ? result : i));
  } catch (cause) {
    withdrawStale.value = true;
    withdrawError.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
  if (withdrawSaved.value) await finishWithdrawal();
}
async function compareWithdrawal() {
  if (!current.value || busy.value || !withdrawItem.value) return;
  busy.value = true;
  try {
    await readOwn();
    comparedInterest.value = own.value.find((i) => i.id === withdrawItem.value?.id) ?? null;
    if (!comparedInterest.value) throw new Error("Interest is no longer available.");
  } catch (cause) {
    withdrawError.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
function adoptWithdrawal() {
  if (!comparedInterest.value || !current.value) return;
  withdrawItem.value = comparedInterest.value;
  comparedInterest.value = null;
  withdrawStale.value = false;
  withdrawError.value = "";
}
function hasActive(roleId: number) {
  return own.value.some(
    (i) => i.role.id === roleId && (i.state === "submitted" || i.state === "acknowledged")
  );
}
function openInterest(role: CapabilityMobilityRole) {
  if (!current.value || !ownLoaded.value || hasActive(role.id)) return;
  selected.value = role;
  message.value = "";
  savedId.value = null;
  formError.value = "";
}
async function readOwn(ensureId?: number) {
  const request = generation;
  const items = await capabilityRequest<CapabilityMobilityInterest[]>("/mobility/interests");
  if (request !== generation || !current.value) return;
  if (ensureId !== undefined && !items.some((i) => i.id === ensureId))
    throw new Error(
      "The saved interest is not yet available in the canonical list. Retry the read."
    );
  own.value = items;
  ownLoaded.value = true;
}
async function finishSaved() {
  if (savedId.value === null || !current.value) return;
  busy.value = true;
  formError.value = "";
  try {
    await readOwn(savedId.value);
    if (current.value) selected.value = null;
  } catch (cause) {
    ownLoaded.value = false;
    formError.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
async function submitInterest() {
  if (
    !selected.value ||
    busy.value ||
    savedId.value !== null ||
    !current.value ||
    !message.value.trim() ||
    message.value.trim().length > 2000
  )
    return;
  busy.value = true;
  formError.value = "";
  try {
    const result = await capabilityRequest<CapabilityMobilityInterest>(
      "/mobility/interests",
      "POST",
      { roleId: selected.value.id, message: message.value.trim() }
    );
    savedId.value = result.id;
    own.value = [...own.value.filter((i) => i.id !== result.id), result];
  } catch (cause) {
    formError.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
  if (savedId.value !== null) await finishSaved();
}
const headers = [
  { title: "Role", key: "name" },
  { title: "Discipline", key: "requiredQualification.disciplineName" },
  { title: "Required qualification", key: "requiredQualification.name" },
  { title: "Own recognition", key: "readiness.state" },
  { title: "Actions", key: "actions", sortable: false },
];
const visible = computed(() =>
  roles.value.filter(
    (r) =>
      (!discipline.value || r.requiredQualification.disciplineId === discipline.value) &&
      (!qualification.value || r.requiredQualification.id === qualification.value) &&
      (readiness.value === "all" || r.readiness.state === readiness.value) &&
      `${r.name} ${r.title} ${r.requiredQualification.name} ${r.requiredQualification.disciplineName}`
        .toLowerCase()
        .includes((search.value ?? "").toLowerCase())
  )
);
async function load() {
  const request = ++generation;
  ownLoaded.value = false;
  roles.value = [];
  if (!current.value) return;
  loading.value = true;
  error.value = "";
  try {
    const result = await capabilityRequest<CapabilityMobilityRole[]>("/mobility/roles");
    if (request !== generation || !current.value) return;
    roles.value = result;
    await readOwn();
  } catch (cause) {
    if (request === generation) error.value = capabilityError(cause);
  } finally {
    if (request === generation) loading.value = false;
  }
}
watch([current, () => capability?.context.value?.employeeId], load, { immediate: true });
onBeforeUnmount(() => {
  generation++;
});
</script>

<style scoped>
p {
  margin: 12px 0;
}

.interest-history {
  border-top: 1px solid rgba(var(--v-theme-on-surface), 0.12);
}

.role-filters {
  display: grid;
  grid-template-columns: minmax(200px, 2fr) repeat(3, minmax(150px, 1fr));
}

@media (max-width: 1100px) {
  .role-filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
