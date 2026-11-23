import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, ref } from "vue";
import AssignmentExceptionDialog from "@/components/capability/AssignmentExceptionDialog.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { mountPage, press, response, writes } from "@/pages/capability/__tests__/helpers";
const exception = {
  id: 80,
  employeeId: 2,
  startingRoleId: 1,
  startingRoleRevision: 3,
  targetRoleId: 9,
  requiredCompetencyId: 10,
  requiredCompetencyRevision: 4,
  requestedByEmployeeId: 1,
  requestedByName: "test",
  requestReason: "Cover rotation",
  state: "pending",
  decidedByEmployeeId: null,
  decidedByName: null,
  decisionReason: null,
  approvedAt: null,
  consumedAt: null,
  createdAt: "2026-11-01",
  updatedAt: "2026-11-01",
  version: 7,
};
const harness = defineComponent({
  components: { AssignmentExceptionDialog },
  setup() {
    return {
      approved: ref<number | null>(null),
      employee: { id: 2, roleId: 1, securityRole: "user", firstName: "Subject", lastName: "Two" },
      targetRole: { id: 9, name: "Target role", competencyId: 10 },
    };
  },
  template:
    '<AssignmentExceptionDialog :model-value="true" :employee="employee" :target-role="targetRole" @approved="approved=$event.id"/><p data-approved>{{approved}}</p>',
});
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
describe("Explicit assignment exceptions", () => {
  it("keeps withdrawal bound to employee ID after the account/display label changes", async () => {
    const { wrapper, fetchMock } = await mountPage(harness, {
      sessionRole: "admin",
      fetch: (_url, init) =>
        response(
          init?.method === "POST"
            ? { ...exception, state: "withdrawn", version: 8 }
            : [{ ...exception, requestedByName: "Renamed employee" }]
        ),
    });
    expect(wrapper.text()).toContain("Renamed employee");
    await press(wrapper, "Withdraw exception");
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/capability/assignment-exceptions/80/withdraw",
        method: "POST",
        body: { version: 7 },
      },
    ]);
    wrapper.unmount();
  });
  it("never grants withdrawal from a matching legacy display snapshot", async () => {
    const { wrapper, fetchMock } = await mountPage(harness, {
      sessionRole: "admin",
      fetch: () =>
        response([{ ...exception, requestedByEmployeeId: null, requestedByName: "test" }]),
    });
    expect(wrapper.text()).toContain("Requested by test");
    expect(wrapper.findAll("button").some((button) => button.text() === "Withdraw exception")).toBe(
      false
    );
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
  it("waits for approved exception before saving an unrecognised role assignment", async () => {
    let state = "none";
    const { wrapper, fetchMock } = await mountPage(harness, {
      sessionRole: "admin",
      fetch: (_url, init) => {
        if (init?.method === "POST") {
          state = "pending";
          return response(exception);
        }
        return response(state === "none" ? [] : [{ ...exception, state }]);
      },
    });
    await wrapper
      .find('input[aria-label="Assignment exception reason"]')
      .setValue("Cover rotation");
    await press(wrapper, "Request discipline lead approval");
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/capability/assignment-exceptions",
        method: "POST",
        body: { employeeId: 2, targetRoleId: 9, reason: "Cover rotation" },
      },
    ]);
    expect(wrapper.find("[data-approved]").text()).toBe("");
    expect(wrapper.text()).toContain("pending");
    state = "approved";
    await press(wrapper, "Refresh exception status");
    await press(wrapper, "Use approved exception");
    expect(wrapper.find("[data-approved]").text()).toBe("80");
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/employees"))).toBe(false);
    wrapper.unmount();
  });
  it("does not duplicate a successful request when its follow-up status read fails", async () => {
    let created = false,
      fail = true;
    const { wrapper, fetchMock } = await mountPage(harness, {
      sessionRole: "admin",
      fetch: (_url, init) => {
        if (init?.method === "POST") {
          created = true;
          return response(exception);
        }
        return created && fail
          ? response(
              { error: "Status temporarily unavailable", code: "capability_unavailable" },
              500
            )
          : response(created ? [exception] : []);
      },
    });
    await wrapper
      .find('input[aria-label="Assignment exception reason"]')
      .setValue("Cover rotation");
    await press(wrapper, "Request discipline lead approval");
    expect(wrapper.text()).toContain("Status temporarily unavailable");
    expect(writes(fetchMock)).toHaveLength(1);
    fail = false;
    await press(wrapper, "Refresh exception status");
    expect(writes(fetchMock)).toHaveLength(1);
    wrapper.unmount();
  });
  it("withdraws only with the stored exception version and preserves the failed request reason", async () => {
    const { wrapper, fetchMock } = await mountPage(harness, {
      sessionRole: "admin",
      fetch: (_url, init) =>
        init?.method === "POST"
          ? response({ error: "Approval changed", code: "stale_version" }, 409)
          : response([exception]),
    });
    await press(wrapper, "Withdraw exception");
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/capability/assignment-exceptions/80/withdraw",
        method: "POST",
        body: { version: 7 },
      },
    ]);
    expect(wrapper.find('[role="dialog"]').text()).toContain("Approval changed");
    expect(wrapper.text()).toContain("Cover rotation");
    wrapper.unmount();
  });
});
