<template>
  <loading-indicator v-if="loading" />
  <notice-message v-else-if="loadError" type="error">{{ loadError }}</notice-message>

  <v-card v-else>
    <v-card-text>
      <p class="mb-6">Click the hours you are free to sit on an interview panel each week.</p>

      <notice-message type="error" v-if="problem">{{ problem }}</notice-message>

      <work-week-calendar
        v-if="gridHours.length > 0"
        :time-zone-label="zoneLabel"
        :week-start="weekStart"
        :week-end="weekEnd"
        :hours="gridHours"
        :days="gridDays"
        :cells="cells"
        clickable
        :show-week-nav="false"
        :legend="[{ swatch: 'plenty', label: 'You are available' }]"
        @pick="toggleCell" />
      <p class="mb-4" v-else>
        No hours to offer. Your location's business hours have not been set.
      </p>
    </v-card-text>

    <v-card-actions class="px-4 py-3 ga-3 border-t">
      <span
        class="text-body-small"
        v-if="status"
        :class="statusIsError ? 'text-error' : 'text-medium-emphasis'">
        {{ status }}
      </span>
      <v-spacer />
      <v-btn color="secondary" :loading="saving" @click="save">Save</v-btn>
    </v-card-actions>
  </v-card>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { EmployeeAvailability } from "@nlistly/shared";
import { DEFAULT_TIME_ZONE, weeklySlotsError } from "@nlistly/shared";
import {
  calendarCellKey,
  isoDate,
  mondayOf,
  type WorkWeekCell,
} from "@/lib/recruitment/weekCalendar";
import WorkWeekCalendar from "@/components/recruitment/WorkWeekCalendar.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";

const loading = ref(true);
const loadError = ref("");
const saving = ref(false);
const status = ref("");
const statusIsError = ref(false);

const picked = ref<Set<string>>(new Set());
const timeZone = ref<string | null>(null);
const businessHours = ref<{ opensAt: string; closesAt: string } | null>(null);

const monday = mondayOf(new Date());
const weekStart = isoDate(monday);
const weekEnd = isoDate(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 4));

const gridDays = computed(() =>
  [0, 1, 2, 3, 4].map((offset) => {
    const date = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + offset);
    return { date: isoDate(date) };
  })
);

const gridHours = computed(() => {
  const opens = businessHours.value?.opensAt ?? "09:00:00";
  const closes = businessHours.value?.closesAt ?? "17:00:00";
  const firstHour = Number(opens.split(":")[0] ?? 9);
  const [closeHours = 17, closeMinutes = 0] = closes.split(":").map(Number);
  const lastHour = closeHours + (closeMinutes > 0 ? 1 : 0);
  const rows: string[] = [];
  for (let hour = firstHour; hour < lastHour; hour += 1) {
    rows.push(`${String(hour).padStart(2, "0")}:00`);
  }
  return rows;
});

const zoneLabel = computed(() => timeZone.value ?? DEFAULT_TIME_ZONE);

const cells = computed<Record<string, WorkWeekCell>>(() => {
  const result: Record<string, WorkWeekCell> = {};
  for (const day of gridDays.value) {
    for (const hour of gridHours.value) {
      const key = calendarCellKey(day.date, hour);
      result[key] = picked.value.has(key)
        ? { state: "plenty", title: `${hour}: you are available` }
        : { state: "none", title: `${hour}: not available` };
    }
  }
  return result;
});

function toggleCell(key: string) {
  const next = new Set(picked.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  picked.value = next;
  status.value = "";
}

/** Merge adjacent hours into API slots with exclusive end times. */
function payloadSlots(): Array<{ weekday: number; startTime: string; endTime: string }> {
  const byWeekday = new Map<number, number[]>();
  for (const key of picked.value) {
    const [date, hour] = key.split("#");
    if (!date || !hour) continue;
    const weekday = ((new Date(`${date}T12:00:00`).getDay() + 6) % 7) + 1;
    const hours = byWeekday.get(weekday) ?? [];
    hours.push(Number(hour.split(":")[0]));
    byWeekday.set(weekday, hours);
  }
  const slots: Array<{ weekday: number; startTime: string; endTime: string }> = [];
  for (const [weekday, hours] of [...byWeekday.entries()].sort((a, b) => a[0] - b[0])) {
    const sorted = [...hours].sort((a, b) => a - b);
    let runStart = sorted[0];
    for (let i = 0; i < sorted.length; i += 1) {
      const current = sorted[i]!;
      const next = sorted[i + 1];
      if (next !== current + 1) {
        slots.push({
          weekday,
          startTime: `${String(runStart!).padStart(2, "0")}:00:00`,
          endTime: `${String(current + 1).padStart(2, "0")}:00:00`,
        });
        runStart = next;
      }
    }
  }
  return slots;
}

const problem = computed(() => weeklySlotsError(payloadSlots()));

function adopt(week: EmployeeAvailability) {
  timeZone.value = week.timeZone;
  businessHours.value = week.businessHours;
  const next = new Set<string>();
  const mondayDate = mondayOf(new Date());
  for (const slot of week.slots) {
    const date = new Date(
      mondayDate.getFullYear(),
      mondayDate.getMonth(),
      mondayDate.getDate() + slot.weekday - 1
    );
    const dateKey = isoDate(date);
    const startHour = Number(slot.startTime.split(":")[0]);
    const [endHours = 0, endMinutes = 0] = slot.endTime.split(":").map(Number);
    const lastHour = endHours + (endMinutes > 0 ? 1 : 0);
    for (let hour = startHour; hour < lastHour; hour += 1) {
      next.add(calendarCellKey(dateKey, `${String(hour).padStart(2, "0")}:00`));
    }
  }
  picked.value = next;
}

async function load() {
  const response = await fetch("/api/me/availability");
  if (!response.ok) {
    throw new Error((await response.json()).error ?? "Unable to load your availability.");
  }
  adopt(await response.json());
}

async function save() {
  if (problem.value) {
    status.value = "";
    return;
  }
  saving.value = true;
  status.value = "";
  statusIsError.value = false;
  try {
    const response = await fetch("/api/me/availability", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slots: payloadSlots() }),
    });
    if (!response.ok) {
      status.value = (await response.json()).error ?? "Unable to save your availability.";
      statusIsError.value = true;
      return;
    }
    adopt(await response.json());
    status.value = "Saved.";
  } catch (error) {
    status.value = error instanceof Error ? error.message : "Unable to save your availability.";
    statusIsError.value = true;
  } finally {
    saving.value = false;
  }
}

onMounted(async () => {
  try {
    await load();
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : "Unable to load your availability.";
  } finally {
    loading.value = false;
  }
});
</script>
