<template>
  <PageHeader
    title="Feedback &amp; suggestions"
    subtitle="Feedback submitted by users across the application." />
  <v-alert v-if="error" type="error" class="mb-4">
    {{ error }}
    <v-btn variant="text" @click="load">Retry</v-btn>
  </v-alert>
  <LoadingIndicator v-if="loading" />
  <v-card v-else>
    <v-card-text>
      <v-text-field
        v-model="search"
        label="Search feedback"
        variant="outlined"
        density="compact"
        clearable
        hide-details />
      <p class="text-body-medium text-medium-emphasis mt-3">
        Showing {{ filtered.length }} of {{ reports.length }} feedback items
      </p>
    </v-card-text>
    <v-data-table
      v-model:sort-by="sortBy"
      :headers="headers"
      :items="filtered"
      :items-per-page="10"
      item-value="id"
      hover>
      <template #[`item.createdAt`]="{ item }">
        <span
          class="text-no-wrap"
          :title="`Context captured ${feedbackDateLabel(item.capturedAt)}`">
          {{ feedbackDateLabel(item.createdAt) }}
        </span>
      </template>
      <template #[`item.pagePath`]="{ item }">
        <span class="text-break">{{ item.pagePath }}</span>
      </template>
      <template #[`item.themeName`]="{ item }">
        {{ feedbackThemeLabel(item.themeName, item.themeMode) }}
      </template>
      <template #[`item.notes`]="{ item }">
        <div class="feedback-notes py-2">{{ item.notes }}</div>
      </template>
      <template #[`item.actions`]="{ item }">
        <v-btn
          size="small"
          variant="text"
          color="error"
          :aria-label="`Delete feedback from ${item.submitterName}`"
          @click="requestDelete(item)">
          Delete
        </v-btn>
      </template>
      <template #no-data>
        <div class="text-center py-8">
          {{ search ? "No matching feedback." : "No feedback has been submitted." }}
        </div>
      </template>
    </v-data-table>
  </v-card>
  <ConfirmDialog
    v-model="confirmOpen"
    title="Delete this feedback?"
    message="This permanently removes the submitted feedback."
    confirm-label="Delete feedback"
    confirm-color="error"
    :loading="deleting"
    :error="deleteError"
    @confirm="remove" />
</template>
<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { UserFeedback } from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import { feedbackDateLabel, feedbackThemeLabel } from "@/lib/platform/feedback";
const reports = ref<UserFeedback[]>([]);
const loading = ref(true),
  error = ref("");
const search = ref("");
const sortBy = ref<Array<{ key: string; order: "asc" | "desc" }>>([
  { key: "createdAt", order: "desc" },
]);
const headers = [
  { title: "User", key: "submitterName" },
  { title: "Submitted", key: "createdAt" },
  { title: "Page", key: "pagePath" },
  { title: "Theme", key: "themeName" },
  { title: "Notes", key: "notes" },
  { title: "", key: "actions", sortable: false },
];
const filtered = computed(() => {
  const needle = (search.value ?? "").trim().toLocaleLowerCase();
  return reports.value.filter((item) =>
    [
      item.submitterName,
      item.notes,
      item.pagePath,
      feedbackThemeLabel(item.themeName, item.themeMode),
      feedbackDateLabel(item.createdAt),
    ].some((value) => value.toLocaleLowerCase().includes(needle))
  );
});
const confirmOpen = ref(false),
  deleting = ref(false),
  deleteError = ref("");
const pendingId = ref<number | null>(null);
async function load() {
  loading.value = true;
  error.value = "";
  try {
    const response = await fetch("/api/admin/feedback");
    if (!response.ok) throw new Error("Unable to load feedback.");
    reports.value = await response.json();
  } catch (e) {
    error.value = e instanceof Error ? e.message : "Unable to load feedback.";
  } finally {
    loading.value = false;
  }
}
function requestDelete(item: UserFeedback) {
  if (deleting.value) return;
  pendingId.value = item.id;
  deleteError.value = "";
  confirmOpen.value = true;
}
async function remove() {
  if (deleting.value || pendingId.value === null) return;
  const id = pendingId.value;
  deleting.value = true;
  deleteError.value = "";
  try {
    const response = await fetch(`/api/admin/feedback/${id}`, { method: "DELETE" });
    if (!response.ok) {
      const body = await response.json();
      throw new Error(body.error ?? "Unable to delete feedback.");
    }
    reports.value = reports.value.filter((item) => item.id !== id);
    confirmOpen.value = false;
    pendingId.value = null;
  } catch (e) {
    deleteError.value = e instanceof Error ? e.message : "Unable to delete feedback.";
  } finally {
    deleting.value = false;
  }
}
onMounted(load);
</script>
<style scoped>
.feedback-notes {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  min-width: 200px;
}
</style>
