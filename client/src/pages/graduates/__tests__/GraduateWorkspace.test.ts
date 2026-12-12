import { readFileSync } from "node:fs";
import { createMemoryHistory, createRouter } from "vue-router";
import { type DOMWrapper, flushPromises, mount } from "@vue/test-utils";
import { defineComponent, ref } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import { components, createVuetify } from "vuetify/dist/vuetify.js";
import {
  defaultMenuSettings,
  hasPermission,
  visibleMenu,
  type GraduateWorkspace,
} from "@nlistly/shared";
import GraduateProgrammeSettings from "../GraduateProgrammeSettings.vue";
import GraduateWorkspacePage from "../GraduateWorkspace.vue";
import { appRoutes } from "@/__tests__/appRoutes";
import { resolveGuardDecision } from "@/lib/platform/authGuard";

const settingsEmployeeId = ref<number | null>(5);
const settingsRole = ref<"graduate" | "admin">("graduate");
const settingsRevision = ref(0);

vi.mock("@/composables/platform/useCurrentUser", () => ({
  useCurrentUser: () => ({
    employeeId: settingsEmployeeId,
    user: ref(null),
    sessionRevision: settingsRevision,
    role: settingsRole,
    can: (permission: Parameters<typeof hasPermission>[1]) =>
      hasPermission(settingsRole.value, permission),
  }),
}));
afterEach(() => {
  vi.unstubAllGlobals();
  settingsEmployeeId.value = 5;
  settingsRole.value = "graduate";
  settingsRevision.value = 0;
});

const Panel = { template: "<div><slot /></div>" };
const Select = defineComponent({
  props: ["items", "label", "itemTitle", "modelValue", "disabled"],
  emits: ["update:modelValue"],
  template: `<select :aria-label="label" :value="modelValue" :disabled="disabled" @change="$emit('update:modelValue', items.find(item => String(item.id) === $event.target.value)?.id ?? null)">
    <option value="">Choose</option><option v-for="item in items" :key="item.id" :value="item.id">{{ item[itemTitle || 'name'] }}</option>
  </select>`,
});
const stubs = {
  "v-card": { template: "<div><slot /><slot name='append' /></div>" },
  "v-card-item": { template: "<div><slot /><slot name='append' /></div>" },
  "v-card-title": Panel,
  "v-card-text": Panel,
  "v-card-subtitle": Panel,
  "v-dialog": {
    props: ["modelValue"],
    template: '<div v-if="modelValue" role="dialog"><slot /></div>',
  },
  "v-form": { template: "<form><slot /></form>" },
  "v-btn": {
    props: ["type", "disabled"],
    template: '<button :type="type || \'button\'" :disabled="disabled"><slot /></button>',
  },
  "v-checkbox": {
    props: ["label"],
    emits: ["update:modelValue"],
    template: `<input type="checkbox" :aria-label="label" @change="$emit('update:modelValue', $event.target.checked)" />`,
  },
  "v-autocomplete": Select,
  "v-select": Select,
  "v-progress-circular": true,
  "v-container": Panel,
  "v-alert": Panel,
  "v-row": Panel,
  "v-col": Panel,

  "v-textarea": {
    props: ["modelValue", "label"],
    emits: ["update:modelValue"],
    template: `<textarea :aria-label="label" :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
  },
};

function mountWorkspace() {
  return mount(GraduateWorkspacePage, {
    global: { stubs, plugins: [createVuetify({ components })] },
  });
}

function rotationDisclosure(drawer: Pick<DOMWrapper<Element>, "get">, rotationId: number) {
  return drawer.get<HTMLDetailsElement>(`details#rotation-${rotationId}`);
}

function graduateRecord(drawer: Pick<DOMWrapper<Element>, "findAll">) {
  return drawer
    .findAll<HTMLDetailsElement>("details")
    .find((section) => section.get("summary").text().includes("Graduate record"))!;
}

function fieldValue(section: Pick<DOMWrapper<Element>, "findAll">, label: string) {
  const term = section.findAll("dt").find((field) => field.text() === label);
  const definition = term?.element.nextElementSibling;
  expect(definition?.tagName).toBe("DD");
  return definition!.textContent?.trim();
}

it.each(["saved", "close after write"] as const)(
  "refreshes the open graduate drawer after linking (%s)",
  async (outcome) => {
    settingsRole.value = "admin";
    const workspace = workspaceFixture();
    const row = workspace.graduates[0]!;
    row.linkableApplicantProfileId = 83;
    const fetcher = vi.fn(async () => Response.json(workspace));
    vi.stubGlobal("fetch", fetcher);
    const wrapper = mount(GraduateWorkspacePage, {
      global: {
        plugins: [createVuetify({ components })],
        stubs: {
          ...stubs,
          ApplicantEmployeeDialog: {
            name: "ApplicantEmployeeDialog",
            props: { profileId: Number, linkOnly: Boolean },
            emits: ["close", "saved"],
            template:
              '<div role="dialog"><button @click="$emit(\'close\')">Cancel link</button></div>',
          },
        },
      },
    });
    await flushPromises();
    await wrapper.get("tbody tr").trigger("click");
    const drawer = wrapper.get('[role="dialog"][aria-label="Unlinked graduate"]');
    const linkButton = () =>
      drawer.findAll("button").find((item) => item.text() === "Link employee");
    await linkButton()!.trigger("click");
    const dialog = () => wrapper.getComponent({ name: "ApplicantEmployeeDialog" });
    expect(dialog().props()).toMatchObject({ profileId: 83, linkOnly: true });
    await dialog().get("button").trigger("click");
    expect(fetcher).toHaveBeenCalledTimes(1);
    await linkButton()!.trigger("click");
    row.employeeId = 7;
    delete row.linkableApplicantProfileId;
    if (outcome === "saved") dialog().vm.$emit("saved", { id: 83, employeeId: 7 });
    else dialog().vm.$emit("close", true);
    await flushPromises();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(wrapper.get('[role="dialog"][aria-label="Unlinked graduate"]').element).toBe(
      drawer.element
    );
    expect(linkButton()).toBeUndefined();
    expect(fieldValue(graduateRecord(drawer), "Employee record")).toBe("Linked");
    expect(
      drawer.findAll("button").find((item) => item.text() === "Start rotation")!.element.disabled
    ).toBe(false);
  }
);

it.each([
  ["admin", undefined],
  ["graduate", 83],
] as const)("requires link eligibility and people access (%s, %s)", async (role, profileId) => {
  settingsRole.value = role;
  const workspace = workspaceFixture();
  if (profileId) workspace.graduates[0]!.linkableApplicantProfileId = profileId;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(workspace))
  );
  const wrapper = mountWorkspace();
  await flushPromises();
  await wrapper.get("tbody tr").trigger("click");
  const drawer = wrapper.get('[role="dialog"]');
  expect(drawer.text()).toContain("active employee record");
  expect(drawer.findAll("button").some((item) => item.text() === "Link employee")).toBe(false);
});

it("routes graduate coordinators, managers and administrators to the workspace", () => {
  const route = appRoutes().find((route) => route.path === "/graduates");
  const main = readFileSync("src/main.ts", "utf8");
  expect(main).toMatch(/path: "\/graduates",\s+component: GraduateWorkspace,/);
  expect(main).toContain('import GraduateWorkspace from "./pages/graduates/GraduateWorkspace.vue"');
  const meta = route?.meta;
  expect(meta).toMatchObject({ requiresAuth: true, requiresPermission: "manage:graduates" });
  for (const role of ["user", "manager", "recruiter", "induction", "graduate", "admin"] as const) {
    const result = resolveGuardDecision({ role, firstName: "Test" }, false, meta ?? {});
    expect(result.kind).toBe(
      role === "graduate" || role === "admin" || role === "manager" ? "allow" : "redirect"
    );
  }
});

it("routes only administrators to Grad Programme Settings", () => {
  const route = appRoutes().find((route) => route.path === "/admin/graduates");
  expect(readFileSync("src/main.ts", "utf8")).toMatch(
    /path: "\/admin\/graduates",\s+component: GraduateProgrammeSettings,/
  );
  expect(route?.meta).toMatchObject({ requiresAuth: true, requiresPermission: "manage:settings" });
  for (const role of ["user", "manager", "recruiter", "induction", "graduate", "admin"] as const) {
    const result = resolveGuardDecision({ role, firstName: "Test" }, false, route?.meta ?? {});
    expect(result.kind).toBe(role === "admin" ? "allow" : "redirect");
  }
});

it("registers Grad Programme Settings under Settings and labels the workspace Induction", () => {
  const menuFor = (role: "admin" | "graduate") =>
    visibleMenu(
      defaultMenuSettings(),
      (page) => !page.permission || hasPermission(role, page.permission)
    );

  const admin = menuFor("admin");
  expect(admin.find((page) => page.id === "group-settings")?.children).toContainEqual(
    expect.objectContaining({
      title: "Grad Programme Settings",
      to: "/admin/graduates",
      permission: "manage:settings",
    })
  );
  expect(admin.find((page) => page.to === "/induction")?.title).toBe("Induction");
  expect(JSON.stringify(menuFor("graduate"))).not.toContain("/admin/graduates");
});

it("allows an induction enrolment but disables activation for a graduate without a profile link", async () => {
  const workspace = workspaceFixture();
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/graduates") return Response.json(workspace);
    expect(url).toBe("/api/graduates/commands");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      kind: "enrol",
      employeeId: 7,
      inductionCohortId: 9,
    });
    return Response.json({ id: 3 });
  });
  vi.stubGlobal("fetch", fetcher);
  const wrapper = mountWorkspace();
  await flushPromises();
  const button = (label: string) =>
    wrapper.findAll("button").find((item) => item.text() === label)!;
  expect(button("Programme templates")).toBeUndefined();
  await wrapper.get("tbody tr").trigger("click");
  expect(wrapper.text()).toContain("ENG-0063");
  expect(button("Start rotation").element.disabled).toBe(true);
  expect(button("Edit planned rotation").element.disabled).toBe(false);
  await wrapper.get('button[aria-label="Close graduate details"]').trigger("click");
  await button("Enrol employee").trigger("click");
  await wrapper.get('select[aria-label="Active employee"]').setValue("7");
  await wrapper.get('input[aria-label="Enroll into induction"]').setValue(true);
  await wrapper.get('select[aria-label="Induction cohort"]').setValue("9");
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("shows the induction cohort in the table and selected graduate details", async () => {
  const workspace = workspaceFixture();
  workspace.graduates[0]!.inductionCohortName = "June starters";
  workspace.graduates.push({
    ...workspace.graduates[0]!,
    id: 3,
    name: "No cohort graduate",
    inductionCohortName: null,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(workspace))
  );
  const wrapper = mountWorkspace();
  await flushPromises();
  expect(wrapper.get("thead").text()).toContain("Induction cohort");
  const [assigned, unassigned] = wrapper.findAll("tbody tr");
  expect(assigned!.text()).toContain("June starters");
  expect(unassigned!.text()).toContain("Not assigned");
  await assigned!.trigger("click");
  let record = graduateRecord(wrapper.get('[role="dialog"]'));
  await record.get("summary").trigger("click");
  expect(fieldValue(record, "Induction cohort")).toBe("June starters");
  await wrapper.get('button[aria-label="Close graduate details"]').trigger("click");
  await unassigned!.trigger("click");
  record = graduateRecord(wrapper.get('[role="dialog"]'));
  await record.get("summary").trigger("click");
  expect(fieldValue(record, "Induction cohort")).toBe("Not assigned");
});

it("assigns a cohort through the details dialog even after permanent placement", async () => {
  const workspace = workspaceFixture();
  const row = workspace.graduates[0]!;
  row.placedAt = "2026-06-01T00:00:00Z";
  row.inductionCohortAssignment = "available";
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/graduates") return Response.json(workspace);
    expect(url).toBe("/api/graduates/commands");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      kind: "assign-induction-cohort",
      id: row.id,
      inductionCohortId: 9,
    });
    row.inductionCohortName = "June starters";
    row.inductionCohortAssignment = "assigned";
    return Response.json({ id: row.id });
  });
  vi.stubGlobal("fetch", fetcher);
  const wrapper = mountWorkspace();
  await flushPromises();
  await wrapper.get("tbody tr").trigger("click");
  const detail = wrapper.get('.record-detail-drawer[role="dialog"]');
  const record = graduateRecord(detail);
  expect(record.element.open).toBe(true);
  const action = () =>
    detail.findAll("button").find((button) => button.text() === "Enroll into induction");
  expect(action()).toBeDefined();
  await action()!.trigger("click");
  expect(wrapper.get("form button[type=submit]").text()).toBe("Enroll into induction");
  expect(wrapper.get<HTMLButtonElement>("form button[type=submit]").element.disabled).toBe(true);
  await wrapper.get('select[aria-label="Induction cohort"]').setValue("9");
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    "/api/graduates",
    "/api/graduates/commands",
    "/api/graduates",
  ]);
  expect(graduateRecord(detail).element.open).toBe(true);
  expect(fieldValue(graduateRecord(detail), "Induction cohort")).toBe("June starters");
  expect(action()).toBeUndefined();
  expect(wrapper.find("form").exists()).toBe(false);
});

it.each([
  ["withdrawn", "Withdrawn graduates cannot enroll into induction.", true],
  ["closed", "The existing induction is closed.", true],
  ["previously-assigned", "A cohort has already been set through Graduate Workspace.", true],
  [
    "recruitment-unavailable",
    "There is no eligible induction for this recruitment application.",
    true,
  ],
  ["inactive-employee", "An active employee is required to start a new induction.", true],
  ["available", "No induction cohorts are available.", false],
] as const)(
  "shows when cohort assignment is unavailable (%s)",
  async (state, message, hasCohort) => {
    const workspace = workspaceFixture();
    workspace.graduates[0]!.inductionCohortAssignment = state;
    if (state === "withdrawn")
      workspace.graduates[0]!.withdrawal = { at: "2026-06-01T00:00:00Z", reason: "Left" };
    if (!hasCohort) workspace.cohorts = [];
    const fetcher = vi.fn(async () => Response.json(workspace));
    vi.stubGlobal("fetch", fetcher);
    const wrapper = mountWorkspace();
    await flushPromises();
    await wrapper.get("tbody tr").trigger("click");
    const detail = wrapper.get('.record-detail-drawer[role="dialog"]');
    await graduateRecord(detail).get("summary").trigger("click");
    expect(detail.text()).toContain(message);
    const button = detail.findAll("button").find((item) => item.text() === "Enroll into induction");
    if (state === "available") expect(button?.element.disabled).toBe(true);
    else expect(button).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
);

it("opens a graduate drawer from the table and returns to the filtered list on close", async () => {
  const workspace = workspaceFixture();
  workspace.graduates.push({
    ...workspace.graduates[0]!,
    id: 3,
    name: "Second graduate",
    sourceApplicationId: 22,
    sourceRarLink: "ENG-0072",
    rotations: [],
  });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async () => Response.json(workspace))
  );
  const wrapper = mountWorkspace();
  await flushPromises();

  const list = wrapper.get('section[aria-label="Graduate list"]');
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  const table = list.get("table");
  expect(table.get("thead").text()).toContain("Status");
  const [first, second] = table.findAll("tbody tr");
  expect(first!.text()).toContain("Unlinked graduate");
  expect(second!.text()).toContain("Second graduate");
  await first!.get('button[aria-haspopup="dialog"]').trigger("click");
  expect(first!.classes()).toContain("graduate-row-selected");
  const firstDrawer = wrapper.get('[role="dialog"][aria-label="Unlinked graduate"]');
  expect(firstDrawer.text()).toContain("ENG-0063");
  expect(firstDrawer.text()).toContain("First rotation");
  await firstDrawer.get('button[aria-label="Close graduate details"]').trigger("click");
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  expect(first!.classes()).not.toContain("graduate-row-selected");

  await list.get('input[type="text"]').setValue("Second");
  expect(table.findAll("tbody tr")).toHaveLength(1);
  await table.get("tbody tr").trigger("click");
  const secondDrawer = wrapper.get('[role="dialog"][aria-label="Second graduate"]');
  expect(secondDrawer.text()).toContain("ENG-0072");
  expect(secondDrawer.text()).not.toContain("First rotation");
  await secondDrawer.get('button[aria-label="Close graduate details"]').trigger("click");
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  expect(table.findAll("tbody tr")).toHaveLength(1);
  expect(table.get("tbody tr").text()).toContain("Second graduate");
});

function workspaceFixture(): GraduateWorkspace {
  return {
    canConfigureTemplates: false,
    cohorts: [{ id: 9, name: "June starters" }],
    departments: [{ id: 10, name: "Engineering" }],
    employees: [{ id: 7, name: "Existing employee", teamId: null }],
    teams: [],
    templates: [],
    graduates: [
      {
        id: 2,
        name: "Unlinked graduate",
        employeeId: null,
        programmeOrgUnitId: 10,
        inductionCohortName: null,
        inductionCohortAssignment: "recruitment-unavailable",
        sourceApplicationId: 13,
        sourceRarLink: "ENG-0063",
        templateName: "Engineering",
        placedAt: null,
        withdrawal: null,
        placement: null,
        rotations: [
          {
            id: 17,
            position: 1,
            title: "First rotation",
            months: 6,
            teamId: 8,
            orgUnitId: 10,
            leadId: 4,
            startsOn: "2027-01-01",
            endsOn: "2027-07-01",
            startedAt: null,
            completedAt: null,
          },
        ],
      },
    ],
  };
}

it("opens the next rotation, keeps other rotations independently expandable and resets the record on selection", async () => {
  const workspace = workspaceFixture();
  const graduate = workspace.graduates[0]!;
  const first = graduate.rotations[0]!;
  const next = {
    ...first,
    id: 18,
    position: 2,
    title: "Second rotation",
    leadId: null,
    teamId: null,
    orgUnitId: null,
    startsOn: "2027-07-01",
    endsOn: "2028-01-01",
  };
  graduate.rotations.push(next, {
    ...next,
    id: 19,
    position: 3,
    title: "Third rotation",
    startsOn: "2028-01-01",
    endsOn: "2028-07-01",
  });
  graduate.placementDueRotationId = next.id;
  first.startedAt = "2027-01-01T00:00:00Z";
  first.completedAt = "2027-06-30T00:00:00Z";
  workspace.graduates.push({
    ...graduate,
    id: 3,
    name: "Other graduate",
    placementDueRotationId: null,
    rotations: [{ ...next, id: 20, position: 1 }],
  });
  const fetcher = vi.fn(async () => Response.json(workspace));
  vi.stubGlobal("fetch", fetcher);
  const wrapper = mountWorkspace();
  await flushPromises();
  const [firstRow, otherRow] = wrapper.findAll("tbody tr");
  await firstRow!.trigger("click");
  const drawer = wrapper.get('[role="dialog"]');
  expect(drawer.text()).toContain("1 of 3 completed");
  const completed = rotationDisclosure(drawer, first.id);
  const planned = rotationDisclosure(drawer, next.id);
  expect(completed.element.open).toBe(false);
  expect(planned.element.open).toBe(true);
  expect(rotationDisclosure(drawer, 19).element.open).toBe(false);
  expect(completed.get("summary").text()).toContain("Completed");
  expect(planned.get("summary").text()).toContain("Planned");
  expect(planned.findAll("button").map((button) => button.text())).toContain("Assign placement");
  expect(
    planned.findAll("button").find((button) => button.text() === "Start rotation")!.element.disabled
  ).toBe(true);
  await completed.get("summary").trigger("click");
  expect(completed.element.open).toBe(true);
  expect(planned.element.open).toBe(true);
  const record = graduateRecord(drawer);
  expect(record.element.open).toBe(false);
  await record.get("summary").trigger("click");
  expect(record.element.open).toBe(true);
  expect(record.text()).toContain("ENG-0063");
  await drawer.get('button[aria-label="Close graduate details"]').trigger("click");
  await otherRow!.trigger("click");
  const otherDrawer = wrapper.get('[role="dialog"][aria-label="Other graduate"]');
  expect(rotationDisclosure(otherDrawer, 20).element.open).toBe(true);
  expect(graduateRecord(otherDrawer).element.open).toBe(false);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("starts a linked graduate rotation and refreshes the workspace", async () => {
  const workspace = workspaceFixture();
  const graduate = workspace.graduates[0]!;
  graduate.employeeId = 7;
  const rotation = graduate.rotations[0]!;
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/graduates") return Response.json(workspace);
    expect(JSON.parse(String(init?.body))).toEqual({ kind: "start", id: 2, rotationId: 17 });
    rotation.startedAt = "2027-01-01T00:00:00Z";
    return Response.json({ id: 2 });
  });
  vi.stubGlobal("fetch", fetcher);
  const wrapper = mountWorkspace();
  await flushPromises();
  await wrapper.get("tbody tr").trigger("click");
  await wrapper
    .findAll("button")
    .find((button) => button.text() === "Start rotation")!
    .trigger("click");
  expect(wrapper.get<HTMLButtonElement>('button[type="submit"]').element.disabled).toBe(false);
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  expect(wrapper.text()).not.toContain("Withdraw enrolment");
  const active = rotationDisclosure(wrapper.get('[role="dialog"]'), rotation.id);
  expect(active.element.open).toBe(true);
  expect(active.get("summary").text()).toContain("Active");
  expect(active.findAll("button").map((button) => button.text())).toContain("Complete rotation");
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("requires a withdrawal reason and retains the planned record without operation buttons", async () => {
  const workspace = workspaceFixture();
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/graduates") return Response.json(workspace);
    expect(JSON.parse(String(init?.body))).toEqual({
      kind: "withdraw",
      id: 2,
      reason: "Duplicate",
    });
    workspace.graduates[0]!.withdrawal = { at: "2027-01-01T00:00:00Z", reason: "Duplicate" };
    return Response.json({ id: 2 });
  });
  vi.stubGlobal("fetch", fetcher);
  const wrapper = mountWorkspace();
  await flushPromises();
  await wrapper.get("tbody tr").trigger("click");
  await graduateRecord(wrapper.get('[role="dialog"]')).get("summary").trigger("click");
  await wrapper
    .findAll("button")
    .find((button) => button.text() === "Withdraw enrolment")!
    .trigger("click");
  const submit = wrapper.get<HTMLButtonElement>('button[type="submit"]');
  expect(submit.element.disabled).toBe(true);
  await wrapper.get('textarea[aria-label="Reason for withdrawal"]').setValue(" Duplicate ");
  expect(submit.element.disabled).toBe(false);
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(wrapper.text()).toContain("Withdrawn");
  expect(wrapper.text()).toContain("Duplicate");
  expect(wrapper.text()).toContain("ENG-0063");
  expect(wrapper.text()).toContain("First rotation");
  for (const label of ["Withdraw enrolment", "Edit planned rotation", "Start rotation"])
    expect(wrapper.text()).not.toContain(label);
});

it("selects the only enabled template and submits future rotations with dates but no placement", async () => {
  const workspace = workspaceFixture();
  workspace.graduates[0]!.rotations = [];
  workspace.teams = [{ id: 8, name: "Team A", orgUnitId: 10, department: "Engineering" }];
  workspace.employees = [{ id: 7, name: "Team Lead", namecode: "tle", teamId: 8 }];
  const enabled = {
    id: 4,
    orgUnitId: 10,
    revision: 2,
    enabled: true,
    name: "Programme",
    steps: [
      { title: "First", months: 2 },
      { title: "Second", months: 3 },
    ],
  };
  workspace.departments.push({ id: 20, name: "Operations" });
  workspace.templates = [
    { ...enabled, id: 6, enabled: false },
    { ...enabled, id: 7, orgUnitId: 20, name: "Operations template" },
    enabled,
  ];
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/graduates") return Response.json(workspace);
    expect(JSON.parse(String(init?.body))).toEqual({
      kind: "plan",
      id: 2,
      templateId: 4,
      revision: 2,
      rotations: [
        { teamId: 8, orgUnitId: 10, leadId: 7, startsOn: "2028-01-31", endsOn: "2028-03-31" },
        {
          teamId: null,
          orgUnitId: null,
          leadId: null,
          startsOn: "2028-03-31",
          endsOn: "2028-06-30",
        },
      ],
    });
    return Response.json({ id: 2 });
  });
  vi.stubGlobal("fetch", fetcher);
  const wrapper = mountWorkspace();
  await flushPromises();
  await wrapper.get("tbody tr").trigger("click");
  await wrapper
    .findAll("button")
    .find((button) => button.text() === "Assign programme")!
    .trigger("click");
  expect(
    wrapper.get<HTMLSelectElement>('select[aria-label="Programme template"]').element.value
  ).toBe("4");
  await wrapper.findAll('select[aria-label="Team and department"]')[0]!.setValue("8");
  const lead = wrapper.findAll('select[aria-label="Rotation lead"]')[0]!;
  expect(lead.text()).toContain("Team Lead · tle");
  expect(lead.text()).not.toContain("#7");
  await lead.setValue("7");
  await wrapper.findAll('input[type="date"]')[0]!.setValue("2028-01-31");
  expect(wrapper.get<HTMLButtonElement>('button[type="submit"]').element.disabled).toBe(false);
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("deep-links to the due rotation and offers an outside lead across teams", async () => {
  const workspace = workspaceFixture();
  const graduate = workspace.graduates[0]!;
  graduate.employeeId = 7;
  workspace.employees = [
    { id: 7, name: "Graduate employee", teamId: 8 },
    { id: 11, name: "Outside lead", teamId: 19 },
  ];
  const first = graduate.rotations[0]!;
  first.startedAt = "2027-01-01T00:00:00Z";
  first.leadName = "Historical lead";
  first.leadNamecode = "hld";
  const later = {
    ...first,
    id: 18,
    position: 2,
    startedAt: null,
    teamId: null,
    orgUnitId: null,
    leadId: null,
    title: "Second rotation",
    startsOn: "2027-07-01",
    endsOn: "2028-01-01",
  };
  graduate.rotations.push(later);
  graduate.placementDueRotationId = 18;
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/graduates") return Response.json(workspace);
    const dates = { startsOn: later.startsOn, endsOn: later.endsOn };
    const expected = { teamId: null, orgUnitId: null, leadId: null, ...dates };
    expect(JSON.parse(String(init?.body))).toEqual({
      kind: "reschedule",
      id: 2,
      rotationId: 18,
      expected,
      rotation: { ...expected, outsideDepartment: true, leadId: 11 },
    });
    Object.assign(later, {
      leadId: 11,
      outsideDepartment: true,
      leadName: "Outside lead",
      leadNamecode: null,
    });
    graduate.placementDueRotationId = null;
    return Response.json({ id: 2 });
  });
  vi.stubGlobal("fetch", fetcher);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/graduates", component: GraduateWorkspacePage }],
  });
  await router.push("/graduates?from=home&graduate=2#rotation-18");
  const wrapper = mount(GraduateWorkspacePage, {
    attachTo: document.body,
    global: { stubs, plugins: [router, createVuetify({ components })] },
  });
  await flushPromises();
  const drawer = wrapper.get('[role="dialog"][aria-label="Unlinked graduate"]');
  const firstRotation = rotationDisclosure(drawer, first.id);
  const target = rotationDisclosure(drawer, later.id);
  expect(firstRotation.element.open).toBe(false);
  expect(target.element.open).toBe(true);
  expect(target.classes()).toContain("border-primary");
  expect(target.text()).toContain("Assign a placement and lead");
  await firstRotation.get("summary").trigger("click");
  expect(fieldValue(firstRotation, "Rotation lead")).toBe("Historical lead · hld");
  await target
    .findAll("button")
    .find((button) => button.text() === "Assign placement")!
    .trigger("click");
  await wrapper.get('select[aria-label="Placement type"]').setValue("outside");
  expect(wrapper.find('select[aria-label="Team and department"]').exists()).toBe(false);
  const lead = wrapper.get('select[aria-label="Rotation lead"]');
  expect(lead.text()).toContain("Outside lead");
  expect(lead.text()).not.toContain("Graduate employee");
  await lead.setValue("11");
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  expect(target.element.open).toBe(true);
  expect(fieldValue(target, "Placement")).toBe("Outside department");
  expect(fieldValue(target, "Rotation lead")).toBe("Outside lead");
  expect(target.text()).not.toContain("Assign a placement and lead");
  expect(target.findAll("button").some((button) => button.text() === "Assign placement")).toBe(
    false
  );
  expect(firstRotation.element.open).toBe(true);
  await firstRotation.get("summary").trigger("click");
  expect(firstRotation.element.open).toBe(false);
  const scroll = vi.fn(() => expect(firstRotation.element.open).toBe(true));
  firstRotation.element.scrollIntoView = scroll;
  await router.push("/graduates?from=home&graduate=2#rotation-17");
  await flushPromises();
  expect(scroll).toHaveBeenCalled();
  await drawer.get('button[aria-label="Close graduate details"]').trigger("click");
  await flushPromises();
  expect(router.currentRoute.value.fullPath).toBe("/graduates?from=home");
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  await router.push("/graduates?from=home&graduate=2#rotation-18");
  await flushPromises();
  expect(rotationDisclosure(wrapper.get('[role="dialog"]'), later.id).element.open).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("shows only actually active rotations in ordinal tabs and drops mismatched details", async () => {
  const workspace = workspaceFixture();
  const planned = workspace.graduates[0]!;
  const rotation = { ...planned.rotations[0]!, startedAt: "2027-01-01T00:00:00Z", position: 3 };
  workspace.departments.push({ id: 20, name: "Operations" });
  workspace.templates = [
    { id: 20, orgUnitId: 10, name: "Engineering", revision: 1, enabled: true, steps: [rotation] },
    {
      id: 21,
      orgUnitId: 20,
      name: "Operations",
      revision: 1,
      enabled: true,
      steps: [rotation, rotation],
    },
  ];
  workspace.graduates.push(
    { ...planned, id: 3, name: "Active third", rotations: [rotation] },
    { ...planned, id: 7, programmeOrgUnitId: 20, name: "Operations third", rotations: [rotation] },
    {
      ...planned,
      id: 4,
      name: "Completed third",
      rotations: [{ ...rotation, completedAt: rotation.startedAt }],
    },
    {
      ...planned,
      id: 5,
      name: "Placed graduate",
      placedAt: rotation.startedAt,
      rotations: [rotation],
    },
    {
      ...planned,
      id: 6,
      name: "Withdrawn graduate",
      withdrawal: { at: rotation.startedAt, reason: "Test" },
      rotations: [rotation],
    }
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(workspace))
  );
  const wrapper = mount(GraduateWorkspacePage, {
    global: {
      stubs: Object.fromEntries(Object.entries(stubs).filter(([name]) => name !== "v-btn")),
      plugins: [createVuetify({ components })],
    },
  });
  await flushPromises();
  expect(wrapper.get("tbody").text()).toContain(planned.name);
  await wrapper.get("tbody tr").trigger("click");
  const third = wrapper.findAll('[role="tab"]').find((tab) => tab.text() === "3rd rotation");
  expect(wrapper.findAll('[role="tab"]').map((tab) => tab.text())).toEqual([
    "All graduates",
    "1st rotation",
    "2nd rotation",
    "3rd rotation",
  ]);
  expect(third).toBeDefined();
  await third!.trigger("click");
  await flushPromises();
  expect(wrapper.get("tbody").text()).toContain("Active third");
  expect(wrapper.get("tbody").text()).toContain("Operations third");
  for (const name of [planned.name, "Completed third", "Placed graduate", "Withdrawn graduate"])
    expect(wrapper.get("tbody").text()).not.toContain(name);
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
});

it("shows and combines programme placement and current rotation filters", async () => {
  const workspace = workspaceFixture();
  const planned = workspace.graduates[0]!;
  const first = planned.rotations[0]!;
  const startedAt = "2027-01-01T00:00:00Z";
  const completed = { ...first, startedAt, completedAt: "2027-07-01T00:00:00Z" };
  const second = { ...first, id: 18, position: 2 };
  workspace.graduates.push(
    { ...planned, id: 3, name: "No plan", templateName: null, rotations: [] },
    {
      ...planned,
      id: 4,
      name: "On second rotation",
      rotations: [completed, { ...second, startedAt }],
    },
    { ...planned, id: 5, name: "Between rotations", rotations: [completed, second] },
    { ...planned, id: 6, name: "Finished rotations", rotations: [completed] }
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(workspace))
  );
  const wrapper = mountWorkspace();
  await flushPromises();

  const table = wrapper.get("table");
  expect(table.findAll("th").map((cell) => cell.text())).toEqual([
    "Graduate",
    "Status",
    "Induction cohort",
    "Placement",
    "Rotation",
  ]);
  const rows = () => table.findAll("tbody tr");
  const statuses = (name: string) =>
    rows()
      .find((row) => row.text().includes(name))!
      .findAll("td")
      .slice(-2)
      .map((cell) => cell.text());
  expect(statuses(planned.name)).toEqual(["Placed", "Upcoming"]);
  expect(statuses("No plan")).toEqual(["Pending", "Upcoming"]);
  expect(statuses("On second rotation")).toEqual(["Placed", "2nd rotation"]);
  expect(statuses("Between rotations")).toEqual(["Placed", "Between rotations"]);
  expect(statuses("Finished rotations")).toEqual(["Placed", "Completed"]);

  const placement = wrapper.get('select[aria-label="Placement"]');
  const rotation = wrapper.get('select[aria-label="Rotation"]');
  await placement.setValue("pending");
  expect(rows().map((row) => row.get("td").text())).toEqual(["No plan"]);
  await rotation.setValue("2");
  expect(table.text()).toContain("No graduates match your filters.");
  await placement.setValue("placed");
  expect(rows().map((row) => row.get("td").text())).toEqual(["On second rotation"]);
  await rotation.setValue("upcoming");
  expect(rows().map((row) => row.get("td").text())).toEqual([planned.name]);
  await placement.setValue("");
  expect(rows().map((row) => row.get("td").text())).toEqual([planned.name, "No plan"]);
});

function mountSettings() {
  return mount(GraduateProgrammeSettings, {
    global: { stubs, plugins: [createVuetify({ components })] },
  });
}

it("keeps template configuration out of the administrator's graduate workspace", async () => {
  settingsRole.value = "admin";
  const workspace = workspaceFixture();
  workspace.canConfigureTemplates = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(workspace))
  );
  const wrapper = mountWorkspace();
  await flushPromises();
  expect(wrapper.get("tbody tr").text()).toContain("Unlinked graduate");
  expect(wrapper.text()).not.toContain("Programme templates");
  expect(wrapper.text()).not.toContain("Create template");
});

it("does not fetch settings for a graduate coordinator or an admin without an employee identity", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const wrapper = mountSettings();
  await flushPromises();
  expect(wrapper.text()).not.toContain("Create template");
  settingsEmployeeId.value = null;
  settingsRole.value = "admin";
  await flushPromises();
  expect(fetcher).not.toHaveBeenCalled();
});

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("discards a previous identity's settings read after a session change", async () => {
  settingsRole.value = "admin";
  const stale = deferredResponse();
  const workspace = workspaceFixture();
  workspace.canConfigureTemplates = true;
  const fetcher = vi
    .fn<(url: string, init?: RequestInit) => Promise<Response>>()
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce(Response.json(workspace));
  vi.stubGlobal("fetch", fetcher);
  const wrapper = mountSettings();
  settingsEmployeeId.value = 6;
  await flushPromises();
  expect(fetcher.mock.calls.map(([url, init]) => [url, init?.headers])).toEqual([
    ["/api/graduates", { "X-Expected-Employee-Id": "5" }],
    ["/api/graduates", { "X-Expected-Employee-Id": "6" }],
  ]);
  expect(wrapper.text()).toContain("Create template");
  stale.resolve(Response.json(workspaceFixture()));
  await flushPromises();
  expect(wrapper.text()).toContain("Create template");
  settingsRole.value = "graduate";
  await flushPromises();
  expect(wrapper.text()).not.toContain("Create template");
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("does not refresh or close the next identity's editor after a stale save", async () => {
  settingsRole.value = "admin";
  const workspace = workspaceFixture();
  workspace.canConfigureTemplates = true;
  workspace.templates = [
    {
      id: 3,
      revision: 8,
      orgUnitId: 10,
      name: "Engineering current",
      enabled: true,
      steps: [{ title: "Rotation", months: 6 }],
    },
  ];
  const stale = deferredResponse();
  const fetcher = vi.fn((url: string) => {
    if (url === "/api/graduates/commands") return stale.promise;
    expect(url).toBe("/api/graduates");
    return Promise.resolve(Response.json(workspace));
  });
  vi.stubGlobal("fetch", fetcher);
  const wrapper = mountSettings();
  await flushPromises();
  const open = () => wrapper.get('button[aria-label="Edit Engineering current"]').trigger("click");
  await open();
  await wrapper.get("form").trigger("submit");
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    "/api/graduates",
    "/api/graduates/commands",
  ]);

  settingsEmployeeId.value = 6;
  await flushPromises();
  expect(wrapper.find("form").exists()).toBe(false);
  await open();
  stale.resolve(Response.json({ id: 3 }));
  await flushPromises();
  expect(wrapper.find("form").exists()).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("requires explicit acknowledgement of the named active template for creation and reactivation", async () => {
  settingsRole.value = "admin";
  const workspace = workspaceFixture();
  workspace.canConfigureTemplates = true;
  workspace.departments.push({ id: 20, name: "Operations" });
  const steps = [{ title: "Rotation", months: 6 }];
  workspace.templates = [
    { id: 3, revision: 8, orgUnitId: 10, name: "Engineering current", enabled: true, steps },
    { id: 4, revision: 2, orgUnitId: 10, name: "Engineering previous", enabled: false, steps },
    { id: 5, revision: 1, orgUnitId: 20, name: "Operations current", enabled: true, steps },
    { id: 8, revision: 1, orgUnitId: null, name: "Historical engineering", enabled: false, steps },
  ];
  const fetcher = vi.fn(async (url: string, _init?: RequestInit) =>
    Response.json(url === "/api/graduates" ? workspace : { id: 6 })
  );
  vi.stubGlobal("fetch", fetcher);
  const wrapper = mountSettings();
  await flushPromises();
  expect(wrapper.get("h1").text()).toBe("Grad Programme Settings");
  expect(wrapper.text()).toContain("Engineering · Disabled");
  expect(wrapper.text()).toContain("Historical (unscoped)");
  await wrapper.get('button[aria-label="View Historical engineering"]').trigger("click");
  expect(wrapper.get("form").find('button[type="submit"]').exists()).toBe(false);
  expect(wrapper.get("form").get('input[type="text"]').attributes("disabled")).toBeDefined();
  await wrapper.get("form").trigger("submit");
  expect(fetcher).toHaveBeenCalledTimes(1);
  await wrapper
    .get("form")
    .findAll("button")
    .find((button) => button.text() === "Close")!
    .trigger("click");
  const open = () =>
    wrapper
      .findAll("button")
      .find((item) => item.text() === "Create template")!
      .trigger("click");
  const submit = () => wrapper.get<HTMLButtonElement>('button[type="submit"]');
  const department = () => wrapper.get('select[aria-label="Programme department"]');
  const acknowledgement = () => wrapper.get('input[aria-label^="I confirm replacing"]');
  await open();
  await department().setValue("10");
  const fields = wrapper.get("form").findAll('input[type="text"]');
  await fields[0]!.setValue("Engineering new");
  await fields[1]!.setValue("Rotation");
  expect(acknowledgement().attributes("aria-label")).toContain(
    "Engineering current as the active template for Engineering"
  );
  expect(submit().element.disabled).toBe(true);
  await wrapper.get("form").trigger("submit");
  expect(fetcher).toHaveBeenCalledTimes(1);
  await acknowledgement().setValue(true);
  expect(submit().element.disabled).toBe(false);
  await department().setValue("20");
  expect(acknowledgement().attributes("aria-label")).toContain(
    "Operations current as the active template for Operations"
  );
  expect(submit().element.disabled).toBe(true);
  await department().setValue("10");
  expect(submit().element.disabled).toBe(true);
  await acknowledgement().setValue(true);
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual({
    kind: "template",
    template: { name: "Engineering new", enabled: true, orgUnitId: 10, steps },
    expectedActive: { id: 3, revision: 8 },
  });

  await wrapper.get('button[aria-label="Edit Engineering previous"]').trigger("click");
  expect(department().attributes("disabled")).toBeDefined();
  await wrapper.get('input[aria-label="Available for new assignments"]').setValue(true);
  expect(submit().element.disabled).toBe(true);
  await acknowledgement().setValue(true);
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  expect(JSON.parse(String(fetcher.mock.calls[3]?.[1]?.body))).toMatchObject({
    kind: "template",
    id: 4,
    revision: 2,
    expectedActive: { id: 3, revision: 8 },
  });
});
