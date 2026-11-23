<template>
  <v-app>
    <v-app-bar v-if="!checkingInstallation && !needsSetup">
      <v-app-bar-nav-icon
        v-if="sessionState === 'signed-in'"
        aria-label="Open navigation menu"
        @click="drawer = !drawer" />
      <router-link to="/" class="app-bar-brand" aria-label="nlistly - go home">
        <img
          :src="'/favicon.svg'"
          width="32"
          height="32"
          alt="nlistly logo"
          class="app-bar-brand-icon" />
        <span>
          <span class="app-bar-brand-name">nlistly</span>
          <span class="app-bar-brand-sub">Workforce Recruitment</span>
        </span>
      </router-link>
      <v-spacer />
      <v-btn
        v-if="sessionState === 'signed-in'"
        aria-label="Provide feedback"
        prepend-icon="mdi-message-text-outline"
        variant="text"
        @click="openFeedback">
        Feedback
      </v-btn>
    </v-app-bar>
    <v-navigation-drawer
      v-if="!checkingInstallation && !needsSetup && sessionState === 'signed-in'"
      v-model="drawer"
      temporary
      width="280">
      <v-list v-model:opened="openedMenuGroups" nav open-strategy="multiple">
        <MenuItems :items="navigation" @navigate="drawer = false" />
      </v-list>
      <template #append>
        <div class="px-3 pb-3 text-body-small text-medium-emphasis text-right mb-2">
          v{{ appVersion }}
        </div>
        <div v-if="user" class="px-3 pb-3">
          <div class="d-flex align-center ga-2">
            <v-list-item
              class="flex-grow-1"
              :aria-label="`Open user page for ${user.firstName} ${user.lastName}`"
              @click="goToUserPage">
              <template #prepend>
                <v-avatar color="primary" size="36">{{ initials }}</v-avatar>
              </template>
              {{ user.firstName }} {{ user.lastName }}
            </v-list-item>
            <v-btn icon="mdi-logout" variant="text" aria-label="Sign out" @click="logout" />
          </div>
        </div>
      </template>
    </v-navigation-drawer>
    <FeedbackDialog
      v-if="sessionState === 'signed-in' && feedbackContext && showFeedback"
      v-model="showFeedback"
      :context="feedbackContext"
      @submitted="showFeedbackSuccess = true" />
    <v-snackbar v-model="showFeedbackSuccess" color="success" :timeout="5000">
      <span role="status">
        <v-icon class="mr-2">mdi-party-popper</v-icon>
        Your feedback was submitted!
      </span>
      <template #actions>
        <v-btn
          variant="text"
          aria-label="Dismiss feedback notification"
          @click="showFeedbackSuccess = false">
          Dismiss
        </v-btn>
      </template>
    </v-snackbar>
    <v-main scrollable>
      <loading-indicator v-if="checkingInstallation" />
      <setup v-else-if="needsSetup" />
      <loading-indicator v-else-if="isCheckingSession" />
      <v-container class="py-12" max-width="600" v-else-if="accessError">
        <v-card class="py-8 px-6 text-center">
          <h1 class="text-headline-large mb-2">No app access</h1>
          <p class="text-body-large" v-if="user?.employeeId && user?.role == null">
            Your account is logged in and linked to an employee, but application access has not been
            granted or has been revoked. Contact your administrator for help.
          </p>
          <p class="text-body-large" v-else>
            Your account is logged in, but there's no nlistly employee profile linked to it. Contact
            your administrator if you think that's a mistake.
          </p>
          <v-btn
            aria-label="Log out"
            variant="tonal"
            color="secondary"
            class="mt-6"
            @click="logoutFromAccessError">
            Log out
          </v-btn>
        </v-card>
      </v-container>
      <v-container v-else class="py-6" fluid>
        <router-view />
      </v-container>
    </v-main>
  </v-app>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { visibleMenu, type VisibleMenuNode } from "@nlistly/shared";
import MenuItems from "@/components/platform/MenuItems.vue";
import FeedbackDialog from "@/components/platform/FeedbackDialog.vue";
import type { FeedbackContext } from "@/lib/platform/feedback";
import { useMenuSettings } from "@/composables/platform/useMenuSettings";
import { useCurrentUser, clearSession, accessError } from "@/composables/platform/useCurrentUser";
import { useTheme } from "@/composables/platform/useTheme";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import Setup from "@/pages/platform/Setup.vue";
import { useInstallation } from "@/composables/platform/useInstallation";
import { useCapabilityPageAccess } from "@/composables/capability/useCapabilityPageAccess";
import { usePushIdentity } from "@/composables/platform/usePushIdentity";
import {
  cleanupPushForSignOut,
  clearPushNotifications,
  invalidatePushOperations,
} from "@/lib/platform/browserPush";

const router = useRouter();
const route = useRoute();

const { user, can, getMe, sessionState } = useCurrentUser();
const pushIdentity = usePushIdentity();
watch(
  pushIdentity,
  (identity) => {
    invalidatePushOperations();
    if (identity !== null) void clearPushNotifications(() => pushIdentity.value === identity);
  },
  { immediate: true }
);
const { state: installationState, ensureStatus } = useInstallation();
const capabilityAccess = useCapabilityPageAccess();
watch(
  [
    () => installationState.value,
    () => sessionState.value,
    () => user.value?.username,
    () => user.value?.employeeId,
    () => user.value?.role,
  ],
  () => {
    if (installationState.value !== "ready" || sessionState.value !== "signed-in")
      capabilityAccess.reset();
    else void capabilityAccess.ensure(user.value);
  },
  { immediate: true }
);

const checkingInstallation = computed(() => installationState.value === null);
const needsSetup = computed(
  () =>
    !checkingInstallation.value && (installationState.value !== "ready" || route.path === "/setup")
);
const isCheckingSession = ref(true);
onMounted(() => {
  void ensureStatus();
});
watch(
  [checkingInstallation, needsSetup],
  async ([checking, setup]) => {
    isCheckingSession.value = true;
    if (checking || setup) return;
    await getMe();
    isCheckingSession.value = false;
  },
  { immediate: true }
);

const appVersion = import.meta.env.VITE_APP_VERSION;
const drawer = ref(false);
const menu = useMenuSettings();
watch(
  () =>
    installationState.value === "ready" && sessionState.value === "signed-in"
      ? user.value?.username
      : null,
  (username) => {
    menu.reset();
    if (username) void menu.load().catch(() => {});
  },
  { immediate: true }
);
watch(drawer, (open) => {
  if (open) {
    void menu.load().catch(() => {});
    void capabilityAccess.refresh(user.value);
  }
});
const navigation = computed(() =>
  visibleMenu(menu.settings.value, (page) => {
    if (page.id === "capability-team") return capabilityAccess.allowed.value.team;
    if (page.id === "capability-discipline" || page.permission === "import:historical-assessments")
      return capabilityAccess.allowed.value.discipline;
    return !page.permission || can(page.permission);
  })
);
const openedMenuGroups = ref<string[]>([]);
const defaultOpenedMenuGroups = computed(() => {
  function collect(items: VisibleMenuNode[]): string[] {
    return items.flatMap((item) => [
      ...(!item.to && item.expanded ? [item.id] : []),
      ...collect(item.children),
    ]);
  }
  return collect(navigation.value);
});

watch(
  () =>
    JSON.stringify([
      user.value?.username,
      menu.settings.value.version,
      defaultOpenedMenuGroups.value,
    ]),
  () => {
    openedMenuGroups.value = [...defaultOpenedMenuGroups.value];
  },
  { immediate: true }
);
const initials = computed(
  () =>
    ((user.value?.firstName?.[0] ?? "") + (user.value?.lastName?.[0] ?? "")).toUpperCase() || "?"
);

function cleanupPushBeforeLogout() {
  const leaving = pushIdentity.value;
  invalidatePushOperations();
  if (leaving !== null) void cleanupPushForSignOut(() => pushIdentity.value === leaving);
}
async function logoutFromAccessError() {
  cleanupPushBeforeLogout();
  await fetch("/api/auth/logout", { method: "POST" });
  clearSession();
  void router.replace("/login");
}
async function logout() {
  drawer.value = false;
  cleanupPushBeforeLogout();
  await fetch("/api/auth/logout", { method: "POST" });
  clearSession();
  void router.replace("/login");
}

const theme = useTheme();
const showFeedback = ref(false);
const showFeedbackSuccess = ref(false);
const feedbackContext = ref<FeedbackContext | null>(null);
function openFeedback() {
  if (!user.value || sessionState.value !== "signed-in") return;
  feedbackContext.value = {
    name: `${user.value.firstName} ${user.value.lastName}`,
    pagePath: route.path,
    themeName: theme.themeName.value,
    themeMode: theme.mode.value,
  };
  showFeedback.value = true;
}
watch(
  () => user.value?.username,
  () => {
    showFeedback.value = false;
    showFeedbackSuccess.value = false;
    feedbackContext.value = null;
  }
);
watch(theme.themeName, (name) => document.documentElement.setAttribute("data-theme", name), {
  immediate: true,
});

let preferenceAdopted = false;

watch(
  () => user.value,
  (me) => {
    if (!me) {
      preferenceAdopted = false;
      return;
    }
    if (preferenceAdopted) return;
    preferenceAdopted = true;
    theme.applyServerPreference({ scheme: me.preferredScheme, mode: me.preferredMode });
  },
  { immediate: true }
);
function goToUserPage() {
  drawer.value = false;
  void router.push("/user");
}
</script>

<style>
.app-bar-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-left: 8px;
  cursor: pointer;
  text-decoration: none;
  color: inherit;
}

.app-bar-brand-icon {
  display: block;
  flex-shrink: 0;
}

.app-bar-brand-name {
  font-family:
    "Inter",
    system-ui,
    -apple-system,
    "Segoe UI",
    Roboto,
    sans-serif;
  font-size: 1.15rem;
  font-weight: 700;
  letter-spacing: 0.02em;
  display: block;
  line-height: 1.15;
}

.app-bar-brand-sub {
  font-size: 0.62rem;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  display: block;
}
</style>
