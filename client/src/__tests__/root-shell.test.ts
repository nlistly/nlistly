import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory, type Router } from "vue-router";
import Root from "@/app/Root.vue";
import FeedbackDialog from "@/components/platform/FeedbackDialog.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import {
  accessError,
  adoptSession,
  clearSession,
  useCurrentUser,
} from "@/composables/platform/useCurrentUser";
import { useTheme } from "@/composables/platform/useTheme";
import appPkg from "../../../package.json";
import { appRoutes } from "./appRoutes";
import { resolveGuardDecision } from "@/lib/platform/authGuard";
import { useInstallation } from "@/composables/platform/useInstallation";
import { defaultMenuSettings, MENU_PAGES } from "@nlistly/shared";
import { useMenuSettings } from "@/composables/platform/useMenuSettings";

const SLOT_STUB = { template: "<div><slot /></div>" };
const STUBS = {
  FeedbackDialog: true,
  "v-app": SLOT_STUB,
  "v-app-bar": SLOT_STUB,
  "v-snackbar": { template: '<div v-if="$attrs.modelValue"><slot /><slot name="actions" /></div>' },
  "v-app-bar-nav-icon": true,
  "v-icon": true,
  "v-spacer": true,
  "v-chip": SLOT_STUB,
  "v-menu": SLOT_STUB,
  "v-progress-circular": true,
  "v-btn": { template: "<button><slot /></button>" },
  "v-container": SLOT_STUB,
  "v-main": SLOT_STUB,
  "v-card": SLOT_STUB,
  "v-navigation-drawer": { template: "<nav><slot /><footer><slot name='append' /></footer></nav>" },
  "v-list": { name: "VList", template: '<div data-test="nav-list"><slot /></div>' },
  "v-list-group": { template: '<div><slot name="activator" :props="{}" /><slot /></div>' },
  "v-list-subheader": true,
  "v-list-item": true,
  "v-avatar": true,
  "v-text-field": true,
  "v-form": { template: "<form><slot /></form>" },
  "router-link": { template: "<a><slot /></a>" },
};

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

function meResponse(overrides: Record<string, unknown> = {}) {
  return jsonResponse({
    username: "ann",
    displayName: "Ann A",
    role: "recruiter",
    employeeId: 42,
    firstName: "Ann",
    lastName: "A",
    ...overrides,
  });
}

type StubMap = Record<string, boolean | { template: string; name?: string }>;

async function mountShell(
  fetchImpl: (url: string, init?: RequestInit) => unknown,
  stubs: StubMap = STUBS
) {
  const router: Router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: { template: '<div data-test="routed-content" />' } },
      { path: "/login", component: { template: '<div data-test="login-page" />' } },
    ],
  });
  await router.push("/");
  await router.isReady();

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) =>
      url === "/api/installation" ? jsonResponse({ state: "ready" }) : fetchImpl(url, init)
    )
  );
  await useInstallation().refreshStatus();

  const wrapper = mount(Root, {
    global: {
      plugins: [router],
      stubs,
    },
  });
  await flushPromises();
  return { wrapper, router };
}

const DRAWER_STUBS = {
  ...STUBS,
  "v-list-item": { template: "<div><slot /></div>" },
};

describe("navigation drawer is role-gated", () => {
  beforeEach(() => {
    clearSession();
  });
  afterEach(() => {
    clearSession();
    vi.unstubAllGlobals();
  });

  it("opens feedback from the far-right app bar button with the signed-in context", async () => {
    const { wrapper } = await mountShell(
      (url) => (url === "/api/auth/me" ? meResponse() : jsonResponse(defaultMenuSettings())),
      DRAWER_STUBS
    );
    const button = wrapper.get('[aria-label="Provide feedback"]');
    await button.trigger("click");
    const dialog = wrapper.findComponent(FeedbackDialog);
    expect(dialog.exists()).toBe(true);
    expect(dialog.props("context")).toMatchObject({ name: "Ann A", pagePath: "/" });
    expect(wrapper.find('[role="status"]').exists()).toBe(false);
    dialog.vm.$emit("submitted");
    dialog.vm.$emit("update:modelValue", false);
    await flushPromises();
    expect(wrapper.findComponent(FeedbackDialog).exists()).toBe(false);
    expect(wrapper.get('[role="status"]').text()).toBe("Your feedback was submitted!");
    await wrapper.get('[aria-label="Dismiss feedback notification"]').trigger("click");
    expect(wrapper.find('[role="status"]').exists()).toBe(false);
  });

  it("opens configured groups by default without undoing user toggles on ordinary refresh", async () => {
    const settings = defaultMenuSettings();
    Object.assign(
      settings.nodes.find((n) => n.id === "group-settings")!,
      { icon: "mdi-cog-outline", expanded: true }
    );
    const { wrapper } = await mountShell(
      (url) =>
        url === "/api/auth/me"
          ? meResponse({ role: "admin" })
          : jsonResponse(structuredClone(settings)),
      DRAWER_STUBS
    );
    const list = wrapper.findComponent({ name: "VList" });
    expect(list.attributes("opened")).toBe("group-settings");
    expect(list.attributes("open-strategy")).toBe("multiple");
    expect(wrapper.find('[prepend-icon="mdi-cog-outline"]').exists()).toBe(true);
    list.vm.$emit("update:opened", []);
    await flushPromises();
    await useMenuSettings().load();
    await flushPromises();
    expect(list.attributes("opened")).toBe("");
    settings.version++;
    await useMenuSettings().load();
    await flushPromises();
    expect(list.attributes("opened")).toBe("group-settings");
  });

  it("applies saved ordering and disabled groups without affecting account controls", async () => {
    const settings = defaultMenuSettings();
    settings.nodes.find((n) => n.id === "home")!.enabled = false;
    settings.nodes.find((n) => n.id === "group-settings")!.enabled = false;
    settings.nodes.reverse();
    const { wrapper } = await mountShell(
      (url) => (url === "/api/auth/me" ? meResponse({ role: "admin" }) : jsonResponse(settings)),
      DRAWER_STUBS
    );
    const entries = wrapper.findAll("nav [to]");
    expect(entries[0]!.attributes("to")).toBe("/data-transfer/export");
    expect(wrapper.find('nav [to="/"]').exists()).toBe(false);
    expect(wrapper.find('nav [to="/admin"]').exists()).toBe(false);
    expect(wrapper.find('nav [aria-label="Sign out"]').exists()).toBe(true);
    expect(wrapper.find('nav [aria-label^="Open user page"]').exists()).toBe(true);
  });

  it("offers the basic Org directory to every app-enabled tier", async () => {
    for (const role of ["user", "recruiter", "manager", "admin", null] as const) {
      clearSession();
      const { wrapper } = await mountShell(
        (url) => (url === "/api/auth/me" ? meResponse({ role }) : jsonResponse(null)),
        DRAWER_STUBS
      );
      const entries = wrapper.findAll('nav [to="/org"]');
      expect(entries).toHaveLength(role === null ? 0 : 1);
      if (role) expect(entries[0]!.text()).toBe("Organisation");
      wrapper.unmount();
    }
  });

  it("filters menu destinations by current appointments, direct reports and security role", async () => {
    for (const [role, lead, reports] of [
      ["user", false, false],
      ["recruiter", false, false],
      ["manager", false, false],
      ["user", true, false],
      ["user", false, true],
      ["manager", true, true],
      ["admin", false, false],
      [null, true, true],
    ] as const) {
      clearSession();
      const { wrapper } = await mountShell((url) => {
        if (url === "/api/auth/me") return meResponse({ role });
        if (url === "/api/navigation") return jsonResponse(defaultMenuSettings());
        if (url === "/api/capability/context")
          return jsonResponse({
            employeeId: 42,
            disciplineIds: lead ? [10] : [],
            hasDirectReports: reports,
            teamIds: [],
          });
        throw new Error(`Unexpected request: ${url}`);
      }, DRAWER_STUBS);
      expect(wrapper.findAll('nav [to="/capability"]')).toHaveLength(0);
      const admin = role === "admin";
      if (admin)
        for (const page of MENU_PAGES)
          expect(wrapper.findAll(`nav [to="${page.to}"]`), page.title).toHaveLength(1);
      const recruitment = admin || role === "recruiter" || role === "manager";
      for (const [to, allowed] of [
        ["/capability/me", role !== null],
        ["/capability/team", admin || (role !== null && reports)],
        ["/capability/discipline", admin || (role !== null && lead)],
        ["/data-transfer/historical-import", admin || (role !== null && lead)],
        ["/data-transfer/workday-import", recruitment],
        ["/recruitment", recruitment],
        ["/applicants", recruitment],
        ["/reports", recruitment],
      ]) {
        const entries = wrapper.findAll(`nav [to="${to}"]`);
        expect(entries, `${role}, lead=${lead}, reports=${reports}: ${to}`).toHaveLength(
          allowed ? 1 : 0
        );
      }
      expect(
        resolveGuardDecision({ role, firstName: "Ann" }, false, {
          requiresAuth: true,
          requiresPermission: "view:capability",
        }).kind
      ).toBe(role === null ? "access-error" : "allow");
      wrapper.unmount();
    }
  });

  it("refreshes contextual menu eligibility on drawer opening without retaining revoked grants", async () => {
    let eligible = true;
    const { wrapper } = await mountShell((url) => {
      if (url === "/api/auth/me") return meResponse({ role: "user" });
      if (url === "/api/navigation") return jsonResponse(defaultMenuSettings());
      if (url === "/api/capability/context")
        return jsonResponse({
          employeeId: 42,
          disciplineIds: eligible ? [10] : [],
          hasDirectReports: eligible,
        });
      throw new Error(`Unexpected request: ${url}`);
    }, DRAWER_STUBS);
    expect(wrapper.find('nav [to="/capability/team"]').exists()).toBe(true);
    expect(wrapper.find('nav [to="/capability/discipline"]').exists()).toBe(true);
    eligible = false;
    await wrapper.get('[aria-label="Open navigation menu"]').trigger("click");
    await flushPromises();
    for (const to of [
      "/capability/team",
      "/capability/discipline",
      "/data-transfer/historical-import",
    ])
      expect(wrapper.find(`nav [to="${to}"]`).exists()).toBe(false);
  });

  it("keeps every capability deep link behind the matching route permission", async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
    await router.push("/capability");
    expect(router.currentRoute.value.path).toBe("/capability/me");
    for (const path of [
      "/capability/me",
      "/capability/team",
      "/capability/discipline",
      "/capability/discipline/expectations",
      "/capability/discipline/qualifications",
      "/capability/discipline/exceptions",
      "/capability/development",
      "/capability/reviews",
      "/capability/reviews/50",
      "/capability/teams/7",
      "/capability/mobility",
      "/capability/mobility/inbox",
      "/capability/frameworks",
    ]) {
      const resolved = router.resolve(path);
      expect(resolved.matched.length).toBeGreaterThan(1);
      expect(resolved.meta).toMatchObject({
        requiresAuth: true,
        requiresPermission: "view:capability",
      });
      expect(resolved.matched.at(-1)?.components?.default).toBeTruthy();
    }
  });

  it("does not register the retired standalone qualification expectations route", () => {
    const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
    expect(router.getRoutes().some((route) => route.path.includes("frameworks/:"))).toBe(false);
  });

  it("uses a dedicated global-view permission for the standalone Teams route", () => {
    const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
    expect(router.resolve("/teams").meta).toMatchObject({
      requiresAuth: true,
      requiresPermission: "view:teams",
    });
    for (const role of ["user", "recruiter", "manager", "admin", null] as const) {
      expect(
        resolveGuardDecision({ role, firstName: "Ann" }, false, router.resolve("/teams").meta).kind
      ).toBe(role === null ? "access-error" : "allow");
    }
  });

  it("keeps Capability Benchmarks behind settings authority rather than general capability access", () => {
    const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
    for (const path of ["/admin/capability/benchmarks", "/admin/capability"])
      expect(router.resolve(path).meta).toMatchObject({
        requiresAuth: true,
        requiresPermission: "manage:settings",
      });
    for (const role of ["user", "recruiter", "manager", "admin", null] as const) {
      expect(
        resolveGuardDecision({ role, firstName: "Ann" }, false, {
          requiresAuth: true,
          requiresPermission: "manage:settings",
        }).kind
      ).toBe(role === null ? "access-error" : role === "admin" ? "allow" : "redirect");
    }
  });

  it.each([
    ["/data-transfer/workday-import", "import:workday", ["recruiter", "manager", "admin"]],
    ["/data-transfer/historical-import", "import:historical-assessments", ["admin"]],
    ["/data-transfer/export", "export:data", ["admin"]],
  ] as const)("gates standalone %s with its own permission", (path, permission, allowedRoles) => {
    const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
    const meta = router.resolve(path).meta;
    expect(meta).toMatchObject({ requiresAuth: true, requiresPermission: permission });
    for (const role of ["user", "recruiter", "manager", "admin"] as const) {
      const allowed = (allowedRoles as readonly string[]).includes(role);
      expect(resolveGuardDecision({ role, firstName: "Fixture" }, false, meta).kind).toBe(
        allowed ? "allow" : "redirect"
      );
    }
  });

  it.each([
    [
      "user",
      {
        Recruitment: false,
        Employees: false,
        Applicants: false,
        Reports: false,
        "Workday import": false,
      },
    ],
    [
      "recruiter",
      {
        Recruitment: true,
        Employees: false,
        Applicants: true,
        Reports: true,
        "Workday import": true,
      },
    ],
    [
      "manager",
      {
        Recruitment: true,
        Employees: true,
        Applicants: true,
        Reports: true,
        "Workday import": true,
      },
    ],
    [
      "admin",
      {
        Recruitment: true,
        Employees: true,
        Applicants: true,
        Reports: true,
        "Workday import": true,
      },
    ],
  ] as const)("role %s → separate Employees and Applicants navigation", async (role, expected) => {
    const { wrapper } = await mountShell(
      (url) => (url === "/api/auth/me" ? meResponse({ role }) : jsonResponse(null)),
      DRAWER_STUBS
    );

    const text = wrapper.get("nav").text();
    expect(text).toContain("Home");
    expect(text).toContain("Interviews");
    expect(wrapper.find('[to="/applicants"]').exists()).toBe(expected.Applicants);
    expect(wrapper.find('[to="/employees"]').exists()).toBe(expected.Employees);
    expect(wrapper.find('[to="/teams"]').exists()).toBe(true);
    expect(wrapper.find('[to="/data-transfer/historical-import"]').exists()).toBe(role === "admin");
    expect(wrapper.find('[to="/data-transfer/export"]').exists()).toBe(role === "admin");
    expect(wrapper.find('nav [to="/recruitment"]').exists()).toBe(expected.Recruitment);
    for (const [title, visible] of Object.entries(expected)) {
      if (title === "Recruitment") continue; // The group can be visible through Interviews alone.
      const label = title === "Reports" ? "Recruitment Reporting" : title;
      if (visible) expect(text).toContain(label);
      else expect(text).not.toContain(label);
    }
  });
});

describe("historical importer navigation", () => {
  beforeEach(clearSession);
  afterEach(() => {
    clearSession();
    vi.unstubAllGlobals();
  });
  it("offers a baseline-user lead historical import without Workday or export authority", async () => {
    const { wrapper } = await mountShell(
      (url) =>
        url === "/api/auth/me"
          ? meResponse({ role: "user" })
          : jsonResponse({ employeeId: 42, disciplineIds: [10] }),
      DRAWER_STUBS
    );
    expect(wrapper.find('[to="/data-transfer/historical-import"]').exists()).toBe(true);
    expect(wrapper.find('[to="/data-transfer/workday-import"]').exists()).toBe(false);
    expect(wrapper.find('[to="/data-transfer/export"]').exists()).toBe(false);
  });
});

describe("Root shell state", () => {
  it("clears persistent notifications for actual identity changes, not ordinary same-user me refreshes", async () => {
    const close = vi.fn();
    const registration = { getNotifications: vi.fn().mockResolvedValue([{ close }]) };
    vi.stubGlobal("navigator", {
      serviceWorker: { getRegistration: vi.fn().mockResolvedValue(registration) },
    });
    const { wrapper } = await mountShell((url) =>
      url === "/api/auth/me" ? meResponse() : jsonResponse(null)
    );
    expect(close).toHaveBeenCalled();
    close.mockClear();
    await useCurrentUser().refreshMe();
    await flushPromises();
    expect(close).not.toHaveBeenCalled();
    const current = useCurrentUser().user.value!;
    adoptSession({ ...current, employeeId: 51, username: "bea" });
    await flushPromises();
    expect(close).toHaveBeenCalledOnce();
    close.mockClear();
    adoptSession({ ...current, role: null });
    await flushPromises();
    expect(close).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it.each(["recruiter", null] as const)(
    "ends explicit %s logout without unsubscribing a browser endpoint another document can reuse",
    async (role) => {
      const unsubscribe = vi.fn().mockRejectedValue(new Error("browser cleanup failed"));
      const registration = {
        getNotifications: vi.fn().mockResolvedValue([]),
        pushManager: { getSubscription: vi.fn().mockResolvedValue({ unsubscribe }) },
      };
      vi.stubGlobal("navigator", {
        serviceWorker: { getRegistration: vi.fn().mockResolvedValue(registration) },
      });
      const { wrapper, router } = await mountShell((url) =>
        url === "/api/auth/me" ? meResponse({ role }) : jsonResponse(null)
      );
      await wrapper
        .get(role ? '[aria-label="Sign out"]' : '[aria-label="Log out"]')
        .trigger("click");
      await flushPromises();
      expect(unsubscribe).not.toHaveBeenCalled();
      expect(useCurrentUser().user.value).toBeNull();
      expect(router.currentRoute.value.path).toBe("/login");
      expect(fetch).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" });
    }
  );

  beforeEach(() => {
    clearSession();
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => (store.has(k) ? store.get(k) : null),
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => void store.clear(),
    };
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal(
      "matchMedia",
      (q: string) =>
        ({
          matches: false,
          media: q,
          addEventListener() {},
          removeEventListener() {},
          addListener() {},
          removeListener() {},
        }) as unknown as MediaQueryList
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearSession();
  });

  it("signed-in with an app-enabled employee → renders routed content without an access error", async () => {
    const { wrapper } = await mountShell((url) =>
      url === "/api/auth/me" ? meResponse() : jsonResponse(null)
    );
    expect(wrapper.find('[data-test="routed-content"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("No app access");
    expect(wrapper.find('[aria-label="Log out"]').exists()).toBe(false);
  });

  it("shows the app version at the bottom of the drawer footer, matching the single source of truth", async () => {
    const { wrapper } = await mountShell((url) =>
      url === "/api/auth/me" ? meResponse() : jsonResponse(null)
    );
    const footer = wrapper.get("nav footer");
    expect(footer.text()).toContain(`v${appPkg.version}`);
    expect(appPkg.version).toBe(import.meta.env.VITE_APP_VERSION);
  });

  it("signed-in without an employee profile → explains the missing profile instead of rendering routed content", async () => {
    const { wrapper } = await mountShell((url) =>
      url === "/api/auth/me"
        ? meResponse({ employeeId: null, role: null, firstName: null, displayName: null })
        : jsonResponse(null)
    );
    expect(wrapper.get("h1").text()).toBe("No app access");
    expect(wrapper.get("p").text().replace(/\s+/g, " ")).toBe(
      "Your account is logged in, but there's no nlistly employee profile linked to it. Contact your administrator if you think that's a mistake."
    );
    expect(wrapper.find('[aria-label="Log out"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="routed-content"]').exists()).toBe(false);
    expect(wrapper.find("nav").exists()).toBe(false);
  });

  it("signed-in with an employee but no role → explains ungranted or revoked application access", async () => {
    const { wrapper } = await mountShell((url) =>
      url === "/api/auth/me" ? meResponse({ role: null }) : jsonResponse(null)
    );
    expect(wrapper.get("h1").text()).toBe("No app access");
    expect(wrapper.get("p").text().replace(/\s+/g, " ")).toBe(
      "Your account is logged in and linked to an employee, but application access has not been granted or has been revoked. Contact your administrator for help."
    );
    expect(wrapper.find('[aria-label="Log out"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="routed-content"]').exists()).toBe(false);
    expect(wrapper.find("nav").exists()).toBe(false);
  });

  it.each([
    { employeeId: null, role: null, firstName: null },
    { employeeId: 42, role: null, firstName: "Ann" },
  ])("logs out from the inline access error for $employeeId", async (employee) => {
    const { wrapper, router } = await mountShell((url) =>
      url === "/api/auth/me" ? meResponse(employee) : jsonResponse(null)
    );
    await wrapper.get('button[aria-label="Log out"]').trigger("click");
    await flushPromises();
    expect(fetch).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" });
    expect(accessError.value).toBe(false);
    expect(useCurrentUser().user.value).toBeNull();
    expect(router.currentRoute.value.path).toBe("/login");
    expect(wrapper.find('[data-test="login-page"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("No app access");
  });

  it("401 (not signed in) → loading finishes without an authenticated access-error message", async () => {
    const { wrapper } = await mountShell((url) =>
      url === "/api/auth/me" ? jsonResponse({}, false, 401) : jsonResponse(null)
    );
    expect(wrapper.findComponent(LoadingIndicator).exists()).toBe(false);
    expect(wrapper.text()).not.toContain("No app access");
    expect(wrapper.find('[aria-label="Log out"]').exists()).toBe(false);
  });

  it("adopts an account's packaged theme once without reverting live picks on navigation", async () => {
    const { wrapper, router } = await mountShell((url) =>
      url === "/api/auth/me"
        ? meResponse({ preferredScheme: "atlasDark", preferredMode: "system" })
        : jsonResponse(null)
    );
    expect(useTheme().themeName.value).toBe("atlasDark");
    useTheme().setScheme("paper");
    await flushPromises();
    await router.push("/");
    await flushPromises();
    expect(useTheme().themeName.value).toBe("paper");
    wrapper.unmount();
  });

  // Refreshed server preferences are snapshots, not a trigger to overwrite unsaved picks.
  it("signed-in: stored server theme is adopted once, and live changes survive the per-navigation session re-fetch", async () => {
    const { wrapper, router } = await mountShell((url) =>
      url === "/api/auth/me"
        ? meResponse({ preferredScheme: "corporate", preferredMode: "dark" })
        : jsonResponse(null)
    );
    expect(useTheme().themeName.value).toBe("dark");

    useTheme().setMode("light");
    await flushPromises();
    expect(useTheme().themeName.value).toBe("light");

    await router.push("/");
    await flushPromises();
    expect(useTheme().themeName.value).toBe("light");
    wrapper.unmount();
  });

  it("signed-in: adopting the stored preference never overrides an explicit local pick made after sign-in", async () => {
    const { wrapper } = await mountShell((url) =>
      url === "/api/auth/me"
        ? meResponse({ preferredScheme: "corporate", preferredMode: "system" })
        : jsonResponse(null)
    );
    expect(useTheme().themeName.value).toBe("light");

    useTheme().setMode("dark");
    await flushPromises();
    expect(useTheme().themeName.value).toBe("dark");
    wrapper.unmount();
  });
});
