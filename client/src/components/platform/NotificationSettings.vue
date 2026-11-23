<template>
  <v-card>
    <v-card-title tag="h2" class="text-wrap">Background notifications</v-card-title>
    <v-card-text>
      <p class="mb-4">
        Receive generic task alerts on this browser. Applicant names and evidence are not included
        in notifications. Your choices apply to this browser and your current sign-in, not every
        device.
      </p>
      <div role="status" aria-live="polite" class="mb-4">{{ status }}</div>
      <v-alert v-if="state.error" type="error" variant="tonal" role="alert" class="mb-4">
        {{ state.error }}
      </v-alert>
      <fieldset class="border-0 pa-0 mb-4" :disabled="controlsDisabled">
        <legend class="text-title-medium mb-2">Notify me about</legend>
        <v-checkbox
          v-for="event in pushEventOptions"
          :key="event.value"
          v-model="state.events"
          :value="event.value"
          :label="event.title"
          :disabled="controlsDisabled"
          multiple
          hide-details />
      </fieldset>
      <div class="d-flex flex-wrap ga-2">
        <v-btn
          v-if="state.phase === 'ready' && !state.subscribed"
          color="primary"
          :disabled="state.busy || !state.events.length"
          :loading="state.busy"
          @click="push.enable()">
          Enable notifications
        </v-btn>
        <v-btn
          v-if="state.phase === 'ready' && state.subscribed"
          color="primary"
          :disabled="state.busy || !state.events.length"
          :loading="state.busy"
          @click="push.save()">
          Save categories
        </v-btn>
        <v-btn
          v-if="state.subscribed"
          variant="outlined"
          :disabled="state.busy"
          @click="push.disable()">
          Disable notifications
        </v-btn>
        <v-btn
          v-if="state.phase !== 'loading'"
          variant="text"
          :disabled="state.busy"
          @click="push.load()">
          Check settings
        </v-btn>
      </div>
      <p class="mt-4">
        Opt-in ends when you sign out or your non-sliding 12-hour session expires. You must enable
        again after a new sign-in; existing browser permission does not renew your opt-in. Browser
        permission and the native subscription can remain after sign-out, but are never
        automatically bound to a new sign-in.
      </p>
      <p class="mt-2">
        Delivery requires HTTPS, an internet connection, browser permission and notifications
        enabled in your operating system. Browser background activity and do-not-disturb settings
        can delay or block delivery. Installation does not grant notification permission.
      </p>
    </v-card-text>
  </v-card>
  <v-card class="mt-4">
    <v-card-title tag="h2" class="text-wrap">Install Nlistly</v-card-title>
    <v-card-text>
      <p class="mb-4">
        Install Nlistly for an app window and a launcher shortcut. Nlistly does not work offline;
        private pages and files are not stored for offline use.
      </p>
      <p v-if="pwaState.installed" class="mb-4">Nlistly is running as an installed app.</p>
      <v-btn
        v-if="pwaState.installAvailable && !pwaState.installed"
        color="primary"
        prepend-icon="mdi-download-outline"
        class="mb-4"
        @click="installPwa()">
        Install Nlistly
      </v-btn>
      <p v-if="!pwaState.installed" class="mb-4">
        If no install button appears, use your browser's Install app or Add to Home Screen menu.
        Desktop Chrome and Edge offer an install icon in the address bar. On iPhone or iPad, use
        Safari's Share → Add to Home Screen, then open the installed app to enable notifications.
        Availability depends on your browser and device.
      </p>
      <v-alert v-if="pwaState.updateReady" type="info" variant="tonal" class="mb-4">
        An update is waiting. Save your drafts, then close all Nlistly tabs and app windows and
        reopen Nlistly to use it. Updates never force a reload of your work.
      </v-alert>
      <v-alert v-if="pwaState.error" type="error" variant="tonal" role="alert">
        {{ pwaState.error }}
      </v-alert>
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from "vue";
import { createBrowserPush, pushEventOptions, type PushPhase } from "@/lib/platform/browserPush";
import { usePushIdentity } from "@/composables/platform/usePushIdentity";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import { installPwa, pwaState } from "@/lib/platform/pwa";

const identity = usePushIdentity();
const { employeeId } = useCurrentUser();
const push = createBrowserPush(
  () => identity.value,
  () => employeeId.value
);
const state = push.state;
watch(
  identity,
  () => {
    void push.load();
  },
  { immediate: true }
);
onBeforeUnmount(push.dispose);
const controlsDisabled = computed(() => state.busy || state.phase !== "ready");
const status = computed(() => {
  const labels: Record<PushPhase, string> = {
    loading: "Checking notification settings…",
    ready: state.subscribed
      ? "Enabled for this browser and current sign-in."
      : "Not enabled for this browser and current sign-in.",
    insecure: "Notifications require a secure HTTPS connection.",
    unsupported:
      "This browser does not support background Web Push with cross-tab coordination (Web Locks). Try a supported browser or installed app.",
    "browser-denied":
      "Notifications are blocked in browser settings. Allow them there, then check settings again.",
    "server-disabled": "Background notifications are disabled by the server administrator.",
    "signed-out": "Sign in with an app-enabled employee account to manage notifications.",
    error: "Notification settings could not be verified.",
  };
  return state.busy && state.phase === "ready"
    ? "Verifying notification settings…"
    : labels[state.phase];
});
</script>
