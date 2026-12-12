<template>
  <loading-indicator v-if="sessionState !== 'signed-in'" />

  <v-card v-else-if="user" class="mb-8 px-8 d-flex flex-column">
    <h2 class="text-display-medium font-weight-bold pa-0 mt-4 mb-1">
      Welcome back,
      <span class="text-primary">{{ user.firstName }}</span>
    </h2>
    <p class="text-body-large text-medium-emphasis pa-0 mt-0 mb-4">
      Here's what needs your attention.
    </p>
  </v-card>

  <notice-message type="error" v-if="actionsError">{{ actionsError }}</notice-message>

  <div v-if="sessionState === 'signed-in' && actionsLoaded && !actionsError" class="mb-8">
    <v-row v-if="actionGroups.length" data-test="home-workspace">
      <v-col cols="12" md="4" lg="3" class="home-action-column">
        <v-card>
          <nav aria-label="Home actions">
            <v-list
              nav
              density="comfortable"
              bg-color="transparent"
              role="presentation"
              tabindex="-1">
              <section v-for="group in actionGroups" :key="group.label" :aria-label="group.label">
                <v-list-subheader tag="h2" class="font-weight-bold">
                  {{ group.label }}
                </v-list-subheader>
                <v-list-item
                  v-for="action in group.actions"
                  :key="action.id"
                  tag="button"
                  type="button"
                  role="button"
                  tabindex="0"
                  color="primary"
                  class="home-action w-100 text-start py-3"
                  :active="selectedActionId === action.id"
                  :prepend-icon="action.icon"
                  :title="action.label"
                  :aria-label="`${action.label}: ${action.count} awaiting your action`"
                  :aria-pressed="selectedActionId === action.id"
                  aria-controls="home-action-detail"
                  @click="selectAction(action.id)">
                  <template #append>
                    <v-chip
                      :key="action.count"
                      size="small"
                      color="amber"
                      variant="flat"
                      class="home-action-count--pending font-weight-bold"
                      aria-hidden="true">
                      {{ action.count }}
                    </v-chip>
                  </template>
                </v-list-item>
              </section>
            </v-list>
          </nav>
        </v-card>
      </v-col>

      <v-col cols="12" md="8" lg="9" class="home-action-column">
        <v-card>
          <section
            id="home-action-detail"
            data-test="home-action-detail"
            :aria-labelledby="selectedAction ? 'home-action-title' : 'home-action-prompt'"
            :aria-busy="selectedAction ? !!itemsLoading[selectedAction.id] : false">
            <template v-if="selectedAction">
              <h3 id="home-action-title" class="text-title-large pa-4">
                {{ selectedAction.label }}
              </h3>
              <v-card-text>
                <HomeActionDetailTable
                  v-if="selectedSummaryAction"
                  :title="`${selectedSummaryAction.count} awaiting your action`"
                  :headers="summaryHeaders"
                  :items="selectedSummaryAction.queues"
                  item-value="id">
                  <template #item="{ item }">
                    <tr>
                      <td>{{ item.label }}</td>
                      <td>{{ item.count }}</td>
                      <td>
                        <v-btn
                          size="small"
                          color="primary"
                          variant="tonal"
                          prepend-icon="mdi-arrow-right"
                          :to="summaryDestination(item.id)"
                          role="link"
                          :aria-label="`${item.label}: ${item.count} awaiting your action`">
                          Open
                        </v-btn>
                      </td>
                    </tr>
                  </template>
                </HomeActionDetailTable>
                <div v-else-if="itemsLoading[selectedAction.id]" class="py-4" role="status">
                  <v-progress-circular color="primary" indeterminate />
                  <span class="ml-3">Loading task list…</span>
                </div>
                <action-items-table
                  v-else
                  :key="selectedAction.id"
                  :action="selectedAction"
                  context="visible"
                  :loading="false"
                  :error-message="itemsError[selectedAction.id] || null"
                  :items="items[selectedAction.id] ?? null" />
              </v-card-text>
            </template>
            <v-card-text v-else class="py-12 text-center">
              <v-icon icon="mdi-cursor-default-click-outline" size="40" class="mb-3" />
              <h3 id="home-action-prompt" class="text-title-large mb-2">Choose an action</h3>
              <p class="text-body-medium text-medium-emphasis">
                Choose a category to see its details.
              </p>
            </v-card-text>
          </section>
        </v-card>
      </v-col>
    </v-row>
    <action-items-empty-state
      v-else
      tag="section"
      aria-labelledby="home-empty-title"
      message-id="home-empty-title" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import { useHomeActions } from "@/composables/home/useHomeActions";
import {
  capabilityHomeActions,
  capabilityHomeDestination,
  graduateEnrolmentAction,
  graduatePlacementAction,
  graduateUpcomingRotationsAction,
  adminHomeDestination,
} from "@nlistly/shared";
import type { HomeAction, HomeActionItemsResponse } from "@nlistly/shared";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ActionItemsTable from "@/components/home/ActionItemsTable.vue";
import ActionItemsEmptyState from "@/components/home/ActionItemsEmptyState.vue";
import HomeActionDetailTable from "@/components/home/HomeActionDetailTable.vue";

const { user, getMe, sessionState } = useCurrentUser();
const router = useRouter();
const route = useRoute();
// Each identity owns a fresh role-gated count and lazy detail cache.
// Only a successful count read may show a caught-up state.
const {
  actions,
  loaded: actionsLoaded,
  error: actionsError,
  load: loadActions,
  reset: resetActions,
} = useHomeActions();

let generation = 0;

const selectedActionId = ref<string | null>(null);
const activeActions = computed(() => actions.value.filter((action) => action.count > 0));
const summaryHeaders = [
  { title: "Queue", key: "label" },
  { title: "Awaiting", key: "count" },
  { title: "Action", key: "action", sortable: false, fixed: "end" as const },
];
const capabilitySections = [
  {
    id: "capability-development",
    label: "Due development items",
    icon: capabilityHomeActions.dueSoon.icon,
    definitions: [
      capabilityHomeActions.overdue,
      capabilityHomeActions.dueSoon,
      capabilityHomeActions.proposals,
    ],
  },
  {
    id: "capability-incomplete-reviews",
    label: "Incomplete reviews",
    icon: capabilityHomeActions.selfAssessments.icon,
    definitions: [capabilityHomeActions.selfAssessments],
  },
  {
    id: "capability-reviews-to-assess",
    label: "Reviews to assess",
    icon: capabilityHomeActions.reviews.icon,
    definitions: [capabilityHomeActions.reviews, capabilityHomeActions.decisions],
  },
  {
    id: "capability-role-interest-updates",
    label: "Role interest updates",
    icon: capabilityHomeActions.interests.icon,
    definitions: [capabilityHomeActions.interests],
  },
];
const capabilityActions = computed(() =>
  capabilitySections
    .map((section) => {
      const queues = activeActions.value.filter((action) =>
        section.definitions.some((definition) => definition.id === action.id)
      );
      return {
        ...section,
        minRole: "user" as const,
        count: queues.reduce((total, action) => total + action.count, 0),
        queues,
      };
    })
    .filter((action) => action.queues.length)
);
const administrationActions = computed(() => {
  if (user.value?.role !== "admin") return [];
  const queues = activeActions.value.filter((action) => adminHomeDestination(action.id));
  if (!queues.length) return [];
  return [
    {
      id: "admin-submissions",
      label: "Pending submissions",
      icon: "mdi-inbox-arrow-down-outline",
      minRole: "admin" as const,
      count: queues.reduce((total, action) => total + action.count, 0),
      queues,
    },
  ];
});
const graduateActionIds = new Set<string>([
  graduateEnrolmentAction.id,
  graduatePlacementAction.id,
  graduateUpcomingRotationsAction.id,
]);
const actionGroups = computed<{ label: string; actions: HomeAction[] }[]>(() => {
  const recruitment = activeActions.value.filter(
    (action) =>
      action.id !== "induction-work" &&
      !graduateActionIds.has(action.id) &&
      !capabilityHomeDestination(action.id) &&
      !adminHomeDestination(action.id)
  );
  return [
    {
      label: "Graduates",
      actions: activeActions.value.filter((action) => graduateActionIds.has(action.id)),
    },
    {
      label: "Induction",
      actions: activeActions.value.filter((action) => action.id === "induction-work"),
    },
    { label: "Recruitment", actions: recruitment },
    { label: "Capability", actions: capabilityActions.value },
    { label: "Administration", actions: administrationActions.value },
  ].filter((group) => group.actions.length);
});
const navigationActions = computed(() => actionGroups.value.flatMap((group) => group.actions));
const selectedAction = computed(() =>
  navigationActions.value.find((action) => action.id === selectedActionId.value)
);
const summaryActions = computed(() => [...capabilityActions.value, ...administrationActions.value]);
const selectedSummaryAction = computed(() =>
  summaryActions.value.find((action) => action.id === selectedActionId.value)
);
function summaryDestination(id: string): string | undefined {
  return (
    capabilityHomeDestination(id) ??
    (user.value?.role === "admin" ? adminHomeDestination(id) : undefined)
  );
}

// Only the selected item queue is read; switching preserves its cache.
const items = ref<Record<string, HomeActionItemsResponse["items"]>>({});
const itemsLoading = ref<Record<string, boolean>>({});
const itemsError = ref<Record<string, string>>({});

async function loadItems(id: string): Promise<void> {
  if (items.value[id] !== undefined || itemsLoading.value[id] || !actionsLoaded.value) return;
  const request = generation;
  itemsLoading.value = { ...itemsLoading.value, [id]: true };
  itemsError.value = { ...itemsError.value, [id]: "" };
  try {
    const response = await fetch(`/api/home-actions/${id}/items`);
    if (request !== generation) return;
    if (response.status === 403 || response.status === 404) {
      itemsError.value = {
        ...itemsError.value,
        [id]: "You don't have access to that list.",
      };
      return;
    }
    if (!response.ok) {
      itemsError.value = { ...itemsError.value, [id]: "Unable to load this list." };
      return;
    }
    const data = (await response.json()) as HomeActionItemsResponse;
    if (request !== generation) return;
    items.value = { ...items.value, [id]: data.items };
  } catch {
    if (request === generation)
      itemsError.value = { ...itemsError.value, [id]: "Unable to load this list." };
  } finally {
    if (request === generation) itemsLoading.value = { ...itemsLoading.value, [id]: false };
  }
}

function selectAction(id: string): void {
  if (selectedActionId.value === id) {
    if (!selectedSummaryAction.value) void loadItems(id);
    return;
  }
  void router.push({ path: route.path, query: route.query, hash: `#${id}` });
}

function invalidate(): void {
  ++generation;
  resetActions();
  selectedActionId.value = null;
  items.value = {};
  itemsLoading.value = {};
  itemsError.value = {};
}

async function reload(): Promise<void> {
  invalidate();
  const request = generation;
  if (
    sessionState.value !== "signed-in" ||
    !user.value?.role ||
    !user.value.firstName ||
    !Number.isSafeInteger(user.value.employeeId) ||
    (user.value.employeeId ?? 0) < 1 ||
    route.path !== "/"
  )
    return;
  await loadActions();
  if (request === generation && actionsLoaded.value) selectFromHash();
}

function selectFromHash(): void {
  if (!actionsLoaded.value) return;
  const id = route.hash.slice(1);
  const next = id
    ? (navigationActions.value.find((action) => action.id === id) ??
      summaryActions.value.find((action) => action.queues.some((queue) => queue.id === id)))
    : navigationActions.value[0];
  selectedActionId.value = next?.id ?? null;
  if (selectedActionId.value && !selectedSummaryAction.value)
    void loadItems(selectedActionId.value);
}

// Invalidate synchronously, before a stale promise continuation can commit.
watch(
  [
    () => route.path,
    () => sessionState.value,
    () => user.value,
    () => user.value?.employeeId,
    () => user.value?.role,
  ],
  () => {
    void reload();
  },
  { immediate: true, flush: "sync" }
);
watch(() => route.hash, selectFromHash);
onBeforeUnmount(invalidate);

onMounted(async () => {
  try {
    const me = await getMe();
    if (!me) {
      // Redirect only a definitive denial; unknown sessions remain fail-closed and loading.
      if (sessionState.value === "signed-out") {
        void router.replace("/login");
      }
      return;
    }
  } catch {
    // Session failures must not expose action data.
  }
});
</script>

<style scoped>
.home-action-column {
  min-width: 0;
}

.home-action :deep(.v-list-item-title) {
  white-space: normal;
  overflow-wrap: anywhere;
}

@media (prefers-reduced-motion: no-preference) {
  .home-action-count--pending {
    animation: home-action-bounce 1.8s ease-in-out infinite;
  }

  .home-action:hover .home-action-count--pending,
  .home-action:focus-visible .home-action-count--pending {
    animation-play-state: paused;
  }
}

@keyframes home-action-bounce {
  0%,
  20%,
  60%,
  100% {
    transform: translateY(0);
  }
  35% {
    transform: translateY(-7px);
  }
  45% {
    transform: translateY(1px);
  }
  52% {
    transform: translateY(-3px);
  }
}
</style>
