<template>
  <notice-message v-if="!appointed" type="info">
    A current mobility-coordinator appointment is required for this inbox.
  </notice-message>
  <template v-else>
    <notice-message v-if="error" type="error">{{ error }}</notice-message>
    <loading-indicator v-if="loading" />
    <v-card v-else>
      <template #title>Coordinator inbox</template>
      <template #append>
        <v-btn
          variant="text"
          size="small"
          :disabled="busy"
          prepend-icon="mdi-refresh"
          @click="load">
          Refresh inbox
        </v-btn>
      </template>
      <v-card-text>
        <p class="mb-4 text-body-medium text-medium-emphasis">
          This inbox shows private expressions of interest from employees currently in your
          appointed departments. Employees can see the notes on their own interests.
        </p>
        <v-row density="compact" class="mb-0">
          <v-col cols="12" sm="8">
            <v-text-field
              v-model="search"
              label="Search interests"
              clearable
              density="compact"
              variant="outlined"
              hide-details />
          </v-col>
          <v-col cols="12" sm="4">
            <v-select
              v-model="status"
              label="Interest status"
              :items="statusOptions"
              item-title="title"
              item-value="value"
              density="compact"
              variant="outlined"
              hide-details />
          </v-col>
        </v-row>
        <div class="d-flex align-center justify-space-between flex-wrap gr-3 gc-5 mt-4 mb-0">
          <p class="text-body-medium text-medium-emphasis">
            Showing {{ visibleInterests.length }} of {{ interests.length }} private interests ·
            Notes are visible to the employee.
          </p>
          <v-btn size="small" variant="text" @click="clearFilters">Clear filters</v-btn>
        </div>
      </v-card-text>
      <v-data-table
        v-model:sort-by="sortBy"
        :headers="headers"
        :items="visibleInterests"
        :items-per-page="10">
        <template #item="{ item }">
          <tr>
            <td>{{ item.subject.firstName }} {{ item.subject.lastName }}</td>
            <td>
              {{ item.role.name }}
              <span v-if="item.role.title !== item.role.name">· {{ item.role.title }}</span>
            </td>
            <td>
              <capability-status :state="item.state" />
            </td>
            <td class="text-pre-wrap capability-wrap">{{ item.message }}</td>
            <td class="text-pre-wrap capability-wrap">
              {{ item.coordinatorNote ?? "No coordinator note" }}
            </td>
            <td>
              <v-btn
                v-if="item.state === 'submitted'"
                :disabled="busy"
                @click="openCommand(item, 'acknowledge')">
                Acknowledge
              </v-btn>
              <v-btn
                v-if="item.state === 'submitted' || item.state === 'acknowledged'"
                :disabled="busy"
                @click="openCommand(item, 'close')">
                Close interest
              </v-btn>
            </td>
          </tr>
        </template>
        <template #no-data>
          <div class="py-6 px-3 text-center text-medium-emphasis">
            <p>
              No mobility interests
              {{ interests.length ? "match your filters." : "in this inbox." }}
            </p>
            <v-btn v-if="interests.length" variant="text" @click="clearFilters">
              Clear filters
            </v-btn>
          </div>
        </template>
      </v-data-table>
    </v-card>
  </template>
  <v-dialog
    :model-value="dialogOpen"
    persistent
    max-width="640"
    class="capability-dialog"
    scrollable>
    <v-card>
      <v-card-title>
        {{ command === "acknowledge" ? "Acknowledge interest" : "Close interest" }}
      </v-card-title>
      <v-card-text>
        <p v-if="selected">
          {{ selected.subject.firstName }} {{ selected.subject.lastName }} ·
          {{ selected.role.name }} · {{ capabilityStateLabel(selected.state) }} · Version
          {{ selected.version }}
        </p>
        <v-textarea
          v-model="note"
          label="Coordinator note"
          maxlength="4000"
          :disabled="busy || !appointed || scopeDenied || commandSaved" />
        <notice-message v-if="commandError" type="error">{{ commandError }}</notice-message>
        <p v-if="commandSaved">Command saved. Retry the inbox read, not the command.</p>
        <p v-if="compared">
          Refreshed status: {{ capabilityStateLabel(compared.state) }} · Version
          {{ compared.version }} · Coordinator note:
          {{ compared.coordinatorNote ?? "No coordinator note" }}
        </p>
        <p v-if="!selected">
          Previous private record details have been cleared. Your unsaved note is retained; cancel
          or refresh and compare under a current appointment.
        </p>
      </v-card-text>
      <v-card-actions class="px-4 pb-4">
        <v-btn :disabled="busy" @click="cancelCommand">Cancel</v-btn>
        <v-btn v-if="commandSaved" :disabled="busy || !appointed" @click="finishCommand">
          Retry command read
        </v-btn>
        <template v-else>
          <v-btn v-if="needsCompare" :disabled="busy || !appointed" @click="compareCommand">
            Refresh and compare command
          </v-btn>
          <v-btn
            v-if="compared"
            :disabled="busy || !appointed || scopeDenied"
            @click="adoptCommand">
            Use refreshed command version
          </v-btn>
          <v-btn
            :disabled="
              busy ||
              !appointed ||
              scopeDenied ||
              note.length > 4000 ||
              !selected ||
              needsCompare ||
              !commandAvailable
            "
            @click="saveCommand">
            {{ command === "acknowledge" ? "Confirm acknowledge" : "Confirm close" }}
          </v-btn>
        </template>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { CapabilityMobilityInterest } from "@nlistly/shared";
import {
  CapabilityRequestError,
  capabilityRequest,
  capabilityError,
  useCapability,
} from "@/composables/capability/useCapability";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import CapabilityStatus from "@/components/capability/CapabilityStatus.vue";
import { capabilityStateLabel } from "@/lib/capability/capabilityDisplay";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
const capability = useCapability();
const session = useCurrentUser();
const appointed = computed(
  () =>
    capability?.contextCurrent.value &&
    capability.context.value?.mobilityCoordinator === true &&
    capability.context.value.employeeId === session.employeeId.value
);
const interests = ref<CapabilityMobilityInterest[]>([]);
const search = ref<string | null>("");
const status = ref("all");
const sortBy = ref([{ key: "state", order: "asc" as const }]);
const statusOptions = [
  { title: "All statuses", value: "all" },
  ...["submitted", "acknowledged", "closed", "withdrawn"].map((value) => ({
    title: capabilityStateLabel(value),
    value,
  })),
];
const visibleInterests = computed(() =>
  interests.value.filter(
    (item) =>
      (status.value === "all" || item.state === status.value) &&
      `${item.subject.firstName} ${item.subject.lastName} ${item.role.name} ${item.role.title} ${item.message} ${item.coordinatorNote ?? ""}`
        .toLowerCase()
        .includes((search.value ?? "").trim().toLowerCase())
  )
);
function clearFilters() {
  search.value = "";
  status.value = "all";
}
const loading = ref(false);
const error = ref("");
const busy = ref(false);
const dialogOpen = ref(false);
const selected = ref<CapabilityMobilityInterest | null>(null);
const command = ref<"acknowledge" | "close">("acknowledge");
const note = ref("");
const commandError = ref("");
const commandSaved = ref(false);
const needsCompare = ref(false);
const scopeDenied = ref(false);
const targetId = ref<number | null>(null);
const savedVersion = ref<number | null>(null);
const compared = ref<CapabilityMobilityInterest | null>(null);
const commandAvailable = computed(
  () =>
    selected.value !== null &&
    (command.value === "acknowledge"
      ? selected.value.state === "submitted"
      : ["submitted", "acknowledged"].includes(selected.value.state))
);
function clearRecord() {
  if (selected.value && note.value === (selected.value.coordinatorNote ?? "")) note.value = "";
  selected.value = null;
  compared.value = null;
  needsCompare.value = true;
}
function clearPrivate() {
  interests.value = [];
  clearRecord();
}
function handleFailure(cause: unknown) {
  if (cause instanceof CapabilityRequestError && [403, 404].includes(cause.status)) {
    scopeDenied.value = true;
    clearPrivate();
    error.value = capabilityError(cause);
  }
  return capabilityError(cause);
}
function cancelCommand() {
  dialogOpen.value = false;
  selected.value = null;
  compared.value = null;
  targetId.value = null;
  note.value = "";
}
function openCommand(item: CapabilityMobilityInterest, action: "acknowledge" | "close") {
  if (!appointed.value || busy.value) return;
  if (scopeDenied.value) return;
  selected.value = item;
  targetId.value = item.id;
  command.value = action;
  note.value = item.coordinatorNote ?? "";
  commandError.value = "";
  commandSaved.value = false;
  savedVersion.value = null;
  needsCompare.value = false;
  compared.value = null;
  dialogOpen.value = true;
}
async function readInbox() {
  const request = generation;
  try {
    const result = await capabilityRequest<CapabilityMobilityInterest[]>(
      "/mobility/interests?scope=inbox"
    );
    if (request !== generation || !appointed.value)
      throw new Error("Appointment changed during the read. Refresh and compare.");
    if (dialogOpen.value && !result.some((row) => row.id === targetId.value)) clearRecord();
    interests.value = result;
    scopeDenied.value = false;
    return result;
  } catch (cause) {
    if (request === generation) handleFailure(cause);
    throw cause;
  }
}
async function finishCommand() {
  if (!appointed.value) return;
  const request = generation;
  busy.value = true;
  commandError.value = "";
  try {
    const rows = await readInbox();
    if (request !== generation) return;
    if (!rows.some((i) => i.id === targetId.value && i.version >= (savedVersion.value ?? 0)))
      throw new Error("Saved command is not available in the canonical inbox. Retry the read.");
    dialogOpen.value = false;
  } catch (cause) {
    if (request === generation) commandError.value = handleFailure(cause);
  } finally {
    if (request === generation) busy.value = false;
  }
}
async function saveCommand() {
  if (
    !appointed.value ||
    scopeDenied.value ||
    busy.value ||
    needsCompare.value ||
    commandSaved.value ||
    !selected.value ||
    note.value.length > 4000 ||
    !commandAvailable.value
  )
    return;
  const request = generation;
  busy.value = true;
  commandError.value = "";
  try {
    const result = await capabilityRequest<CapabilityMobilityInterest>(
      `/mobility/interests/${selected.value.id}/${command.value}`,
      "POST",
      { note: note.value.trim(), version: selected.value.version }
    );
    if (request !== generation || !appointed.value) return;
    commandSaved.value = true;
    savedVersion.value = result.version;
    if (appointed.value)
      interests.value = interests.value.map((i) => (i.id === result.id ? result : i));
  } catch (cause) {
    if (request !== generation) return;
    needsCompare.value = true;
    commandError.value = handleFailure(cause);
  } finally {
    if (request === generation) busy.value = false;
  }
  if (request === generation && commandSaved.value) await finishCommand();
}
async function compareCommand() {
  if (!appointed.value || busy.value || targetId.value === null) return;
  const request = generation;
  busy.value = true;
  compared.value = null;
  try {
    const rows = await readInbox();
    if (request !== generation) return;
    compared.value = rows.find((i) => i.id === targetId.value) ?? null;
    if (!compared.value) throw new Error("Interest is no longer available. Your note is retained.");
  } catch (cause) {
    if (request === generation) commandError.value = handleFailure(cause);
  } finally {
    if (request === generation) busy.value = false;
  }
}
function adoptCommand() {
  if (!compared.value || !appointed.value || scopeDenied.value) return;
  selected.value = compared.value;
  compared.value = null;
  needsCompare.value = false;
  commandError.value = "";
}
let generation = 0;
const headers = [
  { title: "Employee", key: "subject.lastName" },
  { title: "Role", key: "role.name" },
  { title: "Status", key: "state" },
  { title: "Message", key: "message" },
  { title: "Coordinator note", key: "coordinatorNote" },
  { title: "Coordinator commands", key: "commands", sortable: false },
];
async function load() {
  const request = ++generation;
  const prior = selected.value;
  const priorNoteWasUnchanged = prior && note.value === (prior.coordinatorNote ?? "");
  const canResume = !needsCompare.value;
  clearPrivate();
  busy.value = false;
  if (!appointed.value) {
    loading.value = false;
    return;
  }
  loading.value = true;
  error.value = "";
  try {
    const rows = await readInbox();
    if (request !== generation || !prior || !dialogOpen.value || targetId.value !== prior.id)
      return;
    const current = rows.find((row) => row.id === prior.id && row.version === prior.version);
    if (current && canResume) {
      selected.value = current;
      if (priorNoteWasUnchanged) note.value = current.coordinatorNote ?? "";
      needsCompare.value = false;
    }
  } catch (cause) {
    if (request === generation) error.value = handleFailure(cause);
  } finally {
    if (request === generation) loading.value = false;
  }
}
watch(
  [appointed, session.sessionRevision, session.employeeId],
  ([, revision, employeeId], [, previousRevision, previousEmployeeId]) => {
    if (revision !== previousRevision || employeeId !== previousEmployeeId) {
      cancelCommand();
      clearFilters();
    }
    void load();
  },
  { immediate: true, flush: "sync" }
);
function refreshWhenVisible() {
  if (document.visibilityState === "visible" && appointed.value && !busy.value) void load();
}
onMounted(() => document.addEventListener("visibilitychange", refreshWhenVisible));
onBeforeUnmount(() => {
  generation++;
  document.removeEventListener("visibilitychange", refreshWhenVisible);
});
</script>
