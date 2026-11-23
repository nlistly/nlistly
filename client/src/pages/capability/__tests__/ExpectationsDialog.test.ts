import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import Frameworks from "@/pages/capability/Frameworks.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { catalogue, context, framework, mountPage, press, response, writes } from "./helpers";

const published = {
  id: 40,
  competencyId: 10,
  revision: 1,
  state: "published",
  snapshot: framework,
  version: 1,
  publishedAt: "2026-11-01",
};
function fetchFixture(url: string) {
  return response(
    url.endsWith("/catalogue") ? catalogue : url.endsWith("/frameworks/40") ? published : []
  );
}
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

describe("Published expectations dialog", () => {
  it("keeps errors inside the dialog and reloads published expectations when reopened", async () => {
    let unavailable = true;
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      path: "/capability/discipline/expectations",
      actor: { ...context, disciplineIds: [5] },
      fetch: (url) =>
        url.endsWith("/frameworks/40") && unavailable
          ? response({ error: "Expectations unavailable" }, 500)
          : fetchFixture(url),
    });
    await wrapper.get('input[aria-label="Search qualifications"]').setValue("Engineer");
    await press(wrapper, "View expectations");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Expectations unavailable");
    await press(wrapper, "Close expectations");
    expect(wrapper.text()).not.toContain("Expectations unavailable");
    unavailable = false;
    await press(wrapper, "View expectations");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Own delivery end to end");
    expect(wrapper.get('[role="dialog"]').text()).not.toContain("Expectations unavailable");
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/frameworks/40"))).toHaveLength(2);
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });

  it("closes the dialog when navigating to the public expectations catalogue", async () => {
    const { wrapper, router } = await mountPage(Frameworks, {
      path: "/capability/discipline/expectations",
      actor: { ...context, disciplineIds: [5] },
      routes: [
        { path: "/capability/discipline/expectations", component: Frameworks },
        {
          path: "/capability/frameworks",
          component: Frameworks,
          props: { readOnly: true },
        },
      ],
      fetch: fetchFixture,
    });
    await wrapper.get('input[aria-label="Search qualifications"]').setValue("Engineer");
    await press(wrapper, "View expectations");
    await router.push("/capability/frameworks");
    await flushPromises();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Own delivery end to end");
    expect(wrapper.get("table").isVisible()).toBe(true);
    wrapper.unmount();
  });
  it.each(["success", "failure"])(
    "ignores a late %s after closing and opening an unconfigured competency",
    async (outcome) => {
      let finish!: (value: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      const { wrapper } = await mountPage(Frameworks, {
        path: "/capability/discipline/expectations",
        actor: { ...context, disciplineIds: [5] },
        fetch: (url) => (url.endsWith("/frameworks/40") ? pending : fetchFixture(url)),
      });
      await wrapper.get('input[aria-label="Search qualifications"]').setValue("Engineer");
      await press(wrapper, "View expectations");
      expect(wrapper.get('[role="dialog"]').find('[aria-label="loading"]').exists()).toBe(true);
      await press(wrapper, "Close expectations");
      await wrapper.get('input[aria-label="Search qualifications"]').setValue("Architect");
      await press(wrapper, "View expectations");
      expect(wrapper.get('[role="dialog"]').text()).toContain("Expectations not configured");
      expect(wrapper.get('[role="dialog"]').find('[aria-label="loading"]').exists()).toBe(false);
      finish(
        outcome === "success"
          ? response(published)
          : response({ error: "Previous request failed" }, 500)
      );
      await flushPromises();
      expect(wrapper.get('[role="dialog"]').text()).not.toContain("Own delivery end to end");
      expect(wrapper.get('[role="dialog"]').text()).not.toContain("Previous request failed");
      wrapper.unmount();
    }
  );
  it("opens read-only expectations over the discipline table without losing its route or filters", async () => {
    const path = "/capability/discipline/expectations?view=mine#competencies";
    const { wrapper, router, fetchMock } = await mountPage(Frameworks, {
      path,
      actor: { ...context, disciplineIds: [5] },
      fetch: fetchFixture,
    });
    await wrapper.get('input[aria-label="Search qualifications"]').setValue("Engineer");
    await press(wrapper, "View expectations");
    const dialog = wrapper.get('[role="dialog"]');
    expect(dialog.attributes("aria-label")).toBe("Engineer expectations");
    expect(dialog.text()).toContain("Engineer · Expectations");
    expect(dialog.text()).toContain("Own delivery end to end");
    expect(dialog.find("input:not([readonly]), textarea, select").exists()).toBe(false);
    expect(
      dialog
        .get('input[aria-label="Expected proficiency · DELIVERY: Delivery"]')
        .attributes("readonly")
    ).toBeDefined();
    expect(dialog.text()).not.toContain("With guidance");
    expect(router.currentRoute.value.fullPath).toBe(path);
    expect(wrapper.get("table").isVisible()).toBe(true);
    await press(wrapper, "Close expectations");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(wrapper.get('input[aria-label="Search qualifications"]').element).toHaveProperty(
      "value",
      "Engineer"
    );
    expect(router.currentRoute.value.fullPath).toBe(path);
    expect(wrapper.text()).not.toContain("Own delivery end to end");
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
});
