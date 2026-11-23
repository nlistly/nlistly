import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory, type Router } from "vue-router";
import type { Employee, SecurityRole } from "@nlistly/shared";
import Employees from "@/pages/people/Employees.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { autocomplete, response } from "@/pages/capability/__tests__/helpers";

const SLOT_STUB = { template: "<div><slot /></div>" };
const STUBS = {
  "v-card": { template: '<div><slot name="title" /><slot name="append" /><slot /></div>' },
  "v-card-title": SLOT_STUB,
  "v-card-text": SLOT_STUB,
  "v-card-actions": SLOT_STUB,
  "v-row": SLOT_STUB,
  "v-col": SLOT_STUB,
  "v-timeline": SLOT_STUB,
  "v-timeline-item": SLOT_STUB,
  "v-spacer": true,
  "v-icon": true,
  "v-chip": { props: ["variant"], template: '<span class="v-chip-stub"><slot /></span>' },
  "v-form": { template: "<form><slot /></form>" },
  "v-text-field": {
    name: "TextFieldStub",
    props: ["modelValue", "readonly", "clearable"],
    template:
      '<input class="v-text-field-stub" :value="modelValue" :readonly="readonly" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  "v-select": {
    name: "SelectStub",
    props: ["modelValue", "items"],
    template:
      '<select class="v-select-stub" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value === \'\' ? null : items.some(i => i.id === Number($event.target.value)) ? Number($event.target.value) : $event.target.value)">' +
      '<option value="">Not recorded</option>' +
      '<option v-for="item in items" :key="item.value ?? item.id" :value="item.value ?? item.id">{{ item.title ?? item.name ?? item.value ?? item.id }}</option>' +
      "</select>",
  },
  "v-autocomplete": autocomplete,
  "v-switch": { template: '<div class="v-switch-stub" />' },
  "v-tooltip": {
    template: '<div class="v-tooltip-stub"><slot name="activator" :props="{}" /><slot /></div>',
  },
  "v-menu": SLOT_STUB,
  "v-btn": {
    props: ["disabled"],
    template: '<button type="button" :disabled="disabled" v-bind="$attrs"><slot /></button>',
  },
  "v-data-table": {
    name: "DataTableStub",
    props: ["items", "headers"],
    template:
      '<table><tbody><slot name="item" v-for="item in items" :item="item" /></tbody></table>',
  },
  "v-dialog": {
    props: ["modelValue"],
    template: '<div v-if="modelValue" role="dialog"><slot /></div>',
  },
  "v-textarea": {
    props: ["modelValue", "label"],
    template:
      '<textarea :aria-label="label" :value="modelValue" @input="$emit(\'update:modelValue\',$event.target.value)" />',
  },
  "v-select-dialog": SLOT_STUB,
  "v-pagination": true,
  "confirm-dialog": {
    props: ["title", "message", "label", "color", "loading", "error"],
    template: '<button class="confirm-go" @click="$emit(\'confirm\')">go</button>',
  },
  "notice-message": { props: ["type"], template: '<div class="notice-stub"><slot /></div>' },
  "loading-indicator": true,
  "page-header": true,
  "employee-availability-dialog": true,
};

function person(over: Partial<Employee> = {}): Employee {
  return {
    id: 7,
    namecode: "ada.lovelace",
    firstName: "Ada",
    lastName: "Lovelace",
    teamId: 1,
    roleId: 1,
    competencyId: null,
    competencyName: null,
    locationId: null,
    teamName: "Platform",
    roleName: "Engineer",
    locationName: null,
    securityRole: "user",
    disabled: false,
    orgUnitId: 4,
    ...over,
  };
}

async function mountPage(
  role: SecurityRole,
  people: Employee[] = [person(), person({ id: 9, firstName: "Rex", lastName: "Appleton" })],
  query: Record<string, string> = {},
  respond?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined
) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const router: Router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/employees", component: Employees },
      { path: "/", component: { template: "<div/>" } },
    ],
  });
  await router.push({ path: "/employees", query });
  await router.isReady();

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const custom = respond?.(url, init);
      if (custom) return Promise.resolve(custom);
      if (
        url === "/api/organisation/options" ||
        people.some((p) => url === `/api/organisation/options?employeeId=${p.id}`)
      )
        return Promise.resolve(
          response({
            units: [
              { id: 4, name: "SDG", parentId: null },
              { id: 5, name: "Research", parentId: null },
            ],
            employees: [],
          })
        );
      if (url === "/api/capability/catalogue")
        return Promise.resolve(
          response({
            disciplines: [{ id: 1, name: "Software" }],
            competencies: [{ id: 7, name: "Held competency", disciplineId: 1, framework: null }],
            roles: [
              { id: 1, name: "Engineer", title: "Engineer", competencyId: 7 },
              { id: 2, name: "Lead", title: "Lead", competencyId: 7 },
            ],
            scale: null,
          })
        );
      if (url === "/api/capability/assignment-exceptions") return Promise.resolve(response([]));
      if (url === "/api/auth/me")
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            username: "ann",
            displayName: "Ann A",
            role,
            employeeId: 42,
            firstName: "Ann",
            lastName: "A",
            preferredScheme: null,
            preferredMode: null,
          }),
        });
      if (url === "/api/employees")
        return Promise.resolve({ ok: true, status: 200, json: async () => people });
      if (url === "/api/capability/directory")
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () =>
            people
              .filter((p) => !p.disabled)
              .map((p) => ({
                id: p.id,
                firstName: p.firstName,
                lastName: p.lastName,
                team: null,
                role: null,
                awards: p.competencyId
                  ? [
                      {
                        id: 70 + p.id,
                        competencyId: p.competencyId,
                        competencyName: p.competencyName,
                        disciplineId: 1,
                        disciplineName: "Software",
                        primary: true,
                        version: 1,
                      },
                    ]
                  : [],
              })),
        });
      if (url === "/api/employee-options")
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            teams: [
              { id: 1, name: "Platform", orgUnitId: 4 },
              { id: 2, name: "Research team", orgUnitId: 5 },
            ],
            roles: [
              { id: 1, name: "Engineer" },
              { id: 2, name: "Lead" },
            ],
            competencies: [
              { id: 7, name: "Held competency", disciplineId: 1, disciplineName: "Software" },
              { id: 8, name: "Another competency", disciplineId: 2, disciplineName: "Systems" },
            ],
            locations: [{ id: 1, name: "Adelaide" }],
          }),
        });
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    })
  );

  const wrapper = mount(Employees, { global: { plugins: [router], stubs: STUBS } });
  await flushPromises();
  await flushPromises();
  return { wrapper, calls, router };
}

async function openEditFor(
  wrapper: Awaited<ReturnType<typeof mountPage>>["wrapper"],
  firstName: string
) {
  const row = wrapper.findAll("tbody tr").find((tr) => tr.text().includes(firstName));
  if (!row) throw new Error(`no row for ${firstName}`);
  const edit = row.findAll("button").find((b) => b.text() === "Edit");
  if (!edit) throw new Error(`no Edit button for ${firstName}`);
  await edit.trigger("click");
  await flushPromises();
}

beforeEach(() => {
  clearSession();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Employees page - identity and access boundaries", () => {
  it.each(["manager", "admin"] as const)(
    "lets %s set namecode and email when creating an employee",
    async (role) => {
      const { wrapper, calls } = await mountPage(role);
      await wrapper
        .findAll("button")
        .find((b) => b.text() === "Add employee")!
        .trigger("click");
      await flushPromises();
      const department = wrapper
        .findAllComponents({ name: "AutocompleteStub" })
        .find((c) => c.props("label") === "Department *")!;
      department.vm.$emit("update:modelValue", 4);
      await flushPromises();
      for (const label of ["Namecode", "Email"]) {
        expect(wrapper.get(`form input[label="${label}"]`).element).toHaveProperty(
          "readOnly",
          false
        );
        expect(
          wrapper
            .findAllComponents({ name: "TextFieldStub" })
            .find((c) => c.attributes("label") === label)!
            .props("clearable")
        ).toBe(true);
      }
      await wrapper.get('form input[label="First name *"]').setValue("New");
      await wrapper.get('form input[label="Last name *"]').setValue("Employee");
      await wrapper.get('form input[label="Namecode"]').setValue("new.employee");
      await wrapper.get('form input[label="Email"]').setValue("new@example.test");
      await wrapper.get("form").trigger("submit");
      await wrapper.get(".confirm-go").trigger("click");
      await flushPromises();
      expect(
        calls.find((c) => c.method === "POST" && c.url === "/api/employees")?.body
      ).toMatchObject({ namecode: "new.employee", email: "new@example.test" });
    }
  );
  it("lets administrators change or clear existing namecode and email", async () => {
    for (const clear of [false, true]) {
      const { wrapper, calls } = await mountPage("admin", [person({ email: "ada@example.test" })]);
      await openEditFor(wrapper, "Ada");
      for (const label of ["Namecode", "Email"]) {
        expect(wrapper.get(`form input[label="${label}"]`).element).toHaveProperty(
          "readOnly",
          false
        );
        const field = wrapper
          .findAllComponents({ name: "TextFieldStub" })
          .find((c) => c.attributes("label") === label)!;
        expect(field.props("clearable")).toBe(true);
        field.vm.$emit(
          "update:modelValue",
          clear ? null : label === "Namecode" ? "ada.updated" : "updated@example.test"
        );
      }
      await wrapper.get("form").trigger("submit");
      await wrapper.get(".confirm-go").trigger("click");
      await flushPromises();
      expect(calls.find((c) => c.method === "PATCH")?.body).toMatchObject({
        namecode: clear ? null : "ada.updated",
        email: clear ? null : "updated@example.test",
      });
      wrapper.unmount();
    }
  });
  it("preserves manager edit identity values even if read-only field events mutate the draft", async () => {
    const { wrapper, calls } = await mountPage("manager", [person({ email: "ada@example.test" })]);
    await openEditFor(wrapper, "Ada");
    for (const label of ["Namecode", "Email"]) {
      wrapper
        .findAllComponents({ name: "TextFieldStub" })
        .find((c) => c.attributes("label") === label)!
        .vm.$emit("update:modelValue", "changed@example.test");
    }
    await wrapper.get('form input[label="First name *"]').setValue("Ada corrected");
    await wrapper.get("form").trigger("submit");
    await wrapper.get(".confirm-go").trigger("click");
    await flushPromises();
    expect(calls.find((c) => c.method === "PATCH")?.body).toMatchObject({
      firstName: "Ada corrected",
      namecode: "ada.lovelace",
      email: "ada@example.test",
    });
  });
  it("makes existing employee namecode and work email read-only for managers, without locking ordinary fields", async () => {
    const { wrapper } = await mountPage("manager", [person({ email: "ada@example.test" })]);
    await openEditFor(wrapper, "Ada");
    for (const label of ["Namecode", "Email"]) {
      expect(wrapper.get(`form input[label="${label}"]`).element).toHaveProperty("readOnly", true);
      const field = wrapper
        .findAllComponents({ name: "TextFieldStub" })
        .find((c) => c.attributes("label") === label)!;
      expect(field.props("clearable")).toBe(false);
    }
    expect(wrapper.get('form input[label="First name *"]').element).toHaveProperty(
      "readOnly",
      false
    );
    expect(wrapper.get('form input[label="Last name *"]').element).toHaveProperty(
      "readOnly",
      false
    );
  });
  it.each(["cancel", "other employee", "department"])(
    "does not reuse a record-bound team confirmation after %s changes its context",
    async (transition) => {
      const { wrapper, calls } = await mountPage(
        "manager",
        [
          person(),
          person({ id: 8, firstName: "Other", teamId: null, teamName: null, orgUnitId: 5 }),
        ],
        {},
        (url) =>
          url === "/api/employee-options"
            ? response({ teams: [], roles: [], locations: [], competencies: [] })
            : undefined
      );
      await openEditFor(wrapper, "Ada");
      await wrapper.get("form").trigger("submit");
      if (transition === "department") {
        wrapper
          .findAllComponents({ name: "AutocompleteStub" })
          .find((c) => c.props("label") === "Department *")!
          .vm.$emit("update:modelValue", 5);
      } else {
        await wrapper
          .findAll("button")
          .find((b) => b.text() === "Cancel")!
          .trigger("click");
        if (transition === "other employee") await openEditFor(wrapper, "Other");
      }
      await flushPromises();
      await wrapper.get(".confirm-go").trigger("click");
      await flushPromises();
      expect(calls.some((c) => c.method !== "GET")).toBe(false);
    }
  );
  it("labels raw department IDs consistently in cells, read-only filters and search without a global directory lookup", async () => {
    const { wrapper, calls } = await mountPage("manager", [
      person({ orgUnitName: undefined }),
      person({ id: 8, firstName: "Unknown", orgUnitId: 99, orgUnitName: undefined }),
      person({ id: 9, firstName: "Unassigned", orgUnitId: undefined, orgUnitName: undefined }),
    ]);
    expect(wrapper.get("tbody").text()).toContain("SDG");
    expect(wrapper.get("tbody").text()).toContain("Department #99");
    const filter = wrapper
      .findAllComponents({ name: "SelectStub" })
      .find((c) => c.attributes("data-test") === "department-filter")!;
    expect(filter.props("items")).toContainEqual(
      expect.objectContaining({ id: 99, name: "Department #99" })
    );
    await wrapper.get('input[label="Name or Name Code"]').setValue("department #99");
    expect(wrapper.findAll("tbody tr")).toHaveLength(1);
    expect(wrapper.get("tbody").text()).toContain("Unknown");
    await wrapper.get('input[label="Name or Name Code"]').setValue("SDG");
    expect(wrapper.findAll("tbody tr")).toHaveLength(1);
    expect(wrapper.get("tbody").text()).toContain("Ada");
    expect(calls.some((c) => c.url.startsWith("/api/org?") || c.url === "/api/org")).toBe(false);
  });
  it("offers active roleless reporting managers by numeric ID, excludes disabled/self, and sends no app-role grant", async () => {
    const { wrapper, calls } = await mountPage("admin", [
      person(),
      person({ id: 8, firstName: "Roleless", securityRole: null }),
      person({ id: 9, firstName: "Disabled", disabled: true }),
    ]);
    await openEditFor(wrapper, "Ada");
    const manager = wrapper
      .findAllComponents({ name: "AutocompleteStub" })
      .find((c) => c.props("label") === "Line manager")!;
    expect(manager.props("items")).toEqual([{ id: 8, title: "Roleless Lovelace" }]);
    await wrapper.get('select[aria-label="Line manager"]').setValue("0");
    await wrapper.get("form").trigger("submit");
    await wrapper.get(".confirm-go").trigger("click");
    await flushPromises();
    const payload = calls.find((c) => c.method === "PATCH")?.body;
    expect(payload).toMatchObject({ lineManagerId: 8 });
    expect(payload).not.toHaveProperty("securityRole");
    expect(calls.filter((c) => c.method !== "GET")).toHaveLength(1);
  });
  it("preserves a disabled sole report’s record-bound team on an unrelated save without granting it to create", async () => {
    const { wrapper, calls } = await mountPage(
      "manager",
      [person({ disabled: true, lineManagerId: 42 })],
      {},
      (url) =>
        url === "/api/organisation/options"
          ? response({ units: [], employees: [] })
          : url === "/api/employee-options"
            ? response({ teams: [], roles: [], locations: [], competencies: [] })
            : undefined
    );
    await wrapper.get('select[label="Status"]').setValue("all");
    await openEditFor(wrapper, "Ada");
    const team = wrapper
      .findAllComponents({ name: "SelectStub" })
      .find((c) => c.attributes("label") === "Team" && c.element.closest("form"))!;
    expect(team.props("modelValue")).toBe(1);
    expect(team.props("items")).toContainEqual(
      expect.objectContaining({ id: 1, name: "Platform", orgUnitId: 4 })
    );
    await wrapper.get('form input[label="First name *"]').setValue("Ada corrected");
    await wrapper.get("form").trigger("submit");
    await wrapper.get(".confirm-go").trigger("click");
    await flushPromises();
    expect(calls.find((c) => c.method === "PATCH")?.body).toMatchObject({
      firstName: "Ada corrected",
      orgUnitId: 4,
      teamId: 1,
    });
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Add employee")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.get('form select[label="Team"]').text()).not.toContain("Platform");
    expect(wrapper.get('select[aria-label="Department *"]').text()).not.toContain("SDG");
  });
  it("clears a retained missing team only on a deliberate department change and never offers it for a different record", async () => {
    const { wrapper, calls } = await mountPage(
      "manager",
      [person(), person({ id: 8, firstName: "Other", teamId: null, teamName: null, orgUnitId: 5 })],
      {},
      (url) =>
        url === "/api/employee-options"
          ? response({ teams: [], roles: [], locations: [], competencies: [] })
          : undefined
    );
    await openEditFor(wrapper, "Ada");
    expect(wrapper.get('form select[label="Team"]').text()).toContain("Platform");
    wrapper
      .findAllComponents({ name: "AutocompleteStub" })
      .find((c) => c.props("label") === "Department *")!
      .vm.$emit("update:modelValue", 5);
    await flushPromises();
    expect(wrapper.get('form select[label="Team"]').text()).not.toContain("Platform");
    await wrapper.get("form").trigger("submit");
    await wrapper.get(".confirm-go").trigger("click");
    await flushPromises();
    expect(calls.find((c) => c.method === "PATCH")?.body).toMatchObject({
      orgUnitId: 5,
      teamId: null,
    });
    await openEditFor(wrapper, "Other");
    expect(wrapper.get('form select[label="Team"]').text()).not.toContain("Platform");
  });
  it("retains a reporting-only manager’s current scoped department without making it a create choice", async () => {
    const { wrapper, calls } = await mountPage("manager", [person()], {}, (url) =>
      url === "/api/organisation/options"
        ? response({ units: [], employees: [] })
        : url === "/api/organisation/options?employeeId=7"
          ? response({ units: [{ id: 4, name: "SDG", parentId: null }], employees: [] })
          : undefined
    );
    await openEditFor(wrapper, "Ada");
    expect(calls.some((c) => c.url === "/api/organisation/options?employeeId=7")).toBe(true);
    expect(wrapper.get('select[aria-label="Department *"]').text()).toContain("SDG");
    await wrapper.get("form").trigger("submit");
    await wrapper.get(".confirm-go").trigger("click");
    await flushPromises();
    expect(calls.find((c) => c.method === "PATCH")?.body).toMatchObject({
      orgUnitId: 4,
      teamId: 1,
    });
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Add employee")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.get('select[aria-label="Department *"]').text()).not.toContain("SDG");
    expect(
      wrapper
        .findAllComponents({ name: "AutocompleteStub" })
        .find((c) => c.props("label") === "Department *")!
        .props("modelValue")
    ).toBeNull();
  });
  it("fails closed with an in-dialog error when employee context is unavailable, without reusing generic options", async () => {
    const { wrapper, calls } = await mountPage("manager", [person()], {}, (url) =>
      url === "/api/organisation/options?employeeId=7"
        ? response({ error: "Employee scope revoked" }, 403)
        : undefined
    );
    await openEditFor(wrapper, "Ada");
    expect(wrapper.get("form").text()).not.toContain("Research");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Employee scope revoked");
    await wrapper.get("form").trigger("submit");
    await wrapper.get(".confirm-go").trigger("click");
    await flushPromises();
    expect(calls.some((c) => c.method !== "GET")).toBe(false);
    expect(wrapper.get('[role="dialog"]').text()).toContain("Employee scope revoked");
  });
  it("ignores stale employee context success and failure after changing edit targets", async () => {
    const pending: Array<(value: Response) => void> = [];
    const { wrapper, calls } = await mountPage(
      "manager",
      [
        person(),
        person({
          id: 8,
          firstName: "Researcher",
          orgUnitId: 5,
          orgUnitName: "Research",
          teamId: 2,
        }),
      ],
      {},
      (url) =>
        url.startsWith("/api/organisation/options?")
          ? new Promise<Response>((resolve) => pending.push(resolve))
          : undefined
    );
    await openEditFor(wrapper, "Ada");
    await openEditFor(wrapper, "Researcher");
    pending[1]!(response({ units: [{ id: 5, name: "Research", parentId: null }], employees: [] }));
    await flushPromises();
    pending[0]!(response({ units: [{ id: 4, name: "SDG", parentId: null }], employees: [] }));
    await flushPromises();
    expect(wrapper.get('select[aria-label="Department *"]').text()).not.toContain("SDG");
    await wrapper.get("form").trigger("submit");
    await wrapper.get(".confirm-go").trigger("click");
    await flushPromises();
    expect(calls.find((c) => c.method === "PATCH")?.body).toMatchObject({ orgUnitId: 5 });
    await openEditFor(wrapper, "Ada");
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Cancel")!
      .trigger("click");
    pending[2]!(response({ error: "Old employee context" }, 403));
    await flushPromises();
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Add employee")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.get('[role="dialog"]').text()).not.toContain("Old employee context");
  });
  it("does not infer a new employee department and filters read-only department labels by numeric ID", async () => {
    const { wrapper, calls } = await mountPage("admin", [
      person(),
      person({ id: 8, firstName: "Researcher", orgUnitId: 5, orgUnitName: "Research" }),
    ]);
    const filter = wrapper
      .findAllComponents({ name: "SelectStub" })
      .find((c) => c.attributes("data-test") === "department-filter");
    expect(filter).toBeDefined();
    filter!.vm.$emit("update:modelValue", [5]);
    await flushPromises();
    expect(wrapper.get("tbody").text()).toContain("Researcher");
    expect(wrapper.get("tbody").text()).not.toContain("Ada");
    expect(wrapper.get("tbody").text()).toContain("Research");
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Add employee")!
      .trigger("click");
    await wrapper.get('form input[label="First name *"]').setValue("New");
    await wrapper.get('form input[label="Last name *"]').setValue("Employee");
    await wrapper.get("form").trigger("submit");
    await wrapper.get(".confirm-go").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Choose a department.");
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });
  it("requires an explicit department and offers only teams in that department, clearing an incompatible team", async () => {
    const { wrapper, calls } = await mountPage("manager");
    await openEditFor(wrapper, "Ada");
    expect(wrapper.get('form select[label="Team"]').text()).toContain("Platform");
    expect(wrapper.get('form select[label="Team"]').text()).not.toContain("Research team");
    const department = wrapper
      .findAllComponents({ name: "AutocompleteStub" })
      .find((c) => c.props("label") === "Department *")!;
    expect(department).toBeDefined();
    department.vm.$emit("update:modelValue", 5);
    await flushPromises();
    expect(wrapper.get('form select[label="Team"]').text()).not.toContain("Platform");
    expect(wrapper.get('form select[label="Team"]').text()).toContain("Research team");
    await wrapper.get("form").trigger("submit");
    await wrapper.get(".confirm-go").trigger("click");
    await flushPromises();
    const payload = calls.find((c) => c.method === "PATCH" && c.url === "/api/employees/7")?.body;
    expect(payload).toMatchObject({ orgUnitId: 5, teamId: null });
    expect(payload).not.toHaveProperty("orgUnitName");
  });
  it("allows managers to edit only roleless/user employees and never delete or set security roles", async () => {
    const { wrapper } = await mountPage("manager", [
      person({ securityRole: null }),
      person({ id: 8, firstName: "Privileged", securityRole: "recruiter" }),
    ]);
    const protectedRow = wrapper
      .findAll("tbody tr")
      .find((row) => row.text().includes("Privileged"))!;
    expect(
      protectedRow
        .findAll("button")
        .find((button) => button.text() === "Edit")!
        .attributes("disabled")
    ).toBeDefined();
    await openEditFor(wrapper, "Ada");
    expect(wrapper.find('[data-test="security-role"]').exists()).toBe(false);
    expect(wrapper.findAll("form button").some((button) => button.text() === "Delete")).toBe(false);
  });
  it("does not allow self-editing using the authenticated employee identity", async () => {
    const { wrapper } = await mountPage("admin", [person({ id: 42 })]);
    const edit = wrapper.findAll("tbody button").find((button) => button.text() === "Edit")!;
    expect(edit.attributes("disabled")).toBeDefined();
  });
  it("refuses recruiter mounts before requesting employee records", async () => {
    const { calls, router } = await mountPage("recruiter");
    expect(
      calls.some((call) => call.url === "/api/employees" || call.url === "/api/employee-options")
    ).toBe(false);
    expect(router.currentRoute.value.path).toBe("/");
  });
  it("focuses an explicitly linked disabled employee by ID without opening an edit form", async () => {
    const { wrapper } = await mountPage(
      "manager",
      [person(), person({ id: 8, firstName: "Disabled", disabled: true, securityRole: "admin" })],
      { employeeId: "8" }
    );
    expect(wrapper.findAll("tbody tr")).toHaveLength(1);
    expect(wrapper.find("tbody").text()).toContain("Disabled");
    expect(wrapper.find("form").exists()).toBe(false);
  });
  it.each(["7invalid", "0", "9007199254740992", "999"])(
    "does not coerce an unsafe or unknown employee query %s",
    async (employeeId) => {
      const { wrapper } = await mountPage(
        "manager",
        [person(), person({ id: 8, firstName: "Other" })],
        { employeeId }
      );
      expect(wrapper.findAll("tbody tr")).toHaveLength(2);
      expect(wrapper.find("form").exists()).toBe(false);
    }
  );
  it("updates the focused identity when a bookmark query changes on the same page", async () => {
    const { wrapper, router } = await mountPage(
      "manager",
      [person(), person({ id: 8, firstName: "Other" })],
      { employeeId: "7" }
    );
    await router.push("/employees?employeeId=8");
    await flushPromises();
    expect(wrapper.findAll("tbody tr")).toHaveLength(1);
    expect(wrapper.find("tbody").text()).toContain("Other");
  });
});

describe("Employees page - held competency", () => {
  it.each(["manager", "admin"] as const)(
    "allows %s to save an existing employee role without recognition or an exception",
    async (role) => {
      const { wrapper, calls } = await mountPage(role, [person()]);
      await openEditFor(wrapper, "Ada");
      await wrapper.get('form select[label="Role"]').setValue("2");
      await wrapper.get("form").trigger("submit");
      expect(calls.some((c) => c.method === "PATCH")).toBe(false);
      await wrapper.get(".confirm-go").trigger("click");
      await flushPromises();
      const saved = calls.find((c) => c.url === "/api/employees/7" && c.method === "PATCH")?.body;
      expect(saved).toMatchObject({ roleId: 2 });
      for (const field of ["assignmentExceptionId", "competencyId", "securityRole"])
        expect(saved).not.toHaveProperty(field);
      expect(calls.some((c) => c.url.includes("assignment-exceptions"))).toBe(false);
      expect(wrapper.text()).not.toContain("approval is required");
    }
  );
  it.each(["manager", "admin"] as const)(
    "allows %s role edits with wrong awards, revoked awards or unavailable capability facts",
    async (role) => {
      for (const condition of ["wrong", "revoked", "unavailable"]) {
        const { wrapper, calls } = await mountPage(
          role,
          [person({ competencyId: condition === "wrong" ? 8 : null })],
          {},
          (url) => {
            if (url.startsWith("/api/capability/"))
              return condition === "unavailable"
                ? response({ error: "Capability unavailable" }, 503)
                : url.endsWith("/directory")
                  ? response([
                      { id: 7, awards: condition === "wrong" ? [{ competencyId: 8 }] : [] },
                    ])
                  : undefined;
            return undefined;
          }
        );
        await openEditFor(wrapper, "Ada");
        await wrapper.get('form select[label="Role"]').setValue("2");
        await wrapper.get("form").trigger("submit");
        await wrapper.get(".confirm-go").trigger("click");
        await flushPromises();
        const saved = calls.find((c) => c.method === "PATCH")?.body;
        expect(saved).toMatchObject({ roleId: 2 });
        for (const field of ["competencyId", "assignmentExceptionId", "securityRole"])
          expect(saved).not.toHaveProperty(field);
        expect(calls.some((c) => c.url.startsWith("/api/capability/"))).toBe(false);
        wrapper.unmount();
      }
    }
  );
  it("preserves an unqualified role draft after a failed save and allows an explicit retry", async () => {
    let fail = true;
    const { wrapper, calls } = await mountPage("manager", [person()], {}, (url, init) =>
      url === "/api/employees/7" && init?.method === "PATCH" && fail
        ? response({ error: "Save failed" }, 409)
        : undefined
    );
    await openEditFor(wrapper, "Ada");
    await wrapper.get('form input[label="First name *"]').setValue("Edited Ada");
    await wrapper.get('form select[label="Role"]').setValue("2");
    await wrapper.get("form").trigger("submit");
    await wrapper.get(".confirm-go").trigger("click");
    await flushPromises();
    expect(wrapper.get('form input[label="First name *"]').element).toHaveProperty(
      "value",
      "Edited Ada"
    );
    expect(wrapper.get('form select[label="Role"]').element).toHaveProperty("value", "2");
    expect(wrapper.text()).toContain("Save failed");
    fail = false;
    await wrapper.get("form").trigger("submit");
    await wrapper.get(".confirm-go").trigger("click");
    await flushPromises();
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(2);
    expect(calls.filter((c) => c.method === "PATCH")[1]?.body).toMatchObject({
      firstName: "Edited Ada",
      roleId: 2,
    });
    wrapper.unmount();
  });
  it("uses an exact nonprimary active award without an extraneous exception", async () => {
    const { wrapper, calls } = await mountPage("manager", [person()], {}, (url) =>
      url === "/api/capability/directory"
        ? response([
            {
              id: 7,
              firstName: "Ada",
              lastName: "Lovelace",
              team: null,
              role: null,
              awards: [
                {
                  id: 90,
                  competencyId: 7,
                  competencyName: "Held",
                  disciplineId: 1,
                  disciplineName: "Software",
                  primary: false,
                  version: 2,
                },
              ],
            },
          ])
        : undefined
    );
    await openEditFor(wrapper, "Ada");
    await wrapper.find('form select[label="Role"]').setValue("2");
    await wrapper.find("form").trigger("submit");
    await wrapper.find(".confirm-go").trigger("click");
    await flushPromises();
    const saved = calls.find((c) => c.url === "/api/employees/7" && c.method === "PATCH")?.body;
    expect(saved).toMatchObject({ roleId: 2 });
    expect(saved).not.toHaveProperty("assignmentExceptionId");
  });
  it("edits line manager without displaying qualification details", async () => {
    const { wrapper, calls } = await mountPage("manager", [
      person({ lineManagerId: 9, competencyId: 7, competencyName: "Held competency" }),
      person({ id: 9, firstName: "Rex" }),
      person({ id: 10, firstName: "NoAccess", securityRole: null }),
      person({ id: 11, firstName: "Disabled", disabled: true }),
    ]);
    await openEditFor(wrapper, "Ada");
    const picker = wrapper.find('select[aria-label="Line manager"]');
    expect(picker.exists()).toBe(true);
    expect(picker.text()).toContain("Rex");
    expect(picker.text()).not.toContain("Ada");
    expect(picker.text()).toContain("NoAccess");
    expect(picker.text()).not.toContain("Disabled");
    const managerPicker = wrapper
      .findAllComponents({ name: "AutocompleteStub" })
      .find((c) => c.props("label") === "Line manager")!;
    expect(managerPicker.props()).toMatchObject({
      itemTitle: "title",
      itemValue: "id",
      filterKeys: ["title"],
      clearable: true,
    });
    expect(wrapper.find('[to="/capability/frameworks/7"]').exists()).toBe(false);
    managerPicker.vm.$emit("update:modelValue", null);
    await wrapper.find("form").trigger("submit");
    await wrapper.find(".confirm-go").trigger("click");
    await flushPromises();
    expect(
      calls.find((c) => c.method === "PATCH" && c.url === "/api/employees/7")?.body
    ).toMatchObject({ lineManagerId: null });
  });
  it("persists the numeric employee ID selected by the searchable reporting-line picker", async () => {
    const { wrapper, calls } = await mountPage("manager");
    await openEditFor(wrapper, "Ada");
    await wrapper.find('select[aria-label="Line manager"]').setValue("0");
    await wrapper.find("form").trigger("submit");
    await wrapper.find(".confirm-go").trigger("click");
    await flushPromises();
    expect(
      calls.find((c) => c.method === "PATCH" && c.url === "/api/employees/7")?.body
    ).toMatchObject({ lineManagerId: 9 });
    wrapper.unmount();
  });
  it("omits an unchanged reporting line on ordinary employee edits", async () => {
    const { wrapper, calls } = await mountPage("manager", [
      person({ lineManagerId: 9 }),
      person({ id: 9, firstName: "Rex" }),
    ]);
    await openEditFor(wrapper, "Ada");
    await wrapper.find("form").trigger("submit");
    await wrapper.find(".confirm-go").trigger("click");
    await flushPromises();
    expect(
      calls.find((c) => c.method === "PATCH" && c.url === "/api/employees/7")?.body
    ).not.toHaveProperty("lineManagerId");
  });
  it.each([
    { securityRole: "manager", roleId: null },
    { securityRole: "manager", roleId: 2 },
    { securityRole: "admin", roleId: null },
    { securityRole: "admin", roleId: 2 },
  ] as const)(
    "lets $securityRole create an employee with optional job role $roleId",
    async ({ securityRole, roleId }) => {
      const { wrapper, calls } = await mountPage(securityRole);
      await wrapper
        .findAll("button")
        .find((b) => b.text() === "Add employee")!
        .trigger("click");
      await flushPromises();
      const rolePicker = wrapper.get('form select[label="Role"]');
      expect(rolePicker.element).toHaveProperty("value", "");
      expect(rolePicker.text()).toContain("Lead");
      if (roleId !== null) await rolePicker.setValue(String(roleId));
      wrapper
        .findAllComponents({ name: "AutocompleteStub" })
        .find((c) => c.props("label") === "Department *")!
        .vm.$emit("update:modelValue", 4);
      await flushPromises();
      await wrapper.get('form input[label="First name *"]').setValue("New");
      await wrapper.get('form input[label="Last name *"]').setValue("Employee");
      await wrapper.get("form").trigger("submit");
      expect(calls.some((c) => c.method === "POST")).toBe(false);
      await wrapper.get(".confirm-go").trigger("click");
      await flushPromises();
      const body = calls.find((c) => c.url === "/api/employees" && c.method === "POST")?.body;
      expect(body).toMatchObject({ firstName: "New", lastName: "Employee", roleId });
      expect(body).not.toHaveProperty("securityRole");
      expect(body).not.toHaveProperty("competencyId");
      expect(body).not.toHaveProperty("assignmentExceptionId");
      wrapper.unmount();
    }
  );
  it("loads employees from their dedicated endpoint without an applicant Type column", async () => {
    const { wrapper, calls } = await mountPage("manager");
    expect(calls.some((call) => call.url === "/api/employees")).toBe(true);
    expect(wrapper.find('select[label="Type"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Applicant");
  });
  it("does not send an award-managed primary with employee edits", async () => {
    const { wrapper, calls } = await mountPage("manager", [
      person({ competencyId: 7, competencyName: "Held competency" }),
    ]);
    await openEditFor(wrapper, "Ada");
    expect(wrapper.find('[data-test="employee-competency"]').exists()).toBe(false);
    await wrapper.get('form select[label="Role"]').setValue("2");
    await wrapper.find("form").trigger("submit");
    await wrapper.find(".confirm-go").trigger("click");
    await flushPromises();
    const body = calls.find((c) => c.method === "PATCH" && c.url === "/api/employees/7")?.body;
    expect(body).toMatchObject({ roleId: 2 });
    expect(body).not.toHaveProperty("competencyId");
  });
  it("does not offer an administrator a primary picker", async () => {
    const { wrapper, calls } = await mountPage("admin", [
      person({ competencyId: 7, competencyName: "Held competency" }),
    ]);
    await openEditFor(wrapper, "Ada");
    expect(wrapper.find('[data-test="employee-competency"]').exists()).toBe(false);
    await wrapper.find("form").trigger("submit");
    await wrapper.find(".confirm-go").trigger("click");
    await flushPromises();
    expect(
      calls.find((c) => c.method === "PATCH" && c.url === "/api/employees/7")?.body
    ).not.toHaveProperty("competencyId");
  });
  it("filters by the person-held competency and clears the filter", async () => {
    const { wrapper } = await mountPage("manager", [
      person({ competencyId: 7, competencyName: "Held competency" }),
      person({ id: 8, firstName: "Grace", competencyId: 8, competencyName: "Another competency" }),
    ]);
    wrapper
      .findAllComponents({ name: "SelectStub" })
      .find((c) => c.attributes("data-test") === "competency-filter")!
      .vm.$emit("update:modelValue", [7]);
    await flushPromises();
    expect(wrapper.find("tbody").text()).toContain("Ada");
    expect(wrapper.find("tbody").text()).not.toContain("Grace");
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Clear filters")!
      .trigger("click");
    expect(wrapper.find("tbody").text()).toContain("Grace");
  });
});

describe("Employees page - access stays on Roles & permissions", () => {
  it("lists employees without a security-role filter or column", async () => {
    const { wrapper, calls } = await mountPage("admin", [
      person(),
      person({ id: 8, firstName: "NoAccess", securityRole: null }),
    ]);
    expect(wrapper.find('[data-test="security-role-filter"]').exists()).toBe(false);
    expect(wrapper.find('select[label="Security role"]').exists()).toBe(false);
    const headers = wrapper.getComponent({ name: "DataTableStub" }).props("headers");
    expect(headers).not.toContainEqual(expect.objectContaining({ key: "securityRole" }));
    expect(wrapper.find("tbody").text()).toContain("NoAccess");
    expect(wrapper.find("tbody").text()).toContain("Ada");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Clear filters")!
      .trigger("click");
    expect(wrapper.findAll("tbody tr")).toHaveLength(2);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });
  it("keeps table cells aligned without access-role chips or a row editor", async () => {
    const { wrapper } = await mountPage("admin");
    const headers = wrapper.getComponent({ name: "DataTableStub" }).props("headers");
    for (const row of wrapper.findAll("tbody tr"))
      expect(row.findAll("td")).toHaveLength(headers.length);
    expect(wrapper.find("tbody .v-chip-stub").exists()).toBe(false);
    expect(wrapper.find("tbody .v-select-stub").exists()).toBe(false);
  });

  it.each(["create", "edit"])(
    "omits the supporting text and qualifications below Department in the %s form",
    async (mode) => {
      const { wrapper } = await mountPage("admin", [
        person({ competencyId: 7, competencyName: "Held competency" }),
      ]);
      if (mode === "edit") await openEditFor(wrapper, "Ada");
      else {
        await wrapper
          .findAll("button")
          .find((button) => button.text() === "Add employee")!
          .trigger("click");
        await flushPromises();
      }
      const dialog = wrapper.get('[role="dialog"]');
      expect(dialog.find('select[aria-label="Department *"]').exists()).toBe(true);
      for (const text of [
        "Team choices are limited",
        "Reporting lines route",
        "Primary competency is managed",
        "Recognised qualifications",
        "No active recognised qualifications",
        "Published expectations",
        "Retry qualification facts",
      ]) {
        expect(dialog.text()).not.toContain(text);
      }
      expect(dialog.find(".v-switch-stub").exists()).toBe(mode === "edit");
    }
  );

  it.each(["admin", "manager"] as const)(
    "never offers a security-role editor in a %s's employee form",
    async (role) => {
      const { wrapper, calls } = await mountPage(role);
      await openEditFor(wrapper, "Ada");
      expect(wrapper.find('[data-test="security-role"]').exists()).toBe(false);
      expect(wrapper.find('form select[label="Security role"]').exists()).toBe(false);
      await wrapper.find("form").trigger("submit");
      await wrapper.find(".confirm-go").trigger("click");
      await flushPromises();
      expect(calls.filter((call) => call.method === "PATCH")).toEqual([
        expect.objectContaining({ url: "/api/employees/7" }),
      ]);
      const body = calls.find((call) => call.method === "PATCH")?.body;
      expect(body).not.toHaveProperty("securityRole");
    }
  );

  it("creates employees without granting access, including for administrators", async () => {
    const { wrapper, calls } = await mountPage("admin");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Add employee")!
      .trigger("click");
    expect(wrapper.find('[data-test="security-role"]').exists()).toBe(false);
    await wrapper.get('form input[label="First name *"]').setValue("New");
    await wrapper.get('form input[label="Last name *"]').setValue("Employee");
    wrapper
      .findAllComponents({ name: "AutocompleteStub" })
      .find((c) => c.props("label") === "Department *")!
      .vm.$emit("update:modelValue", 4);
    await flushPromises();
    await wrapper.get("form").trigger("submit");
    await wrapper.get(".confirm-go").trigger("click");
    await flushPromises();
    const create = calls.find((call) => call.method === "POST" && call.url === "/api/employees");
    expect(create?.body).toMatchObject({ firstName: "New", lastName: "Employee", roleId: null });
    expect(create?.body).not.toHaveProperty("securityRole");
    expect(calls.some((call) => call.url.includes("security-role"))).toBe(false);
  });

  it("keeps work-email editing in employee management without changing access", async () => {
    const { wrapper, calls } = await mountPage("admin", [person({ email: "ada@example.test" })]);
    await openEditFor(wrapper, "Ada");
    await wrapper.get('form input[label="Email"]').setValue("updated@example.test");
    await wrapper.get("form").trigger("submit");
    await wrapper.get(".confirm-go").trigger("click");
    await flushPromises();
    expect(calls.find((call) => call.url === "/api/employees/7")?.body).toMatchObject({
      email: "updated@example.test",
    });
    expect(
      calls.some(
        (call) => call.url.includes("security-role") || call.url.includes("/api/me/work-email")
      )
    ).toBe(false);
  });

  it("keeps employees with no app access editable without an access column", async () => {
    const { wrapper } = await mountPage("admin", [person({ securityRole: null })]);
    const row = wrapper.get("tbody tr");
    expect(row.text()).toContain("Ada");
    expect(
      row
        .findAll("button")
        .find((button) => button.text() === "Edit")!
        .attributes("disabled")
    ).toBeUndefined();
  });
});
