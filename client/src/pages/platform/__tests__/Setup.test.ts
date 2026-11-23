import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { components, createVuetify } from "vuetify/dist/vuetify.js";
import { defineComponent } from "vue";
import Setup from "@/pages/platform/Setup.vue";
import { useInstallation, installationNavigation } from "@/composables/platform/useInstallation";
import { authenticationNavigation } from "@/lib/platform/authentication";

const slot = { template: "<div><slot /></div>" };
const stubs = {
  ...Object.fromEntries(
    ["v-container", "v-card", "v-card-text", "v-card-title", "v-card-actions", "v-alert"].map(
      (name) => [name, slot]
    )
  ),
  "v-dialog": {
    props: ["modelValue"],
    template: '<div v-if="modelValue" role="dialog"><slot /></div>',
  },
  "v-spacer": true,
  "v-btn": { template: "<button><slot /></button>" },
  "v-form": { template: "<form><slot /></form>" },
  "v-text-field": {
    props: ["modelValue"],
    template:
      '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
};
function response(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}
const report = {
  schema: "owned_schema",
  account: "app@host",
  version: "18.7",
  privileges: "verified",
};
const api = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
let state = "setup";
let resumeStage: string | null = null;
async function mountSetup(realControls = false) {
  await useInstallation().refreshStatus();
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/setup", component: Setup },
      { path: "/login", component: slot },
      { path: "/", component: slot },
    ],
  });
  await router.push("/setup");
  const wrapper = mount(
    realControls
      ? defineComponent({ components: { Setup }, template: "<v-app><Setup /></v-app>" })
      : Setup,
    {
      ...(realControls ? { attachTo: document.body } : {}),
      global: {
        plugins: [router, ...(realControls ? [createVuetify({ components })] : [])],
        stubs: realControls ? {} : stubs,
      },
    }
  );
  await flushPromises();
  return { wrapper, router };
}
function button(wrapper: VueWrapper, text: string) {
  return wrapper.findAll("button").find((node) => node.text() === text)!;
}
async function unlock(wrapper: VueWrapper) {
  await wrapper.get('input[name="installation-token"]').setValue("deployment-secret");
  await wrapper.get('form[data-test="unlock"]').trigger("submit");
  await flushPromises();
}
beforeEach(() => {
  state = "setup";
  resumeStage = null;
  api.mockReset();
  api.mockImplementation(async (url) => {
    if (url === "/api/installation") return response({ state });
    if (url.endsWith("/session"))
      return resumeStage ? response({ csrfToken: "csrf", stage: resumeStage }) : response({}, 401);
    if (url.endsWith("/unlock")) return response({ csrfToken: "csrf", stage: "database" });
    if (url.endsWith("/database")) return response(report);
    throw new Error(`Unexpected ${url}`);
  });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    url === "/api/auth/providers" ? Promise.resolve(response({ provider: "ldap" })) : api(url, init)
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("first-run setup", () => {
  it("offers passwordless SAML verification and resumes the reviewed account after redirect", async () => {
    resumeStage = "administrator";
    let verified = false;
    const original = api.getMockImplementation()!;
    api.mockImplementation(async (url, init) => {
      if (url.endsWith("/saml/identity"))
        return response({
          identity: verified
            ? { username: "jdoe", firstName: "Jane", lastName: "Doe", email: null }
            : null,
        });
      if (url.endsWith("/saml/start")) return response({ url: "https://idp.invalid/sso" });
      return original(url, init);
    });
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      url === "/api/auth/providers"
        ? Promise.resolve(response({ provider: "saml" }))
        : api(url, init)
    );
    const redirect = vi.spyOn(authenticationNavigation, "redirect").mockImplementation(() => {});
    const { wrapper } = await mountSetup();
    expect(wrapper.find('input[name="ldap-password"]').exists()).toBe(false);
    await button(wrapper, "Verify with your organisation").trigger("click");
    await flushPromises();
    expect(redirect).toHaveBeenCalledWith("https://idp.invalid/sso");
    const call = api.mock.calls.find(([url]) => url.endsWith("/saml/start"))!;
    expect(call[1]?.headers).toMatchObject({ "X-Installation-CSRF": "csrf" });
    wrapper.unmount();
    verified = true;
    const resumed = await mountSetup();
    expect(resumed.wrapper.get('[data-test="canonical-username"]').text()).toBe("jdoe");
    expect(resumed.wrapper.find('input[name="completion-password"]').exists()).toBe(false);
    await resumed.wrapper.get('form[data-test="complete"]').trigger("submit");
    await flushPromises();
    const completion = api.mock.calls.filter(([url]) => url.endsWith("/saml/start")).at(-1)!;
    expect(JSON.parse(String(completion[1]?.body))).toEqual({
      complete: true,
      firstName: "Jane",
      lastName: "Doe",
    });
  });
  it("labels the verified PostgreSQL server version correctly", async () => {
    const { wrapper } = await mountSetup();
    await unlock(wrapper);
    await button(wrapper, "Check connection and privileges").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("PostgreSQL version");
    expect(wrapper.text()).toContain("18.7");
    expect(wrapper.text()).not.toContain("MySQL");
  });

  it.each([null, "ann@example.test"])(
    "formats the verified account identity with email %s",
    async (email) => {
      resumeStage = "administrator";
      const { wrapper } = await mountSetup();
      await wrapper.get('input[name="username"]').setValue("ann");
      await wrapper.get('input[name="ldap-password"]').setValue("synthetic-password");
      api.mockResolvedValueOnce(
        response({ username: "ann", firstName: "Ann", lastName: "Example", email })
      );
      await wrapper.get('form[data-test="ldap"]').trigger("submit");
      await flushPromises();
      const identity = wrapper.get('[data-test="canonical-username"]').element.parentElement!;
      expect(identity.textContent!.replace(/\s+/g, " ").trim()).toBe(
        `Sign-in verified. Account: ann${email ? ` · ${email}` : ""}`
      );
      wrapper.unmount();
    }
  );

  it("displays the diagnostic explanation and repair action while retaining the check button", async () => {
    const { wrapper } = await mountSetup();
    await unlock(wrapper);
    api.mockResolvedValueOnce(
      response(
        {
          code: "database_privileges",
          error:
            "PostgreSQL denied access. Ask the database administrator to grant the service account access to the schema configured in DATABASE_URL, then retry.",
        },
        409
      )
    );
    await button(wrapper, "Check connection and privileges").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("PostgreSQL denied access");
    expect(wrapper.text()).toContain("Ask the database administrator");
    expect(wrapper.text()).toContain("DATABASE_URL");
    expect(button(wrapper, "Check connection and privileges").exists()).toBe(true);
    expect(wrapper.text()).not.toContain("Schema verified");
  });
  it("shows an actionable error when the API disappears after the token form is displayed", async () => {
    const { wrapper } = await mountSetup();
    api.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await unlock(wrapper);
    expect(wrapper.text()).toContain("Cannot reach the API");
    expect(wrapper.text()).toContain("server/container logs");
    expect(wrapper.find('input[name="installation-token"]').element).toHaveProperty("value", "");
  });
  it("explains an HTML/empty proxy error instead of silently discarding a failed token submission", async () => {
    const { wrapper } = await mountSetup();
    api.mockResolvedValueOnce(response(null, 502));
    await unlock(wrapper);
    expect(wrapper.text()).toContain("API did not return an installation response");
    expect(wrapper.text()).toContain("server/container logs");
  });
  it("explains an unreachable API without offering a token form or making a session request", async () => {
    api.mockRejectedValue(new TypeError("Failed to fetch"));
    const { wrapper } = await mountSetup();
    expect(wrapper.text()).toContain("API unavailable");
    expect(wrapper.text()).toContain("server/container logs");
    expect(wrapper.find('form[data-test="unlock"]').exists()).toBe(false);
    expect(api.mock.calls.every(([url]) => url === "/api/installation")).toBe(true);
  });
  it("renders split database issues from the real client status parser without connection values", async () => {
    const secret = "synthetic-private-database-value";
    const issues = [
      { key: "DATABASE_HOST", reason: "missing" },
      { key: "DATABASE_PORT", reason: "invalid" },
      { key: "DATABASE_NAME", reason: "missing" },
      { key: "DATABASE_USERNAME", reason: "missing" },
      { key: "DATABASE_PASSWORD", reason: "invalid" },
    ];
    api.mockImplementation(async () =>
      response({
        state: "unavailable",
        configuration: {
          issues: issues.map((issue) => ({ ...issue, value: secret })),
          canUnlock: false,
          password: secret,
        },
      })
    );
    const { wrapper } = await mountSetup();
    expect(useInstallation().statusFailure.value).toBeNull();
    expect(
      wrapper.text().includes("Deployment configuration required"),
      "configuration heading renders"
    ).toBe(true);
    const renderedIssues = wrapper.findAll("li").map((node) => node.text());
    const expectedIssues = issues.map(
      (issue) =>
        `${issue.key}: ${issue.reason === "missing" ? "not configured" : "invalid configuration"}`
    );
    expect(renderedIssues, "only safe issue names and reasons render").toEqual(expectedIssues);
    expect(wrapper.html().includes(secret), "connection values must not render").toBe(false);
    expect(wrapper.find('form[data-test="unlock"]').exists()).toBe(false);
    expect(api.mock.calls.every(([url]) => url === "/api/installation")).toBe(true);
  });

  it.each(["configuration", "unreachable"])(
    "explains mutually exclusive native settings and URL credentials when %s",
    async (failure) => {
      if (failure === "unreachable") api.mockRejectedValue(new TypeError("Failed to fetch"));
      else
        api.mockImplementation(async () =>
          response({
            state: "unavailable",
            configuration: {
              issues: [{ key: "DATABASE_URL", reason: "invalid" }],
              canUnlock: false,
            },
          })
        );
      const { wrapper } = await mountSetup();
      const guidance = wrapper.text().replace(/\s+/g, " ");
      for (const key of [
        "DATABASE_HOST",
        "DATABASE_PORT",
        "DATABASE_NAME",
        "DATABASE_USERNAME",
        "DATABASE_PASSWORD",
        "DATABASE_URL",
      ]) {
        expect(guidance).toContain(key);
      }
      expect(guidance).toContain(
        "Configure DATABASE_HOST, DATABASE_PORT (defaults to 5432), DATABASE_NAME, DATABASE_USERNAME and DATABASE_PASSWORD, or use DATABASE_URL, not both."
      );
      expect(guidance).toContain("not both");
      expect(guidance).toContain("Do not URL-encode DATABASE_PASSWORD");
      expect(guidance).toContain("5432");
      expect(guidance).toContain("restart");
      expect(wrapper.find('form[data-test="unlock"]').exists()).toBe(false);
    }
  );

  it("lists missing deployment keys and checks repaired configuration after reloading", async () => {
    api.mockImplementation(async () =>
      response({
        state: "unavailable",
        configuration: {
          issues: [
            { key: "DATABASE_URL", reason: "missing" },
            { key: "INSTALLATION_TOKEN", reason: "missing" },
          ],
          canUnlock: false,
        },
      })
    );
    const { wrapper } = await mountSetup();
    expect(wrapper.text()).toContain("Deployment configuration required");
    expect(wrapper.text()).toContain("DATABASE_URL");
    expect(wrapper.text()).toContain("INSTALLATION_TOKEN");
    expect(wrapper.text()).toContain("restart");
    expect(wrapper.find('form[data-test="unlock"]').exists()).toBe(false);
    expect(api.mock.calls.every(([url]) => url === "/api/installation")).toBe(true);
    api.mockImplementation(async (url) =>
      url === "/api/installation" ? response({ state: "setup" }) : response({}, 401)
    );
    wrapper.unmount();
    const { wrapper: reloaded } = await mountSetup();
    expect(reloaded.find('form[data-test="unlock"]').exists()).toBe(true);
    expect(reloaded.text()).not.toContain("Deployment configuration required");
  });
  it("discards tested identity when a reload discovers an expired installer session", async () => {
    resumeStage = "administrator";
    const { wrapper } = await mountSetup();
    await wrapper.get('input[name="username"]').setValue("ann");
    await wrapper.get('input[name="ldap-password"]').setValue("test");
    api.mockResolvedValueOnce(
      response({ username: "ann", firstName: "Ann", lastName: "Example", email: null })
    );
    await wrapper.get('form[data-test="ldap"]').trigger("submit");
    await flushPromises();
    await wrapper.get('input[name="completion-password"]').setValue("wrong");
    api.mockResolvedValueOnce(response({ error: "Fresh directory authentication failed." }, 422));
    await wrapper.get('form[data-test="complete"]').trigger("submit");
    await flushPromises();
    resumeStage = null;
    wrapper.unmount();
    const { wrapper: reloaded } = await mountSetup();
    api.mockResolvedValueOnce(response({ csrfToken: "new", stage: "administrator" }));
    await unlock(reloaded);
    expect(reloaded.find('form[data-test="complete"]').exists()).toBe(false);
    expect(reloaded.find('form[data-test="ldap"]').exists()).toBe(true);
  });

  it("clears a final password even when local name validation prevents submission", async () => {
    resumeStage = "administrator";
    const { wrapper } = await mountSetup();
    await wrapper.get('input[name="username"]').setValue("ann");
    await wrapper.get('input[name="ldap-password"]').setValue("test");
    api.mockResolvedValueOnce(
      response({ username: "ann", firstName: null, lastName: null, email: null })
    );
    await wrapper.get('form[data-test="ldap"]').trigger("submit");
    await flushPromises();
    await wrapper.get('input[name="completion-password"]').setValue("fresh");
    await wrapper.get('form[data-test="complete"]').trigger("submit");
    await flushPromises();
    expect(
      (wrapper.get('input[name="completion-password"]').element as HTMLInputElement).value
    ).toBe("");
    expect(api.mock.calls.some(([url]) => url.endsWith("/complete"))).toBe(false);
  });
  it("returns to installed login after reloading a closed installer session", async () => {
    api
      .mockImplementationOnce(async () => response({ state: "setup" }))
      .mockImplementationOnce(async () =>
        response({ error: "Installation is already complete." }, 409)
      );
    const { wrapper } = await mountSetup();
    expect(wrapper.text()).toContain("already complete");
    state = "ready";
    wrapper.unmount();
    const { router } = await mountSetup();
    expect(router.currentRoute.value.path).toBe("/login");
  });

  it.each(["+10:00", "-05:00"])("requires an IANA zone rather than the offset %s", async (zone) => {
    const { wrapper } = await mountSetup();
    await unlock(wrapper);
    await button(wrapper, "Check connection and privileges").trigger("click");
    await flushPromises();
    await wrapper.get('input[name="organisation-name"]').setValue("Example");
    await wrapper.get('input[name="time-zone"]').setValue(zone);
    await wrapper.get('form[data-test="schema"]').trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("valid IANA time zone");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  });
  it("runs the full wizard through real Vuetify forms and the shared confirmation dialog", async () => {
    vi.stubGlobal("visualViewport", null);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    const { wrapper } = await mountSetup(true);
    await unlock(wrapper);
    await button(wrapper, "Check connection and privileges").trigger("click");
    await flushPromises();
    await wrapper.get('input[name="organisation-name"]').setValue("Fictional organisation");
    await wrapper.get('input[name="time-zone"]').setValue("UTC");
    await wrapper.get('form[data-test="schema"]').trigger("submit");
    await flushPromises();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("owned_schema");
    api.mockResolvedValueOnce(response({ stage: "administrator" }));
    const confirm = Array.from(dialog!.querySelectorAll("button")).find(
      (node) => node.textContent?.trim() === "Initialise schema"
    )!;
    confirm.click();
    await flushPromises();
    await wrapper.get('input[name="username"]').setValue("directory-alias");
    await wrapper.get('input[name="ldap-password"]').setValue("fixture-only-test");
    api.mockResolvedValueOnce(
      response({
        username: "canonical",
        firstName: "Fictional",
        lastName: "Operator",
        email: null,
      })
    );
    await wrapper.get('form[data-test="ldap"]').trigger("submit");
    await flushPromises();
    expect(wrapper.get('[data-test="canonical-username"]').text()).toBe("canonical");
    expect(wrapper.find('input[name="username"]').exists()).toBe(false);
    await wrapper.get('input[name="completion-password"]').setValue("fixture-only-fresh");
    const enterApp = vi.spyOn(installationNavigation, "enterApp").mockImplementation(() => {});
    api.mockResolvedValueOnce(response({ complete: true }));
    await wrapper.get('form[data-test="complete"]').trigger("submit");
    await flushPromises();
    expect(enterApp).toHaveBeenCalledOnce();
    wrapper.unmount();
  });
  it("invalidates an earlier privilege report if a later probe fails", async () => {
    const { wrapper } = await mountSetup();
    await unlock(wrapper);
    await button(wrapper, "Check connection and privileges").trigger("click");
    await flushPromises();
    expect(wrapper.find('form[data-test="schema"]').exists()).toBe(true);
    api.mockResolvedValueOnce(response({ error: "Database is no longer reachable." }, 503));
    await button(wrapper, "Check connection and privileges").trigger("click");
    await flushPromises();
    expect(wrapper.find('form[data-test="schema"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("owned_schema");
  });

  it("allows unavailable diagnostics but waits for confirmed setup status before offering schema initialisation", async () => {
    state = "unavailable";
    const { wrapper } = await mountSetup();
    await unlock(wrapper);
    await button(wrapper, "Check connection and privileges").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("owned_schema");
    expect(wrapper.find('form[data-test="schema"]').exists()).toBe(false);
    state = "setup";
    wrapper.unmount();
    const { wrapper: reloaded } = await mountSetup();
    expect(reloaded.find('input[name="installation-token"]').exists()).toBe(true);
  });

  it("shows a final authentication error, clears the password, and retries without losing confirmed names", async () => {
    resumeStage = "administrator";
    const { wrapper } = await mountSetup();
    await wrapper.get('input[name="username"]').setValue("ann");
    await wrapper.get('input[name="ldap-password"]').setValue("test");
    api.mockResolvedValueOnce(
      response({ username: "ann", firstName: "Ann", lastName: "Example", email: null })
    );
    await wrapper.get('form[data-test="ldap"]').trigger("submit");
    await flushPromises();
    await wrapper.get('input[name="first-name"]').setValue("Anne");
    await wrapper.get('input[name="completion-password"]').setValue("wrong");
    api.mockResolvedValueOnce(response({ error: "Fresh directory authentication failed." }, 422));
    await wrapper.get('form[data-test="complete"]').trigger("submit");
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain("Fresh directory authentication failed");
    expect(
      (wrapper.get('input[name="completion-password"]').element as HTMLInputElement).value
    ).toBe("");
    expect((wrapper.get('input[name="first-name"]').element as HTMLInputElement).value).toBe(
      "Anne"
    );
    await button(wrapper, "Use another account").trigger("click");
    expect(wrapper.find('form[data-test="complete"]').exists()).toBe(false);
    expect((wrapper.get('input[name="ldap-password"]').element as HTMLInputElement).value).toBe("");
  });
  it("ignores an LDAP result after credentials change and never accepts duplicate submissions", async () => {
    resumeStage = "administrator";
    const { wrapper } = await mountSetup();
    await wrapper.get('input[name="username"]').setValue("ann");
    await wrapper.get('input[name="ldap-password"]').setValue("secret");
    let resolve!: (value: Response) => void;
    api.mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        })
    );
    await wrapper.get('form[data-test="ldap"]').trigger("submit");
    await wrapper.get('form[data-test="ldap"]').trigger("submit");
    expect(api.mock.calls.filter(([url]) => url.endsWith("/ldap"))).toHaveLength(1);
    wrapper.get('input[name="username"]').element.removeAttribute("disabled");
    await wrapper.get('input[name="username"]').setValue("someone-else");
    resolve(response({ username: "ann", firstName: "Ann", lastName: "Example", email: null }));
    await flushPromises();
    expect(wrapper.find('form[data-test="complete"]').exists()).toBe(false);
    expect((wrapper.get('input[name="ldap-password"]').element as HTMLInputElement).value).toBe("");
  });

  it.each(["navigation", "changed-password"])(
    "ignores a pending completion after %s",
    async (change) => {
      resumeStage = "administrator";
      const { wrapper } = await mountSetup();
      await wrapper.get('input[name="username"]').setValue("ann");
      await wrapper.get('input[name="ldap-password"]').setValue("secret");
      api.mockResolvedValueOnce(
        response({ username: "ann", firstName: "Ann", lastName: "Example", email: null })
      );
      await wrapper.get('form[data-test="ldap"]').trigger("submit");
      await flushPromises();
      await wrapper.get('input[name="completion-password"]').setValue("fresh");
      let resolve!: (value: Response) => void;
      api.mockImplementationOnce(
        () =>
          new Promise<Response>((done) => {
            resolve = done;
          })
      );
      const enterApp = vi.spyOn(installationNavigation, "enterApp").mockImplementation(() => {});
      await wrapper.get('form[data-test="complete"]').trigger("submit");
      await wrapper.get('form[data-test="complete"]').trigger("submit");
      expect(api.mock.calls.filter(([url]) => url.endsWith("/complete"))).toHaveLength(1);
      if (change === "navigation") wrapper.unmount();
      else {
        wrapper.get('input[name="completion-password"]').element.removeAttribute("disabled");
        await wrapper.get('input[name="completion-password"]').setValue("changed");
      }
      resolve(response({ complete: true }));
      await flushPromises();
      expect(enterApp).not.toHaveBeenCalled();
      enterApp.mockRestore();
    }
  );
  it("resumes administrator setup, tests LDAP without creating an account, then freshly authenticates the canonical identity to complete and enter the app", async () => {
    resumeStage = "administrator";
    const { wrapper } = await mountSetup();
    expect(wrapper.text()).toContain("First administrator");
    expect(wrapper.find('input[name="organisation-name"]').exists()).toBe(false);
    await wrapper.get('input[name="username"]').setValue("Ann.Example");
    await wrapper.get('input[name="ldap-password"]').setValue("test-secret");
    api.mockResolvedValueOnce(
      response({
        username: "ann",
        firstName: null,
        lastName: "Example",
        email: "ann@example.test",
      })
    );
    await wrapper.get('form[data-test="ldap"]').trigger("submit");
    await flushPromises();
    expect(api).toHaveBeenLastCalledWith(
      "/api/installation/ldap",
      expect.objectContaining({
        body: JSON.stringify({ username: "Ann.Example", password: "test-secret" }),
      })
    );
    expect(wrapper.text()).toContain("ann@example.test");
    expect(wrapper.get('[data-test="canonical-username"]').text()).toBe("ann");
    expect(
      (wrapper.get('input[name="completion-password"]').element as HTMLInputElement).value
    ).toBe("");
    expect(api.mock.calls.some(([url]) => url.endsWith("/complete"))).toBe(false);
    await wrapper.get('form[data-test="complete"]').trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("first and last name");
    await wrapper.get('input[name="first-name"]').setValue("Ann");
    await wrapper.get('input[name="completion-password"]').setValue("fresh-secret");
    const enterApp = vi.spyOn(installationNavigation, "enterApp").mockImplementation(() => {});
    api.mockResolvedValueOnce(response({ complete: true }));
    await wrapper.get('form[data-test="complete"]').trigger("submit");
    await flushPromises();
    expect(api).toHaveBeenLastCalledWith(
      "/api/installation/complete",
      expect.objectContaining({
        headers: { "Content-Type": "application/json", "X-Installation-CSRF": "csrf" },
        body: JSON.stringify({
          username: "ann",
          password: "fresh-secret",
          firstName: "Ann",
          lastName: "Example",
        }),
      })
    );
    expect(enterApp).toHaveBeenCalledOnce();
    expect(
      api.mock.calls.some(
        ([url]) =>
          url.endsWith("/database") || url.endsWith("/initialize") || url === "/api/auth/me"
      )
    ).toBe(false);
    enterApp.mockRestore();
  });

  it("clears failed LDAP credentials but preserves the username for a real retry", async () => {
    resumeStage = "administrator";
    const { wrapper } = await mountSetup();
    await wrapper.get('input[name="username"]').setValue("ann");
    await wrapper.get('input[name="ldap-password"]').setValue("wrong");
    api.mockResolvedValueOnce(response({ error: "Directory sign-in was not accepted." }, 422));
    await wrapper.get('form[data-test="ldap"]').trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("Directory sign-in was not accepted");
    expect((wrapper.get('input[name="username"]').element as HTMLInputElement).value).toBe("ann");
    expect((wrapper.get('input[name="ldap-password"]').element as HTMLInputElement).value).toBe("");
    await wrapper.get('input[name="ldap-password"]').setValue("retry");
    api.mockResolvedValueOnce(
      response({ username: "ann", firstName: "Ann", lastName: "Example", email: null })
    );
    await wrapper.get('form[data-test="ldap"]').trigger("submit");
    await flushPromises();
    expect(wrapper.find('form[data-test="complete"]').exists()).toBe(true);
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });
  it("requires valid organisation inputs and shared confirmation of the exact checked schema before initialising", async () => {
    const { wrapper } = await mountSetup();
    await unlock(wrapper);
    expect(wrapper.find('form[data-test="schema"]').exists()).toBe(false);
    await button(wrapper, "Check connection and privileges").trigger("click");
    await flushPromises();
    await wrapper.get('input[name="organisation-name"]').setValue("Example organisation");
    await wrapper.get('input[name="time-zone"]').setValue("not/a-zone");
    await wrapper.get('form[data-test="schema"]').trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("valid IANA time zone");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    await wrapper.get('input[name="time-zone"]').setValue("Europe/London");
    await wrapper.get('form[data-test="schema"]').trigger("submit");
    await flushPromises();
    expect(wrapper.get('[role="dialog"]').text()).toContain("owned_schema");
    expect(api.mock.calls.some(([url]) => url.endsWith("/initialize"))).toBe(false);
    await button(wrapper, "Cancel").trigger("click");
    expect(api.mock.calls.some(([url]) => url.endsWith("/initialize"))).toBe(false);
    await wrapper.get('form[data-test="schema"]').trigger("submit");
    api.mockResolvedValueOnce(
      response({ error: "Initialisation interrupted. Retry safely." }, 503)
    );
    await button(wrapper, "Initialise schema").trigger("click");
    await flushPromises();
    expect(wrapper.get('[role="dialog"]').text()).toContain("Initialisation interrupted");
    expect((wrapper.get('input[name="organisation-name"]').element as HTMLInputElement).value).toBe(
      "Example organisation"
    );
    api.mockResolvedValueOnce(response({ stage: "administrator" }));
    await button(wrapper, "Initialise schema").trigger("click");
    await flushPromises();
    expect(api).toHaveBeenLastCalledWith(
      "/api/installation/initialize",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Installation-CSRF": "csrf" },
        body: JSON.stringify({
          organisationName: "Example organisation",
          timeZone: "Europe/London",
          confirmSchema: "owned_schema",
        }),
      })
    );
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("First administrator");
  });
  it("redirects installed /setup to login without any installer session or operations", async () => {
    state = "ready";
    const { wrapper, router } = await mountSetup();
    expect(router.currentRoute.value.path).toBe("/login");
    expect(wrapper.find("form").exists()).toBe(false);
    expect(api.mock.calls.map(([url]) => url)).toEqual(["/api/installation"]);
  });

  it.each(["blocked", "unavailable"])(
    "shows safe %s guidance and rechecks readiness on reload",
    async (status) => {
      state = status;
      const { wrapper } = await mountSetup();
      expect(wrapper.text()).toContain(
        status === "blocked" ? "Operator recovery required" : "Installation unavailable"
      );
      expect(wrapper.text()).toContain("No administrator");
      if (status === "blocked") {
        expect(wrapper.find('form[data-test="unlock"]').exists()).toBe(true);
        await unlock(wrapper);
        await button(wrapper, "Check connection and privileges").trigger("click");
        await flushPromises();
        expect(wrapper.text()).toContain("owned_schema");
        expect(wrapper.find('form[data-test="schema"]').exists()).toBe(false);
      } else {
        expect(wrapper.find('input[name="installation-token"]').exists()).toBe(true);
      }
      state = "setup";
      wrapper.unmount();
      const { wrapper: reloaded } = await mountSetup();
      expect(reloaded.find('input[name="installation-token"]').exists()).toBe(true);
      expect(reloaded.text()).not.toContain("Operator recovery required");
    }
  );

  it("preserves nonsecret inputs on a failed privilege probe and allows retry", async () => {
    const { wrapper } = await mountSetup();
    await unlock(wrapper);
    api.mockResolvedValueOnce(
      response({ error: "The configured account lacks schema privileges." }, 422)
    );
    await button(wrapper, "Check connection and privileges").trigger("click");
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain("lacks schema privileges");
    await button(wrapper, "Check connection and privileges").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("owned_schema");
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });
  it("exchanges the token, clears the field, and explicitly checks connection and temporary probe privileges", async () => {
    const storage = { setItem: vi.fn(), getItem: vi.fn() };
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("sessionStorage", storage);
    const { wrapper } = await mountSetup();
    expect(wrapper.text()).toContain("INSTALLATION_TOKEN");
    expect(wrapper.text()).toContain("Docker");
    await unlock(wrapper);
    expect(wrapper.find('input[name="installation-token"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("temporary probe tables");
    await button(wrapper, "Check connection and privileges").trigger("click");
    await flushPromises();
    expect(api).toHaveBeenCalledWith(
      "/api/installation/database",
      expect.objectContaining({
        method: "POST",
        body: "{}",
        headers: { "Content-Type": "application/json", "X-Installation-CSRF": "csrf" },
      })
    );
    expect(wrapper.text()).toContain("owned_schema");
    expect(wrapper.text()).toContain("app@host");
    expect(storage.setItem).not.toHaveBeenCalled();
  });
});
