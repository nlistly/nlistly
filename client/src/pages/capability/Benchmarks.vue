<template>
  <section aria-label="Capability benchmarks">
    <h2>Benchmarks</h2>
    <p class="mb-4">Configure analytics for saved job roles.</p>
    <notice-message v-if="!allowed" type="info">
      Existing settings administration authority is required.
    </notice-message>

    <template v-else>
      <loading-indicator v-if="loading" />
      <notice-message v-if="error" type="error">{{ error }}</notice-message>
      <v-autocomplete
        :model-value="roleId"
        :items="roleChoices"
        item-title="label"
        item-value="id"
        :filter-keys="['title']"
        label="Saved job role"
        density="compact"
        variant="outlined"
        :disabled="loading || busy || discardOpen"
        clearable
        no-data-text="No saved job roles found"
        @update:model-value="selectRole" />
      <capability-benchmark-editor
        v-if="roleId"
        :key="roleId"
        :role-id="roleId"
        :requirement-unchanged="true"
        @dirty="dirty = $event"
        @busy="busy = $event" />
    </template>

    <confirm-dialog
      v-model="discardOpen"
      title="Discard unsaved benchmark edits?"
      message="Your benchmark edits will be lost. No benchmark or job role will be saved."
      confirm-label="Discard edits and continue"
      confirm-color="error"
      :disabled="busy"
      @confirm="confirmDiscard"
      @cancel="cancelDiscard" />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { onBeforeRouteLeave } from "vue-router";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import type { AdminData } from "@nlistly/shared";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import { capabilityError } from "@/composables/capability/useCapability";
import CapabilityBenchmarkEditor from "@/components/capability/CapabilityBenchmarkEditor.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";

const { can } = useCurrentUser();
const allowed = computed(() => can("view:settings") && can("manage:settings"));
const roles = ref<AdminData["roles"]>([]);
const roleId = ref<number | null>(null);
const loading = ref(false),
  error = ref("");
const roleChoices = computed(() =>
  roles.value.map((role) => ({
    ...role,
    label: `${role.name} · ${role.title} · ${role.disciplineName ?? "Unknown discipline"} / ${role.competencyName ?? "Unknown qualification"} · #${role.id}`,
  }))
);
const dirty = ref(false),
  busy = ref(false),
  discardOpen = ref(false);
type PendingSwitch =
  { kind: "role"; id: number | null } | { kind: "leave"; resolve: (allowed: boolean) => void };
let pendingSwitch: PendingSwitch | null = null;
function changeRole(id: number | null) {
  dirty.value = false;
  roleId.value = id;
}
function selectRole(value: unknown) {
  if (busy.value || discardOpen.value || value === roleId.value) return;
  if (
    value !== null &&
    !(
      typeof value === "number" &&
      Number.isSafeInteger(value) &&
      roles.value.some((role) => role.id === value)
    )
  )
    return;
  if (!dirty.value) changeRole(value);
  else {
    pendingSwitch = { kind: "role", id: value };
    discardOpen.value = true;
  }
}
function cancelDiscard() {
  const pending = pendingSwitch;
  pendingSwitch = null;
  discardOpen.value = false;
  if (pending?.kind === "leave") pending.resolve(false);
}
function confirmDiscard() {
  if (busy.value) return;
  const pending = pendingSwitch;
  pendingSwitch = null;
  discardOpen.value = false;
  if (pending?.kind === "role") changeRole(pending.id);
  else if (pending?.kind === "leave") pending.resolve(true);
}
onBeforeRouteLeave(() => {
  if (busy.value) return false;
  if (!dirty.value) return true;
  cancelDiscard();
  discardOpen.value = true;
  return new Promise<boolean>((resolve) => {
    pendingSwitch = { kind: "leave", resolve };
  });
});
watch(discardOpen, (open) => {
  if (!open) cancelDiscard();
});
function beforeUnload(event: BeforeUnloadEvent) {
  if (!dirty.value && !busy.value) return;
  event.preventDefault();
  event.returnValue = "";
}
onMounted(() => window.addEventListener("beforeunload", beforeUnload));
onBeforeUnmount(() => {
  cancelDiscard();
  window.removeEventListener("beforeunload", beforeUnload);
});
async function loadRoles() {
  if (!allowed.value || loading.value) return;
  loading.value = true;
  error.value = "";
  try {
    const result = await fetch("/api/admin");
    if (!result.ok) {
      const payload: unknown = await result.json().catch(() => null);
      throw new Error(
        payload &&
          typeof payload === "object" &&
          "error" in payload &&
          typeof payload.error === "string"
          ? payload.error
          : "Unable to load saved job roles. Please retry."
      );
    }
    roles.value = ((await result.json()) as AdminData).roles;
  } catch (cause) {
    error.value =
      cause instanceof TypeError
        ? "Unable to reach saved job roles. Please retry."
        : capabilityError(cause);
  } finally {
    loading.value = false;
  }
}
watch(allowed, loadRoles, { immediate: true });
</script>
