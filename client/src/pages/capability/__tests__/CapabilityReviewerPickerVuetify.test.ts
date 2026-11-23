import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { components, createVuetify } from "vuetify/dist/vuetify.js";
import ReviewDetail from "../ReviewDetail.vue";
import {
  capabilityContextKey,
  createCapabilityContext,
} from "@/composables/capability/useCapability";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { context, detail, response, session } from "./helpers";

afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("purpose-bound reviewer search with real Vuetify", () => {
  it("types a name, selects the returned numeric identity and submits the reason/version", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    vi.stubGlobal(
      "visualViewport",
      Object.assign(new EventTarget(), { width: 1024, height: 768, offsetLeft: 0, offsetTop: 0 })
    );
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => true,
    }));
    session(3);
    const capability = createCapabilityContext();
    capability.context.value = { ...context, employeeId: 3, disciplineIds: [5] };
    let server = structuredClone(detail);
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("eligible-reviewers")) return response([{ id: 4, name: "Dee Outside" }]);
      if (init?.method === "POST")
        server = {
          ...server,
          reviewerEmployeeId: 4,
          reviewer: { id: 4, firstName: "Dee", lastName: "Outside" },
          version: 5,
        };
      return response(url.endsWith("/actions") ? [] : server);
    });
    vi.stubGlobal("fetch", fetcher);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/capability/reviews/:id", component: ReviewDetail },
        { path: "/capability/reviews", component: { template: "<p>Reviews</p>" } },
        { path: "/capability/discipline", component: { template: "<p>Review decisions</p>" } },
      ],
    });
    await router.push("/capability/reviews/50");
    await router.isReady();
    const host = document.createElement("div");
    document.body.append(host);
    const wrapper = mount(defineComponent({ template: "<v-app><router-view/></v-app>" }), {
      attachTo: host,
      global: {
        plugins: [router, createVuetify({ components })],
        provide: { [capabilityContextKey as symbol]: capability },
      },
    });
    try {
      await flushPromises();
      const click = async (label: string) => {
        const button = Array.from(document.querySelectorAll("button")).find(
          (button) => button.textContent?.trim() === label
        );
        expect(button, label).toBeDefined();
        button!.click();
        await flushPromises();
      };
      await click("Reassign reviewer");
      const input = document.querySelector('input[role="combobox"]') as HTMLInputElement;
      expect(input).not.toBeNull();
      input.focus();
      input.value = "Dee";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await flushPromises();
      expect(
        fetcher.mock.calls.some(
          ([url]) => url === "/api/capability/reviews/50/eligible-reviewers?q=Dee"
        )
      ).toBe(true);
      const item = Array.from(document.querySelectorAll('[role="option"]')).find((item) =>
        item.textContent?.includes("Dee Outside")
      );
      expect(item).toBeDefined();
      (item as HTMLElement).click();
      await flushPromises();
      const reason = document.querySelector("textarea") as HTMLTextAreaElement;
      reason.value = "Outside ordinary scope";
      reason.dispatchEvent(new Event("input", { bubbles: true }));
      await flushPromises();
      await click("Confirm reassignment");
      const write = fetcher.mock.calls.find(([, init]) => init?.method === "POST");
      expect(write?.[0]).toBe("/api/capability/reviews/50/reassign");
      expect(JSON.parse(String(write?.[1]?.body))).toEqual({
        reviewerEmployeeId: 4,
        reason: "Outside ordinary scope",
        version: 4,
      });
      expect(wrapper.text()).toContain("Dee Outside");
    } finally {
      wrapper.unmount();
      host.remove();
    }
  });
});
