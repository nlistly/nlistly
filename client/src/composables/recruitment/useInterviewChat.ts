import { computed, onScopeDispose, ref, watch } from "vue";
import type { InterviewChatMessage, InterviewChatState } from "@nlistly/shared";
import { INTERVIEW_CHAT_MAX_LENGTH } from "@nlistly/shared";

export function useInterviewChat(interviewId: () => number, employeeId: () => number) {
  const messages = ref<InterviewChatMessage[]>([]);
  const lastReadMessageId = ref(0);
  const canSend = ref(false);
  const loading = ref(true);
  const error = ref("");
  const sendError = ref("");
  const draft = ref("");
  const sending = ref(false);
  const hasMore = ref(false);
  const unavailable = ref(false);
  const incomingVersion = ref(0);
  const remoteUnread = ref(0);
  const unreadCount = computed(() =>
    hasMore.value
      ? remoteUnread.value
      : messages.value.filter(
          (message) => message.employeeId !== employeeId() && message.id > lastReadMessageId.value
        ).length
  );
  let generation = 0;
  let cursor = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  let reading = false;
  let failures = 0;
  let pendingSend: { body: string; clientMessageId: string } | undefined;
  const controllers = new Set<AbortController>();

  function stopRequests() {
    if (timer) clearTimeout(timer);
    timer = undefined;
    for (const controller of controllers) controller.abort();
    controllers.clear();
  }
  function deny() {
    unavailable.value = true;
    canSend.value = false;
    messages.value = [];
    draft.value = "";
    pendingSend = undefined;
    hasMore.value = false;
    remoteUnread.value = 0;
    lastReadMessageId.value = 0;
    stopRequests();
    error.value = "Chat is no longer available. Your session or panel access may have changed.";
  }
  async function request(path: string, epoch: number, init?: RequestInit) {
    const controller = new AbortController();
    controllers.add(controller);
    // A hung request must not stop delivery forever. Aborting a send can leave
    // its outcome unknown; retries retain the same persisted deduplication ID.
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(`/api/interviews/${interviewId()}/chat${path}`, {
        ...init,
        signal: controller.signal,
        cache: "no-store",
        credentials: "same-origin",
      });
      const body: unknown = await response.json();
      if (epoch !== generation) return undefined;
      if ([401, 403, 404].includes(response.status)) {
        deny();
        return undefined;
      }
      if (!response.ok) {
        const failure = body as { error?: string; code?: string };
        if (failure.code === "chat_read_only") canSend.value = false;
        throw new Error(failure.error || "Chat request failed. Please retry.");
      }
      return body;
    } finally {
      clearTimeout(timeout);
      controllers.delete(controller);
    }
  }
  function merge(rows: InterviewChatMessage[]) {
    const byId = new Map(messages.value.map((message) => [message.id, message]));
    for (const message of rows) byId.set(message.id, message);
    messages.value = [...byId.values()].sort((a, b) => a.id - b.id);
  }
  async function poll() {
    if (polling || unavailable.value) return;
    if (timer) clearTimeout(timer);
    const epoch = generation;
    polling = true;
    try {
      const state = (await request(`?after=${cursor}`, epoch)) as InterviewChatState | undefined;
      if (!state || epoch !== generation) return;
      const known = new Set(messages.value.map((message) => message.id));
      const incoming = state.messages.some(
        (message) =>
          !known.has(message.id) &&
          message.employeeId !== employeeId() &&
          (!loading.value || message.id > state.lastReadMessageId)
      );
      merge(state.messages);
      cursor = state.messages.at(-1)?.id ?? cursor;
      lastReadMessageId.value = Math.max(lastReadMessageId.value, state.lastReadMessageId);
      remoteUnread.value = state.unreadCount;
      canSend.value = state.canSend;
      hasMore.value = state.hasMore;
      if (incoming) incomingVersion.value++;
      loading.value = false;
      error.value = "";
      failures = 0;
    } catch {
      if (epoch === generation && !unavailable.value) {
        error.value = "Chat disconnected. Reconnecting…";
        failures++;
      }
    } finally {
      if (epoch === generation) {
        polling = false;
        if (!unavailable.value)
          timer = setTimeout(
            () => void poll(),
            hasMore.value
              ? 0
              : failures
                ? Math.min(15000, 1000 * 2 ** Math.min(failures, 4))
                : document.hidden
                  ? 5000
                  : 1000
          );
      }
    }
  }
  async function send() {
    const body = draft.value.trim();
    if (
      !body ||
      body.length > INTERVIEW_CHAT_MAX_LENGTH ||
      sending.value ||
      !canSend.value ||
      unavailable.value
    )
      return;
    const epoch = generation;
    sending.value = true;
    sendError.value = "";
    if (!pendingSend || pendingSend.body !== body)
      pendingSend = { body, clientMessageId: crypto.randomUUID() };
    const payload = pendingSend;
    try {
      const message = (await request("", epoch, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })) as InterviewChatMessage | undefined;
      if (!message || epoch !== generation) return;
      merge([message]);
      pendingSend = undefined;
      if (draft.value.trim() === body) draft.value = "";
    } catch (failure) {
      if (epoch === generation && !unavailable.value)
        sendError.value =
          failure instanceof Error ? failure.message : "Unable to send. Please retry.";
    } finally {
      if (epoch === generation) sending.value = false;
    }
  }
  async function markRead() {
    const messageId = messages.value.at(-1)?.id;
    if (
      !messageId ||
      messageId <= lastReadMessageId.value ||
      reading ||
      hasMore.value ||
      unavailable.value
    )
      return;
    const epoch = generation;
    reading = true;
    try {
      const result = (await request("/read", epoch, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId }),
      })) as { lastReadMessageId: number } | undefined;
      if (result && epoch === generation)
        lastReadMessageId.value = Math.max(lastReadMessageId.value, result.lastReadMessageId);
    } catch {
    } finally {
      if (epoch === generation) reading = false;
    }
  }
  function resume() {
    if (!document.hidden) void poll();
  }
  watch(
    [interviewId, employeeId],
    () => {
      generation++;
      stopRequests();
      cursor = 0;
      polling = false;
      reading = false;
      failures = 0;
      messages.value = [];
      lastReadMessageId.value = 0;
      incomingVersion.value = 0;
      draft.value = "";
      error.value = "";
      sendError.value = "";
      pendingSend = undefined;
      loading.value = true;
      canSend.value = false;
      hasMore.value = false;
      unavailable.value = false;
      sending.value = false;
      void poll();
    },
    { immediate: true, flush: "sync" }
  );
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  onScopeDispose(() => {
    generation++;
    stopRequests();
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("online", resume);
  });
  return {
    messages,
    lastReadMessageId,
    canSend,
    loading,
    error,
    sendError,
    draft,
    sending,
    hasMore,
    unavailable,
    incomingVersion,
    unreadCount,
    send,
    markRead,
  };
}
