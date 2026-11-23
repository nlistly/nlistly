import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DataExport from "@/pages/transfer/DataExport.vue";
import { adoptSession, clearSession } from "@/composables/platform/useCurrentUser.js";
import type { SecurityRole } from "@nlistly/shared";
function session(role: SecurityRole | null) {
  adoptSession({
    username: "fixture",
    displayName: null,
    employeeId: 1,
    firstName: "Fixture",
    lastName: "User",
    role,
    preferredMode: null,
    preferredScheme: null,
  });
}
const slot = { template: "<div><slot /></div>" };
const STUBS = {
  "page-header": { props: ["title"], template: "<h1>{{ title }}</h1>" },
  "notice-message": slot,
  "v-card": { template: '<div><slot name="title" /><slot name="append" /><slot /></div>' },
  "v-card-text": slot,
  "v-btn": {
    props: ["disabled", "loading"],
    template: '<button :disabled="disabled || loading"><slot /></button>',
  },
  "v-dialog": true,
  "confirm-dialog": true,
};
function button(wrapper: ReturnType<typeof mount>, label: string) {
  return wrapper.findAll("button").find((candidate) => candidate.text().includes(label));
}
describe("Data export page", () => {
  beforeEach(() => {
    session("admin");
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:export"),
      revokeObjectURL: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  });
  afterEach(() => {
    clearSession();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  it("contains only the sensitive full backup tool", () => {
    const wrapper = mount(DataExport, { global: { stubs: STUBS } });
    expect(wrapper.get("h1").text()).toBe("Data export");
    expect(button(wrapper, "Export all data")).toBeDefined();
    expect(button(wrapper, "CSV template")).toBeUndefined();
    expect(wrapper.text()).not.toContain("Historical competency assessments");
    expect(wrapper.text()).not.toContain("Import from Workday");
  });
  it("discloses administrator custody and private assessments", () => {
    session("admin");
    const wrapper = mount(DataExport, { global: { stubs: STUBS } });
    expect(button(wrapper, "Export all data")).toBeDefined();
    expect(wrapper.text()).toContain("private capability assessments and evidence");
    expect(wrapper.text()).toContain("administrator data-custodian");
  });

  it("downloads the complete export as a blob", async () => {
    session("admin");
    const fetchMock = vi.fn(
      async () =>
        ({
          ok: true,
          blob: async () => new Blob(["file"]),
          json: async () => ({}),
        }) as unknown as Response
    );
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = mount(DataExport, { global: { stubs: STUBS } });
    await button(wrapper, "Export all data")!.trigger("click");
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith("/api/data-transfer/export");
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain("The complete CSV export has been downloaded.");
    // The browser download revokes URLs on the next timer turn. Finish it
    // before afterEach restores URL (jsdom has no revokeObjectURL).
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:export");
  });

  it.each(["user", "recruiter", "manager", null] as const)(
    "ignores stale export events after changing to %s",
    async (target) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const wrapper = mount(DataExport, { global: { stubs: STUBS } });
      const action = button(wrapper, "Export all data")!;
      session(target);
      await action.trigger("click");
      await flushPromises();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(URL.createObjectURL).not.toHaveBeenCalled();
    }
  );
  it.each([true, false])(
    "reports a failed export without downloading private data (JSON error: %s)",
    async (hasJson) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({
          ok: false,
          json: async () => {
            if (!hasJson) throw new Error("Not JSON");
            return { error: "Backup unavailable." };
          },
        }))
      );
      const wrapper = mount(DataExport, { global: { stubs: STUBS } });
      await button(wrapper, "Export all data")!.trigger("click");
      await flushPromises();
      expect(wrapper.text()).toContain(
        hasJson ? "Backup unavailable." : "Unable to export nlistly data."
      );
      expect(wrapper.text()).not.toContain("The complete CSV export has been downloaded.");
      expect(URL.createObjectURL).not.toHaveBeenCalled();
      expect(button(wrapper, "Export all data")!.attributes("disabled")).toBeUndefined();
    }
  );
  it.each(["user", "recruiter", "manager", null] as const)("hides full backup from %s", (role) => {
    session(role);
    const wrapper = mount(DataExport, { global: { stubs: STUBS } });
    expect(button(wrapper, "Export all data")).toBeUndefined();
    expect(wrapper.text()).not.toContain("Export all nlistly data");
  });
});
