<template>
  <v-dialog
    :modelValue="props.modelValue"
    max-width="860"
    @update:modelValue="emit('update:modelValue', $event)">
    <v-card v-if="props.employee">
      <template #title>
        Availability for {{ props.employee.firstName }} {{ props.employee.lastName }}
      </template>
      <v-card-text>
        <loading-indicator v-if="loading" />
        <notice-message type="error" v-else-if="error">{{ error }}</notice-message>
        <template v-else-if="sheet">
          <p class="text-body-medium text-medium-emphasis mb-4">
            {{ summary }}
          </p>
          <work-week-calendar
            :time-zone-label="sheet.timeZoneLabel"
            :week-start="sheet.weekStart"
            :week-end="sheet.weekEnd"
            :hours="sheet.hours"
            :days="sheet.days"
            :cells="sheet.cells"
            :clickable="false"
            :show-week-nav="false"
            empty-text="No availability nominated yet." />
        </template>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn @click="emit('update:modelValue', false)">Close</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { EmployeeAvailability } from "@nlistly/shared";
import {
  employeeAvailabilitySheet,
  type EmployeeAvailabilitySheet,
} from "@/lib/recruitment/weekCalendar";
import WorkWeekCalendar from "@/components/recruitment/WorkWeekCalendar.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";

const props = defineProps<{
  modelValue: boolean;
  employee: { id: number; firstName: string; lastName: string } | null;
}>();

const emit = defineEmits<{ "update:modelValue": [value: boolean] }>();

const loading = ref(false);
const error = ref("");
const availability = ref<EmployeeAvailability | null>(null);

const sheet = computed<EmployeeAvailabilitySheet | null>(() =>
  availability.value ? employeeAvailabilitySheet(availability.value) : null
);

const summary = computed(() => {
  const s = sheet.value;
  if (!s) return "";
  const zone =
    availability.value?.timeZone != null
      ? `shown in ${s.timeZoneLabel} the zone of the location on their employee record`
      : `shown in ${s.timeZoneLabel}. No location is set on their employee record, so the default zone is used`;
  const windows = s.slotCount === 1 ? "1 nominated window" : `${s.slotCount} nominated windows`;
  return `${windows}, ${zone}.`;
});

let requestSequence = 0;
watch(
  () => [props.modelValue, props.employee?.id] as const,
  async ([open, employeeId]) => {
    const sequence = ++requestSequence;
    if (!open || employeeId == null) return;
    loading.value = true;
    error.value = "";
    availability.value = null;
    try {
      const response = await fetch(`/api/employees/${employeeId}/availability`);
      if (!response.ok) {
        throw new Error((await response.json()).error ?? "Unable to load availability.");
      }
      const result = (await response.json()) as EmployeeAvailability;
      if (sequence === requestSequence) availability.value = result;
    } catch (caught) {
      if (sequence === requestSequence)
        error.value = caught instanceof Error ? caught.message : "Unable to load availability.";
    } finally {
      if (sequence === requestSequence) loading.value = false;
    }
  },
  { immediate: true }
);
</script>
