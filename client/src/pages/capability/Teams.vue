<template>
  <notice-message v-if="!appointed" type="info">
    Team access requires a current direct report in this team. Ask an employee manager to check
    reporting lines in Employees.
  </notice-message>
  <template v-else>
    <notice-message v-if="error" type="error">{{ error }}</notice-message>
    <loading-indicator v-if="loading" />
    <v-card v-else class="mb-4">
      <template #title>Team insights</template>
      <v-card-text>
        <div class="selection-controls ga-4">
          <v-select
            :model-value="Number(route.params.teamId)"
            label="Team with direct reports"
            :items="teams"
            item-title="name"
            item-value="id"
            density="compact"
            variant="outlined"
            hide-details
            @update:model-value="selectTeam" />
          <template v-if="team">
            <v-select
              v-model="roleId"
              label="Fixed current-role cohort"
              :items="roleOptions"
              item-title="name"
              item-value="id"
              density="compact"
              variant="outlined"
              hide-details />
            <v-select
              v-model="disciplineId"
              label="Discipline (projected entries only)"
              :items="disciplineOptions"
              item-title="name"
              item-value="id"
              density="compact"
              variant="outlined"
              hide-details />
            <v-select
              v-model="criterionId"
              label="Criterion (projected entries only)"
              :items="criterionOptions"
              item-title="name"
              item-value="id"
              density="compact"
              variant="outlined"
              hide-details />
          </template>
        </div>
        <p class="text-body-medium text-medium-emphasis">
          Full current team · Fixed role groups · No private review access
        </p>
        <details class="text-body-medium text-medium-emphasis">
          <summary>How team scope and selections work</summary>
          <p>
            Everyone in teams containing a direct report is included, not only your own reports.
            Team access does not grant private review or draft access, or reviewer authority.
            Selections use only already-disclosed fixed entries. They never combine role cohorts or
            send employee / date filters.
          </p>
        </details>
      </v-card-text>
    </v-card>
    <template v-if="team">
      <CapabilityReportSummary
        :team="team"
        :cohort="cohort"
        :criteria="criteria"
        :filter-label="filterLabel"
        :palette="palette" />
      <details data-test="exploration" class="pa-5 py-4 px-5">
        <summary>Explore protected criteria and public recognition matrix</summary>
        <h3>Protected criterion aggregates - selected fixed role only</h3>
        <p>
          Distinct people per criterion. Not the named qualification matrix; overlapping cells must
          not be added as unique people. Hidden / missing is not zero.
        </p>
        <div
          class="aggregate-scroll overflow-auto my-4 mx-0"
          tabindex="0"
          aria-label="Protected criterion aggregate table, scroll horizontally">
          <v-table>
            <thead>
              <tr>
                <th>Criterion</th>
                <th>Validated</th>
                <th>Recorded depth</th>
                <th>Observed gaps</th>
                <th>Above benchmark</th>
                <th>Shared needs</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="c in criteria" :key="c.criterionId">
                <th>
                  <button @click="selectedCriterion = c.criterionId">
                    {{ criterionLabel(c) }}
                  </button>
                </th>
                <td
                  v-for="(metric, index) in [
                    c.metrics.validated,
                    c.metrics.depth,
                    c.metrics.observedGap,
                    c.metrics.aboveBenchmark,
                    c.metrics.sharedNeeds,
                  ]"
                  :key="index">
                  {{ protectedCountText(metric) }}
                </td>
              </tr>
            </tbody>
          </v-table>
        </div>
        <aside v-if="contextCriterion" data-test="criterion-context" aria-live="polite">
          <h4>{{ criterionLabel(contextCriterion) }}</h4>
          <p
            v-for="line in criterionQualityLines(
              contextCriterion,
              cohort?.state === 'configured' ? cohort.framework.snapshot.levels : []
            )"
            :key="line">
            {{ line }}
          </p>
          <template v-if="cohort?.state === 'configured'">
            <p
              v-for="anchor in cohort.framework.snapshot.criteria.find(
                (c) => c.criterionId === contextCriterion?.criterionId
              )?.anchors ?? []"
              :key="anchor.rank">
              {{ cohort.framework.snapshot.levels.find((l) => l.rank === anchor.rank)?.label }}:
              {{ anchor.text }}
            </p>
          </template>
          <p>
            Recorded depth is not spare capacity. No individual scores or review links are
            available.
          </p>
        </aside>
        <p v-else>Select a criterion for full benchmark and protected context.</p>
        <CapabilityMatrix :team="team" />
        <h3>Protected whole-team workflow - all-time, current active team</h3>
        <p>
          Review states include all recorded reviews. Accepted actions are planned, in progress and
          completed only; proposals, declined and cancelled actions are excluded. Completion does
          not certify proficiency.
        </p>
        <p v-for="(count, state) in team.workflow.reviews" :key="`review-${state}`">
          Reviews · {{ capabilityStateLabel(state) }}: {{ protectedCountText(count) }}
        </p>
        <p v-for="(count, state) in team.workflow.actions" :key="`action-${state}`">
          Actions · {{ capabilityStateLabel(state) }}: {{ protectedCountText(count) }}
        </p>
      </details>
    </template>
  </template>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useTheme } from "@/composables/platform/useTheme";
import { useRoute, useRouter } from "vue-router";
import type { CapabilityTeam, CapabilityTeamSummary } from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";
import {
  capabilityRequest,
  capabilityError,
  useCapability,
} from "@/composables/capability/useCapability";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import CapabilityMatrix from "@/components/capability/CapabilityMatrix.vue";
import CapabilityReportSummary from "@/components/capability/CapabilityReportSummary.vue";
import { protectedCountText } from "@/lib/capability/capabilityInsightCharts";
import { capabilityStateLabel } from "@/lib/capability/capabilityDisplay";
import { criterionQualityLines } from "@/lib/capability/capabilityReport";
import { readChartPalette } from "@/lib/recruitment/reportCharts";
const route = useRoute();
const router = useRouter();
const capability = useCapability();
const teams = ref<CapabilityTeamSummary[]>([]);
const team = ref<CapabilityTeam | null>(null);
const loading = ref(false);
const error = ref("");
const roleId = ref<number | null>(null);
const disciplineId = ref(0);
const criterionId = ref(0);
const selectedCriterion = ref<number | null>(null);
const roleOptions = computed(
  () => team.value?.analytics.roleCohorts.map((c) => ({ id: c.role.id, name: c.role.name })) ?? []
);
const cohort = computed(
  () => team.value?.analytics.roleCohorts.find((c) => c.role.id === roleId.value) ?? null
);
const disciplineOptions = computed(() => [
  { id: 0, name: "All projected disciplines" },
  ...Array.from(
    new Map(
      team.value?.analytics.roleCohorts.flatMap((c) =>
        c.state === "configured"
          ? [
              [
                c.framework.snapshot.disciplineId,
                {
                  id: c.framework.snapshot.disciplineId,
                  name: c.framework.snapshot.disciplineName,
                },
              ] as const,
            ]
          : []
      ) ?? []
    ).values()
  ),
]);
const criterionOptions = computed(() => [
  { id: 0, name: "All criteria" },
  ...(cohort.value?.criteria ?? []).map((c) => ({
    id: c.criterionId,
    name: criterionLabel(c),
  })),
]);
const criteria = computed(
  () =>
    cohort.value?.criteria.filter(
      (c) =>
        (!criterionId.value || criterionId.value === c.criterionId) &&
        (!disciplineId.value ||
          (cohort.value?.state === "configured" &&
            cohort.value.framework.snapshot.disciplineId === disciplineId.value))
    ) ?? []
);
const contextCriterion = computed(() =>
  criteria.value.find((c) => c.criterionId === selectedCriterion.value)
);
const filterLabel = computed(
  () =>
    `${disciplineOptions.value.find((d) => d.id === disciplineId.value)?.name ?? "No discipline"} · ${criterionOptions.value.find((c) => c.id === criterionId.value)?.name ?? "No criterion"}`
);
function readPalette() {
  const styles = getComputedStyle(
    document.querySelector(".v-application") ?? document.documentElement
  );
  return readChartPalette((name) => styles.getPropertyValue(name));
}
const palette = ref(readPalette());
onMounted(() => {
  palette.value = readPalette();
});
const { themeName } = useTheme();
watch(
  themeName,
  async () => {
    await nextTick();
    palette.value = readPalette();
  },
  { flush: "post" }
);
watch(roleId, () => {
  criterionId.value = 0;
  selectedCriterion.value = null;
});
watch([disciplineId, criterionId], () => {
  selectedCriterion.value = null;
});
const appointed = computed(
  () =>
    capability?.contextCurrent.value &&
    /^[1-9]\d*$/.test(String(route.params.teamId)) &&
    capability.context.value?.teamIds.includes(Number(route.params.teamId)) === true
);
let generation = 0;
function selectTeam(value: number | null) {
  if (value && teams.value.some((t) => t.id === value))
    void router.push(`/capability/teams/${value}`);
}
async function load() {
  const request = ++generation;
  team.value = null;
  teams.value = [];
  if (!appointed.value) return;
  const id = route.params.teamId;
  loading.value = true;
  error.value = "";
  try {
    const list = await capabilityRequest<CapabilityTeamSummary[]>("/teams");
    if (request !== generation) return;
    teams.value = list.filter((t) => capability?.context.value?.teamIds.includes(t.id));
    if (!list.some((t) => String(t.id) === id))
      throw new Error(
        "This team no longer contains a current direct report. Check reporting lines in Employees, then reopen Capability."
      );
    const result = await capabilityRequest<CapabilityTeam>(`/teams/${id}`);
    if (request === generation && appointed.value) {
      team.value = result;
      roleId.value = result.analytics.roleCohorts[0]?.role.id ?? null;
      disciplineId.value = 0;
      criterionId.value = 0;
      selectedCriterion.value = null;
    }
  } catch (cause) {
    if (request === generation) error.value = capabilityError(cause);
  } finally {
    if (request === generation) loading.value = false;
  }
}
watch([() => route.params.teamId, appointed], load, { immediate: true });
onBeforeUnmount(() => {
  generation++;
});
</script>

<style scoped>
.selection-controls {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) repeat(3, minmax(0, 1fr));
}

p {
  margin: 12px 0;
  overflow-wrap: anywhere;
}

summary,
th button {
  cursor: pointer;
  color: rgb(var(--v-theme-primary));
  text-align: left;
}

summary:focus-visible,
button:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
}

.aggregate-scroll {
  max-width: 100%;
}

.aggregate-scroll th,
.aggregate-scroll td {
  min-width: 160px;
  text-align: left;
}

@media (max-width: 1100px) {
  .selection-controls {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
