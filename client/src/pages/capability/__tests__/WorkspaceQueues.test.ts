import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { clearSession } from "@/composables/platform/useCurrentUser";
import Reviews from "../Reviews.vue";
import CapabilityGovernance from "@/components/capability/CapabilityGovernance.vue";
import { catalogue, context, mountPage, response, summary } from "./helpers";

const rows = [
  { ...summary, competencyName: "My draft" },
  {
    ...summary,
    id: 51,
    employeeId: 4,
    reviewerEmployeeId: 1,
    competencyName: "Ready to assess",
    state: "self_submitted",
    nextActor: "reviewer",
  },
  {
    ...summary,
    id: 52,
    employeeId: 5,
    approverEmployeeId: 1,
    competencyName: "Ready to decide",
    state: "reviewer_submitted",
    nextActor: "approver",
  },
  {
    ...summary,
    id: 53,
    employeeId: 6,
    reviewerEmployeeId: 1,
    competencyName: "Waiting for self assessment",
  },
  {
    ...summary,
    id: 54,
    employeeId: 7,
    approverEmployeeId: 1,
    competencyName: "Routing needs help",
    nextActor: "routing",
    routingBlockers: ["line_manager_missing"],
  },
  {
    ...summary,
    id: 55,
    employeeId: 8,
    reviewerEmployeeId: 1,
    competencyName: "Completed assessment",
    state: "approved",
    nextActor: null,
  },
];
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

describe("Task-first role queues", () => {
  it.each(["qualifications", "exceptions"])(
    "loads only the selected discipline tools on %s",
    async (view) => {
      const { wrapper, fetchMock } = await mountPage(CapabilityGovernance, {
        path: `/capability/discipline/${view}`,
        actor: { ...context, disciplineIds: [5] },
        fetch: (url) => response(url.endsWith("/catalogue") ? catalogue : []),
      });
      expect(wrapper.text().includes("Assignment exception decisions")).toBe(view === "exceptions");
      expect(wrapper.text().includes("Recognised qualifications")).toBe(view === "qualifications");
      expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/assignment-exceptions"))).toBe(
        view === "exceptions"
      );
      expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/disciplines/5/awards"))).toBe(
        view === "qualifications"
      );
    }
  );
  it.each([
    ["/capability/reviews", ["My draft"], "Continue self-assessment"],
    ["/capability/team", ["Ready to assess"], "Assess review"],
    ["/capability/discipline", ["Ready to decide", "Routing needs help"], "Make decision"],
  ])("opens only the current role's next actions at %s", async (path, names, action) => {
    const { wrapper, fetchMock } = await mountPage(Reviews, {
      path: String(path),
      actor: { ...context, teamIds: [7], disciplineIds: [5] },
      fetch: () => response(rows.map((row) => ({ ...row, privateDraft: "DO NOT DISCLOSE" }))),
    });
    const table = wrapper.get("table");
    for (const row of rows)
      expect(table.text().includes(row.competencyName)).toBe(names.includes(row.competencyName));
    expect(table.text()).toContain(action);
    expect(wrapper.find('[aria-label="Review queue"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("DO NOT DISCLOSE");
    expect(wrapper.find('[data-test="lead-tools"]').exists()).toBe(false);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/capability/reviews"]);
  });

  it("keeps waiting and completed assigned reviews in their own views, including for former managers", async () => {
    const { wrapper } = await mountPage(Reviews, {
      path: "/capability/team",
      fetch: () => response(rows),
    });
    expect(wrapper.text()).toContain("Ready to assess");
    await wrapper.get('[aria-label="Review view"]').setValue("1");
    expect(wrapper.text()).toContain("Waiting for self assessment");
    expect(wrapper.text()).not.toContain("Completed assessment");
    await wrapper.get('[aria-label="Review view"]').setValue("2");
    expect(wrapper.text()).toContain("Completed assessment");
    expect(wrapper.text()).not.toContain("Ready to assess");
    expect(wrapper.find('[to="/capability/reviews/55?workspace=manager"]').exists()).toBe(true);
  });

  it("clears a queue on context failure and ignores an obsolete response after scope changes", async () => {
    let resolve!: (value: Response) => void;
    const { wrapper, capability } = await mountPage(Reviews, {
      path: "/capability/team",
      fetch: () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    });
    capability.error.value = "Access refresh unavailable";
    await flushPromises();
    resolve(response(rows));
    await flushPromises();
    expect(wrapper.text()).not.toContain("Ready to assess");
    expect(wrapper.text()).toContain("Refresh capability access");
  });
});
