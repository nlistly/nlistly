import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, ref } from "vue";
import { flushPromises } from "@vue/test-utils";
import { useInterviewChat } from "@/composables/recruitment/useInterviewChat";
import type { InterviewChatMessage } from "@nlistly/shared";

const message = (id: number, employeeId = 2, interviewId = 12): InterviewChatMessage => ({
  id,
  employeeId,
  interviewId,
  senderName: "Alex Panel",
  body: `Message ${id}`,
  clientMessageId: crypto.randomUUID(),
  createdAt: "2026-11-15T00:00:00.000Z",
});
const state = (messages: InterviewChatMessage[] = [], overrides = {}) => ({
  messages,
  lastReadMessageId: 0,
  canSend: true,
  unreadCount: messages.length,
  hasMore: false,
  ...overrides,
});
const response = (body: unknown, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => body,
});
const scopes: ReturnType<typeof effectScope>[] = [];
function start() {
  const id = ref(12),
    employee = ref(1),
    scope = effectScope();
  scopes.push(scope);
  const chat = scope.run(() =>
    useInterviewChat(
      () => id.value,
      () => employee.value
    )
  )!;
  return { chat, id, employee, scope };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const scope of scopes.splice(0)) scope.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("interview chat delivery state", () => {
  it("polls incrementally without overlaps and merges own sends without advancing past unseen messages", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(state([message(1)])))
      .mockResolvedValueOnce(response(message(3, 1)))
      .mockResolvedValueOnce(response(state([message(2), message(3, 1)])));
    vi.stubGlobal("fetch", fetch);
    const { chat } = start();
    await flushPromises();
    expect(chat.unreadCount.value).toBe(1);
    chat.draft.value = "Message 3";
    await chat.send();
    await vi.advanceTimersByTimeAsync(1000);
    await flushPromises();
    expect(fetch.mock.calls[2]![0]).toBe("/api/interviews/12/chat?after=1");
    expect(chat.messages.value.map((row) => row.id)).toEqual([1, 2, 3]);
    expect(chat.unreadCount.value).toBe(2);
  });
  it("keeps a failed draft and retries with the same idempotency ID", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(state()))
      .mockRejectedValueOnce(new Error("Network lost"))
      .mockResolvedValueOnce(response(message(1, 1)));
    vi.stubGlobal("fetch", fetch);
    const { chat } = start();
    await flushPromises();
    chat.draft.value = "Please follow up";
    await chat.send();
    expect(chat.draft.value).toBe("Please follow up");
    expect(chat.sendError.value).toBeTruthy();
    await chat.send();
    expect(fetch.mock.calls[1]![1].body).toBe(fetch.mock.calls[2]![1].body);
    expect(chat.messages.value).toHaveLength(1);
    expect(chat.draft.value).toBe("");
  });
  it("fetches consecutive history batches immediately instead of dropping messages", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(state([message(1)], { hasMore: true })))
      .mockResolvedValueOnce(response(state([message(2)])));
    vi.stubGlobal("fetch", fetch);
    const { chat } = start();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(0);
    await flushPromises();
    expect(chat.messages.value.map((row) => row.id)).toEqual([1, 2]);
    expect(fetch.mock.calls[1]![0]).toBe("/api/interviews/12/chat?after=1");
  });
  it("persists read acknowledgements without a delayed poll regressing the read marker", async () => {
    const pending = deferred<ReturnType<typeof response>>();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(state([message(1)])))
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(response({ lastReadMessageId: 1 }));
    vi.stubGlobal("fetch", fetch);
    const { chat } = start();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(1000);
    await chat.markRead();
    expect(chat.unreadCount.value).toBe(0);
    pending.resolve(response(state([], { lastReadMessageId: 0 })));
    await flushPromises();
    expect(chat.lastReadMessageId.value).toBe(1);
    expect(chat.unreadCount.value).toBe(0);
  });
  it("does not overlap stalled polls, and cancels requests/timers on disposal", async () => {
    const pending = deferred<ReturnType<typeof response>>();
    const fetch = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => pending.promise);
    vi.stubGlobal("fetch", fetch);
    const { scope, chat } = start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetch).toHaveBeenCalledOnce();
    const signal = fetch.mock.calls[0]![1]!.signal as AbortSignal;
    scope.stop();
    expect(signal.aborted).toBe(true);
    pending.resolve(response(state([message(1)])));
    await flushPromises();
    await vi.advanceTimersByTimeAsync(20000);
    expect(fetch).toHaveBeenCalledOnce();
    expect(chat.messages.value).toEqual([]);
  });
  it.each([13, 12])("ignores late old data across interview A→B→%s", async (destination) => {
    const pending = deferred<ReturnType<typeof response>>();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(response(state()))
    );
    const { chat, id } = start();
    id.value = 13;
    id.value = destination;
    await flushPromises();
    pending.resolve(response(state([message(99)])));
    await flushPromises();
    expect(chat.messages.value).toEqual([]);
  });
  it("refuses sending after completion from another tab", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(state()))
      .mockResolvedValueOnce(response({ code: "chat_read_only", error: "Notes complete" }, 409));
    vi.stubGlobal("fetch", fetch);
    const { chat } = start();
    await flushPromises();
    chat.draft.value = "Too late";
    await chat.send();
    expect(chat.canSend.value).toBe(false);
    expect(chat.sendError.value).toBe("Notes complete");
    await chat.send();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("purges private history and unread badges when access is revoked during history catch-up", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(state([message(1)], { hasMore: true, unreadCount: 5 })))
      .mockResolvedValueOnce(response({ error: "Forbidden" }, 403));
    vi.stubGlobal("fetch", fetch);
    const { chat } = start();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(0);
    await flushPromises();
    expect(chat.messages.value).toEqual([]);
    expect(chat.unavailable.value).toBe(true);
    expect(chat.unreadCount.value).toBe(0);
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
