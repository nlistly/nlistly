import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import type { CapabilityDevelopment } from "@nlistly/shared";
import MyDevelopment from "@/pages/capability/MyDevelopment.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { catalogue, copy, development, mountPage, press, response, writes } from "./helpers";

afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
const target: CapabilityDevelopment["targets"][number] = {
  id: 60,
  employeeId: 1,
  competencyId: 10,
  state: "active",
  targetDate: "2027-01-10",
  version: 7,
  expectations: { state: "not_configured", framework: null },
  gaps: [],
};

describe("Qualification target handoff", () => {
  it.each(["new", "active", "archived"] as const)(
    "opens the %s target and writes only on Save",
    async (kind) => {
      const own = copy(development);
      // Neither another owner's exact target nor a different qualification is a match.
      own.targets = [
        { ...target, id: 61, employeeId: 2 },
        { ...target, id: 62, competencyId: 11 },
      ];
      if (kind !== "new") own.targets.push({ ...target, state: kind });
      const { wrapper, router, fetchMock } = await mountPage(MyDevelopment, {
        path: "/capability/development?developQualification=10&keep=yes#targets",
        fetch: (url, init) => {
          if (init?.method === "POST" || init?.method === "PATCH") return response(target);
          return response(url.endsWith("/catalogue") ? catalogue : own);
        },
      });
      expect(router.currentRoute.value.fullPath).toBe("/capability/development?keep=yes#targets");
      expect(wrapper.get('[role="dialog"]').text()).toContain(
        kind === "new" ? "Add target" : "Edit target"
      );
      if (kind === "new")
        expect(wrapper.get('[aria-label="Target qualification"]').element).toHaveProperty(
          "value",
          "0"
        );
      else {
        expect(wrapper.get('[role="dialog"]').text()).toContain("Engineer");
        if (kind === "archived") await wrapper.get('[aria-label="Target state"]').setValue("0");
      }
      expect(writes(fetchMock)).toEqual([]);
      await press(wrapper, "Save");
      expect(writes(fetchMock)).toEqual([
        kind === "new"
          ? {
              url: "/api/capability/targets",
              method: "POST",
              body: { competencyId: 10, targetDate: null },
            }
          : {
              url: "/api/capability/targets/60",
              method: "PATCH",
              body: { state: "active", targetDate: "2027-01-10", version: 7 },
            },
      ]);
      wrapper.unmount();
    }
  );

  it("cancels without writing or reopening the consumed handoff", async () => {
    const { wrapper, router, fetchMock } = await mountPage(MyDevelopment, {
      path: "/capability/development?developQualification=11",
    });
    await press(wrapper, "Cancel");
    await router.push("/capability/development?keep=yes");
    await flushPromises();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });

  it.each(["010", "1e1", "9007199254740992", "10&developQualification=11", "999"])(
    "rejects malformed or unavailable qualification %s",
    async (raw) => {
      const { wrapper, router, fetchMock } = await mountPage(MyDevelopment, {
        path: `/capability/development?developQualification=${raw}&keep=yes#targets`,
      });
      expect(router.currentRoute.value.fullPath).toBe("/capability/development?keep=yes#targets");
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      expect(wrapper.text()).toContain("This qualification is unavailable");
      expect(writes(fetchMock)).toEqual([]);
      wrapper.unmount();
    }
  );

  it.each(["target", "action", "review"])(
    "does not overwrite an open %s dialog or replay after cancellation",
    async (kind) => {
      const { wrapper, router, fetchMock } = await mountPage(MyDevelopment, {
        path: kind === "review" ? "/capability/me" : "/capability/development",
      });
      await press(
        wrapper,
        kind === "review" ? "New review" : kind === "action" ? "Add action" : "Add target"
      );
      if (kind === "action")
        await wrapper.get('[aria-label="Action title"]').setValue("Keep draft");
      await router.push("/capability/development?developQualification=10&keep=yes#targets");
      await flushPromises();
      expect(router.currentRoute.value.query).not.toHaveProperty("developQualification");
      expect(wrapper.findAll('[role="dialog"]')).toHaveLength(1);
      if (kind === "action")
        expect(wrapper.get('[aria-label="Action title"]').element).toHaveProperty(
          "value",
          "Keep draft"
        );
      await press(wrapper, "Cancel");
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      expect(writes(fetchMock)).toEqual([]);
      wrapper.unmount();
    }
  );

  it.each(["identity", "navigation", "owner"])("rejects stale %s load results", async (change) => {
    let finish!: (value: Response) => void;
    const { wrapper, router, capability, fetchMock } = await mountPage(MyDevelopment, {
      path: "/capability/development?developQualification=10",
      fetch: (url) =>
        url.endsWith("/catalogue")
          ? response(catalogue)
          : new Promise<Response>((resolve) => {
              finish = resolve;
            }),
    });
    if (change === "identity")
      capability.context.value = { ...capability.context.value!, employeeId: 2 };
    if (change === "navigation") await router.push("/capability/me");
    await flushPromises();
    finish(response({ ...development, employeeId: change === "owner" ? 2 : 1 }));
    await flushPromises();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
});
