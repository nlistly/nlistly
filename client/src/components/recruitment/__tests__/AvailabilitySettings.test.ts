import { describe, it, expect, vi, afterEach } from "vitest";
import { mount, flushPromises, type VueWrapper } from "@vue/test-utils";
import type { EmployeeAvailability } from "@nlistly/shared";
import AvailabilitySettings from "@/components/recruitment/AvailabilitySettings.vue";
import WorkWeekCalendar from "@/components/recruitment/WorkWeekCalendar.vue";

const SLOT_STUB = { template: "<div><slot /></div>" };
const STUBS = {
  "loading-indicator": true,
  "notice-message": { props: ["type"], template: '<div class="notice-stub"><slot /></div>' },
  "v-card": { template: '<div><slot name="title" /><slot name="append" /><slot /></div>' },
  "v-card-text": SLOT_STUB,
  "v-card-actions": SLOT_STUB,
  "v-spacer": true,
  "v-btn": {
    props: ["disabled"],
    template: '<button type="button" :disabled="disabled"><slot /></button>',
  },
};

type Call = { url: string; method: string; body: unknown };

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: () => Promise.resolve(body) });
}

async function mountPage(
  responseWeek: EmployeeAvailability = week(),
  put: (body: unknown) => Promise<unknown> = () => jsonResponse(responseWeek)
) {
  const calls: Call[] = [];
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === "/api/me/availability" && method === "GET") return jsonResponse(responseWeek);
    if (url === "/api/me/availability" && method === "PUT") return put(calls.at(-1)?.body);
    return jsonResponse({ error: "unexpected" }, false, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  const wrapper = mount(AvailabilitySettings, {
    global: { stubs: STUBS, components: { WorkWeekCalendar } },
  });
  await flushPromises();
  await flushPromises();
  return { wrapper, calls };
}

function week(over: Partial<EmployeeAvailability> = {}): EmployeeAvailability {
  return {
    employeeId: 1,
    timeZone: "Australia/Adelaide",
    businessHours: { opensAt: "09:00:00", closesAt: "17:00:00" },
    slots: [],
    ...over,
  };
}

function mondayDate(): string {
  const now = new Date();
  const monday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - ((now.getDay() + 6) % 7)
  );
  const month = String(monday.getMonth() + 1).padStart(2, "0");
  const day = String(monday.getDate()).padStart(2, "0");
  return `${monday.getFullYear()}-${month}-${day}`;
}

async function clickHour(wrapper: VueWrapper, date: string, hour: string) {
  const cell = wrapper
    .findAll(".calendar-grid tbody td")
    .find((td) => td.attributes("title")?.startsWith(`${hour}:`));
  if (!cell) throw new Error(`no cell for ${hour}`);
  await cell.trigger("click");
  await flushPromises();
}

function saveButton(wrapper: VueWrapper) {
  const match = wrapper.findAll("button").find((button) => button.text() === "Save");
  if (!match) throw new Error("No Save button");
  return match;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Availability settings - the work-week editor", () => {
  it("draws the grid over the location's business hours, in their zone", async () => {
    const { wrapper } = await mountPage(week());
    expect(wrapper.findAll(".calendar-grid tbody tr")).toHaveLength(8);
    expect(wrapper.find('[data-test="calendar-hour-head"]').text()).toBe("Australia/Adelaide");
    expect(wrapper.findComponent(WorkWeekCalendar).props("hours")).toEqual(
      expect.arrayContaining(["09:00", "16:00"])
    );
  });

  it("falls back to a standard working day when the person has no location", async () => {
    const { wrapper } = await mountPage(week({ timeZone: null, businessHours: null }));
    expect(wrapper.findAll(".calendar-grid tbody tr")).toHaveLength(8);
    expect(wrapper.find('[data-test="calendar-hour-head"]').text()).toBe("Australia/Adelaide");
    expect(wrapper.findComponent(WorkWeekCalendar).props("hours")).toEqual(
      expect.arrayContaining(["09:00", "16:00"])
    );
  });

  it("starts with the saved week already picked", async () => {
    const { wrapper } = await mountPage(
      week({ slots: [{ id: 1, weekday: 2, startTime: "09:00:00", endTime: "11:00:00" }] })
    );
    expect(wrapper.findAll(".calendar-cell--plenty")).toHaveLength(2);
  });

  it("a half-hour slot adopts as the hours it touches, so a re-save cannot lose it", async () => {
    const { wrapper } = await mountPage(
      week({ slots: [{ id: 1, weekday: 1, startTime: "09:30:00", endTime: "11:30:00" }] })
    );
    expect(wrapper.findAll(".calendar-cell--plenty")).toHaveLength(3);
  });

  it("clicks nominate hours, and Save merges them into whole-hour slots", async () => {
    const { wrapper, calls } = await mountPage();
    const monday = mondayDate();
    await clickHour(wrapper, monday, "09:00");
    await clickHour(wrapper, monday, "10:00");
    await clickHour(wrapper, monday, "10:00");
    await clickHour(wrapper, monday, "13:00");

    await saveButton(wrapper).trigger("click");
    await flushPromises();

    const put = calls.find((call) => call.method === "PUT");
    expect(put?.body).toEqual({
      slots: [
        { weekday: 1, startTime: "09:00:00", endTime: "10:00:00" },
        { weekday: 1, startTime: "13:00:00", endTime: "14:00:00" },
      ],
    });
    expect(wrapper.text()).toContain("Saved.");
  });

  it("clearing every picked hour saves an empty week", async () => {
    const { wrapper, calls } = await mountPage(
      week({ slots: [{ id: 1, weekday: 1, startTime: "09:00:00", endTime: "10:00:00" }] })
    );
    await clickHour(wrapper, mondayDate(), "09:00");
    await saveButton(wrapper).trigger("click");
    await flushPromises();
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({ slots: [] });
  });

  it("reports a failed save without losing the week on screen", async () => {
    const { wrapper } = await mountPage();
    await clickHour(wrapper, mondayDate(), "09:00");

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === "PUT")
          return jsonResponse({ error: "Database unavailable." }, false, 500);
        return jsonResponse(week());
      })
    );
    await saveButton(wrapper).trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Database unavailable.");
    expect(wrapper.findAll(".calendar-cell--plenty")).toHaveLength(1);
  });

  it("the grid is clickable but never navigational: no week stepper", async () => {
    const { wrapper } = await mountPage();
    expect(wrapper.find(".calendar--clickable").exists()).toBe(true);
    expect(wrapper.find("button[aria-label='Next week']").exists()).toBe(false);
  });

  it("reports a failure to load instead of showing a grid", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        jsonResponse({ error: "No person record is linked to this account." }, false, 409)
      )
    );
    const wrapper = mount(AvailabilitySettings, {
      global: { stubs: STUBS, components: { WorkWeekCalendar } },
    });
    await flushPromises();
    await flushPromises();
    expect(wrapper.find(".notice-stub").text()).toContain("No person record");
    expect(wrapper.findComponent(WorkWeekCalendar).exists()).toBe(false);
    expect(wrapper.findAll("button").some((button) => button.text() === "Save")).toBe(false);
  });
});
