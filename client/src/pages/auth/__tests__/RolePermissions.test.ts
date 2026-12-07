import { flushPromises, mount, type DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h, type SetupContext } from "vue";
import type { Employee, SecurityRole } from "@nlistly/shared";
import { roleOrder, rolePermissions } from "@nlistly/shared";
import RolePermissions from "@/pages/auth/RolePermissions.vue";
import { adoptSession, clearSession } from "@/composables/platform/useCurrentUser";

const slot = { template: "<div><slot /></div>" };
const stubs = {
  "v-autocomplete": {
    props: ["modelValue", "items", "label"],
    template:
      '<select :aria-label="label" :value="modelValue" @change="$emit(\'update:modelValue\',Number($event.target.value))"><option value="">Choose</option><option v-for="item in items" :value="item.id">{{item.title}}</option></select>',
  },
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
  "v-table": { template: "<table><slot /></table>" },
  "v-chip": slot,
  "v-icon": { template: "<span><slot /></span>" },
  "v-btn": {
    props: ["disabled", "loading"],
    template: '<button :disabled="disabled || loading"><slot/></button>',
  },
  "v-spacer": true,
  "v-text-field": {
    props: ["modelValue", "label"],
    template:
      '<input :aria-label="label" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"/>',
  },
  "v-select": {
    name: "SelectStub",
    props: ["modelValue", "items", "label", "disabled"],
    template:
      '<select :aria-label="label" :value="modelValue === null ? \'none\' : modelValue" :disabled="disabled" @change="$emit(\'update:modelValue\', $event.target.value === \'none\' && items.some(i => i.value === null) ? null : $event.target.value)"><option v-for="item in items" :key="item.value ?? \'none\'" :value="item.value ?? \'none\'">{{item.title}}</option></select>',
  },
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

async function mountPage(
  role: SecurityRole | null = "admin",
  options: { respond?: (url: string, init?: RequestInit) => Response | undefined } = {}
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
  const records = employees.map((person) => ({ ...person }));
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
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
      if (url === "/api/employees") return new Response(JSON.stringify(records), { status: 200 });
      if (url === "/api/organisation/options")
        return new Response(
          JSON.stringify({
            units: [
              { id: 4, name: "SDG", parentId: null },
              { id: 5, name: "Research", parentId: 4 },
            ],
            employees: [],
          })
        );
      if (url.endsWith("/org-scopes")) {
        if (init?.method === "PUT") grants = JSON.parse(String(init.body)).grants;
        return new Response(
          JSON.stringify({ employeeId: 7, grants: grants.map((g) => ({ employeeId: 7, ...g })) })
        );
      }
      const target = records.find((person) => url === `/api/employees/${person.id}/security-role`);
      if (target && init?.method === "PATCH") {
        target.securityRole = (
          JSON.parse(String(init.body)) as { securityRole: SecurityRole | null }
        ).securityRole;
        return new Response(JSON.stringify(target), { status: 200 });
      }
      throw new Error(`Unexpected request: ${url}`);
    })
  );
  const wrapper = mount(RolePermissions, { global: { stubs } });
  await flushPromises();
  return { wrapper, calls };
}

async function click(wrapper: VueWrapper | DOMWrapper<Element>, label: string) {
  const button = wrapper.findAll("button").find((candidate) => candidate.text() === label);
  expect(button, `button ${label}`).toBeDefined();
  await button!.trigger("click");
  await flushPromises();
}

beforeEach(clearSession);
afterEach(() => {
  vi.unstubAllGlobals();
  clearSession();
});

describe("Role permissions capability integration", () => {
  it("shows every canonical permission, including the specialist induction and graduate grants", async () => {
    const { wrapper } = await mountPage("manager");
    expect(wrapper.get('[data-test="role-table"] thead').text()).toContain("Graduate coordinator");
    const rows = wrapper.findAll('[data-test="role-table"] tbody tr');
    expect(wrapper.get('[data-test="role-table"] thead').text()).toContain("Induction coordinator");
    expect(
      rows
        .find((row) => row.text().includes("Manage inductions within scope"))!
        .findAll('[data-test="perm-check"]')
    ).toHaveLength(3);
    const graduate = rows.find((row) =>
      row.text().includes("Manage graduates across the organisation")
    )!;
    expect(graduate.findAll('[data-test="perm-check"]')).toHaveLength(2);
    for (const role of ["graduate", "admin"] as const)
      expect(
        graduate
          .findAll("td")
          [roleOrder.indexOf(role) + 1]?.find('[data-test="perm-check"]')
          .exists()
      ).toBe(true);
    const canonical = new Set(roleOrder.flatMap((role) => rolePermissions[role]));
    expect(rows).toHaveLength(canonical.size);
    for (const [index, role] of roleOrder.entries()) {
      expect(
        rows.filter((row) =>
          row.findAll("td")[index + 1]?.find('[data-test="perm-check"]').exists()
        )
      ).toHaveLength(rolePermissions[role].length);
    }
    const row = rows.find((candidate) =>
      candidate.text().includes("Access the capability workspace")
    );
    expect(
      rows
        .find((candidate) =>
          candidate.text().includes("View the company-wide basic Org directory")
        )!
        .findAll('[data-test="perm-check"]')
    ).toHaveLength(roleOrder.length);
    expect(row!.findAll('[data-test="perm-check"]')).toHaveLength(roleOrder.length);
    expect(wrapper.text()).toContain("assignment or appointment");
    expect(wrapper.text()).toContain("Capability adds no LDAP security groups");
    expect(wrapper.text()).toContain("Discipline lead");
    expect(wrapper.text()).toContain("active direct report");
    expect(wrapper.text()).toContain("Mobility coordinator");
    expect(wrapper.text()).toContain("active employee record");
  });
});

describe("Roles & permissions employee access management", () => {
  it("reminds the administrator to review scopes only after recruiter access is granted without adding scopes automatically", async () => {
    const { wrapper, calls } = await mountPage();
    const row = wrapper
      .findAll('[data-test="access-table"] tbody tr')
      .find((r) => r.text().includes("Ada"))!;
    await click(row, "Change security role");
    await wrapper.get('select[aria-label="Security role"]').setValue("recruiter");
    expect(wrapper.find('[data-test="recruiter-scope-reminder"]').exists()).toBe(false);
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.find('[data-test="recruiter-scope-reminder"]').exists()).toBe(false);
    await click(wrapper, "Apply security role");
    const reminder = wrapper.find('[data-test="recruiter-scope-reminder"]');
    expect(reminder.exists()).toBe(true);
    expect(reminder.text()).toContain("Ada Lovelace");
    expect(reminder.text()).toContain("Consider granting department scopes");
    expect(calls.filter((call) => call.method !== "GET")).toEqual([
      {
        url: "/api/employees/7/security-role",
        method: "PATCH",
        body: { securityRole: "recruiter" },
      },
    ]);
    expect(calls.some((call) => call.url.endsWith("/org-scopes"))).toBe(false);
    await click(reminder, "Review department scopes");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Department scopes · Ada Lovelace");
    expect(
      calls.some((call) => call.url === "/api/employees/7/org-scopes" && call.method === "GET")
    ).toBe(true);
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
    await wrapper.get('select[aria-label="Department scope"]').setValue("5");
    await click(wrapper, "Add scope");
    await click(wrapper, "Review scope changes");
    await click(wrapper, "Apply department scopes");
    expect(calls.filter((call) => call.method === "PUT")).toEqual([
      {
        url: "/api/employees/7/org-scopes",
        method: "PUT",
        body: { grants: [{ orgUnitId: 5, includeDescendants: false }] },
      },
    ]);
    expect(wrapper.find('[data-test="recruiter-scope-reminder"]').exists()).toBe(false);
  });

  it("keeps scope guidance collapsed by default and resets it when the dialog is reopened", async () => {
    const { wrapper, calls } = await mountPage();
    const row = wrapper
      .findAll('[data-test="access-table"] tbody tr')
      .find((r) => r.text().includes("Ada"))!;
    await click(row, "Department scopes");
    const help = wrapper.get('details[data-test="department-scope-help"]');
    expect((help.element as HTMLDetailsElement).open).toBe(false);
    expect(help.get("summary").text()).toContain("What does department scope allow?");
    expect(help.text()).toContain("viewing and editing");
    expect(help.text()).toContain("Recruiter");
    expect(help.text()).toContain("Manager");
    expect(help.text()).toContain("private Capability reviews");
    (help.element as HTMLDetailsElement).open = true;
    await click(wrapper, "Cancel");
    await click(row, "Department scopes");
    expect(
      (wrapper.get('details[data-test="department-scope-help"]').element as HTMLDetailsElement).open
    ).toBe(false);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("revokes every explicit scope only after confirmation and retains a denied save for correction", async () => {
    let denied = true;
    const { wrapper, calls } = await mountPage("admin", {
      respond: (url, init) =>
        url === "/api/employees/7/org-scopes" && init?.method !== "PUT" && denied
          ? new Response(
              JSON.stringify({
                employeeId: 7,
                grants: [{ employeeId: 7, orgUnitId: 4, includeDescendants: false }],
              })
            )
          : url.endsWith("/org-scopes") && init?.method === "PUT" && denied
            ? new Response(JSON.stringify({ error: "Scope authority changed" }), { status: 409 })
            : undefined,
    });
    const row = wrapper
      .findAll('[data-test="access-table"] tbody tr')
      .find((r) => r.text().includes("Ada"))!;
    await click(row, "Department scopes");
    await click(wrapper, "Remove");
    await click(wrapper, "Review scope changes");
    const confirm = wrapper
      .findAllComponents({ name: "ConfirmDialog" })
      .find((c) => c.props("confirmLabel") === "Apply department scopes")!;
    expect(confirm.props("message")).toContain("no explicit department grants");
    await click(wrapper, "Apply department scopes");
    expect(confirm.props("modelValue")).toBe(true);
    expect(confirm.props("error")).toBe("Scope authority changed");
    expect(wrapper.text()).toContain("No explicit department grants");
    denied = false;
    await click(wrapper, "Apply department scopes");
    expect(calls.filter((c) => c.method === "PUT").map((c) => c.body)).toEqual([
      { grants: [] },
      { grants: [] },
    ]);
    expect(wrapper.text()).toContain("Department scopes updated for Ada");
  });
  it("retries scope loading without manufacturing a grant and keeps the current employee locked", async () => {
    let denied = true;
    const { wrapper, calls } = await mountPage("admin", {
      respond: (url) =>
        url.endsWith("/org-scopes") && denied
          ? new Response(JSON.stringify({ error: "Unable to read scopes" }), { status: 503 })
          : undefined,
    });
    const current = wrapper
      .findAll('[data-test="access-table"] tbody tr')
      .find((r) => r.text().includes("Current"))!;
    expect(
      current
        .findAll("button")
        .find((b) => b.text() === "Department scopes")!
        .attributes("disabled")
    ).toBeDefined();
    const row = wrapper
      .findAll('[data-test="access-table"] tbody tr')
      .find((r) => r.text().includes("Ada"))!;
    await click(row, "Department scopes");
    expect(wrapper.text()).toContain("Unable to read scopes");
    expect(wrapper.find('select[aria-label="Department scope"]').exists()).toBe(false);
    denied = false;
    await click(wrapper, "Retry scopes");
    expect(wrapper.text()).toContain("No explicit department grants");
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });
  it("manages only explicit numeric department scope grants with full parent paths and descendants choice", async () => {
    const { wrapper, calls } = await mountPage();
    const row = wrapper
      .findAll('[data-test="access-table"] tbody tr')
      .find((r) => r.text().includes("Ada"))!;
    const scopes = row.findAll("button").find((b) => b.text() === "Department scopes");
    expect(scopes).toBeDefined();
    await scopes!.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("No explicit department grants");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    expect(wrapper.get('select[aria-label="Department scope"]').text()).toContain("SDG / Research");
    await wrapper.get('select[aria-label="Department scope"]').setValue("5");
    await click(wrapper, "Add scope");
    await wrapper.get('input[aria-label="Include descendants of SDG / Research"]').setValue(true);
    await click(wrapper, "Review scope changes");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    await click(wrapper, "Apply department scopes");
    expect(calls.filter((c) => c.method === "PUT")).toEqual([
      {
        url: "/api/employees/7/org-scopes",
        method: "PUT",
        body: { grants: [{ orgUnitId: 5, includeDescendants: true }] },
      },
    ]);
    expect(
      calls.filter((c) => c.url === "/api/employees/7/org-scopes" && c.method === "GET")
    ).toHaveLength(2);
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

  it.each(["user", "recruiter", "manager", "admin", null] as const)(
    "confirms and saves %s access through only the dedicated API, then refreshes the list",
    async (desired) => {
      const { wrapper, calls } = await mountPage();
      const name = desired === null ? "Ada" : "Nils";
      const id = desired === null ? 7 : 8;
      const row = wrapper
        .findAll('[data-test="access-table"] tbody tr')
        .find((candidate) => candidate.text().includes(name))!;
      await click(row, "Change security role");
      await wrapper.get('select[aria-label="Security role"]').setValue(desired ?? "none");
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
      await click(wrapper, "Apply security role");
      expect(wrapper.find('[data-test="recruiter-scope-reminder"]').exists()).toBe(
        desired === "recruiter"
      );
      expect(calls.filter((call) => call.method !== "GET")).toEqual([
        {
          url: `/api/employees/${id}/security-role`,
          method: "PATCH",
          body: { securityRole: desired },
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
    await click(row, "Change security role");
    await wrapper.get('select[aria-label="Security role"]').setValue("manager");
    await wrapper.get("form").trigger("submit");
    await click(wrapper, "Apply security role");
    expect(wrapper.find('[role="alert"]').text()).toContain("Security administration required");
    expect(wrapper.findComponent({ name: "ConfirmDialog" }).props("modelValue")).toBe(true);
    expect(wrapper.get('select[aria-label="Security role"]').element).toHaveProperty(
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
    await click(row, "Change security role");
    expect(
      wrapper
        .findAll("button")
        .find((button) => button.text() === "Review access change")!
        .attributes("disabled")
    ).toBeDefined();
    await wrapper.get("form").trigger("submit");
    expect(wrapper.findComponent({ name: "ConfirmDialog" }).props("modelValue")).toBe(false);
    await wrapper.get('select[aria-label="Security role"]').setValue("admin");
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
        wrapper.findAll("button").some((button) => button.text() === "Change security role")
      ).toBe(false);
      expect(calls).toEqual([]);
      expect(wrapper.find('[data-test="role-table"]').exists()).toBe(true);
    }
  );
});
