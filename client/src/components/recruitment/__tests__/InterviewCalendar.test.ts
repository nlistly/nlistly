import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import InterviewCalendarDownload from "@/components/recruitment/InterviewCalendarDownload.vue";

const stubs = {
  "v-icon": true,
  "v-btn": { template: '<button v-bind="$attrs"><slot/></button>' },
  "v-alert": { template: "<div><slot/></div>" },
};
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const booking = {
  id: 12,
  scheduledAt: "2026-12-02T00:00:00Z",
  durationMinutes: 60,
  revision: 0,
  applicantName: "Taylor Applicant",
  roleName: "Engineer",
  interviewType: "technical",
  roomName: "A",
  locationName: "Adelaide",
  req: "REQ-1",
  rarId: 1,
  panel: [{ employeeId: 4, name: "Alex Staff", email: "alex@example.test" }],
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
type CalendarResponse = { ok: boolean; json: () => Promise<unknown> };
function downloads() {
  const filenames: string[] = [];
  const create = vi.fn(() => "blob:calendar");
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = vi.fn();
    }
  );
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    filenames.push(this.download);
  });
  return { create, click, filenames };
}
describe("calendar download action", () => {
  it("renders the Outlook action and refuses a disabled download", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { create, click } = downloads();
    const wrapper = mount(InterviewCalendarDownload, {
      props: { interviewId: 12, disabled: true },
      global: { stubs },
    });
    expect(wrapper.get("button").text()).toBe("Outlook");
    expect(wrapper.get("button").attributes("disabled")).toBeDefined();
    await wrapper.get("button").trigger("click");
    expect(fetch).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it("ignores repeated clicks while the current download is loading", async () => {
    const pending = deferred<CalendarResponse>();
    const fetch = vi.fn(() => pending.promise);
    vi.stubGlobal("fetch", fetch);
    const { create } = downloads();
    const wrapper = mount(InterviewCalendarDownload, {
      props: { interviewId: 12 },
      global: { stubs },
    });
    await wrapper.get("button").trigger("click");
    await wrapper.get("button").trigger("click");
    expect(fetch).toHaveBeenCalledOnce();
    pending.resolve({ ok: true, json: async () => booking });
    await flushPromises();
    expect(create).toHaveBeenCalledOnce();
    await new Promise((resolve) => setTimeout(resolve, 1));
  });
  it("fetches authenticated saved metadata and downloads a real calendar blob", async () => {
    const fetch = vi.fn(async () => ({ ok: true, json: async () => booking }));
    vi.stubGlobal("fetch", fetch);
    const create = vi.fn(() => "blob:calendar");
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = create;
        static revokeObjectURL = vi.fn();
      }
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const wrapper = mount(InterviewCalendarDownload, {
      props: { interviewId: 12 },
      global: { stubs },
    });
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(fetch).toHaveBeenCalledWith("/api/interviews/12/calendar");
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ type: "text/calendar;charset=utf-8" })
    );
    expect(click).toHaveBeenCalledOnce();
    await new Promise((resolve) => setTimeout(resolve, 1));
  });
  it.each([13, 12])("ignores a late calendar after switching A → B → %s", async (currentId) => {
    const pending = deferred<CalendarResponse>();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => pending.promise)
    );
    const { create, click } = downloads();
    const wrapper = mount(InterviewCalendarDownload, {
      props: { interviewId: 12 },
      global: { stubs },
    });
    await wrapper.get("button").trigger("click");
    await wrapper.setProps({ interviewId: 13 });
    await wrapper.setProps({ interviewId: currentId });
    pending.resolve({ ok: true, json: async () => booking });
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 1));
    expect(create).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });
  it.each([13, 12])("ignores a late failure after switching A → B → %s", async (currentId) => {
    const pending = deferred<CalendarResponse>();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => pending.promise)
    );
    const wrapper = mount(InterviewCalendarDownload, {
      props: { interviewId: 12 },
      global: { stubs },
    });
    await wrapper.get("button").trigger("click");
    await wrapper.setProps({ interviewId: 13 });
    await wrapper.setProps({ interviewId: currentId });
    pending.reject(new Error("Old interview failure"));
    await flushPromises();
    expect(console.error).not.toHaveBeenCalled();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Old interview failure");
  });
  it.each([13, 12])(
    "ignores an old HTTP error whose JSON body arrives after switching A → B → %s",
    async (currentId) => {
      const body = deferred<unknown>();
      const json = vi.fn(() => body.promise);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({ ok: false, json }))
      );
      const wrapper = mount(InterviewCalendarDownload, {
        props: { interviewId: 12 },
        global: { stubs },
      });
      await wrapper.get("button").trigger("click");
      await flushPromises();
      expect(json).toHaveBeenCalledOnce();
      await wrapper.setProps({ interviewId: 13 });
      await wrapper.setProps({ interviewId: currentId });
      body.resolve({ error: "Old booking is unavailable" });
      await flushPromises();
      expect(console.error).not.toHaveBeenCalled();
      expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    }
  );
  it("starts a fresh booking request and keeps it loading when the old request settles", async () => {
    const oldRequest = deferred<CalendarResponse>();
    const currentRequest = deferred<CalendarResponse>();
    const fetch = vi
      .fn()
      .mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(currentRequest.promise);
    vi.stubGlobal("fetch", fetch);
    const { create, filenames } = downloads();
    const wrapper = mount(InterviewCalendarDownload, {
      props: { interviewId: 12 },
      global: { stubs },
    });
    await wrapper.get("button").trigger("click");
    await wrapper.setProps({ interviewId: 13 });
    await wrapper.get("button").trigger("click");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith("/api/interviews/13/calendar");
    oldRequest.reject(new Error("Old interview failure"));
    await flushPromises();
    expect(wrapper.get("button").attributes("loading")).toBe("true");
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    currentRequest.resolve({ ok: true, json: async () => ({ ...booking, id: 13 }) });
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 1));
    expect(create).toHaveBeenCalledOnce();
    expect(filenames).toEqual(["nlistly-interview-13.ics"]);
    expect(wrapper.get("button").attributes("loading")).toBe("false");
  });
  it("does not download when an outstanding action's component has unmounted", async () => {
    const pending = deferred<CalendarResponse>();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => pending.promise)
    );
    const { create, click } = downloads();
    const wrapper = mount(InterviewCalendarDownload, {
      props: { interviewId: 12 },
      global: { stubs },
    });
    await wrapper.get("button").trigger("click");
    wrapper.unmount();
    pending.resolve({ ok: true, json: async () => booking });
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 1));
    expect(create).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });
  it("logs a permission failure without inline errors or a fake download", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, json: async () => ({ error: "Interview not found." }) }))
    );
    const { create, click } = downloads();
    const wrapper = mount(InterviewCalendarDownload, {
      props: { interviewId: 12 },
      global: { stubs },
    });
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(create).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      "Unable to download interview calendar.",
      expect.objectContaining({ message: "Interview not found." })
    );
    expect(wrapper.text()).toBe("Outlook");
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });
  it("logs duplicate panel mailboxes instead of downloading an ambiguous attendee list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          ...booking,
          panel: [
            booking.panel[0],
            { employeeId: 5, name: "Jordan Staff", email: " ALEX@EXAMPLE.TEST " },
          ],
        }),
      }))
    );
    const { create, click } = downloads();
    const wrapper = mount(InterviewCalendarDownload, {
      props: { interviewId: 12 },
      global: { stubs },
    });
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(create).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      "Unable to download interview calendar.",
      expect.objectContaining({
        message: expect.stringMatching(
          /Duplicate.*Alex Staff.*Jordan Staff.*No calendar was downloaded/
        ),
      })
    );
    expect(wrapper.text()).toBe("Outlook");
  });
  it("logs missing panel addresses instead of exporting a partial panel", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          ...booking,
          panel: [{ employeeId: 4, name: "Alex Staff", email: null }],
        }),
      }))
    );
    const { create, click } = downloads();
    const wrapper = mount(InterviewCalendarDownload, {
      props: { interviewId: 12 },
      global: { stubs },
    });
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(create).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      "Unable to download interview calendar.",
      expect.objectContaining({
        message: expect.stringMatching(/Alex Staff.*No calendar was downloaded/),
      })
    );
    expect(wrapper.text()).toBe("Outlook");
  });
  it("clears the loading state after a network error and allows a successful retry", async () => {
    const cause = new Error("Network unavailable");
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockRejectedValueOnce(cause)
        .mockResolvedValueOnce({ ok: true, json: async () => booking })
    );
    const { create, click } = downloads();
    const wrapper = mount(InterviewCalendarDownload, {
      props: { interviewId: 12 },
      global: { stubs },
    });
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      "Unable to download interview calendar.",
      cause
    );
    expect(wrapper.get("button").attributes("loading")).toBe("false");
    expect(create).not.toHaveBeenCalled();
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(create).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    expect(console.error).toHaveBeenCalledOnce();
    await new Promise((resolve) => setTimeout(resolve, 1));
  });
});
