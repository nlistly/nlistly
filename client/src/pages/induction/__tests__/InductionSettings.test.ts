import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import type { InductionAdminSettings } from "@nlistly/shared";
import {
  adoptSession,
  clearSession,
  type CurrentUser,
} from "@/composables/platform/useCurrentUser";
import InductionSettings from "../InductionSettings.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";

const settings: InductionAdminSettings = {
  categories: [],
  templates: [],
  cohorts: [],
  options: { roles: [], disciplines: [], teams: [] },
};
const session: CurrentUser = {
  username: "fixture",
  employeeId: 1,
  firstName: "Fixture",
  lastName: "Operator",
  displayName: null,
  preferredScheme: null,
  preferredMode: null,
  role: "admin",
};
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
function deferredResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => (resolve = done));
  return { promise, resolve };
}
const slots = { template: '<div><slot name="title" /><slot name="append" /><slot /></div>' };
const field = defineComponent({
  props: { modelValue: String, label: String },
  emits: ["update:modelValue"],
  setup(props, { emit }) {
    return () =>
      h("input", {
        "aria-label": props.label,
        value: props.modelValue,
        onInput: (event: Event) =>
          emit("update:modelValue", (event.target as HTMLInputElement).value),
      });
  },
});
const stubs = {
  PageHeader: true,
  VAlert: slots,
  VProgressLinear: true,
  VTabs: slots,
  VTab: { template: '<button role="tab"><slot /></button>' },
  VWindow: slots,
  VWindowItem: slots,
  VCard: slots,
  VCardTitle: slots,
  VCardText: slots,
  VCardActions: slots,
  VSpacer: true,
  VBtn: { template: "<button><slot /></button>" },
  VDialog: { props: ["modelValue"], template: '<div v-if="modelValue"><slot /></div>' },
  VTextField: field,
  VSwitch: true,
  VDataTable: {
    props: ["items"],
    template: `<div><div v-for="item in items" :key="item.id">
      {{ item.name || item.title }}<slot name="item.actions" :item="item" />
    </div></div>`,
  },
  VSelect: true,
  VAutocomplete: true,
  VTextarea: true,
};
afterEach(() => {
  vi.unstubAllGlobals();
  clearSession();
});

it("offers checklist settings without a Cohorts tab", async () => {
  adoptSession(session);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(settings)));
  const wrapper = mount(InductionSettings, { global: { stubs } });
  await flushPromises();
  expect(wrapper.findAll('[role="tab"]').map((tab) => tab.text())).toEqual([
    "Categories",
    "Checklist tasks",
  ]);
});

it.each(["user", "recruiter", "induction", "manager"] as const)(
  "does not read admin settings as %s",
  async (role) => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    adoptSession({ ...session, role });
    const wrapper = mount(InductionSettings, { global: { stubs } });
    await flushPromises();
    expect(fetcher).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain("settings are unavailable");
    wrapper.unmount();
  }
);

it("keeps a category draft on failure, then uses the saved row without a second settings request", async () => {
  adoptSession(session);
  const fetcher = vi
    .fn<(path: string, options?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(response(settings))
    .mockResolvedValueOnce(response({ error: "Try again" }, 503))
    .mockResolvedValueOnce(
      response({ id: 2, version: 1, name: "Security briefing", enabled: true, sortOrder: 0 })
    );
  vi.stubGlobal("fetch", fetcher);
  const wrapper = mount(InductionSettings, { global: { stubs } });
  await flushPromises();
  const button = (label: string) =>
    wrapper.findAll("button").find((node) => node.text() === label)!;
  await button("Add category").trigger("click");
  await wrapper.get('input[aria-label="Category name"]').setValue("Security briefing");
  await button("Review save").trigger("click");
  await button("Confirm").trigger("click");
  await flushPromises();
  expect(wrapper.text()).toContain("Try again");
  await button("Cancel").trigger("click");
  expect(wrapper.get<HTMLInputElement>('input[aria-label="Category name"]').element.value).toBe(
    "Security briefing"
  );
  await button("Review save").trigger("click");
  await button("Confirm").trigger("click");
  await flushPromises();
  expect(wrapper.text()).toContain("Security briefing");
  expect(fetcher.mock.calls.map(([path, options]) => [path, options?.method])).toEqual([
    ["/api/admin/induction/settings", undefined],
    ["/api/admin/induction/categories", "POST"],
    ["/api/admin/induction/categories", "POST"],
  ]);
  expect(JSON.parse(String(fetcher.mock.calls[2]?.[1]?.body))).toEqual({
    name: "Security briefing",
    sortOrder: 0,
    enabled: true,
  });
  wrapper.unmount();
});

it.each([200, 503])("blocks new mutations during retry GET (response %s)", async (status) => {
  adoptSession(session);
  const retry = deferredResponse();
  const write = deferredResponse();
  const saved = { id: 2, version: 1, name: "Security briefing", enabled: true, sortOrder: 0 };
  const cached: InductionAdminSettings = {
    ...settings,
    categories: [{ ...saved, id: 1, name: "Existing category" }],
    templates: [
      {
        id: 1,
        version: 1,
        title: "Existing task",
        description: null,
        phase: "pre-induction",
        categoryId: 1,
        enabled: true,
        targets: { roleIds: [], disciplineIds: [], teamIds: [] },
      },
    ],
  };
  const fetcher = vi
    .fn<(path: string, options?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(response(cached))
    .mockResolvedValueOnce(response({ error: "Try again" }, 503))
    .mockReturnValueOnce(retry.promise)
    .mockReturnValueOnce(write.promise);
  vi.stubGlobal("fetch", fetcher);
  const wrapper = mount(InductionSettings, { global: { stubs } });
  await flushPromises();
  const button = (label: string) =>
    wrapper.findAll("button").find((node) => node.text() === label)!;
  const prepare = async (name: string) => {
    await button("Add category").trigger("click");
    await wrapper.get('input[aria-label="Category name"]').setValue(name);
    await button("Review save").trigger("click");
    await button("Confirm").trigger("click");
    await flushPromises();
  };
  await prepare("Failed category");
  expect(wrapper.text()).toContain("Try again");
  await button("Cancel").trigger("click");
  await button("Cancel").trigger("click");
  await button("Retry").trigger("click");
  expect(wrapper.text()).toContain("Existing category");
  const launchers = wrapper
    .findAll("button")
    .filter((node) => ["Add category", "Add task", "Edit"].includes(node.text()));
  expect(launchers.map((node) => node.text())).toEqual([
    "Add category",
    "Edit",
    "Add task",
    "Edit",
  ]);
  for (const launcher of launchers) {
    expect(launcher.element.disabled).toBe(true);
    launcher.element.dispatchEvent(new MouseEvent("click"));
  }
  await flushPromises();
  expect(button("Review save")).toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(3);
  retry.resolve(status === 200 ? response(cached) : response({ error: "Still offline" }, status));
  await flushPromises();
  expect(wrapper.text()).toContain("Existing category");
  if (status === 503) expect(wrapper.text()).toContain("Still offline");
  await prepare(saved.name);
  expect(fetcher.mock.calls.map(([path, options]) => [path, options?.method])).toEqual([
    ["/api/admin/induction/settings", undefined],
    ["/api/admin/induction/categories", "POST"],
    ["/api/admin/induction/settings", undefined],
    ["/api/admin/induction/categories", "POST"],
  ]);
  write.resolve(response(saved));
  await flushPromises();
  expect(button("Confirm")).toBeUndefined();
  expect(wrapper.text()).toContain(saved.name);
  expect(fetcher).toHaveBeenCalledTimes(4);
  wrapper.unmount();
});

it.each(["Review save", "Confirm"])(
  "guards %s even if a stale Retry event reaches an open draft",
  async (boundary) => {
    adoptSession(session);
    const retry = deferredResponse();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response(settings))
      .mockResolvedValueOnce(response({ error: "Try again" }, 503))
      .mockReturnValueOnce(retry.promise);
    vi.stubGlobal("fetch", fetcher);
    const wrapper = mount(InductionSettings, { global: { stubs } });
    await flushPromises();
    const button = (label: string) =>
      wrapper.findAll("button").find((node) => node.text() === label)!;
    const draft = () => wrapper.get<HTMLInputElement>('input[aria-label="Category name"]');
    await button("Add category").trigger("click");
    await draft().setValue("Failed category");
    await button("Review save").trigger("click");
    await button("Confirm").trigger("click");
    await flushPromises();
    await button("Cancel").trigger("click");
    await button("Cancel").trigger("click");
    const staleRetry = button("Retry").element;
    await button("Add category").trigger("click");
    await draft().setValue("Retained draft");
    if (boundary === "Confirm") await button("Review save").trigger("click");
    // Deliver the captured handler after the Retry control has left the DOM.
    staleRetry.dispatchEvent(new MouseEvent("click"));
    await flushPromises();
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(button(boundary).element.disabled).toBe(true);
    if (boundary === "Confirm") {
      // Bypass the child's disabled button to exercise the parent save guard.
      wrapper.getComponent(ConfirmDialog).vm.$emit("confirm");
    } else {
      button(boundary).element.dispatchEvent(new MouseEvent("click"));
      await flushPromises();
      expect(button("Confirm")).toBeUndefined();
    }
    expect(fetcher).toHaveBeenCalledTimes(3);
    retry.resolve(response({ error: "Still offline" }, 503));
    await flushPromises();
    expect(button(boundary).element.disabled).toBe(false);
    if (boundary === "Confirm") await button("Cancel").trigger("click");
    expect(draft().element.value).toBe("Retained draft");
    expect(wrapper.text()).toContain("Still offline");
    wrapper.unmount();
  }
);
