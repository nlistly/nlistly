import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory, type Router } from "vue-router";
import type { ApplicantWithScores, Rar, RarOptions, RoundScoreBreakdown } from "@nlistly/shared";
import { FINAL_ASSESSMENT_STATE, OFFER_STATE } from "@nlistly/shared";
import FinalAssessments from "@/pages/recruitment/HiringDecisions.vue";
import RequisitionIdentifier from "@/components/recruitment/RequisitionIdentifier.vue";
import {
  adoptSession,
  clearSession,
  type CurrentUser,
} from "@/composables/platform/useCurrentUser";

const SLOT_STUB = { template: "<div><slot /></div>" };
const BTN_STUB = { template: '<button v-bind="$attrs"><slot /></button>' };
const STUBS = {
  OfferDiscussion: true,
  "v-tabs": { template: "<div><slot /></div>" },
  "v-tab": { template: "<button><slot /></button>" },
  "v-card": {
    template:
      '<section data-test-card><slot name="title" /><slot name="append" /><slot /></section>',
  },
  "v-card-text": SLOT_STUB,
  "v-container": SLOT_STUB,
  "v-progress-circular": true,
  "v-alert": SLOT_STUB,
  "v-btn": BTN_STUB,
  "v-icon": true,
  "v-chip": SLOT_STUB,
  "v-spacer": true,
  "v-menu": SLOT_STUB,
  "v-list": SLOT_STUB,
  "v-list-item": SLOT_STUB,
  "v-list-item-title": SLOT_STUB,
  "v-dialog": {
    props: ["modelValue"],
    template: '<div v-if="modelValue" role="dialog"><slot /></div>',
  },
  "v-card-title": SLOT_STUB,
  "v-card-actions": SLOT_STUB,
  "router-link": { template: "<a><slot /></a>" },
};

const RAR = {
  id: 9,
  link: "https://example.test/rar9",
  req: "REQ-9",
  quantity: 2,
  roleId: 1,
  roleName: "Engineer",
  locationId: 1,
  locationName: "Adelaide",
  statusId: 1,
  statusName: "Open",
  why: null,
  notes: null,
} as unknown as Rar;

const STATES = {
  states: [
    { id: 3, name: "Technical interview", sortOrder: 3, section: "active" },
    { id: 5, name: FINAL_ASSESSMENT_STATE, sortOrder: 5, section: "active" },
    { id: 6, name: OFFER_STATE, sortOrder: 6, section: "active" },
    { id: 8, name: "Rejected - Screened", sortOrder: 8, section: "rejected" },
    { id: 9, name: "Rejected - Technical interview", sortOrder: 9, section: "rejected" },
  ],
};

function applicant(over: Partial<ApplicantWithScores> & { id: number }): ApplicantWithScores {
  return {
    rarId: 9,
    applicantProfileId: over.id + 100,
    workflowStateId: 5,
    firstName: "Sam",
    lastName: `Applicant${over.id}`,
    currentOrganisation: "Acme",
    currentRole: "Engineer",
    education: null,
    defenceClearance: null,
    clearanceHeld: null,
    itarEligible: null,
    defenceExperience: null,
    suitability: null,
    workflowStateName: FINAL_ASSESSMENT_STATE,
    rarReq: "REQ-9",
    rarLink: null,
    technicalAverage: null,
    softSkillsAverage: null,
    rounds: { technical: null, "soft-skills": null },
    ...over,
  };
}

function round(over: Partial<RoundScoreBreakdown> = {}): RoundScoreBreakdown {
  return {
    average: null,
    ratedCount: 0,
    skippedCount: 0,
    panelSize: 0,
    questions: [],
    ...over,
  };
}

type PostResult = { ok: boolean; status: number; json: () => Promise<unknown> };

async function confirmMove(wrapper: ReturnType<typeof mount>) {
  const confirm = wrapper
    .findAll('[role="dialog"] button')
    .find((button) => button.text() === "Confirm");
  if (confirm) {
    await confirm.trigger("click");
    await flushPromises();
  }
}
async function viewScores(wrapper: ReturnType<typeof mount>) {
  const tab = wrapper.findAll("button").find((button) => button.text() === "Published scores");
  if (tab) {
    await tab.trigger("click");
    await flushPromises();
  }
}
async function mountPage(
  applicants: ApplicantWithScores[],
  postMove?: () => PostResult,
  options: {
    rar?: Partial<Rar>;
    rarOptions?: Partial<RarOptions>;
    rarOptionsOk?: boolean;
    path?: string;
  } = {}
) {
  const router: Router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/final-assessments/:rarId", component: FinalAssessments },
      { path: "/rar/:rarId", component: { template: "<div/>" } },
    ],
  });
  await router.push(options.path ?? "/final-assessments/9");
  await router.isReady();

  const fetchImpl = vi.fn((url: string, init?: RequestInit) => {
    if (/\/history$/.test(url)) return { ok: true, json: async () => [] } as unknown as Response;
    if (url === "/api/rars/9/final-assessment" && !init?.method) {
      return { ok: true, status: 200, json: async () => ({ applicants }) } as unknown as Response;
    }
    if (url === "/api/rars" && !init?.method) {
      return {
        ok: true,
        status: 200,
        json: async () => [{ ...RAR, ...options.rar }],
      } as unknown as Response;
    }
    if (url === "/api/workflow-options" && !init?.method) {
      return { ok: true, status: 200, json: async () => STATES } as unknown as Response;
    }
    if (url === "/api/rar-options" && !init?.method) {
      return {
        ok: options.rarOptionsOk ?? true,
        status: options.rarOptionsOk === false ? 403 : 200,
        json: async () => ({ roles: [], locations: [], statuses: [], ...options.rarOptions }),
      } as unknown as Response;
    }
    if (url === "/api/rars/9/applicants/workflow-state" && init?.method === "POST") {
      if (postMove) return postMove() as unknown as Response;
      const moved = JSON.parse(String(init.body)) as { applicantIds: number[] };
      return {
        ok: true,
        status: 200,
        json: async () =>
          applicants.map((row) =>
            moved.applicantIds.includes(row.id)
              ? { ...row, workflowStateId: 6, workflowStateName: OFFER_STATE }
              : row
          ),
      } as unknown as Response;
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", fetchImpl);

  const wrapper = mount(FinalAssessments, { global: { plugins: [router], stubs: STUBS } });
  await flushPromises();
  return { wrapper, router, fetchImpl };
}

function postedBodies(fetchImpl: ReturnType<typeof vi.fn>) {
  return fetchImpl.mock.calls
    .filter(
      ([url, init]) => url === "/api/rars/9/applicants/workflow-state" && init?.method === "POST"
    )
    .map(([, init]) => JSON.parse(String(init?.body)));
}

beforeEach(() => {
  adoptSession({
    username: "ann",
    displayName: "Ann",
    role: "manager",
    employeeId: 7,
    firstName: "Ann",
    lastName: "A",
    preferredScheme: null,
    preferredMode: null,
  });
  vi.stubGlobal("matchMedia", (media: string): MediaQueryList => ({
    matches: true,
    media,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => true,
  }));
});

afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

describe("FinalAssessments page", () => {
  async function assign(
    wrapper: Awaited<ReturnType<typeof mountPage>>["wrapper"],
    method: string,
    id = 1
  ) {
    if (method === "button") {
      const button = wrapper.get(`[data-test="fa-${id}"] button`);
      expect(button.text()).toBe("Select for offer");
      await button.trigger("click");
      await confirmMove(wrapper);
    } else {
      await wrapper.get(`[data-test="fa-${id}"] .applicant-card`).trigger("dragstart");
      await wrapper.get('[data-test="slot-0"]').trigger("drop");
      await confirmMove(wrapper);
    }
    await flushPromises();
  }

  it.each(["button", "drag"])(
    "assigns with %s without opening scores and preserves scores in the offer",
    async (method) => {
      const scored = applicant({
        id: 1,
        technicalAverage: 4,
        rounds: { technical: round({ average: 4 }), "soft-skills": null },
      });
      const {
        technicalAverage: _technical,
        softSkillsAverage: _soft,
        rounds: _rounds,
        ...plain
      } = scored;
      const { wrapper, fetchImpl } = await mountPage([scored], () => ({
        ok: true,
        status: 200,
        json: async () => [{ ...plain, workflowStateId: 6, workflowStateName: OFFER_STATE }],
      }));
      await assign(wrapper, method);
      expect(postedBodies(fetchImpl)).toEqual([{ applicantIds: [1], workflowStateId: 6 }]);
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      expect(wrapper.find('[data-test="fa-1"]').exists()).toBe(false);
      expect(wrapper.text()).toContain("Sam Applicant1 moved to Offer.");
      await wrapper.get('[data-test="slot-0"] [role="button"]').trigger("click");
      await viewScores(wrapper);
      expect(wrapper.get('[data-test="score-panel"]').text()).toContain("4.0 / 5");
    }
  );

  it.each(["button", "drag"])(
    "blocks %s while another assignment is pending, then recovers",
    async (method) => {
      let resolve!: (value: unknown) => void;
      const pending = new Promise((done) => {
        resolve = done;
      });
      const rows = [applicant({ id: 1 }), applicant({ id: 2 })];
      const { wrapper, fetchImpl } = await mountPage(rows, () => ({
        ok: true,
        status: 200,
        json: () => pending,
      }));
      await assign(wrapper, method);
      expect(wrapper.get('[data-test="fa-2"] button').attributes("disabled")).toBeDefined();
      await assign(wrapper, method, 2);
      expect(postedBodies(fetchImpl)).toHaveLength(1);
      resolve(
        rows.map((row) =>
          row.id === 1 ? { ...row, workflowStateId: 6, workflowStateName: OFFER_STATE } : row
        )
      );
      await flushPromises();
      expect(wrapper.get('[data-test="fa-2"] button').attributes("disabled")).toBeUndefined();
    }
  );

  it.each(["Offer", "Hired"])(
    "counts %s toward capacity, including an apparently empty offer slot",
    async (state) => {
      const { wrapper, fetchImpl } = await mountPage(
        [
          applicant({ id: 1 }),
          applicant({
            id: 5,
            workflowStateId: state === "Offer" ? 6 : 7,
            workflowStateName: state,
          }),
        ],
        undefined,
        { rar: { quantity: 1 } }
      );
      expect(wrapper.get('[data-test="fa-1"] button').attributes("disabled")).toBeDefined();
      await assign(wrapper, "button");
      await assign(wrapper, "drag");
      expect(postedBodies(fetchImpl)).toEqual([]);
      expect(wrapper.find('[data-test="fa-1"]').exists()).toBe(true);
    }
  );

  it.each(["user", null] as CurrentUser["role"][])(
    "blocks both assignment methods with role %s",
    async (role) => {
      const { wrapper, fetchImpl } = await mountPage([applicant({ id: 1 })]);
      adoptSession({
        username: "ann",
        displayName: "Ann",
        role,
        employeeId: 7,
        firstName: "Ann",
        lastName: "A",
        preferredScheme: null,
        preferredMode: null,
      });
      await flushPromises();
      expect(wrapper.find('[data-test="fa-1"] button').exists()).toBe(false);
      await assign(wrapper, "drag");
      expect(postedBodies(fetchImpl)).toEqual([]);
    }
  );

  it.each(["button", "drag"])(
    "keeps the applicant and enables retry after a %s server error",
    async (method) => {
      let fail = true;
      const row = applicant({ id: 1 });
      const { wrapper, fetchImpl } = await mountPage([row], () => ({
        ok: !fail,
        status: fail ? 409 : 200,
        json: async () =>
          fail
            ? { error: "Capacity changed." }
            : [{ ...row, workflowStateId: 6, workflowStateName: OFFER_STATE }],
      }));
      await assign(wrapper, method);
      expect(wrapper.text()).toContain("Capacity changed.");
      expect(wrapper.find('[data-test="fa-1"]').exists()).toBe(true);
      expect(wrapper.get('[data-test="fa-1"] button').attributes("disabled")).toBeUndefined();
      fail = false;
      await assign(wrapper, method);
      expect(postedBodies(fetchImpl)).toHaveLength(2);
      expect(wrapper.text()).not.toContain("Capacity changed.");
      expect(wrapper.find('[data-test="fa-1"]').exists()).toBe(false);
    }
  );

  it("reports a network rejection without losing the applicant", async () => {
    const { wrapper } = await mountPage([applicant({ id: 1 })], () => {
      throw new Error("Offline.");
    });
    await assign(wrapper, "button");
    expect(wrapper.text()).toContain("Offline.");
    expect(wrapper.get('[data-test="fa-1"] button').attributes("disabled")).toBeUndefined();
  });

  it("uses the stored RAR status colour in the summary", async () => {
    const { wrapper } = await mountPage([], undefined, {
      rar: { statusName: "Custom status", statusColor: "#ab12ef" },
    });
    const chip = wrapper
      .get("[data-test-card]")
      .findAll("[color]")
      .find((node) => node.text() === "Custom status")!;
    expect(chip.attributes("color")).toBe("#ab12ef");
    wrapper.unmount();
  });
  it("returns a personal final assessment to its Home queue without changing the offer board", async () => {
    const { wrapper } = await mountPage([], undefined, {
      path: "/final-assessments/9?context=mine#final-assessments",
    });
    expect(wrapper.get("button[to]").attributes("to")).toBe("/?context=mine#final-assessments");
    expect(wrapper.get("button[to]").text()).toBe("Home");
  });
  it("uses the shared identifiers and RAR options read to open safely encoded configured links", async () => {
    const requisitionLinks = {
      rar: "https://rar.example.test/items/{#RAR}",
      req: "https://req.example.test/?id={#REQ}",
    };
    const { wrapper, fetchImpl } = await mountPage([], undefined, {
      rar: { link: "RAR 09/2?#&", req: "001/02?#&" },
      rarOptions: { requisitionLinks },
    });
    const summary = wrapper.get("[data-test-card]");
    const identifiers = wrapper.findAllComponents(RequisitionIdentifier);
    expect(identifiers).toHaveLength(2);
    expect(identifiers.map((identifier) => identifier.props())).toEqual([
      {
        kind: "rar",
        identifier: "RAR 09/2?#&",
        template: requisitionLinks.rar,
        fallback: "-",
      },
      { kind: "req", identifier: "001/02?#&", template: requisitionLinks.req, fallback: "-" },
    ]);
    expect(
      summary.findAll("a").map((link) => ({ text: link.text(), ...link.attributes() }))
    ).toEqual([
      expect.objectContaining({
        text: "RAR 09/2?#&",
        href: "https://rar.example.test/items/RAR%2009%2F2%3F%23%26",
        target: "_blank",
        rel: "noopener noreferrer",
      }),
      expect.objectContaining({
        text: "001/02?#&",
        href: "https://req.example.test/?id=001%2F02%3F%23%26",
        target: "_blank",
        rel: "noopener noreferrer",
      }),
    ]);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      "/api/rars/9/final-assessment",
      "/api/rars",
      "/api/workflow-options",
      "/api/rar-options",
    ]);
  });

  it.each([
    { name: "missing configuration", requisitionLinks: undefined },
    { name: "unconfigured templates", requisitionLinks: { rar: null, req: null } },
    {
      name: "unsafe schemes",
      requisitionLinks: { rar: "javascript:{#RAR}", req: "data:text/plain,{#REQ}" },
    },
    {
      name: "relative URLs",
      requisitionLinks: { rar: "//rar.example.test/{#RAR}", req: "/req/{#REQ}" },
    },
    {
      name: "identifier-controlled hosts",
      requisitionLinks: {
        rar: "https://{#RAR}.example.test/",
        req: "https://{#REQ}.example.test/",
      },
    },
    {
      name: "dot path segment",
      identifier: ".",
      requisitionLinks: {
        rar: "https://rar.example.test/{#RAR}",
        req: "https://req.example.test/{#REQ}",
      },
    },
    {
      name: "parent path segment",
      identifier: "..",
      requisitionLinks: {
        rar: "https://rar.example.test/{#RAR}",
        req: "https://req.example.test/{#REQ}",
      },
    },
  ])(
    "keeps summary identifiers as unchanged plain text with $name",
    async ({ requisitionLinks, identifier }) => {
      const rar = { link: identifier ?? "RAR-009", req: identifier ?? "REQ-009" };
      const { wrapper } = await mountPage([], undefined, { rar, rarOptions: { requisitionLinks } });
      const summary = wrapper.get("[data-test-card]");
      const identifiers = wrapper.findAllComponents(RequisitionIdentifier);
      expect(identifiers).toHaveLength(2);
      expect(identifiers.map((component) => component.text())).toEqual([rar.link, rar.req]);
      expect(summary.find("a").exists()).toBe(false);
    }
  );

  it("uses shared fallbacks for absent RAR and REQ identifiers without inventing links", async () => {
    const { wrapper } = await mountPage([], undefined, {
      rar: { link: "", req: null },
      rarOptions: {
        requisitionLinks: {
          rar: "https://rar.example.test/{#RAR}",
          req: "https://req.example.test/{#REQ}",
        },
      },
    });
    const summary = wrapper.get("[data-test-card]");
    const identifiers = wrapper.findAllComponents(RequisitionIdentifier);
    expect(identifiers).toHaveLength(2);
    expect(identifiers.map((component) => component.text())).toEqual(["-", "-"]);
    expect(summary.find("a").exists()).toBe(false);
  });

  it("handles a refused RAR options read like the existing RAR page without fetching admin settings", async () => {
    const { wrapper, fetchImpl } = await mountPage([applicant({ id: 1 })], undefined, {
      rarOptionsOk: false,
    });
    expect(wrapper.text()).toContain("Unable to load hiring-decision data.");
    expect(wrapper.find('[data-test^="fa-"]').exists()).toBe(false);
    expect(wrapper.find('[data-test^="slot-"]').exists()).toBe(false);
    expect(postedBodies(fetchImpl)).toEqual([]);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      "/api/rars/9/final-assessment",
      "/api/rars",
      "/api/workflow-options",
      "/api/rar-options",
    ]);
  });

  it("renders two columns: the final-assessment applicants and one slot per position", async () => {
    const { wrapper } = await mountPage([
      applicant({ id: 1, firstName: "Ada", lastName: "Lovelace" }),
      applicant({ id: 2, firstName: "Ben", lastName: "Chen" }),
      applicant({ id: 3, workflowStateId: 3, workflowStateName: "Technical interview" }),
      applicant({ id: 4, workflowStateId: 8, workflowStateName: "Rejected - Screened" }),
      applicant({
        id: 5,
        workflowStateId: 9,
        workflowStateName: "Rejected - Technical interview",
      }),
    ]);

    expect(wrapper.text()).toContain("REQ-9");
    expect(wrapper.text()).toContain("Engineer in Adelaide");
    expect(wrapper.text()).toContain("2 positions");

    expect(wrapper.text()).toContain("Final assessment");
    expect(wrapper.text()).toContain("Ada Lovelace");
    expect(wrapper.text()).toContain("Ben Chen");
    expect(wrapper.find('[data-test="fa-3"]').exists()).toBe(false);

    expect(wrapper.find('[data-test="slot-0"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="slot-1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="slot-2"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("0 / 2");
    expect(wrapper.text()).toContain("Available position");

    expect(wrapper.text()).toContain("Still progressing");
    expect(wrapper.text()).toContain("Technical interview");
    expect(wrapper.text()).not.toContain("Sam Applicant4");
    expect(wrapper.text()).not.toContain("Sam Applicant5");
  });

  it("shows each applicant's technical and soft-skills round averages, and a dash when a round has no ratings", async () => {
    const { wrapper } = await mountPage([
      applicant({ id: 1, technicalAverage: 4.5, softSkillsAverage: 3.25 }),
      applicant({ id: 2, technicalAverage: null, softSkillsAverage: 2 }),
    ]);

    const card = wrapper.find('[data-test="fa-1"]');
    expect(card.text()).toContain("Technical");
    expect(card.text()).toContain("4.5 / 5");
    expect(card.text()).toContain("Soft-skills");
    expect(card.text()).toContain("3.3 / 5");

    const unscored = wrapper.find('[data-test="fa-2"]');
    expect(unscored.text()).toContain("-");
    expect(unscored.text()).toContain("2.0 / 5");
  });

  it("dropping a card on an empty slot moves that one applicant to Offer", async () => {
    const { wrapper, fetchImpl } = await mountPage([applicant({ id: 1 })]);

    await wrapper.find('[data-test="fa-1"] .applicant-card').trigger("dragstart");
    await flushPromises();
    await wrapper.find('[data-test="slot-0"]').trigger("drop");
    await confirmMove(wrapper);
    await flushPromises();

    expect(postedBodies(fetchImpl)).toEqual([{ applicantIds: [1], workflowStateId: 6 }]);
  });

  it("an occupied slot accepts nothing, and applicants already in Offer fill slots on load", async () => {
    const { wrapper, fetchImpl } = await mountPage([
      applicant({ id: 1 }),
      applicant({
        id: 5,
        firstName: "Already",
        lastName: "Offered",
        workflowStateId: 6,
        workflowStateName: OFFER_STATE,
      }),
    ]);

    expect(wrapper.find('[data-test="slot-0"]').text()).toContain("Already Offered");
    expect(wrapper.text()).toContain("1 / 2");
    await wrapper.find('[data-test="fa-1"] .applicant-card').trigger("dragstart");
    await flushPromises();
    await wrapper.find('[data-test="slot-0"]').trigger("drop");
    await confirmMove(wrapper);
    await flushPromises();
    expect(postedBodies(fetchImpl)).toHaveLength(0);
  });

  it("keeps hired applicants visible in occupied slots", async () => {
    const { wrapper } = await mountPage([
      applicant({
        id: 5,
        firstName: "Confirmed",
        lastName: "Hire",
        workflowStateId: 7,
        workflowStateName: "Hired",
      }),
    ]);
    expect(wrapper.get('[data-test="slot-0"]').text()).toContain("Confirmed Hire");
    expect(wrapper.get('[data-test="slot-0"] .slot-state').text()).toBe("Hired");
    expect(wrapper.text()).toContain("1 / 2");
  });

  it("with every slot full, no drop can move anyone", async () => {
    const { wrapper, fetchImpl } = await mountPage([
      applicant({ id: 1 }),
      applicant({ id: 5, workflowStateId: 6, workflowStateName: OFFER_STATE }),
      applicant({ id: 6, workflowStateId: 6, workflowStateName: OFFER_STATE }),
    ]);

    await wrapper.find('[data-test="fa-1"] .applicant-card').trigger("dragstart");
    await flushPromises();
    await wrapper.find('[data-test="slot-0"]').trigger("drop");
    await confirmMove(wrapper);
    await wrapper.find('[data-test="slot-1"]').trigger("drop");
    await confirmMove(wrapper);
    await flushPromises();

    expect(postedBodies(fetchImpl)).toHaveLength(0);
    expect(wrapper.find('[data-test="fa-1"]').exists()).toBe(true);
  });

  it("after a successful drop the applicant moves into the slot and the move is reported", async () => {
    const { wrapper, fetchImpl } = await mountPage([applicant({ id: 1 })]);

    await wrapper.find('[data-test="fa-1"] .applicant-card').trigger("dragstart");
    await flushPromises();
    await wrapper.find('[data-test="slot-0"]').trigger("drop");
    await confirmMove(wrapper);
    await flushPromises();

    expect(postedBodies(fetchImpl)).toEqual([{ applicantIds: [1], workflowStateId: 6 }]);
    expect(wrapper.text()).toContain("Sam Applicant1 moved to Offer.");
    expect(wrapper.find('[data-test="slot-0"]').text()).toContain("Sam Applicant1");
    expect(wrapper.find('[data-test="fa-1"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("1 / 2");
  });

  it("clicking an applicant card opens the score dialog with the per-round breakdown", async () => {
    const { wrapper } = await mountPage([
      applicant({
        id: 1,
        firstName: "Ada",
        lastName: "Lovelace",
        technicalAverage: 4.5,
        softSkillsAverage: null,
        rounds: {
          technical: round({
            average: 4.5,
            ratedCount: 3,
            skippedCount: 1,
            panelSize: 2,
            questions: [
              {
                questionId: 11,
                question: "Explain the GIL.",
                weight: 3,
                average: 5,
                ratedCount: 1,
                skippedCount: 1,
              },
              {
                questionId: 12,
                question: "Design a rate limiter.",
                weight: 5,
                average: 4,
                ratedCount: 2,
                skippedCount: 0,
              },
            ],
          }),
          "soft-skills": null,
        },
      }),
    ]);

    expect(wrapper.text()).not.toContain("interview scores");

    await wrapper.find('[data-test="fa-1"] .applicant-card').trigger("click");
    await flushPromises();

    const dialog = wrapper.find('[data-test="score-panel"]');
    expect(dialog.exists()).toBe(true);
    expect(wrapper.get('[data-test="candidate-detail"]').text()).toContain("Ada Lovelace");

    expect(dialog.text()).toContain("Technical interview");
    expect(dialog.text()).toContain("4.5 / 5");
    expect(dialog.text()).toContain("Soft-skills interview");
    expect(dialog.text()).toContain("No soft-skills interview recorded.");

    expect(dialog.text()).toContain("Explain the GIL.");
    expect(dialog.text()).toContain("Design a rate limiter.");
    expect(dialog.text()).toContain("3 ratings");
    expect(dialog.text()).toContain("2 panel members");
    expect(dialog.text()).not.toContain("skipped");
    expect(dialog.text()).toContain("Points");
    expect(dialog.text()).toContain("Points total: 35.0");
    expect(dialog.text()).not.toContain("Rated");
    expect(dialog.text()).toContain("15.0");
    expect(dialog.text()).toContain("20.0");

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  });

  it.each([
    ["freshly moved", "click"],
    ["freshly moved", "Enter"],
    ["freshly moved", " "],
    ["reloaded", "click"],
    ["reloaded", "Enter"],
    ["reloaded", " "],
  ] as const)(
    "opens the same scores for a %s offered applicant using %j",
    async (state, activation) => {
      const scored = applicant({
        id: 1,
        firstName: "Ada",
        lastName: "Lovelace",
        technicalAverage: 4,
        softSkillsAverage: 0,
        rounds: {
          technical: round({
            average: 4,
            ratedCount: 1,
            skippedCount: 1,
            panelSize: 2,
            questions: [
              {
                questionId: 11,
                question: "Published technical question.",
                weight: 3,
                average: 4,
                ratedCount: 1,
                skippedCount: 1,
              },
            ],
          }),
          "soft-skills": round({
            average: 0,
            ratedCount: 1,
            panelSize: 1,
            questions: [
              {
                questionId: 21,
                question: "Published soft-skills question.",
                weight: 2,
                average: 0,
                ratedCount: 1,
                skippedCount: 0,
              },
            ],
          }),
        },
      });
      const {
        technicalAverage: _technical,
        softSkillsAverage: _softSkills,
        rounds: _rounds,
        ...plain
      } = scored;
      const offered = { ...plain, workflowStateId: 6, workflowStateName: OFFER_STATE };
      let page = await mountPage([scored], () => ({
        ok: true,
        status: 200,
        json: async () => [offered],
      }));
      await page.wrapper.get('[data-test="fa-1"] .applicant-card').trigger("click");
      const beforeMove = page.wrapper.get('[data-test="score-panel"]').text();
      expect(beforeMove).toContain("Published technical question.");
      expect(beforeMove).toContain("Published soft-skills question.");
      expect(beforeMove).toContain("0.0 / 5");

      if (state === "reloaded") {
        page.wrapper.unmount();
        page = await mountPage([{ ...scored, workflowStateId: 6, workflowStateName: OFFER_STATE }]);
      } else {
        await page.wrapper.get('[data-test="fa-1"] .applicant-card').trigger("dragstart");
        await page.wrapper.get('[data-test="slot-0"]').trigger("drop");
        await confirmMove(page.wrapper);
        await flushPromises();
        expect(postedBodies(page.fetchImpl)).toEqual([{ applicantIds: [1], workflowStateId: 6 }]);
      }

      expect(page.wrapper.find('[data-test="fa-1"]').exists()).toBe(false);
      const control = page.wrapper.get('[data-test="slot-0"] [role="button"]');
      expect(control.attributes("tabindex")).toBe("0");
      expect(control.attributes("aria-label")).toBe("Open hiring details for Ada Lovelace");
      const requestCount = page.fetchImpl.mock.calls.length;
      if (activation === "click") {
        await control.trigger("click");
      } else {
        await control.trigger("keydown", { key: activation });
      }
      await viewScores(page.wrapper);
      expect(page.wrapper.get('[data-test="score-panel"]').text()).toBe(beforeMove);
      expect(
        page.fetchImpl.mock.calls.filter(([url]) => String(url).includes("final-assessment"))
      ).toHaveLength(1);
      void requestCount;
    }
  );

  it("does not expose empty slots as score controls or open scores on click or keyboard input", async () => {
    const { wrapper, fetchImpl } = await mountPage([]);
    const slot = wrapper.get('[data-test="slot-0"]');
    expect(slot.find('button, [role="button"], [tabindex]').exists()).toBe(false);
    const requestCount = fetchImpl.mock.calls.length;
    await slot.trigger("click");
    await slot.trigger("keydown", { key: "Enter" });
    await slot.trigger("keydown", { key: " " });
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(requestCount);
  });

  it("marks a skipped question's average with a * that names the count on hover, and no footnote", async () => {
    const { wrapper } = await mountPage([
      applicant({
        id: 1,
        technicalAverage: 4,
        rounds: {
          technical: round({
            average: 4,
            ratedCount: 2,
            panelSize: 2,
            questions: [
              {
                questionId: 11,
                question: "Nobody skipped this.",
                weight: 2,
                average: 4,
                ratedCount: 2,
                skippedCount: 0,
              },
              {
                questionId: 12,
                question: "Someone skipped this.",
                weight: 2,
                average: 4,
                ratedCount: 1,
                skippedCount: 1,
              },
            ],
          }),
          "soft-skills": null,
        },
      }),
    ]);

    await wrapper.find('[data-test="fa-1"] .applicant-card').trigger("click");
    await flushPromises();

    const rows = wrapper.findAll('[data-test="round-table"] tbody tr');
    const [clean, skipped] = rows;
    expect(clean?.find('[data-test="score-flag"]').exists()).toBe(false);
    expect(skipped?.find('[data-test="score-flag"]').exists()).toBe(true);
    expect(skipped?.find('[data-test="score-flag"]').text()).toBe("*");
    expect(skipped?.find('[data-test="score-flag"]').attributes("title")).toContain("skipped");
    expect(wrapper.text()).not.toContain("One or more panel members skipped");
  });

  it("shows no * when nothing was skipped", async () => {
    const { wrapper } = await mountPage([
      applicant({
        id: 1,
        rounds: {
          technical: round({
            average: 5,
            ratedCount: 2,
            panelSize: 2,
            questions: [
              {
                questionId: 11,
                question: "Rated by everyone.",
                weight: 1,
                average: 5,
                ratedCount: 2,
                skippedCount: 0,
              },
            ],
          }),
          "soft-skills": null,
        },
      }),
    ]);

    await wrapper.find('[data-test="fa-1"] .applicant-card').trigger("click");
    await flushPromises();

    expect(
      wrapper.find('[data-test="round-table"] tbody tr [data-test="score-flag"]').exists()
    ).toBe(false);
    expect(wrapper.find('[data-test="round-total"]').text()).toContain("5.0");
  });

  it("gives each round its own points total", async () => {
    const { wrapper } = await mountPage([
      applicant({
        id: 1,
        rounds: {
          technical: round({
            average: 4,
            ratedCount: 2,
            panelSize: 2,
            questions: [
              {
                questionId: 11,
                question: "One.",
                weight: 2,
                average: 4,
                ratedCount: 2,
                skippedCount: 0,
              },
              {
                questionId: 12,
                question: "Two.",
                weight: 5,
                average: 3,
                ratedCount: 1,
                skippedCount: 1,
              },
            ],
          }),
          "soft-skills": round({
            average: 3,
            ratedCount: 1,
            panelSize: 1,
            questions: [
              {
                questionId: 21,
                question: "Three.",
                weight: 4,
                average: 3,
                ratedCount: 1,
                skippedCount: 0,
              },
            ],
          }),
        },
      }),
    ]);

    await wrapper.find('[data-test="fa-1"] .applicant-card').trigger("click");
    await flushPromises();

    const totals = wrapper.findAll('[data-test="round-total"]').map((el) => el.text());
    expect(totals).toEqual(["Points total: 23.0", "Points total: 12.0"]);
  });

  it("a failed move keeps the applicant in the left column and shows the server's error", async () => {
    const { wrapper } = await mountPage([applicant({ id: 1 })], () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: "1 applicant does not belong to this RAR." }),
    }));

    await wrapper.find('[data-test="fa-1"] .applicant-card').trigger("dragstart");
    await flushPromises();
    await wrapper.find('[data-test="slot-0"]').trigger("drop");
    await confirmMove(wrapper);
    await flushPromises();

    expect(wrapper.text()).toContain("1 applicant does not belong to this RAR.");
    expect(wrapper.find('[data-test="fa-1"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("0 / 2");
  });
});
