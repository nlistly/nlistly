import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory, type Router } from "vue-router";
import Login from "@/pages/platform/Login.vue";
import { clearSession, useCurrentUser } from "@/composables/platform/useCurrentUser";
import { authenticationNavigation } from "@/lib/platform/authentication";

const SLOT_STUB = { template: "<div><slot /></div>" };
const STUBS = {
  "v-container": SLOT_STUB,
  "v-card": SLOT_STUB,
  "v-alert": SLOT_STUB,
  "v-form": { template: "<form><slot /></form>" },
  "v-text-field": {
    props: ["modelValue"],
    template:
      '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  "v-btn": { template: "<button><slot /></button>" },
};

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

async function mountLogin(fetchImpl: (url: string, init?: RequestInit) => unknown) {
  const router: Router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/login", component: Login },
      { path: "/", component: { template: "<div>Home</div>" } },
    ],
  });
  await router.push("/login");
  await router.isReady();

  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    url === "/api/auth/providers" ? jsonResponse({ provider: "ldap" }) : fetchImpl(url, init)
  );

  const wrapper = mount(Login, {
    global: {
      plugins: [router],
      stubs: STUBS,
    },
  });
  await flushPromises();
  return { wrapper, router };
}

describe("Login.vue sign-in page", () => {
  it("uses organisation SSO instead of collecting passwords when SAML is configured", async () => {
    const { wrapper, router } = await mountLogin(vi.fn(() => jsonResponse(null)));
    wrapper.unmount();
    const redirect = vi.spyOn(authenticationNavigation, "redirect").mockImplementation(() => {});
    const fetch = vi.fn(async (url: string) =>
      jsonResponse(
        url === "/api/auth/providers" ? { provider: "saml" } : { url: "https://idp.invalid/sso" }
      )
    );
    vi.stubGlobal("fetch", fetch);
    const saml = mount(Login, { global: { plugins: [router], stubs: STUBS } });
    await flushPromises();
    expect(saml.find('input[autocomplete="current-password"]').exists()).toBe(false);
    expect(saml.text()).toContain("Sign in with your organisation");
    await saml.get("button").trigger("click");
    await flushPromises();
    expect(redirect).toHaveBeenCalledWith("https://idp.invalid/sso");
    expect(fetch).toHaveBeenCalledWith(
      "/api/auth/saml/login",
      expect.objectContaining({ method: "POST", body: "{}" })
    );
  });
  beforeEach(() => {
    clearSession();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearSession();
  });

  it("renders the form: the username + password fields", async () => {
    const fetchImpl = vi.fn(() => jsonResponse(null));
    const { wrapper } = await mountLogin(fetchImpl);
    expect(wrapper.find('input[autocomplete="username"]').exists()).toBe(true);
    expect(wrapper.find('input[autocomplete="current-password"]').exists()).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("submit POSTs the typed credentials once; a 200 adopts the session and goes to the app (no /me fetch)", async () => {
    const fetchImpl = vi.fn((url: string, _init?: RequestInit) =>
      url === "/api/auth/login"
        ? jsonResponse({
            username: "ann",
            displayName: "Ann A",
            role: "recruiter",
            employeeId: 42,
            firstName: "Ann",
            lastName: "A",
          })
        : jsonResponse(null)
    );
    const { wrapper, router } = await mountLogin(fetchImpl);

    await wrapper.find('input[autocomplete="username"]').setValue("ann");
    await wrapper.find('input[autocomplete="current-password"]').setValue("s3cret");
    wrapper
      .find("form")
      .element.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flushPromises();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("/api/auth/login");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ username: "ann", password: "s3cret" });
    expect(router.currentRoute.value.path).toBe("/");
  });

  it("a 401 shows the server's error string and the page stays on /login", async () => {
    const fetchImpl = vi.fn((url: string, _init?: RequestInit) =>
      url === "/api/auth/login"
        ? jsonResponse({ error: "Bad credentials" }, false, 401)
        : jsonResponse(null)
    );
    const { wrapper, router } = await mountLogin(fetchImpl);

    await wrapper.find('input[autocomplete="username"]').setValue("ann");
    await wrapper.find('input[autocomplete="current-password"]').setValue("nope");
    wrapper
      .find("form")
      .element.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flushPromises();

    expect(wrapper.text()).toContain("Bad credentials");
    expect(router.currentRoute.value.path).toBe("/login");
  });

  it("stays anonymous on /login without making any request or adopting a session", async () => {
    const fetchImpl = vi.fn(() => jsonResponse({ username: "unexpected", role: "admin" }));
    const { router } = await mountLogin(fetchImpl);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(useCurrentUser().user.value).toBeNull();
    expect(router.currentRoute.value.path).toBe("/login");
  });
});
