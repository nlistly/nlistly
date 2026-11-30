import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { computed, defineComponent } from "vue";
import HiringDecisions from "../HiringDecisions.vue";
import Root from "../../../app/Root.vue";
import { defaultMenuSettings } from "@nlistly/shared";
import { decisionToRoute, resolveGuardDecision } from "../../../lib/platform/authGuard";
import { useInstallation } from "../../../composables/platform/useInstallation";
import { appRoutes } from "../../../__tests__/appRoutes";
import {
  accessError,
  adoptSession,
  clearSession,
  useCurrentUser,
} from "../../../composables/platform/useCurrentUser";
const viewport = vi.hoisted(() => ({ desktop: true }));
vi.mock("@/composables/common/useDisplay", () => ({
  useDisplay: () => ({ mdAndUp: computed(() => viewport.desktop) }),
}));
const slot = { template: "<div><slot /></div>" };
const stubs = {
  VApp: slot,
  VAppBar: slot,
  VMain: slot,
  VNavigationDrawer: slot,
  VList: slot,
  VListItem: slot,
  VListGroup: slot,
  VListSubheader: true,
  VAppBarNavIcon: true,
  FeedbackDialog: true,
  VSnackbar: true,
  VCard: { template: '<section><slot name="title"/><slot /></section>' },
  VCardText: slot,
  VCardTitle: slot,
  VCardActions: slot,
  VRow: slot,
  VCol: slot,
  VSheet: slot,
  VAlert: slot,
  VChip: slot,
  VAvatar: slot,
  VIcon: true,
  VSpacer: true,
  VDivider: true,
  VTable: { template: "<table><slot /></table>" },
  VContainer: slot,
  VProgressCircular: true,
  VTabs: { props: ["modelValue"], template: "<div><slot /></div>" },
  VTab: { template: "<button><slot /></button>" },
  VBtn: {
    props: ["disabled", "to"],
    template: '<button :disabled="disabled" :data-to="to"><slot /></button>',
  },
  VDialog: {
    props: ["modelValue"],
    template: '<div v-if="modelValue" role="dialog"><slot /></div>',
  },
  VTextarea: defineComponent({
    props: ["modelValue", "disabled"],
    emits: ["update:modelValue"],
    setup(_p, { emit }) {
      return {
        input: (e: Event) => emit("update:modelValue", (e.target as HTMLTextAreaElement).value),
      };
    },
    template: '<textarea :value="modelValue" :disabled="disabled" @input="input" />',
  }),
};
function session(role: "manager" | "recruiter") {
  adoptSession({
    username: role,
    displayName: role,
    role,
    employeeId: role === "manager" ? 2 : 1,
    firstName: "Fixture",
    lastName: role,
    preferredScheme: null,
    preferredMode: null,
  });
}
beforeEach(() => {
  viewport.desktop = true;
  session("manager");
});
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
function applicant(id: number, name: string, stage: string) {
  return {
    id,
    rarId: 9,
    applicantProfileId: id + 100,
    workflowStateId: stage === "Offer" ? 6 : 5,
    firstName: name,
    lastName: "Example",
    workflowStateName: stage,
    technicalAverage: 4,
    softSkillsAverage: 3.5,
    rounds: {
      technical: {
        average: 4,
        ratedCount: 1,
        skippedCount: 0,
        panelSize: 1,
        questions: [
          {
            questionId: 1,
            question: "Published question",
            weight: 1,
            average: 4,
            ratedCount: 1,
            skippedCount: 0,
          },
        ],
      },
      "soft-skills": null,
    },
  };
}
async function render(path = "/hiring-decisions/9?applicantId=42", withRoot = false) {
  let serverRole: "manager" | "recruiter" | undefined;
  let applicants = [
    applicant(41, "Jamie", "Final assessment"),
    applicant(42, "Alex", "Offer"),
    applicant(43, "Priya", "Hired"),
    applicant(44, "Casey", "Rejected - Offer"),
  ];
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/me") {
      const me = useCurrentUser().user.value;
      return new Response(JSON.stringify(me && { ...me, role: serverRole ?? me.role }));
    }
    if (url === "/api/installation") return new Response('{"state":"ready"}');
    if (url === "/api/navigation") return new Response(JSON.stringify(defaultMenuSettings()));
    if (url === "/api/capability/context")
      return new Response(
        JSON.stringify({
          employeeId: useCurrentUser().user.value?.employeeId,
          hasDirectReports: false,
          disciplineIds: [],
        })
      );
    if (url === "/api/rars/9/final-assessment") return new Response(JSON.stringify({ applicants }));
    if (url === "/api/rars")
      return new Response(
        JSON.stringify([
          {
            id: 9,
            link: "RAR-9",
            req: "req-9",
            quantity: 3,
            roleName: "Software Engineer",
            locationName: "Adelaide",
            statusName: "Open",
            statusColor: "#1867c0",
          },
        ])
      );
    if (url === "/api/workflow-options")
      return new Response(
        JSON.stringify({
          states: [
            { id: 5, name: "Final assessment", section: "active" },
            { id: 6, name: "Offer", section: "active" },
            { id: 7, name: "Hired", section: "active" },
            { id: 12, name: "Rejected - Offer", section: "rejected" },
          ],
        })
      );
    if (url === "/api/rar-options")
      return new Response(JSON.stringify({ roles: [], locations: [], statuses: [] }));
    if (/\/history$/.test(url))
      return new Response(
        JSON.stringify([
          {
            id: 1,
            action: "workflow_state_changed",
            changedBy: "fixture-manager",
            changedAt: "2026-11-30T00:00:00Z",
            details: {
              before: { workflowState: "Final assessment" },
              after: { workflowState: "Offer" },
            },
          },
        ])
      );
    if (/\/offer$/.test(url)) {
      const id = Number(url.split("/")[3]);
      const a = applicants.find((a) => a.id === id)!;
      return new Response(
        JSON.stringify({
          applicantId: id,
          rarId: 9,
          applicantName: `${a.firstName} Example`,
          workflowStateName: a.workflowStateName,
          canManage: a.workflowStateName === "Offer",
          events: [],
        })
      );
    }
    if (/\/offer\/events$/.test(url)) {
      const body = JSON.parse(String(init?.body));
      const id = Number(url.split("/")[3]);
      if (body.kind === "accepted" || body.kind === "declined")
        applicants = applicants.map((a) =>
          a.id === id
            ? { ...a, workflowStateName: body.kind === "accepted" ? "Hired" : "Rejected - Offer" }
            : a
        );
      return new Response('{"ok":true}', { status: 201 });
    }
    if (url === "/api/rars/9/applicants/workflow-state") {
      const input = JSON.parse(String(init?.body));
      applicants = applicants.map((a) =>
        input.applicantIds.includes(a.id)
          ? { ...a, workflowStateName: "Offer", workflowStateId: 6 }
          : a
      );
      return new Response(JSON.stringify(applicants));
    }
    throw new Error(`Unexpected request ${url}`);
  });
  vi.stubGlobal("fetch", fetcher);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: appRoutes({ "/hiring-decisions/:rarId": HiringDecisions }),
  });
  if (withRoot) {
    await useInstallation().refreshStatus();
    router.beforeEach(async (to) => {
      if (to.meta.requiresAuth !== true) return true;
      const me = await useCurrentUser().refreshMe();
      return decisionToRoute(
        resolveGuardDecision(me, accessError.value, {
          requiresAuth: true,
          requiresPermission: "manage:applicants",
        })
      );
    });
  }
  await router.push(path);
  await router.isReady();
  const wrapper = mount(withRoot ? Root : HiringDecisions, {
    global: { plugins: [router], stubs },
  });
  await flushPromises();
  return {
    wrapper,
    router,
    fetcher,
    setServerRole: (value: "manager" | "recruiter") => {
      serverRole = value;
    },
  };
}
function button(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll("button").find((b) => b.text() === text)!;
}
describe("shared hiring handover board", () => {
  it("keeps the board mounted when candidate selection refreshes the same session through the navigation guard", async () => {
    const { wrapper, router, fetcher } = await render(undefined, true);
    const board = wrapper.get('[data-test="handover-lanes"]').element;
    const meReads = fetcher.mock.calls.filter(([url]) => url === "/api/auth/me").length;
    await wrapper.get('[data-test="fa-41"] .applicant-card').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query.applicantId).toBe("41");
    expect(fetcher.mock.calls.filter(([url]) => url === "/api/auth/me")).toHaveLength(meReads + 1);
    expect(wrapper.get('[data-test="handover-lanes"]').element).toBe(board);
    for (const endpoint of [
      "/api/rars/9/final-assessment",
      "/api/rars",
      "/api/workflow-options",
      "/api/rar-options",
    ]) {
      expect(
        fetcher.mock.calls.filter(([url]) => url === endpoint),
        endpoint
      ).toHaveLength(1);
    }
    expect(wrapper.get('[data-test="candidate-detail"]').text()).toContain("Jamie Example");
  });
  it("retains an unsent offer message when the same session is revalidated", async () => {
    session("recruiter");
    const { wrapper, router, fetcher } = await render(undefined, true);
    await wrapper.get("textarea").setValue("Keep this unsent message");
    const textarea = wrapper.get("textarea").element;
    await router.replace({ query: router.currentRoute.value.query, hash: "#offer-updates" });
    await flushPromises();
    expect(wrapper.get("textarea").element).toBe(textarea);
    expect(wrapper.get("textarea").element.value).toBe("Keep this unsent message");
    expect(fetcher.mock.calls.filter(([url]) => url === "/api/applicants/42/offer")).toHaveLength(
      1
    );
  });
  it("retains loaded history when the same session is revalidated", async () => {
    const { wrapper, router, fetcher } = await render(undefined, true);
    await button(wrapper, "History").trigger("click");
    await flushPromises();
    await router.replace({ query: router.currentRoute.value.query, hash: "#offer-updates" });
    await flushPromises();
    expect(wrapper.get('[data-test="candidate-detail"]').text()).toContain(
      "Moved from Final assessment to Offer"
    );
    expect(fetcher.mock.calls.filter(([url]) => url === "/api/applicants/42/history")).toHaveLength(
      1
    );
  });
  it("does not reset the selected candidate's panel when their card is clicked again", async () => {
    const { wrapper, fetcher } = await render(undefined, true);
    await button(wrapper, "Published scores").trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="slot-0"] [role="button"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="score-panel"]').exists()).toBe(true);
    expect(fetcher.mock.calls.filter(([url]) => url === "/api/applicants/42/offer")).toHaveLength(
      1
    );
  });
  it("reloads the workspace when a fresh session has the same account identity", async () => {
    const { wrapper, fetcher } = await render(undefined, true);
    const board = wrapper.get('[data-test="handover-lanes"]').element;
    adoptSession({ ...useCurrentUser().user.value! });
    await flushPromises();
    expect(wrapper.get('[data-test="handover-lanes"]').element).not.toBe(board);
    expect(
      fetcher.mock.calls.filter(([url]) => url === "/api/rars/9/final-assessment")
    ).toHaveLength(2);
  });
  it("reloads and removes manager actions when session revalidation reports a role change", async () => {
    const { wrapper, fetcher, setServerRole } = await render(undefined, true);
    const board = wrapper.get('[data-test="handover-lanes"]').element;
    setServerRole("recruiter");
    await useCurrentUser().refreshMe();
    await flushPromises();
    expect(wrapper.get('[data-test="handover-lanes"]').element).not.toBe(board);
    expect(wrapper.findAll("button").some((b) => b.text() === "Select for offer")).toBe(false);
    expect(
      fetcher.mock.calls.filter(([url]) => url === "/api/rars/9/final-assessment")
    ).toHaveLength(2);
  });
  it("clears the old workspace when navigation changes the RAR", async () => {
    const { wrapper, router } = await render(undefined, true);
    await router.push("/hiring-decisions/not-a-rar");
    await flushPromises();
    expect(wrapper.find('[data-test="handover-lanes"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("A valid RAR is required.");
  });
  it("registers a recruiter-accessible canonical workspace", () => {
    expect(
      appRoutes().find((r) => r.path === "/hiring-decisions/:rarId")?.meta?.requiresPermission
    ).toBe("manage:applicants");
  });
  it("shows the three work areas and opens the deep-linked offer in place", async () => {
    const { wrapper, router } = await render();
    expect(wrapper.text()).toContain("Hiring decisions");
    expect(wrapper.find('[data-test="assessment-lane"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="positions-lane"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="candidate-detail"]').text()).toContain("Alex Example");
    expect(router.currentRoute.value.query.applicantId).toBe("42");
    expect(wrapper.get('[data-test="closed-offers"]').text()).toContain("Casey");
    expect(wrapper.findAll("textarea")).toHaveLength(1);
    expect(wrapper.text()).not.toContain("Candidate accepted");
  });
  it("lets recruiters compare published scores but never select a candidate", async () => {
    session("recruiter");
    const { wrapper } = await render("/hiring-decisions/9?applicantId=41");
    expect(wrapper.get('[data-test="candidate-detail"]').text()).toContain("Published question");
    expect(
      wrapper
        .findAll("button")
        .filter((b) => b.text() === "Select for offer" && !b.attributes("disabled"))
    ).toHaveLength(0);
  });
  it("selects for offer from inside the candidate card without opening or dragging that card", async () => {
    const { wrapper, router, fetcher } = await render();
    const action = wrapper.get(
      '[data-test="fa-41"] .applicant-card [data-test="card-actions"] button'
    );
    for (const key of ["Enter", " "]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      action.element.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    await action.trigger("dragstart");
    expect(wrapper.get('[data-test="fa-41"] .applicant-card').classes()).not.toContain("dragging");
    await action.trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query.applicantId).toBe("42");
    expect(wrapper.get('[data-test="candidate-detail"]').text()).toContain("Alex Example");
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    await button(
      wrapper.get('[role="dialog"]') as unknown as ReturnType<typeof mount>,
      "Confirm"
    ).trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="positions-lane"]').text()).toContain("Jamie");
  });
  it("lets the recruiter confirm a decline and immediately releases the position", async () => {
    session("recruiter");
    const { wrapper } = await render();
    await button(wrapper, "Candidate declined").trigger("click");
    await flushPromises();
    await button(
      wrapper.get('[role="dialog"]') as unknown as ReturnType<typeof mount>,
      "Confirm"
    ).trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="closed-offers"]').text()).toContain("Alex");
    expect(wrapper.get('[data-test="positions-lane"]').text()).not.toContain("Alex");
  });
  it("opens the selected candidate's recorded workflow history", async () => {
    const { wrapper, fetcher } = await render();
    await button(wrapper, "History").trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="candidate-detail"]').text()).toContain(
      "Moved from Final assessment to Offer"
    );
    expect(fetcher).toHaveBeenCalledWith("/api/applicants/42/history");
  });
  it("uses a focused mobile candidate view with a return to the board", async () => {
    viewport.desktop = false;
    const { wrapper } = await render();
    expect(wrapper.find('[data-test="handover-lanes"]').exists()).toBe(false);
    await button(wrapper, "Back to candidates").trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="handover-lanes"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="candidate-detail"]').exists()).toBe(false);
  });
});
