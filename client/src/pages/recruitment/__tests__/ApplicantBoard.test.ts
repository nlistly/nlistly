import { describe, it, expect, vi, afterEach } from "vitest";
import { defineComponent } from "vue";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory, type Router } from "vue-router";
import type {
  Applicant,
  ApplicantProfile,
  ApplicantNote,
  ApplicantHistoryEvent,
  AvailabilityCalendar,
  CalendarBlock,
  CalendarPanelist,
  Interview,
  Rar,
  RarOptions,
  WorkflowOptions,
} from "@nlistly/shared";
import { instantAt } from "@nlistly/shared";
import { clearSession, type CurrentUser } from "@/composables/platform/useCurrentUser";
import ApplicantBoard from "@/pages/recruitment/ApplicantBoard.vue";
import WorkWeekCalendar from "@/components/recruitment/WorkWeekCalendar.vue";

const TABS_STUB = defineComponent({
  props: ["modelValue"],
  emits: ["update:modelValue"],
  provide() {
    return { pickTab: (value: unknown) => this.$emit("update:modelValue", value) };
  },
  template: '<div class="v-tabs-stub"><slot /></div>',
});

const TAB_STUB = defineComponent({
  props: ["value"],
  inject: ["pickTab"],
  template: '<button type="button" class="v-tab-stub" @click="pickTab(value)"><slot /></button>',
});

const WINDOW_STUB = defineComponent({
  props: ["modelValue"],
  provide() {
    return { activeTab: () => this.modelValue as string | null };
  },
  template: '<div class="v-window-stub"><slot /></div>',
});

const WINDOW_ITEM_STUB = defineComponent({
  props: ["value"],
  inject: ["activeTab"],
  template: '<div v-if="activeTab() === value" class="v-window-item-stub"><slot /></div>',
});

const STUBS = {
  "v-divider": true,
  "v-avatar": { template: "<span><slot /></span>" },
  "v-spacer": { template: "<span />" },
  "v-container": { template: "<div><slot /></div>" },
  "v-alert": { template: "<div><slot /></div>" },
  "v-card-actions": { template: "<div><slot /></div>" },
  "v-card": { template: '<div class="v-card-stub"><slot /></div>' },
  "v-card-text": { template: '<div class="v-card-text-stub"><slot /></div>' },
  "v-card-title": { template: '<div class="v-card-title-stub"><slot /></div>' },
  "v-btn": {
    props: ["disabled"],
    template: '<button type="button" :disabled="disabled"><slot /></button>',
  },
  "v-chip": { template: '<span class="v-chip-stub"><slot /></span>' },
  "v-list": { template: '<div class="v-list-stub"><slot /></div>' },
  "v-list-subheader": { template: '<div class="v-list-subheader-stub"><slot /></div>' },
  "v-row": { template: '<div class="v-row-stub"><slot /></div>' },
  "v-col": { template: '<div class="v-col-stub"><slot /></div>' },
  "v-form": { template: "<form><slot /></form>" },
  "v-input": { template: '<div class="v-input-stub"><slot /></div>' },
  "v-text-field": {
    props: ["modelValue"],
    template:
      '<input class="v-text-field-stub" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  "v-select": {
    name: "SelectStub",
    props: ["items", "modelValue", "disabled"],
    emits: ["update:modelValue"],
    template: '<div class="v-select-stub"></div>',
  },
  "v-autocomplete": {
    name: "AutocompleteStub",
    props: ["modelValue", "items"],
    template: '<div class="v-autocomplete-stub"></div>',
  },
  "v-checkbox": { template: '<div class="v-checkbox-stub"></div>' },
  "v-slider": { template: '<div class="v-slider-stub"></div>' },
  "v-icon": { template: '<i class="v-icon-stub"><slot /></i>' },
  "v-dialog": {
    template: '<div class="v-dialog-stub" v-if="$attrs.modelValue"><slot /></div>',
  },
  "v-slide-reverse-dialog": {
    template: '<div class="v-slide-reverse-dialog-stub"><slot /></div>',
  },
  "v-progress-circular": { template: '<span class="v-progress-circular-stub" />' },
  "v-progress-linear": { template: '<div class="v-progress-linear-stub" />' },
  "v-list-item": { template: '<div class="v-list-item-stub"><slot /></div>' },
  "v-list-item-title": { template: '<div class="v-list-item-title-stub"><slot /></div>' },
  "v-list-item-subtitle": {
    template: '<div class="v-list-item-subtitle-stub"><slot /></div>',
  },
  "v-list-item-icon": { template: '<div class="v-list-item-icon-stub"><slot /></div>' },
  "v-textarea": {
    props: ["modelValue"],
    template:
      '<textarea :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  "v-tooltip": {
    template: '<span class="v-tooltip-stub"><slot name="activator" :props="{}" /><slot /></span>',
  },
  "v-tabs": TABS_STUB,
  "v-tab": TAB_STUB,
  "v-window": WINDOW_STUB,
  "v-window-item": WINDOW_ITEM_STUB,
  Transition: { template: '<div class="transition-stub"><slot /></div>' },
};

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: () => Promise.resolve(body) });
}

function sessionUser(role: CurrentUser["role"] = "recruiter"): CurrentUser {
  return {
    username: "ann",
    displayName: "Ann A",
    role,
    employeeId: 7,
    firstName: "Ann",
    lastName: "A",
    preferredScheme: null,
    preferredMode: null,
  };
}

function makeApplicant(overrides: Partial<Applicant> = {}): Applicant {
  return {
    id: 42,
    rarId: 3,
    applicantProfileId: 11,
    workflowStateId: 12,
    firstName: "John",
    lastName: "Citizen",
    currentOrganisation: null,
    currentRole: null,
    education: null,
    defenceClearance: null,
    clearanceHeld: null,
    itarEligible: null,
    defenceExperience: null,
    suitability: null,
    workflowStateName: "Technical interview",
    rarReq: "REQ_101",
    rarLink: null,
    ...overrides,
  };
}

function makeRar(overrides: Partial<Rar> = {}): Rar {
  return {
    id: 3,
    link: "RAR-3",
    req: "REQ_101",
    roleId: 1,
    quantity: 1,
    locationId: 1,
    statusId: 1,
    why: null,
    notes: null,
    roleName: "Engineer",
    locationName: "Brisbane",
    statusName: "Open",
    statusStage: "in_progress",
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
    createdByEmployeeId: 1,
    ...overrides,
  };
}

function makeWorkflowOptions(): WorkflowOptions {
  return {
    states: [
      { id: 10, name: "New", sortOrder: 1, section: "entry" },
      { id: 11, name: "Screened", sortOrder: 2, section: "active" },
      { id: 12, name: "Technical interview", sortOrder: 3, section: "active" },
      { id: 13, name: "Soft-skills interview", sortOrder: 4, section: "active" },
      { id: 14, name: "Offer", sortOrder: 5, section: "active" },
      { id: 15, name: "Hired", sortOrder: 6, section: "active" },
      { id: 17, name: "Rejected - Screened", sortOrder: 8, section: "rejected" },
      { id: 18, name: "Final assessment", sortOrder: 9, section: "active" },
      { id: 19, name: "Rejected - Technical interview", sortOrder: 10, section: "rejected" },
      { id: 20, name: "Rejected - Soft-skills interview", sortOrder: 11, section: "rejected" },
      { id: 21, name: "Rejected - Final assessment", sortOrder: 12, section: "rejected" },
      { id: 22, name: "Rejected - Offer", sortOrder: 13, section: "rejected" },
    ],
  };
}

function mockMatchMedia(match: (q: string) => boolean) {
  const mql = (q: string) => ({
    matches: match(q),
    media: q,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  });
  vi.stubGlobal("matchMedia", (q: string) => mql(q));
}

async function mountBoard(opts: {
  rarId: string;
  rar?: Partial<Rar>;
  applicantId?: string;
  context?: string;
  hash?: string;
  applicants: Applicant[];
  applicantProfiles?: ApplicantProfile[];
  desktop?: boolean;
  interviews?: Interview[];
  role?: CurrentUser["role"];
  locations?: RarOptions["locations"];
  calendar?: AvailabilityCalendar;
  notes?: ApplicantNote[];
  history?: ApplicantHistoryEvent[];
}) {
  clearSession();
  mockMatchMedia((q) => !!opts.desktop && q.includes("840"));
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === "/api/auth/me") return jsonResponse(sessionUser(opts.role ?? "recruiter"));
    if (url === "/api/applicant-profiles") return jsonResponse(opts.applicantProfiles ?? []);
    if (url.startsWith("/api/employee-search?")) return jsonResponse([]);
    if (url === "/api/rars") return jsonResponse([makeRar(opts.rar)]);
    if (url === `/api/rars/${opts.rarId}/applicants`) return jsonResponse(opts.applicants);
    if (url === "/api/workflow-options") return jsonResponse(makeWorkflowOptions());
    if (url === "/api/rar-options")
      return jsonResponse({
        roles: [],
        locations: opts.locations ?? [],
        statuses: [],
      } as RarOptions);
    if (url.includes("/availability-calendar")) return jsonResponse(opts.calendar ?? null);
    if (init?.method === "POST" && /^\/api\/applicants\/\d+\/interviews\/[^/]+$/.test(url)) {
      const body = JSON.parse(String(init.body ?? "{}"));
      return jsonResponse({
        id: 77,
        rarApplicantId: Number(url.split("/")[3]),
        interviewType: url.split("/").at(-1),
        scheduledAt: body.scheduledAt,
        durationMinutes: 60,
        locationId: body.locationId,
        locationName: "Brisbane",
        roomId: body.roomId,
        roomName: "A1",
        panelMembers: [],
      });
    }
    if (url === `/api/rars/${opts.rarId}/interviews`) return jsonResponse(opts.interviews ?? []);
    if (url === "/api/interview-types")
      return jsonResponse([
        { id: 1, name: "technical", durationMinutes: 60 },
        { id: 2, name: "soft-skills", durationMinutes: 60 },
      ]);
    if (/^\/api\/applicants\/\d+\/history$/.test(url)) return jsonResponse(opts.history ?? []);
    if (/^\/api\/applicants\/\d+\/notes$/.test(url)) return jsonResponse(opts.notes ?? []);
    return jsonResponse(null);
  });
  vi.stubGlobal("fetch", fetchMock);

  const router: Router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/rar/:rarId", component: ApplicantBoard },
      { path: "/interview-review/:type/:applicantId", component: { template: "<div/>" } },
      { path: "/:pathMatch(.*)*", component: { template: "<div/>" } },
    ],
  });
  const query: Record<string, string> = {};
  if (opts.applicantId) query.applicantId = opts.applicantId;
  if (opts.context) query.context = opts.context;
  await router.push({ path: `/rar/${opts.rarId}`, query, hash: opts.hash });
  await router.isReady();

  const wrapper = mount(ApplicantBoard, {
    // The work-week grid is the real shared component: the calendar tests
    // assert the cells it draws, so stubbing it would assert nothing.
    global: { plugins: [router], stubs: STUBS, components: { WorkWeekCalendar } },
  });
  await flushPromises();
  await flushPromises();
  return { wrapper, router, fetchMock };
}

afterEach(() => {
  vi.unstubAllGlobals();
  clearSession();
});

describe("ApplicantBoard applicant identities", () => {
  it.each([false, true])(
    "preserves spaces in the requisition summary with desktop layout %s",
    async (desktop) => {
      const { wrapper } = await mountBoard({ rarId: "3", applicants: [], desktop });
      expect(wrapper.get("span.text-body-large").element.parentElement!.textContent).toBe(
        "1x Engineer in Brisbane"
      );
      wrapper.unmount();
    }
  );

  it.each(["Complete", "User-defined status"])(
    "uses the stored colour for %s rather than a name-based colour",
    async (statusName) => {
      const { wrapper } = await mountBoard({
        rarId: "3",
        applicants: [],
        rar: { statusName, statusColor: "#ab12ef" },
      });
      const chip = wrapper.findAll("[color]").find((node) => node.text() === statusName)!;
      expect(chip.attributes("color")).toBe("#ab12ef");
      wrapper.unmount();
    }
  );
  it("retains personal context and origin hash while consuming the drawer query, and returns to the same Home queue", async () => {
    const { wrapper, router } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [makeApplicant()],
      context: "mine",
      hash: "#schedule-interviews",
    });
    expect(router.currentRoute.value.query).toEqual({ context: "mine" });
    expect(router.currentRoute.value.hash).toBe("#schedule-interviews");
    const back = wrapper.findAll("button").find((button) => button.text() === "Assigned to me")!;
    expect(back.attributes("to")).toBe("/?context=mine#schedule-interviews");
  });
  it("searches employees, not applicantProfiles, for the interview panel", async () => {
    const { wrapper, fetchMock } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [makeApplicant()],
    });
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Schedule Interview")!
      .trigger("click");
    await flushPromises();
    const panel = wrapper
      .findAllComponents({ name: "AutocompleteStub" })
      .find((component) => component.attributes("label") === "Interview panel *")!;
    panel.vm.$emit("update:search", "Ada");
    await flushPromises();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/employee-search?query=Ada")).toBe(
      true
    );
    expect(
      fetchMock.mock.calls.some(
        ([url]) => url === "/api/applicant-profiles" || url.startsWith("/api/personnel")
      )
    ).toBe(false);
  });
  it("clears and resets a reused applicant without leaking its ID into a new application", async () => {
    const { wrapper, fetchMock } = await mountBoard({
      rarId: "3",
      desktop: true,
      applicants: [],
      applicantProfiles: [
        {
          id: 19,
          firstName: "Existing",
          lastName: "Applicant",
          employeeId: null,
          employeeName: null,
          applicationCount: 1,
        },
      ],
    });
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Add applicant")!
      .trigger("click");
    await flushPromises();
    const selector = wrapper
      .findAllComponents({ name: "AutocompleteStub" })
      .find((component) => component.attributes("data-test") === "existing-applicant")!;
    selector.vm.$emit("update:modelValue", 19);
    await flushPromises();
    selector.vm.$emit("update:modelValue", null);
    await flushPromises();
    expect(wrapper.get('input[label="First name *"]').element).toHaveProperty("value", "");
    await wrapper.get('input[label="First name *"]').setValue("New");
    await wrapper.get('input[label="Surname *"]').setValue("Applicant");
    await wrapper.get('input[label="Current organisation *"]').setValue("Org");
    await wrapper.get('input[label="Current role *"]').setValue("Role");
    await wrapper.get('textarea[label="Education *"]').setValue("Education");
    await wrapper.get('form[data-test="applicant-form"]').trigger("submit");
    await flushPromises();
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(call?.[1]?.body))).not.toHaveProperty("applicantProfileId");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Add applicant")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.get('input[label="First name *"]').element).toHaveProperty("value", "");
    const resetSelector = wrapper
      .findAllComponents({ name: "AutocompleteStub" })
      .find((component) => component.attributes("data-test") === "existing-applicant")!;
    expect(resetSelector.props("modelValue")).toBeNull();
  });
  it("reuses an explicitly chosen applicant ID on create, never an employee ID", async () => {
    const { wrapper, fetchMock } = await mountBoard({
      rarId: "3",
      desktop: true,
      applicants: [],
      applicantProfiles: [
        {
          id: 19,
          firstName: "Existing",
          lastName: "Applicant",
          employeeId: 71,
          employeeName: "Employee",
          applicationCount: 1,
        },
      ],
    });
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Add applicant")!
      .trigger("click");
    await flushPromises();
    const selector = wrapper
      .findAllComponents({ name: "AutocompleteStub" })
      .find((component) => component.attributes("data-test") === "existing-applicant");
    expect(selector).toBeDefined();
    selector!.vm.$emit("update:modelValue", 19);
    await flushPromises();
    expect(wrapper.get('input[label="First name *"]').element).toHaveProperty("value", "Existing");
    await wrapper.get('input[label="Current organisation *"]').setValue("Org");
    await wrapper.get('input[label="Current role *"]').setValue("Role");
    await wrapper.get('textarea[label="Education *"]').setValue("Education");
    await wrapper.get('form[data-test="applicant-form"]').trigger("submit");
    await flushPromises();
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
      applicantProfileId: 19,
      firstName: "Existing",
      lastName: "Applicant",
    });
    expect(JSON.parse(String(call?.[1]?.body))).not.toHaveProperty("employeeId");
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/employees")).toBe(false);
  });
});

describe("ApplicantBoard workflow history", () => {
  it("shows applied field changes, not an opaque update entry", async () => {
    const { wrapper } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [makeApplicant()],
      history: [
        {
          id: 1,
          action: "updated",
          changedBy: "ann",
          changedAt: "2026-09-01T00:00:00Z",
          details: {
            before: { firstName: "John", currentRole: "Engineer", itarEligible: false },
            after: { firstName: "John", currentRole: "Lead", itarEligible: true },
          },
        },
      ],
    });
    await wrapper
      .findAll(".v-tab-stub")
      .find((tab) => tab.text() === "History")!
      .trigger("click");
    expect(
      wrapper
        .get('[data-test="history-changes"]')
        .findAll("li")
        .map((row) => row.text())
    ).toEqual(["Current role: Engineer → Lead", "ITAR eligible: No → Yes"]);
  });
  it.each<{ details: ApplicantHistoryEvent["details"]; text: string }>([
    {
      details: { before: { workflowState: "New" }, after: { workflowState: "Screened" } },
      text: "Moved from New to Screened",
    },
    {
      details: {
        before: { workflowState: "Former stage", workflowStateId: 10 },
        after: { workflowState: "Recorded stage", workflowStateId: 11 },
      },
      text: "Moved from Former stage to Recorded stage",
    },
    {
      details: { before: { workflowStateId: 10 }, after: { workflowStateId: 11 } },
      text: "Moved from New to Screened",
    },
    { details: { after: { workflowState: "Archived stage" } }, text: "Changed to Archived stage" },
    {
      details: {
        before: { workflowState: "", workflowStateId: 10 },
        after: { workflowState: 123, workflowStateId: 11 },
      },
      text: "Moved from New to Screened",
    },
    {
      details: { before: {}, after: { workflowState: { name: "Not a string" } } },
      text: "Changed to a new stage",
    },
  ])("renders $text from persisted history", async ({ details, text }) => {
    const { wrapper } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [makeApplicant()],
      history: [
        {
          id: 1,
          action: "workflow_state_changed",
          changedBy: "ann",
          changedAt: "2026-09-01T00:00:00Z",
          details,
        },
      ],
    });
    await wrapper
      .findAll(".v-tab-stub")
      .find((tab) => tab.text() === "History")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="history-text"]').text()).toBe(text);
  });
});

describe("ApplicantBoard C1c deep link", () => {
  it("opens offer management from an offer applicant's drawer", async () => {
    const { wrapper } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [makeApplicant({ workflowStateId: 14, workflowStateName: "Offer" })],
    });
    const action = wrapper.findAll("button, a").find((button) => button.text() === "Manage offer");
    expect(action).toBeDefined();
    expect(action!.attributes("to") ?? action!.attributes("href")).toBe(
      "/hiring-decisions/3?applicantId=42"
    );
  });
  it("mounting /rar/<rarId>?applicantId auto-opens that applicant's drawer", async () => {
    const { wrapper, router } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [makeApplicant()],
    });
    expect(wrapper.find(".drawer-scrim").exists()).toBe(true);
    expect(wrapper.find(".drawer-panel").attributes("aria-label")).toContain("John Citizen");
    expect(router.currentRoute.value.query.applicantId).toBeUndefined();
    expect(router.currentRoute.value.params.rarId).toBe("3");
  });

  it("a ?applicantId that matches no loaded applicant does not open the drawer", async () => {
    const { wrapper } = await mountBoard({
      rarId: "3",
      applicantId: "99",
      applicants: [makeApplicant()],
    });
    expect(wrapper.find(".drawer-scrim").exists()).toBe(false);
  });

  it("puts the applicant's details and notes in the first tab and the history in the second", async () => {
    const { wrapper } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [makeApplicant()],
      notes: [
        {
          id: 1,
          applicantId: 42,
          body: "Reference check came back clean.",
          employeeId: 7,
          authorName: "Ann A",
          createdAt: new Date().toISOString(),
          editedAt: null,
        },
      ],
    });

    expect(wrapper.find('.drawer-header [data-test="drawer-name"]').text()).toContain(
      "John Citizen"
    );
    expect(wrapper.find(".drawer-header .stage-pill").exists()).toBe(true);
    expect(wrapper.find('.drawer-header [aria-label="Close profile"]').exists()).toBe(true);
    expect(wrapper.findAll(".v-tab-stub").map((tab) => tab.text())).toEqual(["Details", "History"]);

    expect(wrapper.find(".drawer-body").text()).toContain("Clearance & eligibility");
    expect(wrapper.find(".notes-thread").exists()).toBe(true);
    expect(wrapper.text()).toContain("Reference check came back clean.");
    expect(wrapper.text()).not.toContain("Workflow history");
    expect(wrapper.find(".drawer-footer").exists()).toBe(true);

    await wrapper.findAll(".v-tab-stub")[1]!.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Workflow history");
    expect(wrapper.find(".notes-thread").exists()).toBe(false);
    expect(wrapper.find(".drawer-footer").exists()).toBe(false);
  });

  it("opens on the details tab even after the history was left showing", async () => {
    const { wrapper } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [makeApplicant(), makeApplicant({ id: 43, firstName: "Ada", lastName: "Byron" })],
    });
    await wrapper.findAll(".v-tab-stub")[1]!.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Workflow history");

    await wrapper.findAll(".applicant-card").at(-1)!.trigger("click");
    await flushPromises();
    expect(wrapper.find('.drawer-header [data-test="drawer-name"]').text()).toContain("Ada Byron");
    expect(wrapper.find(".drawer-body").text()).toContain("Clearance & eligibility");
    expect(wrapper.text()).not.toContain("Workflow history");
  });
});

function makeDrawerInterview(overrides: Partial<Interview> = {}): Interview {
  return {
    id: 9,
    rarApplicantId: 42,
    interviewType: "technical",
    scheduledAt: "2026-10-14T01:30:00.000Z",
    durationMinutes: 60,
    locationId: 1,
    locationName: "Adelaide",
    roomId: 1,
    roomName: "1",
    panelMembers: [
      {
        id: 7,
        firstName: "Ann",
        lastName: "A",
        namecode: "anna",
        finalSummary: null,
        published: false,
      },
      {
        id: 8,
        firstName: "Bob",
        lastName: "B",
        namecode: "bobb",
        finalSummary: null,
        published: false,
      },
    ],
    ...overrides,
  };
}

describe("ApplicantBoard review entry", () => {
  function member(id: number) {
    return {
      id,
      firstName: "Panel",
      lastName: "Member",
      namecode: "pmember",
      finalSummary: null,
      published: false,
    };
  }

  async function mountWithInterview(
    interviews: Interview[] | undefined,
    role: CurrentUser["role"] = "manager"
  ) {
    return mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [makeApplicant({ workflowStateName: "Technical interview" })],
      interviews,
      role,
    });
  }

  it.each(["technical", "soft-skills"] as const)(
    "allows a manager not on the %s panel into review before any notes are submitted",
    async (type) => {
      const { wrapper, router } = await mountBoard({
        rarId: "3",
        applicantId: "42",
        role: "manager",
        applicants: [
          makeApplicant({
            workflowStateName:
              type === "technical" ? "Technical interview" : "Soft-skills interview",
          }),
        ],
        interviews: [makeDrawerInterview({ interviewType: type, panelMembers: [member(8)] })],
      });
      const button = wrapper
        .findAll("button")
        .find((button) => button.text() === "Review Interview")!;
      expect(button.attributes("disabled")).toBeUndefined();
      await button.trigger("click");
      await flushPromises();
      expect(router.currentRoute.value.path).toBe(`/interview-review/${type}/42`);
    }
  );

  it("shows it when the interview is scheduled and the user is on its panel", async () => {
    const { wrapper, router } = await mountWithInterview([
      makeDrawerInterview({ panelMembers: [member(7), { ...member(8), published: true }] }),
    ]);
    expect(wrapper.text()).toContain("Review Interview");
    await wrapper
      .findAll("button")
      .find((button) => button.text().includes("Review Interview"))!
      .trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/interview-review/technical/42");
  });

  it("offers the same entry from the soft-skills stage, pointing at that stage", async () => {
    const { wrapper, router } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [makeApplicant({ workflowStateName: "Soft-skills interview" })],
      interviews: [
        makeDrawerInterview({
          interviewType: "soft-skills",
          id: 11,
          panelMembers: [member(7), { ...member(8), published: true }],
        }),
      ],
      role: "manager",
    });
    expect(wrapper.text()).toContain("Review Interview");
    await wrapper
      .findAll("button")
      .find((button) => button.text().includes("Review Interview"))!
      .trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/interview-review/soft-skills/42");
  });

  it("keeps the soft-skills entry behind the same conditions", async () => {
    const { wrapper } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [makeApplicant({ workflowStateName: "Soft-skills interview" })],
      interviews: undefined,
      role: "manager",
    });
    expect(wrapper.text()).toContain("Review Interview");
  });

  it("hides it when the round has not been scheduled yet", async () => {
    const { wrapper } = await mountWithInterview(undefined);
    const btn = wrapper.findAll("button").find((button) => button.text() === "Review Interview")!;
    expect(btn.attributes("disabled")).toBeDefined();
  });

  it("hides it when the user is not on that interview's panel", async () => {
    const { wrapper } = await mountWithInterview([
      makeDrawerInterview({ panelMembers: [member(8), member(9)] }),
    ]);
    expect(wrapper.text()).toContain("Interview Notes");
    const btn = wrapper.findAll("button").find((button) => button.text() === "Interview Notes")!;
    expect(btn.attributes("disabled")).toBeDefined();
  });
});

describe("ApplicantBoard non-drag actions", () => {
  it("blocks overlapping pointer and drag moves until the first request settles", async () => {
    const { wrapper, fetchMock } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      desktop: true,
      applicants: [makeApplicant({ workflowStateId: 10, workflowStateName: "New" })],
    });
    let complete!: (response: Awaited<ReturnType<typeof jsonResponse>>) => void;
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        })
    );
    const move = wrapper
      .findAllComponents({ name: "SelectStub" })
      .find((node) => node.attributes("label") === "Move to…")!;
    move.vm.$emit("update:modelValue", 11);
    await flushPromises();
    expect(move.props("disabled")).toBe(true);
    move.vm.$emit("update:modelValue", 12);
    await wrapper.get(".new-strip .applicant-card").trigger("dragstart");
    await wrapper.get('[aria-label="Screened column, 0 applicants"]').trigger("drop");
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1);
    complete(await jsonResponse({ error: "Move refused." }, false, 409));
    await flushPromises();
    expect(move.props("disabled")).toBe(false);
    expect(wrapper.get(".drawer-panel").text()).toContain("Move refused.");
  });
  const destinations: Record<string, string[]> = {
    New: ["Screened", "Technical interview", "Rejected - Screened"],
    Screened: ["New", "Technical interview", "Rejected - Screened"],
    "Rejected - Screened": ["New", "Screened"],
  };
  const states = makeWorkflowOptions().states;
  it.each(states)("offers exactly the permitted destinations from $name", async (source) => {
    const { wrapper, fetchMock } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [makeApplicant({ workflowStateId: source.id, workflowStateName: source.name })],
    });
    const move = wrapper
      .findAllComponents({ name: "SelectStub" })
      .find((node) => node.attributes("label") === "Move to…");
    expect(move).toBeDefined();
    expect(move!.props("items")).toEqual(
      states.filter((state) => (destinations[source.name] ?? []).includes(state.name))
    );
    // Even a stale or forged selection must not bypass the workflow policy.
    for (const target of states.filter(
      (state) => !(destinations[source.name] ?? []).includes(state.name)
    )) {
      move!.vm.$emit("update:modelValue", target.id);
      await flushPromises();
    }
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH")).toEqual([]);
    wrapper.unmount();
  });

  it.each(["pointer", "drag"])("uses the same mutation and refresh for %s", async (method) => {
    const original = makeApplicant({ workflowStateId: 10, workflowStateName: "New" });
    const { wrapper, fetchMock } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      desktop: true,
      applicants: [original],
    });
    fetchMock.mockImplementation((url, init) => {
      if (init?.method === "PATCH") {
        original.workflowStateId = 11;
        original.workflowStateName = "Screened";
        return jsonResponse(original);
      }
      if (url === "/api/rars/3/applicants") return jsonResponse([original]);
      if (url === "/api/rars") return jsonResponse([makeRar()]);
      if (url === "/api/workflow-options") return jsonResponse(makeWorkflowOptions());
      if (url === "/api/rar-options")
        return jsonResponse({ roles: [], locations: [], statuses: [] });
      return jsonResponse([]);
    });
    if (method === "pointer") {
      wrapper
        .findAllComponents({ name: "SelectStub" })
        .find((node) => node.attributes("label") === "Move to…")!
        .vm.$emit("update:modelValue", 11);
    } else {
      await wrapper.get(".new-strip .applicant-card").trigger("dragstart");
      await wrapper.get('[aria-label="Screened column, 0 applicants"]').trigger("drop");
    }
    await flushPromises();
    const patches = fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");
    expect(patches).toHaveLength(1);
    expect(patches[0]![0]).toBe("/api/applicants/42/workflow-state");
    expect(JSON.parse(String(patches[0]![1]!.body))).toEqual({ workflowStateId: 11 });
    expect(wrapper.get(".drawer-header .stage-pill").text()).toBe("Screened");
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/applicants/42/history")).toBe(true);
  });

  it.each(["pointer", "drag"])(
    "preserves the applicant and reports a %s move failure",
    async (method) => {
      const { wrapper, fetchMock } = await mountBoard({
        rarId: "3",
        applicantId: "42",
        desktop: true,
        applicants: [makeApplicant({ workflowStateId: 10, workflowStateName: "New" })],
      });
      fetchMock.mockImplementation(() => jsonResponse({ error: "Move refused." }, false, 403));
      if (method === "pointer") {
        wrapper
          .findAllComponents({ name: "SelectStub" })
          .find((node) => node.attributes("label") === "Move to…")!
          .vm.$emit("update:modelValue", 11);
      } else {
        await wrapper.get(".new-strip .applicant-card").trigger("dragstart");
        await wrapper.get('[aria-label="Screened column, 0 applicants"]').trigger("drop");
      }
      await flushPromises();
      expect(wrapper.get(".drawer-panel").text()).toContain("Move refused.");
      expect(wrapper.get(".drawer-header .stage-pill").text()).toBe("New");
    }
  );

  it("fails closed for both move methods without applicant permission", async () => {
    const { wrapper, fetchMock } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      desktop: true,
      role: "user",
      applicants: [makeApplicant({ workflowStateId: 10, workflowStateName: "New" })],
    });
    const move = wrapper
      .findAllComponents({ name: "SelectStub" })
      .find((node) => node.attributes("label") === "Move to…")!;
    expect(move.props("disabled")).toBe(true);
    expect(move.props("items")).toEqual([]);
    move.vm.$emit("update:modelValue", 11);
    await wrapper.get(".new-strip .applicant-card").trigger("dragstart");
    await wrapper.get('[aria-label="Screened column, 0 applicants"]').trigger("drop");
    await flushPromises();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH")).toEqual([]);
  });

  it.each([false, true])(
    "opens the existing create form with RAR context, desktop=%s",
    async (desktop) => {
      const { wrapper, router, fetchMock } = await mountBoard({
        rarId: "3",
        applicants: [],
        desktop,
        context: "mine",
      });
      const add = wrapper.findAll("button").find((button) => button.text() === "Add applicant");
      expect(add).toBeDefined();
      await add!.trigger("click");
      await flushPromises();
      expect(wrapper.findAll('[data-test="applicant-form"]')).toHaveLength(1);
      expect(fetchMock.mock.calls.some(([url]) => url === "/api/applicant-profiles")).toBe(true);
      expect(router.currentRoute.value.params.rarId).toBe("3");
      expect(router.currentRoute.value.query.context).toBe("mine");
    }
  );

  it.each([false, true])(
    "does not expose create without permission, desktop=%s",
    async (desktop) => {
      const { wrapper } = await mountBoard({ rarId: "3", applicants: [], desktop, role: "user" });
      expect(wrapper.findAll("button").some((button) => button.text() === "Add applicant")).toBe(
        false
      );
    }
  );
});

describe("ApplicantBoard drag transitions", () => {
  const NEW = { id: 10, name: "New" };
  const SCREENED = { id: 11, name: "Screened" };
  const TECHNICAL = { id: 12, name: "Technical interview" };
  const OFFER = { id: 14, name: "Offer" };

  async function boardWith(applicants: Applicant[]) {
    const { wrapper, fetchMock } = await mountBoard({
      rarId: "3",
      applicants,
      desktop: true,
    });
    const stateChanges = () =>
      fetchMock.mock.calls
        .map((call) => String(call[0]))
        .filter((url) => url.endsWith("/workflow-state"));
    return { wrapper, stateChanges };
  }

  async function dragTo(
    wrapper: Awaited<ReturnType<typeof boardWith>>["wrapper"],
    fromStateId: number,
    toStateId: number
  ) {
    const columns = wrapper.findAll(".workflow-column");
    const strip = wrapper.find(".new-strip");
    const zoneFor = (stateId: number) => {
      if (stateId === NEW.id) return strip;
      const name =
        [SCREENED, TECHNICAL, OFFER].find((state) => state.id === stateId)?.name ??
        (stateId === 17 ? "Rejected - Screened" : "");
      return columns.find((column) => column.attributes("aria-label")?.startsWith(name));
    };
    const card = zoneFor(fromStateId)!.find(".applicant-card");
    await card.trigger("dragstart");
    await zoneFor(toStateId)!.trigger("dragover");
    await zoneFor(toStateId)!.trigger("drop");
    await flushPromises();
  }

  it("moves a card from New into Screened", async () => {
    const { wrapper, stateChanges } = await boardWith([
      makeApplicant({ id: 42, workflowStateId: NEW.id, workflowStateName: NEW.name }),
    ]);
    await dragTo(wrapper, NEW.id, SCREENED.id);
    expect(stateChanges()).toEqual(["/api/applicants/42/workflow-state"]);
  });

  it("moves a card from Screened back to New", async () => {
    const { wrapper, stateChanges } = await boardWith([
      makeApplicant({ id: 42, workflowStateId: SCREENED.id, workflowStateName: SCREENED.name }),
    ]);
    await dragTo(wrapper, SCREENED.id, NEW.id);
    expect(stateChanges()).toEqual(["/api/applicants/42/workflow-state"]);
  });

  it("moves a card from Rejected - Screened back into Screened", async () => {
    const { wrapper, stateChanges } = await boardWith([
      makeApplicant({ id: 42, workflowStateId: 17, workflowStateName: "Rejected - Screened" }),
    ]);
    await dragTo(wrapper, 17, SCREENED.id);
    expect(stateChanges()).toEqual(["/api/applicants/42/workflow-state"]);
  });

  it("refuses a drop into a state that has a page of its own", async () => {
    const { wrapper, stateChanges } = await boardWith([
      makeApplicant({ id: 42, workflowStateId: NEW.id, workflowStateName: NEW.name }),
    ]);
    await dragTo(wrapper, NEW.id, OFFER.id);
    expect(stateChanges()).toEqual([]);
  });

  it("refuses to drag a card out of a state the board no longer moves", async () => {
    const { wrapper, stateChanges } = await boardWith([
      makeApplicant({ id: 42, workflowStateId: OFFER.id, workflowStateName: OFFER.name }),
    ]);
    await dragTo(wrapper, OFFER.id, NEW.id);
    expect(stateChanges()).toEqual([]);
  });
});

describe("ApplicantBoard reschedule and cancel", () => {
  const STAGE_IDS: Record<string, number> = {
    New: 10,
    Screened: 11,
    "Technical interview": 12,
    "Soft-skills interview": 13,
    Offer: 14,
    Hired: 15,
    "Rejected - Screened": 17,
  };

  async function mountStage(stageName: string, withInterview: boolean) {
    return mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [
        makeApplicant({
          workflowStateId: STAGE_IDS[stageName] ?? 12,
          workflowStateName: stageName,
        }),
      ],
      interviews: withInterview ? [makeDrawerInterview()] : undefined,
      role: "recruiter",
    });
  }

  const deleteCalls = (fetchMock: Awaited<ReturnType<typeof mountBoard>>["fetchMock"]) =>
    fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE");

  it("labels the button Reschedule once the round is scheduled", async () => {
    const { wrapper } = await mountStage("Technical interview", true);
    expect(wrapper.text()).toContain("Reschedule Interview");
  });

  it("keeps Schedule Interview when nothing is scheduled", async () => {
    const { wrapper } = await mountStage("Technical interview", false);
    expect(wrapper.text()).toContain("Schedule Interview");
    expect(wrapper.text()).not.toContain("Reschedule Interview");
    expect(wrapper.text()).not.toContain("Cancel Interview");
  });

  it("cancels the round from the confirmation, and the drawer drops back to Schedule", async () => {
    const { wrapper, fetchMock } = await mountStage("Technical interview", true);
    expect(wrapper.text()).toContain("Cancel Interview");
    await wrapper
      .findAll("button")
      .find((button) => button.text().includes("Cancel Interview"))!
      .trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain(
      "The application stays at its current stage and can be rescheduled"
    );
    expect(wrapper.text()).not.toContain("moves to Rejected");
    const confirm = wrapper
      .findAll("button")
      .filter((button) => button.text().trim().toLowerCase() === "cancel interview")
      .at(-1)!;
    await confirm.trigger("click");
    await flushPromises();
    await flushPromises();
    const deletes = deleteCalls(fetchMock);
    expect(deletes).toHaveLength(1);
    expect(deletes[0]![0]).toBe("/api/applicants/42/interviews/technical");
  });

  it("keeps the delete button available in the New state", async () => {
    const { wrapper } = await mountStage("New", false);
    const del = wrapper.findAll("button").find((button) => button.text() === "Delete")!;
    expect(del.attributes("disabled")).toBeUndefined();
  });

  it.each(["Screened", "Rejected - Screened"])(
    "disables delete outside the New state, with the reason",
    async (stageName) => {
      const { wrapper } = await mountStage(stageName, false);
      const del = wrapper.findAll("button").find((button) => button.text() === "Delete")!;
      expect(del.attributes("disabled")).toBeDefined();
      expect(wrapper.text()).toContain("only be deleted while they are in the New state");
    }
  );

  it("disables delete for a New-state applicant who has an interview", async () => {
    const { wrapper } = await mountStage("New", true);
    const del = wrapper.findAll("button").find((button) => button.text() === "Delete")!;
    expect(del.attributes("disabled")).toBeDefined();
    expect(wrapper.text()).toContain("has 1 interview and cannot be deleted");
  });

  it.each(["reviewOpened", "reviewDecided"] as const)(
    "disables reschedule and cancellation after %s even without published notes",
    async (flag) => {
      const { wrapper } = await mountBoard({
        rarId: "3",
        applicantId: "42",
        role: "manager",
        applicants: [
          makeApplicant({ workflowStateId: 12, workflowStateName: "Technical interview" }),
        ],
        interviews: [makeDrawerInterview({ [flag]: true })],
      });
      for (const label of ["Reschedule Interview", "Cancel Interview"]) {
        const button = wrapper.findAll("button").find((button) => button.text() === label)!;
        expect(button.attributes("disabled")).toBeDefined();
      }
      expect(wrapper.text()).toContain(
        flag === "reviewDecided" ? "review decision" : "review has been opened"
      );
    }
  );

  it("disables reschedule and cancel once notes are published", async () => {
    const { wrapper } = await mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [
        makeApplicant({ workflowStateId: 12, workflowStateName: "Technical interview" }),
      ],
      interviews: [
        makeDrawerInterview({
          panelMembers: [
            {
              id: 7,
              firstName: "Ann",
              lastName: "A",
              namecode: "anna",
              finalSummary: "Published already",
              published: true,
            },
          ],
        }),
      ],
      role: "recruiter",
    });
    const reschedule = wrapper
      .findAll("button")
      .find((button) => button.text() === "Reschedule Interview")!;
    expect(reschedule.attributes("disabled")).toBeDefined();
    expect(wrapper.text()).toContain("cannot be rescheduled or cancelled");
    expect(
      wrapper.findAll("button").filter((button) => button.text() === "Cancel Interview").length
    ).toBeGreaterThan(0);
    const cancel = wrapper
      .findAll("button")
      .filter((button) => button.text() === "Cancel Interview")
      .at(-1)!;
    expect(cancel.attributes("disabled")).toBeDefined();
  });
});

describe("ApplicantBoard final-assessment entry", () => {
  async function mountStage(stageName: string, role: CurrentUser["role"] = "manager") {
    return mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [makeApplicant({ workflowStateName: stageName })],
      role,
    });
  }

  it("offers a way to the RAR's final-assessment board from that stage", async () => {
    const { wrapper, router } = await mountStage("Final assessment");
    expect(wrapper.text()).toContain("Manage Assessment");
    await wrapper
      .findAll("button")
      .find((button) => button.text().includes("Manage Assessment"))!
      .trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/hiring-decisions/3");
  });

  it.each(["Offer", "Hired"])(
    "uses one contextual entry for the %s stage rather than duplicate assessment and offer controls",
    async (stageName) => {
      const { wrapper } = await mountStage(stageName);
      expect(wrapper.text()).not.toContain("Manage Assessment");
      const action = wrapper
        .findAll("button, a")
        .find(
          (button) => button.text() === (stageName === "Offer" ? "Manage offer" : "Offer history")
        );
      expect(action!.attributes("to") ?? action!.attributes("href")).toBe(
        "/hiring-decisions/3?applicantId=42"
      );
    }
  );

  it.each(["Technical interview", "Screened", "Rejected - Screened"])(
    "does not offer it from the %s stage",
    async (stageName) => {
      const { wrapper } = await mountStage(stageName);
      expect(wrapper.text()).not.toContain("Manage Assessment");
    }
  );

  it("hides it from a role that cannot open the board", async () => {
    const { wrapper } = await mountStage("Final assessment", "user");
    expect(wrapper.text()).not.toContain("Manage Assessment");
  });
  it("lets recruiters open the shared published comparison", async () => {
    const { wrapper } = await mountStage("Final assessment", "recruiter");
    expect(wrapper.text()).toContain("Manage Assessment");
  });
});

describe("ApplicantBoard C2 mobile fallback", () => {
  it("below md, renders a vertical list grouped by state and hides the drag board", async () => {
    const { wrapper } = await mountBoard({
      rarId: "3",
      applicants: [
        makeApplicant({ id: 41, workflowStateId: 11, workflowStateName: "Screened" }),
        makeApplicant({ id: 42, workflowStateId: 12, workflowStateName: "Technical interview" }),
      ],
    });
    expect(wrapper.find(".workflow-board").exists()).toBe(false);
    const list = wrapper.find(".mobile-applicant-list");
    expect(list.exists()).toBe(true);
    const subheaders = wrapper
      .findAll(".mobile-applicant-list .v-list-subheader-stub")
      .map((el) => el.text());
    expect(subheaders.some((t) => t.includes("Screened"))).toBe(true);
    expect(subheaders.some((t) => t.includes("Technical interview"))).toBe(true);
    expect(wrapper.findAll(".mobile-applicant-list .applicant-card").length).toBe(2);
    const cards = wrapper.findAll(".mobile-applicant-list .applicant-card");
    await cards[0]?.trigger("click");
    expect(wrapper.find(".drawer-scrim").exists()).toBe(true);
  });

  it("at md and up, renders the horizontal board", async () => {
    const { wrapper } = await mountBoard({
      rarId: "3",
      applicants: [makeApplicant()],
      desktop: true,
    });
    expect(wrapper.find(".workflow-board").exists()).toBe(true);
    expect(wrapper.find(".mobile-applicant-list").exists()).toBe(false);
  });
});

describe("ApplicantBoard calendar mode", () => {
  const ZONE = "Australia/Brisbane";

  function block(
    date: string,
    hour: string,
    count: number,
    panelists: CalendarPanelist[]
  ): CalendarBlock {
    const [year, month, day] = date.split("-").map(Number);
    const [h, m] = hour.split(":").map(Number);
    return {
      start: instantAt(year ?? 0, month ?? 1, day ?? 1, h ?? 0, m ?? 0, ZONE).toISOString(),
      hour,
      count,
      applicantBusy: false,
      busyRoomIds: [],
      panelists,
    };
  }

  const NEWCOMER: CalendarPanelist = {
    employeeId: 21,
    firstName: "New",
    lastName: "Comer",
    namecode: "newc",
    roleName: "Engineer",
    timeZone: null,
    lastServedAt: null,
    servicesInWindow: 0,
    reasons: ["Has not served on a panel yet"],
  };
  const VETERAN: CalendarPanelist = {
    employeeId: 22,
    firstName: "Vet",
    lastName: "Eran",
    namecode: "vet",
    roleName: "Manager",
    timeZone: null,
    lastServedAt: "2026-09-01T00:00:00.000Z",
    servicesInWindow: 3,
    reasons: ["Last served 1 Sep", "3 in the last 6 months"],
  };

  function calendar(): AvailabilityCalendar {
    const week = ["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16"];
    return {
      locationId: 1,
      locationName: "Brisbane",
      timeZone: ZONE,
      durationMinutes: 60,
      weekStart: week[0]!,
      weekEnd: week[4]!,
      hours: ["09:00", "10:00"],
      days: week.map((date, index) => ({
        date,
        weekday: index + 1,
        blocks: [
          block(date, "09:00", index === 0 ? 2 : 0, index === 0 ? [NEWCOMER, VETERAN] : []),
          block(date, "10:00", index === 0 ? 1 : 0, index === 0 ? [VETERAN] : []),
        ],
      })),
      rooms: [{ id: 1, name: "A1" }],
      notes: [],
    };
  }

  const LOCATIONS: RarOptions["locations"] = [
    {
      id: 1,
      name: "Brisbane",
      timeZone: ZONE,
      opensAt: "09:00:00",
      closesAt: "17:00:00",
      rooms: [{ id: 1, name: "A1" }],
    },
  ];

  async function mountWithCalendar() {
    const mounted = await mountBoard({
      rarId: "3",
      applicantId: "42",
      applicants: [
        makeApplicant({ workflowStateId: 12, workflowStateName: "Technical interview" }),
      ],
      locations: LOCATIONS,
      calendar: calendar(),
      role: "recruiter",
    });
    await mounted.wrapper
      .findAll("button")
      .find((button) => button.text() === "Schedule Interview")!
      .trigger("click");
    await flushPromises();
    await mounted.wrapper
      .findAll("button")
      .find((button) => button.text() === "Calendar Mode")!
      .trigger("click");
    await flushPromises();
    await flushPromises();
    return mounted;
  }

  it("draws the work-week sheet with the round's bookable hours", async () => {
    const { wrapper } = await mountWithCalendar();
    expect(wrapper.find(".calendar-grid").exists()).toBe(true);
    expect(wrapper.find('[data-test="calendar-range"]').text()).toContain("12 Oct");
    expect(wrapper.find('[data-test="calendar-range"]').text()).toContain("16 Oct");
    expect(wrapper.findAll(".calendar-grid tbody tr")).toHaveLength(2);
    expect(wrapper.findAll(".calendar-grid tbody td")).toHaveLength(10);
  });

  it("highlights 2+ green, exactly 1 yellow, and nothing for nobody", async () => {
    const { wrapper } = await mountWithCalendar();
    const cells = wrapper.findAll(".calendar-grid tbody td");
    expect(cells.filter((cell) => cell.classes().includes("calendar-cell--plenty"))).toHaveLength(
      1
    );
    expect(cells.filter((cell) => cell.classes().includes("calendar-cell--single"))).toHaveLength(
      1
    );
    expect(cells.filter((cell) => cell.classes().includes("calendar-cell--none"))).toHaveLength(8);
  });

  it("cannot pick an hour nobody is available in", async () => {
    const { wrapper } = await mountWithCalendar();
    const empty = wrapper.findAll(".calendar-grid tbody td.calendar-cell--none")[0]!;
    await empty.trigger("click");
    expect(wrapper.find(".calendar-detail").exists()).toBe(false);
  });

  it("lists who is available in a picked block, least-served first, and books from it", async () => {
    const { wrapper, fetchMock } = await mountWithCalendar();
    const green = wrapper.find(".calendar-grid tbody td.calendar-cell--plenty");
    await green.trigger("click");
    const detail = wrapper.find(".calendar-detail");
    expect(detail.exists()).toBe(true);
    const names = detail
      .findAll(".v-list-item-stub .v-list-item-title-stub")
      .map((row) => row.text());
    expect(names[0]).toContain("New Comer");
    expect(names[1]).toContain("Vet Eran");
    await detail.findAll(".v-list-item-stub")[0]!.trigger("click");
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts).toHaveLength(0);
    await wrapper.findAll("form").at(-1)!.trigger("submit");
    await flushPromises();
    const booking = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(booking).toHaveLength(1);
    const body = JSON.parse((booking[0]![1] as RequestInit).body as string);
    expect(body).toEqual({
      scheduledAt: instantAt(2026, 10, 12, 9, 0, ZONE).toISOString(),
      locationId: 1,
      roomId: 1,
      panelMemberIds: [21],
    });
    expect(booking[0]![0]).toBe("/api/applicants/42/interviews/technical");
  });

  it("steps the week and asks the server for that week", async () => {
    const { wrapper, fetchMock } = await mountWithCalendar();
    await wrapper.find("button[aria-label='Next week']").trigger("click");
    await flushPromises();
    const weekCalls = fetchMock.mock.calls
      .map(([url]) => String(url))
      .filter((url) => url.includes("/availability-calendar"))
      .filter((url) => url.includes("weekOf="));
    expect(weekCalls[0]).toContain("weekOf=2026-10-19");
  });
});
