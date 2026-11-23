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
          <notification-settings />
        </v-window-item>
      </v-window>
    </v-sheet>
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";
import type { ThemeMode, VuetiwatchThemeName } from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import AvailabilitySettings from "@/components/recruitment/AvailabilitySettings.vue";
import NotificationSettings from "@/components/platform/NotificationSettings.vue";
import { useTheme, themeOptions } from "@/composables/platform/useTheme";

const tab = ref<"appearance" | "availability" | "notifications">("appearance");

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
