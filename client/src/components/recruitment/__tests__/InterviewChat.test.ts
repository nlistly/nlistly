import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import InterviewChat from "@/components/recruitment/InterviewChat.vue";

const slot = { template: "<div><slot /></div>" };
const stubs = {
  "v-card": slot,
  "v-sheet": slot,
  "v-alert": slot,
  "v-chip": slot,
  "v-divider": true,
  "v-icon": true,
  "v-btn": { template: '<button v-bind="$attrs"><slot /></button>' },
  "v-textarea": {
    props: ["modelValue"],
    template:
      '<textarea :value="modelValue" v-bind="$attrs" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
};
const wrappers: VueWrapper[] = [];
const incoming = {
  id: 1,
  interviewId: 12,
  employeeId: 2,
  senderName: "Alex Panel",
  body: "<script>alert(1)</script>\nFollow up",
  createdAt: "2026-11-15T00:00:00.000Z",
  clientMessageId: "00000000-0000-4000-8000-000000000001",
};
const state = (rows = [incoming]) => ({
  messages: rows,
  lastReadMessageId: 0,
  unreadCount: rows.length,
  canSend: true,
  hasMore: false,
});
const response = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
function start(readOnly = false) {
  const wrapper = mount(InterviewChat, {
    props: { interviewId: 12, employeeId: 1, readOnly },
    global: { stubs },
  });
  wrappers.push(wrapper);
  return wrapper;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
});
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("floating panel chat", () => {
  it("keeps incoming messages unread while collapsed, safely renders text and acknowledges on opening", async () => {
    const fetch = vi.fn(async (url: string) =>
      response(url.endsWith("/read") ? { lastReadMessageId: 1 } : state())
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = start();
    await flushPromises();
    expect(wrapper.get("[data-test=chat-unread]").text()).toBe("1 unread");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(wrapper.find(".chat-notify").exists()).toBe(true);
    await wrapper.get("[data-test=chat-toggle]").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("<script>alert(1)</script>");
    expect(wrapper.find("script").exists()).toBe(false);
    expect(wrapper.find("[data-test=chat-unread]").exists()).toBe(false);
    expect(fetch.mock.calls[1]![0]).toBe("/api/interviews/12/chat/read");
  });
  it("does not mark messages read while hidden or unfocused, and catches up on focus", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const fetch = vi.fn(async (url: string) =>
      response(url.endsWith("/read") ? { lastReadMessageId: 1 } : state())
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = start();
    await flushPromises();
    await wrapper.get("[data-test=chat-toggle]").trigger("click");
    await flushPromises();
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    await flushPromises();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each([true, false])(
    "renders read-only chat after completion from props=%s or refreshed server state",
    async (readOnly) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response({ ...state(), canSend: readOnly }))
      );
      const wrapper = start(readOnly);
      await flushPromises();
      await wrapper.get("[data-test=chat-toggle]").trigger("click");
      expect(wrapper.text()).toContain("Chat is read-only");
      expect(wrapper.find("textarea").exists()).toBe(false);
      expect(wrapper.find("form").exists()).toBe(false);
    }
  );
  it("sends on Enter but preserves Shift+Enter and IME composition", async () => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/read")) return response({ lastReadMessageId: 1 });
      if (init?.method === "POST" && !url.endsWith("/read"))
        return response({ ...incoming, employeeId: 1, body: "My follow-up" });
      return response(state([]));
    });
    vi.stubGlobal("fetch", fetch);
    const wrapper = start();
    await flushPromises();
    await wrapper.get("[data-test=chat-toggle]").trigger("click");
    const input = wrapper.get("textarea");
    await input.setValue("My follow-up");
    await input.trigger("keydown", { key: "Enter", shiftKey: true });
    await input.trigger("keydown", { key: "Enter", isComposing: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.text()).toContain("My follow-up");
    const writes = fetch.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes).toHaveLength(2);
    expect(JSON.parse(writes[0]![1]!.body as string).body).toBe("My follow-up");
  });
});
