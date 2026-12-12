import { DOMWrapper, flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, resolveComponent } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import type { InductionDetail as Detail, SecurityRole } from "@nlistly/shared";
import { appRoutes } from "@/__tests__/appRoutes";
import { decisionToRoute, resolveGuardDecision, type GuardMeta } from "@/lib/platform/authGuard";
import {
  accessError,
  adoptSession,
  clearSession,
  useCurrentUser,
  type CurrentUser,
} from "@/composables/platform/useCurrentUser";
import { components, createVuetify } from "vuetify/dist/vuetify.js";
import InductionDetail from "../InductionDetail.vue";

const counts = { pending: 0, done: 0, notApplicable: 0 };
function fixture(id: number, name: string): Detail {
  return {
    id,
    starterName: name,
    revision: 1,
    source: { kind: "manual", employeeId: 10 },
    lifecycle: "open",
    activePhase: "pre-induction",
    dates: {
      plannedEmploymentStartDate: null,
      plannedInductionStartDate: null,
      inductionDateSource: "unset",
    },
    orgUnit: { id: 1, name: "Example unit" },
    role: null,
    discipline: null,
    team: null,
    cohort: null,
    progress: counts,
    phaseProgress: { "pre-induction": counts, "in-induction": counts, "post-induction": counts },
    tasksByPhase: { "pre-induction": [], "in-induction": [], "post-induction": [] },
    notes: [],
    history: [],
    capabilities: {
      canEditPlanning: true,
      canChangeRoleDepartment: false,
      canMovePhase: true,
      canComplete: false,
      canCancel: true,
      canReopen: false,
      canAddNote: true,
      requiresEmptyChecklistReason: true,
      completionBlockers: ["post_phase_required"],
    },
  };
}
function badgeTask(): Detail["tasksByPhase"]["post-induction"][number] {
  return {
    id: 42,
    templateId: 7,
    templateVersion: 1,
    categoryId: 2,
    categoryVersion: 1,
    categoryName: "Equipment",
    categorySortOrder: 0,
    phase: "post-induction",
    title: "Return badge",
    description: "Hand it to reception",
    state: "pending",
    superseded: false,
    reason: null,
    changedAt: "2026-01-01T00:00:00Z",
    changedBy: { id: 1, name: "Task audit actor" },
  };
}
function session(id: number, role: SecurityRole = "induction"): CurrentUser {
  return {
    username: `employee-${id}`,
    employeeId: id,
    displayName: null,
    firstName: "Fixture",
    lastName: "Employee",
    role,
    preferredScheme: null,
    preferredMode: null,
  };
}
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const handles: (() => void)[] = [];
afterEach(() => {
  handles.splice(0).forEach((dispose) => dispose());
  vi.unstubAllGlobals();
  clearSession();
});
async function setup(
  read: (id: number) => Promise<Response>,
  write: (path: string, options: RequestInit) => Promise<Response> = async () =>
    response({ error: "Offline" }, 500)
) {
  let me = session(1);
  adoptSession(me);
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === "/api/auth/me") return response(me);
    if (options?.method) return write(path, options);
    return read(Number(path.split("/").at(-1)));
  });
  vi.stubGlobal("fetch", fetcher);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: appRoutes({ "/induction/:id": InductionDetail }),
  });
  router.beforeEach(async (to) => {
    const meta = to.meta as GuardMeta;
    const me = meta.requiresAuth ? await useCurrentUser().refreshMe() : null;
    return decisionToRoute(resolveGuardDecision(me, accessError.value, meta));
  });
  await router.push("/induction/1");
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
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {},
  }));
  const root = defineComponent({
    setup() {
      const VApp = resolveComponent("VApp");
      return () => h(VApp, null, () => h(RouterView));
    },
  });
  const wrapper = mount(root, {
    attachTo: document.body,
    global: { plugins: [router, createVuetify({ components })] },
  });
  handles.push(() => wrapper.unmount());
  await flushPromises();
  const documentRoot = new DOMWrapper(document.body);
  return {
    wrapper,
    documentRoot,
    router,
    fetcher,
    tab: (label: string) =>
      wrapper.findAll('[role="tab"]').find((node) => node.text().startsWith(label))!,
    button: (label: string) =>
      documentRoot.findAll("button").find((node) => node.text() === label)!,
    field(label: string) {
      const id = documentRoot
        .findAll("label[for]")
        .find((node) => node.text() === label)
        ?.attributes("for");
      return documentRoot.get<HTMLTextAreaElement>(`textarea[id="${id}"]`);
    },
    replace(id: number, role?: SecurityRole) {
      me = session(id, role);
      adoptSession(me);
    },
  };
}

describe("induction detail lifecycle", () => {
  it("removes the current cohort without selecting a replacement", async () => {
    const initial = { ...fixture(1, "Starter"), cohort: { id: 12, name: "Orientation" } };
    const { wrapper, button, fetcher } = await setup(async () => response(initial));
    fetcher.mockImplementation(async (path, options) => {
      if (path.startsWith("/api/induction/cohorts?")) return response({ items: [], total: 0 });
      expect(path).toBe("/api/induction/1/cohort");
      expect(options?.method).toBe("PUT");
      expect(JSON.parse(String(options?.body))).toEqual({ expectedRevision: 1, cohortId: null });
      return response({ ...initial, cohort: null, revision: 2 });
    });
    await wrapper.get("details > summary").trigger("click");
    await button("Change cohort").trigger("click");
    await flushPromises();
    await button("Remove from current cohort").trigger("click");
    await button("Continue").trigger("click");
    await flushPromises();
    await button("Confirm").trigger("click");
    await flushPromises();
    expect(fetcher.mock.calls.at(-1)?.[0]).toBe("/api/induction/1/cohort");
  });
  it("opens employee linking for the source profile without leaving the induction", async () => {
    const initial = fixture(1, "Starter");
    initial.source = {
      kind: "recruitment",
      applicationId: 24,
      rarLink: "ENG-0024",
      applicantProfileId: 83,
      recruitmentHref: "/hiring-decisions/2?applicantId=24",
    };
    const { router, replace, button, fetcher, documentRoot, wrapper } = await setup(async () =>
      response(initial)
    );
    replace(1, "admin");
    await flushPromises();
    fetcher.mockImplementation(async (path) => {
      if (path === "/api/applicant-profiles/83")
        return response({ id: 83, employeeId: null, firstName: "Test", lastName: "Starter" });
      if (path === "/api/employee-options")
        return response({ teams: [], roles: [], locations: [], competencies: [] });
      if (path === "/api/organisation/options") return response({ units: [] });
      if (path === "/api/employees") return response([]);
      throw new Error(`Unexpected request ${path}`);
    });
    await wrapper.get("details > summary").trigger("click");
    expect(wrapper.text()).toContain("ENG-0024");
    expect(wrapper.text()).not.toContain("Application #24");
    await button("Link to employee").trigger("click");
    await flushPromises();
    expect(documentRoot.get('[role="dialog"]').text()).toContain("Create or link employee");
    expect(
      documentRoot.get<HTMLInputElement>('[data-test="employee-first-name"] input').element.value
    ).toBe("Test");
    expect(router.currentRoute.value.fullPath).toBe("/induction/1");
  });
  it("shows the starter and cohort above a collapsed plan and keeps the plan open when browsing", async () => {
    const initial: Detail = {
      ...fixture(1, "Test Starter"),
      activePhase: "in-induction",
      role: { id: 8, name: "Software Engineer" },
      team: { id: 9, name: "Platform Engineering" },
      cohort: { id: 12, name: "March intake" },
    };
    const { wrapper, fetcher, tab } = await setup(async () => response(initial));
    const header = wrapper.get("header");
    const details = wrapper.get<HTMLDetailsElement>("details");
    const summary = details.get("summary");
    expect(header.get("h1").text()).toBe(initial.starterName);
    expect(header.text().toLowerCase()).toContain("open");
    expect(header.text()).toContain("Software Engineer · Platform Engineering");
    expect(header.text()).toContain("In-induction");
    expect(summary.text()).toContain("Starter details");
    expect(summary.text()).toContain("March intake");
    expect(details.element.open).toBe(false);
    expect(tab("In-induction").attributes("aria-selected")).toBe("true");
    expect(tab("In-induction").text()).toContain("Active");
    await summary.trigger("click");
    expect(details.element.open).toBe(true);
    expect(details.text()).toContain("Software Engineer");
    expect(details.text()).toContain("Platform Engineering");
    expect(details.text()).toContain("Edit plan");
    await tab("Notes").trigger("click");
    expect(wrapper.text()).toContain("No notes yet.");
    expect(details.element.open).toBe(true);
    expect(tab("Notes").attributes("aria-selected")).toBe("true");
    expect(tab("In-induction").text()).toContain("Active");
    expect(tab("In-induction").attributes("aria-selected")).toBe("false");
    expect(fetcher.mock.calls.filter(([, options]) => options?.method)).toHaveLength(0);
  });
  it("links each tab to its labelled panel and selects the panel when keyboard focus moves", async () => {
    const { wrapper } = await setup(async () => response(fixture(1, "Starter")));
    const tabList = wrapper.get('[role="tablist"]');
    const tabs = tabList.findAll<HTMLButtonElement>('[role="tab"]');
    const tabIds = tabs.map((tab) => tab.attributes("id"));
    const panelIds = tabs.map((tab) => tab.attributes("aria-controls"));
    expect(tabIds).toHaveLength(5);
    expect(new Set([...tabIds, ...panelIds]).size).toBe(10);
    for (const tab of tabs) {
      await tab.trigger("click");
      const tabId = tab.attributes("id");
      const panelId = tab.attributes("aria-controls");
      expect(tabId).toBeTruthy();
      expect(panelId).toBeTruthy();
      const panel = wrapper.get(`[role="tabpanel"][id="${panelId}"]`);
      expect(panel.attributes("aria-labelledby")).toBe(tabId);
      expect(panel.isVisible()).toBe(true);
    }
    expect(tabs.map((tab) => tab.attributes("id"))).toEqual(tabIds);
    expect(tabs.map((tab) => tab.attributes("aria-controls"))).toEqual(panelIds);
    const first = tabs[0]!;
    const next = tabs[1]!;
    const last = tabs[4]!;
    last.element.focus();
    await last.trigger("keydown", { key: "Home" });
    expect(document.activeElement).toBe(first.element);
    expect(first.attributes("aria-selected")).toBe("true");
    const forward =
      tabList.attributes("aria-orientation") === "vertical" ? "ArrowDown" : "ArrowRight";
    await first.trigger("keydown", { key: forward });
    expect(document.activeElement).toBe(next.element);
    expect(next.attributes("aria-selected")).toBe("true");
  });

  it("updates a future checklist item via a checkbox without exposing task provenance", async () => {
    const initial = fixture(1, "Starter");
    const task = badgeTask();
    initial.tasksByPhase["post-induction"] = [
      task,
      { ...task, id: 43, title: "Return key", state: "done" },
      { ...task, id: 44, title: "Return pass", state: "not_applicable", reason: "No pass issued" },
      { ...task, id: 45, title: "Return fob", superseded: true },
    ];
    initial.phaseProgress["post-induction"] = { pending: 1, done: 1, notApplicable: 1 };
    const updated = structuredClone(initial);
    updated.revision = 2;
    updated.tasksByPhase["post-induction"][0]!.state = "done";
    updated.phaseProgress["post-induction"] = { pending: 0, done: 2, notApplicable: 1 };
    let finish!: (response: Response) => void;
    const write = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          })
      )
      .mockResolvedValueOnce(response(initial));
    const { wrapper, tab, fetcher } = await setup(async () => response(initial), write);
    expect(tab("Pre-induction").text()).toContain("0 pending");
    expect(tab("Post-induction").text()).toContain("1 pending");
    await tab("Post-induction").trigger("click");
    const panel = wrapper.get(`#${tab("Post-induction").attributes("aria-controls")}`);
    const pendingChip = () =>
      wrapper
        .findAllComponents({ name: "VChip" })
        .find((chip) => panel.element.contains(chip.element) && chip.text().endsWith("pending"));
    expect(pendingChip()?.props("color")).toBe("amber");
    expect(panel.text()).toContain("2 of 3 resolved");
    expect(wrapper.text()).toContain("Equipment");
    expect(wrapper.text()).toContain("Hand it to reception");
    expect(wrapper.text()).not.toContain("Task audit actor");
    const checkbox = wrapper.get<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Mark Return badge done"]'
    );
    await checkbox.setValue(true);
    expect(checkbox.element.disabled).toBe(true);
    expect(checkbox.element.checked).toBe(false);
    await checkbox.trigger("input");
    expect(write).toHaveBeenCalledTimes(1);
    finish(response(updated));
    await flushPromises();
    expect(checkbox.element.checked).toBe(true);
    expect(tab("Post-induction").text()).toContain("0 pending");
    expect(panel.text()).toContain("0 pending");
    expect(pendingChip()?.props("color")).not.toBe("amber");
    expect(panel.text()).toContain("3 of 3 resolved");
    await checkbox.setValue(false);
    await flushPromises();
    expect(checkbox.element.checked).toBe(false);
    expect(tab("Post-induction").attributes("aria-selected")).toBe("true");
    expect(tab("Pre-induction").text()).toContain("Active");
    expect(
      fetcher.mock.calls
        .filter(([, options]) => options?.method)
        .map(([path, options]) => [path, options?.method, JSON.parse(String(options?.body))])
    ).toEqual([
      ["/api/induction/1/tasks/42/state", "PUT", { expectedRevision: 1, state: "done" }],
      ["/api/induction/1/tasks/42/state", "PUT", { expectedRevision: 2, state: "pending" }],
    ]);
  });

  it("opens phase blockers and advance from the FAB, then uses the existing confirmation", async () => {
    const { wrapper, documentRoot, button, fetcher } = await setup(async () =>
      response(fixture(1, "Starter"))
    );
    expect(wrapper.text()).not.toContain("Move to Post-induction.");
    await wrapper.get("details > summary").trigger("click");
    const fab = button("Manage induction");
    expect(fab.attributes("aria-haspopup")).toBe("dialog");
    await fab.trigger("click");
    const dialog = documentRoot.get('[role="dialog"].v-overlay--active');
    expect(dialog.text()).toContain("Active phase: Pre-induction");
    expect(dialog.text()).toContain("Move to Post-induction.");
    expect(dialog.text()).toContain("Checklist is empty.");
    expect(button("Complete induction").element.disabled).toBe(true);
    expect(button("Edit plan").element.disabled).toBe(true);
    await button("Advance to In-induction").trigger("click");
    expect(
      documentRoot.findAll('[role="dialog"].v-overlay--active').map((node) => node.text())
    ).toEqual([expect.stringContaining("Advance to In-induction")]);
    expect(fetcher.mock.calls.filter(([, options]) => options?.method)).toHaveLength(0);
  });

  it("does not let a closed or superseded checklist row write", async () => {
    const open = fixture(1, "Starter");
    open.tasksByPhase["pre-induction"] = [
      { ...badgeTask(), phase: "pre-induction", superseded: true },
    ];
    const closed = fixture(2, "Signed off starter");
    closed.lifecycle = "completed";
    closed.activePhase = "post-induction";
    closed.tasksByPhase["post-induction"] = [badgeTask()];
    const write = vi.fn(async () => response({ error: "Unexpected write" }, 500));
    const { wrapper, router } = await setup(
      async (id) => response(id === 1 ? open : closed),
      write
    );
    const checkbox = () =>
      wrapper.get<HTMLInputElement>('input[aria-label="Mark Return badge done"]');
    expect(checkbox().element.disabled).toBe(true);
    expect(wrapper.text()).toContain("Superseded");
    await checkbox().setValue(true);
    await router.push("/induction/2");
    await flushPromises();
    expect(checkbox().element.disabled).toBe(true);
    await checkbox().setValue(true);
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps a failed reopen preview in the phase dialog without replaying it", async () => {
    const detail = fixture(1, "Signed off starter");
    detail.lifecycle = "completed";
    detail.capabilities.canReopen = true;
    let finish!: (result: Response) => void;
    const write = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    const { documentRoot, button, fetcher, replace } = await setup(
      async () => response(detail),
      write
    );
    replace(2, "manager");
    await flushPromises();
    const activeDialogs = () => documentRoot.findAll('[role="dialog"].v-overlay--active');
    await button("Manage induction").trigger("click");
    await button("Re-open induction").trigger("click");
    const close = button("Close");
    const review = button("Re-open induction");
    expect(close.element.disabled).toBe(true);
    expect(review.element.disabled).toBe(true);
    await close.trigger("click");
    await review.trigger("click");
    expect(activeDialogs()).toHaveLength(1);
    expect(write).toHaveBeenCalledTimes(1);
    finish(response({ error: "Reopen preview failed" }, 500));
    await flushPromises();
    expect(activeDialogs()).toHaveLength(1);
    expect(activeDialogs()[0]!.text()).toContain("Active phase:");
    expect(activeDialogs()[0]!.text()).toContain("Reopen preview failed");
    expect(documentRoot.find('[data-test="confirm-title"]').exists()).toBe(false);
    expect(close.element.disabled).toBe(false);
    await close.trigger("click");
    expect(activeDialogs()).toHaveLength(0);
    expect(
      fetcher.mock.calls
        .filter(([, options]) => options?.method)
        .map(([path, options]) => [path, options?.method])
    ).toEqual([["/api/induction/1/reopen/preview", "POST"]]);
  });

  it("drops the old phase panel, selected tab and pending reopen preview on context changes", async () => {
    const old = fixture(1, "Old starter");
    old.lifecycle = "completed";
    old.capabilities.canReopen = true;
    let finish!: (result: Response) => void;
    const write = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    const { wrapper, router, documentRoot, replace, button, tab } = await setup(
      async (id) => response(id === 1 ? old : fixture(2, "New starter")),
      write
    );
    const activeDialog = () => documentRoot.find('[role="dialog"].v-overlay--active');
    replace(2, "manager");
    await flushPromises();
    await wrapper.get("details > summary").trigger("click");
    expect(wrapper.get<HTMLDetailsElement>("details").element.open).toBe(true);
    await tab("History").trigger("click");
    await button("Manage induction").trigger("click");
    await button("Re-open induction").trigger("click");
    expect(write.mock.calls).toHaveLength(1);
    expect(button("Close").element.disabled).toBe(true);
    expect(activeDialog().exists()).toBe(true);
    await router.push("/induction/2");
    await flushPromises();
    expect(wrapper.text()).toContain("New starter");
    expect(wrapper.get<HTMLDetailsElement>("details").element.open).toBe(false);
    expect(tab("Pre-induction").attributes("aria-selected")).toBe("true");
    expect(activeDialog().exists()).toBe(false);
    finish(response({ previewToken: "obsolete", add: [], dates: old.dates }));
    await flushPromises();
    expect(activeDialog().exists()).toBe(false);
    await tab("Notes").trigger("click");
    await button("Manage induction").trigger("click");
    expect(activeDialog().exists()).toBe(true);
    replace(3, "manager");
    await flushPromises();
    expect(tab("Pre-induction").attributes("aria-selected")).toBe("true");
    expect(activeDialog().exists()).toBe(false);
  });

  it.each([
    ["user", false, false],
    ["recruiter", false, false],
    ["induction", true, false],
    ["manager", true, false],
    ["admin", true, true],
  ] as const)(
    "uses the application route permission matrix for %s",
    async (role, operate, settings) => {
      const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
      router.beforeEach((to) =>
        decisionToRoute(resolveGuardDecision(session(1, role), false, to.meta))
      );
      for (const [path, allowed] of [
        ["/induction", operate],
        ["/induction/1", operate],
        ["/admin/induction", settings],
      ] as const) {
        await router.push(path);
        expect(router.currentRoute.value.path).toBe(allowed ? path : "/");
      }
    }
  );

  it("allows work in a future phase and asks for an explanation before sending a waiver", async () => {
    const initial = fixture(1, "Starter");
    initial.tasksByPhase["post-induction"] = [badgeTask()];
    const updated = structuredClone(initial);
    updated.revision = 2;
    updated.tasksByPhase["post-induction"][0]!.state = "not_applicable";
    updated.tasksByPhase["post-induction"][0]!.reason = "Badge was not issued";
    const { wrapper, fetcher, tab, button, field } = await setup(
      async () => response(initial),
      async (_path, options) =>
        response(JSON.parse(String(options.body)).state === "pending" ? initial : updated)
    );
    await tab("Post-induction").trigger("click");
    await button("Not applicable").trigger("click");
    expect(button("Continue").attributes("disabled")).toBeDefined();
    await field("Reason (required)").setValue("Badge was not issued");
    await button("Continue").trigger("click");
    expect(fetcher.mock.calls.some(([path]) => path.endsWith("/state"))).toBe(false);
    await button("Confirm").trigger("click");
    await flushPromises();
    const command = fetcher.mock.calls.find(
      ([path]) => path === "/api/induction/1/tasks/42/state"
    )?.[1];
    expect(command?.method).toBe("PUT");
    expect(JSON.parse(String(command?.body))).toEqual({
      expectedRevision: 1,
      state: "not_applicable",
      reason: "Badge was not issued",
    });
    const checkbox = wrapper.get<HTMLInputElement>('input[aria-label="Mark Return badge done"]');
    expect(checkbox.element.indeterminate).toBe(true);
    expect(wrapper.text()).toContain("Reason: Badge was not issued");
    await button("Mark pending").trigger("click");
    await flushPromises();
    expect(checkbox.element.indeterminate).toBe(false);
    expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual({
      expectedRevision: 2,
      state: "pending",
    });
    expect(tab("Pre-induction").text()).toContain("Active");
  });

  it("keeps the note draft on same-session router refresh and a failed write; consumes a successful write without a follow-up read", async () => {
    const initial = fixture(1, "First starter");
    const auditDate = "2026-01-01T00:00:00Z";
    initial.history = [
      {
        id: 1,
        action: "created",
        actor: { id: 2, name: "History actor" },
        createdAt: auditDate,
        summary: "Induction created",
      },
    ];
    const saved: Detail = {
      ...initial,
      notes: [
        {
          id: 1,
          author: { id: 1, name: "Note author" },
          canDelete: true,
          canEdit: true,
          body: "A draft",
          createdAt: "2026-01-01T00:00:00Z",
          editedAt: null,
        },
      ],
    };
    const write = vi
      .fn()
      .mockResolvedValueOnce(response({ error: "Offline" }, 500))
      .mockResolvedValueOnce(response(saved));
    const { wrapper, router, fetcher, tab, field } = await setup(
      async () => response(initial),
      write
    );
    await tab("Notes").trigger("click");
    await field("New note").setValue("A draft");
    await tab("History").trigger("click");
    expect(tab("History").attributes("aria-selected")).toBe("true");
    expect(wrapper.text()).toContain(
      `Induction created · History actor · ${new Date(auditDate).toLocaleString()}`
    );
    await tab("Notes").trigger("click");
    expect(field("New note").element.value).toBe("A draft");
    await router.push("/induction/1?keep=1#notes");
    await flushPromises();
    const button = wrapper.findAll("button").find((node) => node.text() === "Add note")!;
    await button.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Offline");
    expect(field("New note").element.value).toBe("A draft");
    await button.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("A draft");
    expect(wrapper.text()).toContain(`Note author · ${new Date(auditDate).toLocaleString()}`);
    expect(field("New note").element.value).toBe("");
    expect(fetcher.mock.calls.filter(([path]) => path === "/api/induction/1")).toHaveLength(1);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("reloads the same resource for a replacement operator and rejects the previous operator's late response", async () => {
    let resolveOld!: (value: Response) => void;
    const read = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveOld = resolve;
          })
      )
      .mockResolvedValueOnce(response(fixture(1, "Replacement starter")));
    const { wrapper, replace } = await setup(read);
    replace(2);
    await flushPromises();
    expect(wrapper.text()).toContain("Replacement starter");
    resolveOld(response(fixture(1, "Obsolete starter")));
    await flushPromises();
    expect(wrapper.text()).not.toContain("Obsolete starter");
  });

  it("purges note drafts and detail on definitive HTTP access loss", async () => {
    const { wrapper, tab, field } = await setup(
      async () => response(fixture(1, "Private starter")),
      async () => response({}, 404)
    );
    await tab("Notes").trigger("click");
    await field("New note").setValue("Private draft");
    await wrapper
      .findAll("button")
      .find((node) => node.text() === "Add note")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.text()).not.toContain("Private starter");
    expect(wrapper.find("textarea").exists()).toBe(false);
    expect(wrapper.text()).toContain("no longer available");
  });

  it("recovers an acknowledged command with a read rather than offering to replay the command", async () => {
    const write = vi.fn(async () => new Response("not JSON", { status: 200 }));
    const { wrapper, router, fetcher, tab, field } = await setup(
      async () => response(fixture(1, "Starter")),
      write
    );
    await tab("Notes").trigger("click");
    await field("New note").setValue("Possible committed note");
    await wrapper
      .findAll("button")
      .find((node) => node.text() === "Add note")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.find("textarea").exists()).toBe(false);
    expect(wrapper.text()).toContain("Refresh to see the current result");
    await router.push("/");
    await flushPromises();
    await router.push("/induction/1");
    await flushPromises();
    expect(tab("Pre-induction").attributes("aria-selected")).toBe("true");
    await tab("Notes").trigger("click");
    expect(field("New note").element.value).toBe("");
    expect(fetcher.mock.calls.filter(([path]) => path === "/api/induction/1")).toHaveLength(2);
    expect(write).toHaveBeenCalledTimes(1);
  });
});
