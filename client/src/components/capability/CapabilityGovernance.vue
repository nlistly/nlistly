<template>
  <notice-message v-if="!leadIds.length" type="info">
    These tools are available only for your currently appointed disciplines.
  </notice-message>
  <section v-if="leadIds.length" class="mt-6">
    <notice-message v-if="error" type="error">{{ error }}</notice-message>
    <v-card v-if="showExceptions">
      <template #title>Assignment exception decisions</template>
      <v-card-text>
        <p>
          Scoped assignment metadata only. An exception grants no qualification and does not assign
          the role. The current required-discipline lead must be different from the employee and
          requester. Existing assignment requests remain reviewable. Manager and administrator
          job-role changes do not require an exception.
        </p>
      </v-card-text>
      <v-data-table :headers="queueHeaders" :items="scopedRequests" :items-per-page="10">
        <template #item="{ item }">
          <tr>
            <td>{{ personName(item.employeeId) }}</td>
            <td>
              {{
                catalogue?.roles.find((r) => r.id === item.targetRoleId)?.name ??
                `Role ${item.targetRoleId}`
              }}
            </td>
            <td>{{ item.requestReason }}</td>
            <td><capability-status :state="item.state" /></td>
            <td>
              <v-btn v-if="canDecide(item)" @click="openDecision(item)">Decide exception</v-btn>
            </td>
          </tr>
        </template>
        <template #no-data>
          <p class="pa-6">No scoped assignment exceptions awaiting a decision.</p>
        </template>
      </v-data-table>
    </v-card>
    <v-card v-if="showAwards" :class="{ 'mt-6': showExceptions }">
      <template #title>Recognised qualifications</template>
      <v-card-text>
        <p>
          Active public award facts, not private review history. Revocation preserves original
          provenance and never changes ratings.
        </p>
        <v-text-field
          v-model="awardSearch"
          label="Search recognised qualifications"
          density="compact"
          variant="outlined"
          clearable />
      </v-card-text>
      <v-data-table :headers="awardHeaders" :items="awards" :items-per-page="10">
        <template #item="{ item }">
          <tr>
            <td>{{ item.person.firstName }} {{ item.person.lastName }}</td>
            <td>{{ item.award.competencyName }} · {{ item.award.disciplineName }}</td>
            <td>{{ item.award.primary ? "Primary" : "Other active award" }}</td>
            <td>
              <v-btn :disabled="!current" @click="openRevocation(item.person, item.award)">
                Revoke qualification
              </v-btn>
            </td>
          </tr>
        </template>
        <template #no-data>
          <p class="pa-6">
            No matching active recognised qualifications in your appointed disciplines.
          </p>
        </template>
      </v-data-table>
    </v-card>
    <v-dialog v-model="decisionOpen" max-width="760" persistent class="capability-dialog">
      <v-card>
        <v-card-title>Assignment exception decision</v-card-title>
        <v-card-text>
          <notice-message v-if="dialogError" type="error">{{ dialogError }}</notice-message>
          <p>
            {{ decision?.requestReason }} · {{ decision?.state }} · Version {{ decision?.version }}
          </p>
          <p>
            Requested by {{ decision?.requestedByName ?? "Unverified historical requester" }}.
            Starting role {{ decision?.startingRoleId ?? "none" }} / assignment revision
            {{ decision?.startingRoleRevision }}; target role {{ decision?.targetRoleId }}; required
            qualification {{ decision?.requiredCompetencyId }} / revision
            {{ decision?.requiredCompetencyRevision }}.
          </p>
          <v-textarea
            v-model="decisionReason"
            label="Decision reason"
            maxlength="4000"
            :disabled="busy" />
          <v-btn :disabled="busy || !decision || !canDecide(decision)" @click="decide('approve')">
            Approve exception
          </v-btn>
          <v-btn :disabled="busy || !decision || !canDecide(decision)" @click="decide('decline')">
            Decline exception
          </v-btn>
          <v-btn :disabled="busy" @click="decisionOpen = false">Close decision</v-btn>
        </v-card-text>
      </v-card>
    </v-dialog>

    <v-dialog v-model="revokeOpen" max-width="760" persistent class="capability-dialog">
      <v-card>
        <v-card-title>
          Revoke recognised qualification · {{ revoking?.award.competencyName }}
        </v-card-title>
        <v-card-text>
          <notice-message v-if="dialogError" type="error">{{ dialogError }}</notice-message>
          <v-textarea
            v-model="revokeReason"
            label="Revocation reason"
            maxlength="4000"
            :disabled="busy || revoked" />
          <v-select
            v-if="revocationContext?.primary && remaining.length"
            v-model="replacementId"
            :items="
              remaining.map((a) => ({
                id: a.id,
                title: `${a.competencyName} · ${a.disciplineName}`,
              }))
            "
            item-title="title"
            item-value="id"
            label="Replacement primary qualification"
            :disabled="busy || revoked" />
          <p v-if="contextLoading">Loading replacement context…</p>
          <v-btn
            v-if="!contextLoading && !revocationContext"
            :disabled="busy || !current"
            @click="loadRevocationContext">
            Retry replacement context
          </v-btn>
          <p v-if="revocationContext?.primary && !remaining.length">
            No remaining active qualification: the primary pointer will be cleared explicitly.
          </p>
          <v-btn
            v-if="!revoked"
            :disabled="busy || !current || !revocationContext || contextLoading"
            color="error"
            class="mr-2"
            @click="reviewRevocation">
            Revoke
          </v-btn>
          <v-btn v-else :disabled="busy" @click="refreshRevocation">Retry award refresh</v-btn>
          <v-btn :disabled="busy" @click="revokeOpen = false">Cancel</v-btn>
        </v-card-text>
      </v-card>
    </v-dialog>

    <confirm-dialog
      v-model="revokeConfirm"
      title="Revoke this active qualification?"
      message="The award will become inactive. Original award, review and ratings are preserved. This is not a role reassignment."
      confirm-label="Confirm revocation"
      confirm-color="error"
      :loading="busy"
      :error="dialogError"
      @confirm="revoke" />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute } from "vue-router";
import type {
  CapabilityAssignmentException,
  CapabilityCatalogue,
  CapabilityDirectoryEntry,
  CapabilityRevocationContext,
} from "@nlistly/shared";
import {
  capabilityError,
  capabilityRequest,
  useCapability,
} from "@/composables/capability/useCapability";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import CapabilityStatus from "./CapabilityStatus.vue";
type Award = CapabilityDirectoryEntry["awards"][number];
const capability = useCapability();
const route = useRoute();
const showExceptions = computed(() => !route.path.endsWith("/qualifications"));
const showAwards = computed(() => !route.path.endsWith("/exceptions"));
const leadIds = computed(() => capability?.context.value?.disciplineIds ?? []),
  current = computed(() => !!capability?.contextCurrent.value);
const catalogue = ref<CapabilityCatalogue | null>(null),
  directory = ref<CapabilityDirectoryEntry[]>([]),
  requests = ref<CapabilityAssignmentException[]>([]);
const error = ref(""),
  dialogError = ref(""),
  busy = ref(false),
  awardSearch = ref<string | null>("");
const queueHeaders = [
  { title: "Employee", key: "employeeId" },
  { title: "Target role", key: "targetRoleId" },
  { title: "Reason", key: "requestReason" },
  { title: "Status", key: "state" },
  { title: "Actions", key: "actions", sortable: false },
];
const awardHeaders = [
  { title: "Employee", key: "person.lastName" },
  { title: "Qualification", key: "award.competencyName" },
  { title: "Primary", key: "award.primary" },
  { title: "Actions", key: "actions", sortable: false },
];
const scopedRequests = computed(() =>
  requests.value.filter((r) =>
    leadIds.value.includes(
      catalogue.value?.competencies.find((c) => c.id === r.requiredCompetencyId)?.disciplineId ?? 0
    )
  )
);
const awards = computed(() =>
  directory.value
    .flatMap((person) =>
      person.awards
        .filter((award) => leadIds.value.includes(award.disciplineId))
        .map((award) => ({ person, award }))
    )
    .filter((row) =>
      `${row.person.firstName} ${row.person.lastName} ${row.award.competencyName} ${row.award.disciplineName}`
        .toLowerCase()
        .includes((awardSearch.value ?? "").toLowerCase())
    )
);
const decisionOpen = ref(false),
  decision = ref<CapabilityAssignmentException | null>(null),
  decisionReason = ref("");
const revokeOpen = ref(false),
  revokeConfirm = ref(false),
  revoked = ref(false),
  revoking = ref<{ person: CapabilityDirectoryEntry; award: Award } | null>(null),
  revokeReason = ref(""),
  replacementId = ref<number | null>(null);
const revocationContext = ref<CapabilityRevocationContext | null>(null);
const contextLoading = ref(false);
let contextGeneration = 0;
const remaining = computed(() => revocationContext.value?.replacements ?? []);
function personName(id: number) {
  const p = directory.value.find((p) => p.id === id);
  return p ? `${p.firstName} ${p.lastName}` : `Employee ${id}`;
}
function canDecide(row: CapabilityAssignmentException) {
  return (
    current.value &&
    row.state === "pending" &&
    row.employeeId !== capability?.context.value?.employeeId &&
    row.requestedByEmployeeId !== null &&
    row.requestedByEmployeeId !== capability?.context.value?.employeeId &&
    leadIds.value.includes(
      catalogue.value?.competencies.find((c) => c.id === row.requiredCompetencyId)?.disciplineId ??
        0
    )
  );
}
function openDecision(row: CapabilityAssignmentException) {
  decision.value = row;
  decisionReason.value = "";
  dialogError.value = "";
  decisionOpen.value = true;
}
async function decide(choice: "approve" | "decline") {
  const row = decision.value;
  if (!row || busy.value || !canDecide(row)) return;
  if (!decisionReason.value.trim() || decisionReason.value.length > 4000) {
    dialogError.value = "A decision reason is required (maximum 4,000 characters).";
    return;
  }
  busy.value = true;
  dialogError.value = "";
  try {
    decision.value = await capabilityRequest<CapabilityAssignmentException>(
      `/assignment-exceptions/${row.id}/decision`,
      "POST",
      { decision: choice, reason: decisionReason.value, version: row.version }
    );
    requests.value =
      await capabilityRequest<CapabilityAssignmentException[]>("/assignment-exceptions");
    decisionOpen.value = false;
  } catch (cause) {
    dialogError.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
function openRevocation(person: CapabilityDirectoryEntry, award: Award) {
  revoking.value = { person, award };
  revokeReason.value = "";
  replacementId.value = null;
  revoked.value = false;
  dialogError.value = "";
  revokeOpen.value = true;
  void loadRevocationContext();
}
async function loadRevocationContext() {
  const row = revoking.value;
  const request = ++contextGeneration;
  revocationContext.value = null;
  replacementId.value = null;
  if (!row || !revokeOpen.value || !current.value) return;
  contextLoading.value = true;
  dialogError.value = "";
  try {
    const result = await capabilityRequest<CapabilityRevocationContext>(
      `/awards/${row.award.id}/revocation-context?version=${row.award.version}`
    );
    if (request === contextGeneration) revocationContext.value = result;
  } catch (cause) {
    if (request === contextGeneration) dialogError.value = capabilityError(cause);
  } finally {
    if (request === contextGeneration) contextLoading.value = false;
  }
}
function reviewRevocation() {
  if (!revocationContext.value || contextLoading.value || !current.value) return;
  if (!revokeReason.value.trim() || revokeReason.value.length > 4000) {
    dialogError.value = "A revocation reason is required (maximum 4,000 characters).";
    return;
  }
  if (
    revocationContext.value.primary &&
    remaining.value.length &&
    !remaining.value.some((a) => a.id === replacementId.value)
  ) {
    dialogError.value = "Select another remaining active qualification as primary.";
    return;
  }
  dialogError.value = "";
  revokeConfirm.value = true;
}
async function refreshRevocation() {
  try {
    directory.value = await readAwardDirectory();
    revokeOpen.value = false;
    revokeConfirm.value = false;
  } catch (cause) {
    dialogError.value = capabilityError(cause);
  }
}
async function revoke() {
  const row = revoking.value;
  if (
    !row ||
    busy.value ||
    !current.value ||
    revoked.value ||
    !revocationContext.value ||
    contextLoading.value
  )
    return;
  busy.value = true;
  dialogError.value = "";
  try {
    await capabilityRequest<unknown>(`/awards/${row.award.id}/revoke`, "POST", {
      reason: revokeReason.value,
      replacementAwardId: revocationContext.value.primary ? replacementId.value : null,
      version: row.award.version,
    });
    revoked.value = true;
    revokeConfirm.value = false;
    await refreshRevocation();
  } catch (cause) {
    dialogError.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
async function readAwardDirectory() {
  if (!current.value) throw new Error("Refresh current lead appointments before reading awards.");
  const groups = await Promise.all([
    capabilityRequest<CapabilityDirectoryEntry[]>("/directory"),
    ...leadIds.value.map((id) =>
      capabilityRequest<CapabilityDirectoryEntry[]>(`/disciplines/${id}/awards`)
    ),
  ]);
  const people = new Map<number, CapabilityDirectoryEntry>();
  for (const person of groups.flat()) {
    const previous = people.get(person.id);
    people.set(person.id, {
      ...(previous ?? person),
      awards: [
        ...new Map(
          [...(previous?.awards ?? []), ...person.awards].map((award) => [award.id, award])
        ).values(),
      ],
    });
  }
  return [...people.values()];
}
let generation = 0;
async function load() {
  const request = ++generation;
  directory.value = [];
  requests.value = [];
  if (!current.value || !leadIds.value.length) return;
  error.value = "";
  try {
    const [catalog, people, rows] = await Promise.all([
      capabilityRequest<CapabilityCatalogue>("/catalogue"),
      showAwards.value
        ? readAwardDirectory()
        : capabilityRequest<CapabilityDirectoryEntry[]>("/directory"),
      showExceptions.value
        ? capabilityRequest<CapabilityAssignmentException[]>("/assignment-exceptions")
        : Promise.resolve([]),
    ]);
    if (request === generation) {
      catalogue.value = catalog;
      directory.value = people;
      requests.value = rows;
    }
  } catch (cause) {
    if (request === generation) error.value = capabilityError(cause);
  }
}
watch(
  [current, leadIds, showAwards, showExceptions],
  () => {
    ++contextGeneration;
    revocationContext.value = null;
    contextLoading.value = false;
    revokeConfirm.value = false;
    if (revokeOpen.value)
      dialogError.value = "Lead context changed; refresh replacement context before continuing.";
    void load();
  },
  { immediate: true }
);
watch(revokeOpen, (open) => {
  if (!open) {
    ++contextGeneration;
    revocationContext.value = null;
    contextLoading.value = false;
  }
});
onBeforeUnmount(() => {
  ++generation;
  ++contextGeneration;
});
</script>
