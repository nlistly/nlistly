import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import type { EmployeeAvailability } from "@nlistly/shared";
import EmployeeAvailabilityDialog from "@/components/recruitment/EmployeeAvailabilityDialog.vue";
import WorkWeekCalendar from "@/components/recruitment/WorkWeekCalendar.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";

const SLOT_STUB = { template: "<div><slot /></div>" };
const STUBS = {
  "v-card": { template: '<div><slot name="title" /><slot /><slot name="actions" /></div>' },
  "v-card-text": SLOT_STUB,
  "v-card-actions": SLOT_STUB,
  "v-btn": { template: "<button><slot /></button>" },
  "v-dialog": { template: '<div v-if="$attrs.modelValue"><slot /></div>' },
};

const availability: EmployeeAvailability = {
  employeeId: 7,
  timeZone: "Australia/Adelaide",
  businessHours: { opensAt: "09:00:00", closesAt: "17:00:00" },
  slots: [
    { id: 1, weekday: 1, startTime: "09:00:00", endTime: "12:00:00" },
    { id: 2, weekday: 3, startTime: "13:00:00", endTime: "15:00:00" },
  ],
};

const employee = { id: 7, firstName: "Ada", lastName: "Lovelace" };

function mountDialog(props: { modelValue?: boolean; employee?: typeof employee | null } = {}) {
  return mount(EmployeeAvailabilityDialog, {
    props: { modelValue: true, employee, ...props },
    global: {
      stubs: STUBS,
      components: { WorkWeekCalendar },
    },
  });
}

beforeEach(() => {
  clearSession();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("EmployeeAvailabilityDialog", () => {
  it("ignores a late response for the previously opened employee", async () => {
    let finishOld!: (value: { ok: boolean; json: () => Promise<EmployeeAvailability> }) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        url.includes("/7/")
          ? new Promise((resolve) => {
              finishOld = resolve;
            })
          : Promise.resolve({
              ok: true,
              json: async () => ({ ...availability, employeeId: 9, slots: [] }),
            })
      )
    );
    const wrapper = mountDialog();
    await wrapper.setProps({ employee: { id: 9, firstName: "Ben", lastName: "Ortiz" } });
    await flushPromises();
    expect(wrapper.text()).toContain("No availability nominated yet.");
    finishOld({ ok: true, json: async () => availability });
    await flushPromises();
    expect(wrapper.text()).toContain("Ben Ortiz");
    expect(wrapper.text()).toContain("No availability nominated yet.");
    expect(wrapper.text()).not.toContain("2 nominated windows");
  });
  it("fetches the opened employee's availability and draws the shared grid", async () => {
    const fetchMock = vi.fn<(url: string) => Pick<Response, "ok" | "status" | "json">>(() => ({
      ok: true,
      status: 200,
      json: async () => availability,
    }));
    vi.stubGlobal("fetch", fetchMock);

    const wrapper = mountDialog();
    await flushPromises();

    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "/api/employees/7/availability",
    ]);
    expect(wrapper.find(".calendar-grid").exists()).toBe(true);
    expect(wrapper.find('[data-test="calendar-hour-head"]').text()).toBe("Australia/Adelaide");
    expect(wrapper.text()).toContain("2 nominated windows");
  });

  it("draws the whole work day even when the employee nominated one narrow window", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => ({
        ok: true,
        status: 200,
        json: async () => ({
          ...availability,
          businessHours: { opensAt: "08:30:00", closesAt: "17:30:00" },
          slots: [{ id: 1, weekday: 1, startTime: "10:00:00", endTime: "14:00:00" }],
        }),
      }))
    );
    const wrapper = mountDialog();
    await flushPromises();
    const rows = wrapper.findAll(".calendar-grid tbody tr");
    expect(rows).toHaveLength(10);
    expect(rows[0]!.find('[data-test="calendar-hour-head"]').text()).toBe("08:00");
    expect(rows.at(-1)!.find('[data-test="calendar-hour-head"]').text()).toBe("17:00");
    expect(wrapper.findAll(".calendar-cell--plenty")).toHaveLength(4);
  });

  it("says the default zone is used when the employee has no location", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => ({
        ok: true,
        status: 200,
        json: async () => ({ ...availability, timeZone: null }),
      }))
    );
    const wrapper = mountDialog();
    await flushPromises();
    expect(wrapper.text()).toContain(
      "No location is set on their employee record, so the default zone is used"
    );
    expect(wrapper.find('[data-test="calendar-hour-head"]').text()).toBe("Australia/Adelaide");
  });

  it("says so when the employee has nominated nothing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => ({ ok: true, status: 200, json: async () => ({ ...availability, slots: [] }) }))
    );
    const wrapper = mountDialog();
    await flushPromises();
    expect(wrapper.find(".calendar-grid").exists()).toBe(false);
    expect(wrapper.text()).toContain("No availability nominated yet.");
  });

  it("reports a failed read instead of drawing an empty week", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => ({
        ok: false,
        status: 500,
        json: async () => ({ error: "Employee not found." }),
      }))
    );
    const wrapper = mountDialog();
    await flushPromises();
    expect(wrapper.text()).toContain("Employee not found.");
    expect(wrapper.find(".calendar-grid").exists()).toBe(false);
  });

  it("fetches nothing while the dialog is closed", async () => {
    const fetchMock = vi.fn(() => ({ ok: true, status: 200, json: async () => availability }));
    vi.stubGlobal("fetch", fetchMock);
    mountDialog({ modelValue: false });
    await flushPromises();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not offer cell clicks: a view cannot book anything", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => ({ ok: true, status: 200, json: async () => availability }))
    );
    const wrapper = mountDialog();
    await flushPromises();
    expect(wrapper.find(".calendar--clickable").exists()).toBe(false);
    const cell = wrapper.find(".calendar-grid tbody td");
    await cell.trigger("click");
    expect(wrapper.emitted("pick")).toBeUndefined();
  });

  it("re-reads the right employee when a different one is opened", async () => {
    const fetchMock = vi.fn<(url: string) => Pick<Response, "ok" | "status" | "json">>(() => ({
      ok: true,
      status: 200,
      json: async () => availability,
    }));
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = mountDialog({ employee: { id: 7, firstName: "Ada", lastName: "Lovelace" } });
    await flushPromises();
    await wrapper.setProps({ employee: { id: 9, firstName: "Ben", lastName: "Ortiz" } });
    await flushPromises();
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls).toEqual(["/api/employees/7/availability", "/api/employees/9/availability"]);
  });
});
