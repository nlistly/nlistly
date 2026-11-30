<template>
  <loading-indicator v-if="loading" />

  <notice-message v-else-if="error" type="error" role="alert">
    {{ error }}
  </notice-message>

  <section
    v-else-if="snapshot"
    data-test="org-stage"
    class="org-stage"
    :style="{
      '--org-chart-top': `${chartTop}px`,
      '--org-stage-width': `${viewportWidth}px`,
      '--org-help-bottom': `${helpBottom}px`,
    }"
    aria-label="Organisation workspace">
    <div
      ref="searchControls"
      data-test="org-search-controls"
      class="org-floating org-search-panel"
      @keydown.esc.stop.prevent="searchResultsOpen = false">
      <v-card class="pa-3" elevation="2">
        <div data-test="org-heading" class="org-heading">
          <v-text-field
            v-model="query"
            class="org-search"
            data-test="org-search"
            label="Search people or teams"
            aria-label="Search name, name code, title or team"
            prepend-inner-icon="mdi-magnify"
            clearable
            hide-details
            density="compact"
            variant="outlined"
            @focus="openSearch"
            @click="openSearch" />
        </div>
      </v-card>
      <Transition name="org-results">
        <v-card
          v-if="searchResultsOpen && query?.trim()"
          data-test="org-search-results"
          class="org-search-results pa-3"
          elevation="2">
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
                    @click="
                      selectPerson(item.id);
                      searchResultsOpen = false;
                    ">
                    Show in chart
                  </v-btn>
                </td>
              </tr>
            </template>
            <template #no-data><p class="pa-4">No people or teams match this search.</p></template>
          </v-data-table>
        </v-card>
      </Transition>
    </div>

    <div ref="exportControls" data-test="org-export-controls" class="org-floating org-export-panel">
      <v-menu
        v-model="exportOpen"
        location="bottom end"
        transition="fade-transition"
        content-class="org-export-popover"
        :close-on-content-click="true"
        @click:outside="exportOpen = false">
        <template #activator="{ props }">
          <v-btn
            v-bind="props"
            data-test="export-menu"
            size="small"
            elevation="2"
            aria-label="Export organisation chart">
            Export
          </v-btn>
        </template>
        <div ref="exportMenuContent">
          <v-card class="pa-2" role="menu" aria-label="SVG export options">
            <v-btn
              data-test="export-expanded"
              role="menuitem"
              size="small"
              variant="text"
              block
              :disabled="!layout.nodes.length"
              @click="downloadSvg('expanded')">
              Export expanded view SVG ({{ layout.nodes.length }})
            </v-btn>
            <v-btn
              data-test="export-full"
              role="menuitem"
              size="small"
              variant="text"
              block
              :disabled="!selected"
              @click="downloadSvg('full-branch')">
              Full selected branch SVG{{ selected ? ` (${selectedBranchCount})` : "" }}
            </v-btn>
          </v-card>
        </div>
      </v-menu>
    </div>

    <v-card
      data-test="org-branch-controls"
      class="org-floating org-branch-panel pa-2"
      elevation="2">
      <nav v-if="selected" aria-label="Reporting path" class="org-path mb-1">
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
      <div class="org-tools">
        <v-btn data-test="reset-scope" size="small" variant="text" @click="resetScope">
          Company overview
        </v-btn>
        <v-btn
          data-test="focus-branch"
          size="small"
          variant="text"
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
        class="text-medium-emphasis text-body-medium mt-1 mb-1"
        role="status">
        Showing {{ layout.nodes.length }} of {{ scopeCount }} employees in scope ·
        {{ snapshot.index.people.length }} company-wide
      </p>
      <notice-message v-if="downloadError" type="error" role="alert">
        {{ downloadError }}
      </notice-message>
    </v-card>

    <v-card
      data-test="org-zoom-controls"
      class="org-floating org-zoom-panel pa-1"
      elevation="2"
      aria-label="Chart viewport controls">
      <v-btn
        data-test="zoom-out"
        size="small"
        variant="text"
        aria-label="Zoom out"
        @click="zoomAt(1 / 1.25)">
        −
      </v-btn>
      <span class="text-body-small text-center">{{ Math.round(zoom * 100) }}%</span>
      <v-btn
        data-test="zoom-in"
        size="small"
        variant="text"
        aria-label="Zoom in"
        @click="zoomAt(1.25)">
        +
      </v-btn>
      <v-btn
        data-test="fit-chart"
        size="small"
        variant="text"
        aria-label="Fit expanded view"
        @click="fitChart">
        Fit
      </v-btn>
    </v-card>

    <p id="org-chart-help" class="org-chart-help mb-0">
      Drag to pan · wheel to zoom · arrow keys navigate.
    </p>
    <p v-if="!layout.nodes.length" class="org-empty text-center">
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
          :x="group.x + 8"
          :y="group.y + 20 + i * 16">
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
          :x="node.x + 8"
          :y="node.y + 20 + i * 16"
          :class="line.kind">
          {{ line.text }}
        </text>
      </g>
      <!-- Siblings of selection buttons, not nested interactive controls. -->
      <g
        v-for="node in layout.nodes.filter((person) => person.childCount)"
        :key="`reports-${node.id}`"
        :data-report-toggle="node.id"
        class="org-report-toggle cursor-pointer"
        role="button"
        tabindex="0"
        :aria-expanded="!node.collapsed"
        :aria-label="`${node.collapsed ? 'Expand' : 'Collapse'} reports for ${node.label} (${node.childCount} direct reports)`"
        @click.stop="toggleManager(node.id)"
        @keydown.enter.stop.prevent="toggleManager(node.id)"
        @keydown.space.stop.prevent="toggleManager(node.id)">
        <rect
          :x="node.x + 4"
          :y="node.y + node.height - 28"
          :width="node.width - 8"
          height="24"
          rx="4" />
        <text :x="node.x + 8" :y="node.y + node.height - 12">
          {{ node.collapsed ? "Collapsed" : "Expanded" }} · {{ node.childCount }} direct reports
        </text>
      </g>
    </svg>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type { OrgDirectoryResponse } from "@nlistly/shared";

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
  type OrgTextMetrics,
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
const searchControls = ref<HTMLElement | null>(null);
const exportControls = ref<HTMLElement | null>(null);
const exportMenuContent = ref<HTMLElement | null>(null);
const searchResultsOpen = ref(false);
const exportOpen = ref(false);
function openSearch() {
  searchResultsOpen.value = Boolean(query.value?.trim());
}
watch(query, openSearch);
function dismissPopovers(event: MouseEvent) {
  const target = event.target;
  if (!(target instanceof Node)) return;
  const search = searchControls.value;
  // Pagination selects teleport their menu outside the results card. Follow only
  // active controls owned by this search, not arbitrary overlays elsewhere.
  const ownedMenu = [
    ...(search?.querySelectorAll(
      '[aria-expanded="true"][aria-controls], [aria-expanded="true"][aria-owns]'
    ) ?? []),
  ].some((control) =>
    ["aria-controls", "aria-owns"].some((attribute) =>
      (control.getAttribute(attribute) ?? "")
        .split(/\s+/)
        .filter(Boolean)
        .some((id) => document.getElementById(id)?.contains(target))
    )
  );
  if (!search?.contains(target) && !ownedMenu) searchResultsOpen.value = false;
  // Pan prevents native mousedown, so VMenu's outside-click guard alone misses chart clicks.
  if (!exportControls.value?.contains(target) && !exportMenuContent.value?.contains(target))
    exportOpen.value = false;
}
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
      textMetrics: textMetrics.value,
    });
    url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
    anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `nlistly-org-${scope}${scope === "full-branch" ? `-${selectedId.value}` : ""}-r${loaded.revision}.svg`;
    document.body.appendChild(anchor);
    anchor.click();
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
function toggleManager(id: number) {
  const before = layout.value.nodes.find((node) => node.id === id);
  if (!before?.childCount) return;
  const next = new Set(collapsed.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  fitted = false;
  collapsed.value = next;
  // Keep the pressed control in place without resetting zoom or selecting the card.
  void nextTick(() => {
    const after = layout.value.nodes.find((node) => node.id === id);
    if (after)
      origin.value = {
        x: origin.value.x + after.x - before.x,
        y: origin.value.y + after.y - before.y,
      };
  });
}
function resetScope() {
  focusId.value = null;
  selectedId.value = null;
  query.value = "";
  collapsed.value = snapshot.value ? initialCollapsedIds(snapshot.value.index) : new Set();
  void nextTick(fitChart);
}
const view = computed(() => ({ focusId: focusId.value, collapsed: collapsed.value }));
const textMetrics = shallowRef<OrgTextMetrics>();
const layout = computed(() =>
  layoutOrg(snapshot.value?.index ?? createOrgIndex([]), view.value, textMetrics.value)
);
const chartElement = ref<SVGSVGElement | null>(null);
const viewportWidth = ref(1000);
const viewportHeight = ref(600);
const chartTop = ref(64);
const helpBottom = ref(6);
let fitted = true;
const zoom = ref(1);
const origin = ref({ x: 0, y: 0 });
const viewportBox = computed(
  () =>
    `${origin.value.x} ${origin.value.y} ${viewportWidth.value / zoom.value} ${viewportHeight.value / zoom.value}`
);
function centerPerson(id: number | null) {
  const node = layout.value.nodes.find((n) => n.id === id);
  if (!node) return;
  fitted = false;
  zoom.value = 1;
  origin.value = {
    x: node.x + node.width / 2 - viewportWidth.value / 2,
    y: node.y + node.height / 2 - viewportHeight.value / 2,
  };
}
function fitChart() {
  fitted = true;
  zoom.value = Math.min(
    1,
    viewportWidth.value / layout.value.width,
    viewportHeight.value / layout.value.height
  );
  origin.value = {
    x: (layout.value.width - viewportWidth.value / zoom.value) / 2,
    y: (layout.value.height - viewportHeight.value / zoom.value) / 2,
  };
}
function zoomAt(factor: number, x = viewportWidth.value / 2, y = viewportHeight.value / 2) {
  fitted = false;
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
  if (
    event.button !== 0 ||
    (event.target as Element).closest("[data-person-id], [data-report-toggle]")
  )
    return;
  event.preventDefault();
  fitted = false;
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
    fitted = false;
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
let fontObserver: MutationObserver | null = null;
let disposed = false;
let fontKey = "";
let textContext: CanvasRenderingContext2D | null = null;
function refreshTextMetrics(force = false) {
  const element = chartElement.value;
  if (disposed || !element || typeof CanvasRenderingContext2D === "undefined") return;
  const style = getComputedStyle(element);
  const fontFamily = style.fontFamily || "sans-serif";
  const letterSpacing = Number.parseFloat(style.letterSpacing) || 0;
  const key = `${fontFamily}:${letterSpacing}`;
  if (!force && key === fontKey) return;
  if (!textContext) {
    try {
      textContext = document.createElement("canvas").getContext("2d");
    } catch {
      return;
    }
  }
  const context = textContext;
  if (!context) return;
  fontKey = key;
  const widths = new Map<string, number>();
  textMetrics.value = {
    fontFamily,
    letterSpacing,
    measure(text, kind) {
      const cacheKey = `${kind}:${text}`;
      const cached = widths.get(cacheKey);
      if (cached !== undefined) return cached;
      context.font = `${kind === "detail" ? 400 : 700} ${kind === "name" ? 14 : 12}px ${fontFamily}`;
      const width =
        context.measureText(text).width + Math.max(0, Array.from(text).length - 1) * letterSpacing;
      widths.set(cacheKey, width);
      return width;
    },
  };
  void nextTick(() => {
    if (!disposed && fitted) fitChart();
  });
}
const fontsLoaded = () => refreshTextMetrics(true);
let measureFrame: number | null = null;
function scheduleChartMeasure() {
  if (measureFrame !== null) return;
  // ResizeObserver callbacks must not resize their own observed elements.
  measureFrame = requestAnimationFrame(() => {
    measureFrame = null;
    measureChart();
  });
}
function measureChart() {
  const element = chartElement.value;
  if (!element) return;
  const rect = element.getBoundingClientRect();
  const scroller = element.closest(".v-main__scroller");
  // Scroll position must not change the chart's available height.
  chartTop.value = rect.top + (scroller?.scrollTop ?? window.scrollY);
  if (rect.width <= 0 || rect.height <= 0) return;
  const center = {
    x: origin.value.x + viewportWidth.value / zoom.value / 2,
    y: origin.value.y + viewportHeight.value / zoom.value / 2,
  };
  viewportWidth.value = rect.width;
  viewportHeight.value = rect.height;
  const help = element.parentElement?.querySelector("#org-chart-help")?.getBoundingClientRect();
  const panels = [
    ...(element.parentElement?.querySelectorAll(
      "[data-test='org-branch-controls'], [data-test='org-zoom-controls']"
    ) ?? []),
  ].map((panel) => panel.getBoundingClientRect());
  // Keep corner anchors fixed; only the non-interactive help yields on narrow screens.
  const collides =
    help &&
    panels.some(
      (panel) =>
        help.left < panel.right &&
        help.right > panel.left &&
        rect.bottom - 6 > panel.top &&
        rect.bottom - 6 - help.height < panel.bottom
    );
  helpBottom.value = collides ? Math.max(0, ...panels.map((panel) => panel.height)) + 24 : 6;
  if (fitted) fitChart();
  else
    origin.value = {
      x: center.x - rect.width / zoom.value / 2,
      y: center.y - rect.height / zoom.value / 2,
    };
}
watch(chartElement, (element) => {
  resizeObserver?.disconnect();
  fontObserver?.disconnect();
  if (!element) return;
  refreshTextMetrics();
  if (typeof MutationObserver !== "undefined") {
    fontObserver = new MutationObserver(() => refreshTextMetrics());
    fontObserver.observe(element.closest(".v-application") ?? document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
  }
  measureChart();
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(scheduleChartMeasure);
    resizeObserver.observe(element);
    if (element.parentElement) resizeObserver.observe(element.parentElement);
    for (const panel of element.parentElement?.querySelectorAll(
      "[data-test='org-branch-controls'], [data-test='org-zoom-controls'], #org-chart-help"
    ) ?? [])
      resizeObserver.observe(panel);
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
    if (!controller.signal.aborted && !error.value) void nextTick(fitChart);
  }
}
onMounted(() => {
  document.addEventListener("click", dismissPopovers, true);
  window.addEventListener("resize", scheduleChartMeasure);
  document.fonts?.addEventListener("loadingdone", fontsLoaded);
  void document.fonts?.ready.then(fontsLoaded);
  void load();
});
onBeforeUnmount(() => {
  document.removeEventListener("click", dismissPopovers, true);
  disposed = true;
  fontObserver?.disconnect();
  document.fonts?.removeEventListener("loadingdone", fontsLoaded);
  request?.abort();
  resizeObserver?.disconnect();
  if (measureFrame !== null) cancelAnimationFrame(measureFrame);
  window.removeEventListener("resize", scheduleChartMeasure);
  endPan();
  for (const url of downloadUrls.keys()) releaseDownload(url);
});
</script>

<style scoped>
.org-stage {
  position: relative;
  margin: -24px -16px;
  height: max(240px, calc(100dvh - var(--org-chart-top, 64px)));
  overflow: hidden;
  background: none;
}

.org-floating {
  position: absolute;
  z-index: 1;
  max-height: calc(50% - 24px);
  overflow: auto;
}

.org-search-panel {
  top: 12px;
  left: 12px;
  width: min(480px, calc(100% - 124px));
  max-height: none;
  overflow: visible;
  z-index: 2;
}

.org-search-results {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  width: min(960px, calc(var(--org-stage-width, 100vw) - 24px));
  max-height: min(45dvh, calc(100dvh - var(--org-chart-top, 64px) - 140px));
  overflow: auto;
}

.org-search-results :deep(table) {
  min-width: 760px;
}

.org-search-results.org-results-enter-active {
  transform-origin: top left;
  transition:
    opacity 240ms ease-out,
    transform 360ms cubic-bezier(0.2, 1.25, 0.4, 1),
    clip-path 360ms cubic-bezier(0.22, 1, 0.36, 1);
}

.org-search-results.org-results-leave-active {
  transform-origin: top left;
  pointer-events: none;
  transition:
    opacity 180ms ease-in,
    transform 220ms cubic-bezier(0.4, 0, 1, 1),
    clip-path 220ms ease-in;
}

.org-search-results.org-results-enter-from {
  opacity: 0;
  transform: translateY(-24px) scale(0.94);
  /* Reveal the native themed shadow as well as the card, without clipping its edges. */
  clip-path: inset(-48px -48px calc(100% + 48px) -48px);
}

.org-search-results.org-results-enter-to,
.org-search-results.org-results-leave-from {
  opacity: 1;
  transform: none;
  clip-path: inset(-48px);
}

.org-search-results.org-results-leave-to {
  opacity: 0;
  transform: translateY(-16px) scale(0.97);
  clip-path: inset(-48px -48px calc(100% + 48px) -48px);
}

@media (prefers-reduced-motion: reduce) {
  .org-search-results.org-results-enter-active,
  .org-search-results.org-results-leave-active {
    transition: none;
  }

  .org-search-results.org-results-enter-from,
  .org-search-results.org-results-enter-to,
  .org-search-results.org-results-leave-from,
  .org-search-results.org-results-leave-to {
    transform: none;
    clip-path: none;
  }
}

.org-search-results :deep(td) {
  white-space: normal;
  overflow-wrap: anywhere;
}

.org-export-panel {
  top: 12px;
  right: 12px;
  overflow: visible;
}

.org-branch-panel {
  bottom: 12px;
  left: 12px;
  width: min(620px, calc(100% - 100px));
}

.org-zoom-panel {
  right: 12px;
  bottom: 12px;
  width: 56px;
  max-height: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.org-zoom-panel :deep(.v-btn) {
  min-width: 0;
}

.org-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.org-search {
  flex: 1 1 240px;
  min-width: 0;
}

.org-tools,
.org-path {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.org-path {
  flex-wrap: nowrap;
  overflow-x: auto;
  white-space: nowrap;
}

.org-path > * {
  flex-shrink: 0;
}

.org-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  pointer-events: none;
}

.org-chart-help {
  position: absolute;
  z-index: 1;
  bottom: var(--org-help-bottom, 6px);
  left: 50%;
  transform: translateX(-50%);
  width: max-content;
  max-width: calc(100% - 24px);
  color: rgba(var(--v-theme-on-surface), 0.6);
  font-size: 12px;
  line-height: 16px;
  text-align: center;
  pointer-events: none;
}

.org-svg {
  position: absolute;
  inset: 0;
  height: 100%;
  font-size: 12px;
  touch-action: none;
  user-select: none;
}

.org-svg:active {
  cursor: grabbing;
}

.org-svg:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: -3px;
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

.org-report-toggle text {
  fill: rgb(var(--v-theme-on-surface));
  font-size: 11px;
  pointer-events: none;
}

.org-report-toggle rect {
  fill: rgba(var(--v-theme-on-surface), 0.06);
  stroke: rgba(var(--v-theme-on-surface), 0.2);
}

.org-report-toggle:hover rect,
.org-report-toggle:focus-visible rect {
  stroke: rgb(var(--v-theme-primary));
  stroke-width: 2;
}

.org-report-toggle {
  outline: none;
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
