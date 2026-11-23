<template>
  <v-btn size="small" color="secondary" :loading="loading" :disabled="disabled" @click="download">
    <v-icon class="mr-1">mdi-download</v-icon>
    Outlook
  </v-btn>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { interviewCalendarText, type InterviewCalendar } from "@nlistly/shared";

const props = withDefaults(defineProps<{ interviewId: number; disabled?: boolean }>(), {
  disabled: false,
});
const loading = ref(false);
let generation = 0;

watch(
  () => props.interviewId,
  () => {
    generation++;
    loading.value = false;
  },
  { flush: "sync" }
);

onBeforeUnmount(() => {
  generation++;
});

async function download() {
  if (loading.value || props.disabled) return;
  const request = ++generation;
  const interviewId = props.interviewId;
  loading.value = true;
  try {
    const response = await fetch(`/api/interviews/${interviewId}/calendar`);
    const result = await response.json();
    if (request !== generation) return;
    if (!response.ok)
      throw new Error(typeof result.error === "string" ? result.error : "Unable to download.");
    const text = interviewCalendarText(result as InterviewCalendar, window.location.origin);
    const url = URL.createObjectURL(new Blob([text], { type: "text/calendar;charset=utf-8" }));
    try {
      const link = document.createElement("a");
      link.href = url;
      link.download = `nlistly-interview-${interviewId}.ics`;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    }
  } catch (cause) {
    if (request === generation) console.error("Unable to download interview calendar.", cause);
  } finally {
    if (request === generation) loading.value = false;
  }
}
</script>
