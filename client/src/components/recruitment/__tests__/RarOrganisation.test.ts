import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import RarFormDialog from "@/components/recruitment/RarFormDialog.vue";
import type { Rar } from "@nlistly/shared";

const slot = { template: "<div><slot/></div>" };
const select = {
  name: "Choice",
  props: ["modelValue", "items", "label", "multiple"],
  template: '<div :data-choice="label" />',
};
const stubs = {
  "v-dialog": { props: ["modelValue"], template: '<section v-if="modelValue"><slot/></section>' },
  "v-card": slot,
  "v-card-title": slot,
  "v-card-text": slot,
  "v-row": slot,
  "v-col": slot,
  "v-form": { template: "<form><slot/></form>" },
  "notice-message": slot,
  "confirm-dialog": {
    name: "ConfirmDialog",
    props: ["modelValue", "error"],
    template:
      '<section v-if="modelValue" data-confirm><p>{{error}}</p><button @click="$emit(\'confirm\')">Confirm delete</button></section>',
  },
  "v-btn": { template: "<button><slot/></button>" },
  "v-text-field": true,
  "v-textarea": true,
  "v-select": select,
  "v-autocomplete": select,
};
const options = { roles: [], locations: [], statuses: [] };
const ownership = {
  units: [{ id: 4, name: "SDG", parentId: null }],
  employees: [
    {
      id: 8,
      namecode: "mgr",
      firstName: "Morgan",
      lastName: "Manager",
      orgUnitId: 4,
      canRecruit: true,
      canReview: true,
    },
    {
      id: 9,
      namecode: "rec",
      firstName: "Rae",
      lastName: "Recruiter",
      orgUnitId: 4,
      canRecruit: true,
      canReview: false,
    },
    {
      id: 10,
      namecode: null,
      firstName: "Pat",
      lastName: "User",
      orgUnitId: 4,
      canRecruit: false,
      canReview: false,
    },
  ],
};
afterEach(() => vi.unstubAllGlobals());
const legacy: Rar = {
  id: 1,
  link: "RAR-1",
  req: "REQ-1",
  roleId: 1,
  quantity: 1,
  locationId: 1,
  statusId: 1,
  why: null,
  notes: null,
  roleName: "Engineer",
  locationName: "Adelaide",
  statusName: "Open",
  statusStage: "start",
  createdAt: "2026-11-01",
  updatedAt: "2026-11-01",
  createdByEmployeeId: 1,
  orgUnitId: 4,
};
it("keeps legacy responsibility unassigned and rejects stale delete confirmations", async () => {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => ({
    ok: !init?.method,
    json: async () => (init?.method ? { error: "RAR is still referenced" } : ownership),
  }));
  vi.stubGlobal("fetch", fetch);
  const wrapper = mount(RarFormDialog, {
    props: { modelValue: true, rar: legacy, options },
    global: { stubs },
  });
  await flushPromises();
  expect(
    wrapper
      .findAllComponents(select)
      .find((c) => c.props("label") === "Hiring manager *")!
      .props("modelValue")
  ).toBeNull();
  expect(
    wrapper
      .findAllComponents(select)
      .find((c) => c.props("label") === "Recruiters *")!
      .props("modelValue")
  ).toEqual([]);
  wrapper.getComponent({ name: "ConfirmDialog" }).vm.$emit("confirm");
  await flushPromises();
  expect(fetch.mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "Delete")!
    .trigger("click");
  await wrapper.get("[data-confirm] button").trigger("click");
  await flushPromises();
  expect(wrapper.get("[data-confirm]").text()).toContain("RAR is still referenced");
  expect(wrapper.emitted("deleted")).toBeUndefined();
});
it("requires explicit numeric department and eligible named owners, without inferring the creator", async () => {
  const fetch = vi.fn(async (url: string) => ({
    ok: true,
    json: async () => (url === "/api/organisation/options" ? ownership : {}),
  }));
  vi.stubGlobal("fetch", fetch);
  const wrapper = mount(RarFormDialog, {
    props: { modelValue: false, rar: null, options },
    global: { stubs },
  });
  await wrapper.setProps({ modelValue: true });
  await flushPromises();
  expect(fetch).toHaveBeenCalledWith("/api/organisation/options");
  const choices = wrapper.findAllComponents(select);
  const department = choices.find((c) => c.props("label") === "Department *")!;
  const manager = choices.find((c) => c.props("label") === "Hiring manager *")!;
  const recruiters = choices.find((c) => c.props("label") === "Recruiters *")!;
  expect(department.props("modelValue")).toBeNull();
  expect(manager.props("items").map((p: { id: number }) => p.id)).toEqual([8]);
  expect(recruiters.props("items").map((p: { id: number }) => p.id)).toEqual([8, 9]);
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  expect(wrapper.text()).toContain(
    "Choose a department, an eligible hiring manager and at least one eligible recruiter."
  );
  expect(fetch.mock.calls).toHaveLength(1);
  department.vm.$emit("update:modelValue", 4);
  manager.vm.$emit("update:modelValue", 8);
  recruiters.vm.$emit("update:modelValue", [9]);
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  const call = fetch.mock.calls.find((c) => c[0] === "/api/rars") as unknown as [
    string,
    RequestInit,
  ];
  expect(JSON.parse(String(call[1].body))).toMatchObject({
    orgUnitId: 4,
    hiringManagerEmployeeId: 8,
    recruiterEmployeeIds: [9],
  });
  expect(JSON.parse(String(call[1].body))).not.toHaveProperty("hiringManagerName");
});
it("loads current RAR ownership for an assigned recruiter without granting the department or manager on create", async () => {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => ({
    ok: true,
    json: async () =>
      init?.method
        ? {}
        : url === "/api/organisation/options?rarId=1"
          ? ownership
          : { units: [], employees: [ownership.employees[1]] },
  }));
  vi.stubGlobal("fetch", fetch);
  const wrapper = mount(RarFormDialog, {
    props: {
      modelValue: true,
      rar: { ...legacy, hiringManagerEmployeeId: 8, recruiterEmployeeIds: [9] },
      options,
    },
    global: { stubs },
  });
  await flushPromises();
  expect(fetch).toHaveBeenCalledWith("/api/organisation/options?rarId=1");
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  const write = fetch.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({
    orgUnitId: 4,
    hiringManagerEmployeeId: 8,
    recruiterEmployeeIds: [9],
  });
  await wrapper.setProps({ modelValue: false });
  await wrapper.setProps({ modelValue: true, rar: null });
  await flushPromises();
  const department = wrapper
    .findAllComponents(select)
    .find((c) => c.props("label") === "Department *")!;
  expect(department.props("items")).toEqual([]);
  expect(department.props("modelValue")).toBeNull();
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  expect(fetch.mock.calls.filter(([, init]) => init?.method)).toHaveLength(1);
});
it("disables saving and fails closed when current RAR ownership cannot be read", async () => {
  let fail = false;
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => ({
    ok: !fail,
    json: async () => (fail ? { error: "Context revoked" } : init?.method ? {} : ownership),
  }));
  vi.stubGlobal("fetch", fetch);
  const wrapper = mount(RarFormDialog, {
    props: { modelValue: true, rar: null, options },
    global: { stubs },
  });
  await flushPromises();
  await wrapper.setProps({ modelValue: false });
  fail = true;
  await wrapper.setProps({
    modelValue: true,
    rar: { ...legacy, hiringManagerEmployeeId: 8, recruiterEmployeeIds: [9] },
  });
  await flushPromises();
  expect(wrapper.get('button[type="submit"]').attributes("disabled")).toBeDefined();
  expect(
    wrapper
      .findAllComponents(select)
      .find((c) => c.props("label") === "Department *")!
      .props("items")
  ).toEqual([]);
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  expect(fetch.mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
});
it("ignores old RAR ownership responses after switching the open record or closing the dialog", async () => {
  const pending: Array<(value: { ok: boolean; json: () => Promise<unknown> }) => void> = [];
  const fetch = vi.fn((_url: string) => new Promise((resolve) => pending.push(resolve)));
  vi.stubGlobal("fetch", fetch);
  const wrapper = mount(RarFormDialog, {
    props: { modelValue: true, rar: legacy, options },
    global: { stubs },
  });
  await wrapper.setProps({ rar: { ...legacy, id: 2 } });
  expect(fetch).toHaveBeenLastCalledWith("/api/organisation/options?rarId=2");
  pending[1]!({
    ok: true,
    json: async () => ({ units: [{ id: 5, name: "Research", parentId: null }], employees: [] }),
  });
  await flushPromises();
  pending[0]!({ ok: false, json: async () => ({ error: "Old context failure" }) });
  await flushPromises();
  expect(wrapper.text()).not.toContain("Old context failure");
  expect(
    wrapper
      .findAllComponents(select)
      .find((c) => c.props("label") === "Department *")!
      .props("items")
  ).toEqual([{ id: 5, name: "Research", parentId: null }]);
  await wrapper.setProps({ rar: legacy });
  await wrapper.setProps({ modelValue: false });
  pending[2]!({ ok: false, json: async () => ({ error: "Closed context failure" }) });
  await flushPromises();
  await wrapper.setProps({ modelValue: true, rar: null });
  expect(wrapper.text()).not.toContain("Closed context failure");
  expect(
    wrapper
      .findAllComponents(select)
      .find((c) => c.props("label") === "Department *")!
      .props("items")
  ).toEqual([]);
});
it("preserves the selected numeric owners on save errors and repopulates reviewed ownership on edit", async () => {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => ({
    ok: !init?.method,
    json: async () =>
      init?.method ? { error: "Owner eligibility changed; review the selection." } : ownership,
  }));
  vi.stubGlobal("fetch", fetch);
  const wrapper = mount(RarFormDialog, {
    props: {
      modelValue: true,
      rar: { ...legacy, hiringManagerEmployeeId: 8, recruiterEmployeeIds: [9] },
      options,
    },
    global: { stubs },
  });
  await flushPromises();

  await wrapper.get("form").trigger("submit");
  await flushPromises();
  expect(wrapper.text()).toContain("Owner eligibility changed");
  expect(wrapper.emitted("saved")).toBeUndefined();
  expect(
    wrapper
      .findAllComponents(select)
      .find((c) => c.props("label") === "Hiring manager *")!
      .props("modelValue")
  ).toBe(8);
  expect(
    wrapper
      .findAllComponents(select)
      .find((c) => c.props("label") === "Recruiters *")!
      .props("modelValue")
  ).toEqual([9]);
  const write = fetch.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(JSON.parse(String(write![1]!.body))).toMatchObject({
    orgUnitId: 4,
    hiringManagerEmployeeId: 8,
    recruiterEmployeeIds: [9],
    link: "RAR-1",
    req: "REQ-1",
  });
});
