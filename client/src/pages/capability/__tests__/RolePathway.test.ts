import { afterEach, describe, expect, it, vi } from "vitest";
import Mobility from "@/pages/capability/Mobility.vue";
import Capability from "@/pages/capability/Capability.vue";
import MyDevelopment from "@/pages/capability/MyDevelopment.vue";
import { appRoutes } from "@/__tests__/appRoutes";
import { clearSession } from "@/composables/platform/useCurrentUser";
import {
  catalogue,
  context,
  development,
  framework,
  mountPage,
  press,
  response,
  writes,
} from "./helpers";
import { mobilityRole, interest } from "./mobilityFixtures";

afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

describe("Role pathway preview", () => {
  it("opens the qualification target after the real Capability shell refreshes access", async () => {
    const { wrapper, router, fetchMock } = await mountPage(Capability, {
      path: "/capability/mobility",
      routes: appRoutes({
        "/capability": Capability,
        "/capability/mobility": Mobility,
        "/capability/development": MyDevelopment,
      }),
      fetch: (url) => {
        if (url === "/api/capability/context") return response(context);
        if (url === "/api/capability/mobility/roles") return response([mobilityRole]);
        if (url === "/api/capability/mobility/interests") return response([]);
        if (url === "/api/capability/catalogue") return response(catalogue);
        if (url === "/api/capability/me") return response(development);
        throw new Error(`Unexpected API: ${url}`);
      },
    });
    await press(wrapper, "View pathway");
    await press(wrapper, "Add qualification as my target");
    expect(router.currentRoute.value.path).toBe("/capability/development");
    expect(router.currentRoute.value.query.developQualification).toBeUndefined();
    expect(wrapper.get('[role="dialog"]').text()).toContain("Add target");
    expect(wrapper.get('[aria-label="Target qualification"]').element).toHaveProperty("value", "0");
    expect(writes(fetchMock)).toEqual([]);
  });
  it.each([false, true])(
    "previews the exact payload read-only (configured: %s)",
    async (configured) => {
      const role = {
        ...mobilityRole,
        expectations: configured
          ? {
              state: "configured",
              framework: { id: 40, revision: 3, snapshot: framework, publishedAt: "2026-11-01" },
            }
          : mobilityRole.expectations,
      };
      const path = "/capability/mobility?keep=yes#roles";
      const { wrapper, router, fetchMock } = await mountPage(Mobility, {
        path,
        fetch: (url) => response(url.endsWith("/roles") ? [role] : []),
      });
      await wrapper.get('[aria-label="Search role pathways"]').setValue("ENG");
      await press(wrapper, "View pathway");
      const dialog = wrapper.get('[role="dialog"]');
      expect(dialog.attributes("aria-label")).toBe("ENG-1 role pathway");
      for (const text of ["ENG-1", "Software role", "Engineer", "Software", "Not recorded"])
        expect(dialog.text()).toContain(text);
      expect(dialog.find("input:not([readonly]), textarea, select").exists()).toBe(false);
      if (configured) {
        expect(dialog.text()).toContain("DELIVERY: Delivery");
        expect(dialog.text()).toContain("Own delivery end to end");
        expect(dialog.get("input").attributes("readonly")).toBeDefined();
      } else expect(dialog.text()).toContain("Expectations not configured");
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        "/api/capability/mobility/roles",
        "/api/capability/mobility/interests",
      ]);
      expect(writes(fetchMock)).toEqual([]);
      expect(router.currentRoute.value.fullPath).toBe(path);
      await press(wrapper, "Close pathway");
      expect(wrapper.get('[aria-label="Search role pathways"]').element).toHaveProperty(
        "value",
        "ENG"
      );
      wrapper.unmount();
    }
  );

  it("hands off only a qualification; interest remains a separate explicit command", async () => {
    const { wrapper, router, fetchMock } = await mountPage(Mobility, {
      path: "/capability/mobility",
      fetch: (url, init) =>
        response(
          url.endsWith("/roles") ? [mobilityRole] : init?.method === "POST" ? interest() : []
        ),
    });
    await press(wrapper, "View pathway");
    await press(wrapper, "Add qualification as my target");
    expect(router.currentRoute.value.query).toEqual({ developQualification: "10" });
    expect(writes(fetchMock)).toEqual([]);
    await router.push("/capability/mobility");
    await press(wrapper, "Express interest");
    await wrapper.get('[aria-label="Interest message"]').setValue("Learn delivery");
    await press(wrapper, "Submit interest");
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/capability/mobility/interests",
        method: "POST",
        body: { roleId: 9, message: "Learn delivery" },
      },
    ]);
    wrapper.unmount();
  });
});
