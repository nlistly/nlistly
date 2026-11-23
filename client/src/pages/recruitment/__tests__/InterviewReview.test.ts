import { describe, it, expect, vi, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory, type Router } from "vue-router";
import type { InterviewReview, InterviewReviewType, ReviewDecision } from "@nlistly/shared";
import { interviewReviewStages } from "@nlistly/shared";
import InterviewReviewPage from "@/pages/recruitment/InterviewReview.vue";

const SLOT_STUB = { template: "<div><slot /></div>" };
const BTN_STUB = { template: '<button v-bind="$attrs"><slot /></button>' };
type StubMap = Record<string, boolean | { template: string }>;
const STUBS: StubMap = {
  "v-container": SLOT_STUB,
  "v-progress-circular": true,
  "v-card": SLOT_STUB,
  "v-card-text": SLOT_STUB,
  "v-card-title": SLOT_STUB,
  "v-card-actions": SLOT_STUB,
  "v-alert": SLOT_STUB,
  "v-dialog": { template: '<div v-if="$attrs.modelValue"><slot /></div>' },
  "v-btn": BTN_STUB,
  "v-icon": true,
  "v-chip": true,
  "v-textarea": true,
  "v-spacer": true,
  "v-expand-transition": SLOT_STUB,
  "router-link": { template: "<a><slot /></a>" },
};
const TEXTAREA_STUB = {
  template:
    '<textarea v-bind="$attrs" @input="$emit(\'update:modelValue\', $event.target.value)"></textarea>',
};

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

function baseReview(type: InterviewReviewType): InterviewReview {
  const technical = type === "technical";
  return {
    applicantId: 300,
    applicantFirstName: "Bex",
    applicantLastName: "B",
    rarId: 700,
    rarReq: technical ? "REQ-1" : "REQ-2",
    roleName: "Software Engineer",
    workflowStateId: 5,
    workflowStateName: interviewReviewStages[type].interviewLabel,
    interview: {
      id: 500,
      scheduledAt: technical ? "2026-10-01T09:00:00Z" : "2026-10-02T14:00:00Z",
      locationName: "HQ",
      roomName: technical ? "Boardroom" : "Café",
    },
    panelMembers: [
      {
        id: 20,
        employeeId: 20,
        panelMemberId: 900,
        firstName: "Alicia",
        lastName: "A",
        namecode: null,
        submitted: true,
        finalSummary: "Solid, move on.",
      },
      {
        id: 21,
        employeeId: 21,
        panelMemberId: 901,
        firstName: "Marcus",
        lastName: "M",
        namecode: "marcus",
        submitted: true,
        finalSummary: null,
      },
    ],
    questions: [
      {
        questionId: 100,
        question: technical
          ? "Explain a recent bug you fixed."
          : "Tell me about a conflict with a teammate.",
        weight: 2,
        sortOrder: 0,
        answers: [
          { panelMemberId: 900, rating: 4, skipped: false, notes: "Thorough." },
          { panelMemberId: 901, rating: 5, skipped: false, notes: "Clean." },
        ],
      },
      {
        questionId: 101,
        question: "Trade-offs in your last design.",
        weight: 2,
        sortOrder: 1,
        answers: [
          { panelMemberId: 900, rating: 3, skipped: false, notes: "" },
          { panelMemberId: 901, rating: 2, skipped: false, notes: "Thin." },
        ],
      },
    ],
    submittedCount: 2,
    panelSize: 2,
    allSubmitted: true,
    decision: null,
  };
}

function reviewWith(
  type: InterviewReviewType,
  overrides: Partial<InterviewReview> = {}
): InterviewReview {
  return { ...baseReview(type), ...overrides };
}

function makeDecision(decision: ReviewDecision) {
  return {
    decision,
    employeeId: 1,
    decidedByName: "Ann Reviewer",
    decidedAt: "2026-10-05T12:00:00Z",
    note: null,
  };
}

async function mountReview(
  type: InterviewReviewType,
  getReview: () => InterviewReview,
  postDecision?: () => { ok: boolean; status: number; json: () => Promise<unknown> } | null,
  stubs: StubMap = STUBS,
  suffix = ""
) {
  const router: Router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/interview-review/:type/:applicantId", component: InterviewReviewPage },
      { path: "/rar/:rarId", component: { template: "<div/>" } },
      { path: "/interviews", component: { template: "<div/>" } },
    ],
  });
  await router.push(`/interview-review/${type}/300${suffix}`);
  await router.isReady();

  const fetchImpl = vi.fn((url: string, init?: RequestInit) => {
    if (url === `/api/applicants/300/interview-review/${type}` && !init?.method) {
      return jsonResponse(getReview());
    }
    if (
      url === `/api/applicants/300/interview-review/${type}/decision` &&
      init?.method === "POST"
    ) {
      return postDecision
        ? postDecision()
        : jsonResponse({ ...getReview(), decision: { ...makeDecision("proceed") } });
    }
    return jsonResponse(null);
  });
  vi.stubGlobal("fetch", fetchImpl);

  const wrapper = mount(InterviewReviewPage, {
    global: { plugins: [router], stubs },
  });
  await flushPromises();
  return { wrapper, router, fetchImpl };
}

function findButton(wrapper: ReturnType<typeof mount>, label: string) {
  return wrapper.findAll("button, .v-btn, [v-btn]").find((b) => b.text().includes(label));
}

function findConfirmButton(wrapper: ReturnType<typeof mount>, label: string) {
  return wrapper
    .findAll("button, .v-btn, [v-btn]")
    .filter((b) => b.text().trim() === label)
    .at(-1);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("InterviewReview page (one page, both stages)", () => {
  it.each(["technical", "soft-skills"] as const)(
    "%s: force review requires a reason and confirmation, then adopts the audited override without faking submissions",
    async (type) => {
      const pending = baseReview(type);
      pending.allSubmitted = false;
      pending.submittedCount = 0;
      pending.panelMembers.forEach((member) => {
        member.submitted = false;
        member.finalSummary = null;
      });
      pending.questions.forEach((question) => {
        question.answers = [];
      });
      const { wrapper, fetchImpl } = await mountReview(type, () => pending, undefined, {
        ...STUBS,
        "v-textarea": TEXTAREA_STUB,
      });
      const action = wrapper.get('[data-test="force-review"]');
      await action.trigger("click");
      expect(wrapper.text()).toContain("Pending drafts remain private");
      expect(wrapper.text()).toContain("late notes and chat stay open until a review decision");
      expect(wrapper.text()).toContain("2 outstanding: Alicia A, Marcus M");
      const confirm = wrapper.get('[data-test="confirm-force-review"]');
      expect(confirm.attributes("disabled")).toBeDefined();
      await wrapper.get('[data-test="force-review-reason"]').setValue("   ");
      expect(confirm.attributes("disabled")).toBeDefined();
      await wrapper.get('[data-test="force-review-reason"]').setValue("x".repeat(5001));
      expect(confirm.attributes("disabled")).toBeDefined();
      await wrapper.get('[data-test="force-review-reason"]').setValue("  <b>Deadline</b>  ");
      fetchImpl.mockImplementationOnce(() =>
        jsonResponse({
          ...pending,
          reviewOverride: {
            employeeId: 1,
            openedByName: "Ann Reviewer",
            openedAt: "2026-10-05T12:00:00Z",
            reason: "<b>Deadline</b>",
            bypassedPanelMemberIds: [900, 901],
          },
        })
      );
      await confirm.trigger("click");
      await flushPromises();
      const post = fetchImpl.mock.calls.find(([url]) => url.endsWith("/force-review"));
      expect(post?.[0]).toBe(`/api/applicants/300/interview-review/${type}/force-review`);
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ reason: "<b>Deadline</b>" });
      expect(wrapper.text()).toContain("Opened for review by Ann Reviewer");
      expect(wrapper.text()).toContain("<b>Deadline</b>");
      expect(wrapper.find("b").exists()).toBe(false);
      expect(wrapper.text()).toContain("0 of 2 have submitted");
      expect(
        findButton(wrapper, interviewReviewStages[type].proceedLabel)?.attributes("disabled")
      ).toBeUndefined();
      expect(wrapper.find('[data-test="force-review"]').exists()).toBe(false);
    }
  );
  it("force review prevents duplicate requests and keeps the reason/dialog on server failure", async () => {
    const pending = reviewWith("technical", { allSubmitted: false, submittedCount: 1 });
    pending.panelMembers[1]!.submitted = false;
    const { wrapper, fetchImpl } = await mountReview("technical", () => pending, undefined, {
      ...STUBS,
      "v-textarea": TEXTAREA_STUB,
    });
    await wrapper.get('[data-test="force-review"]').trigger("click");
    await wrapper.get('[data-test="force-review-reason"]').setValue("Deadline");
    let resolve!: (value: Response) => void;
    fetchImpl.mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }) as never
    );
    const confirm = wrapper.get('[data-test="confirm-force-review"]');
    await confirm.trigger("click");
    await confirm.trigger("click");
    expect(fetchImpl.mock.calls.filter(([url]) => url.endsWith("/force-review"))).toHaveLength(1);
    expect(confirm.attributes("disabled")).toBeDefined();
    resolve(jsonResponse({ error: "Application is outside your scope." }, false, 403));
    await flushPromises();
    expect(wrapper.text()).toContain("Application is outside your scope.");
    expect(wrapper.get('[data-test="force-review-reason"]').attributes("modelvalue")).toBe(
      "Deadline"
    );
    expect(confirm.attributes("disabled")).toBeUndefined();
    expect(wrapper.text()).not.toContain("Opened for review by");
  });

  it.each(["empty", "complete", "decided", "override", "wrong-stage"])(
    "does not offer force review for %s review",
    async (state) => {
      const review = reviewWith("technical", { allSubmitted: false, submittedCount: 0 });
      if (state === "empty") {
        review.panelSize = 0;
        review.panelMembers = [];
      }
      if (state === "complete") review.allSubmitted = true;
      if (state === "decided") review.decision = makeDecision("proceed");
      if (state === "override")
        review.reviewOverride = {
          employeeId: 1,
          openedByName: "Ann",
          openedAt: "2026-10-05T12:00:00Z",
          reason: "Deadline",
          bypassedPanelMemberIds: [900],
        };
      if (state === "wrong-stage") review.workflowStateName = "Final assessment";
      const { wrapper } = await mountReview("technical", () => review);
      expect(wrapper.find('[data-test="force-review"]').exists()).toBe(false);
      if (state === "empty")
        expect(
          findButton(wrapper, interviewReviewStages.technical.proceedLabel)?.attributes("disabled")
        ).toBeDefined();
    }
  );

  it("keeps panelist headings separate from summaries in a bounded, fixed-header table", async () => {
    const { wrapper } = await mountReview("technical", () => baseReview("technical"));
    const table = wrapper.get(".matrix-table");
    expect(table.attributes("fixed-header")).toBeDefined();
    expect(table.attributes("height")).toContain("vh");
    expect(
      wrapper.findAll("thead th").every((header) => header.attributes("scope") === "col")
    ).toBe(true);
    expect(wrapper.find("thead .member-summary").exists()).toBe(false);
    expect(wrapper.get('[data-test="summary-row"] th').attributes("scope")).toBe("row");
    wrapper.unmount();
  });

  it.each(["technical", "soft-skills"] as const)(
    "%s: full summaries expand independently for a nine-person panel",
    async (type) => {
      const review = baseReview(type);
      const fullSummary =
        "First paragraph.\n\n<strong>Plain text, not markup.</strong>\n" +
        "Detailed evidence and recommendation. ".repeat(40) +
        "End of the full summary.";
      review.panelMembers = Array.from({ length: 9 }, (_, index) => ({
        id: 20 + index,
        employeeId: 20 + index,
        panelMemberId: 900 + index,
        firstName: "Panelist",
        lastName: String(index + 1),
        namecode: null,
        submitted: true,
        finalSummary: index === 1 ? null : index === 2 ? "  " : fullSummary,
      }));
      review.panelSize = 9;
      review.submittedCount = 9;
      const { wrapper } = await mountReview(type, () => review);
      const first = wrapper.get('[data-test="summary-toggle-20"]');
      const ninth = wrapper.get('[data-test="summary-toggle-28"]');
      const summary = wrapper.get("#review-summary-28");

      expect(wrapper.findAll(".matrix-member-col")).toHaveLength(9);
      expect(first.attributes("aria-expanded")).toBe("false");
      expect(ninth.attributes("aria-expanded")).toBe("false");
      expect(ninth.attributes("aria-controls")).toBe(summary.attributes("id"));
      expect(ninth.attributes("aria-label")).toContain("Panelist 9");
      expect(summary.classes()).not.toContain("member-summary-expanded");
      expect(summary.text()).toBe(fullSummary);
      expect(summary.find("strong").exists()).toBe(false);
      expect(wrapper.find('[data-test="summary-toggle-21"]').exists()).toBe(false);
      expect(wrapper.find('[data-test="summary-toggle-22"]').exists()).toBe(false);

      await ninth.trigger("click");
      expect(ninth.attributes("aria-expanded")).toBe("true");
      expect(ninth.text()).toContain("Collapse summary");
      expect(summary.classes()).toContain("member-summary-expanded");
      expect(first.attributes("aria-expanded")).toBe("false");
      await first.trigger("click");
      await ninth.trigger("click");
      expect(ninth.attributes("aria-expanded")).toBe("false");
      expect(first.attributes("aria-expanded")).toBe("true");
      expect(summary.classes()).not.toContain("member-summary-expanded");
      wrapper.unmount();
    }
  );

  it.each(["technical", "soft-skills"] as const)(
    "returns personal %s review to its Home queue, keeping the RAR link contextual",
    async (type) => {
      const { wrapper } = await mountReview(
        type,
        () => baseReview(type),
        undefined,
        STUBS,
        "?context=mine#review-results"
      );
      expect(wrapper.get(".back-to-applicants").attributes("to")).toBe(
        "/?context=mine#review-results"
      );
      expect(wrapper.get(".rar-link").attributes("to")).toBe(
        "/rar/700?context=mine#review-results"
      );
    }
  );
  it.each(["technical", "soft-skills"] as InterviewReviewType[])(
    "%s: sparse and unordered answers stay with their explicit panel member",
    async (type) => {
      const review = baseReview(type);
      review.panelMembers.push({
        id: 22,
        employeeId: 22,
        panelMemberId: 902,
        firstName: "Zoe",
        lastName: "Z",
        namecode: null,
        submitted: true,
        finalSummary: null,
      });
      review.panelSize = review.panelMembers.length;
      review.submittedCount = review.panelMembers.filter((member) => member.submitted).length;
      review.questions[0]!.answers = [
        { panelMemberId: 901, rating: 5, skipped: false, notes: "Marcus only." },
      ];
      review.questions[1]!.answers = [
        { panelMemberId: 902, rating: 0, skipped: false, notes: "Zoe only." },
        { panelMemberId: 900, rating: null, skipped: true, notes: "Alicia skipped." },
      ];
      const { wrapper } = await mountReview(type, () => review);
      expect(wrapper.find('[data-test="cell-empty-0-20"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="cell-0-21"]').text()).toContain("5/5");
      await wrapper.find('[data-test="cell-0-21"]').trigger("click");
      expect(wrapper.find('[data-test="note-0-21"]').text()).toBe("Marcus only.");
      expect(wrapper.find('[data-test="cell-empty-1-21"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="cell-1-20"]').text()).toContain("Skipped");
      expect(wrapper.find('[data-test="cell-1-22"]').text()).toContain("0/5");
      await wrapper.find('[data-test="cell-1-22"]').trigger("click");
      expect(wrapper.find('[data-test="note-1-22"]').text()).toBe("Zoe only.");
    }
  );

  it.each(["technical", "soft-skills"] as InterviewReviewType[])(
    "%s: the RAR field is a button to that RAR's page",
    async (type) => {
      const { wrapper } = await mountReview(type, () => reviewWith(type));

      const rarReq = reviewWith(type).rarReq ?? "";
      const rarButton = wrapper.findAll("button").find((b) => b.text().includes(rarReq));
      expect(rarButton).toBeTruthy();
      expect(rarButton!.attributes("to")).toBe("/rar/700");
    }
  );

  it.each(["technical", "soft-skills"] as InterviewReviewType[])(
    "%s: uses the stage's proceed wording and endpoint",
    async (type) => {
      const stage = interviewReviewStages[type];
      const { wrapper, fetchImpl } = await mountReview(type, () => reviewWith(type));

      expect(wrapper.text()).toContain(stage.proceedLabel);
      expect(wrapper.text()).toContain("Do not proceed");
      expect(fetchImpl.mock.calls.map(([url]) => url)).toContain(
        `/api/applicants/300/interview-review/${type}`
      );
      expect(wrapper.text()).not.toContain("Enabled once all");
      expect(wrapper.text()).toContain("Manager decision");
    }
  );

  it("renders the question-by-panel-member rating matrix: each question row carries one cell per member showing that member's rating", async () => {
    const { wrapper } = await mountReview("technical", () => reviewWith("technical"));

    expect(wrapper.text()).toContain("Panel comparison");

    expect(wrapper.text()).toContain("Alicia A");
    expect(wrapper.text()).toContain("Marcus M");

    expect(wrapper.text()).toContain("Explain a recent bug you fixed.");
    expect(wrapper.text()).toContain("Trade-offs in your last design.");

    const cell = (rowIdx: number, employeeId: number) =>
      wrapper.find(`[data-test="cell-${rowIdx}-${employeeId}"]`);
    expect(cell(0, 20).exists()).toBe(true);
    expect(cell(0, 21).exists()).toBe(true);
    expect(cell(1, 20).exists()).toBe(true);
    expect(cell(1, 21).exists()).toBe(true);
    expect(cell(0, 20).text()).toContain("4/5");
    expect(cell(0, 21).text()).toContain("5/5");
    expect(cell(1, 20).text()).toContain("3/5");
    expect(cell(1, 21).text()).toContain("2/5");
  });

  it("renders the same matrix for the soft-skills stage (its own questions)", async () => {
    const { wrapper } = await mountReview("soft-skills", () => reviewWith("soft-skills"));
    expect(wrapper.text()).toContain("Panel comparison");
    expect(wrapper.text()).toContain("Tell me about a conflict with a teammate.");
    const cell = (rowIdx: number, employeeId: number) =>
      wrapper.find(`[data-test="cell-${rowIdx}-${employeeId}"]`);
    expect(cell(0, 20).text()).toContain("4/5");
    expect(cell(0, 21).text()).toContain("5/5");
  });

  it("clicking a rated cell reveals that member's note; a noteless cell reveals nothing, and clicking again closes the note", async () => {
    const { wrapper } = await mountReview("technical", () => reviewWith("technical"));

    const cell = (rowIdx: number, employeeId: number) =>
      wrapper.find(`[data-test="cell-${rowIdx}-${employeeId}"]`);
    const note = (rowIdx: number, employeeId: number) =>
      wrapper.find(`[data-test="note-${rowIdx}-${employeeId}"]`);

    expect(note(0, 20).exists()).toBe(false);

    await cell(0, 20).trigger("click");
    expect(note(0, 20).exists()).toBe(true);
    expect(note(0, 20).text()).toContain("Thorough.");
    expect(note(0, 21).exists()).toBe(false);

    await cell(0, 20).trigger("click");
    expect(note(0, 20).exists()).toBe(false);

    await cell(1, 20).trigger("click");
    expect(note(1, 20).exists()).toBe(false);
    await cell(1, 21).trigger("click");
    expect(note(1, 21).exists()).toBe(true);
    expect(note(1, 21).text()).toContain("Thin.");
  });

  it("no decision + a panel member has NOT submitted → both decision buttons are disabled", async () => {
    const { wrapper } = await mountReview("technical", () =>
      reviewWith("technical", {
        panelMembers: [
          {
            id: 20,
            employeeId: 20,
            panelMemberId: 900,
            firstName: "Alicia",
            lastName: "A",
            namecode: null,
            submitted: true,
            finalSummary: "Solid, move on.",
          },
          {
            id: 21,
            employeeId: 21,
            panelMemberId: 901,
            firstName: "Marcus",
            lastName: "M",
            namecode: "marcus",
            submitted: false,
            finalSummary: null,
          },
        ],
        submittedCount: 1,
        allSubmitted: false,
      })
    );
    const proceed = findButton(wrapper, interviewReviewStages.technical.proceedLabel);
    const notProceed = findButton(wrapper, "Do not proceed");
    expect(proceed?.attributes("disabled")).toBeDefined();
    expect(notProceed?.attributes("disabled")).toBeDefined();
    expect(wrapper.text()).toContain("Enabled once all 2 panel members have submitted");
  });

  it.each(["technical", "soft-skills"] as const)(
    "%s: a decided forced review does not keep asking for outstanding submissions",
    async (type) => {
      const data = reviewWith(type, {
        allSubmitted: false,
        submittedCount: 0,
        decision: makeDecision("proceed"),
        reviewOverride: {
          employeeId: 1,
          openedByName: "Ann Reviewer",
          openedAt: "2026-11-16T00:00:00Z",
          reason: "Panel unavailable.",
          bypassedPanelMemberIds: [900, 901],
        },
        panelMembers: baseReview(type).panelMembers.map((member) => ({
          ...member,
          submitted: false,
          finalSummary: null,
        })),
        questions: baseReview(type).questions.map((question) => ({ ...question, answers: [] })),
      });
      const { wrapper } = await mountReview(type, () => data);
      expect(wrapper.text()).toContain("Review closed: 0 of 2 panel members submitted.");
      expect(wrapper.text()).toContain("Unsubmitted drafts remain private.");
      expect(wrapper.text()).not.toContain("Waiting on the panel");
      expect(wrapper.text()).not.toContain("Review is open despite outstanding submissions");
      expect(wrapper.find('[data-test="force-review"]').exists()).toBe(false);
    }
  );

  it("a decision already exists → the decision UI is hidden and a terminal-state banner is shown", async () => {
    const { wrapper } = await mountReview("technical", () =>
      reviewWith("technical", { decision: makeDecision("not_proceed") })
    );
    expect(wrapper.text()).not.toContain("Manager decision");
    expect(wrapper.text()).toContain("Do not proceed");
    expect(wrapper.text()).toContain("Decided by Ann Reviewer");
  });

  it.each(["technical", "soft-skills"] as InterviewReviewType[])(
    "%s: a terminal proceed banner names that stage's proceed target",
    async (type) => {
      const { wrapper } = await mountReview(type, () =>
        reviewWith(type, {
          decision: makeDecision("proceed"),
          workflowStateName: interviewReviewStages[type].proceedTarget,
        })
      );
      expect(wrapper.text()).toContain(interviewReviewStages[type].proceedLabel);
      expect(wrapper.text()).toContain("Decided by Ann Reviewer");
      expect(wrapper.text()).not.toContain("Manager decision");
    }
  );

  it.each(["technical", "soft-skills"] as InterviewReviewType[])(
    "%s: clicking Proceed with a note POSTs to that stage with the typed note and adopts the echoed decision",
    async (type) => {
      const stage = interviewReviewStages[type];
      const returned = reviewWith(type, {
        decision: makeDecision("proceed"),
        workflowStateName: stage.proceedTarget,
      });
      const { wrapper, fetchImpl, router } = await mountReview(
        type,
        () => reviewWith(type),
        () => jsonResponse(returned),
        { ...STUBS, "v-textarea": TEXTAREA_STUB }
      );

      const textarea = wrapper.find("textarea");
      expect(textarea.exists()).toBe(true);
      textarea.element.value = "Both panelists recommend proceeding.";
      textarea.element.dispatchEvent(new Event("input", { bubbles: true }));
      await flushPromises();

      findButton(wrapper, stage.proceedLabel)?.trigger("click");
      await flushPromises();
      findConfirmButton(wrapper, "Proceed")?.trigger("click");
      await flushPromises();

      const decisionCall = fetchImpl.mock.calls.find(
        ([url, init]) =>
          url === `/api/applicants/300/interview-review/${type}/decision` && init?.method === "POST"
      );
      expect(decisionCall).toBeDefined();
      const body = JSON.parse(String(decisionCall?.[1]?.body));
      expect(body.decision).toBe("proceed");
      expect(body.note).toBe("Both panelists recommend proceeding.");
      expect(wrapper.text()).toContain("Decided by Ann Reviewer");
      expect(wrapper.text()).toContain(stage.proceedTarget);
      expect(wrapper.text()).not.toContain("Manager decision");
      expect(router.currentRoute.value.path).toBe("/interviews");
    }
  );

  it("Do-not-proceed: confirm sends decision not_proceed with a null note and adopts the rejection", async () => {
    const { wrapper, fetchImpl, router } = await mountReview(
      "soft-skills",
      () => reviewWith("soft-skills"),
      () =>
        jsonResponse(
          reviewWith("soft-skills", {
            decision: makeDecision("not_proceed"),
            workflowStateName: "Rejected - Technical interview",
          })
        )
    );

    findButton(wrapper, "Do not proceed")?.trigger("click");
    await flushPromises();
    findConfirmButton(wrapper, "Do not proceed")?.trigger("click");
    await flushPromises();

    const decisionCall = fetchImpl.mock.calls.find(
      ([url, init]) =>
        url === "/api/applicants/300/interview-review/soft-skills/decision" &&
        init?.method === "POST"
    );
    expect(decisionCall).toBeDefined();
    const body = JSON.parse(String(decisionCall?.[1]?.body));
    expect(body.decision).toBe("not_proceed");
    expect(body.note).toBeNull();
    expect(wrapper.text()).toContain("Decided by Ann Reviewer");
    expect(wrapper.text()).toContain("Rejected");
    expect(wrapper.text()).not.toContain("Manager decision");
    expect(router.currentRoute.value.path).toBe("/interviews");
  });

  it("empty note → POST body sends note: null (never an empty string)", async () => {
    const { wrapper, fetchImpl } = await mountReview(
      "technical",
      () => reviewWith("technical"),
      () => jsonResponse(reviewWith("technical", { decision: makeDecision("proceed") }))
    );

    findButton(wrapper, interviewReviewStages.technical.proceedLabel)?.trigger("click");
    await flushPromises();
    findConfirmButton(wrapper, "Proceed")?.trigger("click");
    await flushPromises();

    const decisionCall = fetchImpl.mock.calls.find(
      ([url, init]) =>
        url === "/api/applicants/300/interview-review/technical/decision" && init?.method === "POST"
    );
    const body = JSON.parse(String(decisionCall?.[1]?.body));
    expect(body.note).toBeNull();
  });

  it("a non-200 decision POST shows the server's error verbatim and does not adopt a decision", async () => {
    const { wrapper, fetchImpl, router } = await mountReview(
      "technical",
      () => reviewWith("technical"),
      () => jsonResponse({ error: "A decision was already recorded." }, false, 409)
    );

    findButton(wrapper, interviewReviewStages.technical.proceedLabel)?.trigger("click");
    await flushPromises();
    findConfirmButton(wrapper, "Proceed")?.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("A decision was already recorded.");
    expect(wrapper.text()).not.toContain("Decided by");
    expect(router.currentRoute.value.path).toBe("/interview-review/technical/300");
    const decisionCalls = fetchImpl.mock.calls.filter(
      ([url, init]) =>
        url === "/api/applicants/300/interview-review/technical/decision" && init?.method === "POST"
    );
    expect(decisionCalls).toHaveLength(1);
  });

  it.each(["technical", "soft-skills"] as InterviewReviewType[])(
    "%s: GET 404 → shows the server's error instead of a blank page",
    async (type) => {
      const router: Router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: "/interview-review/:type/:applicantId", component: InterviewReviewPage },
          { path: "/rar/:rarId", component: { template: "<div/>" } },
        ],
      });
      await router.push(`/interview-review/${type}/300`);
      await router.isReady();
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string, init?: RequestInit) =>
          url === `/api/applicants/300/interview-review/${type}` && !init?.method
            ? jsonResponse({ error: "Interview not found." }, false, 404)
            : jsonResponse(null)
        )
      );
      const wrapper = mount(InterviewReviewPage, {
        global: { plugins: [router], stubs: STUBS },
      });
      await flushPromises();
      expect(wrapper.text()).toContain("Interview not found.");
      expect(wrapper.text()).not.toContain("Panel comparison");
    }
  );

  it("an unrecognised review type shows a load error and never fetches", async () => {
    const router: Router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/interview-review/:type/:applicantId", component: InterviewReviewPage },
        { path: "/rar/:rarId", component: { template: "<div/>" } },
      ],
    });
    await router.push("/interview-review/behavioural/300");
    await router.isReady();
    const fetchImpl = vi.fn(() => jsonResponse(null));
    vi.stubGlobal("fetch", fetchImpl);

    const wrapper = mount(InterviewReviewPage, {
      global: { plugins: [router], stubs: STUBS },
    });
    await flushPromises();

    expect(wrapper.text()).toContain("Unknown interview review type.");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
