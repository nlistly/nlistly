<template>
  <v-dialog
    :model-value="modelValue"
    @update:model-value="close"
    max-width="720"
    :persistent="submitting">
    <v-card>
      <v-card-title>Feedback &amp; Suggestions</v-card-title>
      <v-card-text>
        <dl class="mb-4">
          <dt class="font-weight-bold">Your name</dt>
          <dd class="mb-2">{{ context.name }}</dd>
          <dt class="font-weight-bold">Date and time</dt>
          <dd data-test="feedback-time" class="mb-2">{{ feedbackDateLabel(capturedAt) }}</dd>
          <dt class="font-weight-bold">Page</dt>
          <dd class="mb-2 text-break">{{ context.pagePath }}</dd>
          <dt class="font-weight-bold">Theme</dt>
          <dd>{{ feedbackThemeLabel(context.themeName, context.themeMode) }}</dd>
        </dl>
        <p class="text-body-small text-medium-emphasis mb-4">
          Feedback is visible to administrators. Please do not include passwords or other sensitive
          information.
        </p>
        <v-alert v-if="error" type="error" class="mb-4">{{ error }}</v-alert>
        <v-textarea
          v-model="notes"
          label="Feedback"
          :maxlength="FEEDBACK_MAX_NOTES"
          :counter="FEEDBACK_MAX_NOTES"
          rows="6"
          auto-grow
          :disabled="submitting"
          autofocus />
      </v-card-text>
      <v-card-actions class="px-4 pb-4">
        <v-spacer />
        <v-btn :disabled="submitting" @click="close(false)">Cancel</v-btn>
        <v-btn
          data-test="submit-feedback"
          color="primary"
          :disabled="!notes.trim() || submitting"
          @click="requestSubmit">
          Submit
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
  <ConfirmDialog
    :model-value="confirmOpen"
    @update:model-value="
      (value) => {
        if (!submitting) confirmOpen = value;
      }
    "
    title="Submit your feedback?"
    message="Your notes and the displayed context will be sent to administrators."
    confirm-label="Submit feedback"
    :loading="submitting"
    :error="error"
    @confirm="submit" />
</template>

<script setup lang="ts">
import { ref } from "vue";
import { FEEDBACK_MAX_NOTES, feedbackInputError, type FeedbackInput } from "@nlistly/shared";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import {
  feedbackDateLabel,
  feedbackThemeLabel,
  type FeedbackContext,
} from "@/lib/platform/feedback";
const props = defineProps<{ modelValue: boolean; context: FeedbackContext }>();
const emit = defineEmits<{ "update:modelValue": [value: boolean]; submitted: [] }>();
const capturedAt = new Date().toISOString();
const submissionId = crypto.randomUUID();
const notes = ref("");
const error = ref("");
const confirmOpen = ref(false);
const submitting = ref(false);
const pending = ref<FeedbackInput | null>(null);
function close(value: boolean) {
  if (!submitting.value) emit("update:modelValue", value);
}
function requestSubmit() {
  const input: FeedbackInput = {
    submissionId,
    notes: notes.value.trim(),
    pagePath: props.context.pagePath,
    themeName: props.context.themeName,
    themeMode: props.context.themeMode,
    capturedAt,
  };
  error.value = feedbackInputError(input) ?? "";
  if (error.value) return;
  pending.value = input;
  confirmOpen.value = true;
}
async function submit() {
  if (submitting.value || !pending.value) return;
  submitting.value = true;
  error.value = "";
  try {
    const response = await fetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pending.value),
    });
    if (!response.ok) {
      const body = await response.json();
      throw new Error(body.error ?? "Unable to submit feedback.");
    }
    notes.value = "";
    pending.value = null;
    confirmOpen.value = false;
    emit("submitted");
    emit("update:modelValue", false);
  } catch (e) {
    error.value = e instanceof Error ? e.message : "Unable to submit feedback.";
  } finally {
    submitting.value = false;
  }
}
</script>
