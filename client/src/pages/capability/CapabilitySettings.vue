<template>
  <section class="capability-workspace" aria-label="Capability settings">
    <page-header
      title="Capability settings"
      subtitle="Organisation scales, appointments, role benchmarks and skills catalogue" />
    <notice-message v-if="!allowed" type="info">
      Settings administration authority is required.
    </notice-message>
    <template v-else>
      <loading-indicator v-if="loading && !context" />
      <notice-message v-if="error" type="error">{{ error }}</notice-message>
      <template v-if="context">
        <v-tabs
          :model-value="section"
          color="primary"
          density="comfortable"
          show-arrows
          class="mb-6"
          aria-label="Capability settings sections">
          <v-tab value="appointments" to="/admin/capability" exact>Scales and appointments</v-tab>
          <v-tab value="benchmarks" to="/admin/capability/benchmarks" exact>Role benchmarks</v-tab>
          <v-tab value="skills" to="/admin/capability/skills" exact>Skills catalogue</v-tab>
        </v-tabs>
        <router-view />
      </template>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, watch } from "vue";
import { useRoute } from "vue-router";
import "@/styles/capability.css";
import PageHeader from "@/components/common/PageHeader.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import { provideCapability } from "@/composables/capability/useCapability";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";

const route = useRoute();
const { user, can } = useCurrentUser();
const allowed = computed(() => can("manage:settings"));
const { context, loading, error, refreshContext } = provideCapability();
const section = computed(() =>
  route.path.endsWith("/skills")
    ? "skills"
    : route.path.endsWith("/benchmarks")
      ? "benchmarks"
      : "appointments"
);
watch(
  [
    () => route.path,
    () => user.value?.username,
    () => user.value?.employeeId,
    () => user.value?.role,
  ],
  () => {
    if (allowed.value) void refreshContext();
  },
  { immediate: true }
);
</script>
