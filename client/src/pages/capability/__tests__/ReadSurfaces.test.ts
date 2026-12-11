import { afterEach, describe, expect, it, vi } from "vitest";
import Frameworks from "@/pages/capability/Frameworks.vue";
import Mobility from "@/pages/capability/Mobility.vue";
import MobilityInbox from "@/pages/capability/MobilityInbox.vue";
import Teams from "@/pages/capability/Teams.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { catalogue, context, framework, mountPage, press, response, teamSnapshot } from "./helpers";
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
describe("Workspace read surfaces - routing dependencies, not milestone I", () => {
  it("opens published expectations in a read-only dialog without requesting drafts", async () => {
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      path: "/capability/frameworks",
      routes: [
        {
          path: "/capability/frameworks",
          component: Frameworks,
          props: { readOnly: true },
        },
      ],
      fetch: (url) =>
        response(
          url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/scales/published")
              ? []
              : {
                  id: 40,
                  competencyId: 10,
                  revision: 1,
                  state: "published",
                  snapshot: framework,
                  version: 1,
                  publishedAt: "2026-11-01",
                }
        ),
    });
    await wrapper.get('[aria-label="Search qualifications"]').setValue("Engineer");
    await press(wrapper, "View expectations");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Published revision 1");
    expect(wrapper.text()).toContain("Own delivery end to end");
    const target = wrapper.get('input[aria-label="Expected proficiency · DELIVERY: Delivery"]');
    expect(target.element).toHaveProperty("value", "2");
    expect(target.attributes("readonly")).toBeDefined();
    for (const anchor of framework.criteria[0]!.anchors)
      if (anchor.rank !== framework.criteria[0]!.targetRank)
        expect(wrapper.text()).not.toContain(anchor.text);
    expect(wrapper.get("table").isVisible()).toBe(true);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      "/api/capability/catalogue",
      "/api/capability/frameworks/40",
    ]);
    wrapper.unmount();
  });
  it("shows unconfigured expectations in a dialog without fetching a framework", async () => {
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      path: "/capability/frameworks",
      routes: [
        {
          path: "/capability/frameworks",
          component: Frameworks,
          props: { readOnly: true },
        },
      ],
      fetch: (url) => response(url.endsWith("/catalogue") ? catalogue : []),
    });
    await wrapper.get('[aria-label="Search qualifications"]').setValue("Architect");
    await press(wrapper, "View expectations");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Expectations not configured");
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["/api/capability/catalogue"]);
    wrapper.unmount();
  });
  it("reads the real role catalogue with exact own recognition and no vacancy claim", async () => {
    const { wrapper } = await mountPage(Mobility, {
      fetch: (url) =>
        response(
          url.endsWith("/roles")
            ? [
                {
                  id: 9,
                  name: "ENG-1",
                  title: "Software role",
                  requiredQualification: {
                    id: 10,
                    name: "Engineer",
                    disciplineId: 5,
                    disciplineName: "Software",
                  },
                  readiness: { state: "not_recorded", requiredCompetencyId: 10 },
                  expectations: { state: "not_configured", framework: null },
                },
              ]
            : []
        ),
    });
    expect(wrapper.text()).toContain("Software role");
    expect(wrapper.text()).toContain("Not recorded");
    expect(wrapper.text()).toContain("not a vacancy");
    expect(wrapper.get("table").text()).toContain("Engineer");
    wrapper.unmount();
  });
  it("reads only authorised teams and their public coverage without private drill-down", async () => {
    const { wrapper, fetchMock } = await mountPage(Teams, {
      path: "/capability/teams/7",
      routes: [{ path: "/capability/teams/:teamId", component: Teams }],
      actor: { ...context, teamIds: [7] },
      fetch: (url) =>
        response(url.endsWith("/teams") ? [{ id: 7, name: "Product" }] : teamSnapshot),
    });
    expect(wrapper.text()).toContain("Product");
    expect(
      wrapper.get('[aria-label="Exact required qualification recognised: 4"]').get("strong").text()
    ).toBe("4");
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      "/api/capability/teams",
      "/api/capability/teams/7",
    ]);
    wrapper.unmount();
  });
  it("denies team and inbox routes without team or coordinator scope and without a broader fetch", async () => {
    for (const component of [Teams, MobilityInbox]) {
      const { wrapper, fetchMock } = await mountPage(component, { path: "/capability/teams/7" });
      expect(wrapper.text()).toContain(
        component === Teams ? "reporting or department scope" : "appointment"
      );
      expect(fetchMock).not.toHaveBeenCalled();
      wrapper.unmount();
    }
  });
  it("reads the coordinator inbox only through the explicit inbox scope", async () => {
    const { wrapper, fetchMock } = await mountPage(MobilityInbox, {
      actor: { ...context, mobilityCoordinator: true },
      fetch: () => response([]),
    });
    expect(wrapper.text()).toContain("No mobility interests");
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      "/api/capability/mobility/interests?scope=inbox",
    ]);
    wrapper.unmount();
  });
});
