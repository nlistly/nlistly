<template>
  <section class="mt-6" aria-label="Role analytics benchmark">
    <h3>Capability analytics benchmark</h3>
    <v-btn
      v-if="configuration && allowed && signature() !== baseline"
      :disabled="busy"
      @click="seed(configuration)">
      Discard benchmark edits
    </v-btn>
    <notice-message v-if="!allowed" type="info">
      Existing settings administration authority is required.
    </notice-message>
    <notice-message v-else-if="!requirementUnchanged" type="warning">
      Save qualification requirement changes and reopen this role before editing its benchmark.
    </notice-message>
    <template v-else>
      <notice-message v-if="error" type="error">{{ error }}</notice-message>
      <loading-indicator v-if="loading" />
      <template v-if="configuration">
        <p>
          {{
            configuration.state === "configured"
              ? `Pinned framework revision ${configuration.framework.revision} · ${configuration.framework.state}`
              : "Not configured"
          }}
          · Analytics version {{ configuration.version }}
        </p>
        <p v-if="configuration.framework?.state === 'retired'">
          Retired benchmark retained: historical definitions remain pinned. Select a published
          revision explicitly to advance.
        </p>
        <v-select
          :model-value="frameworkId"
          :items="choices"
          item-title="title"
          item-value="id"
          label="Benchmark framework"
          :disabled="busy"
          @update:model-value="selectFramework" />
        <section v-for="setting in draft" :key="setting.criterionId" class="my-4">
          <h4>
            {{ criterionName(setting.criterionId) }}
          </h4>
          <p>
            Criterion definition revision
            {{
              selected?.snapshot.criteria.find((c) => c.criterionId === setting.criterionId)
                ?.criterionRevision
            }}. Unset criticality and depth remain unconfigured, not false or zero.
          </p>
          <v-row class="mb-0">
            <v-col cols="12" md="6">
              <v-select
                v-model="setting.critical"
                :items="criticalChoices"
                item-title="title"
                item-value="value"
                :label="`Criticality · ${criterionName(setting.criterionId)}`"
                :disabled="busy" />
            </v-col>
            <v-col cols="12" md="6">
              <v-text-field
                v-model="setting.depth"
                type="number"
                min="1"
                step="1"
                :label="`Desired recorded depth · ${criterionName(setting.criterionId)}`"
                :disabled="busy"
                clearable />
            </v-col>
          </v-row>
        </section>
        <v-btn color="primary" class="mr-2" :disabled="busy" @click="save(false)">
          Save analytics benchmark
        </v-btn>
        <v-btn
          v-if="configuration.state === 'configured'"
          class="mr-2"
          :disabled="busy"
          @click="unconfigureOpen = true">
          Unconfigure benchmark
        </v-btn>
      </template>
      <v-btn :disabled="busy" @click="compare">Refresh and compare benchmark</v-btn>
      <section v-if="comparison">
        <p>
          Latest analytics version {{ comparison.version }} ·
          {{
            comparison.framework
              ? `Pinned revision ${comparison.framework.revision}`
              : "Not configured"
          }}. Your entered settings are retained.
        </p>
        <v-btn :disabled="busy" @click="adoptVersion">Keep edits using refreshed version</v-btn>
      </section>
    </template>

    <confirm-dialog
      v-model="unconfigureOpen"
      title="Unconfigure this role's analytics benchmark?"
      message="Remove the benchmark binding and all its criterion settings. Qualification eligibility and historic reviews remain unchanged."
      confirm-label="Confirm unconfiguration"
      :error="error"
      :loading="busy"
      @confirm="save(true)" />
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { CapabilityBenchmarkConfiguration, CapabilityBenchmarkInput } from "@nlistly/shared";
import { criterionLabel } from "@nlistly/shared";
import { CapabilityRequestError, capabilityError } from "@/composables/capability/useCapability";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
const props = defineProps<{ roleId: number; requirementUnchanged: boolean }>();
const emit = defineEmits<{ dirty: [value: boolean]; busy: [value: boolean] }>();
const { can } = useCurrentUser();
const allowed = computed(() => can("manage:settings"));
const configuration = ref<CapabilityBenchmarkConfiguration | null>(null),
  comparison = ref<CapabilityBenchmarkConfiguration | null>(null),
  frameworkId = ref<number | null>(null),
  draft = ref<
    Array<{ criterionId: number; critical: boolean | null; depth: string | number | null }>
  >([]);
const loading = ref(false),
  busy = ref(false),
  error = ref(""),
  unconfigureOpen = ref(false),
  baseline = ref("");
const criticalChoices = [
  { title: "Unset · Not configured", value: null },
  { title: "Critical", value: true },
  { title: "Not critical", value: false },
];
const frameworks = computed(() => {
  const rows = [...(configuration.value?.availablePublished ?? [])];
  const pinned = configuration.value?.framework;
  if (pinned && !rows.some((f) => f.id === pinned.id)) rows.unshift(pinned);
  return rows;
});
const choices = computed(() => [
  { id: null, title: "Not configured" },
  ...frameworks.value.map((f) => ({ id: f.id, title: `Revision ${f.revision} · ${f.state}` })),
]);
const selected = computed(() => frameworks.value.find((f) => f.id === frameworkId.value));
const signature = () => JSON.stringify({ frameworkId: frameworkId.value, draft: draft.value });
function criterionName(id: number) {
  const criterion = selected.value?.snapshot.criteria.find((c) => c.criterionId === id);
  return criterion ? criterionLabel(criterion) : String(id);
}
async function request(
  method = "GET",
  body?: CapabilityBenchmarkInput
): Promise<CapabilityBenchmarkConfiguration> {
  let result: Response;
  try {
    result = await fetch(`/api/admin/roles/${props.roleId}/analytics-benchmark`, {
      method,
      ...(body
        ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
        : {}),
    });
  } catch {
    throw new Error("Unable to reach role benchmark configuration. Please retry.");
  }
  if (!result.ok) {
    const payload: unknown = await result.json().catch(() => null);
    const row = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    throw new CapabilityRequestError(
      result.status,
      typeof row.code === "string" ? row.code : "request_failed",
      result.status === 404
        ? "Benchmark configuration is no longer available."
        : typeof row.error === "string"
          ? row.error
          : "Unable to save benchmark configuration."
    );
  }
  return (await result.json()) as CapabilityBenchmarkConfiguration;
}
function seed(value: CapabilityBenchmarkConfiguration) {
  configuration.value = value;
  frameworkId.value = value.framework?.id ?? null;
  draft.value =
    value.framework?.snapshot.criteria.map((c) => {
      const setting = value.settings.find((s) => s.criterionId === c.criterionId);
      return {
        criterionId: c.criterionId,
        critical: setting?.critical ?? null,
        depth: setting?.desiredDepth ?? "",
      };
    }) ?? [];
  baseline.value = signature();
  comparison.value = null;
}
function selectFramework(id: number | null) {
  frameworkId.value = id;
  draft.value =
    frameworks.value
      .find((f) => f.id === id)
      ?.snapshot.criteria.map((c) => ({
        criterionId: c.criterionId,
        critical:
          configuration.value?.framework?.id === id
            ? (configuration.value.settings.find((s) => s.criterionId === c.criterionId)
                ?.critical ?? null)
            : null,
        depth:
          configuration.value?.framework?.id === id
            ? (configuration.value.settings.find((s) => s.criterionId === c.criterionId)
                ?.desiredDepth ?? "")
            : "",
      })) ?? [];
}
async function load() {
  if (!allowed.value || !props.requirementUnchanged) return;
  loading.value = true;
  error.value = "";
  try {
    seed(await request());
  } catch (cause) {
    error.value = capabilityError(cause);
  } finally {
    loading.value = false;
  }
}
async function compare() {
  if (busy.value || !allowed.value || !props.requirementUnchanged) return;
  busy.value = true;
  error.value = "";
  try {
    const value = await request();
    if (!configuration.value) seed(value);
    else comparison.value = value;
  } catch (cause) {
    error.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
function adoptVersion() {
  if (!comparison.value) return;
  configuration.value = comparison.value;
  comparison.value = null;
}
async function save(clear: boolean) {
  if (!configuration.value || busy.value || !allowed.value || !props.requirementUnchanged) return;
  const settings = clear
    ? []
    : draft.value.map((s) => ({
        criterionId: s.criterionId,
        critical: s.critical,
        desiredDepth: s.depth === null || s.depth === "" ? null : Number(s.depth),
      }));
  if (
    settings.some(
      (s) =>
        s.desiredDepth !== null && (!Number.isSafeInteger(s.desiredDepth) || s.desiredDepth <= 0)
    )
  ) {
    error.value = "Desired recorded depth must be unset or a positive whole number.";
    return;
  }
  if (!clear && frameworkId.value !== null && !selected.value) {
    error.value = "Select a published framework for this exact qualification.";
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    await request("PUT", {
      frameworkVersionId: clear ? null : frameworkId.value,
      settings: clear || frameworkId.value === null ? [] : settings,
      version: configuration.value.version,
    });
    const persisted = await request();
    seed(persisted);
    unconfigureOpen.value = false;
  } catch (cause) {
    error.value = capabilityError(cause);
  } finally {
    busy.value = false;
  }
}
watch(
  () => configuration.value !== null && signature() !== baseline.value,
  (value) => emit("dirty", value),
  { immediate: true, flush: "sync" }
);
// Signal before the first await so same-tick navigation cannot unmount a write.
watch(busy, (value) => emit("busy", value), { immediate: true, flush: "sync" });
watch([() => props.roleId, allowed, () => props.requirementUnchanged], load, { immediate: true });
</script>
