import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { defineComponent, type PropType } from "vue";
import {
  createMemoryHistory,
  createRouter,
  isNavigationFailure,
  NavigationFailureType,
  type Router,
} from "vue-router";
import { components, createVuetify } from "vuetify/dist/vuetify.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  HistoricalImportContext,
  HistoricalInspection,
  HistoricalPreview,
  HistoricalAssessmentSummary,
} from "@nlistly/shared";
import HistoricalAssessments from "@/pages/transfer/HistoricalAssessments.vue";
import HistoricalAssessmentImport from "@/pages/transfer/HistoricalAssessmentImport.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import { adoptSession, clearSession } from "@/composables/platform/useCurrentUser";

const slot = { template: "<div><slot /></div>" };
const field = (name: string) =>
  defineComponent({
    name,
    props: ["modelValue", "items", "disabled", "label", "loading"],
    emits: ["update:modelValue"],
    template: "<div><label>{{ label }}</label><slot /></div>",
  });
const stubs = {
  "page-header": {
    props: ["title", "subtitle"],
    template: "<header><h1>{{ title }}</h1><p>{{ subtitle }}</p></header>",
  },
  "notice-message": slot,
  "loading-indicator": slot,
  "v-card": { template: '<section><slot name="title" /><slot name="append" /><slot /></section>' },
  "v-card-text": slot,
  "v-card-title": slot,
  "v-card-actions": slot,
  "v-row": slot,
  "v-col": slot,
  "v-alert": slot,
  "v-chip": slot,
  "v-stepper": slot,
  "v-stepper-header": slot,
  "v-stepper-item": {
    props: ["title", "value", "disabled", "editable", "complete"],
    emits: ["click"],
    template: '<button :disabled="disabled" @click="$emit(\'click\')">{{ title }}</button>',
  },
  "v-list": slot,
  "v-list-item": {
    props: ["title", "subtitle"],
    template: '<div><strong>{{ title }}</strong><p>{{ subtitle }}</p><slot name="append" /></div>',
  },
  "v-spacer": true,
  "v-divider": true,
  "v-btn": {
    props: ["disabled", "loading", "to"],
    template: '<button :disabled="disabled || loading" :data-to="to"><slot /></button>',
  },
  "v-dialog": {
    name: "VDialog",
    props: ["modelValue", "persistent"],
    template: '<div v-if="modelValue" role="dialog"><slot /></div>',
  },
  "v-data-table": defineComponent({
    name: "VDataTable",
    props: { items: { type: Array as PropType<Record<string, unknown>[]>, default: () => [] } },
    template:
      '<table><tbody><template v-for="item in items" :key="String(item.id ?? item.row ?? item.filename)"><slot name="item" :item="item" /></template><tr v-if="!items.length"><td><slot name="no-data" /></td></tr></tbody></table>',
  }),
  "v-file-input": field("VFileInput"),
  "v-text-field": field("VTextField"),
  "v-select": field("VSelect"),
  "v-checkbox": field("VCheckbox"),
};
const context: HistoricalImportContext = {
  canImport: true,
  disciplines: [{ id: 2, name: "Software" }],
  profiles: [],
  frameworks: [
    {
      id: 20,
      revision: 3,
      snapshot: {
        competencyId: 10,
        competencyName: "Engineer",
        disciplineId: 2,
        disciplineName: "Software",
        scaleVersionId: 30,
        levels: [
          { rank: 1, label: "0" },
          { rank: 2, label: "Practising" },
        ],
        criteria: [
          {
            criterionId: 40,
            criterionRevision: 1,
            name: "Design",
            description: "Design work",
            anchors: [],
            targetRank: 2,
          },
        ],
      },
    },
  ],
  criteria: [{ id: 40, code: "DES", name: "Design", disciplineId: 2, scaleVersionId: 30 }],
};
const inspection: HistoricalInspection = {
  filename: "alex_2020-03-02.xlsx",
  fileHash: "hash",
  namecode: "alex",
  suggestedDate: "2020-03-02",
  suggestedQualification: "Engineer",
  suggestedAssessor: "Old assessor",
  rows: [
    {
      row: 6,
      area: "Engineering",
      code: "DES",
      title: "Design",
      selfScore: "0",
      evidence: "Written evidence\nsecond line",
      assessorScore: "Practising",
      notes: "Separate comment",
    },
  ],
  warnings: ["Cached qualification is a suggestion only."],
};
const record: HistoricalAssessmentSummary = {
  id: 70,
  employeeId: 8,
  employeeName: "Alex Example",
  competencyId: 10,
  competencyName: "Engineer",
  disciplineName: "Software",
  assessmentDate: "2020-03-02",
  assessorName: "Old assessor",
  assessorVerified: false,
  importedAt: "2026-11-16T00:00:00Z",
};
const preview: HistoricalPreview = {
  token: "checked-token",
  files: [
    {
      filename: inspection.filename,
      employeeId: 8,
      competencyId: 10,
      assessmentDate: "2020-03-02",
      status: "new",
      contentHash: "content-hash",
      errors: [],
      warnings: ["Original assessor unverified"],
      criteria: 1,
    },
  ],
  employees: [
    {
      employeeId: 8,
      status: "imported",
      imported: 1,
      skipped: 0,
      qualification: "set",
      errors: [],
    },
  ],
};
function response(value: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => value } as Response;
}
function deferred() {
  let resolve!: (value: Response) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Response>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function api(handler?: (url: string, init?: RequestInit) => Promise<Response> | undefined) {
  return vi.fn(
    (url: string, init?: RequestInit): Promise<Response> =>
      handler?.(url, init) ??
      Promise.resolve(
        response(
          url.endsWith("/context")
            ? context
            : url.endsWith("/records")
              ? [record]
              : url.includes("/employee-match?")
                ? [{ id: 8, name: "Alex Example" }]
                : url.endsWith("/inspect")
                  ? inspection
                  : url.endsWith("/preview")
                    ? preview
                    : []
        )
      )
  );
}
function control(wrapper: VueWrapper, selector: string | typeof ConfirmDialog) {
  const component =
    typeof selector === "string"
      ? (wrapper.getComponent(selector) as VueWrapper)
      : wrapper.getComponent(selector);
  return {
    vm: component.vm,
    props: (name: string): unknown => (component.props() as Record<string, unknown>)[name],
  };
}
function set(wrapper: VueWrapper, test: string, value: unknown) {
  control(wrapper, `[data-test="${test}"]`).vm.$emit("update:modelValue", value);
  return flushPromises();
}
function button(wrapper: VueWrapper, text: string) {
  const found = wrapper.findAll("button").find((item) => item.text().trim() === text);
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}
async function choose(wrapper: VueWrapper, names = [inspection.filename]) {
  await set(
    wrapper,
    "historical-files",
    names.map(
      (name) =>
        new File(["Workbook"], name, {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        })
    )
  );
  await vi.waitFor(() => expect(wrapper.find('[data-test="source-rows"]').exists()).toBe(true));
  await flushPromises();
}
async function confirmMetadata(wrapper: VueWrapper) {
  await set(wrapper, "qualification-confirmed", true);
  await set(wrapper, "validity-confirmed", true);
  await set(wrapper, "mapping-confirmed", true);
  await wrapper.get('[data-test="historical-review-step-4"]').trigger("click");
}

const historicalImportPath = "/data-transfer/historical-import";
async function mountPage(importMode = true) {
  const path = importMode ? historicalImportPath : "/data-transfer/historical-assessments";
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path, component: importMode ? HistoricalAssessmentImport : HistoricalAssessments },
      {
        path: "/data-transfer",
        component: { template: '<p data-test="left-page">Data transfer</p>' },
      },
    ],
  });
  await router.push(path);
  await router.isReady();
  return mount(defineComponent({ template: "<router-view />" }), {
    global: { plugins: [router], stubs },
  });
}
async function reenterPage(wrapper: VueWrapper) {
  const router = wrapper.vm.$router;
  const path = router.currentRoute.value.fullPath;
  await router.push("/data-transfer");
  await flushPromises();
  expect(wrapper.findComponent(HistoricalAssessments).exists()).toBe(false);
  expect(wrapper.get('[data-test="left-page"]').text()).toBe("Data transfer");
  await router.push(path);
  await flushPromises();
}
function unloadIsBlocked() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}
async function expectWriteNavigationBlocked(router: Router, wrapper: VueWrapper) {
  expect.soft(unloadIsBlocked()).toBe(true);
  const navigation = await router.push("/data-transfer");
  await flushPromises();
  expect(isNavigationFailure(navigation, NavigationFailureType.aborted)).toBe(true);
  expect(router.currentRoute.value.path).toBe(historicalImportPath);
  expect(wrapper.findComponent(HistoricalAssessments).exists()).toBe(true);
  expect(wrapper.find('[data-test="left-page"]').exists()).toBe(false);
}
async function mountRoutedPage() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal(
    "visualViewport",
    Object.assign(new EventTarget(), {
      width: 1280,
      height: 900,
      offsetLeft: 0,
      offsetTop: 0,
    })
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  }));
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: historicalImportPath, component: HistoricalAssessmentImport },
      { path: "/data-transfer/historical-assessments", component: HistoricalAssessments },
      {
        path: "/data-transfer",
        component: { template: '<p data-test="left-page">Data transfer</p>' },
      },
      {
        path: "/data-transfer/historical-assessments/:id",
        component: { template: "<p>Detail</p>" },
      },
    ],
  });
  await router.push(historicalImportPath);
  await router.isReady();
  const host = document.createElement("div");
  document.body.append(host);
  const wrapper = mount(defineComponent({ template: "<v-app><router-view /></v-app>" }), {
    attachTo: host,
    global: { plugins: [router, createVuetify({ components })] },
  });
  await flushPromises();
  return {
    wrapper,
    page: wrapper.getComponent(HistoricalAssessments) as unknown as VueWrapper,
    router,
    async choose() {
      const input = wrapper.get('input[type="file"]');
      Object.defineProperty(input.element, "files", {
        value: [new File(["Workbook"], inspection.filename)],
        configurable: true,
      });
      await input.trigger("change");
      await vi.waitFor(() =>
        expect(document.querySelector('[data-test="source-rows"]')).not.toBeNull()
      );
      await flushPromises();
    },
    async confirmMetadata() {
      for (const name of ["qualification-confirmed", "validity-confirmed", "mapping-confirmed"]) {
        (document.querySelector(`[data-test="${name}"] input`) as HTMLInputElement).click();
        await flushPromises();
      }
      (document.querySelector('[data-test="historical-review-step-4"]') as HTMLElement).click();
      await flushPromises();
    },
    async click(label: string) {
      const item = Array.from(document.querySelectorAll("button")).find(
        (button) => button.textContent?.trim() === label
      );
      if (!item) throw new Error(`Missing button: ${label}`);
      item.click();
      await flushPromises();
    },
    dispose() {
      wrapper.unmount();
      host.remove();
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: true,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  }));
  adoptSession({
    username: "lead",
    displayName: null,
    employeeId: 1,
    firstName: "Lead",
    lastName: "User",
    role: "user",
    preferredMode: null,
    preferredScheme: null,
  });
});
afterEach(() => {
  clearSession();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("historical assessments", () => {
  it("remembers each file's wizard position and retains fields across file switches and closing", async () => {
    const fetch = api();
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper, [inspection.filename, "second.xlsx"]);
    const files = control(wrapper, '[data-test="selected-file"]').props("items") as Array<{
      value: number;
    }>;
    const title = () => wrapper.get('[data-test="historical-review-step-title"]').text();
    await wrapper.get('[data-test="historical-review-next"]').trigger("click");
    await set(wrapper, "assessment-date", "2020-04-03");
    await set(wrapper, "selected-file", files[1]!.value);
    expect(title()).toBe("Source");
    await wrapper.get('[data-test="historical-review-next"]').trigger("click");
    await set(wrapper, "qualification-confirmed", true);
    await set(wrapper, "validity-confirmed", true);
    await wrapper.get('[data-test="historical-review-next"]').trigger("click");
    expect(title()).toBe("Scores");
    await set(wrapper, "selected-file", files[0]!.value);
    expect(title()).toBe("People");
    expect(control(wrapper, '[data-test="assessment-date"]').props("modelValue")).toBe(
      "2020-04-03"
    );
    await button(wrapper, "Close review").trigger("click");
    await button(wrapper, "Review selected files").trigger("click");
    expect(title()).toBe("People");
    await set(wrapper, "selected-file", files[1]!.value);
    expect(title()).toBe("Scores");
    expect(
      fetch.mock.calls.filter(([url]) => /\/(profiles|preview|import)$/.test(url))
    ).toHaveLength(0);
    wrapper.unmount();
  });

  it("shows batch-wide readiness and prevents checking until every selected file is valid", async () => {
    const fetch = api();
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper, [inspection.filename, "second.xlsx"]);
    await wrapper.get('[data-test="historical-review-next"]').trigger("click");
    await set(wrapper, "qualification-confirmed", true);
    await set(wrapper, "validity-confirmed", true);
    await wrapper.get('[data-test="historical-review-next"]').trigger("click");
    await set(wrapper, "mapping-confirmed", true);
    await wrapper.get('[data-test="historical-review-next"]').trigger("click");
    expect(wrapper.get('[data-test="historical-review-batch"]').text()).toContain(
      "Needs People, Scores"
    );
    expect(button(wrapper, "Check import").attributes()).toHaveProperty("disabled");
    await wrapper.get('[aria-label="Review second.xlsx"]').trigger("click");
    expect(wrapper.get('[data-test="historical-review-step-title"]').text()).toBe("People");
    await set(wrapper, "qualification-confirmed", true);
    await set(wrapper, "validity-confirmed", true);
    await wrapper.get('[data-test="historical-review-next"]').trigger("click");
    await set(wrapper, "mapping-confirmed", true);
    await wrapper.get('[data-test="historical-review-next"]').trigger("click");
    expect(button(wrapper, "Check import").attributes()).not.toHaveProperty("disabled");
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/preview"))).toHaveLength(0);
    await button(wrapper, "Check import").trigger("click");
    await flushPromises();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/preview"))).toHaveLength(1);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(0);
    wrapper.unmount();
  });

  it("guides Source, People and Scores into batch review without implicit writes or checks", async () => {
    const fetch = api();
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    const title = () => wrapper.get('[data-test="historical-review-step-title"]').text();
    const next = () => wrapper.get('[data-test="historical-review-next"]');
    expect(title()).toBe("Source");
    expect(wrapper.get('[data-test="historical-review-people"]').attributes("style")).toContain(
      "display: none"
    );
    await next().trigger("click");
    expect(title()).toBe("People");
    expect(next().attributes()).toHaveProperty("disabled");
    await set(wrapper, "qualification-confirmed", true);
    await set(wrapper, "validity-confirmed", true);
    await next().trigger("click");
    expect(title()).toBe("Scores");
    await set(wrapper, "level-Practising", null);
    await set(wrapper, "mapping-confirmed", true);
    expect(next().attributes()).toHaveProperty("disabled");
    await set(wrapper, "level-Practising", 2);
    await set(wrapper, "level-0", "unassessed");
    await set(wrapper, "mapping-confirmed", true);
    await next().trigger("click");
    expect(title()).toBe("Batch review");
    expect(
      fetch.mock.calls.filter(([url]) => /\/(profiles|preview|import)$/.test(url))
    ).toHaveLength(0);
    await wrapper.get('[data-test="historical-review-back"]').trigger("click");
    expect(title()).toBe("Scores");
    expect(control(wrapper, '[data-test="level-0"]').props("modelValue")).toBe("unassessed");
    await next().trigger("click");
    await button(wrapper, "Check import").trigger("click");
    await flushPromises();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/preview"))).toHaveLength(1);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(0);
    wrapper.unmount();
  });

  it("renders the historical file review in its extracted dialog and preserves the batch when reopened", async () => {
    const fetch = api();
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    const dialog = wrapper.findComponent({ name: "HistoricalAssessmentReviewDialog" });
    expect(dialog.exists()).toBe(true);
    expect(dialog.text()).toContain("Review historical assessments");
    await set(wrapper, "assessment-date", "2020-04-03");
    await button(wrapper, "Close review").trigger("click");
    expect(wrapper.find('[data-test="source-rows"]').exists()).toBe(false);
    await button(wrapper, "Review selected files").trigger("click");
    expect(control(wrapper, '[data-test="assessment-date"]').props("modelValue")).toBe(
      "2020-04-03"
    );
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/inspect"))).toHaveLength(1);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(0);
    wrapper.unmount();
  });

  it("previews and confirms recording an existing profile qualification as a formal award", async () => {
    const checked = structuredClone(preview);
    checked.files[0]!.status = "duplicate";
    checked.employees[0] = {
      ...checked.employees[0]!,
      imported: 0,
      skipped: 1,
      qualification: "reconciled",
    };
    const fetch = api((url) =>
      url.endsWith("/preview")
        ? Promise.resolve(response(checked))
        : url.endsWith("/import")
          ? Promise.resolve(response(checked.employees))
          : undefined
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    await confirmMetadata(wrapper);
    await button(wrapper, "Check import").trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="import-preview"]').text()).toContain(
      "Record existing profile qualification as an award"
    );
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(0);
    await button(wrapper, "Review and import").trigger("click");
    control(wrapper, ConfirmDialog).vm.$emit("confirm");
    await flushPromises();
    expect(wrapper.get('[data-test="import-results"]').text()).toContain(
      "Record existing profile qualification as an award"
    );
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(1);
    wrapper.unmount();
  });

  it("offers compatible outside-target criteria and confirms an additive repair separately from checking", async () => {
    const scoped = structuredClone(context);
    scoped.criteria.push({
      id: 42,
      code: "PM3_3",
      name: "Project objectives",
      disciplineId: 2,
      scaleVersionId: 30,
    });
    const inspected = structuredClone(inspection);
    inspected.rows.push({
      ...inspection.rows[0]!,
      row: 7,
      code: "PM3_3",
      title: "Project objectives",
      selfScore: "0",
      assessorScore: "Practising",
    });
    const checked = structuredClone(preview);
    checked.files[0]!.status = "supplement";
    checked.files[0]!.criteria = 2;
    checked.employees[0] = {
      ...checked.employees[0]!,
      imported: 0,
      supplemented: 1,
      qualification: "unchanged",
    };
    const fetch = api((url) =>
      url.endsWith("/context")
        ? Promise.resolve(response(scoped))
        : url.endsWith("/inspect")
          ? Promise.resolve(response(inspected))
          : url.endsWith("/preview")
            ? Promise.resolve(response(checked))
            : url.endsWith("/import")
              ? Promise.resolve(response(checked.employees))
              : undefined
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    expect(control(wrapper, '[data-test="criterion-PM3_3"]').props("modelValue")).toBe(42);
    expect(control(wrapper, '[data-test="criterion-PM3_3"]').props("items")).toContainEqual({
      value: 42,
      title: "PM3_3: Project objectives · Outside qualification targets",
    });
    await set(wrapper, "level-0", "unassessed");
    await confirmMetadata(wrapper);
    expect(button(wrapper, "Check import").attributes("disabled")).toBeUndefined();
    await button(wrapper, "Check import").trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="import-preview"]').text()).toContain("Add omitted evidence");
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(0);
    await button(wrapper, "Review and import").trigger("click");
    control(wrapper, ConfirmDialog).vm.$emit("confirm");
    await flushPromises();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(1);
    expect(wrapper.get('[data-test="import-results"]').text()).toContain(
      "Added omitted evidence to 1 existing assessment"
    );
    const payload = JSON.parse(
      String(fetch.mock.calls.find(([url]) => url.endsWith("/import"))?.[1]?.body)
    );
    expect(payload.files[0].mapping.criteria.PM3_3).toBe(42);
    expect(payload.files[0].mapping.excludedCodes).not.toContain("PM3_3");
    expect(payload.files[0].mapping.levels["0"]).toBe("unassessed");
    wrapper.unmount();
  });

  it("offers an explicit Not assessed source-score mapping and submits it distinctly from an unmapped score", async () => {
    const fetch = api();
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    await confirmMetadata(wrapper);
    const select = control(wrapper, '[data-test="level-Practising"]');
    expect(select.props("items")).toContainEqual({ title: "Not assessed", value: "unassessed" });
    await set(wrapper, "level-Practising", "unassessed");
    await confirmMetadata(wrapper);
    expect(button(wrapper, "Check import").attributes("disabled")).toBeUndefined();
    await button(wrapper, "Check import").trigger("click");
    await flushPromises();
    const request = fetch.mock.calls.find(([url]) => url.endsWith("/preview"));
    expect(JSON.parse(String(request?.[1]?.body)).files[0].mapping.levels.Practising).toBe(
      "unassessed"
    );
    await set(wrapper, "level-Practising", null);
    expect(button(wrapper, "Check import").attributes("disabled")).toBeDefined();
    wrapper.unmount();
  });
  it("loads only scoped private records without import context or mutations, even for an import-authorised lead", async () => {
    const fetch = api();
    vi.stubGlobal("fetch", fetch);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/data-transfer/historical-assessments", component: HistoricalAssessments },
        {
          path: "/data-transfer",
          component: { template: '<p data-test="left-page">Data transfer</p>' },
        },
      ],
    });
    await router.push("/data-transfer/historical-assessments");
    await router.isReady();
    const wrapper = mount(defineComponent({ template: "<router-view />" }), {
      global: { plugins: [router], stubs },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("Alex Example");
    expect(wrapper.find('[data-test="import-section"]').exists()).toBe(false);
    expect(wrapper.findComponent(ConfirmDialog).exists()).toBe(false);
    expect(wrapper.findComponent('[data-test="historical-files"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Retry import options");
    await reenterPage(wrapper);
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"])).toEqual([
      ["/api/data-transfer/historical/records", "GET"],
      ["/api/data-transfer/historical/records", "GET"],
    ]);
    expect(button(wrapper, "Back to My Development").attributes("data-to")).toBe(
      "/capability/development"
    );
    expect(button(wrapper, "View").attributes("data-to")).toBe(
      "/data-transfer/historical-assessments/70"
    );
    wrapper.unmount();
  });
  it.each([true, false])(
    "uses live import context authority (%s) on the standalone importer without widening private history",
    async (canImport) => {
      const fetch = api((url) =>
        url.endsWith("/context") ? Promise.resolve(response({ ...context, canImport })) : undefined
      );
      vi.stubGlobal("fetch", fetch);
      const wrapper = await mountPage();
      await flushPromises();
      expect(wrapper.getComponent(HistoricalAssessments).props("importMode")).toBe(true);
      expect(wrapper.get("h1").text()).toBe("Import historical assessments");
      expect(wrapper.find('[data-test="import-section"]').exists()).toBe(canImport);
      expect(wrapper.text()).toContain("Alex Example");
      expect(button(wrapper, "View private history").attributes("data-to")).toBe(
        "/data-transfer/historical-assessments"
      );
      expect(button(wrapper, "View").attributes("data-to")).toBe(
        "/data-transfer/historical-assessments/70"
      );
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        "/api/data-transfer/historical/context",
        "/api/data-transfer/historical/records",
      ]);
      expect(fetch.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(
        true
      );
      wrapper.unmount();
    }
  );
  it("requires explicit re-award consent, rechecks the preview, and submits the confirmed qualification", async () => {
    const fetch = api((url, init) => {
      if (url.endsWith("/preview")) {
        const body = JSON.parse(String(init?.body));
        return Promise.resolve(
          response({
            ...preview,
            employees: [
              {
                ...preview.employees[0],
                qualification: body.reaward?.["8"] === 10 ? "reawarded" : "revoked_conflict",
              },
            ],
          })
        );
      }
      if (url.endsWith("/import"))
        return Promise.resolve(response([{ ...preview.employees[0], qualification: "reawarded" }]));
      return undefined;
    });
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    await confirmMetadata(wrapper);
    expect(control(wrapper, '[data-test="reaward-8"]').props("modelValue")).toBe(false);
    await button(wrapper, "Check import").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Revoked recognition conflict");
    await set(wrapper, "reaward-8", true);
    expect(wrapper.find('[data-test="import-preview"]').exists()).toBe(false);
    await set(wrapper, "backfill-8", null);
    await set(wrapper, "backfill-8", 10);
    expect(control(wrapper, '[data-test="reaward-8"]').props("modelValue")).toBe(false);
    await set(wrapper, "reaward-8", true);
    await button(wrapper, "Check import").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Re-award revoked qualification");
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(0);
    await button(wrapper, "Review and import").trigger("click");
    await button(wrapper, "Import historical records").trigger("click");
    await flushPromises();
    const submitted = fetch.mock.calls.find(([url]) => url.endsWith("/import"));
    expect(JSON.parse(String(submitted?.[1]?.body))).toMatchObject({
      reaward: { "8": 10 },
      token: "checked-token",
    });
    wrapper.unmount();
  });
  it.each(["success", "error"])(
    "ignores stale FileReader %s after replacing a workbook",
    async (completion) => {
      const held: FileReader[] = [];
      vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementationOnce(function (
        this: FileReader
      ) {
        held.push(this);
      });
      const fetch = api();
      vi.stubGlobal("fetch", fetch);
      const wrapper = await mountPage();
      await flushPromises();
      await set(wrapper, "historical-files", [new File(["Old bytes"], "old.xlsx")]);
      await choose(wrapper, ["replacement.xlsx"]);
      const reader = held[0] ?? null;
      expect(reader).not.toBeNull();
      if (!reader) throw new Error("Workbook reader was not captured.");
      if (completion === "success") {
        Object.defineProperty(reader, "result", {
          value: `data:application/octet-stream;base64,${btoa("Obsolete bytes")}`,
        });
        reader.dispatchEvent(new ProgressEvent("load"));
      } else reader.dispatchEvent(new ProgressEvent("error"));
      await flushPromises();
      const inspections = fetch.mock.calls.filter(([url]) => url.endsWith("/inspect"));
      expect(inspections).toHaveLength(1);
      expect(JSON.parse(String(inspections[0]?.[1]?.body)).filename).toBe("replacement.xlsx");
      expect(wrapper.text()).not.toContain("Unable to read workbook");
    }
  );

  it.each(["employee", "assessor"] as const)(
    "matches a real %s identity only through the exact purpose-bound endpoint and ignores old query completion",
    async (kind) => {
      const pending = deferred();
      const fetch = api((url) =>
        url.endsWith("namecode=old")
          ? pending.promise
          : url.endsWith("namecode=Case%2BName")
            ? Promise.resolve(response([{ id: 9, name: "Matched Employee" }]))
            : undefined
      );
      vi.stubGlobal("fetch", fetch);
      const wrapper = await mountPage();
      await flushPromises();
      await choose(wrapper);
      await set(wrapper, `${kind}-query`, "old");
      await button(
        wrapper,
        kind === "employee" ? "Match employee" : "Match original assessor"
      ).trigger("click");
      await set(wrapper, `${kind}-query`, "Case+Name");
      await button(
        wrapper,
        kind === "employee" ? "Match employee" : "Match original assessor"
      ).trigger("click");
      await flushPromises();
      pending.resolve(response([{ id: 88, name: "Obsolete match" }]));
      await flushPromises();
      expect(control(wrapper, `[data-test="${kind}-choice"]`).props("modelValue")).toBe(9);
      expect(wrapper.text()).not.toContain("Obsolete match");
      if (kind === "assessor") {
        await confirmMetadata(wrapper);
        await button(wrapper, "Check import").trigger("click");
        await flushPromises();
        const payload = JSON.parse(
          String(fetch.mock.calls.find(([url]) => url.endsWith("/preview"))?.[1]?.body)
        );
        expect(payload.files[0]).toMatchObject({
          assessorEmployeeId: 9,
          assessorLabel: "Old assessor",
        });
      }
      expect(
        fetch.mock.calls.every(([url]) => url.startsWith("/api/data-transfer/historical"))
      ).toBe(true);
    }
  );
  it.each(["saved profile", "source columns"] as const)(
    "HUI-01 recovers an initial layout failure through %s without opening import gates early",
    async (configuration) => {
      const pending = deferred();
      const mapping = {
        columns: {
          area: "A",
          code: "D",
          title: "C",
          selfScore: "E",
          evidence: "F",
          assessorScore: "G",
          notes: "H",
        },
        criteria: { DES: 40 },
        levels: { "0": 1, Practising: 2 },
        excludedCodes: [],
      };
      const fetch = api((url, init) => {
        if (url.endsWith("/context"))
          return Promise.resolve(
            response({
              ...context,
              profiles: [
                { id: 55, name: "Alternate layout", disciplineId: 2, version: 1, mapping },
              ],
            })
          );
        if (url.endsWith("/inspect"))
          return JSON.parse(String(init?.body)).columns.code === "D"
            ? pending.promise
            : Promise.resolve(
                response({ error: "Row 6 needs both a criterion code and title." }, 400)
              );
        return undefined;
      });
      vi.stubGlobal("fetch", fetch);
      const wrapper = await mountPage();
      await flushPromises();
      await set(wrapper, "historical-files", [new File(["Workbook"], inspection.filename)]);
      await vi.waitFor(() =>
        expect(wrapper.text()).toContain("Row 6 needs both a criterion code and title.")
      );
      expect(wrapper.findComponent('[data-test="framework"]').exists()).toBe(true);
      expect(wrapper.findComponent('[data-test="column-code"]').exists()).toBe(true);
      expect(wrapper.findComponent('[data-test="mapping-profile"]').exists()).toBe(true);
      expect(wrapper.findComponent('[data-test="qualification-confirmed"]').exists()).toBe(false);
      expect(wrapper.findComponent('[data-test="mapping-confirmed"]').exists()).toBe(false);
      expect(
        wrapper.get('[data-test="historical-review-step-4"]').attributes("disabled")
      ).toBeDefined();
      await wrapper.get('[data-test="historical-review-step-4"]').trigger("click");
      control(wrapper, ConfirmDialog).vm.$emit("confirm");
      if (configuration === "saved profile") await set(wrapper, "mapping-profile", 55);
      else await set(wrapper, "column-code", "D");
      await button(wrapper, "Re-inspect source columns").trigger("click");
      await flushPromises();
      expect(wrapper.findComponent('[data-test="mapping-confirmed"]').exists()).toBe(false);
      expect(control(wrapper, ConfirmDialog).props("modelValue")).toBe(false);
      expect(fetch.mock.calls.filter(([url]) => /\/(preview|import)$/.test(url))).toHaveLength(0);
      const inspections = fetch.mock.calls.filter(([url]) => url.endsWith("/inspect"));
      expect(inspections.map(([, init]) => JSON.parse(String(init?.body)).columns.code)).toEqual([
        "B",
        "D",
      ]);
      pending.resolve(response(inspection));
      await flushPromises();
      expect(wrapper.get('[data-test="source-rows"]').text()).toContain("Written evidence");
      expect(control(wrapper, '[data-test="column-code"]').props("modelValue")).toBe("D");
      expect(control(wrapper, '[data-test="mapping-confirmed"]').props("modelValue")).toBe(false);
      expect(
        wrapper.get('[data-test="historical-review-step-4"]').attributes("disabled")
      ).toBeDefined();
      await confirmMetadata(wrapper);
      expect(button(wrapper, "Check import").attributes("disabled")).toBeUndefined();
      await button(wrapper, "Check import").trigger("click");
      await flushPromises();
      expect(
        JSON.parse(String(fetch.mock.calls.find(([url]) => url.endsWith("/preview"))?.[1]?.body))
          .files[0].mapping.columns.code
      ).toBe("D");
      expect(control(wrapper, ConfirmDialog).props("modelValue")).toBe(false);
      expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(0);
    }
  );
  it.each(["succeeded", "failed"] as const)(
    "HUI-02 retains complete saved-profile mappings across changed code/score columns when initial inspection %s",
    async (initial) => {
      const mapping = {
        columns: {
          area: "A",
          code: "D",
          title: "C",
          selfScore: "J",
          evidence: "F",
          assessorScore: "K",
          notes: "H",
        },
        criteria: { LEGACY: 40, OMIT: null },
        levels: { ZeroText: 2, ReviewerText: 1, Ignored: null },
        excludedCodes: ["OMIT"],
      };
      const fetch = api((url, init) => {
        if (url.endsWith("/context"))
          return Promise.resolve(
            response({
              ...context,
              frameworks: [
                {
                  ...context.frameworks[0]!,
                  snapshot: {
                    ...context.frameworks[0]!.snapshot,
                    levels: [
                      ...context.frameworks[0]!.snapshot.levels,
                      { rank: 3, label: "ZeroText" },
                      { rank: 4, label: "Ignored" },
                    ],
                  },
                },
              ],
              profiles: [{ id: 55, name: "Legacy scores", disciplineId: 2, version: 1, mapping }],
            })
          );
        if (url.endsWith("/inspect")) {
          const columns = JSON.parse(String(init?.body)).columns;
          if (columns.code === "D" && columns.selfScore === "J" && columns.assessorScore === "K")
            return Promise.resolve(
              response({
                ...inspection,
                rows: [
                  {
                    ...inspection.rows[0]!,
                    code: "LEGACY",
                    title: "Old nonmatching title",
                    selfScore: "ZeroText",
                    assessorScore: "ReviewerText",
                  },
                  {
                    ...inspection.rows[0]!,
                    row: 7,
                    code: "OMIT",
                    selfScore: "Ignored",
                    assessorScore: null,
                  },
                ],
              })
            );
          if (initial === "failed")
            return Promise.resolve(
              response({ error: "Row 6 needs both a criterion code and title." }, 400)
            );
        }
        return undefined;
      });
      vi.stubGlobal("fetch", fetch);
      const wrapper = await mountPage();
      await flushPromises();
      if (initial === "succeeded") await choose(wrapper);
      else {
        await set(wrapper, "historical-files", [new File(["Workbook"], inspection.filename)]);
        await vi.waitFor(() =>
          expect(wrapper.text()).toContain("Row 6 needs both a criterion code and title.")
        );
      }
      await set(wrapper, "mapping-profile", 55);
      await button(wrapper, "Re-inspect source columns").trigger("click");
      await flushPromises();
      expect(control(wrapper, '[data-test="criterion-LEGACY"]').props("modelValue")).toBe(40);
      expect(control(wrapper, '[data-test="level-ZeroText"]').props("modelValue")).toBe(2);
      expect(control(wrapper, '[data-test="level-ReviewerText"]').props("modelValue")).toBe(1);
      expect(control(wrapper, '[data-test="criterion-OMIT"]').props("modelValue")).toBeNull();
      expect(control(wrapper, '[data-test="level-Ignored"]').props("modelValue")).toBeNull();
      expect(control(wrapper, '[data-test="mapping-confirmed"]').props("modelValue")).toBe(false);
      expect(
        wrapper.get('[data-test="historical-review-step-4"]').attributes("disabled")
      ).toBeDefined();
      await confirmMetadata(wrapper);
      expect(button(wrapper, "Check import").attributes("disabled")).toBeUndefined();
      await button(wrapper, "Check import").trigger("click");
      await flushPromises();
      const payload = JSON.parse(
        String(fetch.mock.calls.find(([url]) => url.endsWith("/preview"))?.[1]?.body)
      );
      expect(payload.files[0].mapping).toEqual(mapping);
      expect(mapping.criteria).toEqual({ LEGACY: 40, OMIT: null });
      expect(mapping.levels).toEqual({ ZeroText: 2, ReviewerText: 1, Ignored: null });
    }
  );
  it("adopts the complete persisted profile mapping on readback, not only its optimistic-lock version", async () => {
    const mapping = {
      columns: {
        area: "A",
        code: "B",
        title: "C",
        selfScore: "E",
        evidence: "F",
        assessorScore: "G",
        notes: "H",
      },
      criteria: { DES: 40 },
      levels: { "0": 2, Practising: 2 },
      excludedCodes: [],
    };
    let saved = false;
    const fetch = api((url) => {
      if (url.endsWith("/profiles")) {
        saved = true;
        return Promise.resolve(response({ saved: true }));
      }
      if (url.endsWith("/context") && saved)
        return Promise.resolve(
          response({
            ...context,
            profiles: [{ id: 55, name: "Current profile", disciplineId: 2, version: 2, mapping }],
          })
        );
      return undefined;
    });
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    await set(wrapper, "profile-name", "Current profile");
    await button(wrapper, "Save mapping profile").trigger("click");
    await flushPromises();
    expect(control(wrapper, '[data-test="level-0"]').props("modelValue")).toBe(2);
    expect(control(wrapper, '[data-test="mapping-confirmed"]').props("modelValue")).toBe(false);
  });
  it("keeps history usable when import options fail and recovers through read-only route re-entry", async () => {
    let contexts = 0;
    const fetch = api((url) =>
      url.endsWith("/context") && ++contexts === 1
        ? Promise.resolve(response({ error: "Options temporarily unavailable" }, 503))
        : undefined
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    expect(wrapper.text()).toContain("Alex Example");
    expect(wrapper.text()).toContain("Options temporarily unavailable");
    expect(wrapper.find('[data-test="import-section"]').exists()).toBe(false);
    await reenterPage(wrapper);
    expect(wrapper.find('[data-test="import-section"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("Options temporarily unavailable");
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"])).toEqual([
      ["/api/data-transfer/historical/context", "GET"],
      ["/api/data-transfer/historical/records", "GET"],
      ["/api/data-transfer/historical/context", "GET"],
      ["/api/data-transfer/historical/records", "GET"],
    ]);
    wrapper.unmount();
  });

  it("keeps import failures inside confirmation and requires another preview instead of replaying the token", async () => {
    const fetch = api((url) =>
      url.endsWith("/import")
        ? Promise.resolve(response({ error: "Preview expired" }, 409))
        : undefined
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    await confirmMetadata(wrapper);
    await button(wrapper, "Check import").trigger("click");
    await flushPromises();
    await button(wrapper, "Review and import").trigger("click");
    await button(wrapper, "Import historical records").trigger("click");
    await flushPromises();
    expect(wrapper.findComponent(ConfirmDialog).text()).toContain("Preview expired");
    expect(control(wrapper, ConfirmDialog).props("modelValue")).toBe(true);
    control(wrapper, ConfirmDialog).vm.$emit("confirm");
    await flushPromises();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(1);
    expect(control(wrapper, '[data-test="historical-files"]').props("modelValue")).toHaveLength(1);
  });

  it("can recover a rejected profile update by reading the latest version without claiming a save", async () => {
    const mapping = {
      columns: {
        area: "A",
        code: "B",
        title: "C",
        selfScore: "E",
        evidence: "F",
        assessorScore: "G",
        notes: "H",
      },
      criteria: { DES: 40 },
      levels: { "0": 1, Practising: 2 },
      excludedCodes: [],
    };
    const profile = { id: 55, name: "Existing profile", disciplineId: 2, version: 2, mapping };
    const fetch = api((url) =>
      url.endsWith("/context")
        ? Promise.resolve(response({ ...context, profiles: [profile] }))
        : url.endsWith("/profiles")
          ? Promise.resolve(
              response({ error: "Refresh the saved mapping before updating it." }, 409)
            )
          : undefined
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    await set(wrapper, "mapping-profile", 55);
    await button(wrapper, "Save mapping profile").trigger("click");
    await flushPromises();
    expect(wrapper.get('[role="dialog"]').text()).toContain("Refresh the saved mapping");
    await button(wrapper, "Refresh profiles").trigger("click");
    await flushPromises();
    expect(wrapper.get('[role="dialog"]').text()).toContain("Mapping profiles refreshed");
    expect(wrapper.get('[role="dialog"]').text()).not.toContain("Mapping profile saved");
  });
  it("applies scoped reusable mappings without inferring explicit nulls, and resets the selected profile when changing discipline", async () => {
    const mapping = {
      columns: {
        area: "A",
        code: "B",
        title: "C",
        selfScore: "E",
        evidence: "J",
        assessorScore: "G",
        notes: "H",
      },
      criteria: { DES: null },
      levels: { "0": null, Practising: 2 },
      excludedCodes: [],
    };
    const other = {
      ...context.frameworks[0]!,
      id: 21,
      snapshot: {
        ...context.frameworks[0]!.snapshot,
        disciplineId: 3,
        disciplineName: "Systems",
        scaleVersionId: 31,
        levels: [{ rank: 4, label: "0" }],
        criteria: [{ ...context.frameworks[0]!.snapshot.criteria[0]!, criterionId: 50 }],
      },
    };
    const fetch = api((url) =>
      url.endsWith("/context")
        ? Promise.resolve(
            response({
              ...context,
              frameworks: [...context.frameworks, other],
              criteria: [
                ...context.criteria,
                { id: 50, code: "DES", name: "Design", disciplineId: 3, scaleVersionId: 31 },
              ],
              profiles: [
                { id: 55, name: "Software only", disciplineId: 2, version: 1, mapping },
                { id: 56, name: "Systems only", disciplineId: 3, version: 1, mapping },
              ],
            })
          )
        : undefined
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    expect(
      (
        control(wrapper, '[data-test="mapping-profile"]').props("items") as Array<{ value: number }>
      ).map((item) => item.value)
    ).toEqual([55]);
    await set(wrapper, "mapping-profile", 55);
    expect(control(wrapper, '[data-test="criterion-DES"]').props("modelValue")).toBeNull();
    expect(control(wrapper, '[data-test="level-0"]').props("modelValue")).toBeNull();
    expect(control(wrapper, '[data-test="column-evidence"]').props("modelValue")).toBe("J");
    expect(control(wrapper, '[data-test="mapping-confirmed"]').props("modelValue")).toBe(false);
    expect(wrapper.text()).toContain("Re-inspect before confirming");
    await set(wrapper, "framework", 21);
    expect(control(wrapper, '[data-test="mapping-profile"]').props("modelValue")).toBeNull();
    expect(
      (
        control(wrapper, '[data-test="criterion-DES"]').props("items") as Array<{ value: number }>
      ).map((item) => item.value)
    ).toEqual([50]);
    expect(
      (control(wrapper, '[data-test="level-0"]').props("items") as Array<{ value: number }>).map(
        (item) => item.value
      )
    ).toEqual(["unassessed", 4]);
    expect(
      (
        control(wrapper, '[data-test="mapping-profile"]').props("items") as Array<{ value: number }>
      ).map((item) => item.value)
    ).toEqual([56]);
    expect(control(wrapper, '[data-test="qualification-confirmed"]').props("modelValue")).toBe(
      false
    );
  });
  it("recomputes suggestions for the selected framework but preserves explicit mapping decisions", async () => {
    const original = context.frameworks[0]!;
    const design = original.snapshot.criteria[0]!;
    const selected = {
      ...original,
      id: 21,
      snapshot: {
        ...original.snapshot,
        competencyId: 11,
        disciplineId: 3,
        disciplineName: "Systems",
        scaleVersionId: 31,
        criteria: [
          { ...design, criterionId: 43 },
          { ...design, criterionId: 41, name: "Planning" },
          { ...design, criterionId: 42, name: "Review" },
        ],
        levels: [
          { rank: 1, label: "Supported" },
          { rank: 2, label: "0" },
        ],
      },
    };
    const row = inspection.rows[0]!;
    const fetch = api((url) => {
      if (url.endsWith("/context"))
        return Promise.resolve(
          response({
            ...context,
            disciplines: [...context.disciplines, { id: 3, name: "Systems" }],
            frameworks: [original, selected],
            criteria: [
              ...context.criteria,
              { id: 41, code: "PLAN", name: "Planning", disciplineId: 3, scaleVersionId: 31 },
              { id: 42, code: "REV", name: "Review", disciplineId: 3, scaleVersionId: 31 },
              { id: 43, code: "DES", name: "Design", disciplineId: 3, scaleVersionId: 31 },
            ],
          })
        );
      if (url.endsWith("/inspect"))
        return Promise.resolve(
          response({
            ...inspection,
            rows: [
              row,
              { ...row, row: 7, code: "PLAN", title: "Legacy planning" },
              { ...row, row: 8, code: "REV", title: "Design" },
            ],
          })
        );
      return undefined;
    });
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    const value = (field: string) => control(wrapper, `[data-test="${field}"]`).props("modelValue");
    expect(value("criterion-PLAN")).toBeNull();
    expect(value("criterion-REV")).toBe(40);
    await set(wrapper, "criterion-DES", null);
    await set(wrapper, "level-Practising", "unassessed");

    await set(wrapper, "framework", 21);
    expect(value("criterion-PLAN")).toBe(41);
    expect(value("criterion-REV")).toBe(42);
    expect(value("criterion-DES")).toBeNull();
    expect(value("level-0")).toBe(2);
    expect(value("level-Practising")).toBe("unassessed");
    expect(value("mapping-confirmed")).toBe(false);

    await set(wrapper, "criterion-DES", 43);
    await confirmMetadata(wrapper);
    await button(wrapper, "Check import").trigger("click");
    await flushPromises();
    const checked = fetch.mock.calls.find(([url]) => url.endsWith("/preview"));
    expect(JSON.parse(String(checked?.[1]?.body)).files[0]).toMatchObject({
      frameworkVersionId: 21,
      mapping: {
        criteria: { DES: 43, PLAN: 41, REV: 42 },
        levels: { "0": 2, Practising: "unassessed" },
      },
    });
  });
  it("maps the remaining case variant when the duplicate row is excluded in the import dialog", async () => {
    const row = inspection.rows[0]!;
    const fetch = api((url) =>
      url.endsWith("/inspect")
        ? Promise.resolve(response({ ...inspection, rows: [row, { ...row, row: 7, code: "des" }] }))
        : undefined
    );
    vi.stubGlobal("fetch", fetch);
    const view = await mountRoutedPage();
    try {
      await view.choose();
      const value = () => control(view.page, '[data-test="criterion-des"]').props("modelValue");
      expect(value()).toBeNull();
      const exclude = [
        ...document.querySelectorAll<HTMLLabelElement>(".v-overlay--active label"),
      ].find((label) => label.textContent?.trim() === "Exclude source code DES")?.control;
      expect(exclude).toBeInstanceOf(HTMLInputElement);
      exclude!.click();
      await flushPromises();
      expect(value()).toBe(40);

      await view.confirmMetadata();
      await view.click("Check import");
      const checked = fetch.mock.calls.find(([url]) => url.endsWith("/preview"));
      expect(JSON.parse(String(checked?.[1]?.body)).files[0].mapping).toMatchObject({
        criteria: { des: 40 },
        excludedCodes: ["DES"],
      });
    } finally {
      view.dispose();
    }
  });
  it.each(["inspect", "match", "preview"] as const)(
    "ignores late %s successes and errors after file replacement or reset",
    async (phase) => {
      for (const reset of [false, true])
        for (const failure of [false, true]) {
          const pending = deferred();
          let delayed = false;
          const fetch = api((url, init) => {
            const target =
              phase === "match" ? url.includes("/employee-match?") : url.endsWith(`/${phase}`);
            if (target && !delayed) {
              delayed = true;
              return pending.promise;
            }
            if (url.endsWith("/inspect")) {
              const filename = (JSON.parse(String(init?.body)) as { filename: string }).filename;
              return Promise.resolve(
                response({
                  ...inspection,
                  filename,
                  namecode: "bea",
                  rows: [{ ...inspection.rows[0], evidence: "Replacement evidence" }],
                })
              );
            }
            if (url.includes("/employee-match?"))
              return Promise.resolve(response([{ id: 9, name: "Bea Example" }]));
            return undefined;
          });
          vi.stubGlobal("fetch", fetch);
          const wrapper = await mountPage();
          await flushPromises();
          await set(wrapper, "historical-files", [new File(["Workbook"], inspection.filename)]);
          if (phase === "preview") {
            await vi.waitFor(() =>
              expect(wrapper.find('[data-test="source-rows"]').exists()).toBe(true)
            );
            await confirmMetadata(wrapper);
            await button(wrapper, "Check import").trigger("click");
          }
          await vi.waitFor(() => expect(delayed).toBe(true));
          if (reset) await button(wrapper, "Reset batch").trigger("click");
          await choose(wrapper, ["replacement.xlsx"]);
          if (failure) pending.reject(new Error("Obsolete failure"));
          else
            pending.resolve(
              response(
                phase === "inspect"
                  ? { ...inspection, warnings: ["Obsolete inspection"] }
                  : phase === "match"
                    ? [{ id: 88, name: "Obsolete employee" }]
                    : preview
              )
            );
          await flushPromises();
          expect(wrapper.text()).not.toContain("Obsolete");
          expect(control(wrapper, '[data-test="employee-choice"]').props("modelValue")).toBe(9);
          expect(wrapper.get('[data-test="source-rows"]').text()).toContain("Replacement evidence");
          expect(wrapper.find('[data-test="import-preview"]').exists()).toBe(false);
          expect(control(wrapper, ConfirmDialog).props("modelValue")).toBe(false);
          wrapper.unmount();
        }
    }
  );

  it("ignores obsolete preview finally blocks while a newer check is still pending", async () => {
    const first = deferred();
    const second = deferred();
    let checks = 0;
    const fetch = api((url) =>
      url.endsWith("/preview") ? (++checks === 1 ? first.promise : second.promise) : undefined
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    await confirmMetadata(wrapper);
    await button(wrapper, "Check import").trigger("click");
    await set(wrapper, "assessor-label", "Updated unverified assessor");
    await button(wrapper, "Check import").trigger("click");
    first.resolve(response(preview));
    await flushPromises();
    expect(wrapper.text()).toContain("Checking proposed imports…");
    expect(wrapper.find('[data-test="import-preview"]').exists()).toBe(false);
    second.resolve(response({ ...preview, token: "new-token" }));
    await flushPromises();
    expect(wrapper.get('[data-test="import-preview"]').text()).toContain("Ready");
    await button(wrapper, "Review and import").trigger("click");
    await button(wrapper, "Cancel").trigger("click");
    control(wrapper, ConfirmDialog).vm.$emit("confirm");
    await flushPromises();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(0);
  });

  it("holds a successful profile write after failed readback and retries only the read", async () => {
    let saved = false;
    let readFailed = false;
    const mapping = {
      columns: {
        area: "A",
        code: "B",
        title: "C",
        selfScore: "E",
        evidence: "F",
        assessorScore: "G",
        notes: "H",
      },
      criteria: { DES: 40 },
      levels: { "0": 1, Practising: 2 },
      excludedCodes: [],
    };
    const fetch = api((url) => {
      if (url.endsWith("/profiles")) {
        saved = true;
        return Promise.resolve(response({ saved: true }));
      }
      if (url.endsWith("/context") && saved) {
        if (!readFailed) {
          readFailed = true;
          return Promise.resolve(response({ error: "Profile readback failed" }, 503));
        }
        return Promise.resolve(
          response({
            ...context,
            profiles: [{ id: 55, name: "Saved profile", disciplineId: 2, version: 1, mapping }],
          })
        );
      }
      return undefined;
    });
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    await set(wrapper, "profile-name", "Saved profile");
    await button(wrapper, "Save mapping profile").trigger("click");
    await flushPromises();
    expect(wrapper.get('[role="dialog"]').text()).toContain("Profile readback failed");
    expect(button(wrapper, "Save mapping profile").attributes("disabled")).toBeDefined();
    await button(wrapper, "Refresh profiles").trigger("click");
    await flushPromises();
    expect(control(wrapper, '[data-test="mapping-profile"]').props("modelValue")).toBe(55);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/profiles"))).toHaveLength(1);
  });
  it.each(["success", "write failure", "readback failure"] as const)(
    "HUI-03 protects pending import/write readback with real router-view and Vuetify dialogs, then releases after %s",
    async (completion) => {
      const pending = deferred();
      const readback = deferred();
      let reads = 0;
      const fetch = api((url) => {
        if (url.endsWith("/import")) return pending.promise;
        if (url.endsWith("/records") && ++reads > 1) return readback.promise;
        return undefined;
      });
      vi.stubGlobal("fetch", fetch);
      const removed = vi.spyOn(window, "removeEventListener");
      const view = await mountRoutedPage();
      const { wrapper, page, router } = view;
      try {
        expect(unloadIsBlocked()).toBe(false);
        await view.choose();
        await view.confirmMetadata();
        await view.click("Check import");
        expect(document.querySelector('[data-test="import-preview"]')?.textContent).toContain(
          "Ready"
        );
        const checked = JSON.parse(
          String(fetch.mock.calls.find(([url]) => url.endsWith("/preview"))?.[1]?.body)
        );
        await view.click("Review and import");
        await view.click("Import historical records");
        await view.click("Cancel");
        const confirmation = wrapper.getComponent(ConfirmDialog);
        expect(confirmation.props("modelValue")).toBe(true);
        expect(confirmation.props("loading")).toBe(true);
        expect(
          wrapper
            .findAllComponents({ name: "VDialog" })
            .every((dialog) => dialog.props("persistent"))
        ).toBe(true);
        confirmation.vm.$emit("confirm");
        await set(page, "assessor-label", "Late input event");
        await set(page, "historical-files", [new File(["Replacement"], "replacement.xlsx")]);
        expect(control(page, '[data-test="assessor-label"]').props("modelValue")).toBe(
          "Old assessor"
        );
        expect(
          (control(page, '[data-test="historical-files"]').props("modelValue") as File[]).map(
            (file) => file.name
          )
        ).toEqual([inspection.filename]);
        expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(1);
        expect(
          JSON.parse(String(fetch.mock.calls.find(([url]) => url.endsWith("/import"))?.[1]?.body))
        ).toEqual({ ...checked, token: preview.token });
        await expectWriteNavigationBlocked(router, wrapper);
        pending.resolve(
          completion === "write failure"
            ? response({ error: "Import unavailable" }, 503)
            : response(preview.employees)
        );
        await flushPromises();
        if (completion === "write failure") {
          expect(reads).toBe(1);
          expect(confirmation.props("modelValue")).toBe(true);
          expect(
            Array.from(document.querySelectorAll('[role="dialog"]')).find((dialog) =>
              dialog.textContent?.includes("Import the checked historical assessments?")
            )?.textContent
          ).toContain("Import unavailable");
          expect(control(page, '[data-test="historical-files"]').props("modelValue")).toHaveLength(
            1
          );
          expect(document.querySelector('[data-test="import-preview"]')).toBeNull();
          confirmation.vm.$emit("confirm");
          await view.click("Cancel");
        } else {
          expect(reads).toBe(2);
          expect(confirmation.props("loading")).toBe(true);
          await expectWriteNavigationBlocked(router, wrapper);
          readback.resolve(
            completion === "readback failure"
              ? response({ error: "History refresh unavailable" }, 503)
              : response([record])
          );
          await flushPromises();
          expect(confirmation.props("modelValue")).toBe(false);
          expect(wrapper.text()).toContain("Imported 1");
          expect(control(page, '[data-test="historical-files"]').props("modelValue")).toEqual([]);
          if (completion === "readback failure")
            expect(wrapper.text()).toContain("History refresh unavailable");
        }
        expect(confirmation.props("loading")).toBe(false);
        expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(1);
        expect(unloadIsBlocked()).toBe(false);
        expect(await router.push("/data-transfer")).toBeUndefined();
        await flushPromises();
        expect(wrapper.get('[data-test="left-page"]').text()).toBe("Data transfer");
        expect(wrapper.findComponent(HistoricalAssessments).exists()).toBe(false);
        expect(removed).toHaveBeenCalledWith("beforeunload", expect.any(Function));
        expect(unloadIsBlocked()).toBe(false);
      } finally {
        pending.resolve(response(preview.employees));
        readback.resolve(response([record]));
        await flushPromises();
        view.dispose();
      }
    }
  );
  it.each(["success", "write failure", "readback failure"] as const)(
    "HUI-03 protects profile writes/readback with real router-view and Vuetify dialogs, retains the draft and releases after %s",
    async (completion) => {
      const pending = deferred();
      const readback = deferred();
      let contexts = 0;
      const mapping = {
        columns: {
          area: "A",
          code: "B",
          title: "C",
          selfScore: "E",
          evidence: "F",
          assessorScore: "G",
          notes: "H",
        },
        criteria: { DES: 40 },
        levels: { "0": 1, Practising: 2 },
        excludedCodes: [],
      };
      const persisted = {
        ...context,
        profiles: [{ id: 55, name: "Saved profile", disciplineId: 2, version: 2, mapping }],
      };
      const fetch = api((url) => {
        if (url.endsWith("/profiles")) return pending.promise;
        if (url.endsWith("/context") && ++contexts > 1) return readback.promise;
        return undefined;
      });
      vi.stubGlobal("fetch", fetch);
      const removed = vi.spyOn(window, "removeEventListener");
      const view = await mountRoutedPage();
      const { wrapper, page, router } = view;
      try {
        expect(unloadIsBlocked()).toBe(false);
        await view.choose();
        await set(page, "profile-name", "Saved profile");
        await set(page, "assessor-label", "Current assessor draft");
        await view.click("Save mapping profile");
        await view.click("Save mapping profile");
        await view.click("Close review");
        expect(wrapper.getComponent({ name: "VDialog" }).props("persistent")).toBe(true);
        wrapper.getComponent({ name: "VDialog" }).vm.$emit("update:modelValue", false);
        await set(page, "profile-name", "Late name");
        await set(page, "assessment-date", "2022-01-01");
        expect(control(page, '[data-test="profile-name"]').props("modelValue")).toBe(
          "Saved profile"
        );
        expect(control(page, '[data-test="assessment-date"]').props("modelValue")).toBe(
          "2020-03-02"
        );
        expect(fetch.mock.calls.filter(([url]) => url.endsWith("/profiles"))).toHaveLength(1);
        await expectWriteNavigationBlocked(router, wrapper);
        pending.resolve(
          completion === "write failure"
            ? response({ error: "Profile conflict" }, 409)
            : response({ saved: true })
        );
        await flushPromises();
        if (completion === "write failure") {
          expect(contexts).toBe(1);
          expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
            "Profile conflict"
          );
        } else {
          expect(contexts).toBe(2);
          await view.click("Save mapping profile");
          await expectWriteNavigationBlocked(router, wrapper);
          readback.resolve(
            completion === "readback failure"
              ? response({ error: "Profile readback unavailable" }, 503)
              : response(persisted)
          );
          await flushPromises();
          if (completion === "readback failure") {
            expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
              "Profile readback unavailable"
            );
          } else {
            expect(control(page, '[data-test="mapping-profile"]').props("modelValue")).toBe(55);
            expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
              "Mapping profile saved and refreshed"
            );
          }
        }
        expect(fetch.mock.calls.filter(([url]) => url.endsWith("/profiles"))).toHaveLength(1);
        expect(control(page, '[data-test="historical-files"]').props("modelValue")).toHaveLength(1);
        expect(control(page, '[data-test="assessor-label"]').props("modelValue")).toBe(
          "Current assessor draft"
        );
        expect(wrapper.getComponent({ name: "VDialog" }).props("persistent")).toBe(false);
        if (completion !== "success")
          expect(control(page, '[data-test="profile-name"]').props("modelValue")).toBe(
            "Saved profile"
          );
        expect(unloadIsBlocked()).toBe(false);
        expect(await router.push("/data-transfer")).toBeUndefined();
        await flushPromises();
        expect(wrapper.findComponent(HistoricalAssessments).exists()).toBe(false);
        expect(wrapper.get('[data-test="left-page"]').text()).toBe("Data transfer");
        expect(removed).toHaveBeenCalledWith("beforeunload", expect.any(Function));
        expect(unloadIsBlocked()).toBe(false);
      } finally {
        pending.resolve(response({ saved: true }));
        readback.resolve(response(persisted));
        await flushPromises();
        view.dispose();
      }
    }
  );
  it("requires fresh confirmation when an already confirmed mapping or historical date is edited", async () => {
    const fetch = api();
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    await confirmMetadata(wrapper);
    await set(wrapper, "level-0", 2);
    expect(control(wrapper, '[data-test="mapping-confirmed"]').props("modelValue")).toBe(false);
    await set(wrapper, "mapping-confirmed", true);
    await set(wrapper, "assessment-date", "2020-04-03");
    expect(control(wrapper, '[data-test="validity-confirmed"]').props("modelValue")).toBe(false);
    expect(button(wrapper, "Check import").attributes("disabled")).toBeDefined();
  });

  it("retries an interrupted initial inspection with suggestions and ignores the abandoned response", async () => {
    const pending = deferred();
    let inspections = 0;
    const fetch = api((url) =>
      url.endsWith("/inspect") && ++inspections === 1 ? pending.promise : undefined
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await set(wrapper, "historical-files", [new File(["Workbook"], inspection.filename)]);
    await vi.waitFor(() => expect(inspections).toBe(1));
    await button(wrapper, "Close review").trigger("click");
    await button(wrapper, "Review selected files").trigger("click");
    await button(wrapper, "Retry inspection").trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="source-rows"]').text()).toContain("Written evidence");
    pending.resolve(response({ ...inspection, warnings: ["Obsolete inspection"] }));
    await flushPromises();
    expect(wrapper.text()).not.toContain("Obsolete inspection");
    expect(control(wrapper, '[data-test="assessment-date"]').props("modelValue")).toBe(
      "2020-03-02"
    );
  });
  it("saves only discipline mapping data, reads context back, and adopts the persisted profile version before updating", async () => {
    const pending = deferred();
    let saved = false;
    let puts = 0;
    const mapping = {
      columns: {
        area: "A",
        code: "B",
        title: "C",
        selfScore: "E",
        evidence: "F",
        assessorScore: "G",
        notes: "H",
      },
      criteria: { DES: null },
      levels: { "0": 1, Practising: 2 },
      excludedCodes: [],
    };
    const fetch = api((url) => {
      if (url.endsWith("/profiles")) {
        puts++;
        saved = true;
        return puts === 1 ? pending.promise : Promise.resolve(response({ saved: true }));
      }
      if (url.endsWith("/context") && saved)
        return Promise.resolve(
          response({
            ...context,
            profiles: [
              { id: 55, name: "Legacy Software", disciplineId: 2, version: puts + 1, mapping },
            ],
          })
        );
      return undefined;
    });
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    await set(wrapper, "criterion-DES", null);
    await set(wrapper, "profile-name", "Legacy Software");
    await button(wrapper, "Save mapping profile").trigger("click");
    await flushPromises();
    expect(button(wrapper, "Save mapping profile").attributes("disabled")).toBeDefined();
    await button(wrapper, "Save mapping profile").trigger("click");
    expect(puts).toBe(1);
    pending.resolve(response({ saved: true }));
    await flushPromises();
    const first = JSON.parse(
      String(fetch.mock.calls.find(([url]) => url.endsWith("/profiles"))?.[1]?.body)
    );
    expect(first).toEqual({
      id: null,
      version: 1,
      disciplineId: 2,
      name: "Legacy Software",
      mapping,
    });
    expect(JSON.stringify(first)).not.toContain("Written evidence");
    expect(control(wrapper, '[data-test="mapping-profile"]').props("modelValue")).toBe(55);
    await button(wrapper, "Save mapping profile").trigger("click");
    await flushPromises();
    const requests = fetch.mock.calls.filter(([url]) => url.endsWith("/profiles"));
    expect(JSON.parse(String(requests[1]?.[1]?.body))).toMatchObject({ id: 55, version: 2 });
  });
  it("excludes an invalid file explicitly and requires a new check before importing the remaining duplicate", async () => {
    const fetch = api((url, init) => {
      if (!url.endsWith("/preview")) return undefined;
      const files = (JSON.parse(String(init?.body)) as { files: Array<{ filename: string }> })
        .files;
      const invalid = files.some((file) => file.filename === inspection.filename);
      return Promise.resolve(
        response({
          ...preview,
          files: files.map((file) => ({
            ...preview.files[0],
            filename: file.filename,
            status: file.filename === inspection.filename ? "invalid" : "duplicate",
            errors: file.filename === inspection.filename ? ["Conflicting same-date record"] : [],
          })),
          employees: [
            {
              ...preview.employees[0],
              status: invalid ? "invalid" : "imported",
              imported: 0,
              skipped: 1,
              errors: invalid ? ["Employee selection is atomic"] : [],
            },
          ],
        })
      );
    });
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper, [inspection.filename, "repeat.xlsx"]);
    const options = control(wrapper, '[data-test="selected-file"]').props("items") as Array<{
      value: number;
    }>;
    for (const option of options) {
      await set(wrapper, "selected-file", option.value);
      await vi.waitFor(() => expect(wrapper.find('[data-test="source-rows"]').exists()).toBe(true));
      await confirmMetadata(wrapper);
    }
    await vi.waitFor(() =>
      expect(button(wrapper, "Check import").attributes("disabled")).toBeUndefined()
    );
    await button(wrapper, "Check import").trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="import-preview"]').text()).toContain(
      "Conflicting same-date record"
    );
    expect(button(wrapper, "Review and import").attributes("disabled")).toBeDefined();
    await set(wrapper, "selected-file", options[0]!.value);
    await button(wrapper, "Remove file").trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="import-preview"]').exists()).toBe(false);
    expect(control(wrapper, '[data-test="historical-files"]').props("modelValue")).toHaveLength(1);
    await wrapper.get('[data-test="historical-review-step-4"]').trigger("click");
    await button(wrapper, "Check import").trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="import-preview"]').text()).toContain("Duplicate - skip");
    expect(button(wrapper, "Review and import").attributes("disabled")).toBeUndefined();
  });

  it("retains only unsuccessful employees after partial import and never retries a committed import when history readback fails", async () => {
    let reads = 0;
    const fetch = api((url, init) => {
      if (url.endsWith("/records") && ++reads > 1)
        return Promise.resolve(response({ error: "History refresh unavailable" }, 503));
      if (url.endsWith("/inspect")) {
        const filename = (JSON.parse(String(init?.body)) as { filename: string }).filename;
        return Promise.resolve(
          response({ ...inspection, filename, namecode: filename === "bea.xlsx" ? "bea" : "alex" })
        );
      }
      if (url.includes("namecode=bea"))
        return Promise.resolve(response([{ id: 9, name: "Bea Example" }]));
      if (url.endsWith("/preview"))
        return Promise.resolve(
          response({
            ...preview,
            files: [...preview.files, { ...preview.files[0], filename: "bea.xlsx", employeeId: 9 }],
            employees: [...preview.employees, { ...preview.employees[0], employeeId: 9 }],
          })
        );
      if (url.endsWith("/import"))
        return Promise.resolve(
          response([
            preview.employees[0],
            {
              employeeId: 9,
              status: "invalid",
              imported: 0,
              skipped: 0,
              qualification: "unchanged",
              errors: ["Authority changed; no files written"],
            },
          ])
        );
      return undefined;
    });
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper, [inspection.filename, "bea.xlsx"]);
    const options = control(wrapper, '[data-test="selected-file"]').props("items") as Array<{
      value: number;
    }>;
    for (const option of options) {
      await set(wrapper, "selected-file", option.value);
      await vi.waitFor(() => expect(wrapper.find('[data-test="source-rows"]').exists()).toBe(true));
      await confirmMetadata(wrapper);
    }
    await vi.waitFor(() =>
      expect(button(wrapper, "Check import").attributes("disabled")).toBeUndefined()
    );
    await button(wrapper, "Check import").trigger("click");
    await flushPromises();
    await button(wrapper, "Review and import").trigger("click");
    await button(wrapper, "Import historical records").trigger("click");
    await flushPromises();
    expect(
      (control(wrapper, '[data-test="historical-files"]').props("modelValue") as File[]).map(
        (file) => file.name
      )
    ).toEqual(["bea.xlsx"]);
    expect(wrapper.get('[role="dialog"]').text()).toContain("Authority changed; no files written");
    expect(wrapper.text()).toContain("History refresh unavailable");
    expect(control(wrapper, ConfirmDialog).props("modelValue")).toBe(false);
    control(wrapper, ConfirmDialog).vm.$emit("confirm");
    await flushPromises();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(1);
    expect(wrapper.find('[data-test="import-preview"]').exists()).toBe(false);
    await button(wrapper, "Close review").trigger("click");
    await reenterPage(wrapper);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/records"))).toHaveLength(3);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(1);
    expect(wrapper.text()).toContain("History refresh unavailable");
    expect(wrapper.find('[data-test="import-preview"]').exists()).toBe(false);
    expect(control(wrapper, '[data-test="historical-files"]').props("modelValue")).toEqual([]);
    wrapper.unmount();
  });
  it("imports only the current checked payload through the real ConfirmDialog and prevents dismissal, replacement and duplicate writes while pending", async () => {
    const pending = deferred();
    const fetch = api((url) => (url.endsWith("/import") ? pending.promise : undefined));
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    await confirmMetadata(wrapper);
    await set(wrapper, "backfill-8", null);
    await button(wrapper, "Check import").trigger("click");
    await flushPromises();
    const checked = JSON.parse(
      String(fetch.mock.calls.find(([url]) => url.endsWith("/preview"))?.[1]?.body)
    );
    expect(checked.backfill).toEqual({ "8": null });
    await button(wrapper, "Review and import").trigger("click");
    const confirmation = control(wrapper, ConfirmDialog);
    expect(confirmation.props("modelValue")).toBe(true);
    await button(wrapper, "Import historical records").trigger("click");
    await flushPromises();
    expect(confirmation.props("loading")).toBe(true);
    expect(control(wrapper, '[data-test="historical-files"]').props("disabled")).toBe(true);
    expect(button(wrapper, "Close review").attributes("disabled")).toBeDefined();
    expect(control(wrapper, '[data-test="employee-choice"]').props("disabled")).toBe(true);
    expect(button(wrapper, "Match employee").attributes("disabled")).toBeDefined();
    expect(button(wrapper, "Match original assessor").attributes("disabled")).toBeDefined();
    expect(button(wrapper, "Re-inspect source columns").attributes("disabled")).toBeDefined();
    await set(wrapper, "employee-query", "different");
    await set(wrapper, "assessor-label", "Late input event");
    expect(control(wrapper, '[data-test="employee-query"]').props("modelValue")).toBe("alex");
    expect(control(wrapper, '[data-test="assessor-label"]').props("modelValue")).toBe(
      "Old assessor"
    );
    await button(wrapper, "Cancel").trigger("click");
    wrapper
      .findAllComponents({ name: "VDialog" })
      .forEach((dialog) => dialog.vm.$emit("update:modelValue", false));
    confirmation.vm.$emit("confirm");
    await set(wrapper, "historical-files", [new File(["different"], "replacement.xlsx")]);
    await flushPromises();
    expect(confirmation.props("modelValue")).toBe(true);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(1);
    const imported = JSON.parse(
      String(fetch.mock.calls.find(([url]) => url.endsWith("/import"))?.[1]?.body)
    );
    expect(imported).toEqual({ ...checked, token: preview.token });
    pending.resolve(response(preview.employees));
    await flushPromises();
    expect(confirmation.props("modelValue")).toBe(false);
    expect(control(wrapper, '[data-test="historical-files"]').props("modelValue")).toEqual([]);
    expect(wrapper.get('[data-test="import-results"]').text()).toContain("Alex Example");
    expect(wrapper.get('[data-test="import-results"]').text()).toContain("Imported 1");
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/records"))).toHaveLength(2);
  });
  it("requires confirmations, previews exact explicit mappings and one backfill per employee, and labels a valid plan Ready", async () => {
    const fetch = api();
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    expect(
      wrapper.get('[data-test="historical-review-step-4"]').attributes("disabled")
    ).toBeDefined();
    await confirmMetadata(wrapper);
    expect(button(wrapper, "Check import").attributes("disabled")).toBeUndefined();
    await button(wrapper, "Check import").trigger("click");
    await flushPromises();
    const payload = JSON.parse(
      String(fetch.mock.calls.find(([url]) => url.endsWith("/preview"))?.[1]?.body)
    );
    expect(payload).toMatchObject({
      backfill: { "8": 10 },
      files: [
        {
          filename: inspection.filename,
          content: btoa("Workbook"),
          employeeId: 8,
          frameworkVersionId: 20,
          assessmentDate: "2020-03-02",
          assessorEmployeeId: null,
          assessorLabel: "Old assessor",
          qualificationConfirmed: true,
          validityConfirmed: true,
          mapping: { criteria: { DES: 40 }, levels: { "0": 1, Practising: 2 }, excludedCodes: [] },
        },
      ],
    });
    expect(wrapper.get('[data-test="import-preview"]').text()).toContain("Ready");
    expect(wrapper.get('[data-test="import-preview"]').text()).toContain(
      "Set missing qualification"
    );
    expect(wrapper.get('[data-test="import-preview"]').text()).not.toContain("Already imported");
    expect(wrapper.get('[data-test="import-preview"]').text()).toContain(
      "Original assessor unverified"
    );
    await set(wrapper, "level-0", null);
    expect(wrapper.find('[data-test="import-preview"]').exists()).toBe(false);
    expect(control(wrapper, ConfirmDialog).props("modelValue")).toBe(false);
    expect(button(wrapper, "Check import").attributes("disabled")).toBeDefined();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(0);
  });

  it("requires reinspection after column edits and preserves an explicit null instead of suggesting over it", async () => {
    const fetch = api();
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    await set(wrapper, "criterion-DES", null);
    await set(wrapper, "column-evidence", "J");
    await confirmMetadata(wrapper);
    expect(
      wrapper.get('[data-test="historical-review-step-4"]').attributes("disabled")
    ).toBeDefined();
    await button(wrapper, "Re-inspect source columns").trigger("click");
    await flushPromises();
    const checks = fetch.mock.calls.filter(([url]) => url.endsWith("/inspect"));
    expect(checks).toHaveLength(2);
    expect(JSON.parse(String(checks[1]?.[1]?.body)).columns.evidence).toBe("J");
    expect(control(wrapper, '[data-test="criterion-DES"]').props("modelValue")).toBeNull();
    expect(control(wrapper, '[data-test="mapping-confirmed"]').props("modelValue")).toBe(false);
  });
  it("reads local XLSX files as base64, inspects them, matches exact identities and exposes pinned mappings and unconfirmed suggestions", async () => {
    const fetch = api();
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage();
    await flushPromises();
    await choose(wrapper);
    const inspect = fetch.mock.calls.find(([url]) => url.endsWith("/inspect"));
    expect(JSON.parse(String(inspect?.[1]?.body))).toMatchObject({
      filename: inspection.filename,
      content: btoa("Workbook"),
      columns: {
        area: "A",
        code: "B",
        title: "C",
        selfScore: "E",
        evidence: "F",
        assessorScore: "G",
        notes: "H",
      },
    });
    expect(fetch.mock.calls.some(([url]) => url.endsWith("/employee-match?namecode=alex"))).toBe(
      true
    );
    expect(control(wrapper, '[data-test="employee-choice"]').props("modelValue")).toBe(8);
    expect(control(wrapper, '[data-test="criterion-DES"]').props("modelValue")).toBe(40);
    expect(control(wrapper, '[data-test="level-0"]').props("modelValue")).toBe(1);
    expect(control(wrapper, '[data-test="qualification-confirmed"]').props("modelValue")).toBe(
      false
    );
    expect(control(wrapper, '[data-test="validity-confirmed"]').props("modelValue")).toBe(false);
    expect(control(wrapper, '[data-test="mapping-confirmed"]').props("modelValue")).toBe(false);
    expect(control(wrapper, '[data-test="assessor-label"]').props("modelValue")).toBe(
      "Old assessor"
    );
    expect(wrapper.get('[role="dialog"]').text()).toContain("Written evidence");
    expect(wrapper.get('[role="dialog"]').text()).toContain(
      "Cached qualification is a suggestion only."
    );
    expect(fetch.mock.calls.every(([url]) => url.startsWith("/api/data-transfer/historical"))).toBe(
      true
    );
  });

  it.each(["extension", "count", "single size", "total size"])(
    "rejects invalid %s before reading or uploading workbooks",
    async (kind) => {
      const fetch = api();
      vi.stubGlobal("fetch", fetch);
      const wrapper = await mountPage();
      await flushPromises();
      const file = (name: string, size: number) => {
        const value = new File(["x"], name);
        Object.defineProperty(value, "size", { value: size });
        return value;
      };
      const files =
        kind === "extension"
          ? [file("file.xlsm", 1)]
          : kind === "count"
            ? Array.from({ length: 11 }, (_, i) => file(`${i}.xlsx`, 1))
            : kind === "single size"
              ? [file("big.xlsx", 5 * 1024 * 1024 + 1)]
              : Array.from({ length: 3 }, (_, i) => file(`${i}.xlsx`, 5 * 1024 * 1024));
      await set(wrapper, "historical-files", files);
      expect(wrapper.text()).toContain(
        "Use up to 10 .xlsx files, at most 5 MB each and 14 MB total."
      );
      expect(fetch.mock.calls.filter(([url]) => url.endsWith("/inspect"))).toHaveLength(0);
    }
  );
  it("loads private history independently of import authority, with reversible filters and detail links", async () => {
    const fetch = api((url) =>
      url.endsWith("/context")
        ? Promise.resolve(
            response({
              ...context,
              canImport: false,
              frameworks: [],
              criteria: [],
              disciplines: [],
            })
          )
        : undefined
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = await mountPage(false);
    await flushPromises();
    expect(wrapper.get("h1").text()).toBe("Historical competency assessments");
    expect(wrapper.text()).toContain("Alex Example");
    expect(wrapper.text()).toContain("Unverified");
    expect(wrapper.find('[data-test="import-section"]').exists()).toBe(false);
    expect(button(wrapper, "View").attributes("data-to")).toBe(
      "/data-transfer/historical-assessments/70"
    );
    expect(button(wrapper, "Back to My Development").attributes("data-to")).toBe(
      "/capability/development"
    );
    await set(wrapper, "history-search", "no match");
    expect(wrapper.text()).toContain("Showing 0 of 1");
    await button(wrapper, "Clear filters").trigger("click");
    expect(wrapper.text()).toContain("Showing 1 of 1");
    expect(fetch.mock.calls.every(([, init]) => init?.cache === "no-store")).toBe(true);
  });
});
