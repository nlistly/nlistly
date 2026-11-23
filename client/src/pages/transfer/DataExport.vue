<template>
  <page-header title="Data export" subtitle="Download a sensitive full backup of nlistly data." />
  <notice-message v-if="pageError" type="error">{{ pageError }}</notice-message>
  <notice-message v-if="successMessage" type="success">{{ successMessage }}</notice-message>
  <v-card v-if="canExport" class="mt-6">
    <template #title>Export all nlistly data</template>
    <v-card-text>
      <p class="export-copy mb-5">
        Download a ZIP containing one UTF-8 CSV per database table: requisitions, applicants,
        employees, reference data, interviews, panel notes and scores, review decisions and the full
        audit history. Empty tables are included with their headers, and a manifest lists each
        file's row count. This includes private capability assessments and evidence, drafts,
        development actions and mobility interests. This is an audited administrator data-custodian
        privilege, not ordinary review access. Keep the downloaded archive private and restrict its
        storage and recipients.
      </p>
      <v-btn
        color="primary"
        size="large"
        prepend-icon="mdi-database-export-outline"
        :loading="exporting"
        @click="exportAll">
        Export all data
      </v-btn>
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser.js";

const { can } = useCurrentUser();
const canExport = computed(() => can("export:data"));
const exporting = ref(false);
const pageError = ref("");
const successMessage = ref("");

async function errorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string };
    return body.error ?? fallback;
  } catch {
    return fallback;
  }
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function exportAll() {
  if (!canExport.value) return;
  exporting.value = true;
  pageError.value = "";
  successMessage.value = "";
  try {
    const response = await fetch("/api/data-transfer/export");
    if (!response.ok)
      throw new Error(await errorMessage(response, "Unable to export nlistly data."));
    saveBlob(await response.blob(), `nlistly-export-${new Date().toISOString().slice(0, 10)}.zip`);
    successMessage.value = "The complete CSV export has been downloaded.";
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : "Unable to export nlistly data.";
  } finally {
    exporting.value = false;
  }
}
</script>

<style scoped>
.export-copy {
  max-width: 850px;
}
</style>
