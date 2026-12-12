<template>
  <v-dialog
    ref="dialog"
    v-model="open"
    class="record-detail-drawer"
    content-class="ma-0 bg-surface"
    location="right"
    width="600"
    max-width="100%"
    height="100%"
    max-height="100%"
    :opacity="0.45"
    transition="record-detail-slide"
    :aria-label="title"
    @focusin="rememberControl"
    @after-enter="emit('after-enter')">
    <header class="d-flex align-center ga-3 px-5 py-4 border-b">
      <slot name="heading">
        <h2 class="text-title-large font-weight-bold text-break">{{ title }}</h2>
      </slot>
      <v-btn
        icon="mdi-close"
        size="small"
        variant="text"
        class="ms-auto flex-shrink-0"
        :aria-label="closeLabel"
        @click="open = false" />
    </header>
    <div class="flex-grow-1 overflow-y-auto pa-4">
      <slot />
    </div>
  </v-dialog>
</template>

<script setup lang="ts">
import { nextTick, useTemplateRef, watch } from "vue";

defineProps<{ title: string; closeLabel: string }>();
const open = defineModel<boolean>({ required: true });
const emit = defineEmits<{ "after-enter": [] }>();
const dialog = useTemplateRef("dialog");

// The activator is a different table row for each record.
let opener: HTMLElement | null = null;
let lastControl: HTMLElement | null = null;
watch(open, async (visible) => {
  if (visible) {
    lastControl = null;
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  } else {
    await nextTick();
    if (!open.value && opener?.isConnected) opener.focus({ preventScroll: true });
  }
});

function rememberControl(event: FocusEvent) {
  if (event.target instanceof HTMLElement && event.target !== dialog.value?.contentEl) {
    lastControl = event.target;
  }
}

// A child editor can remove or disable the action that opened it after saving.
watch(
  () => dialog.value?.globalTop,
  (top, wasTop) => {
    const panel = dialog.value?.contentEl;
    if (!open.value || !top || wasTop !== false || !panel || panel.contains(document.activeElement))
      return;
    const target =
      lastControl && panel.contains(lastControl) && !lastControl.matches(":disabled")
        ? lastControl
        : panel.querySelector("button");
    target?.focus({ preventScroll: true });
  }
);
</script>

<style>
.record-detail-slide-enter-active,
.record-detail-slide-leave-active {
  transition: transform 260ms cubic-bezier(0.22, 0.61, 0.36, 1);
}

.record-detail-slide-enter-from,
.record-detail-slide-leave-to {
  transform: translateX(100%);
}

@media (prefers-reduced-motion: reduce) {
  .record-detail-slide-enter-active,
  .record-detail-slide-leave-active {
    transition: none;
  }
}
</style>
