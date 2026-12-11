<template>
  <div>
    <page-header title="User" subtitle="Preferences and account options." />

    <v-sheet max-width="880">
      <v-tabs v-model="tab" color="primary">
        <v-tab value="appearance" prepend-icon="mdi-palette-outline">Appearance</v-tab>
        <v-tab value="availability" prepend-icon="mdi-calendar-account-outline">Availability</v-tab>
        <v-tab value="notifications" prepend-icon="mdi-bell-outline">Notifications</v-tab>
      </v-tabs>

      <v-window v-model="tab" class="mt-2">
        <v-window-item value="appearance">
          <v-card>
            <v-card-text>
              <v-select
                label="Theme"
                aria-label="Theme"
                :items="themeOptions"
                :model-value="theme.scheme.value"
                @update:model-value="pickTheme" />
              <v-btn-toggle
                v-if="theme.scheme.value === 'corporate'"
                :model-value="mode"
                mandatory
                color="primary"
                @update:model-value="pickMode">
                <v-btn value="light" :aria-label="'Use the light appearance'">
                  <v-icon class="me-2" icon="mdi-weather-sunny" />
                  Light
                </v-btn>
                <v-btn value="dark" :aria-label="'Use the dark appearance'">
                  <v-icon class="me-2" icon="mdi-weather-night" />
                  Dark
                </v-btn>
                <v-btn value="system" :aria-label="'Follow the device appearance'">
                  <v-icon class="me-2" icon="mdi-theme-light-dark" />
                  Follow device
                </v-btn>
              </v-btn-toggle>
            </v-card-text>
            <v-card-actions>
              <span class="text-body-medium">
                {{ status }}
              </span>
              <v-spacer />
            </v-card-actions>
          </v-card>
        </v-window-item>

        <v-window-item value="availability">
          <availability-settings />
        </v-window-item>
        <v-window-item value="notifications">
          <v-card v-if="canManageInduction" class="mb-4">
            <v-card-title>Induction email</v-card-title>
            <v-card-text>
              <v-switch
                label="Include my outstanding induction work in email digests"
                :model-value="inductionEmail"
                :disabled="inductionEmail === null || preferenceBusy"
                @update:model-value="saveInductionEmail" />
              <p>Applies when an administrator enables induction in the organisation digest.</p>
              <p v-if="preferenceError" role="alert">{{ preferenceError }}</p>
              <v-btn v-if="preferenceError && inductionEmail === null" @click="loadInductionEmail">
                Retry
              </v-btn>
            </v-card-text>
          </v-card>
          <notification-settings />
        </v-window-item>
      </v-window>
    </v-sheet>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { hasAccessPermission, type ThemeMode, type VuetiwatchThemeName } from "@nlistly/shared";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import PageHeader from "@/components/common/PageHeader.vue";
import AvailabilitySettings from "@/components/recruitment/AvailabilitySettings.vue";
import NotificationSettings from "@/components/platform/NotificationSettings.vue";
import { useTheme, themeOptions } from "@/composables/platform/useTheme";

const tab = ref<"appearance" | "availability" | "notifications">("appearance");
const { user, sessionRevision } = useCurrentUser();
const canManageInduction = computed(() =>
  hasAccessPermission(user.value?.role, "manage:induction", user.value?.specialistAssignments)
);
const inductionEmail = ref<boolean | null>(null);
const preferenceBusy = ref(false);
const preferenceError = ref("");
let preferenceRequest: AbortController | undefined;
async function readOrSaveInductionEmail(enabled?: boolean) {
  if (!canManageInduction.value || tab.value !== "notifications") return;
  preferenceRequest?.abort();
  const request = new AbortController();
  preferenceRequest = request;
  preferenceBusy.value = true;
  preferenceError.value = "";
  try {
    const response = await fetch("/api/induction/preferences/email", {
      signal: request.signal,
      ...(enabled === undefined
        ? {}
        : {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ enabled }),
          }),
    });
    if (!response.ok) throw new Error("Induction email preference unavailable");
    const result: unknown = await response.json();
    if (
      !result ||
      typeof result !== "object" ||
      !("enabled" in result) ||
      typeof result.enabled !== "boolean"
    )
      throw new Error("Invalid induction email preference");
    if (!request.signal.aborted) inductionEmail.value = result.enabled;
  } catch {
    if (!request.signal.aborted)
      preferenceError.value = "Unable to update induction email preferences.";
  } finally {
    if (!request.signal.aborted) preferenceBusy.value = false;
  }
}
const loadInductionEmail = () => readOrSaveInductionEmail();
function saveInductionEmail(enabled: boolean | null) {
  if (typeof enabled === "boolean" && !preferenceBusy.value) void readOrSaveInductionEmail(enabled);
}
watch(
  [tab, sessionRevision, canManageInduction],
  () => {
    preferenceRequest?.abort();
    inductionEmail.value = null;
    preferenceBusy.value = false;
    preferenceError.value = "";
  },
  { flush: "sync" }
);
// Session adoption updates the revision and account separately. Invalidate
// synchronously, then read only after both changes have settled.
watch([tab, sessionRevision, canManageInduction], () => void loadInductionEmail());
onBeforeUnmount(() => preferenceRequest?.abort());

// Bind the shared mode so account adoption and OS changes cannot leave a stale picker value.
const theme = useTheme();
const mode = theme.mode;

function pickTheme(value: "corporate" | VuetiwatchThemeName) {
  theme.setScheme(value);
  void autosave();
}

function pickMode(value: ThemeMode) {
  if (value === "light" || value === "dark" || value === "system") {
    theme.setMode(value);
    void autosave();
  }
}

const status = ref("Your theme is saved automatically.");
const statusClass = ref("text-medium-emphasis");
let saveRevision = 0;

// The choice is already applied locally; account-save failure must not roll it back.
async function autosave() {
  const revision = ++saveRevision;
  statusClass.value = "";
  status.value = "Saving…";
  const ok = await theme.saveToServer();
  if (revision !== saveRevision) return;
  if (ok) {
    statusClass.value = "";
    status.value = "Saved to your account.";
  } else {
    statusClass.value = "text-error";
    status.value = "Couldn't save to your account. Applied on this device for now.";
  }
}
</script>
