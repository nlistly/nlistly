import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import Teams from "../Teams.vue";
import { useTheme } from "@/composables/platform/useTheme";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { analyticalTeam } from "./analyticsFixtures";
import { context, copy, mountPage, response } from "./helpers";
vi.mock("@/components/recruitment/ReportChart.vue", () => ({
  default: {
    props: ["id", "empty", "option"],
    template:
      '<div data-chart :data-id="id" :data-empty="empty" :data-option="JSON.stringify(option)" />',
  },
}));
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
  document.querySelector("[data-test=chart-theme-scope]")?.remove();
});
async function page(protectedData = false) {
  return mountPage(Teams, {
    path: "/capability/teams/7",
    routes: [{ path: "/capability/teams/:teamId", component: Teams }],
    actor: { ...context, teamIds: [7] },
    fetch: (url) =>
      response(
        url.endsWith("/teams") ? [{ id: 7, name: "Product" }] : analyticalTeam(protectedData)
      ),
  });
}
describe("Teams", () => {
  it("shows teams containing direct reports, includes the whole team, and keeps private reviews separate", async () => {
    const { wrapper, fetchMock } = await page(true);
    expect(wrapper.text()).toContain("Everyone in teams containing a direct report");
    expect(wrapper.text()).toContain("not only your own reports");
    expect(wrapper.text()).toContain("Hidden for complementary protection");
    expect(wrapper.text()).toContain("Active employees: 47");
    expect(wrapper.text()).toContain("No role assigned: 1");
    expect(
      wrapper
        .get('select[aria-label="Team with direct reports"]')
        .findAll("option")
        .map((o) => o.text())
    ).toEqual(["Product"]);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      "/api/capability/teams",
      "/api/capability/teams/7",
    ]);
    expect(wrapper.findAll('a[href*="reviews"]')).toHaveLength(0);
    wrapper.unmount();
  });
  it("puts data quality priorities and charts before expandable exploration", async () => {
    const { wrapper, fetchMock } = await page();
    const html = wrapper.html();
    expect(html.indexOf("data-quality")).toBeLessThan(html.indexOf("priority-insights"));
    expect(html.indexOf("priority-insights")).toBeLessThan(html.indexOf("data-chart"));
    expect(html.indexOf("data-chart")).toBeLessThan(html.indexOf('data-test="exploration"'));
    expect(wrapper.get('details[data-test="exploration"]').attributes("open")).toBeUndefined();
    expect(wrapper.text()).toContain("Whole current active team");
    expect(wrapper.text()).toContain("Fixed current-role cohort");
    await wrapper.get('select[aria-label="Fixed current-role cohort"]').setValue("1");
    expect(wrapper.text()).toContain("Benchmark not configured");
    expect(wrapper.findAll('[data-chart][data-empty="true"]')).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });
  it("keeps public search independent of private denominator and exposes only selected safe context", async () => {
    const { wrapper, fetchMock } = await page();
    const before = wrapper.get('[data-test="data-quality"]').text();
    const chart = wrapper.get("[data-chart]").attributes("data-option");
    await wrapper
      .get('input[aria-label="Search public recognition matrix"]')
      .setValue("Employee 8");
    expect(wrapper.get('[data-test="data-quality"]').text()).toBe(before);
    expect(wrapper.get("[data-chart]").attributes("data-option")).toBe(chart);
    const criterion = wrapper.findAll("button").find((b) => b.text().includes("DEL: Delivery"))!;
    await criterion.trigger("click");
    expect(wrapper.get('[data-test="criterion-context"]').text()).toContain(
      "Own delivery end to end"
    );
    expect(wrapper.get('[data-test="criterion-context"]').text()).toContain("15–19 employees");
    await wrapper.get('select[aria-label="Criterion (projected entries only)"]').setValue("1");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });
  it("rekeys chart options from the active Vuetify light/dark scope without another team read", async () => {
    const scope = document.createElement("div");
    scope.className = "v-application";
    scope.dataset.test = "chart-theme-scope";
    document.body.appendChild(scope);
    const { wrapper, fetchMock } = await page();
    const theme = useTheme();
    for (const [index, mode] of (["dark", "light"] as const).entries()) {
      scope.style.setProperty("--v-theme-primary", `${index}, 20, 30`);
      theme.setMode(mode);
      await flushPromises();
      const option = JSON.parse(wrapper.get("[data-chart]").attributes("data-option")!) as {
        series: Array<{ itemStyle: { color: string } }>;
      };
      expect(option.series[0]!.itemStyle.color).toBe(`rgb(${index}, 20, 30)`);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });
  it("discards obsolete route responses and clears old private results when appointment freshness fails", async () => {
    let resolveOld: ((response: Response) => void) | undefined;
    const newer = copy(analyticalTeam());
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
    await router.push("/capability/teams/8");
    await flushPromises();
    resolveOld?.(response(analyticalTeam()));
    await flushPromises();
    expect(wrapper.text()).toContain("Other team · Team 8");
    expect(wrapper.text()).not.toContain("Product · Team 7");
    capability.error.value = "Refresh failed";
    await flushPromises();
    expect(wrapper.find('[data-test="data-quality"]').exists()).toBe(false);
    await router.push("/capability/teams/999");
    await flushPromises();
    expect(fetchMock.mock.calls.some((c) => c[0] === "/api/capability/teams/999")).toBe(false);
    wrapper.unmount();
  });
});
