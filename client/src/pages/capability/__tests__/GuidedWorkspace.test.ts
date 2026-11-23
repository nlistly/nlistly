import { afterEach, describe, expect, it, vi } from "vitest";
import ReviewDetail from "../ReviewDetail.vue";
import Reviews from "../Reviews.vue";
import CapabilityGovernance from "@/components/capability/CapabilityGovernance.vue";
import MyDevelopment from "../MyDevelopment.vue";
import { flushPromises } from "@vue/test-utils";
import { clearSession } from "@/composables/platform/useCurrentUser";
import {
  catalogue,
  context,
  copy,
  detail,
  development,
  framework,
  mountPage,
  press,
  response,
} from "./helpers";

vi.mock("@/components/recruitment/ReportChart.vue", async () => ({
  default: (await import("./helpers")).assessmentChartStub,
}));

afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
describe("Guided review workspace", () => {
  it.each([
    [2, "/capability/team", "Back to assigned reviews"],
    [3, "/capability/discipline", "Back to review decisions"],
  ])(
    "returns participant %s to their own workspace from a saved review link",
    async (employeeId, destination, label) => {
      const { wrapper } = await mountPage(ReviewDetail, {
        path: "/capability/reviews/50",
        actor: { ...context, employeeId: Number(employeeId), disciplineIds: [5] },
        fetch: (url) => response(url.endsWith("/actions") ? [] : detail),
      });
      expect(wrapper.find(`[to="${destination}"]`).text()).toBe(label);
    }
  );
  it("uses an in-app discard gate and retains evidence when navigation is cancelled", async () => {
    const { wrapper, router } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes: [
        { path: "/capability/reviews/:id", component: ReviewDetail },
        { path: "/elsewhere", component: { template: "<p>Elsewhere</p>" } },
      ],
      fetch: (url) => response(url.endsWith("/actions") ? [] : detail),
    });
    await wrapper
      .get('[aria-label="Self narrative for DELIVERY: Delivery"]')
      .setValue("Retain this evidence");
    const navigating = router.push("/elsewhere");
    await flushPromises();
    expect(wrapper.get('[role="dialog"]').text()).toContain("Discard unsaved review changes?");
    await press(wrapper, "Cancel");
    await navigating;
    expect(router.currentRoute.value.path).toBe("/capability/reviews/50");
    expect(
      wrapper.get('[aria-label="Self narrative for DELIVERY: Delivery"]').element
    ).toHaveProperty("value", "Retain this evidence");
    wrapper.unmount();
  });
  it("shows compact target gaps and makes completed actions recoverable through status", async () => {
    const own = copy(development);
    own.targets.push({
      id: 60,
      employeeId: 1,
      competencyId: 10,
      state: "active",
      targetDate: null,
      version: 1,
      expectations: {
        state: "configured",
        framework: { id: 40, revision: 1, snapshot: framework, publishedAt: "2026-11-01" },
      },
      gaps: [],
    });
    own.actions.push({
      id: 70,
      employeeId: 1,
      careerTargetId: null,
      criterionId: null,
      reviewId: null,
      proposedByEmployeeId: 1,
      title: "Finished practice",
      description: "",
      dueDate: null,
      state: "completed",
      completedAt: "2026-11-08",
      version: 1,
    });
    const { wrapper } = await mountPage(MyDevelopment, {
      fetch: (url) => response(url.endsWith("/catalogue") ? catalogue : own),
    });
    expect(wrapper.get('[data-test="target-evidence"]').find("details").exists()).toBe(false);
    expect(wrapper.get('[aria-label="Competency gaps"]').text()).toContain("Not assessed");
    expect(wrapper.text()).not.toContain("Finished practice");
    expect(wrapper.text()).toContain("1 completed or closed");
    await wrapper.get('[aria-label="Action status"]').setValue("1");
    expect(wrapper.text()).toContain("Finished practice");
    wrapper.unmount();
  });
  it("separates discipline tools from reviews without inferring appointment from security tier", async () => {
    const lead = await mountPage(CapabilityGovernance, {
      path: "/capability/discipline/exceptions",
      actor: { ...context, disciplineIds: [5] },
      fetch: (url) => response(url.endsWith("/catalogue") ? catalogue : []),
    });
    expect(lead.wrapper.text()).toContain("Assignment exception decisions");
    expect(lead.fetchMock.mock.calls.map(([url]) => url)).toEqual(
      expect.arrayContaining(["/api/capability/assignment-exceptions"])
    );
    expect(lead.fetchMock.mock.calls.some(([url]) => url === "/api/capability/reviews")).toBe(
      false
    );
    lead.wrapper.unmount();
    const admin = await mountPage(Reviews, { sessionRole: "admin", fetch: () => response([]) });
    expect(admin.wrapper.find('[data-test="lead-tools"]').exists()).toBe(false);
    admin.wrapper.unmount();
  });
  it("shows live submission readiness and a route back to the review queue", async () => {
    const { wrapper } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      fetch: (url) => response(url.endsWith("/actions") ? [] : detail),
    });
    expect(wrapper.get('[data-test="assessment-progress"]').text()).toContain(
      "0 of 1 criteria ready"
    );
    expect(wrapper.find('[to="/capability/reviews"]').exists()).toBe(true);
    await wrapper.get('[aria-label="Self proficiency for DELIVERY: Delivery"]').setValue("1");
    expect(wrapper.get('[data-test="assessment-progress"]').text()).toContain("0 of 1");
    await wrapper
      .get('[aria-label="Self narrative for DELIVERY: Delivery"]')
      .setValue("A specific example");
    expect(wrapper.get('[data-test="assessment-progress"]').text()).toContain(
      "1 of 1 criteria ready"
    );
    expect(wrapper.get('[data-test="review-stages"]').text()).toContain("Self assessment");
    wrapper.unmount();
  });
});
