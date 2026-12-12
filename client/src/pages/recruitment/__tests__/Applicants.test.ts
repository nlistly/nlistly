import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory } from "vue-router";
import type { ApplicantProfile, ApplicantProfileDetail, SecurityRole } from "@nlistly/shared";
import Applicants from "@/pages/recruitment/Applicants.vue";
import ApplicantEmployeeDialog from "@/components/recruitment/ApplicantEmployeeDialog.vue";
import { adoptSession, clearSession } from "@/composables/platform/useCurrentUser";

const SLOT = { template: "<div><slot /></div>" };
const STUBS = {
  "page-header": true,
  "notice-message": SLOT,
  "loading-indicator": true,
  "v-card": { template: '<div><slot name="title"/><slot name="append"/><slot/></div>' },
  "v-card-title": SLOT,
  "v-card-text": SLOT,
  "v-card-actions": SLOT,
  "v-row": SLOT,
  "v-col": SLOT,
  "v-spacer": true,
  "v-chip": SLOT,
  "v-form": { template: "<form><slot/></form>" },
  "v-btn": {
    props: ["disabled", "to"],
    template: '<button :disabled="disabled" :data-to="to"><slot/></button>',
  },
  "v-dialog": {
    props: ["modelValue"],
    template: '<section v-if="modelValue" role="dialog"><slot/></section>',
  },
  "v-text-field": {
    props: ["modelValue"],
    template:
      '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"/>',
  },
  "v-select": {
    props: ["modelValue", "items"],
    template:
      '<select :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value === \'\' ? null : /^\\d+$/.test($event.target.value) ? Number($event.target.value) : $event.target.value)"><option value=""/><option v-for="i in items" :key="i.id ?? i.value" :value="i.id ?? i.value">{{ i.title ?? i.name }}</option></select>',
  },
  "v-data-table": {
    props: ["items", "headers"],
    template:
      '<table><thead><tr><th v-for="header in headers" :key="header.key">{{header.title}}</th></tr></thead><tbody><slot name="item" v-for="item in items" :item="item"/><tr v-if="!items.length"><td :colspan="headers.length"><slot name="no-data"/></td></tr></tbody></table>',
  },
  "confirm-dialog": {
    props: ["modelValue", "error"],
    template:
      '<div v-if="modelValue" data-confirm>{{error}}<button @click="$emit(\'confirm\')">Confirm</button></div>',
  },
};
const candidate = (over: Partial<ApplicantProfile> = {}): ApplicantProfile => ({
  id: 11,
  firstName: "Ada",
  lastName: "Applicant",
  employeeId: null,
  employeeName: null,
  applicationCount: 0,
  ...over,
});
function signIn(role: SecurityRole) {
  adoptSession({
    username: "manager",
    displayName: null,
    firstName: "Manager",
    lastName: "User",
    employeeId: 42,
    role,
    preferredScheme: null,
    preferredMode: null,
  });
}
async function mountPage(
  role: SecurityRole = "recruiter",
  seed: ApplicantProfileDetail = { ...candidate(), applications: [] },
  units = [
    { id: 4, name: "SDG", parentId: null },
    { id: 5, name: "Research", parentId: null },
  ]
) {
  signIn(role);
  let detail = structuredClone(seed);
  const calls: { url: string; method: string; body: unknown }[] = [];
  const fetchMock = vi.fn(
    async (
      url: string,
      init?: RequestInit
    ): Promise<{ ok: boolean; json: () => Promise<unknown> }> => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url === "/api/organisation/options")
        return { ok: true, json: async () => ({ units, employees: [] }) };
      if (url === "/api/applicant-profiles" && method === "GET")
        return { ok: true, json: async () => [detail] };
      if (url === "/api/applicant-profiles/11/employee")
        detail = { ...detail, employeeId: body.employeeId ?? 71, employeeName: "Ada Employee" };
      if (url === "/api/applicant-profiles/11" && method === "PATCH")
        detail = { ...detail, ...body };
      if (url === "/api/applicant-profiles/11") return { ok: true, json: async () => detail };
      if (url === "/api/employees")
        return {
          ok: true,
          json: async () => [
            { id: 71, firstName: "Ada", lastName: "Employee", namecode: "ada", securityRole: null },
          ],
        };
      if (url === "/api/employee-options")
        return {
          ok: true,
          json: async () => ({
            teams: [
              { id: 1, name: "SDG team", orgUnitId: 4 },
              { id: 2, name: "Research team", orgUnitId: 5 },
            ],
            roles: [{ id: 2, name: "Role" }],
            locations: [],
            competencies: [{ id: 7, name: "Held", disciplineName: "Software" }],
          }),
        };
      return { ok: true, json: async () => detail };
    }
  );
  vi.stubGlobal("fetch", fetchMock);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/applicants", component: Applicants },
      { path: "/", component: { template: "<div/>" } },
    ],
  });
  await router.push("/applicants");
  await router.isReady();
  const wrapper = mount(
    { template: "<router-view />" },
    { global: { plugins: [router], stubs: { ...STUBS, "v-autocomplete": STUBS["v-select"] } } }
  );
  await flushPromises();
  const click = async (label: string) => {
    await wrapper
      .findAll("button")
      .find((b) => b.text() === label)!
      .trigger("click");
    await flushPromises();
  };
  return { wrapper, calls, click, fetchMock, router };
}
beforeEach(clearSession);
afterEach(() => vi.unstubAllGlobals());

describe("Applicants", () => {
  it("shows applicant identities without a department column or organisation options request", async () => {
    const { wrapper, calls, click } = await mountPage("manager");
    expect(wrapper.get("thead").text()).not.toContain("Department");
    expect(wrapper.get("tbody tr").findAll("td")).toHaveLength(5);
    await click("Details");
    const detail = wrapper.get('[role="dialog"]');
    expect(detail.findAll("input")).toHaveLength(2);
    expect(
      detail.findAll("input").every((field) => (field.element as HTMLInputElement).readOnly)
    ).toBe(true);
    expect(detail.find("select").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Explicit department scope");
    await click("Close");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(calls.map((c) => c.url)).toEqual([
      "/api/applicant-profiles",
      "/api/applicant-profiles/11",
    ]);
    await click("Details");
    await click("Create or link employee");
    expect(calls.filter((c) => c.url === "/api/organisation/options")).toHaveLength(1);
    expect(calls.filter((c) => c.url === "/api/employee-options")).toHaveLength(1);
    expect(calls.filter((c) => c.url === "/api/employees")).toHaveLength(1);
    expect(wrapper.text()).toContain(
      "Create the employee first, without a job role. Then use Employees to assign a role."
    );
    expect(wrapper.text()).not.toContain("approved assignment exception");
  });
  it.each([true, false])(
    "ignores stale applicant detail responses after closing and reopening details (ok=%s)",
    async (ok) => {
      const { wrapper, fetchMock, click } = await mountPage();
      let resolveOld!: (value: { ok: boolean; json: () => Promise<unknown> }) => void;
      fetchMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          })
      );
      await click("Details");
      wrapper
        .findAllComponents(STUBS["v-dialog"])
        .find((c) => c.attributes("max-width") === "760")!
        .vm.$emit("update:modelValue", false);
      await flushPromises();
      await click("Details");
      resolveOld({
        ok,
        json: async () =>
          ok
            ? { ...candidate({ firstName: "Stale", lastName: "Identity" }), applications: [] }
            : { error: "Stale detail failure" },
      });
      await flushPromises();
      expect(wrapper.get('input[label="First name *"]').element).toHaveProperty("value", "Ada");
      expect(wrapper.get('input[label="Last name *"]').element).toHaveProperty(
        "value",
        "Applicant"
      );
      expect(wrapper.find('[data-test="employee-action"]').exists()).toBe(false);
      expect(wrapper.text()).not.toContain("Stale detail failure");
    }
  );
  it("clears previously loaded details on read failure and recovers by reopening", async () => {
    const { wrapper, fetchMock, click } = await mountPage();
    await click("Details");
    await click("Close");
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Applicant unavailable" }),
    });
    await click("Details");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Applicant unavailable");
    expect(wrapper.get('[role="dialog"]').find("input").exists()).toBe(false);
    wrapper
      .findAllComponents(STUBS["v-dialog"])
      .find((c) => c.attributes("max-width") === "760")!
      .vm.$emit("update:modelValue", false);
    await flushPromises();
    await click("Details");
    expect(wrapper.get('input[label="First name *"]').element).toHaveProperty("value", "Ada");
    expect(wrapper.text()).not.toContain("Applicant unavailable");
  });
  it("uses Applicants in the heading and counts with the shared Search control", async () => {
    const { wrapper } = await mountPage();
    expect(wrapper.get("page-header-stub").attributes("title")).toBe("Applicants");
    expect(wrapper.find('input[label="Search"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("Showing 1 of 1 applicants");
    expect(wrapper.text()).not.toContain("applicantProfiles");
    wrapper.unmount();
  });
  it("filters applicant names and restores the list using the empty-state Clear filters action", async () => {
    const { wrapper, calls } = await mountPage();
    const search = wrapper.get('input[label="Search"]');
    await search.setValue("  ADA  ");
    expect(wrapper.get("tbody").text()).toContain("Ada");
    await search.setValue("Nobody matches");
    expect(wrapper.text()).toContain("Showing 0 of 1 applicants");
    expect(wrapper.get("tbody").text()).toContain("No results.");
    await wrapper.get("tbody button").trigger("click");
    expect(search.element).toHaveProperty("value", "");
    expect(wrapper.text()).toContain("Showing 1 of 1 applicants");
    expect(wrapper.get("tbody").text()).toContain("Ada");
    expect(calls).toEqual([{ url: "/api/applicant-profiles", method: "GET", body: undefined }]);
  });
  it("never offers a stale edit form when the applicant detail read fails", async () => {
    const { wrapper, fetchMock, click } = await mountPage();
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Applicant unavailable" }),
    });
    await click("Details");
    expect(wrapper.text()).toContain("Applicant unavailable");
    expect(wrapper.get('[role="dialog"]').find("input").exists()).toBe(false);
    expect(wrapper.find('[data-test="employee-action"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="delete-applicant"]').exists()).toBe(false);
  });
  it("links an existing employee by stable ID without editing that employee", async () => {
    const { wrapper, calls, click } = await mountPage("admin");
    await click("Details");
    await click("Create or link employee");
    await wrapper.get('[data-test="employee-mode"]').setValue("link");
    expect(wrapper.get('[data-test="existing-employee"]').text()).toContain("#71");
    await wrapper.get('[data-test="existing-employee"]').setValue("71");
    await wrapper.get('[data-test="employee-form"]').trigger("submit");
    await click("Confirm");
    expect(calls.find((c) => c.url === "/api/applicant-profiles/11/employee")?.body).toEqual({
      employeeId: 71,
    });
    expect(calls.filter((c) => c.method !== "GET")).toHaveLength(1);
    expect(
      wrapper
        .findAll("button")
        .some((button) => button.attributes("data-to") === "/employees?employeeId=71")
    ).toBe(true);
  });
  it("links a graduate to a confirmed active employee without fetching creation options", async () => {
    signIn("manager");
    const profile = { ...candidate(), applications: [] };
    const employees = [
      { id: 71, firstName: "Ada", lastName: "Employee", disabled: false },
      { id: 72, firstName: "Former", lastName: "Employee", disabled: true },
    ];
    let mismatch = true;
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/employees") return Response.json(employees);
      if (url === "/api/applicant-profiles/11/employee" && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({
          employeeId: 71,
          requireActiveEmployee: true,
        });
        profile.employeeId = 71;
        return Response.json(profile);
      }
      if (url === "/api/applicant-profiles/11") {
        if (profile.employeeId !== null && mismatch)
          return Response.json({ ...profile, employeeId: 99 });
        return Response.json(profile);
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetcher);
    const wrapper = mount(ApplicantEmployeeDialog, {
      props: { profileId: 11, linkOnly: true },
      global: { stubs: { ...STUBS, "v-autocomplete": STUBS["v-select"] } },
    });
    await flushPromises();
    expect(wrapper.find('[data-test="employee-mode"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="employee-department"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("Ada Applicant");
    expect(wrapper.get('[data-test="existing-employee"]').text()).not.toContain("Former Employee");
    await wrapper.get('[data-test="existing-employee"]').setValue("71");
    await wrapper.get("form").trigger("submit");
    const confirmation = wrapper.getComponent(STUBS["confirm-dialog"]);
    expect(confirmation.attributes("message")).toContain("Ada Applicant");
    expect(confirmation.attributes("message")).toContain("Ada Employee (#71)");
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "/api/applicant-profiles/11",
      "/api/employees",
    ]);
    await wrapper.get("[data-confirm] button").trigger("click");
    await flushPromises();
    expect(wrapper.emitted("saved")).toBeUndefined();
    expect(wrapper.text()).toContain(
      "The applicant record does not show the expected employee link."
    );
    mismatch = false;
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Check link")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.emitted("saved")).toEqual([
      [expect.objectContaining({ id: 11, employeeId: 71 })],
    ]);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "/api/applicant-profiles/11",
      "/api/employees",
      "/api/applicant-profiles/11/employee",
      "/api/applicant-profiles/11",
      "/api/applicant-profiles/11",
    ]);
  });
  it("shows read-only applicant names without standalone create or save actions", async () => {
    const { wrapper, calls, click } = await mountPage(
      "recruiter",
      { ...candidate(), applications: [] },
      []
    );
    await click("Details");
    expect(wrapper.get('input[label="First name *"]').element).toHaveProperty("readOnly", true);
    expect(wrapper.get('input[label="Last name *"]').element).toHaveProperty("readOnly", true);
    expect(wrapper.get('[role="dialog"]').find("form").exists()).toBe(false);
    expect(
      wrapper.findAll("button").some((button) => /Add applicant|Save applicant/.test(button.text()))
    ).toBe(false);
    expect(wrapper.get('[role="dialog"]').find("select").exists()).toBe(false);
    await click("Close");
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(calls.every((c) => c.url.startsWith("/api/applicant-profiles"))).toBe(true);
  });
  it("does not save draft name events when closing read-only applicant details", async () => {
    const { wrapper, calls, click } = await mountPage();
    await click("Details");
    await wrapper.get('input[label="First name *"]').setValue("Unsaved draft");
    await click("Close");
    await click("Details");
    expect(wrapper.get('input[label="First name *"]').element).toHaveProperty("value", "Ada");
    expect(calls.some((c) => c.method !== "GET")).toBe(false);
    expect(wrapper.find("[data-confirm]").exists()).toBe(false);
  });
  it("confirms deletion of an unlinked applicant without applications", async () => {
    const { calls, click } = await mountPage();
    await click("Details");
    await click("Delete");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await click("Confirm");
    expect(calls.find((c) => c.method === "DELETE")?.url).toBe("/api/applicant-profiles/11");
  });
  it("keeps a server-side deletion refusal visible in the confirmation", async () => {
    const { wrapper, fetchMock, click } = await mountPage();
    await click("Details");
    await click("Delete");
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Existing applications prevent deletion" }),
    });
    await click("Confirm");
    expect(wrapper.get("[data-confirm]").text()).toContain(
      "Existing applications prevent deletion"
    );
  });
  it("refuses a user-level page mount before fetching applicant data", async () => {
    const { calls, router, wrapper } = await mountPage("user");
    expect(calls).toHaveLength(0);
    expect(router.currentRoute.value.path).toBe("/");
    expect(wrapper.find("table").exists()).toBe(false);
  });
  it("hides linking even when the linked employee identity is not visible", async () => {
    const { wrapper, click } = await mountPage("manager", {
      ...candidate({ employeeId: null, availableForEmployeeLink: false }),
      applications: [],
    });
    await click("Details");
    expect(wrapper.find('[data-test="employee-action"]').exists()).toBe(false);
  });
  it("protects an employee-linked identity from deletion even without applications", async () => {
    const { wrapper, click } = await mountPage("manager", {
      ...candidate({ employeeId: 71, employeeName: "Ada Employee" }),
      applications: [],
    });
    await click("Details");
    expect(wrapper.find('[data-test="employee-action"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="delete-applicant"]').attributes("disabled")).toBeDefined();
  });
  it("does not reuse employee choices after an ownership-options failure on reopening", async () => {
    const { wrapper, fetchMock, calls, click } = await mountPage("manager");
    await click("Details");
    await click("Create or link employee");
    await click("Cancel");
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url, init) =>
      url === "/api/organisation/options"
        ? Promise.resolve({
            ok: false,
            json: async () => ({ error: "Employee department unavailable" }),
          })
        : original(url, init)
    );
    await click("Create or link employee");
    await wrapper.get('[data-test="employee-mode"]').setValue("link");
    expect(wrapper.get('[data-test="existing-employee"]').text()).not.toContain("#71");
    await wrapper.get('[data-test="employee-form"]').trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("Employee department unavailable");
    expect(wrapper.find("[data-confirm]").exists()).toBe(false);
    expect(calls.some((c) => c.method !== "GET")).toBe(false);
  });
  it("ignores stale employee department responses after reopening the create-link dialog", async () => {
    const { wrapper, fetchMock, click } = await mountPage("manager");
    await click("Details");
    const pending: Array<(value: { ok: boolean; json: () => Promise<unknown> }) => void> = [];
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url, init) =>
      url === "/api/organisation/options"
        ? new Promise((resolve) => pending.push(resolve))
        : original(url, init)
    );
    await click("Create or link employee");
    wrapper
      .findAllComponents(STUBS["v-dialog"])
      .find((c) => c.attributes("max-width") === "720")!
      .vm.$emit("update:modelValue", false);
    await flushPromises();
    await click("Create or link employee");
    pending[1]!({
      ok: true,
      json: async () => ({
        units: [{ id: 5, name: "Current scope", parentId: null }],
        employees: [],
      }),
    });
    await flushPromises();
    pending[0]!({
      ok: true,
      json: async () => ({ units: [{ id: 4, name: "Old scope", parentId: null }], employees: [] }),
    });
    await flushPromises();
    expect(wrapper.get('[data-test="employee-department"]').text()).toContain("Current scope");
    expect(wrapper.get('[data-test="employee-department"]').text()).not.toContain("Old scope");
  });
  it("requires employee department scope for creation but permits an explicit existing employee link", async () => {
    const { wrapper, calls, click } = await mountPage(
      "manager",
      { ...candidate(), applications: [] },
      []
    );
    await click("Details");
    await click("Create or link employee");
    expect(wrapper.get('[data-test="employee-department"]').text()).not.toContain("Research");
    expect(wrapper.text()).toContain("Explicit department scope is required");
    await wrapper.get('[data-test="employee-form"]').trigger("submit");
    await flushPromises();
    expect(wrapper.find("[data-confirm]").exists()).toBe(false);
    await wrapper.get('[data-test="employee-mode"]').setValue("link");
    await wrapper.get('[data-test="existing-employee"]').setValue("71");
    await wrapper.get('[data-test="employee-form"]').trigger("submit");
    await click("Confirm");
    expect(calls.find((c) => c.url.endsWith("/employee"))?.body).toEqual({ employeeId: 71 });
  });
  it("requires explicit employee department selection and clears teams on a department change", async () => {
    const { wrapper, calls, click } = await mountPage("manager");
    await click("Details");
    await click("Create or link employee");
    await wrapper.get('[data-test="employee-form"]').trigger("submit");
    await flushPromises();
    expect(wrapper.find("[data-confirm]").exists()).toBe(false);
    expect(wrapper.text()).toContain("Choose a department.");
    const department = wrapper.get('[data-test="employee-department"]');
    await department.setValue("4");
    await flushPromises();
    const team = wrapper.get('[data-test="employee-team"]');
    expect(team.text()).toContain("SDG team");
    expect(team.text()).not.toContain("Research team");
    await team.setValue("1");
    await department.setValue("5");
    await flushPromises();
    expect(team.element).toHaveProperty("value", "");
    expect(team.text()).toContain("Research team");
    expect(team.text()).not.toContain("SDG team");
    await wrapper.get('[data-test="employee-form"]').trigger("submit");
    await click("Confirm");
    const payload = calls.find((c) => c.url.endsWith("/employee"))?.body;
    expect(payload).toMatchObject({ employee: { orgUnitId: 5, teamId: null, roleId: null } });
    expect((payload as { employee: object }).employee).not.toHaveProperty("securityRole");
    expect((payload as { employee: object }).employee).not.toHaveProperty("competencyId");
  });
  it("keeps employee-create failures visible and never reports an unverified link", async () => {
    const { wrapper, fetchMock, click } = await mountPage("manager");
    await click("Details");
    await click("Create or link employee");
    await wrapper.get('[data-test="employee-department"]').setValue("5");
    await wrapper.get('[data-test="employee-form"]').trigger("submit");
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Employee already linked" }),
    });
    await click("Confirm");
    expect(wrapper.get("[data-confirm]").text()).toContain("Employee already linked");
    expect(wrapper.get("tbody tr").findAll("td")[3]!.text()).toBe("Not linked");
  });
  it("creates an employee only through an explicit manager-confirmed action, without app access or workflow changes", async () => {
    const { wrapper, calls, click } = await mountPage("manager", {
      ...candidate({ applicationCount: 1 }),
      applications: [
        {
          id: 81,
          rarId: 3,
          applicantProfileId: 11,
          rarReq: "REQ_3",
          workflowStateName: "Hired",
        } as ApplicantProfileDetail["applications"][number],
      ],
    });
    await click("Details");
    await click("Create or link employee");
    expect(wrapper.find('[data-test="employee-form"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="employee-department"]').element).toHaveProperty("value", "");
    await wrapper.get('[data-test="employee-department"]').setValue("5");
    expect(wrapper.get('[data-test="employee-first-name"]').element).toHaveProperty("value", "Ada");
    expect(wrapper.find('[data-test="employee-held-competency"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="employee-role"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("Create the employee first");
    await wrapper.get('[data-test="employee-form"]').trigger("submit");
    expect(calls.some((c) => c.url.endsWith("/employee"))).toBe(false);
    await click("Confirm");
    expect(calls.find((c) => c.url === "/api/applicant-profiles/11/employee")?.body).toEqual({
      employee: {
        firstName: "Ada",
        lastName: "Applicant",
        orgUnitId: 5,
        namecode: null,
        teamId: null,
        roleId: null,
        locationId: null,
      },
    });
    expect(
      calls.filter((c) => c.url === "/api/applicant-profiles/11" && c.method === "GET").length
    ).toBeGreaterThan(1);
    expect(wrapper.text()).toContain("Ada Employee");
    expect(wrapper.text()).toContain("Hired");
    expect(wrapper.get('[data-test="application-link"]').attributes("data-to")).toBe(
      "/rar/3?applicantId=81"
    );
    expect(wrapper.find('[data-test="employee-action"]').exists()).toBe(false);
    expect(calls.some((c) => c.url.includes("security-role") || c.url.includes("workflow"))).toBe(
      false
    );
  });
  it("reads applicant identities separately and opens their existing applications", async () => {
    const { wrapper, calls, click } = await mountPage("recruiter", {
      ...candidate({ applicationCount: 1 }),
      applications: [
        {
          id: 81,
          rarId: 3,
          applicantProfileId: 11,
          rarReq: "REQ_3",
          workflowStateName: "Hired",
        } as ApplicantProfileDetail["applications"][number],
      ],
    });
    expect(wrapper.text()).toContain("Ada");
    expect(calls.some((c) => c.url === "/api/employees")).toBe(false);
    await click("Details");
    expect(wrapper.get('[data-test="application-link"]').attributes("data-to")).toBe(
      "/rar/3?applicantId=81"
    );
    expect(wrapper.text()).toContain("Hired");
    expect(wrapper.find('[data-test="employee-action"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="delete-applicant"]').attributes("disabled")).toBeDefined();
  });
});
