import { flushPromises, mount, type DOMWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, type SetupContext } from "vue";
import type {
  DisciplineLeadOption,
  Employee,
  SecurityRole,
  SecurityRoleInput,
} from "@nlistly/shared";
import { baseSecurityRoles, rolePermissions, specialistForPermission } from "@nlistly/shared";
import RolePermissions from "@/pages/auth/RolePermissions.vue";
import { adoptSession, clearSession, useCurrentUser } from "@/composables/platform/useCurrentUser";

const slot = { template: "<div><slot /></div>" };
const stubs = {
  "v-list-item": {
    props: ["title", "subtitle", "tag", "active"],
    template: `<component :is="tag || 'div'"><span>{{title}}</span><span>{{subtitle}}</span><slot/><slot name="append"/></component>`,
  },
  "v-avatar": slot,
  "v-checkbox": {
    props: ["modelValue", "label"],
    template:
      '<label>{{label}}<input type="checkbox" :aria-label="label" :checked="modelValue" @change="$emit(\'update:modelValue\',$event.target.checked)" /></label>',
  },
  "page-header": true,
  "router-link": true,
  "v-card": { template: '<section><slot name="title"/><slot name="append"/><slot/></section>' },
  "v-card-title": slot,
  "v-card-text": slot,
  "v-card-actions": slot,
  "v-row": slot,
  "v-col": slot,
  "v-tabs": {
    props: ["modelValue"],
    template:
      "<div @click=\"$emit('update:modelValue', $event.target.closest('[data-tab]').dataset.tab)\"><slot/></div>",
  },
  "v-tab": { props: ["value"], template: '<button role="tab" :data-tab="value"><slot/></button>' },
  "v-window": {
    props: ["modelValue"],
    setup:
      (props: { modelValue?: string }, { slots }: SetupContext) =>
      () =>
        h(
          "div",
          slots.default?.().filter((item) => item.props?.value === props.modelValue)
        ),
  },
  "v-window-item": slot,
  "v-table": { template: '<div><slot name="wrapper"><table><slot /></table></slot></div>' },
  "v-chip": slot,
  "v-icon": { template: "<span><slot /></span>" },
  "v-btn": {
    props: ["disabled", "loading"],
    template: '<button type="button" :disabled="disabled || loading"><slot/></button>',
  },
  "v-spacer": true,
  "v-text-field": {
    props: ["modelValue", "label"],
    template:
      '<input :aria-label="label" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"/>',
  },
  "v-select": defineComponent({
    name: "SelectStub",
    props: ["modelValue", "items", "label", "disabled", "itemValue", "itemTitle", "multiple"],
    template: `<select
      :aria-label="label" :value="multiple ? undefined : modelValue === null ? 'none' : modelValue"
      :multiple="multiple" :disabled="disabled" @change="change($event)">
      <option v-for="item in items" :key="item[itemValue ?? 'value'] ?? 'none'"
        :disabled="item.props?.disabled"
        :selected="multiple ? modelValue?.includes(item[itemValue ?? 'value']) : undefined"
        :value="item[itemValue ?? 'value'] ?? 'none'">{{item[itemTitle ?? 'title']}}</option>
      </select>`,
    methods: {
      change(event: Event) {
        const select = event.target as HTMLSelectElement;
        if (select.multiple) {
          this.$emit(
            "update:modelValue",
            Array.from(select.selectedOptions).map(
              (option) =>
                this.items.find(
                  (item: Record<string, unknown>) =>
                    String(item[this.itemValue ?? "value"]) === option.value
                )?.[this.itemValue ?? "value"]
            )
          );
        } else {
          this.$emit(
            "update:modelValue",
            this.items.find(
              (item: Record<string, unknown>) =>
                String(item[this.itemValue ?? "value"] ?? "none") === select.value
            )?.[this.itemValue ?? "value"]
          );
        }
      },
    },
  }),
  "v-data-table": {
    props: ["items", "headers", "loading"],
    template:
      '<table data-test="access-table"><thead><tr><th v-for="header in headers">{{header.title}}</th></tr></thead><tbody><slot name="item" v-for="item in items" :item="item"/></tbody><slot v-if="!items.length" name="no-data"/></table>',
  },
  "v-dialog": {
    props: ["modelValue"],
    template: '<div v-if="modelValue" role="dialog"><slot/></div>',
  },
  "v-form": { template: "<form><slot/></form>" },
  "notice-message": { template: '<div role="alert"><slot/></div>' },
  "v-alert": { template: '<div role="alert"><slot/></div>' },
  "loading-indicator": true,
};

function employee(overrides: Partial<Employee> = {}): Employee {
  return {
    id: 7,
    firstName: "Ada",
    lastName: "Lovelace",
    namecode: "ada",
    teamId: 1,
    teamName: "Platform",
    roleId: null,
    roleName: null,
    competencyId: null,
    competencyName: null,
    locationId: null,
    locationName: null,
    securityRole: "user",
    disabled: false,
    ...overrides,
  };
}
const employees = [
  employee(),
  employee({ id: 8, firstName: "Nils", securityRole: null }),
  employee({ id: 9, firstName: "Disabled", disabled: true }),
  employee({ id: 42, firstName: "Current", securityRole: "admin" }),
];

const review = { actorEmployeeId: 42, revision: 17, binding: "a".repeat(43) };
const units = [
  { id: 4, name: "SDG", parentId: null },
  { id: 5, name: "Research", parentId: 4 },
];

async function mountPage(
  role: SecurityRole | null = "admin",
  options: {
    attach?: boolean;
    respond?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined;
  } = {}
) {
  adoptSession({
    username: "current",
    displayName: "Current Admin",
    role,
    employeeId: 42,
    firstName: "Current",
    lastName: "Admin",
    preferredMode: null,
    preferredScheme: null,
  });
  const viewport = new EventTarget();
  let desktop = true;
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    get matches() {
      return desktop;
    },
    addEventListener: viewport.addEventListener.bind(viewport),
    removeEventListener: viewport.removeEventListener.bind(viewport),
  }));
  async function setDesktop(next: boolean) {
    desktop = next;
    viewport.dispatchEvent(Object.assign(new Event("change"), { matches: next }));
    await flushPromises();
  }
  const records = employees.map((person) => ({ ...person }));
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  let leads: DisciplineLeadOption[] = [];
  const coordinators = new Map<number, number[]>([[9, [4]]]);
  let grants: Array<{ orgUnitId: number; includeDescendants: boolean }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      const custom = options.respond?.(url, init);
      if (custom) return custom;
      if (url === "/api/capability/appointments")
        return Response.json({
          mobilityCoordinatorIds: [...coordinators.keys()],
          mobilityCoordinators: Array.from(coordinators, ([employeeId, departmentIds]) => ({
            employeeId,
            departmentIds,
            name: "Coordinator",
            appEnabled: true,
          })),
        });
      if (url === "/api/employees/discipline-lead-options")
        return new Response(JSON.stringify(leads));
      if (url === "/api/employees") return new Response(JSON.stringify(records), { status: 200 });
      if (url === "/api/organisation/options")
        return new Response(
          JSON.stringify({
            units,
            employees: [],
          })
        );
      if (url.endsWith("/org-scopes")) {
        const employeeId = Number(url.split("/").at(-2));
        return new Response(
          JSON.stringify({
            employeeId,
            units,
            review: { ...review, actorEmployeeId: useCurrentUser().employeeId.value },
            grants: employeeId === 7 ? grants.map((g) => ({ employeeId, ...g })) : [],
          })
        );
      }
      const target = records.find((person) => url === `/api/employees/${person.id}/security-role`);
      if (target && init?.method === "PATCH") {
        const input = JSON.parse(String(init.body)) as SecurityRoleInput;
        if (
          input.departmentScopes &&
          JSON.stringify(input.departmentScopes.expected) !== JSON.stringify(grants)
        )
          return new Response(JSON.stringify({ error: "Department scopes changed." }), {
            status: 409,
          });
        const mobility = input.mobilityCoordinator;
        if (
          mobility &&
          JSON.stringify(mobility.expected) !== JSON.stringify(coordinators.get(target.id) ?? [])
        )
          return new Response(JSON.stringify({ error: "Mobility appointment changed." }), {
            status: 409,
          });
        if (input.disciplineLead) {
          const { expected, selected } = input.disciplineLead;
          const relevant = leads.filter(
            (row) => selected.includes(row.disciplineId) || row.leadEmployeeId === target.id
          );
          if (
            relevant.length !== expected.length ||
            relevant.some(
              (row) =>
                !expected.some(
                  (item) =>
                    item.disciplineId === row.disciplineId &&
                    item.leadEmployeeId === row.leadEmployeeId
                )
            )
          )
            return new Response(JSON.stringify({ error: "Discipline lead assignments changed." }), {
              status: 409,
            });
          leads = leads.map((row) =>
            !relevant.includes(row)
              ? row
              : {
                  ...row,
                  leadEmployeeId: selected.includes(row.disciplineId) ? target.id : null,
                  leadName: selected.includes(row.disciplineId)
                    ? `${target.firstName} ${target.lastName}`
                    : null,
                }
          );
        }
        if (mobility) {
          if (mobility.selected.length) coordinators.set(target.id, mobility.selected);
          else coordinators.delete(target.id);
        }
        if (input.departmentScopes) grants = input.departmentScopes.selected;
        target.securityRole = input.securityRole;
        target.specialistAssignments = input.specialistAssignments ?? target.specialistAssignments;
        return new Response(JSON.stringify(target), { status: 200 });
      }
      throw new Error(`Unexpected request: ${url}`);
    })
  );
  const wrapper = mount(RolePermissions, {
    ...(options.attach ? { attachTo: document.body } : {}),
    global: { stubs: { ...stubs, "v-autocomplete": stubs["v-select"] } },
  });
  await flushPromises();
  return {
    wrapper,
    calls,
    setDesktop,
    setCoordinators: (ids: number[]) => {
      coordinators.clear();
      ids.forEach((id) => coordinators.set(id, [4]));
    },
    setLeads: (rows: DisciplineLeadOption[]) => {
      leads = rows;
    },
  };
}

async function click(wrapper: Pick<DOMWrapper<Element>, "findAll">, label: string) {
  const button = wrapper.findAll("button").find((candidate) => candidate.text() === label);
  expect(button, `button ${label}`).toBeDefined();
  await button!.trigger("click");
  await flushPromises();
}

type SectionId = "base" | "departments" | "specialists" | "appointments";
type AccessPage = Awaited<ReturnType<typeof mountPage>>["wrapper"];
function sectionButton(wrapper: AccessPage, id: SectionId) {
  return wrapper.get<HTMLButtonElement>(`[data-test="access-section-${id}"]`);
}
async function section(wrapper: AccessPage, id: SectionId) {
  await sectionButton(wrapper, id).trigger("click");
}

beforeEach(clearSession);
afterEach(() => {
  vi.unstubAllGlobals();
  clearSession();
});

it("checks only Mobility Coordinator for private inbox rights", async () => {
  const { wrapper } = await mountPage("user");
  for (const right of ["mobility-inbox-read", "mobility-inbox-actions"]) {
    const row = wrapper.get(`[data-right="${right}"]`);
    expect(
      row
        .findAll("td")
        .filter((cell) => cell.find('[data-test="perm-check"]').exists())
        .map((cell) => cell.attributes("data-role"))
    ).toEqual(["mobility"]);
  }
});

describe("Role permissions capability integration", () => {
  it("compares base roles and specialist assignments in one matrix", async () => {
    const { wrapper } = await mountPage("manager");
    const table = wrapper.get('[data-test="role-table"]');
    const columns = [
      "user",
      "manager",
      "admin",
      "recruiter",
      "graduate",
      "induction",
      "discipline",
      "mobility",
    ];
    expect(table.findAll("th[data-role]").map((cell) => cell.attributes("data-role"))).toEqual(
      columns
    );
    for (const label of [
      "Recruiter",
      "Graduate Coordinator",
      "Induction Coordinator",
      "Discipline Lead",
      "Mobility Coordinator",
    ]) {
      expect(table.get("thead").text()).toContain(label);
    }
    const checkedColumns = (permission: string) =>
      table
        .get(`tr[data-right="${permission}"]`)
        .findAll("td")
        .filter((cell) => cell.find('[data-test="perm-check"]').exists())
        .map((cell) => cell.attributes("data-role"));
    const canonical = new Set(baseSecurityRoles.flatMap((role) => rolePermissions[role]));
    const appointmentRights = [
      "discipline-frameworks",
      "discipline-review-decisions",
      "discipline-awards",
    ];
    const rows = table.findAll("tbody tr");
    expect(rows).toHaveLength(canonical.size + appointmentRights.length + 2);
    for (const row of rows) {
      expect(row.findAll("td").map((cell) => cell.attributes("data-role"))).toEqual(columns);
    }
    for (const permission of canonical) {
      const specialist = specialistForPermission(permission);
      const expected: string[] = baseSecurityRoles.filter((role) =>
        rolePermissions[role].includes(permission)
      );
      if (specialist) expected.push(specialist);
      if (permission === "import:historical-assessments") expected.push("discipline");
      expect(checkedColumns(permission)).toEqual(expected);
    }
    for (const right of appointmentRights) expect(checkedColumns(right)).toEqual(["discipline"]);
    expect(table.text()).toContain("only when bound as approver");
    expect(wrapper.text()).toContain("each named discipline");
    expect(wrapper.text()).toContain("assignment or appointment");
    expect(wrapper.text()).toContain("Capability adds no LDAP security groups");
    expect(wrapper.text()).toContain("active direct report");
    expect(wrapper.text()).toContain("Mobility Coordinator");
    expect(wrapper.text()).toContain("active employee record");
  });

  it("lets keyboard users focus the matrix scroll container", async () => {
    const { wrapper } = await mountPage("manager");
    const region = wrapper.get('[role="region"][aria-labelledby="permission-matrix-heading"]');
    expect(region.attributes("tabindex")).toBe("0");
    expect(region.classes()).toContain("v-table__wrapper");
    expect(region.get('[data-test="role-table"]').element.tagName).toBe("TABLE");
    expect(wrapper.get("#permission-matrix-heading").text()).toBe("Permission matrix");
  });
});

describe("Roles & permissions employee access management", () => {
  const viewedLeads = [
    { disciplineId: 5, name: "Software", leadEmployeeId: 9, leadName: "Morgan Lead" },
    { disciplineId: 6, name: "Design", leadEmployeeId: 7, leadName: "Ada Employee" },
  ];
  const coordinatorDepartments = 'select[aria-label="Mobility Coordinator departments"]';
  const mobilitySelections = (wrapper: AccessPage) =>
    Array.from(
      wrapper.get<HTMLSelectElement>(coordinatorDepartments).element.selectedOptions,
      (option) => option.value
    );
  it("keeps one draft across the section navigator and mobile picker until a single reviewed save", async () => {
    const { wrapper, calls, setDesktop } = await mountPage("admin", { attach: true });
    const row = wrapper.get('[data-test="access-table"] tbody tr');
    await click(row, "Edit employee access");
    const mobile = wrapper.get<HTMLSelectElement>('select[aria-label="Access section"]');
    expect(Array.from(mobile.element.options, (option) => option.value)).toEqual([
      "base",
      "departments",
      "specialists",
      "appointments",
    ]);
    expect(mobile.isVisible()).toBe(false);
    expect(sectionButton(wrapper, "base").isVisible()).toBe(true);
    expect(mobile.element.value).toBe("base");
    expect(sectionButton(wrapper, "base").attributes("aria-current")).toBe("true");
    expect(wrapper.get('[role="dialog"]').text()).toContain("No changes");
    expect(wrapper.find(coordinatorDepartments).exists()).toBe(false);
    const reviewButton = wrapper.get<HTMLButtonElement>('button[form="employee-access-form"]');
    expect(reviewButton.text()).toBe("Review changes");
    expect(reviewButton.element.disabled).toBe(true);
    await wrapper.get('select[aria-label="Base role"]').setValue("manager");
    expect(sectionButton(wrapper, "base").attributes("data-edited")).toBe("true");
    expect(wrapper.get('[role="dialog"]').text()).toContain("1 section edited");
    await section(wrapper, "departments");
    expect(mobile.element.value).toBe("departments");
    expect(sectionButton(wrapper, "departments").attributes("aria-current")).toBe("true");
    expect(sectionButton(wrapper, "base").attributes("aria-current")).not.toBe("true");
    expect(wrapper.find('select[aria-label="Base role"]').exists()).toBe(false);
    await wrapper.get('select[aria-label="Department scope"]').setValue("4");
    await click(wrapper, "Add scope");
    expect(sectionButton(wrapper, "departments").attributes("data-edited")).toBe("true");
    expect(sectionButton(wrapper, "departments").text()).toContain("1 grant");
    await setDesktop(false);
    expect(mobile.isVisible()).toBe(true);
    expect(sectionButton(wrapper, "departments").isVisible()).toBe(false);
    await mobile.setValue("specialists");
    expect(sectionButton(wrapper, "specialists").attributes("aria-current")).toBe("true");
    expect(wrapper.find('select[aria-label="Department scope"]').exists()).toBe(false);
    await wrapper.get('select[aria-label="Recruiter scope"]').setValue("organisation");
    await mobile.setValue("appointments");
    await wrapper.get(coordinatorDepartments).setValue(["5"]);
    expect(sectionButton(wrapper, "specialists").attributes("data-edited")).toBe("true");
    expect(sectionButton(wrapper, "specialists").text()).toContain("1 assigned");
    expect(sectionButton(wrapper, "appointments").attributes("data-edited")).toBe("true");
    expect(sectionButton(wrapper, "appointments").text()).toContain("1 appointment");
    expect(wrapper.get('[role="dialog"]').text()).toContain("4 sections edited");
    await mobile.setValue("base");
    expect(wrapper.get<HTMLSelectElement>('select[aria-label="Base role"]').element.value).toBe(
      "manager"
    );
    await setDesktop(true);
    await section(wrapper, "appointments");
    expect(mobilitySelections(wrapper)).toEqual(["5"]);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(reviewButton.element.disabled).toBe(false);
    await wrapper.get("form").trigger("submit");
    const confirmation = wrapper.findComponent({ name: "ConfirmDialog" });
    expect(confirmation.text()).toContain("from User to Manager");
    expect(confirmation.text()).toContain("SDG (this department only)");
    expect(confirmation.text()).toContain("Add Recruiter (organisation-wide)");
    expect(confirmation.text()).toContain("SDG / Research");
    await click(wrapper, "Apply access changes");
    expect(calls.filter((call) => call.method !== "GET")).toEqual([
      {
        url: "/api/employees/7/security-role",
        method: "PATCH",
        body: {
          securityRole: "manager",
          expected: { securityRole: "user", specialistAssignments: [] },
          specialistAssignments: [{ role: "recruiter", scope: "organisation", departmentIds: [] }],
          departmentScopes: {
            review,
            expected: [],
            selected: [{ orgUnitId: 4, includeDescendants: false }],
          },
          mobilityCoordinator: { expected: [], selected: [5] },
        },
      },
    ]);
  });

  it("opens Base with a fresh draft after cancelling another section", async () => {
    const { wrapper, calls } = await mountPage();
    const row = wrapper.get('[data-test="access-table"] tbody tr');
    await click(row, "Edit employee access");
    await section(wrapper, "appointments");
    await wrapper.get(coordinatorDepartments).setValue(["5"]);
    await click(wrapper, "Cancel");
    await click(row, "Edit employee access");
    expect(
      wrapper.get<HTMLSelectElement>('select[aria-label="Access section"]').element.value
    ).toBe("base");
    await section(wrapper, "appointments");
    expect(mobilitySelections(wrapper)).toEqual([]);
    expect(sectionButton(wrapper, "appointments").attributes("data-edited")).not.toBe("true");
    expect(wrapper.get('[role="dialog"]').text()).toContain("No changes");
    expect(
      wrapper.get<HTMLButtonElement>('button[form="employee-access-form"]').element.disabled
    ).toBe(true);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });
  it("discards new appointments when an unsaved restoration returns to no app access", async () => {
    const { wrapper, calls, setLeads } = await mountPage();
    setLeads([{ disciplineId: 5, name: "Software", leadEmployeeId: null, leadName: null }]);
    const row = wrapper
      .findAll('[data-test="access-table"] tbody tr')
      .find((item) => item.text().includes("Nils"))!;
    await click(row, "Edit employee access");
    await wrapper.get('select[aria-label="Base role"]').setValue("user");
    await section(wrapper, "appointments");
    await wrapper.get('select[aria-label="Discipline Lead"]').setValue(["5"]);
    await wrapper.get(coordinatorDepartments).setValue(["4"]);
    expect(sectionButton(wrapper, "appointments").attributes("data-edited")).toBe("true");
    await section(wrapper, "base");
    await wrapper.get('select[aria-label="Base role"]').setValue("none");
    expect(sectionButton(wrapper, "appointments").attributes("data-edited")).not.toBe("true");
    expect(sectionButton(wrapper, "appointments").text()).toContain("0 appointments");
    expect(wrapper.get('[role="dialog"]').text()).toContain("No changes");
    expect(
      wrapper.get<HTMLButtonElement>('button[form="employee-access-form"]').element.disabled
    ).toBe(true);
    await section(wrapper, "departments");
    await wrapper.get('select[aria-label="Department scope"]').setValue("5");
    await click(wrapper, "Add scope");
    expect(wrapper.get('[role="dialog"]').text()).toContain("1 section edited");
    await wrapper.get("form").trigger("submit");
    const confirmation = wrapper.findComponent({ name: "ConfirmDialog" });
    expect(confirmation.props("modelValue")).toBe(true);
    expect(confirmation.text()).not.toMatch(
      /appoint .* as lead|transfer software|set .*mobility coordinator departments/i
    );
    await click(wrapper, "Apply access changes");
    expect(calls.filter((call) => call.method === "PATCH").map((call) => call.body)).toEqual([
      {
        securityRole: null,
        specialistAssignments: [],
        expected: { securityRole: null, specialistAssignments: [] },
        departmentScopes: {
          review,
          expected: [],
          selected: [{ orgUnitId: 5, includeDescendants: false }],
        },
      },
    ]);
  });

  it.each([true, false])(
    "explains the impact of restoring a retained or unreadable discipline appointment (loaded: %s)",
    async (loaded) => {
      const { wrapper, calls, setLeads } = await mountPage("admin", {
        respond: (url) =>
          !loaded && url === "/api/employees/discipline-lead-options"
            ? Response.json({ error: "Read failed" }, { status: 503 })
            : undefined,
      });
      setLeads([{ disciplineId: 6, name: "Design", leadEmployeeId: 8, leadName: "Nils Lovelace" }]);
      const row = wrapper
        .findAll('[data-test="access-table"] tbody tr')
        .find((item) => item.text().includes("Nils"))!;
      await click(row, "Edit employee access");
      await wrapper.get('select[aria-label="Base role"]').setValue("user");
      await wrapper.get("form").trigger("submit");
      const confirmation = wrapper.findComponent({ name: "ConfirmDialog" });
      expect(confirmation.props("modelValue")).toBe(true);
      expect(confirmation.props("items")).toContain(
        loaded
          ? "Restoring app access will reactivate Nils Lovelace's Discipline Lead access for Design when their account is active."
          : "Current Discipline Lead appointments could not be reviewed. Restoring app access may reactivate them when the account is active."
      );
      await click(wrapper, "Apply access changes");
      const patch = calls.filter((c) => c.method === "PATCH");
      expect(patch).toHaveLength(1);
      expect(patch[0]!.body).not.toHaveProperty("disciplineLead");
    }
  );
  it("appoints and removes independently and writes only the edited employee after Apply", async () => {
    const { wrapper, calls } = await mountPage();
    const row = wrapper.get('[data-test="access-table"] tbody tr');
    for (const selected of [true, false]) {
      await click(row, "Edit employee access");
      await section(wrapper, "appointments");
      expect(mobilitySelections(wrapper)).toEqual(selected ? [] : ["4"]);
      expect(wrapper.get("button[type=submit]").element).toHaveProperty("disabled", true);
      await wrapper.get(coordinatorDepartments).setValue(selected ? ["4"] : []);
      await wrapper.get("form").trigger("submit");
      expect(wrapper.findComponent({ name: "ConfirmDialog" }).text()).toContain(
        selected
          ? "Set Ada Lovelace's Mobility Coordinator departments to SDG."
          : "Remove Ada Lovelace's Mobility Coordinator appointment."
      );
      expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(selected ? 0 : 1);
      await click(wrapper, "Apply access changes");
      expect(calls.filter((call) => call.method === "PATCH").at(-1)).toMatchObject({
        url: "/api/employees/7/security-role",
        body: {
          mobilityCoordinator: { expected: selected ? [] : [4], selected: selected ? [4] : [] },
        },
      });
    }
  });

  it("never infers a removal from a malformed read and recovers when the editor reopens", async () => {
    let fail = true;
    const { wrapper, calls, setCoordinators } = await mountPage("admin", {
      respond: (url) =>
        url === "/api/capability/appointments" && fail
          ? new Response(JSON.stringify({ mobilityCoordinatorIds: ["7"] }))
          : undefined,
    });
    setCoordinators([7, 9]);
    const row = wrapper.get('[data-test="access-table"] tbody tr');
    await click(row, "Edit employee access");
    await section(wrapper, "appointments");
    expect(wrapper.find(coordinatorDepartments).exists()).toBe(false);
    expect(wrapper.text()).toContain("Unable to load the current Mobility appointment.");
    fail = false;
    await click(wrapper, "Cancel");
    await click(row, "Edit employee access");
    await section(wrapper, "appointments");
    expect(mobilitySelections(wrapper)).toEqual(["4"]);
    await click(wrapper, "Cancel");
    fail = true;
    await click(row, "Edit employee access");
    await wrapper.get('select[aria-label="Base role"]').setValue("none");
    await wrapper.get("form").trigger("submit");
    await section(wrapper, "appointments");
    expect(wrapper.text()).toContain(
      "Load the current Mobility appointment before clearing app access"
    );
    expect(wrapper.get("button[type=submit]").element).toHaveProperty("disabled", true);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    await section(wrapper, "base");
    await wrapper.get('select[aria-label="Base role"]').setValue("manager");
    await wrapper.get("form").trigger("submit");
    await click(wrapper, "Apply access changes");
    expect(calls.find((call) => call.method === "PATCH")?.body).not.toHaveProperty(
      "mobilityCoordinator"
    );
  });

  it("saves multiple selected departments and later removes one without removing the appointment", async () => {
    const { wrapper, calls } = await mountPage();
    const row = wrapper.get('[data-test="access-table"] tbody tr');
    await click(row, "Edit employee access");
    await section(wrapper, "appointments");
    await wrapper.get(coordinatorDepartments).setValue(["4", "5"]);
    await wrapper.get("form").trigger("submit");
    await click(wrapper, "Apply access changes");
    await click(row, "Edit employee access");
    await section(wrapper, "appointments");
    await wrapper.get(coordinatorDepartments).setValue(["5"]);
    await wrapper.get("form").trigger("submit");
    await click(wrapper, "Apply access changes");
    expect(calls.filter((call) => call.method === "PATCH").map((call) => call.body)).toEqual([
      expect.objectContaining({ mobilityCoordinator: { expected: [], selected: [4, 5] } }),
      expect.objectContaining({ mobilityCoordinator: { expected: [4, 5], selected: [5] } }),
    ]);
  });
  it("reviews exact department replacements and rejects a concurrent scope change", async () => {
    const { wrapper, calls, setCoordinators } = await mountPage();
    setCoordinators([7]);
    await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
    await section(wrapper, "appointments");
    const departments = wrapper.get<HTMLSelectElement>(coordinatorDepartments);
    expect(Array.from(departments.element.selectedOptions, (option) => option.value)).toEqual([
      "4",
    ]);
    await departments.setValue(["5"]);
    await wrapper.get("form").trigger("submit");
    expect(wrapper.findComponent({ name: "ConfirmDialog" }).props("items")).toEqual(
      expect.arrayContaining([
        "Current Mobility Coordinator coverage is SDG.",
        "Add Mobility Coordinator coverage for SDG / Research.",
        "Remove Mobility Coordinator coverage for SDG.",
      ])
    );
    setCoordinators([]);
    await click(wrapper, "Apply access changes");
    expect(wrapper.text()).toContain("Mobility appointment changed.");
    expect(calls.filter((call) => call.method === "PATCH").map((call) => call.body)).toEqual([
      expect.objectContaining({ mobilityCoordinator: { expected: [4], selected: [5] } }),
    ]);
  });

  it("allows removal from a disabled holder but blocks reappointment while disabled", async () => {
    const { wrapper, calls } = await mountPage();
    await wrapper.get('select[aria-label="Status"]').setValue("disabled");
    const row = wrapper.get('[data-test="access-table"] tbody tr');
    await click(row, "Edit employee access");
    await section(wrapper, "appointments");
    expect(wrapper.find(coordinatorDepartments + ":enabled").exists()).toBe(false);
    await click(wrapper, "Remove Mobility Coordinator appointment");
    await wrapper.get("form").trigger("submit");
    await click(wrapper, "Apply access changes");
    expect(calls.find((call) => call.method === "PATCH")).toMatchObject({
      url: "/api/employees/9/security-role",
      body: { mobilityCoordinator: { expected: [4], selected: [] } },
    });
    await click(row, "Edit employee access");
    await section(wrapper, "appointments");
    expect(wrapper.find(coordinatorDepartments + ":enabled").exists()).toBe(false);
    expect(
      wrapper
        .findAll("button")
        .some((button) => button.text() === "Remove Mobility Coordinator appointment")
    ).toBe(false);
  });

  it.each([null, " ", " ada "])(
    "blocks new appointments without a usable namecode (%j)",
    async (namecode) => {
      const { wrapper } = await mountPage("admin", {
        respond: (url) =>
          url === "/api/employees"
            ? new Response(JSON.stringify([employee({ namecode })]))
            : undefined,
      });
      await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
      await section(wrapper, "appointments");
      expect(wrapper.find(coordinatorDepartments + ":enabled").exists()).toBe(false);
      expect(
        wrapper
          .findAll("button")
          .some((button) => button.text() === "Remove Mobility Coordinator appointment")
      ).toBe(false);
    }
  );

  it.each([
    [true, true],
    [true, false],
    [false, true],
  ])(
    "requires a fresh membership read and confirms restoration from %s to %s",
    async (expected, selected) => {
      let finish!: (response: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      let reads = 0;
      const { wrapper, calls, setCoordinators } = await mountPage("admin", {
        respond: (url) => {
          if (url !== "/api/capability/appointments") return;
          if (++reads === 1) return pending;
          if (reads === 2) return new Response(JSON.stringify({ mobilityCoordinatorIds: ["8"] }));
        },
      });
      setCoordinators(expected ? [8, 9] : [9]);
      const row = wrapper
        .findAll('[data-test="access-table"] tbody tr')
        .find((candidate) => candidate.text().includes("Nils"))!;
      await click(row, "Edit employee access");
      await wrapper.get('select[aria-label="Base role"]').setValue("user");
      const confirmation = () => wrapper.findComponent({ name: "ConfirmDialog" });
      async function expectBlocked() {
        expect(wrapper.get("button[type=submit]").element).toHaveProperty("disabled", true);
        await wrapper.get("form").trigger("submit");
        expect(confirmation().props("modelValue")).toBe(false);
        expect(calls.every((call) => call.method === "GET")).toBe(true);
      }
      await expectBlocked();
      finish(new Response("{}", { status: 500 }));
      await flushPromises();
      await section(wrapper, "appointments");
      expect(wrapper.text()).toContain(
        "Load the current Mobility appointment before restoring app access"
      );
      await expectBlocked();
      await click(wrapper, "Cancel");
      await click(row, "Edit employee access");
      await wrapper.get('select[aria-label="Base role"]').setValue("user");
      await expectBlocked();
      await click(wrapper, "Cancel");
      await click(row, "Edit employee access");
      await wrapper.get('select[aria-label="Base role"]').setValue("user");
      await section(wrapper, "appointments");
      if (expected !== selected) {
        await wrapper.get(coordinatorDepartments).setValue(selected ? ["4"] : []);
      }
      await wrapper.get("form").trigger("submit");
      expect(confirmation().text()).toContain(
        !expected
          ? "Set Nils Lovelace's Mobility Coordinator departments to SDG."
          : selected
            ? "Restoring app access will restore Nils Lovelace's Mobility inbox access for SDG when their account is active."
            : "Remove Nils Lovelace's Mobility Coordinator appointment."
      );
      await click(wrapper, "Apply access changes");
      expect(calls.find((call) => call.method === "PATCH")).toMatchObject({
        url: "/api/employees/8/security-role",
        body: {
          mobilityCoordinator: { expected: expected ? [4] : [], selected: selected ? [4] : [] },
        },
      });
    }
  );

  it.each([{ disabled: true }, { namecode: null }])(
    "warns about retaining Mobility during a role restore even when the cached account is inactive (%j)",
    async (inactive) => {
      const { wrapper, calls, setCoordinators } = await mountPage("admin", {
        respond: (url) =>
          url === "/api/employees"
            ? new Response(JSON.stringify([employee({ securityRole: null, ...inactive })]))
            : undefined,
      });
      setCoordinators([7]);
      await wrapper.get('select[aria-label="Status"]').setValue("all");
      await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
      await wrapper.get('select[aria-label="Base role"]').setValue("user");
      await wrapper.get("form").trigger("submit");
      expect(wrapper.findComponent({ name: "ConfirmDialog" }).text()).toContain(
        "Restoring app access will restore Ada Lovelace's Mobility inbox access for SDG when their account is active."
      );
      expect(calls.every((call) => call.method === "GET")).toBe(true);
      await click(wrapper, "Apply access changes");
      expect(calls.find((call) => call.method === "PATCH")?.body).toMatchObject({
        mobilityCoordinator: { expected: [4], selected: [4] },
      });
    }
  );

  it("discards a late appointment read from a closed editor", async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    let reads = 0;
    const { wrapper } = await mountPage("admin", {
      respond: (url) =>
        url === "/api/capability/appointments" && ++reads === 1 ? pending : undefined,
    });
    const row = wrapper.get('[data-test="access-table"] tbody tr');
    await click(row, "Edit employee access");
    await section(wrapper, "appointments");
    expect(wrapper.text()).toContain("Loading Mobility appointment");
    await click(wrapper, "Cancel");
    await click(row, "Edit employee access");
    finish(
      new Response(
        JSON.stringify({
          mobilityCoordinatorIds: [7],
          mobilityCoordinators: [{ employeeId: 7, departmentIds: [4] }],
        })
      )
    );
    await flushPromises();
    await section(wrapper, "appointments");
    expect(mobilitySelections(wrapper)).toEqual([]);
  });

  it("confirms a named transfer and saves it with the base and specialist changes", async () => {
    const { wrapper, calls, setLeads } = await mountPage();
    setLeads(viewedLeads);
    await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
    await section(wrapper, "appointments");
    const select = wrapper.get<HTMLSelectElement>('select[aria-label="Discipline Lead"]');
    expect(select.findAll("option").map((option) => option.element.selected)).toEqual([
      false,
      true,
    ]);
    await select.setValue(["5"]);
    await section(wrapper, "base");
    await wrapper.get('select[aria-label="Base role"]').setValue("manager");
    await section(wrapper, "specialists");
    await wrapper.get('select[aria-label="Recruiter scope"]').setValue("organisation");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.text()).toContain("Transfer Software from Morgan Lead");
    expect(wrapper.text()).toContain("Release Design");
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    await click(wrapper, "Apply access changes");
    expect(calls.find((call) => call.method === "PATCH")?.body).toMatchObject({
      securityRole: "manager",
      specialistAssignments: [{ role: "recruiter", scope: "organisation", departmentIds: [] }],
      disciplineLead: {
        expected: [
          { disciplineId: 5, leadEmployeeId: 9 },
          { disciplineId: 6, leadEmployeeId: 7 },
        ],
        selected: [5],
      },
    });
  });

  it("keeps specialist edits available without submitting discipline state after a read failure", async () => {
    const { wrapper, calls } = await mountPage("admin", {
      respond: (url) =>
        url === "/api/employees/discipline-lead-options"
          ? new Response(JSON.stringify({ error: "Discipline read failed" }), { status: 503 })
          : undefined,
    });
    await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
    await section(wrapper, "appointments");
    expect(wrapper.text()).toContain("Discipline read failed");
    expect(wrapper.find('select[aria-label="Discipline Lead"]').exists()).toBe(false);
    await section(wrapper, "base");
    await wrapper.get('select[aria-label="Base role"]').setValue("none");
    expect(wrapper.get("button[type=submit]").element).toHaveProperty("disabled", true);
    await wrapper.get('select[aria-label="Base role"]').setValue("user");
    await section(wrapper, "specialists");
    await wrapper.get('select[aria-label="Recruiter scope"]').setValue("organisation");
    await wrapper.get("form").trigger("submit");
    await click(wrapper, "Apply access changes");
    expect(calls.find((call) => call.method === "PATCH")?.body).not.toHaveProperty(
      "disciplineLead"
    );
  });

  it("confirms release of existing named appointments when clearing app access", async () => {
    const { wrapper, calls, setLeads, setCoordinators } = await mountPage();
    setLeads(viewedLeads);
    setCoordinators([7, 9]);
    await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
    await wrapper.get('select[aria-label="Base role"]').setValue("none");
    await section(wrapper, "appointments");
    expect(wrapper.text()).toContain(
      "Clearing app access will remove the Mobility Coordinator appointment."
    );
    await wrapper.get("form").trigger("submit");
    expect(wrapper.text()).toContain("Release Design");
    expect(wrapper.text()).not.toContain("Release Software");
    expect(wrapper.findComponent({ name: "ConfirmDialog" }).text()).toContain(
      "Remove Ada Lovelace's Mobility Coordinator appointment."
    );
    expect(wrapper.findComponent({ name: "ConfirmDialog" }).text()).toContain(
      "Any stored department grants are inactive without app access."
    );
    await click(wrapper, "Apply access changes");
    expect(calls.find((call) => call.method === "PATCH")?.body).not.toHaveProperty(
      "departmentScopes"
    );
    expect(calls.find((call) => call.method === "PATCH")?.body).toMatchObject({
      securityRole: null,
      disciplineLead: { expected: [{ disciplineId: 6, leadEmployeeId: 7 }], selected: [] },
      mobilityCoordinator: { expected: [4], selected: [] },
    });
  });

  it("cannot apply a stale transfer after the incumbent changes", async () => {
    const { wrapper, calls, setLeads } = await mountPage();
    setLeads(viewedLeads);
    await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
    await section(wrapper, "appointments");
    await wrapper.get('select[aria-label="Discipline Lead"]').setValue(["5", "6"]);
    await wrapper.get("form").trigger("submit");
    expect(wrapper.text()).toContain("Transfer Software from Morgan Lead");
    setLeads([{ ...viewedLeads[0]!, leadEmployeeId: 12, leadName: "New Lead" }, viewedLeads[1]!]);
    await click(wrapper, "Apply access changes");
    expect(wrapper.text()).toContain("Discipline lead assignments changed.");
    expect(
      wrapper.findAll("button").find((button) => button.text() === "Apply access changes")!.element
    ).toHaveProperty("disabled", true);
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
  });

  it("saves independent specialist assignments without changing base or ordinary scope", async () => {
    const { wrapper, calls } = await mountPage();
    const row = wrapper
      .findAll('[data-test="access-table"] tbody tr')
      .find((candidate) => candidate.text().includes("Ada"))!;
    await click(row, "Edit employee access");
    await section(wrapper, "specialists");
    await wrapper.get('select[aria-label="Recruiter scope"]').setValue("departments");
    await wrapper.get('select[aria-label="Recruiter departments"]').setValue(["4"]);
    await wrapper.get('select[aria-label="Induction Coordinator scope"]').setValue("departments");
    await wrapper.get('select[aria-label="Induction Coordinator departments"]').setValue(["5"]);
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    await click(wrapper, "Apply access changes");
    expect(calls.filter((call) => call.method !== "GET")).toEqual([
      {
        url: "/api/employees/7/security-role",
        method: "PATCH",
        body: {
          securityRole: "user",
          expected: { securityRole: "user", specialistAssignments: [] },
          specialistAssignments: [
            { role: "recruiter", scope: "departments", departmentIds: [4] },
            { role: "induction", scope: "departments", departmentIds: [5] },
          ],
        },
      },
    ]);
    expect(calls.filter((call) => call.url.endsWith("/org-scopes"))).toHaveLength(1);
  });

  it("places each department picker immediately after its own scope", async () => {
    const { wrapper } = await mountPage();
    await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
    await section(wrapper, "specialists");
    expect(wrapper.find('select[aria-label$="departments"]').exists()).toBe(false);
    await wrapper.get('select[aria-label="Recruiter scope"]').setValue("departments");
    await wrapper.get('select[aria-label="Induction Coordinator scope"]').setValue("departments");

    const specialtyFields = wrapper
      .findAll("form select")
      .map((field) => field.attributes("aria-label"))
      .filter((label) => label !== "Access section");
    expect(specialtyFields).toEqual([
      "Recruiter scope",
      "Recruiter departments",
      "Graduate Coordinator scope",
      "Induction Coordinator scope",
      "Induction Coordinator departments",
    ]);
    const review = wrapper.get<HTMLButtonElement>('button[form="employee-access-form"]');
    expect(review.element.disabled).toBe(true);
    await wrapper.get('select[aria-label="Recruiter scope"]').setValue("organisation");
    expect(wrapper.find('select[aria-label="Recruiter departments"]').exists()).toBe(false);
    expect(wrapper.find('select[aria-label="Induction Coordinator departments"]').exists()).toBe(
      true
    );
    await wrapper.get('select[aria-label="Induction Coordinator departments"]').setValue(["5"]);
    expect(review.element.disabled).toBe(false);
  });

  it("shows the reload instruction and disables the stale confirmation after a conflict", async () => {
    const reload = "Employee access changed. Reload the page and review current access.";
    const { wrapper, calls } = await mountPage("admin", {
      respond: (_url, init) =>
        init?.method === "PATCH"
          ? new Response(JSON.stringify({ error: reload }), { status: 409 })
          : undefined,
    });
    const row = wrapper
      .findAll('[data-test="access-table"] tbody tr')
      .find((candidate) => candidate.text().includes("Ada"))!;
    await click(row, "Edit employee access");
    await wrapper.get('select[aria-label="Base role"]').setValue("manager");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    await click(wrapper, "Apply access changes");
    const confirmation = wrapper.findComponent({ name: "ConfirmDialog" });
    expect(confirmation.props("error")).toBe(reload);
    expect(confirmation.props("disabled")).toBe(true);
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
  });

  it("keeps scope guidance collapsed by default and resets it when the dialog is reopened", async () => {
    const { wrapper, calls } = await mountPage();
    const row = wrapper
      .findAll('[data-test="access-table"] tbody tr')
      .find((r) => r.text().includes("Ada"))!;
    await click(row, "Edit employee access");
    await section(wrapper, "departments");
    const help = wrapper.get('details[data-test="department-scope-help"]');
    expect((help.element as HTMLDetailsElement).open).toBe(false);
    expect(help.get("summary").text()).toContain("What does department scope allow?");
    expect(help.text()).toContain("viewing and editing");
    const explanations = Object.fromEntries(
      help.findAll("li").map((row) => [row.get("strong").text(), row.text()])
    );
    expect(explanations).toMatchObject({
      User: expect.stringMatching(/recognised qualifications.*team insights/i),
      Manager: expect.stringMatching(/manage eligible employees.*graduate programmes/i),
      Admin: expect.stringContaining("all departments"),
      Recruiter: expect.stringMatching(/Retain previous access.*recruitment requests/i),
      "Induction Coordinator": expect.stringMatching(/Retain previous access.*planned department/i),
      "Graduate Coordinator": expect.stringMatching(
        /assignment’s own scope.*department at intake/i
      ),
      "Discipline Lead": expect.stringContaining("appointed disciplines"),
      "Mobility Coordinator": expect.stringMatching(
        /current department.*selected on the appointment/i
      ),
    });
    expect(help.text()).toContain("private Capability reviews");
    (help.element as HTMLDetailsElement).open = true;
    await click(wrapper, "Cancel");
    await click(row, "Edit employee access");
    await section(wrapper, "departments");
    expect(
      (wrapper.get('details[data-test="department-scope-help"]').element as HTMLDetailsElement).open
    ).toBe(false);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it.each([409, 503])(
    "reviews canonical revocation and handles a %i PATCH failure",
    async (status) => {
      let denied = true;
      const expected = [
        { orgUnitId: 4, includeDescendants: true },
        { orgUnitId: 5, includeDescendants: false },
      ];
      const { wrapper, calls } = await mountPage("admin", {
        respond: (url, init) =>
          url === "/api/employees/7/org-scopes"
            ? new Response(
                JSON.stringify({
                  employeeId: 7,
                  units,
                  review,
                  grants: [...expected].reverse().map((grant) => ({ employeeId: 7, ...grant })),
                })
              )
            : url.endsWith("/security-role") && init?.method === "PATCH"
              ? new Response(
                  JSON.stringify(
                    denied
                      ? { error: "Scope update failed" }
                      : { id: 7, securityRole: "user", specialistAssignments: [] }
                  ),
                  { status: denied ? status : 200 }
                )
              : undefined,
      });
      await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
      await section(wrapper, "departments");
      await click(wrapper, "Remove");
      await click(wrapper, "Remove");
      await wrapper.get("form").trigger("submit");
      const confirm = wrapper.findComponent({ name: "ConfirmDialog" });
      expect(confirm.text()).toContain(
        "Set Ada Lovelace's explicit department grants to no explicit department grants."
      );
      expect(calls.every((call) => call.method === "GET")).toBe(true);
      await click(wrapper, "Apply access changes");
      expect(confirm.props("modelValue")).toBe(true);
      expect(confirm.props("error")).toBe("Scope update failed");
      expect(confirm.props("disabled")).toBe(status === 409);
      denied = false;
      await click(wrapper, "Apply access changes");
      const body = {
        securityRole: "user",
        specialistAssignments: [],
        expected: { securityRole: "user", specialistAssignments: [] },
        departmentScopes: { expected, selected: [], review },
      };
      expect(calls.filter((c) => c.method !== "GET").map((c) => c.body)).toEqual(
        status === 409 ? [body] : [body, body]
      );
      if (status !== 409) expect(wrapper.text()).toContain("Employee access updated for Ada");
    }
  );

  it.each(["failed", "wrong target", "wrong grant target", "malformed", "bad revision"] as const)(
    "leaves scopes untouched on a %s read and reads current scope when the editor reopens",
    async (scenario) => {
      let broken = true;
      const { wrapper, calls } = await mountPage("admin", {
        respond: (url) => {
          if (!url.endsWith("/org-scopes") || !broken) return;
          if (scenario === "failed")
            return new Response(JSON.stringify({ error: "Unable to read scopes" }), {
              status: 503,
            });
          return new Response(
            JSON.stringify({
              employeeId: scenario === "wrong target" ? 42 : 7,
              units,
              review: {
                ...review,
                revision: scenario === "bad revision" ? -1 : 17,
              },
              grants:
                scenario === "wrong grant target"
                  ? [{ employeeId: 42, orgUnitId: 4, includeDescendants: false }]
                  : scenario === "malformed"
                    ? null
                    : [],
            })
          );
        },
      });
      const current = wrapper
        .findAll('[data-test="access-table"] tbody tr')
        .find((r) => r.text().includes("Current"))!;
      expect(current.get("button").attributes("disabled")).toBeDefined();
      const row = wrapper.get('[data-test="access-table"] tbody tr');
      await click(row, "Edit employee access");
      await section(wrapper, "departments");
      expect(wrapper.text()).toContain("Department scopes will be left untouched");
      expect(wrapper.text()).not.toContain("No department grants");
      expect(wrapper.find('select[aria-label="Department scope"]').exists()).toBe(false);
      await section(wrapper, "base");
      await wrapper.get('select[aria-label="Base role"]').setValue("manager");
      await wrapper.get("form").trigger("submit");
      expect(wrapper.findComponent({ name: "ConfirmDialog" }).props("modelValue")).toBe(false);
      expect(
        wrapper.get<HTMLButtonElement>('button[form="employee-access-form"]').element.disabled
      ).toBe(true);
      await wrapper.get('select[aria-label="Base role"]').setValue("user");
      await section(wrapper, "specialists");
      await wrapper.get('select[aria-label="Recruiter scope"]').setValue("departments");
      await wrapper.get('select[aria-label="Recruiter departments"]').setValue(["4"]);
      await wrapper.get("form").trigger("submit");
      expect(wrapper.findComponent({ name: "ConfirmDialog" }).text()).toContain(
        "Department scopes could not be reviewed and will be left untouched."
      );
      await click(wrapper, "Apply access changes");
      expect(calls.filter((c) => c.method !== "GET")).toEqual([
        {
          url: "/api/employees/7/security-role",
          method: "PATCH",
          body: {
            securityRole: "user",
            specialistAssignments: [
              { role: "recruiter", scope: "departments", departmentIds: [4] },
            ],
            expected: { securityRole: "user", specialistAssignments: [] },
          },
        },
      ]);
      await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
      broken = false;
      await click(wrapper, "Cancel");
      await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
      await section(wrapper, "departments");
      expect(wrapper.text()).toContain("No department grants");
      expect(calls.filter((c) => c.url === "/api/organisation/options")).toHaveLength(2);
    }
  );

  it("discards a snapshot from another actor and blocks the stale editor", async () => {
    const { wrapper, calls } = await mountPage("admin", {
      respond: (url) =>
        url.endsWith("/org-scopes")
          ? new Response(
              JSON.stringify({
                employeeId: 7,
                grants: [],
                units,
                review: { ...review, actorEmployeeId: 43 },
              })
            )
          : undefined,
    });
    await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
    await section(wrapper, "departments");
    expect(wrapper.text()).toContain("The signed-in employee changed.");
    expect(wrapper.find('select[aria-label="Department scope"]').exists()).toBe(false);
    await section(wrapper, "specialists");
    await wrapper.get('select[aria-label="Recruiter scope"]').setValue("organisation");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.findComponent({ name: "ConfirmDialog" }).props("modelValue")).toBe(false);
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });

  it("never merges fallback hierarchy labels into scope review and reuses the fresh snapshot", async () => {
    let reads = 0;
    const { wrapper, calls } = await mountPage("admin", {
      respond: (url) =>
        url.endsWith("/org-scopes") && ++reads === 1
          ? new Response(JSON.stringify({ employeeId: 7, grants: [], review, units: [units[1]] }))
          : undefined,
    });
    await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
    await section(wrapper, "departments");
    expect(wrapper.text()).toContain("The department hierarchy is incomplete or invalid.");
    expect(wrapper.find('select[aria-label="Department scope"]').exists()).toBe(false);
    await click(wrapper, "Cancel");
    await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
    await section(wrapper, "departments");
    expect(wrapper.get('select[aria-label="Department scope"]').text()).toContain("SDG / Research");
    expect(calls.filter((call) => call.url === "/api/organisation/options")).toHaveLength(1);
    expect(calls.filter((call) => call.url.endsWith("/org-scopes"))).toHaveLength(2);
  });

  it("previews unchanged retained scopes for an enabling role and clears review on session conflict", async () => {
    const grant = { orgUnitId: 5, includeDescendants: true };
    const { wrapper, calls } = await mountPage("admin", {
      respond: (url, init) =>
        url.endsWith("/org-scopes")
          ? new Response(
              JSON.stringify({
                employeeId: 8,
                grants: [{ ...grant, employeeId: 8 }],
                review,
                units,
              })
            )
          : init?.method === "PATCH"
            ? new Response(
                JSON.stringify({
                  error: "Session changed",
                  code: "org_scope_review_identity_conflict",
                }),
                { status: 409 }
              )
            : undefined,
    });
    await click(wrapper.findAll('[data-test="access-table"] tbody tr')[1]!, "Edit employee access");
    await wrapper.get('select[aria-label="Base role"]').setValue("user");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.findComponent({ name: "ConfirmDialog" }).text()).toContain(
      "SDG / Research (including descendants)"
    );
    await click(wrapper, "Apply access changes");
    expect(calls.find((call) => call.method === "PATCH")?.body).toMatchObject({
      departmentScopes: { expected: [grant], selected: [grant], review },
    });
    await section(wrapper, "departments");
    expect(wrapper.find('select[aria-label="Department scope"]').exists()).toBe(false);
    expect(wrapper.findComponent({ name: "ConfirmDialog" }).props("modelValue")).toBe(false);
    expect(wrapper.text()).toContain("Session changed");
  });

  it("can revoke app access after a scope read fails without sending a scope command", async () => {
    const { wrapper, calls } = await mountPage("admin", {
      respond: (url) =>
        url.endsWith("/org-scopes")
          ? new Response(JSON.stringify({ error: "Read failed" }), { status: 503 })
          : undefined,
    });
    await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
    await wrapper.get('select[aria-label="Base role"]').setValue("none");
    await wrapper.get("form").trigger("submit");
    await click(wrapper, "Apply access changes");
    const patch = calls.find((call) => call.method === "PATCH")?.body;
    expect(patch).toMatchObject({ securityRole: null });
    expect(patch).not.toHaveProperty("departmentScopes");
  });

  it.each(["reopen", "another employee", "new session"] as const)(
    "discards a late scope read after switching to %s",
    async (scenario) => {
      let finish!: (response: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      let reads = 0;
      const { wrapper, calls } = await mountPage("admin", {
        respond: (url) => (url.endsWith("/org-scopes") && ++reads === 1 ? pending : undefined),
      });
      const rows = wrapper.findAll('[data-test="access-table"] tbody tr');
      await click(rows[0]!, "Edit employee access");
      await section(wrapper, "departments");
      expect(wrapper.text()).toContain("Loading department scopes");
      if (scenario === "new session") {
        clearSession();
        await flushPromises();
        adoptSession({
          username: "other-admin",
          displayName: "Other Admin",
          role: "admin",
          employeeId: 43,
          firstName: "Other",
          lastName: "Admin",
          preferredMode: null,
          preferredScheme: null,
        });
        await flushPromises();
      } else {
        await click(wrapper, "Cancel");
      }
      const targets = wrapper.findAll('[data-test="access-table"] tbody tr');
      await click(targets[scenario === "another employee" ? 1 : 0]!, "Edit employee access");
      finish(
        new Response(
          JSON.stringify({
            employeeId: 7,
            units,
            review,
            grants: [{ employeeId: 7, orgUnitId: 5, includeDescendants: true }],
          })
        )
      );
      await flushPromises();
      await section(wrapper, "departments");
      expect(wrapper.text()).toContain("No department grants");
      expect(wrapper.find('input[aria-label="Include descendants"]').exists()).toBe(false);
      expect(calls.every((call) => call.method === "GET")).toBe(true);
    }
  );

  it("makes no write when the draft returns to baseline or review is cancelled", async () => {
    const { wrapper, calls } = await mountPage();
    await click(wrapper.get('[data-test="access-table"] tbody tr'), "Edit employee access");
    await section(wrapper, "departments");
    await wrapper.get('select[aria-label="Department scope"]').setValue("5");
    await click(wrapper, "Add scope");
    await click(wrapper, "Remove");
    expect(
      wrapper.get<HTMLButtonElement>('button[form="employee-access-form"]').element.disabled
    ).toBe(true);
    await wrapper.get("form").trigger("submit");
    expect(wrapper.findComponent({ name: "ConfirmDialog" }).props("modelValue")).toBe(false);
    await wrapper.get('select[aria-label="Department scope"]').setValue("5");
    await click(wrapper, "Add scope");
    await wrapper.get("form").trigger("submit");
    const confirmation = wrapper.findComponent({ name: "ConfirmDialog" });
    await click(confirmation, "Cancel");
    expect(confirmation.props("modelValue")).toBe(false);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("reviews full paths and descendants in the same PATCH as independent specialist scope", async () => {
    const { wrapper, calls } = await mountPage();
    const row = wrapper.get('[data-test="access-table"] tbody tr');
    expect(row.findAll("button").map((button) => button.text())).not.toContain("Department scopes");
    await click(row, "Edit employee access");
    await section(wrapper, "departments");
    expect(wrapper.find('select[aria-label="Base role"]').exists()).toBe(false);
    expect(wrapper.find('select[aria-label="Recruiter scope"]').exists()).toBe(false);
    expect(
      wrapper.get<HTMLButtonElement>('button[form="employee-access-form"]').element.disabled
    ).toBe(true);
    expect(wrapper.get('select[aria-label="Department scope"]').text()).toContain("SDG / Research");
    await wrapper.get('select[aria-label="Department scope"]').setValue("5");
    await click(wrapper, "Add scope");
    const descendants = wrapper.get<HTMLInputElement>('input[aria-label="Include descendants"]');
    expect(descendants.element.checked).toBe(false);
    expect(
      wrapper.get<HTMLButtonElement>('button[form="employee-access-form"]').element.disabled
    ).toBe(false);
    await descendants.setValue(true);
    await wrapper.get('select[aria-label="Department scope"]').setValue("4");
    await click(wrapper, "Add scope");
    await section(wrapper, "specialists");
    await wrapper.get('select[aria-label="Recruiter scope"]').setValue("departments");
    await wrapper.get('select[aria-label="Recruiter departments"]').setValue(["4"]);
    await wrapper.get("form").trigger("submit");
    const confirm = wrapper.findComponent({ name: "ConfirmDialog" });
    expect(confirm.text()).toContain(
      "SDG (this department only), SDG / Research (including descendants)"
    );
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    await click(wrapper, "Apply access changes");
    expect(calls.filter((c) => c.method !== "GET")).toEqual([
      {
        url: "/api/employees/7/security-role",
        method: "PATCH",
        body: {
          securityRole: "user",
          specialistAssignments: [{ role: "recruiter", scope: "departments", departmentIds: [4] }],
          expected: { securityRole: "user", specialistAssignments: [] },
          departmentScopes: {
            review,
            expected: [],
            selected: [
              { orgUnitId: 4, includeDescendants: false },
              { orgUnitId: 5, includeDescendants: true },
            ],
          },
        },
      },
    ]);
    expect(calls.filter((c) => c.url === "/api/organisation/options")).toHaveLength(0);
    expect(calls.filter((c) => c.url === "/api/employees/7/org-scopes")).toHaveLength(1);
  });
  it("offers a searchable, security-role/status-filtered employee facility beside the fixed matrix", async () => {
    const { wrapper, calls } = await mountPage();
    expect(wrapper.findAll('[role="tab"]').map((tab) => tab.text())).toEqual([
      "Employee access",
      "Permission matrix",
    ]);
    expect(wrapper.get("[data-test=access-tabs]").attributes("inset")).toBeUndefined();
    expect(wrapper.find('[data-test="access-table"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("Showing 3 of 4 employees");
    expect(wrapper.text()).toContain("1 disabled hidden");
    const search = wrapper.get('input[aria-label="Search by name or namecode"]');
    await search.setValue("nils");
    expect(wrapper.find('[data-test="access-table"] tbody').text()).toContain("Nils");
    expect(wrapper.find('[data-test="access-table"] tbody').text()).not.toContain("Ada");
    await search.setValue("");
    await wrapper.get('select[aria-label="Security role filter"]').setValue("none");
    expect(wrapper.findAll('[data-test="access-table"] tbody tr')).toHaveLength(1);
    expect(wrapper.find('[data-test="access-table"] tbody').text()).toContain(
      "None (no app access)"
    );
    await click(wrapper, "Clear filters");
    await wrapper.get('select[aria-label="Status"]').setValue("disabled");
    expect(wrapper.find('[data-test="access-table"] tbody').text()).toContain("Disabled");
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    await click(wrapper, "Permission matrix");
    expect(wrapper.find('[data-test="role-table"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="access-table"]').exists()).toBe(false);
    await click(wrapper, "Employee access");
    expect(wrapper.find('[data-test="access-table"]').exists()).toBe(true);
  });

  it.each(["user", "manager", "admin", null] as const)(
    "confirms and saves %s access through only the dedicated API, then refreshes the list",
    async (desired) => {
      const { wrapper, calls } = await mountPage();
      const name = desired === null ? "Ada" : "Nils";
      const id = desired === null ? 7 : 8;
      const row = wrapper
        .findAll('[data-test="access-table"] tbody tr')
        .find((candidate) => candidate.text().includes(name))!;
      await click(row, "Edit employee access");
      await wrapper.get('select[aria-label="Base role"]').setValue(desired ?? "none");
      await wrapper.get("form").trigger("submit");
      await flushPromises();
      expect(calls.some((call) => call.method === "PATCH")).toBe(false);
      const confirmation = wrapper.findComponent({ name: "ConfirmDialog" });
      expect(confirmation.exists()).toBe(true);
      expect(confirmation.props("modelValue")).toBe(true);
      expect(confirmation.props("message")).toContain(name);
      expect(confirmation.props("message")).toContain(
        desired === null ? "from User to None (no app access)" : "from None (no app access) to"
      );
      await click(wrapper, "Apply access changes");
      expect(calls.filter((call) => call.method !== "GET")).toEqual([
        {
          url: `/api/employees/${id}/security-role`,
          method: "PATCH",
          body: {
            securityRole: desired,
            ...(desired === null
              ? {
                  disciplineLead: { expected: [], selected: [] },
                }
              : { departmentScopes: { expected: [], selected: [], review } }),
            mobilityCoordinator: { expected: [], selected: [] },
            specialistAssignments: [],
            expected: { securityRole: desired === null ? "user" : null, specialistAssignments: [] },
          },
        },
      ]);
      expect(calls.filter((call) => call.url === "/api/employees")).toHaveLength(2);
      expect(wrapper.find("form").exists()).toBe(false);
      const refreshed = wrapper
        .findAll('[data-test="access-table"] tbody tr')
        .find((candidate) => candidate.text().includes(name))!;
      expect(refreshed.text()).toContain(
        desired === null ? "None (no app access)" : desired[0]!.toUpperCase() + desired.slice(1)
      );
    }
  );

  it("keeps a server 403 in the open confirmation without changing the employee or losing the selection", async () => {
    const { wrapper, calls } = await mountPage("admin", {
      respond: (url, init) =>
        init?.method === "PATCH"
          ? new Response(JSON.stringify({ error: "Security administration required" }), {
              status: 403,
            })
          : undefined,
    });
    const row = wrapper
      .findAll('[data-test="access-table"] tbody tr')
      .find((candidate) => candidate.text().includes("Ada"))!;
    await click(row, "Edit employee access");
    await wrapper.get('select[aria-label="Base role"]').setValue("manager");
    await wrapper.get("form").trigger("submit");
    await click(wrapper, "Apply access changes");
    expect(wrapper.find('[role="alert"]').text()).toContain("Security administration required");
    expect(wrapper.findComponent({ name: "ConfirmDialog" }).props("modelValue")).toBe(true);
    expect(wrapper.get('select[aria-label="Base role"]').element).toHaveProperty(
      "value",
      "manager"
    );
    expect(row.text()).toContain("User");
    expect(calls.filter((call) => call.url === "/api/employees")).toHaveLength(1);
  });

  it("does not save unchanged roles or cancelled confirmations", async () => {
    const { wrapper, calls } = await mountPage();
    const row = wrapper
      .findAll('[data-test="access-table"] tbody tr')
      .find((candidate) => candidate.text().includes("Ada"))!;
    await click(row, "Edit employee access");
    expect(
      wrapper
        .findAll("button")
        .find((button) => button.text() === "Review changes")!
        .attributes("disabled")
    ).toBeDefined();
    await wrapper.get("form").trigger("submit");
    expect(wrapper.findComponent({ name: "ConfirmDialog" }).props("modelValue")).toBe(false);
    await wrapper.get('select[aria-label="Base role"]').setValue("admin");
    await wrapper.get("form").trigger("submit");
    const confirmation = wrapper.findComponent({ name: "ConfirmDialog" });
    await click(confirmation, "Cancel");
    expect(confirmation.props("modelValue")).toBe(false);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("retains the current-employee lock in the relocated controls", async () => {
    const { wrapper, calls } = await mountPage();
    const row = wrapper
      .findAll('[data-test="access-table"] tbody tr')
      .find((candidate) => candidate.text().includes("Current"))!;
    const button = row.get("button");
    expect(button.attributes("disabled")).toBeDefined();
    expect(button.attributes("title")).toContain("your own employee record");
    await button.trigger("click");
    expect(wrapper.find("form").exists()).toBe(false);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("shows load failures and retries without granting a non-admin employee read", async () => {
    let denied = true;
    const { wrapper, calls } = await mountPage("admin", {
      respond: () =>
        denied
          ? new Response(JSON.stringify({ error: "Employee access denied" }), { status: 403 })
          : undefined,
    });
    expect(wrapper.text()).toContain("Employee access denied");
    expect(wrapper.findAll('[data-test="access-table"] tbody tr')).toHaveLength(0);
    denied = false;
    await click(wrapper, "Retry");
    expect(wrapper.findAll('[data-test="access-table"] tbody tr')).toHaveLength(3);
    expect(calls).toHaveLength(2);
  });

  it.each(["user", "recruiter", "manager", null] as const)(
    "never offers access assignment or reads the employee list to %s",
    async (role) => {
      const { wrapper, calls } = await mountPage(role);
      expect(wrapper.find('[data-test="access-table"]').exists()).toBe(false);
      expect(
        wrapper.findAll("button").some((button) => button.text() === "Edit employee access")
      ).toBe(false);
      expect(calls).toEqual([]);
      expect(wrapper.find('[data-test="role-table"]').exists()).toBe(true);
    }
  );
});
