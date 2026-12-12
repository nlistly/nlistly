<template>
  <header class="d-flex flex-column flex-sm-row align-sm-center justify-space-between ga-2 mb-4">
    <div class="starter-identity">
      <div class="d-flex align-center flex-wrap ga-3">
        <h1 class="text-headline-large font-weight-bold ma-0">{{ detail.starterName }}</h1>
        <InductionLifecycleChip :lifecycle="detail.lifecycle" class="text-capitalize" />
      </div>
      <p v-if="placement" class="text-body-medium text-medium-emphasis mt-1 mb-0">
        {{ placement }}
      </p>
    </div>
    <p class="d-flex align-center flex-wrap ga-2 text-body-small ma-0">
      <v-icon icon="mdi-circle" size="8" color="primary" />
      <span>Active phase</span>
      <strong>{{ inductionPhaseLabels[detail.activePhase] }}</strong>
    </p>
  </header>

  <details class="starter-details border rounded-lg bg-surface mb-4">
    <summary class="d-flex align-center ga-2 px-4 py-3 rounded-lg cursor-pointer">
      <v-icon icon="mdi-card-account-details-outline" size="small" />
      <span class="text-title-small font-weight-bold flex-shrink-0">Starter details</span>
      <span class="ms-auto text-end text-body-small text-medium-emphasis">
        <span class="d-sr-only">{{ "Cohort: " }}</span>
        {{ detail.cohort?.name || "No cohort" }}
      </span>
      <v-icon icon="mdi-chevron-down" size="small" class="details-chevron flex-shrink-0" />
    </summary>
    <div class="border-t px-4 py-3">
      <dl class="starter-facts ma-0">
        <div v-for="[label, value] in facts" :key="label">
          <dt class="text-body-small text-medium-emphasis">{{ label }}</dt>
          <dd class="ma-0 text-body-medium font-weight-medium">{{ value || "Not set" }}</dd>
        </div>
      </dl>
      <div
        v-if="
          detail.capabilities.canEditPlanning || recruitmentHref || manageEmployee || linkProfileId
        "
        class="d-flex flex-wrap ga-2 mt-3">
        <template v-if="detail.capabilities.canEditPlanning">
          <v-btn
            variant="text"
            color="primary"
            prepend-icon="mdi-pencil-outline"
            :disabled="blocked"
            @click="emit('edit')">
            Edit plan
          </v-btn>
          <v-btn variant="text" color="primary" :disabled="blocked" @click="emit('changeCohort')">
            Change cohort
          </v-btn>
        </template>
        <v-btn v-if="recruitmentHref" :to="recruitmentHref" variant="text" color="primary">
          Open RAR
        </v-btn>
        <v-btn v-if="manageEmployee" :to="manageEmployee" variant="text" color="primary">
          Manage employee
        </v-btn>
        <v-btn
          v-if="linkProfileId"
          variant="text"
          color="primary"
          :disabled="blocked"
          @click="emit('linkEmployee')">
          Link to employee
        </v-btn>
      </div>
    </div>
  </details>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { inductionPhaseLabels, isCalendarDate, type InductionDetail } from "@nlistly/shared";
import InductionLifecycleChip from "./InductionLifecycleChip.vue";

const props = defineProps<{
  detail: InductionDetail;
  blocked: boolean;
  recruitmentHref: string | null;
  linkProfileId?: number | null;
  canManagePeople: boolean;
}>();
const emit = defineEmits<{ edit: []; changeCohort: []; linkEmployee: [] }>();

const placement = computed(() =>
  [props.detail.role?.name, props.detail.team?.name].filter(Boolean).join(" · ")
);
const manageEmployee = computed(() => {
  const { source } = props.detail;
  return props.canManagePeople && source.kind === "manual"
    ? { path: "/employees", query: { employeeId: String(source.employeeId) } }
    : null;
});
const calendar = new Intl.DateTimeFormat("en-AU", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
function formatDate(value: string | null) {
  return isCalendarDate(value) ? calendar.format(new Date(value)) : value;
}
const facts = computed(() => {
  const { dates, orgUnit, team, role, discipline, cohort, source } = props.detail;
  return [
    ["Employment start", formatDate(dates.plannedEmploymentStartDate)],
    ["Induction start", formatDate(dates.plannedInductionStartDate)],
    ["Cohort", cohort?.name],
    [
      "Source",
      source.kind === "manual" ? "Manual enrolment" : source.rarLink?.trim() || "Recruitment",
    ],
    ["Department", orgUnit.name],
    ["Planned team", team?.name],
    ["Planned role", role?.name],
    ["Discipline", discipline?.name],
  ] as const;
});
</script>

<style scoped>
.starter-identity,
.starter-details {
  min-width: 0;
  overflow-wrap: anywhere;
}
.starter-details summary::-webkit-details-marker {
  display: none;
}
.starter-details[open] > summary .details-chevron {
  transform: rotate(180deg);
}
.starter-facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem 1rem;
}
@media (min-width: 960px) {
  .starter-facts {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
</style>
