import { afterEach, describe, expect, it, vi } from "vitest";
import Reviews from "@/pages/capability/Reviews.vue";
import CapabilityGovernance from "@/components/capability/CapabilityGovernance.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { catalogue, context, mountPage, press, response, session, summary } from "./helpers";
import { flushPromises } from "@vue/test-utils";
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
describe("Review queues", () => {
  it("shows pending exception decisions to an appointed user-tier lead without opening a disclosure", async () => {
    const pending = {
      id: 80,
      employeeId: 7,
      requestedByEmployeeId: 6,
      requiredCompetencyId: 10,
      targetRoleId: 2,
      state: "pending",
      requestReason: "Cover rotation",
      version: 1,
    };
    const { wrapper, fetchMock } = await mountPage(CapabilityGovernance, {
      path: "/capability/discipline/exceptions",
      actor: { ...context, disciplineIds: [5] },
      sessionRole: "user",
      fetch: (url) =>
        response(
          url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/assignment-exceptions")
              ? [pending]
              : []
        ),
    });
    expect(wrapper.find("details").exists()).toBe(false);
    expect(wrapper.text()).toContain("Assignment exception decisions");
    expect(wrapper.text()).toContain(
      "Existing assignment requests remain reviewable. Manager and administrator job-role changes do not require an exception."
    );
    expect(wrapper.text()).toContain("Cover rotation");
    await press(wrapper, "Decide exception");
    for (const label of ["Approve exception", "Decline exception"]) {
      const control = wrapper.findAll("button").find((b) => b.text() === label)!;
      expect(control.exists()).toBe(true);
      expect(control.attributes("disabled")).toBeUndefined();
    }
    expect(
      fetchMock.mock.calls.some(([url]) => url === "/api/capability/assignment-exceptions")
    ).toBe(true);
    expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(
      true
    );
    wrapper.unmount();
  });
  it.each(["admin", "manager", "user"] as const)(
    "does not mount discipline governance for an unappointed %s",
    async (sessionRole) => {
      const { wrapper, fetchMock } = await mountPage(Reviews, {
        sessionRole,
        fetch: () => response([]),
      });
      expect(wrapper.find('[data-test="lead-tools"]').exists()).toBe(false);
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/capability/reviews"]);
      wrapper.unmount();
    }
  );
  it("filters own reviews by authoritative context despite a stale auth snapshot", async () => {
    const { wrapper } = await mountPage(Reviews, { fetch: () => response([summary]) });
    session(99, "user");
    await flushPromises();
    await wrapper.get('[aria-label="Review view"]').setValue("3");
    expect(wrapper.find('[to="/capability/reviews/50"]').exists()).toBe(true);
    wrapper.unmount();
  });
  it("shows own assigned and lead-routing review summaries without draft leakage", async () => {
    const rows = [
      {
        ...summary,
        competencyName: "Own Engineer",
        privateDraft: "DO NOT RENDER",
        decisionReason: "PRIVATE DECISION",
      },
      {
        ...summary,
        id: 51,
        employeeId: 4,
        reviewerEmployeeId: 1,
        competencyName: "Assigned Engineer",
        state: "self_submitted",
        nextActor: "reviewer",
      },
      {
        ...summary,
        id: 52,
        employeeId: 5,
        approverEmployeeId: 1,
        competencyName: "Lead Engineer",
        routingBlockers: ["line_manager_missing"],
        nextActor: "routing",
      },
    ];
    const { wrapper, router, fetchMock } = await mountPage(Reviews, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url) =>
        response(url.endsWith("/catalogue") ? catalogue : url.endsWith("/reviews") ? rows : []),
    });
    for (const title of ["Own Engineer", "Employee", "Status", "Next step"])
      expect(wrapper.text()).toContain(title);
    expect(wrapper.text()).not.toContain("DO NOT RENDER");
    expect(wrapper.text()).not.toContain("PRIVATE DECISION");
    expect(wrapper.find('[to="/capability/reviews/52"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("Own Engineer");
    expect(wrapper.text()).not.toContain("Assigned Engineer");
    await router.push("/capability/team");
    await flushPromises();
    expect(wrapper.text()).toContain("Assigned Engineer");
    expect(wrapper.text()).not.toContain("Own Engineer");
    await router.push("/capability/discipline");
    await flushPromises();
    expect(wrapper.text()).toContain("Lead Engineer");
    expect(wrapper.text()).toContain("Line manager missing");
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      "/api/capability/reviews",
      "/api/capability/reviews",
      "/api/capability/reviews",
    ]);
    expect(fetchMock.mock.calls.some(([url]) => /\/reviews\/\d+/.test(url))).toBe(false);
    wrapper.unmount();
  });
  it("filters by qualification and structural status without requesting broader evidence", async () => {
    const { wrapper } = await mountPage(Reviews, {
      fetch: () =>
        response([
          { ...summary, competencyName: "Engineer" },
          { ...summary, id: 51, competencyName: "Architect", state: "approved", nextActor: null },
        ]),
    });
    await wrapper.get('[aria-label="Search reviews"]').setValue("Architect");
    await wrapper.get('[aria-label="Review view"]').setValue("3");
    expect(wrapper.text()).toContain("Architect");
    expect(wrapper.find('[to="/capability/reviews/50"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Review status"]').setValue("1");
    expect(wrapper.text()).toContain("No reviews match your filters");
    await press(wrapper, "Clear filters");
    expect(wrapper.find('[to="/capability/reviews/50"]').exists()).toBe(true);
    wrapper.unmount();
  });
  it("recovers a queue failure on workspace navigation and distinguishes an empty authorised queue", async () => {
    let fail = true;
    const { wrapper, router } = await mountPage(Reviews, {
      fetch: () => (fail ? response({ error: "Queue unavailable" }, 503) : response([])),
    });
    expect(wrapper.text()).toContain("Queue unavailable");
    fail = false;
    await router.push("/capability/team");
    await flushPromises();
    expect(wrapper.text()).not.toContain("Queue unavailable");
    expect(wrapper.text()).toContain("Nothing needs your attention right now");
    wrapper.unmount();
  });
});
