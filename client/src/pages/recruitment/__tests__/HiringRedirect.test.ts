import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import HiringRedirect from "../HiringRedirect.vue";
import { appRoutes } from "../../../__tests__/appRoutes";
import { adoptSession, clearSession } from "../../../composables/platform/useCurrentUser";
beforeEach(() =>
  adoptSession({
    username: "fixture",
    role: "recruiter",
    employeeId: 1,
    firstName: "Fixture",
    lastName: "Recruiter",
    displayName: null,
    preferredScheme: null,
    preferredMode: null,
  })
);
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
async function render(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: appRoutes({
      "/offers/:applicantId": HiringRedirect,
      "/final-assessments/:rarId": HiringRedirect,
      "/hiring-decisions/:rarId": { template: '<div data-test="workspace">Hiring workspace</div>' },
    }),
  });
  await router.push(path);
  await router.isReady();
  const wrapper = mount(RouterView, {
    global: {
      plugins: [router],
      stubs: { LoadingIndicator: true, NoticeMessage: { template: "<p><slot /></p>" } },
    },
  });
  await flushPromises();
  return { wrapper, router };
}
it.each([
  "/final-assessments/9?applicantId=42&context=mine#final-assessments",
  "/offers/42?context=mine#offer-updates",
])("preserves the selected applicant and Home context from %s", async (path) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ rarId: 9 })))
  );
  const { wrapper, router } = await render(path);
  expect(router.currentRoute.value.path).toBe("/hiring-decisions/9");
  expect(router.currentRoute.value.query).toMatchObject({ applicantId: "42", context: "mine" });
  expect(router.currentRoute.value.hash).toBe(
    path.includes("final-assessments") ? "#final-assessments" : "#offer-updates"
  );
  expect(wrapper.get('[data-test="workspace"]').text()).toBe("Hiring workspace");
});
it("does not navigate or disclose context when the legacy offer lookup is denied", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response('{"error":"Offer not found."}', { status: 404 }))
  );
  const { wrapper, router } = await render("/offers/42");
  expect(router.currentRoute.value.path).toBe("/offers/42");
  expect(wrapper.text()).toContain("Offer not found.");
});
it("redirects legacy final-assessment entry during the initial router navigation", async () => {
  const history = createMemoryHistory();
  history.replace("/final-assessments/9?applicantId=42#final-assessments");
  const router = createRouter({
    history,
    routes: appRoutes({
      "/final-assessments/:rarId": HiringRedirect,
      "/hiring-decisions/:rarId": { template: '<div data-test="workspace">Hiring workspace</div>' },
    }),
  });
  const wrapper = mount(RouterView, {
    global: { plugins: [router], stubs: { LoadingIndicator: true, NoticeMessage: true } },
  });
  await router.isReady();
  await flushPromises();
  expect(router.currentRoute.value.path).toBe("/hiring-decisions/9");
  expect(wrapper.get('[data-test="workspace"]').text()).toBe("Hiring workspace");
});
it("refuses malformed legacy IDs without an API lookup", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const { wrapper } = await render("/offers/0042");
  expect(fetcher).not.toHaveBeenCalled();
  expect(wrapper.text()).toContain("A valid applicant is required.");
});
