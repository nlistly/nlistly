import { defineComponent, type Component } from "vue";
import { mount, flushPromises, type VueWrapper } from "@vue/test-utils";
import { createRouter, createMemoryHistory, type RouteRecordRaw } from "vue-router";
import { vi } from "vitest";
import { adoptSession } from "@/composables/platform/useCurrentUser";
import {
  capabilityContextKey,
  createCapabilityContext,
} from "@/composables/capability/useCapability";
import type {
  CapabilityCatalogue,
  CapabilityContext,
  CapabilityDevelopment,
  CapabilityReviewDetail,
  CapabilityReviewSummary,
  CapabilityTeam,
  FrameworkSnapshot,
  ProtectedCount,
  SecurityRole,
} from "@nlistly/shared";

const slot = defineComponent({
  template:
    '<div v-bind="$attrs"><slot name="title"/><slot name="append"/><slot/><slot name="actions"/></div>',
});
const grid = defineComponent({
  props: { tag: { type: String, default: "div" } },
  template: '<component :is="tag"><slot /></component>',
});
const button = defineComponent({
  props: ["to", "disabled"],
  emits: ["click"],
  template:
    '<button :to="to" :disabled="disabled" @click="$emit(\'click\', $event)"><slot/></button>',
});
const input = defineComponent({
  props: ["modelValue", "label", "disabled", "maxlength"],
  emits: ["update:modelValue"],
  template:
    '<label>{{label}}<input :aria-label="label" :value="modelValue" :disabled="disabled" :maxlength="maxlength" @input="$emit(\'update:modelValue\', $event.target.value)"/></label>',
});
const select = defineComponent({
  props: ["modelValue", "label", "items", "itemTitle", "itemValue", "disabled", "multiple"],
  emits: ["update:modelValue"],
  methods: {
    title(item: unknown) {
      if (typeof this.itemTitle === "function") return this.itemTitle(item);
      return item && typeof item === "object"
        ? (item as Record<string, unknown>)[this.itemTitle || "title"]
        : item;
    },
    choose(event: Event) {
      const select = event.target as HTMLSelectElement;
      const selected = Array.from(select.selectedOptions)
        .map((option) => this.items[Number(option.value)])
        .map((item) => (typeof item === "object" ? item[this.itemValue || "value"] : item));
      this.$emit("update:modelValue", select.multiple ? selected : selected[0]);
    },
  },
  template: `<label>{{label}}<select :aria-label="$attrs['aria-label'] || label" :disabled="disabled" :multiple="multiple" :value="(multiple===true || multiple==='')?items.map((i,index)=>({i,index})).filter(({i})=>(modelValue??[]).includes(typeof i==='object'?i[itemValue||'value']:i)).map(({index})=>index):items.findIndex(i => (typeof i === 'object' ? i[itemValue || 'value'] : i) === modelValue)" @change="choose"><option v-for="(item,i) in items" :key="i" :value="i">{{title(item)}}</option></select></label>`,
});
export const autocomplete = defineComponent({
  name: "AutocompleteStub",
  extends: select,
  emits: ["update:modelValue", "update:search"],
  props: { filterKeys: Array, clearable: Boolean, chips: Boolean, noDataText: String },
});
const checkbox = defineComponent({
  props: ["modelValue", "label", "disabled"],
  emits: ["update:modelValue"],
  template:
    '<label>{{label}}<input type="checkbox" :aria-label="label" :checked="modelValue" :disabled="disabled" @change="$emit(\'update:modelValue\', $event.target.checked)"/></label>',
});
export const assessmentChartStub = defineComponent({
  name: "ReportChart",
  props: ["id", "title", "subtitle", "option", "height", "embedded", "showDownload"],
  template: '<div role="img" :aria-label="`${title}. ${subtitle}`" />',
});
export const stubs = {
  ...Object.fromEntries(
    [
      "v-card",
      "v-card-text",
      "v-card-title",
      "v-card-actions",
      "v-row",
      "v-col",
      "v-chip",
      "v-tabs",
      "v-tab",
      "v-list",
      "v-list-item",
      "v-alert",
      "v-container",
      "v-spacer",
    ].map((name) => [name, slot])
  ),
  "v-btn": button,
  "v-row": grid,
  "v-col": grid,
  "v-text-field": input,
  "v-textarea": input,
  "v-select": select,
  "v-autocomplete": autocomplete,
  "v-checkbox": checkbox,
  "v-switch": checkbox,
  "v-range-slider": defineComponent({
    name: "VRangeSlider",
    props: ["modelValue", "ticks", "valueFormat"],
    template: "<div :data-range=\"modelValue.join(',')\" />",
  }),
  "v-date-picker": defineComponent({
    name: "VDatePicker",
    props: ["modelValue", "disabled"],
    emits: ["update:modelValue"],
    template: '<div role="group" aria-label="Target date calendar" />',
  }),
  "v-date-input": defineComponent({
    name: "VDateInput",
    props: ["modelValue", "disabled", "label"],
    emits: ["update:modelValue"],
    template: '<label>{{ label }}<input readonly :disabled="disabled" /></label>',
  }),
  "v-slider": defineComponent({
    name: "VSlider",
    props: ["modelValue", "min", "max", "step", "disabled", "ticks", "valueFormat"],
    emits: ["update:modelValue"],
    template: `<input type="range" :aria-label="$attrs['aria-label']" :value="modelValue" :min="min" :max="max" :step="step" :disabled="disabled" @input="$emit('update:modelValue', Number($event.target.value))" />`,
  }),
  "v-dialog": defineComponent({
    props: ["modelValue"],
    template: '<div v-if="modelValue" role="dialog"><slot/></div>',
  }),
  "v-form": defineComponent({ template: "<form><slot/></form>" }),
  "v-data-table": defineComponent({
    props: ["items", "headers"],
    template:
      '<table><thead><tr><th v-for="h in headers" :key="h.key">{{h.title}}</th></tr></thead><tbody><slot name="item" v-for="item in items" :item="item"/></tbody><slot v-if="!items.length" name="no-data"/></table>',
  }),
  "v-table": { template: "<table><slot /></table>" },
  "v-icon": true,
  "v-progress-circular": true,
  "v-progress-linear": true,
};
export const context: CapabilityContext = {
  employeeId: 1,
  employee: { id: 1, firstName: "Ada", lastName: "One", lineManagerId: 2 },
  hasDirectReports: false,
  disciplineIds: [],
  teamIds: [],
  mobilityCoordinator: false,
  canManageSettings: false,
  routingBlockers: [],
};
export const framework: FrameworkSnapshot = {
  competencyId: 10,
  competencyName: "Engineer",
  disciplineId: 5,
  disciplineName: "Software",
  scaleVersionId: 20,
  levels: [
    { rank: 1, label: "Supported" },
    { rank: 2, label: "Independent" },
  ],
  criteria: [
    {
      criterionId: 30,
      criterionRevision: 1,
      code: "DELIVERY",
      name: "Delivery",
      description: "Deliver safely",
      targetRank: 2,
      anchors: [
        { rank: 1, text: "With guidance" },
        { rank: 2, text: "Own delivery end to end" },
      ],
    },
  ],
};
export const catalogue: CapabilityCatalogue = {
  disciplines: [{ id: 5, name: "Software" }],
  competencies: [
    {
      id: 10,
      name: "Engineer",
      disciplineId: 5,
      framework: {
        id: 40,
        revision: 1,
        scaleVersionId: 20,
        publishedAt: "2026-11-01T00:00:00.000Z",
      },
    },
    { id: 11, name: "Architect", disciplineId: 5, framework: null },
  ],
  roles: [],
  scale: null,
};
export const development: CapabilityDevelopment = {
  employeeId: 1,
  asAt: "2026-11-01T00:00:00.000Z",
  activeAwards: [],
  primaryCompetencyId: null,
  targets: [],
  actions: [],
  reviews: [],
};
const suppressed: ProtectedCount = { state: "suppressed", reason: "small_cell" };
export const teamSnapshot: CapabilityTeam = {
  team: { id: 7, name: "Product" },
  asAt: "2026-11-09T00:00:00.000Z",
  coverage: {
    activeEmployees: 8,
    withRole: 7,
    requiredQualificationRecognised: 4,
    requiredQualificationNotRecorded: 3,
    roleless: 1,
  },
  analytics: {
    scope: "fixed_current_role_benchmarks",
    asAt: "2026-11-09T00:00:00.000Z",
    roleless: { state: "not_configured", headcount: 1 },
    roleCohorts: [
      {
        state: "not_configured",
        role: { id: 1, name: "ENG-1", competencyId: 10 },
        headcount: 7,
        benchmarkRevision: 1,
        framework: null,
        quality: { state: "not_configured" },
        criteria: [],
        insights: [],
        caveats: [],
      },
    ],
    context: {
      cohortDefinition: "Current active team and role holders",
      denominatorDefinition: "Applicable person-criterion pairs",
      evidenceDefinition: "Compatible approved reviewer observations",
      ordering: ["Configured criticality"],
      limitations: ["No individual private drill-down"],
    },
  },
  workflow: {
    period: "all_time",
    cohort: "current_active_team",
    reviews: {
      total: suppressed,
      draft: suppressed,
      self_submitted: suppressed,
      reviewer_submitted: suppressed,
      approved: suppressed,
      rejected: suppressed,
      withdrawn: suppressed,
    },
    actions: {
      total: suppressed,
      acceptedTotal: suppressed,
      proposed: suppressed,
      planned: suppressed,
      in_progress: suppressed,
      completed: suppressed,
      declined: suppressed,
      cancelled: suppressed,
    },
  },
  matrix: {
    qualifications: [{ id: 10, name: "Engineer", disciplineId: 5, disciplineName: "Software" }],
    employees: Array.from({ length: 8 }, (_, index) => ({
      id: index + 1,
      firstName: "Employee",
      lastName: String(index + 1),
      role: index < 7 ? { id: 1, name: "ENG-1", title: "Software role", competencyId: 10 } : null,
      activeCompetencyIds: index < 4 ? [10] : [],
    })),
  },
};
export const summary: CapabilityReviewSummary = {
  id: 50,
  employeeId: 1,
  reviewerEmployeeId: 2,
  approverEmployeeId: 3,
  competencyId: 10,
  frameworkVersionId: 40,
  version: 4,
  state: "draft",
  subject: { id: 1, firstName: "Ada", lastName: "One" },
  reviewer: { id: 2, firstName: "Bob", lastName: "Two" },
  approver: { id: 3, firstName: "Cam", lastName: "Three" },
  competencyName: "Engineer",
  disciplineId: 5,
  disciplineName: "Software",
  nextActor: "subject",
  routingBlockers: [],
};
export const detail: CapabilityReviewDetail = {
  ...summary,
  framework: { id: 40, revision: 1, snapshot: framework },
  assessments: [],
  selfAssessment: null,
  reviewerAssessment: null,
  approverAssessment: null,
  selfSubmittedAt: null,
  reviewerSubmittedAt: null,
  decidedAt: null,
  decisionReason: null,
  belowTargetCriterionIds: [],
  award: null,
  activeAwards: [],
  primaryCompetencyId: null,
};
export const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
export function response(value: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => copy(value) } as Response;
}
export function session(employeeId = 1, role: SecurityRole | null = "user") {
  adoptSession({
    username: "test",
    employeeId,
    role,
    firstName: "Ada",
    lastName: "One",
    displayName: null,
    preferredMode: null,
    preferredScheme: null,
  });
}
export async function mountPage(
  component: Component,
  options: {
    path?: string;
    routes?: RouteRecordRaw[];
    actor?: CapabilityContext;
    sessionRole?: SecurityRole | null;
    fetch?: (url: string, init?: RequestInit) => Response | Promise<Response>;
  } = {}
) {
  session(options.actor?.employeeId ?? 1, options.sessionRole ?? "user");
  const fetchMock = vi.fn(
    (url: string, init?: RequestInit) =>
      options.fetch?.(url, init) ??
      response(
        url.endsWith("/context")
          ? (options.actor ?? context)
          : url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/me")
              ? development
              : url.endsWith("/reviews/50")
                ? detail
                : []
      )
  );
  vi.stubGlobal("fetch", fetchMock);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: options.routes ?? [{ path: "/:pathMatch(.*)*", component }],
  });
  await router.push(options.path ?? "/capability/development");
  await router.isReady();
  const capability = createCapabilityContext();
  capability.context.value = options.actor ?? context;
  const wrapper = mount(defineComponent({ template: "<router-view/>" }), {
    global: { plugins: [router], stubs, provide: { [capabilityContextKey as symbol]: capability } },
  });
  await flushPromises();
  return { wrapper, router, fetchMock, capability };
}
export async function press(wrapper: VueWrapper, label: string) {
  const found = wrapper.findAll("button").find((b) => b.text().trim() === label);
  if (!found) throw new Error(`Missing button ${label}: ${wrapper.text()}`);
  await found.trigger("click");
  await flushPromises();
}
export function writes(mock: ReturnType<typeof vi.fn>) {
  return mock.mock.calls
    .filter(
      (call: unknown[]) =>
        (call[1] as RequestInit | undefined)?.method && (call[1] as RequestInit).method !== "GET"
    )
    .map((call: unknown[]) => ({
      url: call[0],
      method: (call[1] as RequestInit).method,
      body: JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>,
    }));
}
