import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import type { SecurityRole } from "@nlistly/shared";
import InterviewJobSummary from "@/pages/recruitment/InterviewJobSummary.vue";
import {
  adoptSession,
  clearSession,
  type CurrentUser,
} from "@/composables/platform/useCurrentUser";
import { appRoutes } from "../../../__tests__/appRoutes";
import { decisionToRoute, resolveGuardDecision } from "@/lib/platform/authGuard";

const job = {
  interviewId: 12,
  rarId: 20,
  req: "req-123",
  roleName: "Engineer",
  roleTitle: "Software Engineer",
  departmentName: "Engineering",
  locationName: "Adelaide",
  statusName: "Open",
  quantity: 2,
};
const session: CurrentUser = {
  username: "panel",
  displayName: "Synthetic Panel",
  employeeId: 1,
  firstName: "Synthetic",
  lastName: "Panel",
  role: "user",
  preferredScheme: null,
  preferredMode: null,
};
const slot = { template: "<div><slot /></div>" };
const stubs = {
  "v-card": slot,
  "v-card-text": slot,
  "v-row": slot,
  "v-col": slot,
  "v-alert": slot,
  "v-card-title": slot,
  "v-card-actions": slot,
  "v-spacer": true,
  "v-dialog": {
    name: "RarDialogStub",
    props: ["modelValue"],
    template: '<div v-if="modelValue" role="dialog"><slot /></div>',
  },
  "loading-indicator": { template: '<p data-test="loading">Loading</p>' },
  "v-btn": {
    props: ["to", "disabled"],
    template:
      '<router-link v-if="to" :to="to"><slot /></router-link><button v-else :disabled="disabled"><slot /></button>',
  },
};
function response(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function page(
  options: {
    path?: string;
    role?: SecurityRole | null;
    fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  } = {}
) {
  const me = { ...session, role: options.role === undefined ? ("user" as const) : options.role };
  adoptSession(me);
  const fetch = vi.fn(options.fetch ?? (async () => response(job)));
  vi.stubGlobal("fetch", fetch);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: appRoutes({
      "/interviews/:id/job-summary": InterviewJobSummary,
      "/interviews/:id": { template: '<div data-test="detail">Interview detail</div>' },
    }),
  });
  router.beforeEach((to) => decisionToRoute(resolveGuardDecision(me, false, to.meta)));
  await router.push(options.path ?? "/interviews/12/job-summary");
  await router.isReady();
  const wrapper = mount(RouterView, { global: { plugins: [router], stubs } });
  await flushPromises();
  return { wrapper, router, fetch };
}
beforeEach(clearSession);
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

describe("panel-only RAR Info dialog and legacy route", () => {
  it("returns from a bookmarked summary when the dialog is dismissed by its overlay", async () => {
    const { wrapper, router } = await page({
      path: "/interviews/12/job-summary?context=mine#publish-notes",
    });
    wrapper.findComponent({ name: "RarDialogStub" }).vm.$emit("update:modelValue", false);
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe("/interviews/12?context=mine#publish-notes");
  });
  it("opens the actual protected user-floor route and displays only approved job context", async () => {
    const { wrapper, router, fetch } = await page({
      fetch: async () =>
        response({
          ...job,
          notes: "PRIVATE_NOTES",
          why: "PRIVATE_WHY",
          link: "https://private.example.test",
          applicants: ["PRIVATE_APPLICANT"],
        }),
    });
    expect(router.currentRoute.value.meta).toEqual({ requiresAuth: true });
    expect(wrapper.get('[role="dialog"]').text()).toContain("RAR Info");
    for (const text of [
      "req-123",
      "Engineer",
      "Software Engineer",
      "Engineering",
      "Adelaide",
      "Open",
      "Requested headcount",
      "2",
    ])
      expect(wrapper.text()).toContain(text);
    expect(wrapper.text()).not.toContain("PRIVATE_");
    expect(wrapper.find("a[href^='/rar/']").exists()).toBe(false);
    expect(wrapper.find("a[href^='https:']").exists()).toBe(false);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "/api/interviews/12/job-summary",
      expect.any(Object)
    );
  });

  it("shows loading without stale job fields and returns to the same interview and personal Home context", async () => {
    const pending = deferred<Response>();
    const { wrapper, router } = await page({
      path: "/interviews/12/job-summary?context=mine&applicantId=999#publish-notes",
      fetch: () => pending.promise,
    });
    expect(wrapper.get("[data-test=loading]").text()).toBe("Loading");
    expect(wrapper.find("dl").exists()).toBe(false);
    expect(wrapper.get('[data-test="rar-info-close"]').text()).toBe("Close");
    pending.resolve(response(job));
    await flushPromises();
    expect(wrapper.find("[data-test=loading]").exists()).toBe(false);
    await wrapper.get('[data-test="rar-info-close"]').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe("/interviews/12?context=mine#publish-notes");
    expect(wrapper.get("[data-test=detail]").text()).toBe("Interview detail");
  });

  it.each([403, 404, 500])(
    "shows a safe error and retry after HTTP %s, retaining back navigation",
    async (status) => {
      let calls = 0;
      const { wrapper, fetch } = await page({
        fetch: async () =>
          ++calls === 1 ? response({ error: "PRIVATE_ERROR" }, status) : response(job),
      });
      expect(wrapper.text()).toContain(
        status === 404
          ? "RAR Info not found or no longer available to your panel."
          : "Unable to load RAR Info."
      );
      expect(wrapper.text()).not.toContain("PRIVATE_ERROR");
      expect(wrapper.find("dl").exists()).toBe(false);
      expect(wrapper.get('[data-test="rar-info-close"]').text()).toBe("Close");
      await wrapper
        .findAll("button")
        .find((b) => b.text() === "Retry")!
        .trigger("click");
      await flushPromises();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(wrapper.text()).toContain("Software Engineer");
      expect(wrapper.text()).not.toContain("Unable to load");
    }
  );

  it.each(["0", "01", "12x", "9007199254740992"])(
    "does not repair or request malformed interview ID %s",
    async (id) => {
      const { wrapper, fetch, router } = await page({ path: `/interviews/${id}/job-summary` });
      expect(wrapper.text()).toContain("Invalid interview identifier.");
      await wrapper.get('[data-test="rar-info-close"]').trigger("click");
      await flushPromises();
      expect(router.currentRoute.value.path).toBe("/interviews");
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  it.each(["user", "recruiter", "manager", "admin"] as const)(
    "permits the %s app floor without changing recruitment-board authority",
    async (role) => {
      const { router } = await page({ role });
      expect(router.currentRoute.value.path).toBe("/interviews/12/job-summary");
      expect(router.resolve("/rar/20").meta.requiresPermission).toBe("manage:rar");
      if (role === "user") {
        await router.push("/rar/20");
        expect(router.currentRoute.value.path).toBe("/");
      }
    }
  );

  it("retains the authenticated app-enabled floor and handles network failure safely", async () => {
    const denied = await page({ role: null });
    expect(denied.router.currentRoute.value.path).toBe("/login");
    expect(denied.fetch).not.toHaveBeenCalled();
    denied.wrapper.unmount();
    const failed = await page({
      fetch: async () => {
        throw new Error("PRIVATE_NETWORK_DETAIL");
      },
    });
    expect(failed.wrapper.text()).toContain("Unable to load RAR Info.");
    expect(failed.wrapper.text()).not.toContain("PRIVATE_NETWORK_DETAIL");
  });

  it("clears previous context immediately when a reused route changes to a denied interview", async () => {
    const denied = deferred<Response>();
    const { wrapper, router, fetch } = await page({
      fetch: (url) => (url.includes("/12/") ? Promise.resolve(response(job)) : denied.promise),
    });
    expect(wrapper.text()).toContain("Software Engineer");
    await router.push("/interviews/13/job-summary");
    await flushPromises();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(wrapper.find("dl").exists()).toBe(false);
    expect(wrapper.find("[data-test=loading]").exists()).toBe(true);
    denied.resolve(response({}, 404));
    await flushPromises();
    expect(wrapper.text()).toContain("RAR Info not found or no longer available to your panel.");
    expect(wrapper.text()).not.toContain("Software Engineer");
    await wrapper.get('[data-test="rar-info-close"]').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/interviews/13");
  });

  it("aborts obsolete reads and ignores their late result after a route change or unmount", async () => {
    const old = deferred<Response>();
    const current = { ...job, interviewId: 13, roleTitle: "Current role" };
    const { wrapper, router, fetch } = await page({
      fetch: (url) => (url.includes("/12/") ? old.promise : Promise.resolve(response(current))),
    });
    await router.push("/interviews/13/job-summary");
    await flushPromises();
    expect(wrapper.text()).toContain("Current role");
    expect(fetch.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    old.resolve(response(job));
    await flushPromises();
    expect(wrapper.text()).toContain("Current role");
    expect(wrapper.text()).not.toContain("Software Engineer");
    wrapper.unmount();
    expect(fetch.mock.calls[1]![1]!.signal!.aborted).toBe(true);
  });
});
