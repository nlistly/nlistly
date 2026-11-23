import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SecurityRole, WorkdayImportPreview } from "@nlistly/shared";
import WorkdayImport from "@/pages/transfer/WorkdayImport.vue";
import DataTransferLanding from "@/pages/transfer/DataTransfer.vue";
import { useHistoricalImportAccess } from "@/composables/transfer/useHistoricalImportAccess";
import { adoptSession, clearSession } from "@/composables/platform/useCurrentUser.js";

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

const SLOT_STUB = { template: "<div><slot /></div>" };
const STUBS = {
  "page-header": {
    props: ["title", "subtitle"],
    template: "<div><h1>{{ title }}</h1><p>{{ subtitle }}</p></div>",
  },
  "notice-message": SLOT_STUB,
  "v-card": { template: '<div><slot name="title" /><slot name="append" /><slot /></div>' },
  "v-card-text": SLOT_STUB,
  "v-card-title": SLOT_STUB,
  "v-card-actions": SLOT_STUB,
  "v-spacer": true,
  "v-dialog": {
    name: "VDialog",
    props: ["modelValue", "scrollable", "persistent"],
    template: '<div v-if="modelValue" role="dialog"><slot /></div>',
  },
  "v-alert": SLOT_STUB,
  "v-icon": true,
  "v-text-field": true,
  "v-checkbox-btn": true,
  "v-chip": true,
  "v-data-table": true,
  "workday-column-mapping": true,
  "v-file-input": {
    name: "VFileInput",
    props: ["modelValue", "disabled"],
    template: '<div class="file-input-stub" />',
  },
  "v-btn": {
    props: ["disabled", "loading"],
    template: '<button :disabled="disabled || loading"><slot /></button>',
  },
  "confirm-dialog": {
    name: "ConfirmDialog",
    props: ["modelValue", "message", "error", "loading", "persistent"],
    template:
      '<div v-if="modelValue" class="confirm-stub"><p>{{ message }}</p><p>{{ error }}</p><button class="cancel-import" @click="$emit(\'update:modelValue\', false)">Cancel confirmation</button><button class="confirm-import" @click="$emit(\'confirm\')">Confirm import</button></div>',
  },
};

const ownership = { orgUnitId: 4, hiringManagerEmployeeId: 8, recruiterEmployeeIds: [9] };
const ownershipOptions = {
  units: [{ id: 4, name: "SDG", parentId: null }],
  employees: [
    {
      id: 8,
      firstName: "Morgan",
      lastName: "Manager",
      namecode: "mgr",
      orgUnitId: 4,
      canRecruit: false,
      canReview: true,
    },
    {
      id: 9,
      firstName: "Rae",
      lastName: "Recruiter",
      namecode: "rec",
      orgUnitId: 4,
      canRecruit: true,
      canReview: false,
    },
  ],
};
async function selectOwnership(wrapper: ReturnType<typeof mount>) {
  const mapping = wrapper.getComponent({ name: "WorkdayColumnMapping" });
  if (mapping.props("modelValue").ownership) return;
  mapping.vm.$emit("update:modelValue", { ...mapping.props("modelValue"), ownership });
  await flushPromises();
  await button(wrapper, "Recheck CSV")!.trigger("click");
  await flushPromises();
}
const validPreview: WorkdayImportPreview = {
  requisitions: 2,
  applicants: 3,
  newRequisitions: 1,
  existingRequisitions: 1,
  newApplicants: 2,
  existingApplicants: 1,
  issues: [],
};

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: vi.fn(async () => body) } as unknown as Response;
}

function deferredResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

function workdayFetch(handler: (url: string) => Promise<Response>) {
  return vi.fn((url: string, _init?: RequestInit) => {
    if (url.endsWith("/inspect"))
      return Promise.resolve(
        jsonResponse({
          columns: [],
          mapping: { req: 0, role: 1, location: 2 },
          rowCount: 1,
          warnings: [],
        })
      );
    if (url === "/api/rar-options")
      return Promise.resolve(jsonResponse({ roles: [], locations: [], statuses: [] }));
    if (url === "/api/workflow-options") return Promise.resolve(jsonResponse({ states: [] }));
    if (url === "/api/organisation/options") return Promise.resolve(jsonResponse(ownershipOptions));
    return handler(url);
  });
}

async function chooseCsv(wrapper: ReturnType<typeof mount>, csv: string) {
  const file = { size: csv.length, text: vi.fn(async () => csv) } as unknown as File;
  wrapper.getComponent({ name: "VFileInput" }).vm.$emit("update:modelValue", file);
  await flushPromises();
}

function button(wrapper: ReturnType<typeof mount>, label: string) {
  return wrapper.findAll("button").find((candidate) => candidate.text().includes(label));
}

describe("Workday import page", () => {
  it("is a standalone Workday page without export or historical tools", () => {
    session("admin");
    const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
    expect(wrapper.get("h1").text()).toBe("Workday import");
    expect(button(wrapper, "CSV template")).toBeDefined();
    expect(button(wrapper, "Export all data")).toBeUndefined();
    expect(wrapper.text()).not.toContain("Historical competency assessments");
  });
  it.each(["CSV template", "Check CSV"])(
    "ignores a stale %s event after Workday permission is revoked",
    async (label) => {
      vi.stubGlobal("fetch", vi.fn());
      const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
      await chooseCsv(wrapper, "csv");
      const action = button(wrapper, label)!;
      session("user");
      await action.trigger("click");
      await flushPromises();
      expect(fetch).not.toHaveBeenCalled();
    }
  );
  it.each(["selected file", "inspection", "confirmed preview"] as const)(
    "blocks stale handlers after permission revocation with a %s",
    async (phase) => {
      const fetchMock = workdayFetch(async () => jsonResponse(validPreview));
      vi.stubGlobal("fetch", fetchMock);
      const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
      await chooseCsv(wrapper, "csv");
      if (phase !== "selected file") {
        await button(wrapper, "Check CSV")!.trigger("click");
        await flushPromises();
        await selectOwnership(wrapper);
        if (phase === "confirmed preview")
          await button(wrapper, "Import new records")!.trigger("click");
      }
      fetchMock.mockClear();
      session("user");
      const handlers = wrapper.vm as unknown as {
        openWorkdayDialog(): void;
        previewWorkday(): Promise<void>;
        importWorkday(): Promise<void>;
      };
      handlers.openWorkdayDialog();
      await handlers.previewWorkday();
      await handlers.importWorkday();
      await flushPromises();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      session("recruiter");
      await flushPromises();
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      expect(wrapper.find(".confirm-stub").exists()).toBe(false);
      expect(button(wrapper, "Import new records")).toBeUndefined();
      wrapper.unmount();
    }
  );
  it.each(["file read", "inspection response"] as const)(
    "does not continue a pending %s into a POST after permission revocation",
    async (phase) => {
      const pending = deferredResponse();
      let finishRead!: (csv: string) => void;
      const read = new Promise<string>((resolve) => {
        finishRead = resolve;
      });
      const fetchMock = vi.fn((url: string) =>
        url.endsWith("/inspect")
          ? pending.promise
          : Promise.resolve(
              jsonResponse(
                url === "/api/rar-options"
                  ? { roles: [], locations: [], statuses: [] }
                  : url === "/api/workflow-options"
                    ? { states: [] }
                    : url === "/api/organisation/options"
                      ? ownershipOptions
                      : validPreview
              )
            )
      );
      vi.stubGlobal("fetch", fetchMock);
      const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
      wrapper
        .getComponent({ name: "VFileInput" })
        .vm.$emit("update:modelValue", { size: 3, text: () => read });
      await flushPromises();
      await button(wrapper, "Check CSV")!.trigger("click");
      if (phase === "inspection response") {
        finishRead("csv");
        await flushPromises();
      }
      fetchMock.mockClear();
      session("user");
      finishRead("csv");
      pending.resolve(
        jsonResponse({ columns: [], mapping: { req: 0 }, rowCount: 1, warnings: [] })
      );
      await flushPromises();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      wrapper.unmount();
    }
  );
  it("fetches explicit owner options and never enables a new-requisition import without ownership defaults", async () => {
    const fetch = workdayFetch(async () => jsonResponse(validPreview));
    vi.stubGlobal("fetch", fetch);
    session("recruiter");
    const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
    await chooseCsv(wrapper, "csv");
    await button(wrapper, "Check CSV")!.trigger("click");
    await flushPromises();
    expect(fetch).toHaveBeenCalledWith("/api/organisation/options");
    expect(
      wrapper.getComponent({ name: "WorkdayColumnMapping" }).props("ownershipOptions")
    ).toEqual(ownershipOptions);
    expect(button(wrapper, "Import new records")).toBeUndefined();
    expect(wrapper.text()).toContain("Choose ownership defaults and recheck");
    await selectOwnership(wrapper);
    expect(button(wrapper, "Import new records")).toBeDefined();
    expect(wrapper.get('[data-test="ownership-preview"]').text()).toContain("Morgan Manager");
  });
  beforeEach(() => {
    session("recruiter");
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

  it("opens a titled scrollable Workday dialog only after Check CSV, with mapping and preview inside", async () => {
    vi.stubGlobal(
      "fetch",
      workdayFetch(async () => jsonResponse(validPreview))
    );
    const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
    await chooseCsv(wrapper, "private raw csv");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(wrapper.findComponent({ name: "WorkdayColumnMapping" }).exists()).toBe(false);

    await button(wrapper, "Check CSV")!.trigger("click");
    const dialog = wrapper.get('[role="dialog"]');
    expect(dialog.attributes("aria-labelledby")).toBe("workday-dialog-title");
    expect(dialog.get("#workday-dialog-title").text()).toBe("Import from Workday");
    expect(dialog.get("#workday-dialog-title").classes()).toContain("text-wrap");
    expect(wrapper.getComponent({ name: "VDialog" }).props("scrollable")).not.toBeUndefined();
    await flushPromises();
    expect(dialog.find("workday-column-mapping-stub").exists()).toBe(true);
    expect(dialog.get("[data-test=import-preview]").text()).toContain("new requisitions");
    expect(dialog.find(".file-input-stub").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("private raw csv");
  });

  it.each([
    ["inspect", "cancel"],
    ["inspect", "dismiss"],
    ["preview", "cancel"],
    ["preview", "dismiss"],
  ] as const)(
    "invalidates a late %s after %s and reopens with the selected file and a fresh check",
    async (phase, close) => {
      const pending = deferredResponse();
      const inspected = { columns: [], mapping: { req: 0 }, rowCount: 1, warnings: [] };
      let delayed = false;
      const fetchMock = vi.fn((url: string) => {
        if (url.endsWith(`/${phase}`) && !delayed) {
          delayed = true;
          return pending.promise;
        }
        return Promise.resolve(
          jsonResponse(
            url.endsWith("/inspect")
              ? inspected
              : url === "/api/rar-options"
                ? { roles: [], locations: [], statuses: [] }
                : url === "/api/workflow-options"
                  ? { states: [] }
                  : url === "/api/organisation/options"
                    ? ownershipOptions
                    : validPreview
          )
        );
      });
      vi.stubGlobal("fetch", fetchMock);
      const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
      await chooseCsv(wrapper, "selected csv");
      const file = wrapper.getComponent({ name: "VFileInput" }).props("modelValue");
      await button(wrapper, "Check CSV")!.trigger("click");
      await flushPromises();
      if (close === "cancel") await button(wrapper, "Cancel")!.trigger("click");
      else wrapper.getComponent({ name: "VDialog" }).vm.$emit("update:modelValue", false);
      await flushPromises();
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      expect(wrapper.getComponent({ name: "VFileInput" }).props("modelValue")).toBe(file);
      expect(button(wrapper, "Check CSV")!.attributes("disabled")).toBeUndefined();

      await button(wrapper, "Check CSV")!.trigger("click");
      await flushPromises();
      expect(wrapper.get('[role="dialog"]').find("[data-test=import-preview]").exists()).toBe(true);
      expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/inspect"))).toHaveLength(2);
      pending.resolve(
        jsonResponse(
          phase === "inspect"
            ? { ...inspected, warnings: ["Obsolete inspection"] }
            : { ...validPreview, issues: [{ row: 2, message: "Obsolete preview" }] }
        )
      );
      await flushPromises();
      expect(wrapper.text()).not.toContain("Obsolete");
      expect(wrapper.find("[data-test=import-preview]").exists()).toBe(true);
      expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/preview"))).toHaveLength(
        phase === "inspect" ? 1 : 2
      );
    }
  );

  it.each(["inspect", "preview"] as const)(
    "shows %s loading and recoverable errors inside the dialog without clearing the file",
    async (phase) => {
      const pending = deferredResponse();
      let failed = false;
      const fetchMock = vi.fn((url: string) => {
        if (url.endsWith(`/${phase}`) && !failed) {
          failed = true;
          return pending.promise;
        }
        return Promise.resolve(
          jsonResponse(
            url.endsWith("/inspect")
              ? { columns: [], mapping: { req: 0 }, rowCount: 1, warnings: [] }
              : url === "/api/rar-options"
                ? { roles: [], locations: [], statuses: [] }
                : url === "/api/workflow-options"
                  ? { states: [] }
                  : url === "/api/organisation/options"
                    ? ownershipOptions
                    : validPreview
          )
        );
      });
      vi.stubGlobal("fetch", fetchMock);
      const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
      await chooseCsv(wrapper, "csv");
      const file = wrapper.getComponent({ name: "VFileInput" }).props("modelValue");
      await button(wrapper, "Check CSV")!.trigger("click");
      await flushPromises();
      expect(wrapper.get('[role="dialog"]').get('[role="status"]').text()).toBe("Checking CSV…");
      pending.resolve(jsonResponse({ error: "CSV check unavailable." }, false, 503));
      await flushPromises();
      expect(wrapper.get('[role="dialog"]').text()).toContain("CSV check unavailable.");
      expect(wrapper.find('[role="status"]').exists()).toBe(false);
      expect(button(wrapper, "Recheck CSV")!.attributes("disabled")).toBeUndefined();
      expect(wrapper.getComponent({ name: "VFileInput" }).props("modelValue")).toBe(file);
      await button(wrapper, "Recheck CSV")!.trigger("click");
      await flushPromises();
      expect(wrapper.get('[role="dialog"]').text()).not.toContain("CSV check unavailable.");
      expect(wrapper.find("[data-test=import-preview]").exists()).toBe(true);
    }
  );

  it("keeps review state when confirmation is cancelled and ignores a stale confirmation event", async () => {
    const fetchMock = workdayFetch(async () => jsonResponse(validPreview));
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
    await chooseCsv(wrapper, "csv");
    await button(wrapper, "Check CSV")!.trigger("click");
    await flushPromises();
    await selectOwnership(wrapper);
    await button(wrapper, "Import new records")!.trigger("click");
    await wrapper.get(".cancel-import").trigger("click");
    expect(wrapper.find(".confirm-stub").exists()).toBe(false);
    expect(wrapper.get('[role="dialog"]').find("[data-test=import-preview]").exists()).toBe(true);
    wrapper.getComponent({ name: "ConfirmDialog" }).vm.$emit("confirm");
    await flushPromises();
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(0);
  });

  it("prevents all dismissal while a confirmed import is pending and closes only after success", async () => {
    const pending = deferredResponse();
    const fetchMock = workdayFetch((url) =>
      url.endsWith("/import") ? pending.promise : Promise.resolve(jsonResponse(validPreview))
    );
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
    await chooseCsv(wrapper, "csv");
    await button(wrapper, "Check CSV")!.trigger("click");
    await flushPromises();
    await selectOwnership(wrapper);
    await button(wrapper, "Import new records")!.trigger("click");
    await wrapper.get(".confirm-import").trigger("click");
    await flushPromises();
    const confirmation = wrapper.getComponent({ name: "ConfirmDialog" });
    const dialog = wrapper.getComponent({ name: "VDialog" });
    expect(dialog.props("persistent")).toBe(true);
    expect(confirmation.props("persistent")).toBe(true);
    expect(confirmation.props("loading")).toBe(true);
    expect(button(wrapper, "Cancel")!.attributes("disabled")).toBeDefined();
    expect(button(wrapper, "Import new records")!.attributes("disabled")).toBeDefined();
    expect(button(wrapper, "Recheck CSV")!.attributes("disabled")).toBeDefined();
    dialog.vm.$emit("update:modelValue", false);
    confirmation.vm.$emit("update:modelValue", false);
    confirmation.vm.$emit("confirm");
    await flushPromises();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
    expect(wrapper.find(".confirm-stub").exists()).toBe(true);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/import"))).toHaveLength(1);
    pending.resolve(jsonResponse(validPreview, true, 201));
    await flushPromises();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(wrapper.find(".confirm-stub").exists()).toBe(false);
    expect(wrapper.getComponent({ name: "VFileInput" }).props("modelValue")).toBeNull();
    expect(wrapper.text()).toContain("Imported 1 requisition and 2 applicants");
  });

  it("invalidates an in-flight preview when mapping options change before rechecking", async () => {
    const pending = deferredResponse();
    let checks = 0;
    const fetchMock = workdayFetch(() =>
      ++checks === 1 ? pending.promise : Promise.resolve(jsonResponse(validPreview))
    );
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
    await chooseCsv(wrapper, "csv");
    await button(wrapper, "Check CSV")!.trigger("click");
    await flushPromises();
    const options = { mapping: { req: 2 }, defaults: { role: "Engineer" }, excludedRows: [] };
    wrapper.getComponent({ name: "WorkdayColumnMapping" }).vm.$emit("update:modelValue", options);
    await flushPromises();
    expect(button(wrapper, "Recheck CSV")!.attributes("disabled")).toBeUndefined();
    expect(wrapper.find('[role="status"]').exists()).toBe(false);
    expect(button(wrapper, "Import new records")).toBeUndefined();
    await button(wrapper, "Recheck CSV")!.trigger("click");
    await flushPromises();
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/data-transfer/workday/preview",
      expect.objectContaining({ body: JSON.stringify({ csv: "csv", options }) })
    );
    pending.resolve(
      jsonResponse({ ...validPreview, issues: [{ row: 2, message: "Obsolete options" }] })
    );
    await flushPromises();
    expect(wrapper.text()).not.toContain("Obsolete options");
    expect(wrapper.find("[data-test=import-preview]").exists()).toBe(true);
  });

  it.each([201, 400, 500])(
    "does not apply an obsolete import response (%i) to a newly selected file",
    async (status) => {
      const pending = deferredResponse();
      vi.stubGlobal(
        "fetch",
        workdayFetch((url) =>
          url.endsWith("/import") ? pending.promise : Promise.resolve(jsonResponse(validPreview))
        )
      );
      const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
      await chooseCsv(wrapper, "old csv");
      await button(wrapper, "Check CSV")!.trigger("click");
      await flushPromises();
      await selectOwnership(wrapper);
      await button(wrapper, "Import new records")!.trigger("click");
      await wrapper.get(".confirm-import").trigger("click");
      await chooseCsv(wrapper, "new csv");
      const file = wrapper.getComponent({ name: "VFileInput" }).props("modelValue");
      pending.resolve(
        jsonResponse(
          {
            ...validPreview,
            error: "Obsolete import failure",
            issues: status === 400 ? [{ row: 2, message: "Obsolete row" }] : [],
          },
          status === 201,
          status
        )
      );
      await flushPromises();
      expect(wrapper.getComponent({ name: "VFileInput" }).props("modelValue")).toBe(file);
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      expect(wrapper.text()).not.toContain("Imported 1 requisition");
      expect(wrapper.text()).not.toContain("Obsolete");
      expect(button(wrapper, "Check CSV")!.attributes("disabled")).toBeUndefined();
    }
  );

  it.each(["inspect", "preview"] as const)(
    "ignores late %s errors after closing and permits a clean retry",
    async (phase) => {
      const pending = deferredResponse();
      let delayed = false;
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string) => {
          if (url.endsWith(`/${phase}`) && !delayed) {
            delayed = true;
            return pending.promise;
          }
          return Promise.resolve(
            jsonResponse(
              url.endsWith("/inspect")
                ? { columns: [], mapping: { req: 0 }, rowCount: 1, warnings: [] }
                : url === "/api/rar-options"
                  ? { roles: [], locations: [], statuses: [] }
                  : url === "/api/workflow-options"
                    ? { states: [] }
                    : url === "/api/organisation/options"
                      ? ownershipOptions
                      : validPreview
            )
          );
        })
      );
      const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
      await chooseCsv(wrapper, "csv");
      await button(wrapper, "Check CSV")!.trigger("click");
      await flushPromises();
      await button(wrapper, "Cancel")!.trigger("click");
      pending.resolve(jsonResponse({ error: "Obsolete check failure" }, false, 503));
      await flushPromises();
      expect(wrapper.text()).not.toContain("Obsolete check failure");
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      await button(wrapper, "Check CSV")!.trigger("click");
      await flushPromises();
      expect(wrapper.get('[role="dialog"]').text()).not.toContain("Obsolete check failure");
      expect(wrapper.find("[data-test=import-preview]").exists()).toBe(true);
    }
  );

  it("discards a changed file's delayed preview and starts a fresh dialog for the replacement", async () => {
    const pending = deferredResponse();
    let checks = 0;
    const fetchMock = workdayFetch(() =>
      ++checks === 1 ? pending.promise : Promise.resolve(jsonResponse(validPreview))
    );
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
    await chooseCsv(wrapper, "old csv");
    await button(wrapper, "Check CSV")!.trigger("click");
    await flushPromises();
    await chooseCsv(wrapper, "replacement csv");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(button(wrapper, "Check CSV")!.attributes("disabled")).toBeUndefined();
    await button(wrapper, "Check CSV")!.trigger("click");
    await flushPromises();
    pending.resolve(
      jsonResponse({ ...validPreview, issues: [{ row: 2, message: "Obsolete file" }] })
    );
    await flushPromises();
    expect(wrapper.text()).not.toContain("Obsolete file");
    expect(wrapper.find("[data-test=import-preview]").exists()).toBe(true);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/data-transfer/workday/preview",
      expect.objectContaining({
        body: JSON.stringify({
          csv: "replacement csv",
          options: { mapping: { req: 0, role: 1, location: 2 }, defaults: {}, excludedRows: [] },
        }),
      })
    );
  });

  it("uses the real shared confirmation's persistent dialog without allowing its Cancel to dismiss a pending import", async () => {
    const pending = deferredResponse();
    vi.stubGlobal(
      "fetch",
      workdayFetch((url) =>
        url.endsWith("/import") ? pending.promise : Promise.resolve(jsonResponse(validPreview))
      )
    );
    const wrapper = mount(WorkdayImport, {
      global: { stubs: { ...STUBS, "confirm-dialog": false } },
    });
    await chooseCsv(wrapper, "csv");
    await button(wrapper, "Check CSV")!.trigger("click");
    await flushPromises();
    await selectOwnership(wrapper);
    await button(wrapper, "Import new records")!.trigger("click");
    await wrapper
      .findAll("button")
      .find((candidate) => candidate.text() === "Import")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.findAll('[role="dialog"]')).toHaveLength(2);
    expect(wrapper.findAllComponents({ name: "VDialog" }).at(-1)!.props("persistent")).toBe(true);
    await wrapper
      .findAll("button")
      .filter((candidate) => candidate.text() === "Cancel")
      .at(-1)!
      .trigger("click");
    expect(wrapper.findAll('[role="dialog"]')).toHaveLength(2);
    pending.resolve(jsonResponse(validPreview, true, 201));
    await flushPromises();
    expect(wrapper.findAll('[role="dialog"]')).toHaveLength(0);
  });

  it.each(["recruiter", "manager", "admin"] as const)(
    "previews the chosen CSV, confirms the import, and reports the result for %s",
    async (role) => {
      session(role);
      const fetchMock = workdayFetch((url: string) => {
        if (url.endsWith("/preview")) return Promise.resolve(jsonResponse(validPreview));
        if (url.endsWith("/import"))
          return Promise.resolve(
            jsonResponse(
              {
                requisitions: 2,
                applicants: 3,
                newRequisitions: 1,
                existingRequisitions: 1,
                newApplicants: 2,
                existingApplicants: 1,
              },
              true,
              201
            )
          );
        return Promise.resolve(jsonResponse({}, false, 404));
      });
      vi.stubGlobal("fetch", fetchMock);
      const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
      const csv = "Requisition ID,Role,Location\nREQ-1,Engineer,Adelaide";
      await chooseCsv(wrapper, csv);
      await button(wrapper, "Check CSV")!.trigger("click");
      await flushPromises();

      expect(wrapper.get("[data-test=import-preview]").text()).toContain("new requisitions");
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/data-transfer/workday/preview",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            csv,
            options: { mapping: { req: 0, role: 1, location: 2 }, defaults: {}, excludedRows: [] },
          }),
        })
      );
      await selectOwnership(wrapper);
      await button(wrapper, "Import new records")!.trigger("click");
      expect(wrapper.get(".confirm-stub").text()).toContain("Add 1 requisition and 2 applicants");
      await wrapper.get(".confirm-import").trigger("click");
      await flushPromises();
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/data-transfer/workday/import",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            csv,
            options: {
              mapping: { req: 0, role: 1, location: 2 },
              defaults: {},
              excludedRows: [],
              ownership,
            },
          }),
        })
      );
      expect(wrapper.text()).toContain("Imported 1 requisition and 2 applicants");
    }
  );

  it("shows row errors and offers no import action", async () => {
    vi.stubGlobal(
      "fetch",
      workdayFetch(async () =>
        jsonResponse({
          ...validPreview,
          newRequisitions: 0,
          newApplicants: 0,
          issues: [{ row: 2, message: "Unknown role." }],
        })
      )
    );
    const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
    await chooseCsv(wrapper, "csv");
    await button(wrapper, "Check CSV")!.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Row 2: Unknown role.");
    expect(wrapper.text()).toContain("Nothing has been imported.");
    expect(button(wrapper, "Import new records")).toBeUndefined();
  });

  it.each([
    [0, "0 CSV rows are explicitly excluded."],
    [1, "1 CSV row is explicitly excluded."],
    [2, "2 CSV rows are explicitly excluded."],
  ] as const)("uses correct exclusion wording for %i excluded rows", async (excluded, wording) => {
    vi.stubGlobal(
      "fetch",
      workdayFetch(async () =>
        jsonResponse({ ...validPreview, rows: { total: 3, included: 3 - excluded, excluded } })
      )
    );
    const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
    await chooseCsv(wrapper, "csv");
    await button(wrapper, "Check CSV")!.trigger("click");
    await flushPromises();
    await selectOwnership(wrapper);
    await button(wrapper, "Import new records")!.trigger("click");
    expect(wrapper.get(".confirm-stub").text()).toContain(wording);
  });

  it.each(["user", "recruiter", "manager", null] as const)(
    "hides sensitive backup controls for %s and retains only their permitted Workday handoff",
    (role) => {
      session(role);
      const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
      expect(button(wrapper, "Export all data")).toBeUndefined();
      expect(wrapper.text()).not.toContain("Export all nlistly data");
      expect(Boolean(button(wrapper, "CSV template"))).toBe(
        role === "recruiter" || role === "manager"
      );
    }
  );

  it("downloads the Workday CSV template as a blob", async () => {
    const fetchMock = vi.fn(
      async () => ({ ok: true, blob: async () => new Blob(["file"]) }) as Response
    );
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
    await button(wrapper, "CSV template")!.trigger("click");
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith("/api/data-transfer/workday/template");
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:export");
  });

  it("keeps an import failure in the confirmation dialog", async () => {
    vi.stubGlobal(
      "fetch",
      workdayFetch((url: string) =>
        Promise.resolve(
          url.endsWith("/preview")
            ? jsonResponse(validPreview)
            : jsonResponse({ error: "Database unavailable." }, false, 500)
        )
      )
    );
    const wrapper = mount(WorkdayImport, { global: { stubs: STUBS } });
    await chooseCsv(wrapper, "csv");
    await button(wrapper, "Check CSV")!.trigger("click");
    await flushPromises();
    await selectOwnership(wrapper);
    await button(wrapper, "Import new records")!.trigger("click");
    await wrapper.get(".confirm-import").trigger("click");
    await flushPromises();
    expect(wrapper.get(".confirm-stub").text()).toContain("Database unavailable.");
    await wrapper.get(".cancel-import").trigger("click");
    expect(wrapper.get('[role="dialog"]').find("[data-test=import-preview]").exists()).toBe(true);
    await selectOwnership(wrapper);
    await button(wrapper, "Import new records")!.trigger("click");
    expect(wrapper.get(".confirm-stub").text()).not.toContain("Database unavailable.");
  });
});

describe("Data transfer compatibility landing", () => {
  beforeEach(() => {
    useHistoricalImportAccess().reset();
  });
  afterEach(() => {
    clearSession();
    vi.unstubAllGlobals();
  });
  it("links historical import for a confirmed discipline lead without exposing other tools", async () => {
    session("user");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ employeeId: 1, disciplineIds: [4] }))
    );
    const wrapper = mount(DataTransferLanding, { global: { stubs: STUBS } });
    expect(wrapper.find('button[to="/data-transfer/historical-import"]').exists()).toBe(false);
    await flushPromises();
    expect(fetch).toHaveBeenCalledWith("/api/capability/context");
    expect(wrapper.find('button[to="/data-transfer/historical-import"]').exists()).toBe(true);
    expect(wrapper.find('button[to="/data-transfer/workday-import"]').exists()).toBe(false);
    expect(wrapper.find('button[to="/data-transfer/export"]').exists()).toBe(false);
  });
  it.each(["user", "recruiter", "manager", "admin", null] as const)(
    "only links permitted standalone tools for %s without mounting them",
    (role) => {
      session(role);
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const wrapper = mount(DataTransferLanding, { global: { stubs: STUBS } });
      expect(wrapper.find('button[to="/data-transfer/workday-import"]').exists()).toBe(
        role === "recruiter" || role === "manager" || role === "admin"
      );
      expect(wrapper.find('button[to="/data-transfer/export"]').exists()).toBe(role === "admin");
      expect(wrapper.find('button[to="/data-transfer/historical-import"]').exists()).toBe(
        role === "admin"
      );
      expect(wrapper.findComponent({ name: "VFileInput" }).exists()).toBe(false);
      expect(button(wrapper, "Export all data")).toBeUndefined();
      expect(fetchMock.mock.calls.every(([url]) => url === "/api/capability/context")).toBe(true);
    }
  );
});
