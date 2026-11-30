import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createMemoryHistory, createRouter, RouterView, useRoute } from "vue-router";
import { defineComponent, h } from "vue";
import { appRoutes } from "../../../__tests__/appRoutes";
import OfferDiscussion from "../../../components/recruitment/OfferDiscussion.vue";
const OfferManagement = defineComponent({
  setup() {
    const route = useRoute();
    return () => h(OfferDiscussion, { applicantId: Number(route.params.applicantId) });
  },
});
import { adoptSession, clearSession } from "../../../composables/platform/useCurrentUser";
const details = {
  applicantId: 42,
  rarId: 9,
  applicantName: "Alex Example",
  workflowStateName: "Offer",
  canManage: true,
  events: [],
};
const slot = { template: "<div><slot /></div>" };
const stubs = {
  VCard: { template: "<section><h2>{{ $attrs.title }}</h2><slot /></section>" },
  VCardText: slot,
  VCardTitle: slot,
  VCardActions: slot,
  VChip: slot,
  VAlert: slot,
  VContainer: slot,
  VSpacer: true,
  VDivider: true,
  VProgressCircular: true,
  VBtn: {
    props: ["disabled", "to"],
    template: '<button :disabled="disabled" :data-to="to"><slot /></button>',
  },
  VDialog: {
    props: ["modelValue"],
    template: '<div v-if="modelValue" role="dialog"><slot /></div>',
  },
  VTextarea: defineComponent({
    props: ["modelValue", "disabled"],
    emits: ["update:modelValue"],
    setup(_props, { emit }) {
      return {
        input: (event: Event) =>
          emit("update:modelValue", (event.target as HTMLTextAreaElement).value),
      };
    },
    template: '<textarea :value="modelValue" :disabled="disabled" @input="input" />',
  }),
};
beforeEach(() =>
  adoptSession({
    username: "recruiter",
    role: "recruiter",
    employeeId: 1,
    firstName: "Test",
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
async function render() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: appRoutes({ "/offers/:applicantId": OfferManagement }),
  });
  await router.push("/offers/42");
  await router.isReady();
  const wrapper = mount(RouterView, { global: { plugins: [router], stubs } });
  await flushPromises();
  return { wrapper, router };
}
function fixtureFetch() {
  let saved = structuredClone(details);
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/applicants/42/offer" && !init?.method)
      return new Response(JSON.stringify(saved));
    if (url === "/api/applicants/42/offer/events") {
      const input = JSON.parse(String(init?.body));
      if (input.kind === "accepted")
        saved = { ...saved, workflowStateName: "Hired", canManage: false };
      if (input.kind === "declined")
        saved = { ...saved, workflowStateName: "Rejected - Offer", canManage: false };
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    }
    if (url === "/api/applicants/42/offer/read") return new Response(JSON.stringify({ ok: true }));
    throw new Error(`Unexpected request ${url}`);
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
describe("offer management", () => {
  it("has a permission-gated dedicated route", () => {
    expect(appRoutes().find((route) => route.path === "/offers/:applicantId")?.meta).toEqual({
      requiresAuth: true,
      requiresPermission: "manage:applicants",
    });
  });
  it.each([
    ["Candidate accepted", "accepted", "Hired"],
    ["Candidate declined", "declined", "Rejected - Offer"],
  ])("confirms %s before persisting and refreshes the outcome", async (label, kind, stage) => {
    const fetcher = fixtureFetch();
    const { wrapper } = await render();
    expect(wrapper.html()).toContain("Alex Example");
    const button = wrapper.findAll("button").find((button) => button.text() === label);
    expect(button, `${label} control`).toBeDefined();
    await button!.trigger("click");
    await flushPromises();
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    await wrapper
      .get('[role="dialog"]')
      .findAll("button")
      .find((button) => button.text() === "Confirm")!
      .trigger("click");
    await flushPromises();
    expect(fetcher).toHaveBeenCalledWith(
      "/api/applicants/42/offer/events",
      expect.objectContaining({ method: "POST", body: expect.stringContaining(`"kind":"${kind}"`) })
    );
    expect(wrapper.findComponent(OfferDiscussion).emitted("loaded")?.at(-1)?.[0]).toMatchObject({
      workflowStateName: stage,
    });
    expect(wrapper.find("textarea").exists()).toBe(false);
    if (kind === "declined")
      expect(wrapper.text()).toContain("Consider other applicants in this RAR.");
  });
  it("records negotiation dialogue without closing the offer", async () => {
    const fetcher = fixtureFetch();
    const { wrapper } = await render();
    expect(wrapper.find("textarea").exists()).toBe(true);
    await wrapper.get("textarea").setValue("Candidate wants to negotiate salary");
    const button = wrapper
      .findAll("button")
      .find((button) => button.text() === "Record negotiation");
    expect(button).toBeDefined();
    await button!.trigger("click");
    await flushPromises();
    expect(fetcher).toHaveBeenCalledWith(
      "/api/applicants/42/offer/events",
      expect.objectContaining({ body: expect.stringContaining('"kind":"negotiating"') })
    );
    expect(wrapper.get("textarea").element.value).toBe("");
    expect(wrapper.text()).toContain("Offer");
  });
  it("acknowledges only the latest displayed update after rendering", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith("/read")) return new Response('{"ok":true}');
      return new Response(
        JSON.stringify({
          ...details,
          events: [
            {
              id: 71,
              kind: "message",
              body: "Revised terms approved",
              employeeId: 2,
              authorName: "Hiring Manager",
              createdAt: "2026-11-30T00:00:00Z",
            },
          ],
        })
      );
    });
    vi.stubGlobal("fetch", fetcher);
    const { wrapper } = await render();
    expect(wrapper.text()).toContain("Revised terms approved");
    expect(fetcher).toHaveBeenCalledWith(
      "/api/applicants/42/offer/read",
      expect.objectContaining({ body: '{"eventId":71}' })
    );
  });
  it("ignores a delayed response body after navigating A to B to A", async () => {
    let resolve!: (value: unknown) => void;
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls++;
        if (calls === 1)
          return {
            ok: true,
            json: () =>
              new Promise((r) => {
                resolve = r;
              }),
          };
        return new Response(
          JSON.stringify({
            ...details,
            applicantName: calls === 2 ? "Other applicant" : "Current applicant",
          })
        );
      })
    );
    const { wrapper, router } = await render();
    await router.push("/offers/43");
    await flushPromises();
    await router.push("/offers/42");
    await flushPromises();
    resolve({ ...details, applicantName: "Stale applicant" });
    await flushPromises();
    expect(wrapper.html()).toContain("Current applicant");
    expect(wrapper.html()).not.toContain("Stale applicant");
  });
  it("does not replay an acknowledged outcome after navigating away during readback", async () => {
    let resolve!: (value: unknown) => void;
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") return new Response('{"ok":true}');
        reads++;
        if (reads === 2)
          return {
            ok: true,
            json: () =>
              new Promise((r) => {
                resolve = r;
              }),
          };
        return new Response(
          JSON.stringify(
            reads === 1 ? details : { ...details, workflowStateName: "Hired", canManage: false }
          )
        );
      })
    );
    const { wrapper, router } = await render();
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Candidate accepted")!
      .trigger("click");
    await wrapper
      .get('[role="dialog"]')
      .findAll("button")
      .find((button) => button.text() === "Confirm")!
      .trigger("click");
    await flushPromises();
    await router.push("/user");
    await flushPromises();
    expect(wrapper.findComponent(OfferDiscussion).exists()).toBe(false);
    await router.push("/offers/42");
    await flushPromises();
    resolve({ ...details, workflowStateName: "Hired", canManage: false });
    await flushPromises();
    expect(wrapper.findComponent(OfferDiscussion).emitted("loaded")?.at(-1)?.[0]).toMatchObject({
      workflowStateName: "Hired",
    });
    expect(wrapper.find("textarea").exists()).toBe(false);
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(
      1
    );
  });
  it("does not restore previous offer details when re-entry reports lost scope", async () => {
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        reads++;
        return reads === 1
          ? new Response(JSON.stringify(details))
          : new Response('{"error":"Offer not found."}', { status: 404 });
      })
    );
    const { wrapper, router } = await render();
    await router.push("/user");
    await flushPromises();
    expect(wrapper.findComponent(OfferDiscussion).exists()).toBe(false);
    await router.push("/offers/42");
    await flushPromises();
    expect(wrapper.html()).not.toContain("Alex Example");
    expect(wrapper.find("textarea").exists()).toBe(false);
    expect(wrapper.text()).toContain("Offer not found.");
    expect(reads).toBe(2);
  });
});
