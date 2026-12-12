import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory, type Router } from "vue-router";
import type { HomeActionItemsResponse, HomeActionsResponse } from "@nlistly/shared";
import {
  capabilityHomeActions,
  adminHomeActions,
  graduateEnrolmentAction,
  graduatePlacementAction,
  graduateUpcomingRotationsAction,
} from "@nlistly/shared";
import {
  adoptSession,
  clearSession,
  type CurrentUser,
} from "@/composables/platform/useCurrentUser";
import Home from "@/pages/home/Home.vue";

const SLOT_STUB = { template: "<div><slot /></div>" };
const STUBS = {
  "v-alert": SLOT_STUB,
  "v-select": true,
  "v-container": SLOT_STUB,
  "v-row": SLOT_STUB,
  "v-col": SLOT_STUB,
  "v-list": SLOT_STUB,
  "v-list-subheader": SLOT_STUB,
  "v-divider": true,
  "v-card": SLOT_STUB,
  "v-card-text": SLOT_STUB,
  "v-card-actions": SLOT_STUB,
  "v-icon": true,
  "v-list-item": {
    props: ["title", "subtitle", "to"],
    template: `<component :is="to ? 'router-link' : 'button'" :to="to"><span class="v-list-item-title">{{ title }}</span><span class="v-list-item-subtitle">{{ subtitle }}</span><slot name="append" /></component>`,
  },
  "v-chip": SLOT_STUB,
  "v-data-table": {
    props: ["items", "headers"],
    template:
      '<table><thead><tr><th v-for="header in headers">{{ header.title }}</th></tr></thead><tbody><slot name="item" v-for="item in items" :item="item" /></tbody></table>',
  },
  "v-btn": {
    props: ["to"],
    template: '<router-link :to="to"><slot /></router-link>',
  },
  "v-progress-circular": { template: '<div class="v-progress-circular" />' },
  "action-items-table": {
    props: ["action", "items", "context", "errorMessage"],
    template:
      '<div class="action-items-table-stub" :data-action="action.id">{{ errorMessage }}<slot /></div>',
  },
};

function sessionUser(role: CurrentUser["role"] = "user"): CurrentUser {
  return {
    username: "jane",
    displayName: "Jane Doe",
    role,
    employeeId: 11,
    firstName: "Jane",
    lastName: "Doe",
    preferredScheme: null,
    preferredMode: null,
  };
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

function userActionList(upcomingCount = 0): HomeActionsResponse {
  return {
    role: "user",
    actions: [
      {
        id: "upcoming-interviews",
        label: "Upcoming interviews",
        icon: "mdi-calendar-clock-outline",
        count: upcomingCount,
        minRole: "user",
      },
      {
        id: "publish-notes",
        label: "Notes to publish",
        icon: "mdi-note-edit-outline",
        count: 1,
        minRole: "user",
      },
    ],
  };
}

function managerActionList(): HomeActionsResponse {
  const base = userActionList(1);
  const userItems = base.actions;
  base.actions = [
    {
      id: "screen-cvs",
      label: "CVs to screen",
      icon: "mdi-clipboard-text-search-outline",
      count: 3,
      minRole: "recruiter",
    },
    {
      id: "schedule-interviews",
      label: "Interviews to schedule",
      icon: "mdi-calendar-plus-outline",
      count: 2,
      minRole: "recruiter",
    },
    userItems[0]!,
    userItems[1]!,
    {
      id: "review-results",
      label: "Results to review",
      icon: "mdi-clipboard-check-outline",
      count: 6,
      minRole: "manager",
    },
    {
      id: "final-assessments",
      label: "Final assessments",
      icon: "mdi-clipboard-list-outline",
      count: 3,
      minRole: "manager",
    },
    {
      id: "offer-applicants",
      label: "Applicants at offer",
      icon: "mdi-handshake-outline",
      count: 2,
      minRole: "recruiter",
    },
  ];
  base.role = "manager";
  return base;
}

describe("Home.vue home-action navigation", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    clearSession();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearSession();
  });

  async function mountHome(opts: {
    list: () => HomeActionsResponse;
    session: CurrentUser | null;
    itemsFor?: (id: string) => HomeActionItemsResponse | null;
    offline?: boolean;
    actionFailure?: "403" | "network";
    path?: string;
  }) {
    if (opts.offline) {
      fetchMock.mockImplementation(() => Promise.reject(new Error("offline")));
    } else {
      fetchMock.mockImplementation((url: string) => {
        if (url === "/api/auth/me") {
          return opts.session ? jsonResponse(opts.session) : jsonResponse(null, false, 401);
        }
        if (url === "/api/home-actions") {
          if (opts.actionFailure === "403") return jsonResponse({ error: "Forbidden" }, false, 403);
          if (opts.actionFailure === "network") throw new Error("Action service unavailable");
          return jsonResponse(opts.list());
        }
        const itemsMatch = url.match(/^\/api\/home-actions\/([^/]+)\/items$/);
        if (itemsMatch && itemsMatch[1] !== undefined) {
          const id = itemsMatch[1];
          return opts.itemsFor
            ? jsonResponse(opts.itemsFor(id) ?? { kind: "applicant", items: [] })
            : jsonResponse({ kind: "applicant", items: [] });
        }
        return jsonResponse([]);
      });
    }

    const router: Router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", component: Home },
        { path: "/:pathMatch(.*)*", component: { template: "<div />" } },
      ],
    });
    await router.push(opts.path ?? "/");
    await router.isReady();
    const wrapper = mount(Home, {
      global: { plugins: [router], stubs: STUBS },
    });
    await flushPromises();
    await flushPromises();
    return { wrapper, router };
  }

  it("groups graduate work together and loads only the selected Home queue", async () => {
    const { wrapper, router } = await mountHome({
      session: sessionUser("graduate"),
      list: () => ({
        role: "graduate",
        actions: [
          graduatePlacementAction,
          graduateUpcomingRotationsAction,
          graduateEnrolmentAction,
        ].map((action, index) => ({ ...action, minRole: "graduate" as const, count: index + 1 })),
      }),
    });
    const buttons = wrapper.get('section[aria-label="Graduates"]').findAll("button");
    expect(buttons.map((button) => button.get(".v-list-item-title").text())).toEqual([
      "Graduate rotations to assign",
      "Upcoming graduate rotations",
      "Graduates to enrol",
    ]);
    expect(buttons.map((button) => button.get('[aria-hidden="true"]').text())).toEqual([
      "1",
      "2",
      "3",
    ]);
    expect(wrapper.find('section[aria-label="Recruitment"]').exists()).toBe(false);
    const itemRequests = () =>
      fetchMock.mock.calls.map(([url]) => url).filter((url) => String(url).endsWith("/items"));
    expect(itemRequests()).toEqual(["/api/home-actions/graduate-rotation-placement/items"]);
    await buttons[2]!.trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.hash).toBe("#graduate-enrolment");
    expect(wrapper.get(".action-items-table-stub").attributes("data-action")).toBe(
      "graduate-enrolment"
    );
    expect(itemRequests()).toEqual([
      "/api/home-actions/graduate-rotation-placement/items",
      "/api/home-actions/graduate-enrolment/items",
    ]);
  });

  it("shows one administrator submission action with separate count-only queues and review links", async () => {
    const { wrapper } = await mountHome({
      session: sessionUser("admin"),
      path: "/#admin-submissions",
      list: () => ({
        role: "admin",
        actions: [
          { ...adminHomeActions.feedback, count: 2, minRole: "admin" },
          { ...adminHomeActions.skillRequests, count: 3, minRole: "admin" },
        ],
      }),
    });
    const section = wrapper.get('section[aria-label="Administration"]');
    const action = section.get("button");
    expect(action.text()).toContain("Pending submissions");
    expect(action.attributes("aria-label")).toContain(`${2 + 3} awaiting your action`);
    const pane = wrapper.get('[data-test="home-action-detail"]');
    expect(
      pane.findAll("tbody tr").map((row) => row.findAll("td").map((cell) => cell.text()))
    ).toEqual([
      ["Submitted feedback", "2", "Open"],
      ["Skills catalogue requests", "3", "Open"],
    ]);
    expect(pane.findAll("a").map((a) => a.attributes("href"))).toEqual([
      "/admin/feedback",
      "/admin/capability/skills",
    ]);
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/items"))).toBe(false);
    expect(wrapper.find('section[aria-label="Recruitment"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it.each(["user", "recruiter", "manager"] as const)(
    "hides administrative counts and bookmarks from %s even if an unexpected payload contains them",
    async (role) => {
      const { wrapper } = await mountHome({
        session: sessionUser(role),
        path: "/#admin-feedback",
        list: () => ({
          role,
          actions: [{ ...adminHomeActions.feedback, count: 7, minRole: "admin" }],
        }),
      });
      expect(wrapper.find('section[aria-label="Administration"]').exists()).toBe(false);
      expect(wrapper.text()).not.toMatch(
        /Pending submissions|Submitted feedback|Skills catalogue requests/
      );
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).includes("admin-feedback/items"))
      ).toBe(false);
      wrapper.unmount();
    }
  );

  it("shows a single caught-up state without navigation or detail reads when every count is zero", async () => {
    const { wrapper } = await mountHome({
      session: sessionUser("admin"),
      path: "/#admin-skill-requests",
      list: () => ({
        role: "admin",
        actions: [
          ...userActionList().actions.map((action) => ({ ...action, count: 0 })),
          { ...graduatePlacementAction, count: 0, minRole: "graduate" },
          { ...capabilityHomeActions.dueSoon, count: 0, minRole: "user" },
          { ...adminHomeActions.skillRequests, count: 0, minRole: "admin" },
        ],
      }),
    });
    expect(wrapper.find('nav[aria-label="Home actions"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("Nothing here right now. You're all caught up.");
    expect(wrapper.find("a").exists()).toBe(false);
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/items"))).toBe(false);
    wrapper.unmount();
  });

  it("drops administrator discovery immediately when the current session is downgraded", async () => {
    const { wrapper } = await mountHome({
      session: sessionUser("admin"),
      path: "/#admin-submissions",
      list: () => ({
        role: "admin",
        actions: [{ ...adminHomeActions.feedback, count: 2, minRole: "admin" }],
      }),
    });
    expect(wrapper.find('section[aria-label="Administration"]').exists()).toBe(true);
    adoptSession(sessionUser("user"));
    await flushPromises();
    expect(wrapper.find('section[aria-label="Administration"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Submitted feedback");
    wrapper.unmount();
  });

  it("selects one recruitment queue in a grouped split view and loads only its detail pane", async () => {
    const { wrapper } = await mountHome({
      list: () => ({
        ...managerActionList(),
        actions: [
          ...managerActionList().actions,
          { ...capabilityHomeActions.selfAssessments, count: 2, minRole: "user" },
        ],
      }),
      session: sessionUser("manager"),
    });
    const navigation = wrapper.get('nav[aria-label="Home actions"]');
    expect(navigation.text()).toContain("Recruitment");
    expect(navigation.text()).toContain("Capability");
    expect(navigation.get('[aria-pressed="true"]').text()).toContain("CVs to screen");
    const pane = wrapper.get('[data-test="home-action-detail"]');
    expect(pane.get("h3").text()).toBe("CVs to screen");
    expect(wrapper.findAll(".action-items-table-stub")).toHaveLength(1);
    expect(pane.get(".action-items-table-stub").attributes("data-action")).toBe("screen-cvs");
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/items"))).toEqual([
      ["/api/home-actions/screen-cvs/items"],
    ]);
    wrapper.unmount();
  });

  it("orders the active groups and omits individual empty actions within them", async () => {
    const { wrapper } = await mountHome({
      session: sessionUser("admin"),
      list: () => ({
        role: "admin",
        actions: [
          ...userActionList().actions,
          { ...capabilityHomeActions.selfAssessments, count: 0, minRole: "user" },
          { ...capabilityHomeActions.interests, count: 2, minRole: "user" },
          { ...adminHomeActions.feedback, count: 1, minRole: "admin" },
          {
            id: "induction-work",
            label: "Outstanding induction work",
            icon: "mdi-clipboard-check-outline",
            count: 2,
            minRole: "induction",
          },
          { ...graduateUpcomingRotationsAction, count: 0, minRole: "graduate" },
          { ...graduatePlacementAction, count: 1, minRole: "graduate" },
        ],
      }),
    });
    const groups = wrapper.get('nav[aria-label="Home actions"]').findAll("section");
    expect(groups.map((group) => group.attributes("aria-label"))).toEqual([
      "Graduates",
      "Induction",
      "Recruitment",
      "Capability",
      "Administration",
    ]);
    expect(
      groups.map((group) => group.findAll(".v-list-item-title").map((title) => title.text()))
    ).toEqual([
      [graduatePlacementAction.label],
      ["Outstanding induction work"],
      ["Notes to publish"],
      ["Role interest updates"],
      ["Pending submissions"],
    ]);
    expect(wrapper.get('[aria-pressed="true"]').text()).toContain(graduatePlacementAction.label);
    wrapper.unmount();
  });

  it("does not select or request inactive and unknown bookmarks when other actions are available", async () => {
    const { wrapper, router } = await mountHome({
      session: sessionUser("admin"),
      path: "/?keep=yes#upcoming-interviews",
      list: () => ({
        role: "admin",
        actions: [
          ...userActionList().actions,
          { ...capabilityHomeActions.dueSoon, count: 1, minRole: "user" },
          { ...capabilityHomeActions.overdue, count: 0, minRole: "user" },
          { ...adminHomeActions.feedback, count: 1, minRole: "admin" },
        ],
      }),
    });
    for (const id of [
      "upcoming-interviews",
      "capability-reviews-to-assess",
      capabilityHomeActions.overdue.id,
      adminHomeActions.skillRequests.id,
      "unknown-action",
    ]) {
      await router.push({ query: { keep: "yes" }, hash: `#${id}` });
      await flushPromises();
      expect(wrapper.find('[aria-pressed="true"]').exists()).toBe(false);
      expect(wrapper.get('[data-test="home-action-detail"]').text()).toContain("Choose an action");
      expect(router.currentRoute.value.hash).toBe(`#${id}`);
    }
    await router.push({ query: { keep: "yes" }, hash: `#${adminHomeActions.feedback.id}` });
    await flushPromises();
    expect(wrapper.get('[aria-pressed="true"]').text()).toContain("Pending submissions");
    expect(wrapper.get('[data-test="home-action-detail"] a').attributes("href")).toBe(
      "/admin/feedback"
    );
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/items"))).toBe(false);
    wrapper.unmount();
  });

  it("selects four icon-and-count Capability categories and shows their queue details only in the right pane", async () => {
    const definitions = Object.values(capabilityHomeActions);
    const actions: HomeActionsResponse["actions"] = definitions.map((definition, index) => ({
      ...definition,
      count: index + 1,
      minRole: "user",
    }));
    const { wrapper, router } = await mountHome({
      session: sessionUser(),
      list: () => ({ role: "user", actions }),
      path: "/?keep=yes",
    });
    const navigation = wrapper.get('nav[aria-label="Home actions"]');
    const categories = navigation.findAll("button");
    expect(categories).toHaveLength(4);
    const groups = [
      {
        label: "Due development items",
        icon: capabilityHomeActions.dueSoon.icon,
        definitions: [
          capabilityHomeActions.overdue,
          capabilityHomeActions.dueSoon,
          capabilityHomeActions.proposals,
        ],
      },
      {
        label: "Incomplete reviews",
        icon: capabilityHomeActions.selfAssessments.icon,
        definitions: [capabilityHomeActions.selfAssessments],
      },
      {
        label: "Reviews to assess",
        icon: capabilityHomeActions.reviews.icon,
        definitions: [capabilityHomeActions.reviews, capabilityHomeActions.decisions],
      },
      {
        label: "Role interest updates",
        icon: capabilityHomeActions.interests.icon,
        definitions: [capabilityHomeActions.interests],
      },
    ];
    for (const definition of definitions) expect(navigation.text()).not.toContain(definition.label);
    for (const [index, group] of groups.entries()) {
      const category = categories[index]!;
      const count = actions
        .filter((action) => group.definitions.some((definition) => definition.id === action.id))
        .reduce((total, action) => total + action.count, 0);
      expect(category.attributes("prepend-icon")).toBe(group.icon);
      expect(category.attributes("aria-label")).toBe(
        `${group.label}: ${count} awaiting your action`
      );
      expect(category.attributes("aria-controls")).toBe("home-action-detail");
      await category.trigger("click");
      await flushPromises();
      expect(router.currentRoute.value.path).toBe("/");
      expect(router.currentRoute.value.query).toEqual({ keep: "yes" });
      expect(category.attributes("aria-pressed")).toBe("true");
      expect(navigation.findAll('[aria-pressed="true"]')).toHaveLength(1);
      const pane = wrapper.get('[data-test="home-action-detail"]');
      expect(pane.get("h3").text()).toBe(group.label);
      for (const definition of group.definitions) expect(pane.text()).toContain(definition.label);
      expect(pane.find(".action-items-table-stub").exists()).toBe(false);
    }
    expect(fetchMock.mock.calls.filter(([url]) => url !== "/api/auth/me")).toEqual([
      ["/api/home-actions"],
    ]);
    wrapper.unmount();
  });

  it("retains each scoped Capability queue and its original count in the selected category details", async () => {
    const definitions = Object.values(capabilityHomeActions);
    const actions: HomeActionsResponse["actions"] = definitions.map((definition, index) => ({
      ...definition,
      count: index + 1,
      minRole: "user",
    }));
    const { wrapper } = await mountHome({
      list: () => ({ role: "user", actions: [...actions].reverse() }),
      session: sessionUser(),
    });
    const groups = [
      {
        heading: "Due development items",
        definitions: [
          capabilityHomeActions.overdue,
          capabilityHomeActions.dueSoon,
          capabilityHomeActions.proposals,
        ],
      },
      { heading: "Incomplete reviews", definitions: [capabilityHomeActions.selfAssessments] },
      {
        heading: "Reviews to assess",
        definitions: [capabilityHomeActions.reviews, capabilityHomeActions.decisions],
      },
      { heading: "Role interest updates", definitions: [capabilityHomeActions.interests] },
    ];
    const navigation = wrapper.get('nav[aria-label="Home actions"]');
    expect(navigation.findAll("button")).toHaveLength(groups.length);
    for (const group of groups) {
      const category = navigation.get(`button[aria-label^="${group.heading}:"]`);
      await category.trigger("click");
      await flushPromises();
      const pane = wrapper.get('[data-test="home-action-detail"]');
      expect(
        pane
          .findAll("a")
          .map((link) => link.attributes("aria-label"))
          .sort()
      ).toEqual(
        group.definitions
          .map((definition) => {
            const count = actions.find((action) => action.id === definition.id)!.count;
            return `${definition.label}: ${count} awaiting your action`;
          })
          .sort()
      );
      expect(pane.text()).not.toContain("Nothing here right now. You're all caught up.");
    }
    expect(fetchMock.mock.calls.filter(([url]) => url !== "/api/auth/me")).toEqual([
      ["/api/home-actions"],
    ]);
    wrapper.unmount();
  });

  it.each(Object.values(capabilityHomeActions))(
    "opens the scoped workspace from the details link for $id without requesting recruitment items",
    async (definition) => {
      const { wrapper, router } = await mountHome({
        session: sessionUser(),
        path: `/#${definition.id}`,
        list: () => ({
          role: "user",
          actions: [
            {
              id: definition.id,
              label: definition.label,
              icon: definition.icon,
              count: 47,
              minRole: "user",
            },
          ],
        }),
      });
      const navigation = wrapper.get('nav[aria-label="Home actions"]');
      expect(navigation.findAll("button")).toHaveLength(1);
      const category = navigation.get('button[aria-pressed="true"]');
      expect(category.attributes("aria-label")).toContain("47 awaiting your action");
      expect(router.currentRoute.value.path).toBe("/");
      await category.trigger("click");
      await flushPromises();
      expect(router.currentRoute.value.path).toBe("/");
      const link = wrapper.get('[data-test="home-action-detail"] a');
      expect(link.attributes("href")).toBe(definition.to);
      await link.trigger("click");
      await flushPromises();
      expect(router.currentRoute.value.path).toBe(definition.to);
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/items"))).toBe(false);
      wrapper.unmount();
    }
  );
  it.each(["403", "network"] as const)(
    "never renders a caught-up state alongside a valid-role action load %s error",
    async (actionFailure) => {
      const { wrapper } = await mountHome({
        list: userActionList,
        session: sessionUser(),
        actionFailure,
      });
      expect(wrapper.text()).toContain(
        actionFailure === "403" ? "Unable to load your action list." : "Action service unavailable"
      );
      expect(wrapper.text()).not.toContain("Nothing here right now. You're all caught up.");
      wrapper.unmount();
    }
  );
  it("does not claim success before an adopted valid session has loaded its action list", async () => {
    adoptSession(sessionUser());
    fetchMock.mockResolvedValue(jsonResponse({ role: "user", actions: [] }));
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/", component: Home }],
    });
    await router.push("/");
    await router.isReady();
    const wrapper = mount(Home, { global: { plugins: [router], stubs: STUBS } });
    expect(wrapper.text()).not.toContain("Nothing here right now. You're all caught up.");
    await flushPromises();
    expect(wrapper.text()).toContain("Nothing here right now. You're all caught up.");
    wrapper.unmount();
  });
  it("shows the caught-up message only for a successful empty action list", async () => {
    const { wrapper } = await mountHome({
      list: () => ({ role: "user", actions: [] }),
      session: sessionUser(),
    });
    expect(wrapper.text()).toContain("Nothing here right now. You're all caught up.");
    expect(wrapper.text()).not.toContain("Unable to load your action list.");
    wrapper.unmount();
  });
  it("does not render the dashboard or fetch actions for a named roleless workforce subject", async () => {
    const { wrapper } = await mountHome({ list: userActionList, session: sessionUser(null) });
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/home-actions")).toBe(false);
    expect(wrapper.text()).not.toContain("Welcome back");
    expect(wrapper.text()).not.toContain("Nothing here right now. You're all caught up.");
    wrapper.unmount();
  });
  it("keeps the welcome banner without duplicating the app-bar logo", async () => {
    const { wrapper } = await mountHome({ list: userActionList, session: sessionUser() });
    expect(wrapper.find(".brand-logo").exists()).toBe(false);
    expect(wrapper.get("h2").text()).toBe("Welcome back, Jane");
    expect(wrapper.text()).toContain("Here's what needs your attention.");
    wrapper.unmount();
  });

  it("shows the normal action list without a work-context selector", async () => {
    const { wrapper } = await mountHome({
      list: managerActionList,
      session: sessionUser("manager"),
    });
    expect(wrapper.find('[label="Work context"]').exists()).toBe(false);
    expect(wrapper.find(".home-context").exists()).toBe(false);
    expect(wrapper.findAll('section[aria-label="Recruitment"] button[aria-pressed]')).toHaveLength(
      7
    );
  });

  it("hides groups without work and selects the active recruitment action with its accessible count", async () => {
    const { wrapper } = await mountHome({
      list: userActionList,
      session: sessionUser("user"),
    });

    const rows = wrapper.findAll('section[aria-label="Recruitment"] button[aria-pressed]');
    expect(
      wrapper.findAll("nav section").map((section) => section.attributes("aria-label"))
    ).toEqual(["Recruitment"]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.get(".v-list-item-title").text()).toBe("Notes to publish");
    expect(rows[0]!.attributes("aria-label")).toContain("1 awaiting your action");
    expect(rows[0]!.attributes("aria-pressed")).toBe("true");
  });

  it("renders the full (wider) set for a manager", async () => {
    const { wrapper } = await mountHome({
      list: managerActionList,
      session: sessionUser("manager"),
    });

    const rows = wrapper.findAll('section[aria-label="Recruitment"] button[aria-pressed]');
    expect(rows).toHaveLength(7);
    expect(rows.map((r) => r.find(".v-list-item-title").text())).toEqual([
      "CVs to screen",
      "Interviews to schedule",
      "Upcoming interviews",
      "Notes to publish",
      "Results to review",
      "Final assessments",
      "Applicants at offer",
    ]);
    expect(rows.map((r) => r.attributes("aria-pressed"))).toEqual([
      "true",
      "false",
      "false",
      "false",
      "false",
      "false",
      "false",
    ]);
  });

  it("switches the single detail pane without re-reading cached categories or collapsing the selection", async () => {
    let upcomingFetches = 0;
    const { wrapper } = await mountHome({
      list: () => userActionList(1),
      path: "/#publish-notes",
      session: sessionUser("user"),
      itemsFor: (id) => {
        if (id === "upcoming-interviews") upcomingFetches += 1;
        return {
          kind: "interview",
          items: [
            {
              id: 500,
              applicantId: 42,
              firstName: "Sam",
              lastName: "Applicant",
              rarReq: "REQ-1",
              roleName: "Engineer",
              interviewType: "technical",
              scheduledAt: "2026-10-01T09:00:00Z",
              locationName: "HQ",
              roomName: "1",
              mineUnpublished: true,
            },
          ],
        } satisfies HomeActionItemsResponse;
      },
    });

    const categories = wrapper.findAll('section[aria-label="Recruitment"] button[aria-pressed]');
    const upcoming = categories[0]!;
    const notes = categories[1]!;
    const selectedTable = () => wrapper.get(".action-items-table-stub");
    expect(upcoming.attributes("aria-pressed")).toBe("false");
    expect(selectedTable().attributes("data-action")).toBe("publish-notes");
    expect(upcomingFetches).toBe(0);

    await upcoming.trigger("click");
    await flushPromises();
    expect(upcoming.attributes("aria-pressed")).toBe("true");
    expect(selectedTable().attributes("data-action")).toBe("upcoming-interviews");
    expect(upcomingFetches).toBe(1);

    await notes.trigger("click");
    await flushPromises();
    expect(upcoming.attributes("aria-pressed")).toBe("false");
    expect(selectedTable().attributes("data-action")).toBe("publish-notes");
    await upcoming.trigger("click");
    await flushPromises();
    await upcoming.trigger("click");
    await flushPromises();
    expect(upcoming.attributes("aria-pressed")).toBe("true");
    expect(selectedTable().attributes("data-action")).toBe("upcoming-interviews");
    expect(wrapper.findAll(".action-items-table-stub")).toHaveLength(1);
    expect(upcomingFetches).toBe(1);
  });

  it("retries a failed selected detail read by reselecting its category without changing the bookmark", async () => {
    let failed = true;
    const { wrapper, router } = await mountHome({
      list: managerActionList,
      session: sessionUser("manager"),
      path: "/?keep=yes#screen-cvs",
      itemsFor: () => {
        if (failed) throw new Error("temporary detail failure");
        return { kind: "applicant", items: [] };
      },
    });
    expect(wrapper.get('[data-test="home-action-detail"]').text()).toContain(
      "Unable to load this list."
    );
    failed = false;
    await wrapper.get('[aria-pressed="true"]').trigger("click");
    await flushPromises();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/items"))).toHaveLength(2);
    expect(wrapper.get('[data-test="home-action-detail"]').text()).not.toContain(
      "Unable to load this list."
    );
    expect(router.currentRoute.value.query).toEqual({ keep: "yes" });
    expect(router.currentRoute.value.hash).toBe("#screen-cvs");
    wrapper.unmount();
  });

  it("redirects a signed-out visitor (401) to the login page", async () => {
    const { wrapper, router } = await mountHome({
      list: userActionList,
      session: null,
    });

    expect(router.currentRoute.value.path).not.toBe("/");

    expect(wrapper.findAll("button[aria-pressed]")).toHaveLength(0);
    expect(wrapper.html()).not.toContain("Unable to load your action list.");
  });

  it("keeps the loading spinner when the session check fails with a network error (no redirect)", async () => {
    const { wrapper, router } = await mountHome({
      list: userActionList,
      session: null,
      offline: true,
    });

    expect(router.currentRoute.value.path).toBe("/");
    expect(wrapper.find(".v-progress-circular").exists()).toBe(true);
  });
});
