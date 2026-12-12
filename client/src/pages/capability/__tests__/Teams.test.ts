import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import Teams from "../Teams.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { context, copy, mountPage, response, teamSnapshot } from "./helpers";

afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
async function page() {
  const team = copy(teamSnapshot);
  team.workflow.reviews.approved = { state: "band", lower: 5, upper: 9, unit: "reviews" };
  team.workflow.actions.acceptedTotal = { state: "suppressed", reason: "complementary" };
  return mountPage(Teams, {
    path: "/capability/teams/7",
    routes: [{ path: "/capability/teams/:teamId", component: Teams }],
    actor: { ...context, teamIds: [7] },
    fetch: (url) => response(url.endsWith("/teams") ? [team.team] : team),
  });
}

describe("Teams", () => {
  it("shows whole-team coverage and protects activity while retiring role comparisons", async () => {
    const { wrapper, fetchMock } = await page();
    expect(
      wrapper
        .get('select[aria-label="Team"]')
        .findAll("option")
        .map((o) => o.text())
    ).toEqual(["Product"]);
    expect(wrapper.get('[aria-label="Active employees: 8"]').get("strong").text()).toBe("8");
    expect(wrapper.get('[aria-label="No role assigned: 1"]').get("strong").text()).toBe("1");
    const activity = wrapper.get('[data-test="team-activity"]');
    expect(activity.text()).toContain("5–9 reviews");
    expect(activity.text()).toContain("Hidden for small groups");
    expect(activity.text()).toContain("Hidden for complementary protection");
    expect(wrapper.text()).not.toMatch(/benchmark|fixed current-role cohort|criterion aggregate/i);
    expect(wrapper.findAll('a[href*="reviews"]')).toHaveLength(0);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      "/api/capability/teams",
      "/api/capability/teams/7",
    ]);
    wrapper.unmount();
  });

  it("filters the recognition matrix and keeps selection context and totals independent", async () => {
    const { wrapper, fetchMock } = await page();
    const summary = wrapper.get(".capability-report-summary").text();
    const search = wrapper.get('input[aria-label="Search public recognition matrix"]');
    await search.setValue("Employee 8");
    expect(wrapper.get("tbody").findAll("tr")).toHaveLength(1);
    const button = wrapper.get('[data-cell="0-0"]');
    expect(button.attributes("aria-label")).toBe("Employee 8, Engineer, Not recorded");
    await button.trigger("keydown", { key: "Enter" });
    expect(wrapper.get('[data-test="qualification-context"]').text()).toContain(
      "Employee 8 · Engineer · Not recorded"
    );
    await search.setValue("ENG-1");
    expect(wrapper.get("tbody").findAll("tr")).toHaveLength(7);
    expect(wrapper.get('[data-test="qualification-context"]').text()).toContain(
      "Select a public qualification cell"
    );
    expect(wrapper.get(".capability-report-summary").text()).toBe(summary);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });
  it("discards obsolete route responses and clears old private results when appointment freshness fails", async () => {
    let resolveOld: ((response: Response) => void) | undefined;
    const newer = copy(teamSnapshot);
    newer.team = { id: 8, name: "Other team" };
    const { wrapper, router, capability, fetchMock } = await mountPage(Teams, {
      path: "/capability/teams/7",
      routes: [{ path: "/capability/teams/:teamId", component: Teams }],
      actor: { ...context, teamIds: [7, 8] },
      fetch: (url) =>
        url.endsWith("/teams/7")
          ? new Promise<Response>((resolve) => {
              resolveOld = resolve;
            })
          : response(
              url.endsWith("/teams")
                ? [
                    { id: 7, name: "Product" },
                    { id: 8, name: "Other team" },
                  ]
                : newer
            ),
    });
    expect(resolveOld).toBeTypeOf("function");
    await router.push("/capability/teams/8");
    await flushPromises();
    resolveOld?.(response(teamSnapshot));
    await flushPromises();
    const report = wrapper.get(".capability-report-summary").text();
    expect(report).toContain(newer.team.name);
    expect(report).not.toContain(teamSnapshot.team.name);
    capability.error.value = "Refresh failed";
    await flushPromises();
    expect(wrapper.find('[data-test="team-activity"]').exists()).toBe(false);
    await router.push("/capability/teams/999");
    await flushPromises();
    expect(fetchMock.mock.calls.some((c) => c[0] === "/api/capability/teams/999")).toBe(false);
    wrapper.unmount();
  });
});
