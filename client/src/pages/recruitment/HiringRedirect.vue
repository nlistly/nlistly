<template>
  <notice-message v-if="error" type="error">{{ error }}</notice-message>
  <loading-indicator v-else />
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";

const route = useRoute();
const router = useRouter();
const { user } = useCurrentUser();
const error = ref("");
let generation = 0;

const validId = (value: unknown) =>
  typeof value === "string" &&
  /^[1-9][0-9]{0,9}$/.test(value) &&
  Number(value) > 0 &&
  Number(value) <= Number.MAX_SAFE_INTEGER;

watch(
  [() => route.params.rarId, () => route.params.applicantId, user],
  async () => {
    const visit = ++generation;
    error.value = "";
    try {
      // Defer until the route that mounts this scoped offer lookup has rendered.
      await nextTick();
      if (visit !== generation) return;

      const id = route.params.applicantId;
      if (!validId(id)) throw new Error("A valid applicant is required.");

      const response = await fetch(`/api/applicants/${id}/offer`);
      const body = await response.json();

      if (visit !== generation) return;

      if (!response.ok) throw new Error(body.error ?? "Offer not found.");

      await router.replace({
        path: `/hiring-decisions/${body.rarId}`,
        query: { ...route.query, applicantId: String(id) },
        hash: route.hash,
      });
    } catch (e) {
      if (visit === generation)
        error.value = e instanceof Error ? e.message : "Unable to open hiring decisions.";
    }
  },
  { immediate: true, flush: "sync" }
);

onBeforeUnmount(() => {
  ++generation;
});
</script>
