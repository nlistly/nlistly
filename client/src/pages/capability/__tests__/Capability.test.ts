import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import { flushPromises } from "@vue/test-utils";
import { adoptSession } from "@/composables/platform/useCurrentUser";
import { clearSession } from "@/composables/platform/useCurrentUser";
import Capability from "@/pages/capability/Capability.vue";
import { createRouter, createMemoryHistory } from "vue-router";
import { appRoutes } from "@/__tests__/appRoutes";
import { context, mountPage, response, session } from "./helpers";

afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
describe("Capability workspace", () => {
  it.each([
    ["ordinary user", "user", []],
    ["security manager", "manager", []],
    ["administrator", "admin", []],
    ["appointed team lead", "user", [7]],
  ] as const)("keeps team insight discovery scoped for %s", async (_name, role, teams) => {
    const { wrapper, fetchMock } = await mountPage(Capability, {
      path: "/capability/team",
      sessionRole: role,
      actor: { ...context, teamIds: [...teams] },
    });
    expect(wrapper.findAll('[to^="/capability/teams/"]')).toHaveLength(teams.length);
    expect(wrapper.text().includes("Team insights")).toBe(teams.length > 0);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/capability/context"]);
    wrapper.unmount();
  });

  it.each([
    ["/capability/me", "My Capability", "Development"],
    ["/capability/team", "My Team", "Assigned reviews"],
    ["/capability/discipline", "My Discipline", "Qualifications"],
  ])("renders %s as its own page without the workspace switcher", async (path, title, section) => {
    const { wrapper, fetchMock } = await mountPage(Capability, {
      path,
      actor: { ...context, teamIds: [7], disciplineIds: [5] },
    });
    expect(wrapper.text()).toContain(title);
    expect(wrapper.text()).toContain(section);
    expect(wrapper.find('[aria-label="Capability workspaces"]').exists()).toBe(false);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/capability/context"]);
    wrapper.unmount();
  });

  it("routes each workspace independently", async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
    await router.push("/capability");
    expect(router.currentRoute.value.path).toBe("/capability/me");
    for (const path of [
      "/capability/team",
      "/capability/skills",
      "/capability/discipline",
      "/capability/discipline/expectations",
      "/capability/discipline/qualifications",
      "/capability/discipline/exceptions",
    ]) {
      const resolved = router.resolve(path);
      expect(resolved.matched[0]?.path).toBe("/capability");
      expect(resolved.meta.requiresAuth).toBe(true);
    }
  });
  it("separates personal, manager and discipline work from settings", async () => {
    const { wrapper } = await mountPage(Capability, {
      path: "/capability/me",
      actor: { ...context, teamIds: [7], disciplineIds: [5], canManageSettings: true },
      sessionRole: "admin",
    });
    expect(wrapper.find('[aria-label="Capability workspaces"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("My Capability");
    expect(wrapper.text()).not.toContain("My Team");
    expect(wrapper.text()).not.toContain("My Discipline");
    expect(wrapper.text()).toContain("Skills & interests");
    expect(wrapper.find('[to="/capability/skills"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("Capability settings");
    expect(wrapper.text()).not.toContain("Benchmarks");
    expect(wrapper.find('[to="/capability/benchmarks"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Scale and authoring setup");
    wrapper.unmount();
  });
  it("does not show manual access controls while context is healthy", async () => {
    const { wrapper, fetchMock } = await mountPage(Capability);
    const labels = wrapper.findAll("button").map((button) => button.text().trim());
    expect(labels).not.toContain("Refresh access");
    expect(labels).not.toContain("Retry");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/capability/context"]);
    wrapper.unmount();
  });
  it("refreshes when the employee identity changes within the same account and security role", async () => {
    const { wrapper, fetchMock } = await mountPage(Capability);
    const base = {
      username: "manager",
      employeeId: 42,
      firstName: "Alex",
      lastName: "User",
      displayName: null,
      role: "manager" as const,
      preferredMode: null,
      preferredScheme: null,
    };
    adoptSession(base);
    await flushPromises();
    const before = fetchMock.mock.calls.length;
    adoptSession({ ...base, employeeId: 43 });
    await flushPromises();
    expect(fetchMock.mock.calls).toHaveLength(before + 1);
    adoptSession({ ...base, employeeId: 43 });
    await flushPromises();
    expect(fetchMock.mock.calls).toHaveLength(before + 1);
    wrapper.unmount();
  });
  it("does not refetch appointments merely because the shared auth snapshot is read again", async () => {
    const { wrapper, fetchMock } = await mountPage(Capability);
    adoptSession({
      username: "test",
      employeeId: 1,
      firstName: "Ada",
      lastName: "One",
      displayName: null,
      role: "user",
      preferredMode: null,
      preferredScheme: null,
    });
    await flushPromises();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/capability/context"]);
    wrapper.unmount();
  });
  it("refreshes appointments for a changed account without another auth read", async () => {
    const { wrapper, fetchMock } = await mountPage(Capability);
    adoptSession({
      username: "manager",
      employeeId: 42,
      firstName: "Alex",
      lastName: "User",
      displayName: null,
      role: "manager",
      preferredMode: null,
      preferredScheme: null,
    });
    await flushPromises();
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/capability/context")).toHaveLength(
      2
    );
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/auth/me")).toBe(false);
    wrapper.unmount();
  });
  it.each([
    ["subject", [], false, false],
    ["baseline reviewer", [], false, false],
    ["baseline discipline lead", [], false, false],
    ["unrelated user", [], false, false],
    ["security manager", [], false, false],
    ["appointed team lead", [7], false, false],
    ["appointed coordinator", [], true, false],
    ["unassigned administrator", [], false, true],
  ] as const)(
    "shows only current appointment controls for %s",
    async (_name, teams, coordinator, admin) => {
      const { wrapper, fetchMock } = await mountPage(Capability, {
        path: "/capability/mobility",
        sessionRole: admin ? "admin" : _name === "security manager" ? "manager" : "user",
        actor: {
          ...context,
          teamIds: [...teams],
          mobilityCoordinator: coordinator,
          canManageSettings: admin,
        },
      });
      expect(wrapper.find('[aria-label="Capability workspaces"]').exists()).toBe(false);
      expect(wrapper.text().includes("Coordinator inbox")).toBe(coordinator);
      expect(wrapper.text()).not.toContain("Capability settings");
      expect(wrapper.text()).not.toContain("Approve review");
      expect(fetchMock.mock.calls.some(([url]) => url.includes("/reviews/"))).toBe(false);
      wrapper.unmount();
    }
  );
  it.each(["roleless", "invalid role", "disabled assignee"])(
    "offers no workspace controls after module denial for %s",
    async () => {
      const { wrapper } = await mountPage(Capability, {
        fetch: () =>
          response({ code: "capability_access_denied", error: "Capability access denied" }, 403),
      });
      for (const label of [
        "My Capability",
        "Reviews",
        "My Team",
        "Coordinator inbox",
        "Expectations",
      ])
        expect(wrapper.text()).not.toContain(label);
      expect(wrapper.text()).toContain("Capability access denied");
      wrapper.unmount();
    }
  );
  it("retains the mounted child form when refreshing appointment context fails", async () => {
    let failed = false;
    const { wrapper } = await mountPage(Capability, {
      routes: [
        {
          path: "/capability",
          component: Capability,
          children: [
            {
              path: "development",
              component: defineComponent({ template: '<input aria-label="Workspace note"/>' }),
            },
          ],
        },
      ],
      fetch: () =>
        failed ? response({ error: "Appointment refresh unavailable" }, 503) : response(context),
    });
    await wrapper.get('[aria-label="Workspace note"]').setValue("Retain entered work");
    failed = true;
    session(1, "manager");
    await flushPromises();
    expect(wrapper.text()).toContain("Appointment refresh unavailable");
    expect((wrapper.get('[aria-label="Workspace note"]').element as HTMLInputElement).value).toBe(
      "Retain entered work"
    );
    failed = false;
    session(1, "user");
    await flushPromises();
    expect(wrapper.text()).not.toContain("Appointment refresh unavailable");
    expect((wrapper.get('[aria-label="Workspace note"]').element as HTMLInputElement).value).toBe(
      "Retain entered work"
    );
    wrapper.unmount();
  });
  it("loads role-aware workspace sections without another session fetch", async () => {
    const { wrapper, fetchMock } = await mountPage(Capability, {
      path: "/capability/mobility",
      actor: { ...context, teamIds: [7], mobilityCoordinator: true },
    });
    for (const title of ["My Capability", "My reviews", "Role pathways", "Expectations"])
      expect(wrapper.text()).toContain(title);
    expect(wrapper.find('[to="/capability/mobility/inbox"]').exists()).toBe(true);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["/api/capability/context"]);
    wrapper.unmount();
  });
  it("does not infer team or coordinator authority from a security tier", async () => {
    const { wrapper } = await mountPage(Capability);
    expect(wrapper.text()).not.toContain("My team");
    expect(wrapper.text()).not.toContain("Coordinator inbox");
    wrapper.unmount();
  });
  it("keeps context failures separate and retries the current appointment scope", async () => {
    let failed = true;
    const { wrapper } = await mountPage(Capability, {
      fetch: () =>
        failed
          ? response({ error: "Appointments unavailable" }, 503)
          : response({ ...context, teamIds: [7] }),
    });
    expect(wrapper.text()).toContain("Appointments unavailable");
    failed = false;
    session(1, "manager");
    await flushPromises();
    expect(wrapper.text()).toContain("My Capability");
    expect(wrapper.text()).not.toContain("Appointments unavailable");
    wrapper.unmount();
  });
  it("refreshes context when entering a nested section without reloading the session", async () => {
    const { wrapper, router, fetchMock } = await mountPage(Capability, {
      routes: [
        {
          path: "/capability",
          component: Capability,
          children: [
            { path: ":section", component: defineComponent({ template: "<p>Section</p>" }) },
          ],
        },
      ],
    });
    await router.push("/capability/reviews");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock.mock.calls.filter((c) => c[0] === "/api/capability/context")).toHaveLength(2);
    expect(fetchMock.mock.calls.some((c) => c[0] === "/api/auth/me")).toBe(false);
    wrapper.unmount();
  });
});
