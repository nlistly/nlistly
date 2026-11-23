<template>
  <div :class="{ 'calendar--clickable': props.clickable }">
    <div class="d-flex align-center ga-2 mb-2" v-if="props.showWeekNav">
      <v-btn
        size="small"
        variant="text"
        icon="mdi-chevron-left"
        :disabled="props.loading"
        aria-label="Previous week"
        @click="emit('step', -1)" />
      <span class="font-weight-bold text-no-wrap" data-test="calendar-range">{{ rangeLabel }}</span>
      <v-btn
        size="small"
        variant="text"
        icon="mdi-chevron-right"
        :disabled="props.loading"
        aria-label="Next week"
        @click="emit('step', 1)" />
      <v-btn
        size="small"
        variant="text"
        class="ml-1"
        :disabled="props.loading"
        @click="emit('today')">
        This week
      </v-btn>
      <v-spacer />
      <span
        class="d-inline-flex align-center ga-2 text-body-small text-medium-emphasis"
        v-if="props.legend.length > 0">
        <template v-for="entry in props.legend" :key="entry.label">
          <span class="calendar-swatch" :class="`calendar-swatch--${entry.swatch}`" />
          <span>{{ entry.label }}</span>
        </template>
      </span>
    </div>

    <table class="calendar-grid" v-if="props.hours.length > 0">
      <thead>
        <tr>
          <th data-test="calendar-hour-head">{{ props.timeZoneLabel }}</th>
          <th v-for="day in props.days" :key="day.date">{{ calendarDayHeading(day.date) }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="hour in props.hours" :key="hour">
          <th data-test="calendar-hour-head">{{ hour }}</th>
          <td
            v-for="day in props.days"
            :key="calendarCellKey(day.date, hour)"
            class="calendar-cell border"
            :class="[
              `calendar-cell--${cellFor(day.date, hour).state}`,
              { 'calendar-cell--picked': props.selectedKey === calendarCellKey(day.date, hour) },
            ]"
            :title="cellFor(day.date, hour).title"
            @click="onPick(day.date, hour)">
            <span
              class="text-body-medium font-weight-bold"
              v-if="(cellFor(day.date, hour).count ?? 0) > 0">
              {{ cellFor(day.date, hour).count }}
            </span>
          </td>
        </tr>
      </tbody>
    </table>
    <p class="text-body-small text-medium-emphasis" v-else-if="!props.loading && props.emptyText">
      {{ props.emptyText }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import {
  calendarCellKey,
  calendarDayHeading,
  calendarDateLabel,
  type WorkWeekCell,
  type WorkWeekDay,
} from "@/lib/recruitment/weekCalendar";

const props = withDefaults(
  defineProps<{
    /** Time zone of the displayed wall-clock hours. */
    timeZoneLabel: string;
    weekStart: string | null;
    weekEnd: string | null;
    hours: string[];
    days: WorkWeekDay[];
    cells: Record<string, WorkWeekCell>;
    selectedKey?: string | null;

    clickable?: boolean;
    loading?: boolean;

    emptyText?: string;

    showWeekNav?: boolean;
    legend?: Array<{ swatch: "single" | "plenty"; label: string }>;
  }>(),
  {
    selectedKey: null,
    clickable: true,
    loading: false,
    emptyText: "",
    showWeekNav: true,
    legend: () => [
      { swatch: "plenty", label: "2+ available" },
      { swatch: "single", label: "1 available" },
    ],
  }
);

const emit = defineEmits<{
  pick: [key: string];
  step: [direction: number];
  today: [];
}>();

const rangeLabel = computed(() =>
  props.weekStart && props.weekEnd
    ? `${calendarDateLabel(props.weekStart)} – ${calendarDateLabel(props.weekEnd)}`
    : ""
);

function cellFor(date: string, hour: string): WorkWeekCell {
  return props.cells[calendarCellKey(date, hour)] ?? { state: "none", title: "" };
}

function onPick(date: string, hour: string) {
  if (!props.clickable) return;
  emit("pick", calendarCellKey(date, hour));
}
</script>

<style scoped>
.calendar-swatch {
  display: inline-block;
  width: 14px;
  height: 14px;
}

.calendar-grid {
  width: 100%;
  border-collapse: separate;
  border-spacing: 4px;
}

.calendar-grid th {
  font-size: 0.78rem;
  font-weight: 600;
  text-align: center;
  padding: 2px 4px;
}

.calendar-grid thead th:first-child {
  text-align: right;
}

.calendar-cell {
  min-width: 84px;
  height: 34px;
  padding: 0;
  text-align: center;
  vertical-align: middle;
  cursor: default;
}

.calendar-swatch--plenty,
.calendar-cell--plenty {
  background: rgba(var(--v-theme-success), 0.25);
}

.calendar-swatch--single,
.calendar-cell--single {
  background: rgba(var(--v-theme-warning), 0.25);
}

.calendar--clickable .calendar-cell {
  cursor: pointer;
}

.calendar-cell--picked {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: -2px;
}
</style>
