import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import type { AssessmentAnswer, CapabilityReviewDetail } from "@nlistly/shared";
import ReviewDetail from "@/pages/capability/ReviewDetail.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { context, copy, detail, mountPage, press, response, session, writes } from "./helpers";
vi.mock("@/components/recruitment/ReportChart.vue", async () => ({
  default: (await import("./helpers")).assessmentChartStub,
}));
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const routes = [
  { path: "/capability/me", component: { template: "<p>My capability dashboard</p>" } },
  { path: "/capability/team", component: { template: "<p>Team capability dashboard</p>" } },
  {
    path: "/capability/discipline",
    component: { template: "<p>Discipline capability dashboard</p>" },
  },
  { path: "/capability/reviews/:id", component: ReviewDetail },
  { path: "/elsewhere", component: { template: "<p>Elsewhere</p>" } },
];
const open = (fetch?: (url: string, init?: RequestInit) => Response | Promise<Response>) =>
  mountPage(ReviewDetail, { path: "/capability/reviews/50", routes, fetch });
function submittedReview(): CapabilityReviewDetail {
  return {
    ...copy(detail),
    state: "reviewer_submitted",
    nextActor: "approver",
    reviewerAssessment: {
      id: 9,
      reviewId: 50,
      phase: "reviewer",
      authorEmployeeId: 2,
      submittedAt: "2026-11-08",
      supersededAt: null,
      version: 98,
      answers: [{ criterionId: 30, rank: 1, narrative: "Observed with guidance", links: [] }],
    },
  };
}
function leadDraftReview(): CapabilityReviewDetail {
  const server = submittedReview();
  server.approverAssessment = {
    ...server.reviewerAssessment!,
    id: 10,
    phase: "approver",
    authorEmployeeId: 3,
    submittedAt: null,
  };
  return server;
}
async function answer(wrapper: Awaited<ReturnType<typeof open>>["wrapper"]) {
  await wrapper.get('[aria-label="Self proficiency for DELIVERY: Delivery"]').setValue("1");
  await wrapper
    .get('[aria-label="Self narrative for DELIVERY: Delivery"]')
    .setValue("My unsaved evidence");
}
describe("Review detail", () => {
  it("cycles incomplete criteria using validation and preserves unsaved answers without writes", async () => {
    const server = copy(detail);
    const criterion = server.framework.snapshot.criteria[0]!;
    server.framework.snapshot.criteria.push(
      { ...criterion, criterionId: 31, code: "DESIGN", name: "Design" },
      { ...criterion, criterionId: 32, code: "TEST", name: "Testing" },
      { ...criterion, criterionId: 33, code: "SAFETY", name: "Safety" }
    );
    server.selfAssessment = {
      ...submittedReview().reviewerAssessment!,
      phase: "self",
      authorEmployeeId: 1,
      submittedAt: null,
      answers: [
        {
          criterionId: 33,
          rank: 2,
          narrative: "Safety evidence",
          links: ["https://example.test", "javascript:invalid"],
        },
        { criterionId: 30, rank: 1, narrative: "Delivery evidence", links: [] },
        { criterionId: 32, rank: 1, narrative: "   ", links: [] },
        { criterionId: 31, rank: null, narrative: "Design evidence", links: [] },
      ],
    };
    const { wrapper, fetchMock } = await open((url) =>
      response(url.endsWith("/actions") ? [] : server)
    );
    document.body.append(wrapper.element);
    const design = wrapper.get('[aria-label="Self proficiency for DESIGN: Design"]');
    // Vuetify renders a noninteractive backing input before the slider thumb.
    const backingInput = document.createElement("input");
    backingInput.tabIndex = -1;
    backingInput.style.display = "none";
    design.element.before(backingInput);
    const narrative = wrapper.get('[aria-label="Self narrative for TEST: Testing"]');
    const reference = wrapper.get('[aria-label="Self reference link 2 for SAFETY: Safety"]');
    vi.spyOn(
      wrapper.get('[data-test="assessment-progress"]').element,
      "getBoundingClientRect"
    ).mockReturnValue({ height: 160 } as DOMRect);
    const scroll = vi.fn();
    Object.defineProperty(design.element, "scrollIntoView", { value: scroll, configurable: true });
    await wrapper
      .get('[aria-label="Self narrative for DELIVERY: Delivery"]')
      .setValue("Keep unsaved delivery evidence");
    expect(wrapper.get('[data-test="assessment-progress"]').text()).toContain(
      "1 of 4 criteria ready"
    );
    await press(wrapper, "Next incomplete criterion");
    expect(document.activeElement).toBe(design.element);
    expect((design.element as HTMLElement).style.scrollMarginTop).toBe("176px");
    expect(scroll).toHaveBeenCalledWith({ block: "start", inline: "nearest", behavior: "instant" });
    await press(wrapper, "Next incomplete criterion");
    expect(document.activeElement).toBe(narrative.element);
    await press(wrapper, "Next incomplete criterion");
    expect(document.activeElement).toBe(reference.element);
    await press(wrapper, "Next incomplete criterion");
    expect(document.activeElement).toBe(design.element);
    await design.setValue("1");
    await press(wrapper, "Next incomplete criterion");
    expect(document.activeElement).toBe(narrative.element);
    await narrative.setValue("Unsaved testing evidence");
    await press(wrapper, "Next incomplete criterion");
    expect(document.activeElement).toBe(reference.element);
    await reference.setValue("https://example.test/safety");
    expect(wrapper.get('[data-test="assessment-progress"]').text()).toContain(
      "4 of 4 criteria ready"
    );
    expect(
      wrapper
        .findAll("button")
        .find((button) => button.text() === "Next incomplete criterion")
        ?.attributes()
    ).toHaveProperty("disabled");
    expect(
      wrapper.get('[aria-label="Self narrative for DELIVERY: Delivery"]').element
    ).toHaveProperty("value", "Keep unsaved delivery evidence");
    expect(wrapper.text()).toContain("Unsaved changes");
    expect(writes(fetchMock)).toEqual([]);
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it.each(["reviewer", "approver"] as const)(
    "focuses only the editable %s assessment and guards stale context",
    async (phase) => {
      const server = submittedReview();
      if (phase === "reviewer") {
        server.state = "self_submitted";
        server.selfAssessment = {
          ...server.reviewerAssessment!,
          phase: "self",
          authorEmployeeId: 1,
        };
        server.reviewerAssessment = null;
      }
      const { wrapper, capability, fetchMock } = await mountPage(ReviewDetail, {
        path: "/capability/reviews/50",
        routes,
        actor: {
          ...context,
          employeeId: phase === "reviewer" ? 2 : 3,
          disciplineIds: phase === "approver" ? [5] : [],
        },
        fetch: (url) => response(url.endsWith("/actions") ? [] : server),
      });
      document.body.append(wrapper.element);
      const input = wrapper.get(
        `[aria-label="${phase === "reviewer" ? "Reviewer" : "Lead"} proficiency for DELIVERY: Delivery"]`
      );
      await press(wrapper, "Next incomplete criterion");
      expect(document.activeElement).toBe(input.element);
      capability.error.value = "Context unavailable";
      await flushPromises();
      const button = wrapper
        .findAll("button")
        .find((button) => button.text() === "Next incomplete criterion")!;
      expect(button.attributes()).toHaveProperty("disabled");
      expect(writes(fetchMock)).toEqual([]);
      wrapper.unmount();
    }
  );

  it("collapses the employee self-assessment by default while the reviewer completes their own ratings", async () => {
    const server = {
      ...copy(detail),
      state: "self_submitted" as const,
      selfAssessment: {
        ...submittedReview().reviewerAssessment!,
        phase: "self" as const,
        authorEmployeeId: 1,
      },
      reviewerAssessment: null,
    };
    const { wrapper, capability } = await open((url) =>
      response(url.endsWith("/actions") ? [] : server)
    );
    capability.context.value = { ...context, employeeId: 2 };
    await flushPromises();
    const disclosure = wrapper.get('[data-test="employee-self-assessment"]');
    expect(disclosure.element.tagName).toBe("DETAILS");
    expect(disclosure.attributes("open")).toBeUndefined();
    expect(disclosure.get("summary").text()).toBe("Employee self-assessment");
    expect(
      wrapper
        .get('[aria-label="Reviewer proficiency for DELIVERY: Delivery"]')
        .attributes("readonly")
    ).toBeUndefined();
    expect(
      disclosure
        .get('[aria-label="Self proficiency for DELIVERY: Delivery"]')
        .attributes("readonly")
    ).toBeDefined();
    wrapper.unmount();
  });
  it.each([1, 3])(
    "keeps submitted assessments expanded for the subject or decision-maker (%s)",
    async (employeeId) => {
      const server = submittedReview();
      const { wrapper, capability } = await open((url) =>
        response(url.endsWith("/actions") ? [] : server)
      );
      capability.context.value = { ...context, employeeId };
      await flushPromises();
      expect(wrapper.find('[data-test="employee-self-assessment"]').exists()).toBe(false);
      expect(wrapper.text()).toContain("Reviewer assessment");
      wrapper.unmount();
    }
  );
  it("initialises an authorised saved draft when capability identity resolves after the review without overwriting later edits", async () => {
    const server: CapabilityReviewDetail = {
      ...copy(detail),
      state: "self_submitted",
      selfAssessment: null,
      reviewerAssessment: { ...submittedReview().reviewerAssessment!, submittedAt: null },
    };
    const { wrapper, capability } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      actor: { ...context, employeeId: 9999 },
      fetch: (url) => response(url.endsWith("/actions") ? [] : server),
    });
    capability.context.value = { ...context, employeeId: 2 };
    await flushPromises();
    const field = wrapper.get('[aria-label="Reviewer narrative for DELIVERY: Delivery"]');
    expect((field.element as HTMLTextAreaElement).value).toBe("Observed with guidance");
    await field.setValue("Retain my entered work");
    capability.loading.value = true;
    await flushPromises();
    capability.loading.value = false;
    await flushPromises();
    expect((field.element as HTMLTextAreaElement).value).toBe("Retain my entered work");
    wrapper.unmount();
  });
  it.each(["subject", "reviewer", "approver"] as const)(
    "uses authoritative capability identity rather than a stale auth snapshot for %s",
    async (kind) => {
      const server =
        kind === "approver"
          ? submittedReview()
          : {
              ...copy(detail),
              state: kind === "reviewer" ? ("self_submitted" as const) : ("draft" as const),
            };
      const { wrapper, capability, fetchMock } = await mountPage(ReviewDetail, {
        path: "/capability/reviews/50",
        routes,
        actor: {
          ...context,
          employeeId: kind === "subject" ? 1 : kind === "reviewer" ? 2 : 3,
          disciplineIds: kind === "approver" ? [5] : [],
        },
        fetch: (url) => response(url.endsWith("/actions") ? [] : server),
      });
      session(99, "admin"); // App-wide auth snapshots do not override module context.
      await flushPromises();
      expect(wrapper.text()).toContain(
        kind === "approver" ? "Final decision" : "Private draft - only you can see this assessment"
      );
      expect(wrapper.text()).toContain(
        kind === "subject"
          ? "Withdraw review"
          : kind === "reviewer"
            ? "Propose action"
            : "Approve qualification"
      );
      if (kind !== "approver") {
        capability.error.value = "Context refresh unavailable";
        await flushPromises();
        expect(wrapper.text()).toContain("Private draft - only you can see this assessment");
        const save = wrapper.findAll("button").find((b) => b.text() === "Save draft")!;
        expect((save.element as HTMLButtonElement).disabled).toBe(true);
        await save.trigger("click");
        expect(writes(fetchMock)).toEqual([]);
      }
      expect(fetchMock.mock.calls.some(([url]) => url === "/api/auth/me")).toBe(false);
      wrapper.unmount();
    }
  );
  it.each([
    "unrelated user",
    "security manager",
    "team lead",
    "coordinator",
    "unassigned administrator",
  ])("does not render private content or commands after the API denies %s", async (name) => {
    const { wrapper, fetchMock } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      sessionRole:
        name === "unassigned administrator"
          ? "admin"
          : name === "security manager"
            ? "manager"
            : "user",
      actor: {
        ...context,
        employeeId: 99,
        teamIds: name === "team lead" ? [7] : [],
        mobilityCoordinator: name === "coordinator",
        canManageSettings: name === "unassigned administrator",
      },
      fetch: () => response({ error: "Record not found", code: "not_found" }, 404),
    });
    expect(wrapper.text()).toContain("Record not found");
    expect(wrapper.find('input[type="range"]').exists()).toBe(false);
    expect(wrapper.text()).not.toMatch(
      /Save self|Save reviewer|Approve qualification|Reassign reviewer|Propose action|Observed with guidance/
    );
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
  it("does not duplicate a saved reviewer proposal after a list refresh failure", async () => {
    const server = submittedReview();
    let saved = false;
    let failRead = true;
    const action = {
      id: 70,
      employeeId: 1,
      careerTargetId: null,
      criterionId: 30,
      reviewId: 50,
      proposedByEmployeeId: 2,
      title: "One proposal",
      description: "",
      dueDate: null,
      state: "proposed",
      completedAt: null,
      version: 1,
    };
    const { wrapper, fetchMock } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      actor: { ...context, employeeId: 2 },
      fetch: (url, init) => {
        if (init?.method === "POST") {
          saved = true;
          return response(action, 201);
        }
        if (url.endsWith("/actions"))
          return saved && failRead
            ? response({ error: "Action list unavailable" }, 503)
            : response(saved ? [action] : []);
        return response(server);
      },
    });
    await press(wrapper, "Propose action");
    await wrapper.get('[aria-label="Proposal criterion"]').setValue("0");
    await wrapper.get('[aria-label="Proposal title"]').setValue("One proposal");
    await press(wrapper, "Send proposal");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Proposal saved");
    failRead = false;
    await press(wrapper, "Retry proposal list");
    expect(writes(fetchMock)).toHaveLength(1);
    expect(wrapper.text()).toContain("One proposal");
    wrapper.unmount();
  });
  it("clears previous review actions while a different review loads in the same component", async () => {
    let finish: ((value: Response) => void) | undefined;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const oldAction = {
      id: 70,
      employeeId: 1,
      careerTargetId: null,
      criterionId: 30,
      reviewId: 50,
      proposedByEmployeeId: 2,
      title: "Previous review action",
      description: "",
      dueDate: null,
      state: "proposed",
      completedAt: null,
      version: 1,
    };
    const { wrapper, router } = await open((url) =>
      url.endsWith("/51/actions")
        ? pending
        : response(
            url.endsWith("/50/actions")
              ? [oldAction]
              : { ...detail, id: url.endsWith("/51") ? 51 : 50 }
          )
    );
    expect(wrapper.text()).toContain("Previous review action");
    await router.push("/capability/reviews/51");
    await flushPromises();
    expect(wrapper.text()).not.toContain("Previous review action");
    finish?.(response([]));
    await flushPromises();
    wrapper.unmount();
  });
  it("disables assessment inputs while the explicit save is in flight", async () => {
    let finish: ((value: Response) => void) | undefined;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const { wrapper } = await open((url, init) =>
      init?.method === "PUT" ? pending : response(url.endsWith("/actions") ? [] : detail)
    );
    await answer(wrapper);
    await press(wrapper, "Save draft");
    expect(wrapper.get("fieldset.assessment-fields").attributes()).toHaveProperty("disabled");
    expect(
      wrapper
        .findAll("button")
        .find((button) => button.text() === "Next incomplete criterion")
        ?.attributes()
    ).toHaveProperty("disabled");
    finish?.(response({ error: "Save unavailable" }, 503));
    await flushPromises();
    expect(wrapper.get("fieldset.assessment-fields").attributes()).not.toHaveProperty("disabled");
    expect(wrapper.get(".assessment-actions [role='alert']").text()).toContain("Save unavailable");
    wrapper.unmount();
  });
  it("guards an entered decision justification after a failed decision", async () => {
    const server = leadDraftReview();
    const { wrapper, router } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      actor: { ...context, employeeId: 3, disciplineIds: [5] },
      fetch: (url, init) =>
        init?.method === "POST"
          ? response({ error: "Review changed", code: "stale_version" }, 409)
          : response(url.endsWith("/actions") ? [] : server),
    });
    await wrapper
      .get('[aria-label="Justification for approval below target"]')
      .setValue("Keep this decision justification");
    await press(wrapper, "Submit final assessment");
    await press(wrapper, "Submit and approve");
    await press(wrapper, "Cancel");
    const navigation = router.push("/capability/reviews/51");
    await flushPromises();
    expect(wrapper.get('[role="dialog"]').text()).toContain("Discard unsaved review changes?");
    await press(wrapper, "Cancel");
    await navigation;
    expect(router.currentRoute.value.path).toBe("/capability/reviews/50");
    expect(
      (
        wrapper.get('[aria-label="Justification for approval below target"]')
          .element as HTMLInputElement
      ).value
    ).toBe("Keep this decision justification");
    wrapper.unmount();
  });
  it("hides submitted-assessment editing and late reassignment", async () => {
    const server = submittedReview();
    const { wrapper } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      actor: { ...context, employeeId: 3, disciplineIds: [5] },
      fetch: (url) => response(url.endsWith("/actions") ? [] : server),
    });
    expect(wrapper.findAll('input[type="radio"]')).toHaveLength(0);
    expect(wrapper.find('[aria-label="Reviewer narrative for DELIVERY: Delivery"]').exists()).toBe(
      false
    );
    expect(wrapper.find('[aria-label="Lead narrative for DELIVERY: Delivery"]').exists()).toBe(
      true
    );
    expect(wrapper.text()).not.toContain("Return for changes");
    expect(wrapper.text()).not.toContain("Reassign reviewer");
    expect(wrapper.text()).toContain("Reviewer assignment is frozen after reviewer submission");
    expect(wrapper.get('[data-test="manager-evidence"]').text()).toContain(
      "Observed with guidance"
    );
    expect(wrapper.get("time").attributes("datetime")).toBe("2026-11-08");
    wrapper.unmount();
  });
  it("lets the assigned ordinary user edit only their reviewer phase", async () => {
    const server = submittedReview();
    server.state = "self_submitted";
    server.reviewerAssessment = null;
    server.selfAssessment = {
      id: 7,
      reviewId: 50,
      phase: "self",
      authorEmployeeId: 1,
      submittedAt: "2026-11-07",
      supersededAt: null,
      version: 7,
      answers: [{ criterionId: 30, rank: 2, narrative: "Self submitted text", links: [] }],
    };
    const { wrapper, fetchMock } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      actor: { ...context, employeeId: 2 },
      fetch: (url, init) =>
        response(
          init?.method === "PUT"
            ? { error: "Keep entered reviewer text" }
            : url.endsWith("/actions")
              ? []
              : server,
          init?.method === "PUT" ? 503 : 200
        ),
    });
    expect(wrapper.text()).toContain("Private draft - only you can see this assessment");
    expect(wrapper.find('[aria-label="Self narrative for DELIVERY: Delivery"]').exists()).toBe(
      false
    );
    await wrapper
      .get('[aria-label="Reviewer narrative for DELIVERY: Delivery"]')
      .setValue("Reviewer draft");
    await press(wrapper, "Save draft");
    expect(writes(fetchMock)[0]?.url).toBe("/api/capability/reviews/50/reviewer");
    expect(writes(fetchMock)[0]?.body.version).toBe(4);
    wrapper.unmount();
  });
  it("reassigns only before reviewer submission with a reason and review version", async () => {
    let server = copy(detail);
    const { wrapper, fetchMock } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      actor: { ...context, employeeId: 3, disciplineIds: [5] },
      fetch: (url, init) => {
        if (url.includes("/eligible-reviewers?q=Dee"))
          return response([{ id: 4, name: "Dee Four" }]);
        if (init?.method === "POST") {
          server = {
            ...server,
            reviewerEmployeeId: 4,
            reviewer: { id: 4, firstName: "Dee", lastName: "Four" },
            version: 5,
          };
          return response(server);
        }
        return response(url.endsWith("/actions") ? [] : server);
      },
    });
    await press(wrapper, "Reassign reviewer");
    await press(wrapper, "Confirm reassignment");
    expect(writes(fetchMock)).toHaveLength(0);
    wrapper.findComponent({ name: "AutocompleteStub" }).vm.$emit("update:search", "Dee");
    await flushPromises();
    expect(fetchMock.mock.calls.some((c) => c[0] === "/api/capability/directory")).toBe(false);
    expect(
      fetchMock.mock.calls.some(
        (c) => c[0] === "/api/capability/reviews/50/eligible-reviewers?q=Dee"
      )
    ).toBe(true);
    expect(wrapper.findComponent({ name: "AutocompleteStub" }).props()).toMatchObject({
      itemTitle: "name",
      itemValue: "id",
      filterKeys: ["title"],
      clearable: true,
    });
    expect(wrapper.findComponent({ name: "AutocompleteStub" }).props("items")).toEqual([
      { id: 4, name: "Dee Four" },
    ]);
    await wrapper.get('[aria-label="New reviewer"]').setValue("0");
    await wrapper
      .get('[aria-label="Reassignment reason"]')
      .setValue("Reporting responsibility changed");
    await press(wrapper, "Confirm reassignment");
    expect(writes(fetchMock)[0]?.body).toEqual({
      reviewerEmployeeId: 4,
      reason: "Reporting responsibility changed",
      version: 4,
    });
    expect(wrapper.get('[data-test="review-people"] p').text()).toMatch(/Reviewer\s*Dee Four/);
    wrapper.unmount();
  });
  it("keeps reassignment reason on search errors and ignores superseded searches and revoked lead context", async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const { wrapper, capability, fetchMock } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      actor: { ...context, employeeId: 3, disciplineIds: [5] },
      fetch: (url) =>
        url.includes("q=Old")
          ? pending
          : response(
              url.includes("q=Error")
                ? { error: "Search failed" }
                : url.includes("eligible-reviewers")
                  ? [{ id: 4, name: "New Candidate" }]
                  : url.endsWith("/actions")
                    ? []
                    : detail,
              url.includes("q=Error") ? 500 : 200
            ),
    });
    await press(wrapper, "Reassign reviewer");
    await wrapper.get('[aria-label="Reassignment reason"]').setValue("Keep routing explanation");
    const picker = wrapper.findComponent({ name: "AutocompleteStub" });
    picker.vm.$emit("update:search", "Error");
    await flushPromises();
    expect(wrapper.text()).toContain("Search failed");
    expect(wrapper.get('[aria-label="Reassignment reason"]').element).toHaveProperty(
      "value",
      "Keep routing explanation"
    );
    picker.vm.$emit("update:search", "Old");
    await flushPromises();
    picker.vm.$emit("update:search", "New");
    await flushPromises();
    expect(picker.props("items")).toEqual([{ id: 4, name: "New Candidate" }]);
    finish(response([{ id: 999, name: "STALE_CANDIDATE" }]));
    await flushPromises();
    expect(picker.props("items")).toEqual([{ id: 4, name: "New Candidate" }]);
    capability.context.value = { ...context, employeeId: 3, disciplineIds: [] };
    await flushPromises();
    expect(picker.props("items")).toEqual([]);
    await press(wrapper, "Confirm reassignment");
    expect(writes(fetchMock)).toEqual([]);
    expect(wrapper.get('[aria-label="Reassignment reason"]').element).toHaveProperty(
      "value",
      "Keep routing explanation"
    );
    wrapper.unmount();
  });
  it("requires an appointment change for a conflicted lead rather than admin reassignment", async () => {
    const server = copy(detail);
    server.routingBlockers = ["participant_conflict"];
    const { wrapper } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      actor: { ...context, employeeId: 3, disciplineIds: [5] },
      fetch: (url) => response(url.endsWith("/actions") ? [] : server),
    });
    expect(wrapper.text()).toContain("Change the discipline-lead appointment");
    expect(wrapper.findAll("button").some((b) => b.text() === "Reassign reviewer")).toBe(false);
    wrapper.unmount();
  });
  it("confirms subject withdrawal and keeps submitted evidence read-only", async () => {
    let server = submittedReview();
    const { wrapper, fetchMock } = await open((url, init) => {
      if (init?.method === "POST") {
        server = { ...server, state: "withdrawn", version: 5 };
        return response(server);
      }
      return response(url.endsWith("/actions") ? [] : server);
    });
    await press(wrapper, "Withdraw review");
    expect(writes(fetchMock)).toHaveLength(0);
    await press(wrapper, "Confirm withdrawal");
    expect(writes(fetchMock)[0]?.body).toEqual({ version: 4 });
    expect(wrapper.text()).toContain("Withdrawn");
    expect(wrapper.text()).toContain("Observed with guidance");
    wrapper.unmount();
  });
  it("proposes criterion-linked actions as reviewer without private targets or owner completion", async () => {
    const server = submittedReview();
    const actions: import("@nlistly/shared").CapabilityDevelopmentAction[] = [];
    const { wrapper, fetchMock } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      actor: { ...context, employeeId: 2 },
      fetch: (url, init) => {
        if (init?.method === "POST") {
          actions.push({
            id: 70,
            employeeId: 1,
            careerTargetId: null,
            criterionId: 30,
            reviewId: 50,
            proposedByEmployeeId: 2,
            title: "Practice delivery",
            description: "Paired work",
            dueDate: null,
            state: "proposed",
            completedAt: null,
            version: 1,
          });
          return response(actions[0], 201);
        }
        return response(url.endsWith("/actions") ? actions : server);
      },
    });
    await press(wrapper, "Propose action");
    await wrapper.get('[aria-label="Proposal criterion"]').setValue("0");
    await wrapper.get('[aria-label="Proposal title"]').setValue("Practice delivery");
    await wrapper.get('[aria-label="Proposal description"]').setValue("Paired work");
    await press(wrapper, "Send proposal");
    expect(writes(fetchMock)[0]).toEqual({
      url: "/api/capability/actions",
      method: "POST",
      body: {
        careerTargetId: null,
        criterionId: 30,
        reviewId: 50,
        title: "Practice delivery",
        description: "Paired work",
        dueDate: null,
      },
    });
    expect(wrapper.text()).toContain("Practice delivery");
    expect(wrapper.text()).not.toContain("Complete action");
    expect(fetchMock.mock.calls.some((c) => c[0] === "/api/capability/me")).toBe(false);
    wrapper.unmount();
  });
  it("requires a reason for below-target approval", async () => {
    let server = leadDraftReview();
    const { wrapper, fetchMock, router } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      actor: { ...context, employeeId: 3, disciplineIds: [5] },
      fetch: (url, init) => {
        if (init?.method === "POST") {
          server = {
            ...server,
            state: "approved",
            version: 5,
            award: {
              id: 100,
              employeeId: 1,
              competencyId: 10,
              reviewId: 50,
              awardedAt: "2026-11-09",
              awardedByEmployeeId: 3,
              revokedAt: null,
              version: 1,
              primary: true,
            },
            primaryCompetencyId: 10,
          };
          return response(server);
        }
        return response(url.endsWith("/actions") ? [] : server);
      },
    });
    expect(wrapper.text()).toContain("Your final assessment is below target");
    expect(wrapper.text()).toContain("Delivery");
    await press(wrapper, "Submit final assessment");
    expect(writes(fetchMock)).toHaveLength(0);
    expect(wrapper.text()).toContain("Justification for approval below target");
    await wrapper
      .get('[aria-label="Justification for approval below target"]')
      .setValue("Evidence supports recognition despite this gap");
    await press(wrapper, "Submit final assessment");
    await press(wrapper, "Submit and approve");
    expect(writes(fetchMock)[0]?.body).toEqual({
      decision: "approve",
      reason: "Evidence supports recognition despite this gap",
      makePrimary: true,
      version: 4,
    });
    expect(router.currentRoute.value.path).toBe("/capability/discipline");
    expect(server.reviewerAssessment?.answers[0]?.rank).toBe(1);
    wrapper.unmount();
  });
  it("explicitly retains or selects primary for a subsequent award", async () => {
    const server = leadDraftReview();
    server.primaryCompetencyId = 11;
    server.activeAwards = [
      {
        id: 99,
        employeeId: 1,
        competencyId: 11,
        reviewId: 49,
        awardedAt: "2026-10-01",
        awardedByEmployeeId: 3,
        revokedAt: null,
        version: 1,
        primary: true,
      },
    ];
    const { wrapper, fetchMock } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      actor: { ...context, employeeId: 3, disciplineIds: [5] },
      fetch: (url, init) =>
        response(
          init?.method === "POST"
            ? { error: "Decision unavailable" }
            : url.endsWith("/actions")
              ? []
              : server,
          init?.method === "POST" ? 503 : 200
        ),
    });
    const reason = wrapper.get('[aria-label="Justification for approval below target"]');
    await reason.setValue("Keep the actual rating");
    await press(wrapper, "Submit final assessment");
    await press(wrapper, "Submit and approve");
    expect(writes(fetchMock)[0]?.body.makePrimary).toBe(false);
    expect((reason.element as HTMLInputElement).value).toBe("Keep the actual rating");
    expect(wrapper.text()).toContain("Decision unavailable");
    await press(wrapper, "Cancel");
    await wrapper.get('[aria-label="Make this qualification primary"]').setValue(true);
    await press(wrapper, "Submit final assessment");
    await press(wrapper, "Submit and approve");
    expect(writes(fetchMock)[1]?.body.makePrimary).toBe(true);
    wrapper.unmount();
  });
  it("does not offer a decision without the current appointment, binding, complete ratings and conflict-free routing", async () => {
    for (const scenario of ["unappointed", "unbound", "incomplete", "blocked"] as const) {
      const server = leadDraftReview();
      if (scenario === "unbound") server.approverEmployeeId = 4;
      if (scenario === "incomplete") server.reviewerAssessment!.answers[0]!.rank = null;
      if (scenario === "blocked") server.routingBlockers = ["participant_conflict"];
      const { wrapper } = await mountPage(ReviewDetail, {
        path: "/capability/reviews/50",
        routes,
        actor: { ...context, employeeId: 3, disciplineIds: scenario === "unappointed" ? [] : [5] },
        fetch: (url) => response(url.endsWith("/actions") ? [] : server),
      });
      expect(
        wrapper
          .findAll("button")
          .some(
            (b) =>
              b.text() === "Submit final assessment" && !(b.element as HTMLButtonElement).disabled
          )
      ).toBe(false);
      wrapper.unmount();
    }
  });
  it("requires a bounded rejection reason and sends no approval-only fields", async () => {
    const server = leadDraftReview();
    const { wrapper, fetchMock } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      actor: { ...context, employeeId: 3, disciplineIds: [5] },
      fetch: (url, init) =>
        response(
          init?.method === "POST"
            ? { ...server, state: "rejected", version: 5 }
            : url.endsWith("/actions")
              ? []
              : server
        ),
    });
    await wrapper.get('[aria-label="Final outcome"]').setValue("1");
    await press(wrapper, "Submit final assessment");
    expect(writes(fetchMock)).toHaveLength(0);
    await wrapper.get('[aria-label="Rejection reason"]').setValue("More evidence needed");
    await press(wrapper, "Submit final assessment");
    await press(wrapper, "Submit and reject");
    expect(writes(fetchMock)[0]?.body).toEqual({
      decision: "reject",
      reason: "More evidence needed",
      version: 4,
    });
    wrapper.unmount();
  });
  it("preserves an unsaved assessment after a failed save", async () => {
    const { wrapper, fetchMock } = await open((url, init) =>
      response(
        init?.method === "PUT"
          ? { error: "Save unavailable" }
          : url.endsWith("/actions")
            ? []
            : detail,
        init?.method === "PUT" ? 503 : 200
      )
    );
    await answer(wrapper);
    await press(wrapper, "Save draft");
    expect(wrapper.text()).toContain("Save unavailable");
    expect(
      (
        wrapper.get('[aria-label="Self narrative for DELIVERY: Delivery"]')
          .element as HTMLInputElement
      ).value
    ).toBe("My unsaved evidence");
    expect(wrapper.text()).toContain("Unsaved changes");
    expect(writes(fetchMock)[0]?.body).toEqual({
      version: 4,
      answers: [{ criterionId: 30, rank: 1, narrative: "My unsaved evidence", links: [] }],
    });
    wrapper.unmount();
  });
  it("compares a stale server review without overwriting the local answers or retrying", async () => {
    let server = leadDraftReview();
    const { wrapper, fetchMock } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      actor: { ...context, employeeId: 3, disciplineIds: [5] },
      fetch: (url, init) => {
        if (init?.method === "PUT") {
          server = { ...server, version: 7 };
          return response({ code: "stale_version", error: "Review changed" }, 409);
        }
        return response(url.endsWith("/actions") ? [] : server);
      },
    });
    await wrapper
      .get('[aria-label="Lead narrative for DELIVERY: Delivery"]')
      .setValue("My unsaved evidence");
    await press(wrapper, "Save draft");
    expect(wrapper.text()).toContain("Server version 7");
    expect(wrapper.text()).toContain("Local version 4");
    expect(
      (
        wrapper.get('[aria-label="Lead narrative for DELIVERY: Delivery"]')
          .element as HTMLInputElement
      ).value
    ).toBe("My unsaved evidence");
    expect(writes(fetchMock)).toHaveLength(1);
    wrapper.unmount();
  });
  it("guards unsaved leave and same-component review changes and cleans up beforeunload", async () => {
    const remove = vi.spyOn(window, "removeEventListener");
    const { wrapper, router } = await open();
    await answer(wrapper);
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    for (const destination of ["/elsewhere", "/capability/reviews/51"]) {
      const navigation = router.push(destination);
      await flushPromises();
      expect(wrapper.get('[role="dialog"]').text()).toContain("Discard unsaved review changes?");
      await press(wrapper, "Cancel");
      await navigation;
      expect(router.currentRoute.value.path).toBe("/capability/reviews/50");
    }
    wrapper.unmount();
    expect(remove.mock.calls.some((c) => c[0] === "beforeunload")).toBe(true);
  });
  it.each([
    ["self", "success"],
    ["reviewer", "success"],
    ["self", "submit failure"],
    ["reviewer", "submit failure"],
    ["self", "readback failure"],
    ["reviewer", "readback failure"],
  ] as const)(
    "returns %s to its dashboard only after confirmed submission and readback (%s)",
    async (phase, outcome) => {
      const assessment = {
        ...submittedReview().reviewerAssessment!,
        phase,
        authorEmployeeId: phase === "self" ? 1 : 2,
        submittedAt: null,
      };
      let server: CapabilityReviewDetail = {
        ...copy(detail),
        state: phase === "self" ? "draft" : "self_submitted",
        [phase === "self" ? "selfAssessment" : "reviewerAssessment"]: assessment,
      };
      let posted = false;
      const { wrapper, router, capability, fetchMock } = await open((url, init) => {
        if (url.endsWith("/submit") && init?.method === "POST") {
          posted = true;
          if (outcome === "submit failure") return response({ error: "Submission failed" }, 409);
          server = {
            ...server,
            state: phase === "self" ? "self_submitted" : "reviewer_submitted",
            version: server.version + 1,
            [phase === "self" ? "selfAssessment" : "reviewerAssessment"]: {
              ...assessment,
              submittedAt: "2026-11-20",
            },
          };
        }
        if ((init?.method ?? "GET") === "GET" && posted && outcome === "readback failure")
          return response({ error: "Readback failed" }, 503);
        return response(url.endsWith("/actions") ? [] : server);
      });
      capability.context.value = { ...context, employeeId: phase === "self" ? 1 : 2 };
      await flushPromises();
      await press(wrapper, "Submit assessment");
      await press(wrapper, "Confirm submission");
      await flushPromises();
      expect(router.currentRoute.value.path).toBe(
        outcome === "success"
          ? phase === "self"
            ? "/capability/me"
            : "/capability/team"
          : "/capability/reviews/50"
      );
      expect(
        writes(fetchMock).filter((write) => String(write.url).endsWith("/submit"))
      ).toHaveLength(1);
      wrapper.unmount();
    }
  );
  it("confirms changed answers then saves before submitting using the refreshed review version", async () => {
    let server = copy(detail);
    const { wrapper, fetchMock } = await open((url, init) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { answers: AssessmentAnswer[] };
        server = {
          ...server,
          version: 5,
          selfAssessment: {
            id: 7,
            reviewId: 50,
            authorEmployeeId: 1,
            phase: "self",
            version: 99,
            submittedAt: null,
            supersededAt: null,
            answers: body.answers,
          },
        };
        return response(server);
      }
      if (init?.method === "POST") {
        server = {
          ...server,
          state: "self_submitted",
          version: 6,
          selfAssessment: { ...server.selfAssessment!, submittedAt: "2026-11-09" },
        };
        return response(server);
      }
      return response(url.endsWith("/actions") ? [] : server);
    });
    await answer(wrapper);
    await press(wrapper, "Submit assessment");
    expect(writes(fetchMock)).toHaveLength(0);
    await press(wrapper, "Save and submit");
    expect(writes(fetchMock).map((w) => [w.method, w.url, w.body.version])).toEqual([
      ["PUT", "/api/capability/reviews/50/self", 4],
      ["POST", "/api/capability/reviews/50/self/submit", 5],
    ]);
    expect(writes(fetchMock)[1]?.body).toEqual({ version: 5 });
    expect(wrapper.text()).toContain("My capability dashboard");
    expect(wrapper.find('[aria-label="Self narrative for DELIVERY: Delivery"]').exists()).toBe(
      false
    );
    wrapper.unmount();
  });
  it("does not submit after a failed save and blocks incomplete or unsafe evidence locally", async () => {
    const { wrapper, fetchMock } = await open((url, init) =>
      response(
        init?.method === "PUT" ? { error: "Draft failed" } : url.endsWith("/actions") ? [] : detail,
        init?.method === "PUT" ? 503 : 200
      )
    );
    await press(wrapper, "Submit assessment");
    expect(wrapper.text()).toContain("choose a level and provide narrative");
    expect(writes(fetchMock)).toHaveLength(0);
    await answer(wrapper);
    await press(wrapper, "Submit assessment");
    await press(wrapper, "Save and submit");
    expect(writes(fetchMock)).toHaveLength(1);
    expect(wrapper.text()).toContain("Draft failed");
    wrapper.unmount();
  });
  it("shows a safe forbidden detail without fetching wider evidence", async () => {
    const { wrapper, fetchMock } = await open(() =>
      response({ error: "Private row", secret: "hidden" }, 404)
    );
    expect(wrapper.text()).toContain("Record not found");
    expect(wrapper.text()).not.toContain("Private row");
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["/api/capability/reviews/50"]);
    wrapper.unmount();
  });
});
