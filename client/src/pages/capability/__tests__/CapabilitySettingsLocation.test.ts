import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import { defaultMenuSettings, hasPermission, MENU_PAGES, visibleMenu } from "@nlistly/shared";
import { appRoutes } from "@/__tests__/appRoutes";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { resolveGuardDecision } from "@/lib/platform/authGuard";
import Capability from "@/pages/capability/Capability.vue";
import CapabilitySettings from "@/pages/capability/CapabilitySettings.vue";
import CapabilityAppointments from "@/components/capability/CapabilityAppointments.vue";
import { context, mountPage, response, writes } from "./helpers";

afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

describe("Capability settings in administration", () => {
  it("provides current appointment context and links to the canonical discipline editor", async () => {
    const actor = { ...context, canManageSettings: true };
    const { wrapper, router, fetchMock } = await mountPage(CapabilitySettings, {
      path: "/admin/capability",
      sessionRole: "admin",
      actor,
      routes: appRoutes({
        "/admin/capability": CapabilitySettings,
        "/admin/capability/": CapabilityAppointments,
      }),
      fetch: (url) => {
        if (url === "/api/capability/context") return response(actor);
        if (url === "/api/employees/discipline-lead-options")
          return response([
            { disciplineId: 5, name: "Software", leadEmployeeId: 2, leadName: "Morgan Lead" },
          ]);
        if (url === "/api/capability/appointments")
          return response({
            disciplineLeads: [{ disciplineId: 5, employeeId: 2 }],
            teamLeads: [],
            mobilityCoordinatorIds: [],
            mobilityCoordinators: [],
          });
        if (url === "/api/capability/scales") return response([]);
        throw new Error(`Unexpected settings request: ${url}`);
      },
    });
    expect(router.currentRoute.value.path).toBe("/admin/capability");
    expect(wrapper.find('[aria-label="Capability workspaces"]').exists()).toBe(false);
    expect(wrapper.get('[aria-label="Capability settings sections"]').text()).not.toContain(
      "Role benchmarks"
    );
    expect(wrapper.get('[aria-label="Capability settings sections"]').text()).toContain(
      "Skills catalogue"
    );
    expect(wrapper.find('[to="/admin/capability/skills"]').exists()).toBe(true);
    expect(wrapper.find('[to="/admin/capability"]').exists()).toBe(true);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/context"))).toHaveLength(1);
    expect(wrapper.get('[data-test="discipline-lead-summary"]').text()).toContain("Software");
    expect(wrapper.get('[data-test="discipline-lead-summary"]').text()).toContain("Morgan Lead");
    expect(wrapper.get('a[href="/admin/roles"]').text()).toContain("Roles & permissions");
    expect(wrapper.find('[aria-label="Lead · Software"]').exists()).toBe(false);
    expect(writes(fetchMock)).toEqual([]);
  });

  it.each(["manager", "recruiter", "user"] as const)(
    "does not mount settings or read their context for a %s",
    async (sessionRole) => {
      const { wrapper, fetchMock } = await mountPage(CapabilitySettings, {
        path: "/admin/capability",
        sessionRole,
      });
      expect(wrapper.text()).toContain("Settings administration authority is required");
      expect(wrapper.find('[aria-label="Capability settings sections"]').exists()).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );
  it("registers its own admin-only page outside the Capability shell", () => {
    const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
    for (const path of ["/admin/capability", "/admin/capability/skills"]) {
      const route = router.resolve(path);
      expect(route.matched[0]?.path).toBe("/admin/capability");
      expect(route.matched.some((record) => record.path === "/capability")).toBe(false);
      expect(route.meta).toMatchObject({
        requiresAuth: true,
        requiresPermission: "manage:settings",
      });
      for (const role of ["admin", "manager", "recruiter", "user", null] as const)
        expect(resolveGuardDecision({ role, firstName: "Ada" }, false, route.meta).kind).toBe(
          role === "admin" ? "allow" : role === null ? "access-error" : "redirect"
        );
    }
  });

  it.each([
    "/admin/capability/benchmarks",
    "/capability/settings",
    "/capability/settings/benchmarks",
    "/capability/benchmarks",
  ])("does not resolve a retired settings URL: %s", (oldPath) => {
    const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
    expect(router.resolve(oldPath).matched.map((record) => record.path)).toEqual([
      "/:pathMatch(.*)*",
    ]);
  });

  it("places the page under Settings without exposing it to managers or discipline leads", () => {
    expect(MENU_PAGES.find((page) => page.id === "capability-settings")).toMatchObject({
      title: "Capability settings",
      to: "/admin/capability",
      permission: "manage:settings",
    });
    const menu = defaultMenuSettings();
    expect(menu.nodes.find((node) => node.id === "capability-settings")).toMatchObject({
      parentId: "group-settings",
      enabled: true,
    });
    for (const role of ["admin", "manager", "recruiter", "user"] as const) {
      const visible = visibleMenu(
        menu,
        (page) => !page.permission || hasPermission(role, page.permission)
      );
      const settings = visible.find((node) => node.id === "group-settings");
      expect(settings?.children.some((node) => node.id === "capability-settings") ?? false).toBe(
        role === "admin"
      );
    }
  });

  it("does not offer settings inside Capability even to an administrator", async () => {
    const { wrapper } = await mountPage(Capability, {
      path: "/capability/me",
      sessionRole: "admin",
      actor: { ...context, teamIds: [7], disciplineIds: [5], canManageSettings: true },
    });
    expect(wrapper.text()).toContain("My Capability");
    expect(wrapper.find('[aria-label="Capability workspaces"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Capability settings");
    expect(wrapper.text()).not.toContain("Role benchmarks");
  });
});
