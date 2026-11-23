<template>
  <PageHeader
    title="Menu configuration"
    subtitle="Arrange the main menu for everyone. Existing page permissions still apply." />
  <v-alert v-if="error" type="error" class="mb-4">{{ error }}</v-alert>
  <v-alert v-if="saved" type="success" class="mb-4">Menu saved.</v-alert>
  <v-card :loading="loading">
    <v-card-text>
      <p class="text-body-medium text-medium-emphasis mb-4">
        User page and logout are fixed and cannot be changed here. Disabled groups hide all their
        children. Menu visibility does not change page access. This editor remains available at
        /admin/menu if its menu entry is hidden.
      </p>
      <div class="d-flex align-start ga-3 mb-4">
        <v-text-field
          v-model="newGroupName"
          data-test="new-group-name"
          label="New group name"
          maxlength="80"
          hide-details
          variant="outlined"
          density="compact"
          :disabled="loading || saving || !loaded" />
        <v-btn
          data-test="add-group"
          :disabled="!newGroupName.trim() || loading || saving || !loaded"
          @click="addGroup">
          Add group
        </v-btn>
      </div>
      <div
        v-for="row in loaded ? rows : []"
        :key="row.node.id"
        :data-node="row.node.id"
        class="d-flex align-center flex-wrap ga-3 py-2 border-b"
        :style="{ paddingLeft: `${row.depth * 24}px` }">
        <v-text-field
          v-if="row.node.kind === 'group'"
          v-model="row.node.title"
          :aria-label="`Name for ${title(row.node)}`"
          label="Group name"
          maxlength="80"
          hide-details
          variant="outlined"
          density="compact"
          class="menu-label"
          :disabled="saving" />
        <span v-else class="menu-label text-body-large">{{ title(row.node) }}</span>
        <v-autocomplete
          v-if="row.node.kind === 'group'"
          :model-value="row.node.icon ?? 'mdi-folder-outline'"
          @update:model-value="row.node.icon = $event"
          :items="MENU_GROUP_ICONS"
          :prepend-inner-icon="row.node.icon ?? 'mdi-folder-outline'"
          :aria-label="`Icon for ${title(row.node)}`"
          label="Group icon"
          hide-details
          variant="outlined"
          density="compact"
          class="menu-parent"
          :disabled="saving">
          <template #item="{ props, item }">
            <v-list-item v-bind="props" :prepend-icon="item.value" />
          </template>
        </v-autocomplete>
        <v-switch
          v-if="row.node.kind === 'group'"
          :model-value="row.node.expanded ?? false"
          @update:model-value="row.node.expanded = $event === true"
          :aria-label="`Expand ${title(row.node)} by default`"
          label="Expanded by default"
          color="primary"
          hide-details
          density="compact"
          :disabled="saving" />
        <v-select
          :model-value="row.node.parentId"
          @update:model-value="setParent(row.node, $event)"
          :items="parents(row.node)"
          :aria-label="`Group for ${title(row.node)}`"
          label="Parent group"
          hide-details
          variant="outlined"
          density="compact"
          class="menu-parent"
          :disabled="saving" />
        <v-switch
          v-model="row.node.enabled"
          :aria-label="`Show ${title(row.node)}`"
          label="Enabled"
          color="primary"
          hide-details
          density="compact"
          :disabled="saving" />
        <v-btn
          icon="mdi-arrow-up"
          size="small"
          variant="text"
          :aria-label="`Move ${title(row.node)} up`"
          :disabled="saving || !canMove(row.node, -1)"
          @click="move(row.node, -1)" />
        <v-btn
          icon="mdi-arrow-down"
          size="small"
          variant="text"
          :aria-label="`Move ${title(row.node)} down`"
          :disabled="saving || !canMove(row.node, 1)"
          @click="move(row.node, 1)" />
        <v-btn
          v-if="row.node.kind === 'group'"
          icon="mdi-delete-outline"
          size="small"
          variant="text"
          :aria-label="`Remove ${title(row.node)}`"
          :disabled="saving"
          @click="removeGroup(row.node)" />
      </div>
    </v-card-text>
    <v-card-actions class="pa-4 ga-2">
      <v-btn
        data-test="save-menu"
        color="primary"
        variant="flat"
        :loading="saving"
        :disabled="loading || !loaded || !!validationError"
        @click="save">
        Save menu
      </v-btn>
      <v-btn :disabled="saving || loading || preparingReset" @click="load">Reload</v-btn>
      <v-btn
        :disabled="saving || loading || preparingReset"
        :loading="preparingReset"
        @click="restoreDefaults">
        Restore defaults
      </v-btn>
      <span v-if="validationError && !loading" class="text-error">{{ validationError }}</span>
    </v-card-actions>
  </v-card>
  <confirm-dialog
    v-model="showResetConfirm"
    title="Restore the default menu?"
    message="This replaces the saved menu for everyone. Customized groups, ordering and visibility will be replaced with the defaults."
    confirm-label="Restore defaults"
    :loading="saving"
    :persistent="saving"
    :error="resetError"
    @confirm="confirmReset" />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  MENU_PAGES,
  MENU_GROUP_ICONS,
  defaultMenuSettings,
  menuSettingsError,
  type MenuNode,
} from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import { useMenuSettings } from "@/composables/platform/useMenuSettings";
const menu = useMenuSettings();
const draft = ref(defaultMenuSettings());
const loading = ref(true);
const loaded = ref(false);
const saving = ref(false);
const error = ref("");
const saved = ref(false);
const preparingReset = ref(false);
const resetVersion = ref<number | null>(null);
const resetConfirmOpen = ref(false);
const resetError = ref("");
let generation = 0;
const showResetConfirm = computed({
  get: () => resetConfirmOpen.value,
  set: (value) => {
    if (!saving.value) {
      resetConfirmOpen.value = value;
      if (!value) resetVersion.value = null;
    }
  },
});
onBeforeUnmount(() => {
  generation++;
});
watch(
  draft,
  () => {
    saved.value = false;
  },
  { deep: true, flush: "sync" }
);
const newGroupName = ref("");
const validationError = computed(() => menuSettingsError(draft.value));
const rows = computed(() => {
  const result: Array<{ node: MenuNode; depth: number }> = [];
  function walk(parent: string | null, depth: number) {
    for (const node of draft.value.nodes.filter((n) => n.parentId === parent)) {
      result.push({ node, depth });
      if (node.kind === "group") walk(node.id, depth + 1);
    }
  }
  walk(null, 0);
  return result;
});
function title(node: MenuNode) {
  return node.kind === "group"
    ? (node.title ?? "")
    : MENU_PAGES.find((p) => p.id === node.id)!.title;
}
function parents(node: MenuNode) {
  return [
    { title: "Top level", value: null as string | null },
    ...draft.value.nodes
      .filter((n) => n.kind === "group" && n.id !== node.id)
      .filter((group) => {
        const candidate = {
          ...draft.value,
          nodes: draft.value.nodes.map((n) =>
            n.id === node.id ? { ...n, parentId: group.id } : n
          ),
        };
        return !menuSettingsError(candidate);
      })
      .map((n) => ({ title: n.title!, value: n.id })),
  ];
}
function setParent(node: MenuNode, parentId: string | null) {
  node.parentId = parentId;
  saved.value = false;
}
function siblings(node: MenuNode) {
  return draft.value.nodes.filter((n) => n.parentId === node.parentId);
}
function canMove(node: MenuNode, direction: number) {
  const index = siblings(node).findIndex((n) => n.id === node.id) + direction;
  return index >= 0 && index < siblings(node).length;
}
function move(node: MenuNode, direction: number) {
  const list = siblings(node);
  const other = list[list.findIndex((n) => n.id === node.id) + direction];
  if (!other) return;
  const a = draft.value.nodes.indexOf(node),
    b = draft.value.nodes.indexOf(other);
  [draft.value.nodes[a], draft.value.nodes[b]] = [other, node];
  saved.value = false;
}
function addGroup() {
  const name = newGroupName.value.trim();
  if (!name) return;
  draft.value.nodes.push({
    id: `group-${crypto.randomUUID()}`,
    kind: "group",
    title: name,
    icon: "mdi-folder-outline",
    expanded: false,
    parentId: null,
    enabled: true,
  });
  newGroupName.value = "";
  saved.value = false;
}
function removeGroup(node: MenuNode) {
  for (const child of draft.value.nodes)
    if (child.parentId === node.id) child.parentId = node.parentId;
  draft.value.nodes = draft.value.nodes.filter((n) => n.id !== node.id);
  saved.value = false;
}
async function restoreDefaults() {
  if (loading.value || saving.value || preparingReset.value) return;
  if (loaded.value) {
    draft.value = { ...defaultMenuSettings(), version: draft.value.version };
    saved.value = false;
    return;
  }
  const request = ++generation;
  preparingReset.value = true;
  resetVersion.value = null;
  resetError.value = "";
  try {
    const response = await fetch("/api/admin/menu/reset-context", { cache: "no-store" });
    const context = await response.json();
    if (request !== generation) return;
    if (!response.ok) throw new Error(context.error || "Unable to prepare the menu reset.");
    if (!Number.isSafeInteger(context.version) || context.version < 1)
      throw new Error("Unable to read the current menu version.");
    resetVersion.value = context.version;
    resetConfirmOpen.value = true;
  } catch (cause) {
    if (request === generation)
      error.value = cause instanceof Error ? cause.message : "Unable to prepare the menu reset.";
  } finally {
    if (request === generation) preparingReset.value = false;
  }
}
async function confirmReset() {
  if (saving.value || !resetConfirmOpen.value || resetVersion.value === null) return;
  const request = generation;
  saving.value = true;
  resetError.value = "";
  try {
    const response = await fetch("/api/admin/menu/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: resetVersion.value }),
    });
    const value = await response.json();
    if (request !== generation) return;
    if (!response.ok) {
      if (response.status === 409) {
        resetConfirmOpen.value = false;
        resetVersion.value = null;
        error.value = value.error || "Menu configuration changed. Start Restore defaults again.";
        return;
      }
      throw new Error(value.error || "Unable to restore the default menu.");
    }
    if (menuSettingsError(value)) throw new Error("Invalid saved menu response.");
    draft.value = value;
    menu.adopt(value);
    loaded.value = true;
    saved.value = true;
    error.value = "";
    resetConfirmOpen.value = false;
    resetVersion.value = null;
  } catch (cause) {
    if (request === generation)
      resetError.value =
        cause instanceof Error ? cause.message : "Unable to restore the default menu.";
  } finally {
    if (request === generation) saving.value = false;
  }
}
async function load() {
  const request = ++generation;
  resetConfirmOpen.value = false;
  resetVersion.value = null;
  loading.value = true;
  loaded.value = false;
  error.value = "";
  saved.value = false;
  try {
    const value = await menu.load();
    if (request !== generation) return;
    draft.value = structuredClone(value);
    loaded.value = true;
  } catch (e) {
    if (request === generation)
      error.value = e instanceof Error ? e.message : "Unable to load menu.";
  } finally {
    if (request === generation) loading.value = false;
  }
}
async function save() {
  if (!loaded.value || loading.value || validationError.value || saving.value) return;
  saving.value = true;
  error.value = "";
  saved.value = false;
  try {
    const response = await fetch("/api/admin/menu", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft.value),
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error ?? "Unable to save menu.");
    if (menuSettingsError(value)) throw new Error("Invalid saved menu response.");
    draft.value = value;
    menu.adopt(value);
    saved.value = true;
  } catch (e) {
    error.value = e instanceof Error ? e.message : "Unable to save menu.";
  } finally {
    saving.value = false;
  }
}
onMounted(load);
</script>

<style scoped>
.menu-label {
  flex: 1 1 220px;
}
.menu-parent {
  flex: 0 1 240px;
  min-width: 180px;
}
</style>
