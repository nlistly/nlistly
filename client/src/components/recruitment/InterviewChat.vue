<template>
  <aside class="interview-chat" aria-label="Interview panel chat" @keydown.esc="minimise">
    <v-card elevation="5" rounded="lg" :class="{ 'chat-notify': notifying }">
      <v-btn
        ref="toggleButton"
        block
        variant="text"
        height="52"
        :color="unreadCount ? 'primary' : undefined"
        :aria-expanded="open"
        :aria-controls="panelId"
        :aria-label="`Panel chat${unreadCount ? `, ${unreadCount} unread messages` : ''}`"
        data-test="chat-toggle"
        @click="toggle">
        <v-icon start>mdi-chat-outline</v-icon>
        Panel chat
        <v-chip
          v-if="unreadCount"
          color="primary"
          size="small"
          class="ml-3"
          data-test="chat-unread">
          {{ unreadCount }} unread
        </v-chip>
        <v-icon end>{{ open ? "mdi-chevron-down" : "mdi-chevron-up" }}</v-icon>
      </v-btn>
      <div v-if="open" :id="panelId" class="chat-panel d-flex flex-column">
        <div class="px-4 pb-2 text-body-small text-medium-emphasis">
          Private · Only this interview's panel
        </div>
        <v-divider />
        <v-alert
          v-if="error"
          type="warning"
          density="compact"
          variant="tonal"
          class="ma-2"
          role="status">
          {{ error }}
        </v-alert>
        <div
          ref="scroller"
          class="chat-messages overflow-y-auto pa-3"
          role="log"
          aria-label="Panel messages"
          aria-live="polite"
          aria-relevant="additions"
          tabindex="0"
          @scroll="onScroll">
          <div v-if="loading" class="text-body-small text-medium-emphasis">Loading messages…</div>
          <div
            v-else-if="!messages.length && !unavailable"
            class="text-body-small text-medium-emphasis pa-2">
            No messages yet. Chat privately with the panel.
          </div>
          <div
            v-for="message in messages"
            :key="message.id"
            class="chat-message mb-3"
            :class="{ 'chat-message--own': message.employeeId === employeeId }"
            :data-message-id="message.id">
            <div class="text-body-small text-medium-emphasis mb-1">
              <strong>{{ message.employeeId === employeeId ? "You" : message.senderName }}</strong>
              <time
                :datetime="message.createdAt"
                :title="new Date(message.createdAt).toLocaleString()"
                class="ml-2">
                {{ time(message.createdAt) }}
              </time>
              <span
                v-if="message.employeeId !== employeeId && message.id > readBoundary"
                class="ml-2 text-primary">
                New
              </span>
            </div>
            <v-sheet
              rounded="lg"
              :color="message.employeeId === employeeId ? 'surface-variant' : undefined"
              border
              class="chat-body pa-3"
              :class="{
                'border-primary': message.employeeId !== employeeId && message.id > readBoundary,
              }">
              {{ message.body }}
            </v-sheet>
          </div>
        </div>
        <v-btn
          v-if="unreadCount && !atBottom"
          variant="tonal"
          color="primary"
          size="small"
          class="mx-3 mb-2"
          @click="jumpToLatest">
          {{ unreadCount }} unread · Jump to latest
        </v-btn>
        <v-divider />
        <div
          v-if="readOnly || (!canSend && !loading && !unavailable)"
          class="pa-3 text-body-small text-medium-emphasis"
          role="status">
          Your notes are complete. Chat is read-only.
        </div>
        <form v-else-if="!unavailable" class="pa-3" @submit.prevent="send">
          <v-alert
            v-if="sendError"
            type="error"
            variant="tonal"
            density="compact"
            class="mb-2"
            role="alert">
            {{ sendError }}
          </v-alert>
          <v-textarea
            v-model="draft"
            label="Message the panel"
            variant="outlined"
            density="compact"
            rows="2"
            max-rows="4"
            auto-grow
            no-resize
            :maxlength="INTERVIEW_CHAT_MAX_LENGTH"
            :counter="INTERVIEW_CHAT_MAX_LENGTH"
            :disabled="sending || !canSend || readOnly"
            hide-details="auto"
            @keydown="onComposeKeydown" />
          <div class="d-flex align-center justify-space-between mt-2 ga-2">
            <span class="text-body-small text-medium-emphasis">
              Enter to send · Shift+Enter for a new line
            </span>
            <v-btn
              type="submit"
              color="primary"
              variant="tonal"
              size="small"
              :loading="sending"
              :disabled="
                !draft.trim() || draft.length > INTERVIEW_CHAT_MAX_LENGTH || !canSend || readOnly
              "
              data-test="chat-send">
              Send
            </v-btn>
          </div>
        </form>
      </div>
    </v-card>
  </aside>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { INTERVIEW_CHAT_MAX_LENGTH } from "@nlistly/shared";
import { useInterviewChat } from "@/composables/recruitment/useInterviewChat";

const props = defineProps<{ interviewId: number; employeeId: number; readOnly?: boolean }>();
const {
  messages,
  lastReadMessageId,
  canSend,
  loading,
  error,
  sendError,
  draft,
  sending,
  unavailable,
  incomingVersion,
  unreadCount,
  send,
  markRead,
} = useInterviewChat(
  () => props.interviewId,
  () => props.employeeId
);
const open = ref(false);
const readBoundary = ref(0);
const atBottom = ref(true);
const notifying = ref(false);
const scroller = ref<HTMLElement>();
const toggleButton = ref<{ $el: HTMLElement }>();
const panelId = computed(() => `interview-chat-${props.interviewId}`);
let animationTimer: ReturnType<typeof setTimeout> | undefined;
function time(value: string) {
  return new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
async function acknowledge() {
  if (open.value && atBottom.value && !document.hidden && document.hasFocus()) await markRead();
}
async function jumpToLatest() {
  await nextTick();
  if (scroller.value) scroller.value.scrollTop = scroller.value.scrollHeight;
  atBottom.value = true;
  await acknowledge();
}
async function toggle() {
  open.value = !open.value;
  if (open.value) {
    readBoundary.value = lastReadMessageId.value;
    await jumpToLatest();
  }
}
function minimise() {
  open.value = false;
  toggleButton.value?.$el.focus();
}
function onScroll() {
  const element = scroller.value;
  if (element)
    atBottom.value = element.scrollHeight - element.scrollTop - element.clientHeight < 32;
  void acknowledge();
}
function onComposeKeydown(event: KeyboardEvent) {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!props.readOnly) void send();
  }
}
watch([() => props.interviewId, () => props.employeeId], () => {
  open.value = false;
  readBoundary.value = 0;
  notifying.value = false;
});
watch(
  [messages, lastReadMessageId],
  async () => {
    if (open.value && atBottom.value) await jumpToLatest();
  },
  { flush: "post" }
);
watch(incomingVersion, async (value) => {
  if (!value) return;
  notifying.value = false;
  await nextTick();
  notifying.value = true;
  if (animationTimer) clearTimeout(animationTimer);
  animationTimer = setTimeout(() => {
    notifying.value = false;
  }, 1200);
});
function onFocus() {
  void acknowledge();
}
window.addEventListener("focus", onFocus);
document.addEventListener("visibilitychange", onFocus);
onBeforeUnmount(() => {
  if (animationTimer) clearTimeout(animationTimer);
  window.removeEventListener("focus", onFocus);
  document.removeEventListener("visibilitychange", onFocus);
});
</script>

<style scoped>
.interview-chat {
  position: fixed;
  bottom: 24px;
  right: 24px;
  width: 370px;
  max-width: calc(100vw - 48px);
  z-index: 1100;
}
.chat-panel {
  max-height: min(620px, calc(100vh - 160px));
}
.chat-messages {
  height: 300px;
  min-height: 80px;
  overscroll-behavior: contain;
}
.chat-message {
  max-width: 92%;
}
.chat-message--own {
  margin-left: auto;
}
.chat-body {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.chat-notify {
  animation: chat-shake 300ms ease-in-out;
}
.chat-notify::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: rgb(var(--v-theme-primary));
  animation: chat-flash 1200ms ease-out both;
}
@keyframes chat-shake {
  0%,
  100% {
    transform: translateX(0);
  }
  25% {
    transform: translateX(-4px);
  }
  50% {
    transform: translateX(4px);
  }
  75% {
    transform: translateX(-2px);
  }
}
@keyframes chat-flash {
  from {
    opacity: 0.18;
  }
  to {
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .chat-notify,
  .chat-notify::after {
    animation: none;
  }
  .chat-notify::after {
    display: none;
  }
}
</style>
