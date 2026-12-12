import { DOMWrapper, flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { defineComponent, h, resolveComponent } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { components, createVuetify } from "vuetify/dist/vuetify.js";
import type { InductionManualEmployeeOption, InductionSummary } from "@nlistly/shared";
import {
  adoptSession,
  clearSession,
  useCurrentUser,
  type CurrentUser,
} from "@/composables/platform/useCurrentUser";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import InductionWorkspace from "../InductionWorkspace.vue";

const department = { id: 1, name: "Engineering" };
const employee: InductionManualEmployeeOption = {
  id: 4,
  name: "Fixture Employee",
  orgUnit: department,
  role: null,
  team: null,
};
const cohort = {
  id: 7,
  name: "First cohort",
  plannedInductionStartDate: "2026-12-09",
  scopedMemberCount: 0,
  revision: 1,
};
const progress = { pending: 0, done: 0, notApplicable: 0 };
const starter: InductionSummary = {
  id: 11,
  revision: 3,
  starterName: "New starter",
  lifecycle: "open",
  cohort: null,
  source: { kind: "manual", employeeId: employee.id },
  dates: {
    plannedEmploymentStartDate: null,
    plannedInductionStartDate: null,
    inductionDateSource: "unset",
  },
  orgUnit: department,
  role: null,
  discipline: null,
  team: null,
  activePhase: "pre-induction",
  progress,
  phaseProgress: {
    "pre-induction": progress,
    "in-induction": progress,
    "post-induction": progress,
  },
};
const slots = { template: "<div><slot /></div>" };
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
afterEach(() => {
  vi.unstubAllGlobals();
  clearSession();
});

const admin: CurrentUser = {
  username: "fixture",
  employeeId: 1,
  firstName: "Fixture",
  lastName: "Operator",
  displayName: null,
  preferredScheme: null,
  preferredMode: null,
  role: "admin",
};
const scopedList = "/api/induction/cohorts?offset=0&limit=20";
const adminCohorts = "/api/admin/induction/cohorts";
const empty = { items: [], total: 0 };
const starterList = "/api/induction?offset=0&limit=20";
const activeDialog = '.v-overlay--active[role="dialog"]';
const memberRegion = '[aria-label^="Members of "]';
function deferredResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => (resolve = done));
  return { promise, resolve };
}

async function mountCohorts(
  fetcher: (path: string, options?: RequestInit) => Promise<Response>,
  session = admin
) {
  adoptSession(session);
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("visualViewport", null);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("matchMedia", (media: string) => {
    const minWidth = media.match(/^\(min-width:\s*(\d+)px\)$/);
    return {
      matches: !!minWidth && window.innerWidth >= Number(minWidth[1]),
      media,
      addEventListener() {},
      removeEventListener() {},
    };
  });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/induction", component: InductionWorkspace },
      { path: "/induction/:id", component: slots },
      { path: "/rar/:rarId", component: slots },
    ],
  });
  await router.push("/induction");
  const wrapper = mount(
    defineComponent({
      setup() {
        const VApp = resolveComponent("VApp");
        return () => h(VApp, null, () => h(InductionWorkspace));
      },
    }),
    {
      attachTo: document.body,
      global: { plugins: [router, createVuetify({ components })] },
    }
  );
  const dialog = () => new DOMWrapper(document.body).get(activeDialog);
  const expanded = () => wrapper.get(memberRegion);
  const button = (label: string, within = wrapper as Pick<typeof wrapper, "findAll">) => {
    const match = within.findAll<HTMLButtonElement>("button").find((node) => node.text() === label);
    expect(match, `button ${label}`).toBeDefined();
    return match!;
  };
  const field = (label: string) => {
    const id = dialog()
      .findAll("label[for]")
      .find((node) => node.text() === label)
      ?.attributes("for");
    expect(id, `field ${label}`).toBeDefined();
    return dialog().get<HTMLInputElement>(`input[id="${id}"]`);
  };
  const tab = (label: string) =>
    wrapper.findAll('[role="tab"]').find((node) => node.text() === label)!;
  await flushPromises();
  await tab("Induction Cohorts").trigger("click");
  await flushPromises();
  return { wrapper, dialog, expanded, button, field, tab };
}

it("expands one cohort inline, ignores superseded member reads and resets member pagination on reopen", async () => {
  const second = { ...cohort, id: 12, name: "Second cohort" };
  const oldMembers = deferredResponse();
  const members = Array.from({ length: 21 }, (_, index) => ({
    ...starter,
    id: index + 1,
    starterName: `Starter ${index + 1}`,
    cohort: second,
  }));
  const membersPath = `/api/induction/cohorts/${second.id}/members`;
  const fetcher = vi.fn(async (path: string) => {
    if (path === scopedList) return response({ items: [cohort, second], total: 2 });
    if (path === `/api/induction/cohorts/${cohort.id}/members?offset=0&limit=20`)
      return oldMembers.promise;
    if (path === `${membersPath}?offset=0&limit=20`)
      return response({ items: members.slice(0, 20), total: members.length });
    if (path === `${membersPath}?offset=20&limit=20`)
      return response({ items: members.slice(20), total: members.length });
    return response(empty);
  });
  const { wrapper, expanded, button } = await mountCohorts(fetcher);
  try {
    const firstButton = button(cohort.name);
    const secondButton = button(second.name);
    expect(firstButton.attributes("aria-expanded")).toBe("false");
    expect(secondButton.attributes("aria-expanded")).toBe("false");
    expect(wrapper.find(memberRegion).exists()).toBe(false);
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([starterList, scopedList]);

    const firstRow = firstButton.element.closest("tr")!;
    await new DOMWrapper(firstRow.cells[1]!).trigger("click");
    await flushPromises();
    expect(firstButton.attributes("aria-expanded")).toBe("true");
    expect(firstRow.nextElementSibling).toBe(expanded().element.closest("tr"));

    await secondButton.trigger("click");
    await flushPromises();
    expect(firstButton.attributes("aria-expanded")).toBe("false");
    expect(secondButton.attributes("aria-expanded")).toBe("true");
    expect(wrapper.findAll(memberRegion)).toHaveLength(1);
    const secondRow = secondButton.element.closest("tr")!;
    const detailRow = expanded().element.closest("tr")!;
    expect(secondRow.nextElementSibling).toBe(detailRow);
    expect(detailRow.cells[0]!.colSpan).toBe(secondRow.cells.length);
    expect(expanded().attributes("aria-label")).toBe(`Members of ${second.name}`);
    const memberColumns = expanded()
      .findAll("th")
      .map((header) => header.text());
    expect(memberColumns).toContain("Name");
    expect(memberColumns).not.toContain("Cohort");
    expect(document.getElementById(secondButton.attributes("aria-controls")!)).toBe(
      expanded().element
    );
    expect(document.querySelector(activeDialog)).toBeNull();
    oldMembers.resolve(response({ error: "Old cohort reader failed" }, 403));
    await flushPromises();
    expect(wrapper.text()).not.toContain("no longer available");
    expect(expanded().get('a[href="/induction/1"]').text()).toBe("Starter 1");
    await expanded().get('button[aria-label="Next page"]').trigger("click");
    await flushPromises();
    expect(expanded().get('a[href="/induction/21"]').text()).toBe("Starter 21");
    expect(expanded().find('a[href="/induction/1"]').exists()).toBe(false);

    await secondButton.trigger("click");
    await flushPromises();
    expect(secondButton.attributes("aria-expanded")).toBe("false");
    expect(wrapper.find(memberRegion).exists()).toBe(false);
    await secondButton.trigger("click");
    await flushPromises();
    expect(expanded().get('a[href="/induction/1"]').text()).toBe("Starter 1");
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
      starterList,
      scopedList,
      `/api/induction/cohorts/${cohort.id}/members?offset=0&limit=20`,
      `${membersPath}?offset=0&limit=20`,
      `${membersPath}?offset=20&limit=20`,
      `${membersPath}?offset=0&limit=20`,
    ]);
  } finally {
    wrapper.unmount();
  }
});

it("returns focus after editing and removes the expanded row on confirmed deletion", async () => {
  let deleted = false;
  const { wrapper, dialog, expanded, button } = await mountCohorts(async (path, options) => {
    if (path === scopedList && !deleted) return response({ items: [cohort], total: 1 });
    if (path === `${adminCohorts}/${cohort.id}` && options?.method === "DELETE") {
      expect(JSON.parse(String(options.body))).toEqual({ expectedRevision: cohort.revision });
      deleted = true;
      return response({ id: cohort.id });
    }
    return response(empty);
  });
  try {
    await wrapper
      .findAll("tbody tr")
      .find((row) => row.find("td").text() === cohort.name)!
      .trigger("click");
    await flushPromises();
    const edit = button("Edit cohort", expanded());
    edit.element.focus();
    await edit.trigger("click");
    const cancel = button("Cancel", dialog());
    cancel.element.focus();
    expect(document.activeElement).toBe(cancel.element);
    await cancel.trigger("click");
    await vi.waitFor(() => expect(document.activeElement).toBe(edit.element));
    await edit.trigger("click");
    await button("Delete cohort", dialog()).trigger("click");
    expect(deleted).toBe(false);
    expect(dialog().text()).toContain(cohort.name);
    await button("Delete", dialog()).trigger("click");
    await flushPromises();
    expect(deleted).toBe(true);
    expect(wrapper.text()).not.toContain(cohort.name);
    expect(wrapper.find(memberRegion).exists()).toBe(false);
  } finally {
    wrapper.unmount();
  }
});

it("combines cohort search, filters and column sorting in the paginated request", async () => {
  const fetcher = vi.fn(async (path: string) =>
    response(path === scopedList ? { items: [cohort], total: 1 } : empty)
  );
  const { wrapper, button, expanded } = await mountCohorts(fetcher);
  try {
    const field = (name: string, label: string) =>
      wrapper.findAllComponents({ name }).find((c) => c.props("label") === label)!;
    await button(cohort.name).trigger("click");
    await flushPromises();
    expect(expanded().attributes("aria-label")).toBe(`Members of ${cohort.name}`);
    field("VTextField", "Search").vm.$emit("update:modelValue", "April");
    field("VSelect", "Date").vm.$emit("update:modelValue", "scheduled");
    field("VSelect", "Members").vm.$emit("update:modelValue", "empty");
    await flushPromises();
    expect(wrapper.find(memberRegion).exists()).toBe(false);
    const header = wrapper.findAll("th").find((h) => h.text() === "Scoped members")!;
    await header.trigger("click");
    await header.trigger("click");
    await flushPromises();
    expect(fetcher.mock.calls.at(-1)?.[0]).toBe(
      `${scopedList}&q=April&date=scheduled&members=empty&sort=scopedMemberCount&order=desc`
    );
  } finally {
    wrapper.unmount();
  }
});

it("opens the starter's induction from the name button on New Starters", async () => {
  const { wrapper, tab, button } = await mountCohorts(async (path) =>
    response(path === starterList ? { items: [starter], total: 1 } : empty)
  );
  try {
    await tab("New Starters").trigger("click");
    await flushPromises();
    const name = button(starter.starterName);
    expect(name.element.closest("td")?.querySelector("a")).toBeNull();
    await name.trigger("click");
    await vi.waitFor(() => expect(wrapper.vm.$route.fullPath).toBe(`/induction/${starter.id}`));
  } finally {
    wrapper.unmount();
  }
});

it("opens the requisition from its RAR button and keeps fallback sources as text", async () => {
  const source = {
    kind: "recruitment",
    applicationId: 37,
    recruitmentHref: "/hiring-decisions/82?applicantId=37",
    rarLink: "RAR-245",
  } as const;
  const items: InductionSummary[] = [
    { ...starter, source: { ...source, rarId: 82 } },
    { ...starter, id: 12, source: { ...source, recruitmentHref: null } },
    { ...starter, id: 13, source: { ...source, rarId: 82, rarLink: " " } },
    { ...starter, id: 14 },
  ];
  const { wrapper, tab } = await mountCohorts(async (path) =>
    response(path === starterList ? { items, total: items.length } : empty)
  );
  try {
    await tab("New Starters").trigger("click");
    await flushPromises();
    const rows = wrapper.get(".v-window-item--active").findAll("tbody tr");
    const sources = rows.map((row) => row.findAll("td")[1]!);
    expect(sources.map((cell) => cell.text())).toEqual([
      "RAR-245",
      "RAR-245",
      "Recruitment",
      "Manual enrolment",
    ]);
    expect(sources.every((cell) => !cell.find("a").exists())).toBe(true);
    expect(sources.slice(1).every((cell) => !cell.find("button").exists())).toBe(true);
    const rarButton = sources[0]!.get("button");
    expect(rarButton.attributes("aria-label") ?? rarButton.text()).toBe("RAR-245");
    await rarButton.trigger("click");
    await vi.waitFor(() => expect(wrapper.vm.$route.fullPath).toBe("/rar/82"));
  } finally {
    wrapper.unmount();
  }
});

it("colours each starter status and highlights only positive pending counts", async () => {
  const items: InductionSummary[] = [
    { ...starter, progress: { ...progress, pending: 12 } },
    { ...starter, id: 12, lifecycle: "completed" },
    { ...starter, id: 13, lifecycle: "cancelled", progress: { ...progress, pending: 1 } },
  ];
  const { wrapper, tab } = await mountCohorts(async (path) =>
    response(path === starterList ? { items, total: items.length } : empty)
  );
  try {
    await tab("New Starters").trigger("click");
    await flushPromises();
    const table = wrapper.get(".v-window-item--active table");
    const chips = wrapper
      .findAllComponents({ name: "VChip" })
      .filter((chip) => table.element.contains(chip.element));
    const chipFor = (label: string) => chips.find((chip) => chip.text() === label);
    for (const [status, color] of Object.entries({
      open: "info",
      completed: "success",
      cancelled: "error",
    })) {
      expect(chipFor(status)?.props("color"), status).toBe(color);
    }
    for (const label of ["12 pending", "1 pending"]) {
      expect(chipFor(label)?.props(), label).toMatchObject({
        color: "amber",
        variant: "flat",
        size: "small",
      });
    }
    expect(table.findAll("td").some((cell) => cell.text() === "0 pending")).toBe(true);
    expect(chipFor("0 pending")).toBeUndefined();
  } finally {
    wrapper.unmount();
  }
});

it("filters starters by unassigned, a scoped cohort, or all cohorts", async () => {
  const fetcher = vi.fn(async (path: string) =>
    response(
      path === "/api/induction/cohorts?offset=0&limit=100" ? { items: [cohort], total: 1 } : empty
    )
  );
  const { wrapper, tab } = await mountCohorts(fetcher);
  try {
    await tab("New Starters").trigger("click");
    await flushPromises();
    const select = wrapper
      .findAllComponents({ name: "VSelect" })
      .find((s) => s.props("label") === "Cohort")!;
    select.vm.$emit("update:menu", true);
    await flushPromises();
    expect(select.props("items")).toContainEqual({ title: cohort.name, value: cohort.id });
    for (const [choice, query] of [
      ["none", "cohortId=none&"],
      [cohort.id, `cohortId=${cohort.id}&`],
      ["all", ""],
    ] as const) {
      select.vm.$emit("update:modelValue", choice);
      await flushPromises();
      expect(fetcher.mock.calls.at(-1)?.[0]).toBe(`/api/induction?${query}offset=0&limit=20`);
    }
  } finally {
    wrapper.unmount();
  }
});

it("assigns an open unassigned starter without leaving the workspace", async () => {
  const items = [
    starter,
    { ...starter, id: 12, cohort },
    { ...starter, id: 13, lifecycle: "completed" },
  ];
  let assigned = false;
  const { wrapper, tab, button, dialog } = await mountCohorts(async (path, options) => {
    if (path === scopedList) return response({ items: [cohort], total: 1 });
    if (path === starterList)
      return response({
        items: assigned ? [{ ...starter, cohort }] : items,
        total: assigned ? 1 : items.length,
      });
    expect(path).toBe("/api/induction/11/cohort");
    expect(options?.method).toBe("PUT");
    expect(JSON.parse(String(options?.body))).toEqual({ expectedRevision: 3, cohortId: 7 });
    assigned = true;
    return response({ ...starter, cohort });
  });
  try {
    await tab("New Starters").trigger("click");
    await flushPromises();
    const actions = () => wrapper.findAll("button").filter((a) => a.text() === "Add to Cohort");
    expect(actions()).toHaveLength(1);
    await actions()[0]!.trigger("click");
    await flushPromises();
    await dialog().get('input[type="radio"]').setValue(true);
    await button("Add to Cohort", dialog()).trigger("click");
    await flushPromises();
    expect(assigned).toBe(true);
    expect(actions()).toHaveLength(0);
    expect(wrapper.vm.$route.fullPath).toBe("/induction");
    expect(
      wrapper
        .findAll("tr")
        .some((row) => row.text().includes("New starter") && row.text().includes(cohort.name))
    ).toBe(true);
  } finally {
    wrapper.unmount();
  }
});

it("creates a cohort from the workspace and displays its canonical scoped row", async () => {
  const created = { id: 8, name: "December", plannedInductionStartDate: "2026-12-14", revision: 1 };
  let saved = false;
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === scopedList)
      return response({
        items: saved ? [{ ...created, scopedMemberCount: 2 }, cohort] : [cohort],
        total: saved ? 2 : 1,
      });
    if (path === adminCohorts && options?.method === "POST") {
      saved = true;
      return response(created, 201);
    }
    if (path === "/api/induction?offset=0&limit=20") return response(empty);
    throw new Error(`Unexpected request ${path}`);
  });
  const { wrapper, dialog, button, field } = await mountCohorts(fetcher);
  await button("Add cohort").trigger("click");
  await field("Cohort name").setValue(" December ");
  await field("Induction start date").setValue(created.plannedInductionStartDate);
  await button("Review save", dialog()).trigger("click");
  expect(dialog().text()).toContain("create this cohort");
  await button("Confirm", dialog()).trigger("click");
  await flushPromises();
  expect(document.querySelector('.v-overlay--active[role="dialog"]')).toBeNull();
  const rows = wrapper.findAll(".v-window-item--active tbody tr");
  expect(
    rows.map((row) =>
      row
        .findAll("td")
        .slice(0, 3)
        .map((cell) => cell.text())
    )
  ).toEqual([
    [created.name, created.plannedInductionStartDate, "2"],
    [cohort.name, cohort.plannedInductionStartDate, "0"],
  ]);
  expect(fetcher.mock.calls.slice(1).map(([path, options]) => [path, options?.method])).toEqual([
    [scopedList, undefined],
    [adminCohorts, "POST"],
    [scopedList, undefined],
  ]);
  expect(JSON.parse(String(fetcher.mock.calls[2]?.[1]?.body))).toEqual({
    name: created.name,
    plannedInductionStartDate: created.plannedInductionStartDate,
  });
  wrapper.unmount();
});

it("keeps a failed edit draft and uses the original revision, then refreshes the selected cohort", async () => {
  const existing = { ...cohort, revision: 4, scopedMemberCount: 7 };
  const edited = {
    id: cohort.id,
    revision: 5,
    name: "Rescheduled",
    plannedInductionStartDate: null,
  };
  let attempts = 0;
  const membersPath = `/api/induction/cohorts/${cohort.id}/members?offset=0&limit=20`;
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === scopedList)
      return response({
        items: [attempts === 2 ? { ...edited, scopedMemberCount: 7 } : existing],
        total: 1,
      });
    if (path === `${adminCohorts}/${cohort.id}` && options?.method === "PATCH") {
      if (++attempts === 1) throw new Error("Connection interrupted");
      return response(edited);
    }
    if (path === "/api/auth/me") return response({ ...admin, displayName: "Updated display" });
    if (path === membersPath || path === "/api/induction?offset=0&limit=20") return response(empty);
    throw new Error(`Unexpected request ${path}`);
  });
  const { wrapper, dialog, expanded, button, field } = await mountCohorts(fetcher);
  await wrapper.get(".v-window-item--active tbody tr").trigger("click");
  await flushPromises();
  await button("Edit cohort", expanded()).trigger("click");
  expect(expanded().attributes("aria-label")).toBe(`Members of ${existing.name}`);
  expect(field("Cohort name").element.value).toBe(existing.name);
  expect(field("Induction start date").element.value).toBe(existing.plannedInductionStartDate);
  await field("Cohort name").setValue(edited.name);
  await field("Induction start date").setValue("");
  await button("Review save", dialog()).trigger("click");
  await button("Confirm", dialog()).trigger("click");
  await flushPromises();
  expect(dialog().text()).toContain("Connection interrupted");
  expect(wrapper.text()).not.toContain("Connection interrupted");
  await useCurrentUser().refreshMe();
  await button("Cancel", dialog()).trigger("click");
  expect(field("Cohort name").element.value).toBe(edited.name);
  expect(field("Induction start date").element.value).toBe("");
  await button("Review save", dialog()).trigger("click");
  await button("Confirm", dialog()).trigger("click");
  await flushPromises();
  expect(document.querySelector(activeDialog)).toBeNull();
  expect(expanded().attributes("aria-label")).toBe(`Members of ${edited.name}`);
  const row = wrapper.get('tr[data-expanded="true"]');
  expect(
    row
      ?.findAll("td")
      .slice(0, 3)
      .map((cell) => cell.text())
  ).toEqual([edited.name, "Not set", "7"]);
  const writes = fetcher.mock.calls.filter(([, options]) => options?.method);
  expect(writes.map(([path, options]) => [path, JSON.parse(String(options?.body))])).toEqual(
    Array.from({ length: 2 }, () => [
      `${adminCohorts}/${cohort.id}`,
      {
        name: edited.name,
        plannedInductionStartDate: null,
        expectedRevision: existing.revision,
      },
    ])
  );
  expect(fetcher.mock.calls.filter(([path]) => path === scopedList)).toHaveLength(2);
  expect(fetcher.mock.calls.filter(([path]) => path === membersPath)).toHaveLength(2);
  wrapper.unmount();
});

it.each(["manager", "induction"] as const)(
  "keeps scoped operations but exposes no admin cohort controls as %s",
  async (role) => {
    const fetcher = vi.fn(async (path: string) => {
      if (path === scopedList) return response({ items: [cohort], total: 1 });
      if (
        path === starterList ||
        path === `/api/induction/cohorts/${cohort.id}/members?offset=0&limit=20`
      )
        return response(empty);
      throw new Error(`Unexpected request ${path}`);
    });
    const { wrapper, button, expanded } = await mountCohorts(fetcher, { ...admin, role });
    expect(wrapper.text()).not.toContain("View members");
    expect(wrapper.text()).not.toContain("Add employee");
    expect(wrapper.text()).not.toMatch(/Add cohort|Edit cohort/);
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([starterList, scopedList]);
    await wrapper.get(".v-window-item--active tbody tr td").trigger("click");
    await flushPromises();
    expect(wrapper.get('tr[data-expanded="true"]').text()).toContain(cohort.name);
    expect(expanded().text()).toContain("No members in this cohort within your scope.");
    expect(expanded().find('button[aria-label="Next page"]').exists()).toBe(false);
    expect(button("Add employee", expanded()).element.disabled).toBe(false);
    expect(expanded().text()).not.toContain("Edit cohort");
    expect(expanded().attributes("aria-label")).toBe(`Members of ${cohort.name}`);
    wrapper.unmount();
  }
);

it("blocks stale add and edit controls while a saved cohort page is being read back", async () => {
  const readback = deferredResponse();
  let cohortReads = 0;
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === scopedList) {
      if (++cohortReads === 2) return readback.promise;
      return response({ items: [cohort], total: 1 });
    }
    if (
      path === starterList ||
      path === `/api/induction/cohorts/${cohort.id}/members?offset=0&limit=20`
    )
      return response(empty);
    if (path === `${adminCohorts}/${cohort.id}` && options?.method === "PATCH")
      return response({ ...cohort, revision: 2 });
    throw new Error(`Unexpected request ${path}`);
  });
  const { wrapper, button, dialog, expanded } = await mountCohorts(fetcher);
  await wrapper
    .findAll("tbody tr")
    .find((row) => row.find("td").text() === cohort.name)!
    .trigger("click");
  await flushPromises();
  const launchers = [button("Add cohort").element, button("Edit cohort", expanded()).element];
  await button("Edit cohort", expanded()).trigger("click");
  await button("Review save", dialog()).trigger("click");
  const confirm = button("Confirm", dialog());
  confirm.element.focus();
  await confirm.trigger("click");
  await flushPromises();
  await vi.waitFor(() => expect(document.activeElement).toBe(button(cohort.name).element));
  for (const control of launchers) {
    expect(control.disabled).toBe(true);
    control.dispatchEvent(new MouseEvent("click"));
  }
  await flushPromises();
  expect(document.querySelector(activeDialog)).toBeNull();
  expect(fetcher.mock.calls.filter(([, options]) => options?.method)).toHaveLength(1);
  readback.resolve(response({ items: [cohort], total: 1 }));
  await flushPromises();
  expect(button("Add cohort").element.disabled).toBe(false);
  expect(button("Edit cohort", expanded()).element.disabled).toBe(false);
  wrapper.unmount();
});

it.each(["role loss", "identity change"] as const)(
  "drops a pending write on %s and ignores its late acknowledgement",
  async (event) => {
    const write = deferredResponse();
    const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
      if (path === adminCohorts && options?.method === "POST") return write.promise;
      if (path === "/api/auth/me") return response({ ...admin, role: "manager" });
      if (path === scopedList) return response({ items: [cohort], total: 1 });
      if (path === starterList) return response(empty);
      throw new Error(`Unexpected request ${path}`);
    });
    const { wrapper, button, dialog, field, tab } = await mountCohorts(fetcher);
    await button("Add cohort").trigger("click");
    await field("Cohort name").setValue("Aborted draft");
    await button("Review save", dialog()).trigger("click");
    const confirm = wrapper.getComponent(ConfirmDialog);
    await button("Confirm", dialog()).trigger("click");
    const sent = fetcher.mock.calls.find(([path]) => path === adminCohorts)?.[1];
    expect(sent?.signal?.aborted).toBe(false);
    if (event === "role loss") await useCurrentUser().refreshMe();
    else adoptSession({ ...admin, username: "other", employeeId: 2 });
    await flushPromises();
    await tab("Induction Cohorts").trigger("click");
    await flushPromises();
    expect(sent?.signal?.aborted).toBe(true);
    expect(document.querySelector(activeDialog)).toBeNull();
    if (event === "role loss") expect(wrapper.text()).not.toMatch(/Add cohort|Edit cohort/);
    confirm.vm.$emit("confirm");
    expect(fetcher.mock.calls.filter(([, options]) => options?.method)).toHaveLength(1);
    const reads = fetcher.mock.calls.length;
    write.resolve(
      response({ id: 8, name: "Late cohort", revision: 1, plannedInductionStartDate: null })
    );
    await flushPromises();
    expect(wrapper.text()).not.toContain("Late cohort");
    expect(fetcher).toHaveBeenCalledTimes(reads);
    if (event === "identity change") {
      await button("Add cohort").trigger("click");
      expect(field("Cohort name").element.value).toBe("");
    }
    wrapper.unmount();
  }
);

it.each(["broken", "null"])(
  "does not replay an acknowledged cohort save with response %s",
  async (body) => {
    const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
      if (path === adminCohorts && options?.method === "POST")
        return new Response(body, { status: 201 });
      if (path === scopedList) return response({ items: [cohort], total: 1 });
      if (path === starterList) return response(empty);
      throw new Error(`Unexpected request ${path}`);
    });
    const { wrapper, button, dialog, field } = await mountCohorts(fetcher);
    await button("Add cohort").trigger("click");
    await field("Cohort name").setValue("Uncertain cohort");
    await button("Review save", dialog()).trigger("click");
    await button("Confirm", dialog()).trigger("click");
    await flushPromises();
    expect(document.querySelector(activeDialog)).toBeNull();
    expect(wrapper.text()).toContain(
      "The server accepted the change, but its response could not be read"
    );
    await wrapper.getComponent({ name: "VTabs" }).vm.$emit("update:modelValue", "starters");
    await flushPromises();
    await wrapper.getComponent({ name: "VTabs" }).vm.$emit("update:modelValue", "cohorts");
    await flushPromises();
    expect(fetcher.mock.calls.filter(([path]) => path === scopedList)).toHaveLength(2);
    expect(fetcher.mock.calls.filter(([, options]) => options?.method)).toHaveLength(1);
    wrapper.unmount();
  }
);

it("ignores a stale employee search and retries the same enrolment command after a network failure", async () => {
  adoptSession({
    username: "fixture",
    employeeId: 1,
    firstName: "Fixture",
    lastName: "Operator",
    displayName: null,
    preferredScheme: null,
    preferredMode: null,
    role: "induction",
  });
  let resolveOld!: (value: Response) => void;
  let writes = 0;
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path.startsWith("/api/induction/cohorts?")) return response({ items: [cohort], total: 1 });
    if (path.startsWith("/api/induction/manual/employee-options?")) {
      if (!path.includes("q="))
        return new Promise<Response>((resolve) => {
          resolveOld = resolve;
        });
      return response({ items: [employee], total: 1 });
    }
    if (path === "/api/induction/manual" && options?.method === "POST") {
      if (++writes === 1) throw new Error("Lost connection");
      return response({ id: 9 }, 201);
    }
    return response({ items: [], total: 0 });
  });
  vi.stubGlobal("fetch", fetcher);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/induction", component: InductionWorkspace },
      { path: "/induction/:id", component: { template: "<div />" } },
    ],
  });
  await router.push("/induction");
  const wrapper = mount(InductionWorkspace, {
    global: {
      plugins: [router],
      stubs: {
        PageHeader: true,
        VAlert: slots,
        VTabs: {
          emits: ["update:modelValue"],
          template: `<button @click="$emit('update:modelValue', 'cohorts')">Cohorts</button>`,
        },
        VTab: true,
        VWindow: slots,
        VWindowItem: slots,
        VCard: slots,
        VCardText: slots,
        VCardTitle: slots,
        VCardSubtitle: slots,
        VRow: slots,
        VCol: slots,
        VBtn: { template: "<button><slot /></button>" },
        VIcon: true,
        VTextField: true,
        VSelect: true,
        VRadio: true,
        VRadioGroup: true,
        VProgressLinear: true,
        VSpacer: true,
        VCardActions: slots,
        VDataTableServer: {
          props: ["items", "itemValue", "expanded", "headers"],
          emits: ["update:expanded"],
          inheritAttrs: false,
          template: `<table><tbody><template v-for="item in items" :key="item.id">
            <tr @click="$emit('update:expanded', expanded.includes(itemValue(item)) ? [] : [itemValue(item)])">
              <td><slot name="item.name" :item="item" /></td>
            </tr>
            <slot v-if="expanded.includes(itemValue(item))" name="expanded-row" :item="item" :columns="headers" />
          </template></tbody></table>`,
        },
        InductionStarterTable: true,
        VDialog: { props: ["modelValue"], template: '<div v-if="modelValue"><slot /></div>' },
        VAutocomplete: {
          props: ["items"],
          emits: ["update:search", "update:modelValue"],
          template: `<div><input aria-label="Employee search" @input="$emit('update:search', $event.target.value)" /><button v-for="item in items" :key="item.id" @click="$emit('update:modelValue',item)">{{ item.name }}</button></div>`,
        },
      },
    },
  });
  try {
    const button = (label: string) =>
      wrapper.findAll("button").find((node) => node.text() === label)!;
    await button("Cohorts").trigger("click");
    await flushPromises();
    await button(cohort.name).trigger("click");
    await flushPromises();
    await button("Add employee").trigger("click");
    await flushPromises();
    await wrapper.get('input[aria-label="Employee search"]').setValue("Fixture");
    await flushPromises();
    resolveOld(response({ items: [{ ...employee, id: 6, name: "Old option" }], total: 1 }));
    await flushPromises();
    expect(wrapper.text()).not.toContain("Old option");
    await button("Fixture Employee").trigger("click");
    await button("Enrol employee").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Lost connection");
    await button("Enrol employee").trigger("click");
    await flushPromises();
    const commands = fetcher.mock.calls
      .filter(([path]) => path === "/api/induction/manual")
      .map(([, options]) => JSON.parse(String(options?.body)));
    expect(commands).toHaveLength(2);
    expect(commands[0]).toEqual({
      employeeId: 4,
      cohortId: 7,
      plannedEmploymentStartDate: null,
    });
    expect(commands[1]).toEqual(commands[0]);
    expect(router.currentRoute.value.path).toBe("/induction");
  } finally {
    wrapper.unmount();
  }
});
