<template>
  <page-header title="Org" subtitle="Company-wide people, teams and reporting lines." />
  <loading-indicator v-if="loading" />
  <notice-message v-else-if="error" type="error" role="alert">
    {{ error }}
    <v-btn data-test="retry" size="small" variant="text" @click="load">Retry</v-btn>
  </notice-message>
  <v-card v-else-if="snapshot" variant="outlined">
    <template #title>{{ scopeLabel }}</template>
    <template #append>
      <div class="org-tools">
        <v-btn
          data-test="export-expanded"
          size="small"
          variant="text"
          :disabled="!layout.nodes.length"
          @click="downloadSvg('expanded')">
          Export expanded view SVG ({{ layout.nodes.length }})
        </v-btn>
        <v-btn
          data-test="export-full"
          size="small"
          variant="tonal"
          color="primary"
          :disabled="!selected"
          @click="downloadSvg('full-branch')">
          Full selected branch SVG{{ selected ? ` (${selectedBranchCount})` : "" }}
        </v-btn>
      </div>
    </template>
    <v-card-text>
      <p v-if="downloadMessage" role="status" class="text-body-medium mb-3">
        {{ downloadMessage }}
      </p>
      <notice-message v-if="downloadError" type="error" role="alert">
        {{ downloadError }}
      </notice-message>
      <v-row density="compact" class="align-center mb-0">
        <v-col cols="12" sm="8">
          <v-text-field
            v-model="query"
            data-test="org-search"
            label="Search name, name code, title or team"
            prepend-inner-icon="mdi-magnify"
            clearable
            hide-details
            density="compact"
            variant="outlined" />
        </v-col>
        <v-col cols="12" sm="4" class="text-right">
          <v-btn data-test="reset-scope" size="small" variant="text" @click="resetScope">
            Company overview
          </v-btn>
        </v-col>
      </v-row>
      <template v-if="query?.trim()">
        <p data-test="search-count" class="text-medium-emphasis text-body-medium mt-3 mb-1">
          Showing {{ matches.length }} of {{ snapshot.index.people.length }} employees ·
          company-wide search
        </p>
        <v-data-table
          v-model:sort-by="sortBy"
          :headers="headers"
          :items="matches"
          item-value="id"
          :items-per-page="5"
          density="compact">
          <template #item="{ item }">
            <tr>
              <td>
                {{ item.firstName }} {{ item.lastName }}
                <v-chip v-if="item.disabled" size="x-small" variant="tonal">Inactive</v-chip>
              </td>
              <td>{{ item.namecode || "-" }}</td>
              <td>{{ item.title || "-" }}</td>
              <td>{{ item.teamName || "-" }}</td>
              <td>
                <v-btn
                  :data-test="`show-person-${item.id}`"
                  size="small"
                  variant="tonal"
                  color="primary"
                  @click="selectPerson(item.id)">
                  Show in chart
                </v-btn>
              </td>
            </tr>
          </template>
          <template #no-data><p class="pa-4">No people or teams match this search.</p></template>
        </v-data-table>
      </template>
      <nav v-if="selected" aria-label="Reporting path" class="org-path mt-4">
        <span class="text-body-medium">Reporting path:</span>
        <template v-for="(p, i) in selectedPath" :key="p.id">
          <span v-if="i" aria-hidden="true">→</span>
          <v-btn
            size="small"
            variant="text"
            :aria-current="p.id === selectedId ? 'true' : undefined"
            @click="selectPerson(p.id)">
            {{ p.firstName }} {{ p.lastName }}
          </v-btn>
        </template>
      </nav>
      <div class="org-tools mt-3">
        <v-btn
          data-test="focus-branch"
          size="small"
          variant="tonal"
          color="primary"
          :disabled="!selected"
          @click="focusBranch">
          Focus selected branch
        </v-btn>
        <v-btn
          v-if="selected && selectedChildren"
          data-test="toggle-selected"
          size="small"
          variant="text"
          @click="toggleSelected">
          {{ collapsed.has(selectedId!) ? "Expand" : "Collapse" }} selected manager
        </v-btn>
        <v-btn data-test="expand-scope" size="small" variant="text" @click="collapsed = new Set()">
          Expand scope
        </v-btn>
      </div>
      <p
        data-test="visible-count"
        class="text-medium-emphasis text-body-medium mt-3 mb-2"
        role="status">
        Showing {{ layout.nodes.length }} of {{ scopeCount }} employees in scope ·
        {{ snapshot.index.people.length }} company-wide
      </p>
      <p class="text-body-medium mb-3 text-medium-emphasis">
        Team boxes group colleagues with the same team and manager. Lines connect employees, not
        teams.
      </p>
      <div class="org-tools mb-2" aria-label="Chart viewport controls">
        <v-btn
          data-test="zoom-out"
          size="small"
          variant="text"
          aria-label="Zoom out"
          @click="zoomAt(1 / 1.25)">
          −
        </v-btn>
        <span class="text-body-medium">{{ Math.round(zoom * 100) }}%</span>
        <v-btn
          data-test="zoom-in"
          size="small"
          variant="text"
          aria-label="Zoom in"
          @click="zoomAt(1.25)">
          +
        </v-btn>
        <v-btn data-test="fit-chart" size="small" variant="text" @click="fitChart">
          Fit expanded view
        </v-btn>
        <span id="org-chart-help" class="text-body-medium text-medium-emphasis">
          Drag blank space to pan; wheel or +/− to zoom. Arrow keys pan the chart; on a person,
          navigate the reporting tree. Enter selects.
        </span>
      </div>
      <p v-if="!layout.nodes.length" class="py-8 text-center">
        No employees in the organisation directory.
      </p>
      <svg
        v-else
        ref="chartElement"
        data-test="org-chart"
        xmlns="http://www.w3.org/2000/svg"
        class="org-svg d-block w-100 cursor-grab"
        :viewBox="viewportBox"
        aria-label="Organisation chart"
        aria-describedby="org-chart-help"
        role="group"
        tabindex="0"
        @keydown="chartKey"
        @wheel.prevent="wheelZoom"
        @pointerdown="startPan"
        @pointermove="movePan"
        @pointerup="endPan"
        @pointercancel="endPan"
        @lostpointercapture="endPan">
        <g
          v-for="group in layout.groups"
          :key="group.key"
          :data-team-key="group.key"
          class="org-team">
          <rect :x="group.x" :y="group.y" :width="group.width" :height="group.height" rx="12" />
          <text
            v-for="(line, i) in group.labelLines"
            :key="i"
            :x="group.x + 12"
            :y="group.y + 24 + i * 18">
            {{ line }}
          </text>
        </g>
        <path
          v-for="edge in layout.edges"
          :key="edge.target"
          :data-source="edge.source"
          :data-target="edge.target"
          :d="edge.path"
          class="org-edge" />
        <g
          v-for="node in layout.nodes"
          :key="node.id"
          :data-person-id="node.id"
          class="org-person cursor-pointer"
          :class="{ 'is-selected': node.id === selectedId, 'is-inactive': node.disabled }"
          role="button"
          :tabindex="node.id === (selectedId ?? layout.nodes[0]?.id) ? 0 : -1"
          :aria-label="`Select ${node.label}`"
          :aria-pressed="node.id === selectedId"
          :aria-expanded="node.childCount ? !node.collapsed : undefined"
          @click="selectPerson(node.id)"
          @keydown.stop="personKey($event, node.id)">
          <title>{{ node.label }}</title>
          <rect :x="node.x" :y="node.y" :width="node.width" :height="node.height" rx="8" />
          <text
            v-for="(line, i) in node.lines"
            :key="i"
            :x="node.x + 12"
            :y="node.y + 24 + i * 18"
            :class="line.kind">
            {{ line.text }}
          </text>
          <text
            v-if="node.childCount"
            :x="node.x + 12"
            :y="node.y + node.height - 12"
            class="org-report-count">
            {{ node.collapsed ? "Collapsed" : "Expanded" }} · {{ node.childCount }} direct reports
          </text>
        </g>
      </svg>
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type { OrgDirectoryResponse } from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import {
  branchIds,
  createOrgIndex,
  exportOrgSvg,
  initialCollapsedIds,
  layoutOrg,
  orgPath,
  revealPerson,
  searchOrg,
  type OrgIndex,
  type OrgPalette,
} from "@/lib/organisation/orgChart";

const loading = ref(true);
const error = ref("");
const snapshot = shallowRef<{ index: OrgIndex; revision: number; generatedAt: string } | null>(
  null
);
const collapsed = shallowRef(new Set<number>());
const focusId = ref<number | null>(null);
const selectedId = ref<number | null>(null);
const query = ref<string | null>("");
const sortBy = ref<{ key: string; order: "asc" | "desc" }[]>([{ key: "firstName", order: "asc" }]);
const headers = [
  { title: "Name", key: "firstName" },
  { title: "Name code", key: "namecode" },
  { title: "Title", key: "title" },
  { title: "Team", key: "teamName" },
  { title: "", key: "actions", sortable: false },
];
const selected = computed(() =>
  selectedId.value === null ? undefined : snapshot.value?.index.byId.get(selectedId.value)
);
const selectedPath = computed(() =>
  !snapshot.value || selectedId.value === null
    ? []
    : orgPath(snapshot.value.index, selectedId.value).map((id) =>
        snapshot.value!.index.byId.get(id)!
      )
);
const selectedChildren = computed(() =>
  selectedId.value === null
    ? 0
    : (snapshot.value?.index.children.get(selectedId.value)?.length ?? 0)
);
const selectedBranchCount = computed(() =>
  !snapshot.value || selectedId.value === null
    ? 0
    : branchIds(snapshot.value.index, selectedId.value).length
);
const downloadMessage = ref("");
const downloadError = ref("");
const downloadUrls = new Map<string, ReturnType<typeof setTimeout>>();
function releaseDownload(url: string) {
  const timer = downloadUrls.get(url);
  if (timer !== undefined) clearTimeout(timer);
  downloadUrls.delete(url);
  URL.revokeObjectURL(url);
}
function downloadSvg(scope: "expanded" | "full-branch") {
  const loaded = snapshot.value;
  if (!loaded || !layout.value.nodes.length || (scope === "full-branch" && !selected.value)) return;
  downloadError.value = "";
  downloadMessage.value = "";
  let url: string | null = null;
  let anchor: HTMLAnchorElement | null = null;
  try {
    const style = getComputedStyle(
      document.querySelector(".v-application") ?? document.documentElement
    );
    const token = (name: string) => {
      const channels = style.getPropertyValue(name).trim();
      return channels ? `rgb(${channels})` : "";
    };
    const palette: Partial<OrgPalette> = {
      background: token("--v-theme-background"),
      surface: token("--v-theme-surface"),
      text: token("--v-theme-on-surface"),
      muted: token("--v-theme-on-surface"),
      primary: token("--v-theme-primary"),
      separator: token("--v-theme-on-surface"),
    };
    // Synchronous snapshot: selection, expansion, revision and names cannot race a second fetch.
    const svg = exportOrgSvg(loaded.index, {
      view: { focusId: focusId.value, collapsed: new Set(collapsed.value) },
      selectedId: selectedId.value,
      scope,
      revision: loaded.revision,
      generatedAt: loaded.generatedAt,
      palette,
    });
    url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
    anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `nlistly-org-${scope}${scope === "full-branch" ? `-${selectedId.value}` : ""}-r${loaded.revision}.svg`;
    document.body.appendChild(anchor);
    anchor.click();
    downloadMessage.value = `SVG prepared: ${scope === "expanded" ? `current expanded view (${layout.value.nodes.length})` : `full selected branch (${selectedBranchCount.value})`}. Includes all cards in that scope, not a viewport crop.`;
  } catch {
    downloadError.value = "Could not export SVG. Please try again.";
  } finally {
    anchor?.remove();
    if (url) {
      const pendingUrl = url;
      downloadUrls.set(
        pendingUrl,
        setTimeout(() => releaseDownload(pendingUrl), 0)
      );
    }
  }
}
const matches = computed(() =>
  snapshot.value ? searchOrg(snapshot.value.index, query.value) : []
);
const scopeCount = computed(() =>
  !snapshot.value
    ? 0
    : focusId.value === null
      ? snapshot.value.index.people.length
      : branchIds(snapshot.value.index, focusId.value).length
);
const scopeLabel = computed(() => {
  const p = focusId.value === null ? undefined : snapshot.value?.index.byId.get(focusId.value);
  return p ? `${p.firstName} ${p.lastName} - reporting branch` : "Company organisation";
});
function selectPerson(id: number) {
  if (!snapshot.value?.index.byId.has(id)) return;
  const revealed = revealPerson(snapshot.value.index, view.value, id);
  focusId.value = revealed.focusId;
  collapsed.value = new Set(revealed.collapsed);
  selectedId.value = id;
  void nextTick(() => {
    centerPerson(id);
    chartElement.value?.querySelector<SVGElement>(`[data-person-id="${id}"]`)?.focus();
  });
}
function focusBranch() {
  if (!snapshot.value || selectedId.value === null) return;
  focusId.value = selectedId.value;
  const next = new Set(collapsed.value);
  for (const id of branchIds(snapshot.value.index, selectedId.value)) next.delete(id);
  collapsed.value = next;
  void nextTick(() => centerPerson(selectedId.value));
}
function toggleSelected() {
  if (selectedId.value === null) return;
  const next = new Set(collapsed.value);
  if (next.has(selectedId.value)) next.delete(selectedId.value);
  else next.add(selectedId.value);
  collapsed.value = next;
  void nextTick(() => centerPerson(selectedId.value));
}
function resetScope() {
  focusId.value = null;
  selectedId.value = null;
  query.value = "";
  collapsed.value = snapshot.value ? initialCollapsedIds(snapshot.value.index) : new Set();
  void nextTick(() => centerPerson(layout.value.nodes[0]?.id ?? null));
}
const view = computed(() => ({ focusId: focusId.value, collapsed: collapsed.value }));
const layout = computed(() => layoutOrg(snapshot.value?.index ?? createOrgIndex([]), view.value));
const chartElement = ref<SVGSVGElement | null>(null);
const viewportWidth = ref(1000);
const viewportHeight = 560;
const zoom = ref(1);
const origin = ref({ x: 0, y: 0 });
const viewportBox = computed(
  () =>
    `${origin.value.x} ${origin.value.y} ${viewportWidth.value / zoom.value} ${viewportHeight / zoom.value}`
);
function centerPerson(id: number | null) {
  const node = layout.value.nodes.find((n) => n.id === id);
  if (!node) return;
  zoom.value = 1;
  origin.value = {
    x: node.x + node.width / 2 - viewportWidth.value / 2,
    y: node.y + node.height / 2 - viewportHeight / 2,
  };
}
function fitChart() {
  zoom.value = Math.min(
    1,
    viewportWidth.value / layout.value.width,
    viewportHeight / layout.value.height
  );
  origin.value = {
    x: (layout.value.width - viewportWidth.value / zoom.value) / 2,
    y: (layout.value.height - viewportHeight / zoom.value) / 2,
  };
}
function zoomAt(factor: number, x = viewportWidth.value / 2, y = viewportHeight / 2) {
  const oldZoom = zoom.value;
  zoom.value = Math.max(0.001, Math.min(3, oldZoom * factor));
  origin.value = {
    x: origin.value.x + x / oldZoom - x / zoom.value,
    y: origin.value.y + y / oldZoom - y / zoom.value,
  };
}
function wheelZoom(event: WheelEvent) {
  const rect = chartElement.value?.getBoundingClientRect();
  zoomAt(
    event.deltaY < 0 ? 1.15 : 1 / 1.15,
    event.clientX - (rect?.left ?? 0),
    event.clientY - (rect?.top ?? 0)
  );
}
let drag: { id: number; x: number; y: number; originX: number; originY: number } | null = null;
function startPan(event: PointerEvent) {
  if (event.button !== 0 || (event.target as Element).closest("[data-person-id]")) return;
  event.preventDefault();
  drag = {
    id: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    originX: origin.value.x,
    originY: origin.value.y,
  };
  chartElement.value?.setPointerCapture?.(event.pointerId);
}
function movePan(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.id) return;
  origin.value = {
    x: drag.originX - (event.clientX - drag.x) / zoom.value,
    y: drag.originY - (event.clientY - drag.y) / zoom.value,
  };
}
function endPan() {
  drag = null;
}
function chartKey(event: KeyboardEvent) {
  if (event.target !== event.currentTarget) return;
  const step = 80 / zoom.value;
  const delta: Record<string, [number, number]> = {
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, -step],
    ArrowDown: [0, step],
  };
  if (delta[event.key]) {
    event.preventDefault();
    const [x, y] = delta[event.key]!;
    origin.value = { x: origin.value.x + x, y: origin.value.y + y };
  } else if (["+", "=", "-", "Home"].includes(event.key)) {
    event.preventDefault();
    if (event.key === "Home") fitChart();
    else zoomAt(event.key === "-" ? 1 / 1.25 : 1.25);
  }
}
function personKey(event: KeyboardEvent, id: number) {
  if (!snapshot.value) return;
  const index = snapshot.value.index;
  if (["Enter", " "].includes(event.key)) {
    event.preventDefault();
    selectPerson(id);
    return;
  }
  if (!event.key.startsWith("Arrow")) return;
  event.preventDefault();
  if (event.key === "ArrowRight") {
    if (collapsed.value.has(id)) {
      selectedId.value = id;
      toggleSelected();
    } else {
      const child = index.children.get(id)?.[0];
      if (child !== undefined) selectPerson(child);
    }
  } else if (event.key === "ArrowLeft") {
    if (!collapsed.value.has(id) && index.children.has(id)) {
      selectedId.value = id;
      toggleSelected();
    } else {
      const parent = index.byId.get(id)?.lineManagerId;
      if (parent != null) selectPerson(parent);
    }
  } else {
    const position = layout.value.nodes.findIndex((node) => node.id === id);
    const next = layout.value.nodes[position + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) selectPerson(next.id);
  }
}
let resizeObserver: ResizeObserver | null = null;
watch(chartElement, (element) => {
  resizeObserver?.disconnect();
  if (!element) return;
  const measure = () => {
    const width = element.getBoundingClientRect().width;
    if (width > 0) viewportWidth.value = width;
  };
  measure();
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(element);
  }
});
let request: AbortController | null = null;
async function load() {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  error.value = "";
  try {
    const result = await fetch("/api/org", { signal: controller.signal });
    if (!result.ok) throw new Error("Directory request failed");
    const data: OrgDirectoryResponse = await result.json();
    const index = createOrgIndex(data.people);
    if (controller.signal.aborted) return;
    snapshot.value = { index, revision: data.revision, generatedAt: data.generatedAt };
    collapsed.value = initialCollapsedIds(index);
  } catch {
    if (!controller.signal.aborted)
      error.value = "Could not load organisation directory. Please retry.";
  } finally {
    if (!controller.signal.aborted) loading.value = false;
    if (!controller.signal.aborted && !error.value)
      void nextTick(() => centerPerson(layout.value.nodes[0]?.id ?? null));
  }
}
onMounted(load);
onBeforeUnmount(() => {
  request?.abort();
  resizeObserver?.disconnect();
  endPan();
  for (const url of downloadUrls.keys()) releaseDownload(url);
});
</script>

<style scoped>
.org-tools,
.org-path {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.org-svg {
  height: 560px;
  font-size: 12px;
  touch-action: none;
  user-select: none;
}

.org-svg:active {
  cursor: grabbing;
}

.org-svg:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 3px;
}

.org-team rect {
  fill: rgb(var(--v-theme-surface));
  stroke: rgba(var(--v-theme-on-surface), 0.2);
  stroke-dasharray: 5 3;
}

.org-team text {
  fill: rgb(var(--v-theme-on-surface));
  font-weight: 700;
}

.org-edge {
  fill: none;
  stroke: rgba(var(--v-theme-on-surface), 0.6);
  stroke-width: 1.5;
}

.org-person {
  outline: none;
}

.org-person rect {
  fill: rgb(var(--v-theme-surface));
  stroke: rgba(var(--v-theme-on-surface), 0.2);
}

.org-person .name {
  fill: rgb(var(--v-theme-on-surface));
  font-size: 14px;
  font-weight: 700;
}

.org-person .detail {
  fill: rgb(var(--v-theme-on-surface));
}

.org-person .org-report-count {
  fill: rgb(var(--v-theme-on-surface));
}

.org-person.is-inactive rect {
  stroke-dasharray: 4 3;
}

.org-person.is-selected rect,
.org-person:focus-visible rect {
  stroke: rgb(var(--v-theme-primary));
  stroke-width: 3;
}
</style>
