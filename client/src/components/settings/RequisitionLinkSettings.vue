<template>
  <v-card>
    <template #title>General settings</template>
    <loading-indicator v-if="loading" />
    <v-form v-else @submit.prevent="save">
      <v-card-text>
        <notice-message v-if="error" type="error">{{ error }}</notice-message>
        <v-row>
          <v-col cols="12" md="6">
            <v-text-field
              v-model="form.rar"
              label="RAR link template"
              :maxlength="2048"
              hint="Include {#RAR}, for example https://example.domain.com/some/page/{#RAR}"
              persistent-hint
              :disabled="saving" />
          </v-col>
          <v-col cols="12" md="6">
            <v-text-field
              v-model="form.req"
              label="REQ link template"
              :maxlength="2048"
              hint="Include {#REQ}, for example https://example.domain.com/page?req={#REQ}"
              persistent-hint
              :disabled="saving" />
          </v-col>
        </v-row>
      </v-card-text>
      <v-card-actions class="px-4 pb-4">
        <span role="status" aria-live="polite">{{ saving ? "Saving…" : status }}</span>
        <v-spacer />
        <v-btn color="primary" type="submit" :loading="saving" :disabled="!loaded">Save</v-btn>
        <v-btn v-if="!loaded" class="ml-2" @click="load">Retry</v-btn>
      </v-card-actions>
    </v-form>
  </v-card>
</template>

<script setup lang="ts">
import { onMounted, ref } from "vue";
import { requisitionTemplateError, type RequisitionLinkSettings } from "@nlistly/shared";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
const form = ref({ rar: "", req: "" });
const version = ref(1);
const loaded = ref(false);
const loading = ref(true);
const saving = ref(false);
const error = ref("");
const status = ref("");
function adopt(settings: RequisitionLinkSettings) {
  form.value.rar = settings.rar ?? "";
  form.value.req = settings.req ?? "";
  version.value = settings.version;
  loaded.value = true;
}
async function load() {
  loading.value = true;
  error.value = "";
  try {
    const response = await fetch("/api/admin/requisition-links");
    if (!response.ok) throw new Error("Unable to load requisition link settings.");
    adopt((await response.json()) as RequisitionLinkSettings);
  } catch (cause) {
    error.value =
      cause instanceof Error ? cause.message : "Unable to load requisition link settings.";
  } finally {
    loading.value = false;
  }
}
async function save() {
  if (saving.value || !loaded.value) return;
  error.value = "";
  status.value = "";
  const rar = form.value.rar.trim() || null;
  const req = form.value.req.trim() || null;
  const validation = requisitionTemplateError(rar, "rar") ?? requisitionTemplateError(req, "req");
  if (validation) {
    error.value = validation;
    return;
  }
  saving.value = true;
  try {
    const response = await fetch("/api/admin/requisition-links", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rar, req, version: version.value }),
    });
    const result = await response.json();
    if (!response.ok)
      throw new Error(
        typeof result.error === "string" ? result.error : "Unable to save link templates."
      );
    adopt(result as RequisitionLinkSettings);
    status.value = "Link templates saved";
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : "Unable to save link templates.";
  } finally {
    saving.value = false;
  }
}
onMounted(load);
</script>

<style scoped>
a {
  color: rgb(var(--v-theme-primary));
  overflow-wrap: anywhere;
}
</style>
