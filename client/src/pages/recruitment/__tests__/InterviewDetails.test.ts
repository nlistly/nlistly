import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises, type VueWrapper } from "@vue/test-utils";
import { createRouter, createMemoryHistory, type Router } from "vue-router";
import type { InterviewWithPanelMemberInfo, InterviewQuestionWithNote } from "@nlistly/shared";
import { clearSession, type CurrentUser } from "@/composables/platform/useCurrentUser";
import InterviewDetails from "@/pages/recruitment/InterviewDetails.vue";

const SLOT_STUB = { template: "<div><slot /></div>" };
const BTN_STUB = { template: '<button v-bind="$attrs"><slot /></button>' };
const TEXTAREA_STUB = {
  props: ["modelValue"],
  template:
    '<textarea :value="modelValue" v-bind="$attrs" @input="$emit(\'update:modelValue\', $event.target.value)"></textarea>',
};
const DIALOG_STUB = {
  props: ["modelValue"],
  template: '<div class="dialog-stub" v-if="modelValue"><slot /></div>',
};
const STUBS = {
  "v-container": SLOT_STUB,
  InterviewChat: {
    name: "InterviewChat",
    props: ["interviewId", "employeeId", "readOnly"],
    template: '<aside data-test="interview-chat" />',
  },
  "v-card": SLOT_STUB,
  "v-card-text": SLOT_STUB,
  "v-card-actions": SLOT_STUB,
  "v-card-title": SLOT_STUB,
  "v-alert": SLOT_STUB,
  "v-chip": SLOT_STUB,
  "v-btn": BTN_STUB,
  "v-textarea": TEXTAREA_STUB,
  "v-icon": true,
  "v-spacer": true,
  "v-progress-linear": true,
  "v-progress-circular": true,
  "v-table": SLOT_STUB,
  "v-expand-transition": SLOT_STUB,
  "v-dialog": DIALOG_STUB,
  "router-link": { template: "<a><slot /></a>" },
};
const mountedWrappers: VueWrapper[] = [];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

const SESSION_USER: CurrentUser = {
  username: "ann",
  displayName: "Ann A",
  role: "user",
  employeeId: 20,
  firstName: "Ann",
  lastName: "A",
  preferredScheme: null,
  preferredMode: null,
};

const iso = (t: number) => new Date(t).toISOString();

function interviewWith(
  overrides: Partial<InterviewWithPanelMemberInfo> = {}
): InterviewWithPanelMemberInfo {
  return {
    id: 500,
    rarApplicantId: 300,
    interviewType: "technical",
    scheduledAt: iso(Date.now() + 3600_000),
    durationMinutes: 60,
    locationId: 1,
    locationName: "HQ",
    roomId: 1,
    roomName: "Boardroom",
    panelMembers: [
      {
        id: 20,
        firstName: "Alicia",
        lastName: "A",
        namecode: null,
        finalSummary: null,
        published: false,
      },
    ],
    applicantFirstName: "Bex",
    applicantLastName: "B",
    rarReq: "Strong systems design",
    rarId: 700,
    roleName: "Software Engineer",
    panelMemberNames: "Alicia A",
    publishedCount: 0,
    isComplete: false,
    ...overrides,
  };
}

function questionWith(id: number, question: string): InterviewQuestionWithNote {
  return {
    id,
    question,
    interviewType: "technical",
    expectedAnswer: null,
    appliesToAllRoles: true,
    weight: 2,
    roleIds: [],
    roleNames: [],
    active: true,
    sortOrder: 0,
    note: null,
    rating: null,
    skipped: false,
  };
}

function starButtons(wrapper: VueWrapper) {
  return wrapper
    .findAll("button")
    .filter((b) => /^\d of 5 stars$/.test(b.attributes("aria-label") ?? ""));
}

async function confirmComplete(wrapper: VueWrapper) {
  await wrapper.find("[data-test=complete-notes]").trigger("click");
  await wrapper
    .find(".dialog-stub")
    .findAll("button")
    .find((button) => button.text().trim() === "Complete")!
    .trigger("click");
  await flushPromises();
}

it("returns personal interview notes to the same Home queue after the existing Complete confirmation", async () => {
  const { wrapper, router, fetchImpl } = await mountDetails(
    () => interviewWith({ scheduledAt: iso(Date.now() - 3600_000) }),
    {
      path: "/interviews/500?context=mine#publish-notes",
      mutate: () => jsonResponse({}),
    }
  );
  expect(wrapper.get('[data-test="back-to-interviews"]').attributes("to")).toBe(
    "/?context=mine#publish-notes"
  );
  expect(fetchImpl.mock.calls.filter(([url]) => url.endsWith("/publish-notes"))).toHaveLength(0);
  await confirmComplete(wrapper);
  expect(router.currentRoute.value.fullPath).toBe("/?context=mine#publish-notes");
});

it("mounts private chat for this panelist and makes it read-only after their notes are complete", async () => {
  const { wrapper } = await mountDetails(() =>
    interviewWith({
      panelMembers: [
        {
          id: 20,
          firstName: "Ann",
          lastName: "A",
          namecode: null,
          finalSummary: "Complete",
          published: true,
        },
      ],
    })
  );
  const chat = wrapper.findComponent({ name: "InterviewChat" });
  expect(chat.exists()).toBe(true);
  expect(chat.props()).toMatchObject({ interviewId: 500, employeeId: 20, readOnly: true });
});

it("keeps Complete left-aligned outside the bottom-right panel chat lane", async () => {
  const { wrapper } = await mountDetails(() =>
    interviewWith({ scheduledAt: iso(Date.now() - 3600_000) })
  );
  const actions = wrapper.get('[data-test="complete-notes"]').element.parentElement!;
  expect(actions.classList.contains("justify-start")).toBe(true);
  expect(actions.querySelector("v-spacer-stub")).toBeNull();
});

async function mountDetails(
  interview: () => InterviewWithPanelMemberInfo,
  options: {
    path?: string;
    session?: Partial<CurrentUser>;
    questions?: InterviewQuestionWithNote[];
    mutate?: (url: string, init: RequestInit) => Response | Promise<Response>;
    summary?: (init?: RequestInit) => Response | Promise<Response>;
  } = {}
) {
  const router: Router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/interviews/:id", component: InterviewDetails },
      { path: "/interviews", component: { template: "<div/>" } },
      { path: "/rar/:id", component: { template: "<div/>" } },
      { path: "/", component: { template: "<div/>" } },
    ],
  });
  await router.push(options.path ?? "/interviews/500");
  await router.isReady();

  const questions = options.questions ?? [
    questionWith(100, "Explain a recent bug you fixed."),
    questionWith(101, "Trade-offs in your last design."),
  ];

  const fetchImpl = vi.fn((url: string, init?: RequestInit) => {
    if (url === "/api/auth/me") return jsonResponse({ ...SESSION_USER, ...options.session });
    if (url === "/api/interviews/500" && !init?.method) {
      return jsonResponse(interview());
    }
    if (url === "/api/interviews/500/questions" && !init?.method) {
      return jsonResponse(questions);
    }
    if (url === "/api/interviews/500/job-summary")
      return (
        options.summary?.(init) ??
        jsonResponse({
          interviewId: 500,
          rarId: 700,
          req: "req-123",
          roleName: "Software Engineer",
          roleTitle: "Engineer",
          departmentName: "Engineering",
          locationName: "HQ",
          statusName: "Open",
          quantity: 2,
        })
      );
    if (init?.method && options.mutate) return options.mutate(url, init);
    return jsonResponse({});
  });
  vi.stubGlobal("fetch", fetchImpl);

  const wrapper = mount(InterviewDetails, {
    global: {
      plugins: [router],
      stubs: STUBS,
    },
  });
  mountedWrappers.push(wrapper);
  await flushPromises();
  return { wrapper, router, fetchImpl };
}

beforeEach(() => {
  clearSession();
});

afterEach(() => {
  for (const wrapper of mountedWrappers.splice(0)) wrapper.unmount();
  clearSession();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("InterviewDetails page", () => {
  it.each([null, 3])("omits undefined score styling for a neutral rating (%s)", async (rating) => {
    const { wrapper } = await mountDetails(() => interviewWith(), {
      questions: [{ ...questionWith(100, "Describe delivery"), rating }],
    });
    expect(wrapper.find(".score-row-x, .score-row-x-rating, .score-total-primary").exists()).toBe(
      false
    );
  });
  it("locks unsubmitted drafts, ratings, completion and chat after a review decision without claiming they were published", async () => {
    const { wrapper, fetchImpl } = await mountDetails(() =>
      interviewWith({
        reviewOpened: true,
        reviewDecided: true,
        scheduledAt: iso(Date.now() - 3600_000),
      })
    );
    expect(wrapper.text()).toContain("A review decision has been recorded");
    expect(wrapper.text()).toContain("Unsubmitted drafts remain private");
    expect(wrapper.text()).not.toContain("Your notes are final");
    for (const textarea of wrapper.findAll("textarea"))
      expect(textarea.attributes("readonly")).toBeDefined();
    for (const button of starButtons(wrapper)) expect(button.attributes("disabled")).toBeDefined();
    expect(wrapper.find('[data-test="complete-notes"]').exists()).toBe(false);
    expect(wrapper.findComponent({ name: "InterviewChat" }).props("readOnly")).toBe(true);
    await wrapper.get("textarea").setValue("must not save");
    await flushPromises();
    expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  });

  it.each(["question", "summary", "publish"])(
    "adopts read-only review state when %s mutation returns interview_review_decided",
    async (mutation) => {
      vi.useFakeTimers();
      const { wrapper, fetchImpl } = await mountDetails(
        () => interviewWith({ scheduledAt: iso(Date.now() - 3600_000) }),
        {
          mutate: () =>
            jsonResponse(
              { code: "interview_review_decided", error: "A review decision has been recorded." },
              false,
              409
            ),
        }
      );
      if (mutation === "publish") await confirmComplete(wrapper);
      else {
        const textarea =
          mutation === "summary"
            ? wrapper.get('[data-test="final-summary-textarea"]')
            : wrapper.get("textarea");
        await textarea.setValue("Late draft");
        await vi.advanceTimersByTimeAsync(850);
        await flushPromises();
      }
      expect(wrapper.text()).toContain("A review decision has been recorded");
      for (const textarea of wrapper.findAll("textarea"))
        expect(textarea.attributes("readonly")).toBeDefined();
      expect(wrapper.findComponent({ name: "InterviewChat" }).props("readOnly")).toBe(true);
      expect(wrapper.find('[data-test="complete-notes"]').exists()).toBe(false);
      await starButtons(wrapper)[0]!.trigger("click");
      await vi.advanceTimersByTimeAsync(850);
      expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    }
  );

  it("does not drain another pending question draft or retry after learning a review was decided", async () => {
    vi.useFakeTimers();
    const { wrapper, fetchImpl } = await mountDetails(
      () => interviewWith({ scheduledAt: iso(Date.now() - 3600_000) }),
      {
        mutate: () => jsonResponse({ code: "interview_review_decided" }, false, 409),
      }
    );
    const notes = wrapper.findAll("textarea");
    await notes[0]!.setValue("First pending draft");
    await vi.advanceTimersByTimeAsync(100);
    await notes[1]!.setValue("Second pending draft");
    await vi.advanceTimersByTimeAsync(850);
    await flushPromises();
    for (const retry of wrapper.findAll("button").filter((button) => button.text() === "Retry"))
      await retry.trigger("click");
    await flushPromises();
    expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("keeps late draft entry and chat available after review opens but before a decision", async () => {
    const { wrapper } = await mountDetails(() =>
      interviewWith({
        reviewOpened: true,
        reviewDecided: false,
        scheduledAt: iso(Date.now() - 3600_000),
      })
    );
    for (const textarea of wrapper.findAll("textarea"))
      expect(textarea.attributes("readonly")).toBeUndefined();
    expect(wrapper.find('[data-test="complete-notes"]').exists()).toBe(true);
    expect(wrapper.findComponent({ name: "InterviewChat" }).props("readOnly")).toBe(false);
  });
  it("opens RAR Info in a dialog without leaving the interview or losing draft notes", async () => {
    const { wrapper, router, fetchImpl } = await mountDetails(() => interviewWith(), {
      path: "/interviews/500?context=mine#publish-notes",
    });
    expect(wrapper.find("button[to^='/rar/']").exists()).toBe(false);
    expect(fetchImpl.mock.calls.some(([url]) => url.endsWith("/job-summary"))).toBe(false);
    expect(wrapper.text()).toContain("Software Engineer");
    const notes = wrapper.get('textarea[data-test="final-summary-textarea"]');
    await notes.setValue("Keep my interview draft");
    const button = wrapper.findAll("button").find((b) => b.text() === "RAR Info");
    expect(button).toBeDefined();
    expect(button!.attributes("to")).toBeUndefined();
    await button!.trigger("click");
    await flushPromises();
    expect(wrapper.get(".dialog-stub").text()).toContain("RAR Info");
    expect(wrapper.get(".dialog-stub").text()).toContain("req-123");
    expect(router.currentRoute.value.fullPath).toBe("/interviews/500?context=mine#publish-notes");
    expect(notes.element).toHaveProperty("value", "Keep my interview draft");
    expect(fetchImpl.mock.calls.filter(([url]) => url.endsWith("/job-summary"))).toHaveLength(1);
    await wrapper
      .get(".dialog-stub")
      .findAll("button")
      .find((b) => b.text() === "Close")!
      .trigger("click");
    expect(wrapper.find(".dialog-stub").exists()).toBe(false);
    expect(notes.element).toHaveProperty("value", "Keep my interview draft");
  });

  it("aborts a closed RAR Info read and ignores its late response after reopening", async () => {
    const old = deferred<Response>();
    let reads = 0;
    const { wrapper, fetchImpl } = await mountDetails(() => interviewWith(), {
      summary: () =>
        ++reads === 1
          ? old.promise
          : jsonResponse({ req: "current-req", roleTitle: "Current role" }),
    });
    const open = () =>
      wrapper
        .findAll("button")
        .find((b) => b.text() === "RAR Info")!
        .trigger("click");
    await open();
    await flushPromises();
    const oldSignal = fetchImpl.mock.calls.find(([url]) => url.endsWith("/job-summary"))![1]!
      .signal!;
    await wrapper.get('[data-test="rar-info-close"]').trigger("click");
    expect(oldSignal.aborted).toBe(true);
    await open();
    await flushPromises();
    expect(wrapper.get(".dialog-stub").text()).toContain("current-req");
    old.resolve(jsonResponse({ req: "obsolete-private-req" }));
    await flushPromises();
    expect(wrapper.get(".dialog-stub").text()).not.toContain("obsolete-private-req");
    expect(wrapper.get(".dialog-stub").text()).toContain("current-req");
    expect(reads).toBe(2);
  });

  it.each(["recruiter", "manager", "admin"] as const)(
    "preserves the %s recruitment-board link without replacing it with limited context",
    async (role) => {
      const { wrapper } = await mountDetails(() => interviewWith(), { session: { role } });
      expect(wrapper.get("button[to='/rar/700']").text()).toBe("Software Engineer");
      expect(wrapper.find("button[to*='job-summary']").exists()).toBe(false);
      expect(wrapper.findAll("button").some((b) => b.text() === "RAR Info")).toBe(false);
    }
  );

  it("never infers a limited job-summary link for a nonpanel detail projection", async () => {
    const { wrapper } = await mountDetails(() => interviewWith({ panelMembers: [] }));
    expect(wrapper.find("button[to*='job-summary']").exists()).toBe(false);
    expect(wrapper.findAll("button").some((b) => b.text() === "RAR Info")).toBe(false);
    expect(wrapper.find("button[to^='/rar/']").exists()).toBe(false);
    expect(wrapper.text()).toContain("Software Engineer");
  });

  it.each(["question", "summary"] as const)(
    "Complete awaits an in-flight %s save even after reverting to its original empty draft",
    async (kind) => {
      vi.useFakeTimers();
      const first = deferred<Response>();
      const cleared = deferred<Response>();
      let saves = 0;
      const { wrapper, router, fetchImpl } = await mountDetails(
        () => interviewWith({ scheduledAt: iso(Date.now() - 3600_000) }),
        {
          mutate: (url) =>
            url.endsWith("/publish-notes")
              ? jsonResponse({})
              : ++saves === 1
                ? first.promise
                : cleared.promise,
        }
      );
      const field =
        kind === "question"
          ? wrapper.findAll(".question-block")[0]!.find("textarea")
          : wrapper.find('textarea[data-test="final-summary-textarea"]');
      await field.setValue("Temporary draft");
      await vi.advanceTimersByTimeAsync(800);
      await field.setValue("");
      await confirmComplete(wrapper);
      const publishes = () =>
        fetchImpl.mock.calls.filter(([url]) => url.endsWith("/publish-notes"));
      expect(publishes()).toHaveLength(0);
      first.resolve(jsonResponse({}));
      await flushPromises();
      expect(saves).toBe(2);
      expect(publishes()).toHaveLength(0);
      const lastSave = fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST").at(-1)!;
      expect(JSON.parse(String(lastSave[1]!.body))).toEqual(
        kind === "question"
          ? { questionId: 100, notes: "", rating: null, skipped: false }
          : { summary: null }
      );
      cleared.resolve(jsonResponse({}));
      await flushPromises();
      expect(publishes()).toHaveLength(1);
      expect(router.currentRoute.value.path).toBe("/interviews");
    }
  );

  it("a failed publish keeps the confirmation open and unlocks the saved drafts for retry", async () => {
    const { wrapper, router, fetchImpl } = await mountDetails(
      () => interviewWith({ scheduledAt: iso(Date.now() - 3600_000) }),
      {
        mutate: (url) =>
          url.endsWith("/publish-notes")
            ? jsonResponse({ error: "Completion unavailable." }, false, 503)
            : jsonResponse({}),
      }
    );
    await wrapper
      .findAll(".question-block")[0]!
      .find("textarea")
      .setValue("Persisted before publish");
    await confirmComplete(wrapper);
    expect(wrapper.find(".dialog-stub").text()).toContain("Completion unavailable.");
    expect(router.currentRoute.value.path).toBe("/interviews/500");
    for (const textarea of wrapper.findAll("textarea")) {
      expect(textarea.attributes("readonly")).toBeUndefined();
    }
    expect(
      fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => url)
    ).toEqual(["/api/interviews/500/questions", "/api/interviews/500/publish-notes"]);
  });

  it.each([0, 4])(
    "clearing a loaded rating of %s immediately removes it from scoring",
    async (rating) => {
      const save = deferred<Response>();
      const { wrapper, fetchImpl } = await mountDetails(
        () => interviewWith({ scheduledAt: iso(Date.now() - 3600_000) }),
        {
          questions: [{ ...questionWith(100, "Loaded score"), rating }],
          mutate: () => save.promise,
        }
      );
      expect(wrapper.find(".score-table tbody tr").text()).toContain(`${rating}/5`);
      expect(wrapper.find(".score-total-value").text()).toBe(String(rating * 2));
      if (rating === 0) {
        await wrapper
          .findAll("button")
          .find((button) => button.text().includes("No score"))!
          .trigger("click");
      } else {
        await starButtons(wrapper)[rating - 1]!.trigger("click");
      }
      expect(wrapper.find(".score-table tbody tr").text()).toContain("not rated");
      expect(wrapper.find(".score-table tbody tr").text()).toContain("-");
      expect(wrapper.find(".score-total-value").text()).toBe("0");
      expect(
        JSON.parse(
          String(fetchImpl.mock.calls.find(([, init]) => init?.method === "POST")![1]!.body)
        )
      ).toEqual({
        questionId: 100,
        notes: "",
        rating: null,
        skipped: false,
      });
      save.resolve(jsonResponse({}));
      await flushPromises();
      expect(wrapper.find(".score-table tbody tr").text()).toContain("not rated");
      expect(wrapper.find(".score-total-value").text()).toBe("0");
    }
  );

  it.each([
    ["question", "http"],
    ["question", "network"],
    ["summary", "http"],
    ["summary", "network"],
  ] as const)(
    "Complete stays editable and retryable after a %s %s save failure",
    async (kind, failure) => {
      vi.useFakeTimers();
      let fail = true;
      const { wrapper, router, fetchImpl } = await mountDetails(
        () => interviewWith({ scheduledAt: iso(Date.now() - 3600_000) }),
        {
          mutate: (url) => {
            if (fail && url.endsWith(kind === "question" ? "/questions" : "/final-summary")) {
              return failure === "network"
                ? Promise.reject(new Error("Offline"))
                : jsonResponse({ error: "Storage unavailable." }, false, 503);
            }
            return jsonResponse({});
          },
        }
      );
      await wrapper.findAll(".question-block")[0]!.find("textarea").setValue("Keep this response");
      await wrapper.find('[data-test="final-summary-textarea"]').setValue("Keep this summary");
      await confirmComplete(wrapper);
      expect(fetchImpl.mock.calls.filter(([url]) => url.endsWith("/publish-notes"))).toHaveLength(
        0
      );
      expect(router.currentRoute.value.path).toBe("/interviews/500");
      expect(wrapper.find(".dialog-stub").text()).toMatch(/save|Storage unavailable/i);
      expect(wrapper.findAll("textarea")).toHaveLength(3);
      for (const textarea of wrapper.findAll("textarea")) {
        expect(textarea.attributes("readonly")).toBeUndefined();
      }
      expect(
        wrapper
          .find(".dialog-stub")
          .findAll("button")
          .find((button) => button.text().trim() === "Complete")!
          .attributes("disabled")
      ).toBeUndefined();
      expect(wrapper.findAll(".question-block")[0]!.find("textarea").element.value).toBe(
        "Keep this response"
      );
      expect(wrapper.find('textarea[data-test="final-summary-textarea"]').element).toHaveProperty(
        "value",
        "Keep this summary"
      );
      fail = false;
      await wrapper
        .find(".dialog-stub")
        .findAll("button")
        .find((button) => button.text().trim() === "Complete")!
        .trigger("click");
      await flushPromises();
      expect(fetchImpl.mock.calls.filter(([url]) => url.endsWith("/publish-notes"))).toHaveLength(
        1
      );
      expect(router.currentRoute.value.path).toBe("/interviews");
    }
  );

  it("Complete drains every latest question and summary write before publishing", async () => {
    vi.useFakeTimers();
    const writes: Array<{
      url: string;
      body: Record<string, unknown>;
      response: ReturnType<typeof deferred<Response>>;
    }> = [];
    const { wrapper, router } = await mountDetails(
      () => interviewWith({ scheduledAt: iso(Date.now() - 3600_000) }),
      {
        mutate: (url, init) => {
          const response = deferred<Response>();
          writes.push({
            url,
            body: JSON.parse(String(init.body)) as Record<string, unknown>,
            response,
          });
          return response.promise;
        },
      }
    );
    const blocks = wrapper.findAll(".question-block");
    await blocks[0]!.find("textarea").setValue("Question A");
    await wrapper.find('[data-test="final-summary-textarea"]').setValue("Summary A");
    await vi.advanceTimersByTimeAsync(800);
    expect(writes).toHaveLength(2);
    await blocks[0]!.find("textarea").setValue("Latest question B");
    await blocks[1]!.find("textarea").setValue("Latest second question");
    await wrapper.find('[data-test="final-summary-textarea"]').setValue("Latest summary B");
    await confirmComplete(wrapper);

    const publishes = () => writes.filter((write) => write.url.endsWith("/publish-notes"));
    expect(publishes()).toHaveLength(0);
    expect(writes.find((write) => write.body.questionId === 101)?.body.notes).toBe(
      "Latest second question"
    );
    for (const textarea of wrapper.findAll("textarea")) {
      expect(textarea.attributes("readonly")).toBeDefined();
    }
    writes.find((write) => write.body.notes === "Question A")!.response.resolve(jsonResponse({}));
    writes.find((write) => write.body.summary === "Summary A")!.response.resolve(jsonResponse({}));
    await flushPromises();
    expect(publishes()).toHaveLength(0);
    const latestQuestion = writes.find((write) => write.body.notes === "Latest question B")!;
    const latestSummary = writes.find((write) => write.body.summary === "Latest summary B")!;
    expect(latestQuestion).toBeDefined();
    expect(latestSummary).toBeDefined();
    latestQuestion.response.resolve(jsonResponse({}));
    latestSummary.response.resolve(jsonResponse({}));
    await flushPromises();
    expect(publishes()).toHaveLength(0);
    writes.find((write) => write.body.questionId === 101)!.response.resolve(jsonResponse({}));
    await flushPromises();
    expect(publishes()).toHaveLength(1);
    expect(publishes()[0]!.body).toEqual({ summary: "Latest summary B" });
    expect(router.currentRoute.value.path).toBe("/interviews/500");
    publishes()[0]!.response.resolve(jsonResponse({}));
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/interviews");
    wrapper.unmount();
    await vi.advanceTimersByTimeAsync(1600);
    expect(writes).toHaveLength(6);
  });

  it("coalesces the latest summary while an earlier summary autosave is pending", async () => {
    vi.useFakeTimers();
    const first = deferred<Response>();
    let saves = 0;
    const { wrapper, fetchImpl } = await mountDetails(
      () => interviewWith({ scheduledAt: iso(Date.now() - 3600_000) }),
      { mutate: () => (++saves === 1 ? first.promise : jsonResponse({})) }
    );
    const summary = wrapper.find('[data-test="final-summary-textarea"]');
    await summary.setValue("Summary A");
    await vi.advanceTimersByTimeAsync(800);
    await summary.setValue("  Summary B  ");
    await vi.advanceTimersByTimeAsync(800);
    expect(saves).toBe(1);
    first.resolve(jsonResponse({}));
    await flushPromises();
    expect(wrapper.find('textarea[data-test="final-summary-textarea"]').element).toHaveProperty(
      "value",
      "  Summary B  "
    );
    expect(
      fetchImpl.mock.calls
        .filter(([, init]) => init?.method === "POST")
        .map(([, init]) => JSON.parse(String(init!.body)) as unknown)
    ).toEqual([{ summary: "Summary A" }, { summary: "Summary B" }]);
    expect(wrapper.find('[data-test="v-card--summary"]').text()).toContain("Saved");
    expect(wrapper.find('[data-test="v-card--summary"]').text()).not.toContain("Unsaved");
  });

  it.each(["note", "rating", "skip"] as const)(
    "coalesces newer %s edits without an earlier autosave overwriting the draft",
    async (edit) => {
      vi.useFakeTimers();
      const first = deferred<Response>();
      let questionSaves = 0;
      const { wrapper, fetchImpl } = await mountDetails(
        () => interviewWith({ scheduledAt: iso(Date.now() - 3600_000) }),
        { mutate: () => (++questionSaves === 1 ? first.promise : jsonResponse({})) }
      );
      const note = wrapper.findAll(".question-block")[0]!.find("textarea");
      await note.setValue("Draft A");
      await vi.advanceTimersByTimeAsync(800);
      expect(questionSaves).toBe(1);
      await note.setValue("Intermediate draft");
      await note.setValue("Latest draft B");
      if (edit === "rating" || edit === "skip") {
        await starButtons(wrapper)[3]!.trigger("click");
      }
      if (edit === "skip") {
        await wrapper
          .findAll(".question-block")[0]!
          .findAll("button")
          .find((button) => button.text().includes("Mark skipped"))!
          .trigger("click");
      }
      await vi.advanceTimersByTimeAsync(800);
      expect(questionSaves).toBe(1);
      first.resolve(jsonResponse({}));
      await flushPromises();
      expect(note.element.value).toBe("Latest draft B");
      const bodies = fetchImpl.mock.calls
        .filter(([, init]) => init?.method === "POST")
        .map(([, init]) => JSON.parse(String(init!.body)) as unknown);
      expect(bodies).toEqual([
        { questionId: 100, notes: "Draft A", rating: null, skipped: false },
        {
          questionId: 100,
          notes: "Latest draft B",
          rating: edit === "rating" ? 4 : null,
          skipped: edit === "skip",
        },
      ]);
      expect(wrapper.findAll(".question-block")[0]!.text()).toContain("Saved");
      wrapper.unmount();
    }
  );

  it("an interview more than 30 minutes away loads locked: fields disabled, Complete hidden, early-entry banner shown", async () => {
    const { wrapper } = await mountDetails(() =>
      interviewWith({ scheduledAt: iso(Date.now() + 3600_000) })
    );

    expect(wrapper.text()).toContain("hasn't started yet");
    const enable = wrapper.findAll("button").find((b) => b.text().includes("Enable early entry"));
    expect(enable?.text()).toContain("Enable early entry");
    expect(enable?.attributes("disabled")).toBeUndefined();

    expect(wrapper.find(".dialog-stub").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Enable early entry?");

    const textareas = wrapper.findAll("textarea");
    expect(textareas).toHaveLength(3);
    for (const ta of textareas) {
      expect(ta.attributes("readonly")).toBeDefined();
    }
    expect(starButtons(wrapper)).toHaveLength(10);
    for (const b of starButtons(wrapper)) {
      expect(b.attributes("disabled")).toBeDefined();
    }
    for (const b of wrapper.findAll("button").filter((b) => b.text().includes("No score"))) {
      expect(b.attributes("disabled")).toBeDefined();
    }
    for (const b of wrapper.findAll("button").filter((b) => b.text().includes("Mark skipped"))) {
      expect(b.attributes("disabled")).toBeDefined();
    }
    expect(wrapper.find("[data-test=complete-notes]").exists()).toBe(false);
  });

  it("confirming the early-entry dialog unlocks the fields and reveals the Complete button", async () => {
    const { wrapper } = await mountDetails(() =>
      interviewWith({ scheduledAt: iso(Date.now() + 3600_000) })
    );

    const enable = wrapper.findAll("button").find((b) => b.text().includes("Enable early entry"));
    enable?.trigger("click");
    await flushPromises();

    expect(wrapper.find(".dialog-stub").exists()).toBe(true);
    expect(wrapper.text()).toContain("Enable early entry?");
    expect(wrapper.text()).toContain("hasn't started yet");

    const confirm = wrapper
      .find(".dialog-stub")
      .findAll("button")
      .find((b) => b.text().trim() === "Enable early entry");
    confirm?.trigger("click");
    await flushPromises();

    expect(wrapper.find(".dialog-stub").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Enable early entry?");
    for (const ta of wrapper.findAll("textarea")) {
      expect(ta.attributes("readonly")).toBeUndefined();
    }
    for (const b of starButtons(wrapper)) {
      expect(b.attributes("disabled")).toBeUndefined();
    }
    for (const b of wrapper.findAll("button").filter((b) => b.text().includes("Mark skipped"))) {
      expect(b.attributes("disabled")).toBeUndefined();
    }
    expect(wrapper.find("[data-test=complete-notes]").exists()).toBe(true);
  });

  it("an interview within 30 minutes of its start loads with fields enabled and no early-entry UI", async () => {
    const { wrapper } = await mountDetails(() =>
      interviewWith({ scheduledAt: iso(Date.now() + 15 * 60_000) })
    );

    expect(wrapper.text()).not.toContain("hasn't started yet");
    expect(wrapper.find(".dialog-stub").exists()).toBe(false);
    for (const ta of wrapper.findAll("textarea")) {
      expect(ta.attributes("readonly")).toBeUndefined();
    }
    for (const b of starButtons(wrapper)) {
      expect(b.attributes("disabled")).toBeUndefined();
    }
    expect(wrapper.find("[data-test=complete-notes]").exists()).toBe(true);
  });

  it("a past interview loads with fields enabled and no early-entry UI", async () => {
    const { wrapper } = await mountDetails(() =>
      interviewWith({ scheduledAt: iso(Date.now() - 3600_000) })
    );

    const calendar = wrapper.findAll("button").find((button) => button.text() === "Outlook");
    expect(calendar).toBeDefined();
    expect(calendar!.attributes("disabled")).toBeUndefined();
    expect(wrapper.text()).not.toContain("hasn't started yet");
    expect(wrapper.find(".dialog-stub").exists()).toBe(false);
    for (const ta of wrapper.findAll("textarea")) {
      expect(ta.attributes("readonly")).toBeUndefined();
    }
    for (const b of starButtons(wrapper)) {
      expect(b.attributes("disabled")).toBeUndefined();
    }
    expect(wrapper.find("[data-test=complete-notes]").exists()).toBe(true);
  });

  it("a published interview stays read-only even while scheduled far in the future", async () => {
    const { wrapper } = await mountDetails(() =>
      interviewWith({
        scheduledAt: iso(Date.now() + 3600_000),
        durationMinutes: 60,
        panelMembers: [
          {
            id: 20,
            firstName: "Alicia",
            lastName: "A",
            namecode: null,
            finalSummary: "Solid, move on.",
            published: true,
          },
        ],
        publishedCount: 1,
        isComplete: true,
      })
    );

    for (const ta of wrapper.findAll("textarea")) {
      expect(ta.attributes("readonly")).toBeDefined();
    }
    for (const b of starButtons(wrapper)) {
      expect(b.attributes("disabled")).toBeDefined();
    }
    expect(wrapper.find("[data-test=complete-notes]").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("hasn't started yet");
  });

  it("a synthetic edit while locked is ignored: no mutation request is sent", async () => {
    const { wrapper, fetchImpl } = await mountDetails(() =>
      interviewWith({ scheduledAt: iso(Date.now() + 3600_000) })
    );

    const ta = wrapper.findAll("textarea")[0]!;
    ta.element.value = "Typed while locked.";
    ta.element.dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();

    // The locked guard returns before any autosave timer is armed, so the
    // keystroke never reaches a mutation endpoint.
    const posts = fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts).toHaveLength(0);
  });
});
