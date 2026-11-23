<template>
  <p class="text-body-medium text-medium-emphasis mb-4">
    Manage one shared skills catalogue and its categories, such as Programming languages. Employees
    use these same skills for both held skills and interests they want to develop. Catalogue
    administration does not grant access to employee profiles. Archive vocabulary instead of
    deleting historical links.
  </p>
  <notice-message v-if="!current" type="info">
    Current settings administration authority is required. Unsaved text is retained.
  </notice-message>
  <notice-message v-if="error" type="error">{{ error }}</notice-message>
  <loading-indicator v-if="loading" />
  <template v-if="data">
    <v-card data-test="admin-skills-catalogue">
      <template #title>Skills catalogue</template>
      <template #append>
        <v-btn color="primary" :disabled="busy || !current" @click="openItem()">
          Add catalogue entry
        </v-btn>
      </template>
      <v-card-text>
        <v-row density="compact">
          <v-col cols="12" md="6">
            <v-text-field
              v-model="search"
              label="Search catalogue"
              density="compact"
              variant="outlined"
              clearable />
          </v-col>
          <v-col cols="12" sm="6" md="3">
            <v-autocomplete
              v-model="categoryId"
              :items="categories"
              item-title="name"
              item-value="id"
              label="Catalogue category"
              density="compact"
              variant="outlined" />
          </v-col>
          <v-col cols="12" sm="6" md="3">
            <v-select
              v-model="status"
              :items="statuses"
              label="Catalogue status"
              density="compact"
              variant="outlined" />
          </v-col>
        </v-row>
        <div class="d-flex align-center justify-space-between flex-wrap ga-2">
          <p class="text-body-medium text-medium-emphasis">
            Showing {{ visibleItems.length }} of {{ data.items.length }} catalogue entries
          </p>
          <v-btn size="small" variant="text" @click="clearFilters">Clear catalogue filters</v-btn>
        </div>
      </v-card-text>
      <v-data-table
        :headers="itemHeaders"
        :items="visibleItems"
        :sort-by="[{ key: 'name', order: 'asc' }]"
        :items-per-page="10"
        item-value="id">
        <template #item="{ item }">
          <tr>
            <td>{{ item.name }}</td>
            <td>{{ item.categoryName }}</td>
            <td>{{ item.description }}</td>
            <td>
              <v-chip size="small" :color="item.available ? 'success' : undefined">
                {{ item.available ? "Active" : "Archived" }}
              </v-chip>
            </td>
            <td>
              <v-btn
                size="small"
                variant="text"
                :disabled="busy || !current"
                :aria-label="`Edit entry ${item.name}`"
                @click="openItem(item)">
                Edit
              </v-btn>
            </td>
          </tr>
        </template>
        <template #no-data>
          <div class="pa-6 text-center">
            <p>No catalogue entries match these filters.</p>
            <v-btn variant="text" @click="clearFilters">Clear catalogue filters</v-btn>
          </div>
        </template>
      </v-data-table>
    </v-card>
    <v-card class="mt-6" data-test="admin-skill-categories">
      <template #title>Categories</template>
      <template #append>
        <v-btn color="primary" :disabled="busy || !current" @click="openCategory()">
          Add category
        </v-btn>
      </template>
      <v-card-text>
        <v-row density="compact">
          <v-col cols="12" sm="8">
            <v-text-field
              v-model="categorySearch"
              label="Search categories"
              clearable
              density="compact"
              variant="outlined" />
          </v-col>
          <v-col cols="12" sm="4">
            <v-select
              v-model="categoryStatus"
              :items="statuses"
              label="Category status"
              density="compact"
              variant="outlined" />
          </v-col>
        </v-row>
        <div class="d-flex align-center justify-space-between flex-wrap ga-2">
          <p class="text-body-medium text-medium-emphasis">
            Showing {{ visibleCategories.length }} of {{ data.categories.length }} categories
          </p>
          <v-btn size="small" variant="text" @click="clearCategoryFilters">
            Clear category filters
          </v-btn>
        </div>
      </v-card-text>
      <v-data-table
        :headers="categoryHeaders"
        :items="visibleCategories"
        :sort-by="[{ key: 'name', order: 'asc' }]"
        :items-per-page="10"
        item-value="id">
        <template #item="{ item }">
          <tr>
            <td>{{ item.name }}</td>
            <td>
              <v-chip size="small" :color="item.active ? 'success' : undefined">
                {{ item.active ? "Active" : "Archived" }}
              </v-chip>
            </td>
            <td>
              <v-btn
                size="small"
                variant="text"
                :disabled="busy || !current"
                :aria-label="`Edit category ${item.name}`"
                @click="openCategory(item)">
                Edit
              </v-btn>
            </td>
          </tr>
        </template>
        <template #no-data>
          <div class="pa-6 text-center">
            <p>No categories match these filters.</p>
            <v-btn variant="text" @click="clearCategoryFilters">Clear category filters</v-btn>
          </div>
        </template>
      </v-data-table>
    </v-card>
    <v-card class="mt-6" data-test="admin-skill-requests">
      <template #title>Catalogue requests</template>
      <v-card-text>
        <v-row density="compact">
          <v-col cols="12" md="6">
            <v-text-field
              v-model="requestSearch"
              label="Search requests"
              clearable
              density="compact"
              variant="outlined" />
          </v-col>
          <v-col cols="12" sm="6" md="3">
            <v-autocomplete
              v-model="requestCategory"
              :items="requestCategoryFilters"
              item-title="name"
              item-value="id"
              label="Request category"
              density="compact"
              variant="outlined" />
          </v-col>
          <v-col cols="12" sm="6" md="3">
            <v-select
              v-model="requestState"
              :items="requestStates"
              label="Request status"
              density="compact"
              variant="outlined" />
          </v-col>
        </v-row>
        <div class="d-flex align-center justify-space-between flex-wrap ga-2">
          <p class="text-body-medium text-medium-emphasis">
            Showing {{ visibleRequests.length }} of {{ data.requests.length }} requests
          </p>
          <v-btn size="small" variant="text" @click="clearRequestFilters">
            Clear request filters
          </v-btn>
        </div>
      </v-card-text>
      <v-data-table
        :headers="requestHeaders"
        :items="visibleRequests"
        :sort-by="[{ key: 'createdAt', order: 'asc' }]"
        :items-per-page="10"
        item-value="id">
        <template #item="{ item }">
          <tr>
            <td>
              {{ item.name }}
              <p class="text-body-small text-medium-emphasis">{{ item.reason }}</p>
            </td>
            <td>{{ item.employeeName }}</td>
            <td>{{ categoryName(item.categoryId) }}</td>
            <td>
              <v-chip size="small" variant="tonal">{{ requestStateLabels[item.state] }}</v-chip>
              <p v-if="item.supersededByRequestId !== null" class="text-body-small">
                Merged into request #{{ item.supersededByRequestId }}
              </p>
            </td>
            <td>
              {{
                item.decisionReason ||
                (item.state === "pending" ? "Awaiting review" : "No decision note")
              }}
            </td>
            <td>
              <v-btn
                v-if="item.state === 'pending'"
                size="small"
                variant="text"
                :disabled="busy || !current"
                :aria-label="`Review request ${item.name}`"
                @click="openDecision(item)">
                Review
              </v-btn>
            </td>
          </tr>
        </template>
        <template #no-data>
          <div class="pa-6 text-center">
            <p>No requests match these filters.</p>
            <v-btn variant="text" @click="clearRequestFilters">Clear request filters</v-btn>
          </div>
        </template>
      </v-data-table>
    </v-card>
  </template>
  <v-dialog v-model="categoryOpen" :persistent="busy" max-width="640" scrollable>
    <v-card>
      <v-card-title>
        {{ categoryDraft.id === null ? "Add category" : "Edit category" }}
      </v-card-title>
      <v-card-text>
        <notice-message v-if="formError" type="error">{{ formError }}</notice-message>
        <div v-if="formStale" class="mb-4">
          <v-btn variant="text" :disabled="busy || !formCurrent" @click="compareDraft">
            Refresh and compare
          </v-btn>
          <p v-if="comparisonSummary" class="text-pre-wrap my-3" role="status">
            Current saved record: {{ comparisonSummary }}
          </p>
          <v-btn
            v-if="canAdoptComparison"
            variant="tonal"
            :disabled="busy || !formCurrent"
            @click="adoptComparison">
            Use refreshed version
          </v-btn>
          <p v-if="comparisonSummary && !comparisonPending">
            This request has already been decided. Close this dialog to review the current table.
          </p>
        </div>
        <notice-message v-if="formActor !== actorKey" type="info">
          This draft belongs to the previous employee. Close it before starting a new change.
        </notice-message>
        <v-text-field
          v-model="categoryDraft.name"
          label="Category name"
          :maxlength="100"
          :disabled="busy || !formCurrent"
          density="compact"
          variant="outlined" />
        <v-switch
          v-if="categoryDraft.id !== null"
          v-model="categoryDraft.active"
          label="Category active"
          :disabled="busy || !formCurrent"
          color="success" />
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn :disabled="busy" @click="categoryOpen = false">Cancel</v-btn>
        <v-btn
          color="primary"
          :loading="busy"
          :disabled="
            busy ||
            !formCurrent ||
            formStale ||
            !categoryDraft.name.trim() ||
            categoryDraft.name.trim().length > 100
          "
          @click="saveCategory">
          Save category
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
  <v-dialog v-model="itemOpen" :persistent="busy" max-width="720" scrollable>
    <v-card>
      <v-card-title>
        {{ itemDraft.id === null ? "Add catalogue entry" : "Edit catalogue entry" }}
      </v-card-title>
      <v-card-text>
        <notice-message v-if="formError" type="error">{{ formError }}</notice-message>
        <div v-if="formStale" class="mb-4">
          <v-btn variant="text" :disabled="busy || !formCurrent" @click="compareDraft">
            Refresh and compare
          </v-btn>
          <p v-if="comparisonSummary" class="text-pre-wrap my-3" role="status">
            Current saved record: {{ comparisonSummary }}
          </p>
          <v-btn
            v-if="canAdoptComparison"
            variant="tonal"
            :disabled="busy || !formCurrent"
            @click="adoptComparison">
            Use refreshed version
          </v-btn>
          <p v-if="comparisonSummary && !comparisonPending">
            This request has already been decided. Close this dialog to review the current table.
          </p>
        </div>
        <notice-message v-if="formActor !== actorKey" type="info">
          This draft belongs to the previous employee. Close it before starting a new change.
        </notice-message>
        <v-autocomplete
          v-model="itemDraft.categoryId"
          :items="itemCategories"
          item-title="name"
          item-value="id"
          label="Entry category"
          :disabled="busy || !formCurrent"
          density="compact"
          variant="outlined"
          no-data-text="Add an active category before creating an entry." />
        <v-text-field
          v-model="itemDraft.name"
          label="Entry name"
          :maxlength="100"
          :disabled="busy || !formCurrent"
          density="compact"
          variant="outlined" />
        <v-textarea
          v-model="itemDraft.description"
          label="Entry description"
          :maxlength="2000"
          :disabled="busy || !formCurrent"
          auto-grow
          variant="outlined" />
        <v-switch
          v-if="itemDraft.id !== null"
          v-model="itemDraft.active"
          label="Entry active"
          :disabled="busy || !formCurrent"
          color="success" />
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn :disabled="busy" @click="itemOpen = false">Cancel</v-btn>
        <v-btn
          color="primary"
          :loading="busy"
          :disabled="busy || !formCurrent || formStale || !validItem"
          @click="saveItem">
          Save catalogue entry
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
  <v-dialog v-model="decisionOpen" :persistent="busy" max-width="720" scrollable>
    <v-card v-if="selectedRequest">
      <v-card-title class="text-wrap">
        {{ formCurrent ? `Review request · ${selectedRequest.name}` : "Review request" }}
      </v-card-title>
      <v-card-text>
        <p v-if="formCurrent" class="mb-2">
          {{ selectedRequest.employeeName }} ·
          {{ categoryName(selectedRequest.categoryId) }}
        </p>
        <p v-if="formCurrent" class="mb-4 text-pre-wrap">{{ selectedRequest.reason }}</p>
        <notice-message v-if="formError" type="error">{{ formError }}</notice-message>
        <div v-if="formStale" class="mb-4">
          <v-btn variant="text" :disabled="busy || !formCurrent" @click="compareDraft">
            Refresh and compare
          </v-btn>
          <p v-if="comparisonSummary" class="text-pre-wrap my-3" role="status">
            Current saved record: {{ comparisonSummary }}
          </p>
          <v-btn
            v-if="canAdoptComparison"
            variant="tonal"
            :disabled="busy || !formCurrent"
            @click="adoptComparison">
            Use refreshed version
          </v-btn>
          <p v-if="comparisonSummary && !comparisonPending">
            This request has already been decided. Close this dialog to review the current table.
          </p>
        </div>
        <notice-message v-if="formActor !== actorKey" type="info">
          This draft belongs to the previous employee. Close it before starting a new decision.
        </notice-message>
        <p v-if="decisionSaved" class="mb-4" role="status">
          Decision saved. Only catalogue discovery can be retried; this decision will not be
          submitted again.
        </p>
        <v-select
          v-model="decisionMode"
          :items="decisionModes"
          label="Decision"
          :disabled="busy || !formCurrent || formStale || !!decisionSaved"
          density="compact"
          variant="outlined" />
        <v-autocomplete
          v-if="decisionMode === 'existing'"
          v-model="decisionItemId"
          :items="decisionItems"
          item-title="name"
          item-value="id"
          label="Existing catalogue entry"
          :disabled="busy || !formCurrent || formStale || !!decisionSaved"
          density="compact"
          variant="outlined"
          no-data-text="No active skills. Create one or reject the request." />
        <template v-if="decisionMode === 'create'">
          <p class="text-body-small text-medium-emphasis mb-4">
            If a category is missing, close this dialog and add it under Categories first. Approval
            updates the shared catalogue only; it does not add to either personal list.
          </p>
          <v-autocomplete
            v-model="decisionCategoryId"
            :items="activeCategories"
            item-title="name"
            item-value="id"
            label="Approved category"
            :disabled="busy || !formCurrent || formStale || !!decisionSaved"
            density="compact"
            variant="outlined" />
          <v-text-field
            v-model="decisionName"
            label="Approved name"
            :maxlength="100"
            :disabled="busy || !formCurrent || formStale || !!decisionSaved"
            density="compact"
            variant="outlined" />
          <v-textarea
            v-model="decisionDescription"
            label="Approved description"
            :maxlength="2000"
            :disabled="busy || !formCurrent || formStale || !!decisionSaved"
            auto-grow
            variant="outlined" />
        </template>
        <v-textarea
          v-model="decisionReason"
          label="Decision reason"
          :hint="
            decisionMode === 'reject'
              ? 'Required when rejecting a request'
              : 'Optional explanation for the employee'
          "
          :maxlength="2000"
          :disabled="busy || !formCurrent || formStale || !!decisionSaved"
          auto-grow
          variant="outlined" />
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn :disabled="busy" @click="decisionOpen = false">Close</v-btn>
        <v-btn v-if="decisionSaved" :disabled="busy || !formCurrent" @click="finishDecision">
          Retry catalogue read
        </v-btn>
        <v-btn
          v-else
          color="primary"
          :loading="busy"
          :disabled="busy || !formCurrent || formStale || !validDecision"
          @click="saveDecision">
          Confirm decision
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  type CapabilitySkillCategory,
  type CapabilitySkillItem,
  type CapabilitySkillRequest,
  type CapabilitySkillRequestDecision,
  type CapabilitySkillsAdministration,
} from "@nlistly/shared";
import { capabilityError, CapabilityRequestError } from "@/composables/capability/useCapability";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import {
  filterSkillItems,
  filterSkillCategories,
  filterSkillRequests,
  skillPickerItems,
  skillsRequest,
  useSkillsAccess,
  skillRequestStateLabels as requestStateLabels,
  skillRequestStates as requestStates,
} from "@/lib/capability/capabilitySkills";

const { current, actorKey } = useSkillsAccess(true);
const data = ref<CapabilitySkillsAdministration | null>(null);
const loading = ref(false);
const error = ref("");
const busy = ref(false);
const formActor = ref("");
const formCurrent = computed(
  () => current.value && data.value !== null && formActor.value === actorKey.value
);
const formError = ref("");
const formStale = ref(false);
const comparisonVersion = ref<number | null>(null);
const comparisonSummary = ref("");
const comparisonPending = ref(true);
const canAdoptComparison = computed(
  () => comparisonVersion.value !== null && comparisonPending.value
);
function resetComparison() {
  formStale.value = false;
  comparisonVersion.value = null;
  comparisonSummary.value = "";
  comparisonPending.value = true;
}
function recordFailure(cause: unknown) {
  formError.value = capabilityError(cause);
  if (
    cause instanceof CapabilityRequestError &&
    cause.status === 409 &&
    !(decisionOpen.value && decisionSaved.value)
  )
    formStale.value = true;
}
async function compareDraft() {
  if (!formCurrent.value || busy.value || !formStale.value) return;
  const request = generation;
  busy.value = true;
  formError.value = "";
  comparisonVersion.value = null;
  comparisonSummary.value = "";
  try {
    const result = await skillsRequest<CapabilitySkillsAdministration>("/admin");
    if (!isCurrent(request)) return;
    data.value = result;
    comparisonPending.value = true;
    if (categoryOpen.value) {
      const saved = result.categories.find((category) => category.id === categoryDraft.value.id);
      if (!saved && categoryDraft.value.id !== null)
        throw new Error("This category is no longer available.");
      comparisonVersion.value = saved?.version ?? 0;
      comparisonSummary.value = saved
        ? `${saved.name} · ${saved.active ? "Active" : "Archived"} · Version ${saved.version}`
        : "Current catalogue loaded. No saved version for this new category.";
    } else if (itemOpen.value) {
      const saved = result.items.find((item) => item.id === itemDraft.value.id);
      if (!saved && itemDraft.value.id !== null)
        throw new Error("This entry is no longer available.");
      comparisonVersion.value = saved?.version ?? 0;
      comparisonSummary.value = saved
        ? `${saved.name} · ${categoryName(saved.categoryId)} · ${saved.active ? "Active" : "Archived"} · Version ${saved.version}. ${saved.description}`
        : "Current catalogue loaded. No saved version for this new entry.";
    } else {
      const saved = result.requests.find((entry) => entry.id === selectedRequest.value?.id);
      if (!saved) throw new Error("This request is no longer available.");
      comparisonVersion.value = saved.version;
      comparisonPending.value = saved.state === "pending";
      comparisonSummary.value = `${saved.name} · ${requestStateLabels[saved.state]} · Version ${saved.version}. ${saved.reason} ${saved.decisionReason ?? ""}`;
    }
  } catch (cause) {
    if (isCurrent(request)) recordFailure(cause);
  } finally {
    if (isCurrent(request)) busy.value = false;
  }
}
function adoptComparison() {
  if (
    !formCurrent.value ||
    busy.value ||
    !canAdoptComparison.value ||
    comparisonVersion.value === null
  )
    return;
  if (categoryOpen.value) categoryDraft.value.version = comparisonVersion.value;
  else if (itemOpen.value) itemDraft.value.version = comparisonVersion.value;
  else if (selectedRequest.value)
    selectedRequest.value = { ...selectedRequest.value, version: comparisonVersion.value };
  resetComparison();
  formError.value = "";
}
let generation = 0;
let formSequence = 0;
let writing = false;
const isCurrent = (request: number) => current.value && request === generation;
const search = ref<string | null>("");
const categoryId = ref(0);
const status = ref<"all" | "active" | "archived">("active");
const statuses = [
  { title: "All statuses", value: "all" },
  { title: "Active", value: "active" },
  { title: "Archived", value: "archived" },
];
const categories = computed(() => [
  { id: 0, name: "All categories" },
  ...(data.value?.categories ?? []),
]);
const visibleItems = computed(() =>
  filterSkillItems(data.value ?? { categories: [], items: [] }, {
    search: search.value,
    categoryId: categoryId.value,
    active: status.value,
  })
);
const itemHeaders = [
  { title: "Entry", key: "name" },
  { title: "Category", key: "categoryName" },
  { title: "Description", key: "description" },
  { title: "Status", key: "available" },
  { title: "Actions", key: "actions", sortable: false },
];
const categoryHeaders = [
  { title: "Category", key: "name" },
  { title: "Status", key: "active" },
  { title: "Actions", key: "actions", sortable: false },
];
const categorySearch = ref<string | null>("");
const categoryStatus = ref<"all" | "active" | "archived">("all");
const visibleCategories = computed(() =>
  filterSkillCategories(data.value?.categories ?? [], {
    search: categorySearch.value,
    active: categoryStatus.value,
  })
);
const categoryOpen = ref(false);
const categoryDraft = ref<{ id: number | null; name: string; active: boolean; version: number }>({
  id: null,
  name: "",
  active: true,
  version: 0,
});
const itemOpen = ref(false);
const itemDraft = ref<
  Omit<CapabilitySkillItem, "id" | "categoryId"> & { id: number | null; categoryId: number | null }
>({
  id: null,
  name: "",
  categoryId: null,
  description: "",
  active: true,
  version: 0,
});
const itemCategories = computed(
  () =>
    data.value?.categories.filter(
      (category) =>
        category.active ||
        (itemDraft.value.id !== null && category.id === itemDraft.value.categoryId)
    ) ?? []
);
const validItem = computed(
  () =>
    !!itemDraft.value.name.trim() &&
    itemDraft.value.name.trim().length <= 100 &&
    itemDraft.value.description.trim().length <= 2000 &&
    (data.value?.categories.some(
      (category) =>
        category.id === itemDraft.value.categoryId && (!itemDraft.value.active || category.active)
    ) ??
      false)
);
const requestSearch = ref<string | null>("");
const requestCategory = ref(0);
const requestState = ref("pending");

const requestCategoryFilters = computed(() => [
  { id: 0, name: "All categories" },
  { id: -1, name: "No category suggested" },
  ...(data.value?.categories ?? []),
]);
const requestHeaders = [
  { title: "Requested entry", key: "name" },
  { title: "Employee", key: "employeeName" },
  { title: "Category", key: "categoryId" },
  { title: "Status", key: "state" },
  { title: "Decision", key: "decisionReason" },
  { title: "Actions", key: "actions", sortable: false },
];
const visibleRequests = computed(() =>
  filterSkillRequests(data.value?.requests ?? [], {
    search: requestSearch.value,
    state: requestState.value,
    categoryId: requestCategory.value,
  })
);
const decisionOpen = ref(false);
const selectedRequest = ref<CapabilitySkillRequest | null>(null);
const decisionMode = ref<"existing" | "create" | "reject">("existing");
const decisionModes = [
  { title: "Approve existing entry", value: "existing" },
  { title: "Create and approve entry", value: "create" },
  { title: "Reject request", value: "reject" },
];
const decisionItemId = ref<number | null>(null);
const decisionCategoryId = ref<number | null>(null);
const decisionName = ref("");
const decisionDescription = ref("");
const decisionReason = ref("");
const decisionSaved = ref<CapabilitySkillRequest | null>(null);
const activeCategories = computed(
  () => data.value?.categories.filter((category) => category.active) ?? []
);
const decisionItems = computed(() =>
  skillPickerItems(
    filterSkillItems(data.value ?? { categories: [], items: [] }, {
      active: "active",
    })
  )
);
const validDecision = computed(
  () =>
    selectedRequest.value?.state === "pending" &&
    decisionReason.value.trim().length <= 2000 &&
    (decisionMode.value === "reject"
      ? !!decisionReason.value.trim()
      : decisionMode.value === "existing"
        ? decisionItems.value.some((item) => item.id === decisionItemId.value)
        : activeCategories.value.some((category) => category.id === decisionCategoryId.value) &&
          !!decisionName.value.trim() &&
          decisionName.value.trim().length <= 100 &&
          decisionDescription.value.trim().length <= 2000)
);
function categoryName(id: number | null) {
  return id === null
    ? "No category suggested"
    : (data.value?.categories.find((category) => category.id === id)?.name ??
        "Category unavailable");
}
function clearRequestFilters() {
  requestSearch.value = "";
  requestCategory.value = 0;
  requestState.value = "pending";
}
function openDecision(request: CapabilitySkillRequest) {
  if (!current.value || !data.value || busy.value || request.state !== "pending") return;
  formSequence++;
  resetComparison();
  formActor.value = actorKey.value;
  formError.value = "";
  selectedRequest.value = { ...request };
  decisionMode.value = "existing";
  decisionItemId.value = null;
  decisionCategoryId.value = activeCategories.value.some(
    (category) => category.id === request.categoryId
  )
    ? request.categoryId
    : null;
  decisionName.value = request.name;
  decisionDescription.value = "";
  decisionReason.value = "";
  decisionSaved.value = null;
  decisionOpen.value = true;
}
async function readDecision(request: number) {
  const result = await skillsRequest<CapabilitySkillsAdministration>("/admin");
  if (!isCurrent(request)) return;
  if (
    !result.requests.some(
      (entry) =>
        entry.id === decisionSaved.value?.id &&
        entry.version === decisionSaved.value.version &&
        entry.state === decisionSaved.value.state
    )
  )
    throw new Error(
      "The saved decision is not yet available. Retry the catalogue read, not the decision."
    );
  data.value = result;
  decisionOpen.value = false;
}
async function finishDecision() {
  if (!formCurrent.value || busy.value || !decisionSaved.value) return;
  const request = generation;
  busy.value = true;
  formError.value = "";
  try {
    await readDecision(request);
  } catch (cause) {
    if (isCurrent(request)) formError.value = capabilityError(cause);
  } finally {
    if (isCurrent(request)) busy.value = false;
  }
}
async function saveDecision() {
  if (
    !formCurrent.value ||
    busy.value ||
    formStale.value ||
    decisionSaved.value ||
    !selectedRequest.value ||
    !validDecision.value
  )
    return;
  const selected = selectedRequest.value;
  let payload: CapabilitySkillRequestDecision;
  if (decisionMode.value === "reject")
    payload = {
      version: selected.version,
      decision: "reject",
      decisionReason: decisionReason.value.trim(),
    };
  else if (decisionMode.value === "existing" && decisionItemId.value !== null)
    payload = {
      version: selected.version,
      decision: "approve",
      decisionReason: decisionReason.value.trim(),
      itemId: decisionItemId.value,
    };
  else if (decisionMode.value === "create" && decisionCategoryId.value !== null)
    payload = {
      version: selected.version,
      decision: "approve",
      decisionReason: decisionReason.value.trim(),
      itemId: null,
      categoryId: decisionCategoryId.value,
      name: decisionName.value.trim(),
      description: decisionDescription.value.trim(),
    };
  else return;
  const form = formSequence;
  writing = true;
  const request = generation;
  busy.value = true;
  formError.value = "";
  try {
    const saved = await skillsRequest<CapabilitySkillRequest>(
      `/admin/requests/${selected.id}/decision`,
      "POST",
      payload
    );
    if (form !== formSequence) return;
    decisionSaved.value = saved;
    if (!isCurrent(request) || !data.value) return;
    data.value.requests = data.value.requests.map((entry) =>
      entry.id === saved.id ? saved : entry
    );
    await readDecision(request);
  } catch (cause) {
    if (isCurrent(request)) recordFailure(cause);
  } finally {
    writing = false;
    if (form === formSequence) busy.value = false;
  }
}
function openItem(item?: CapabilitySkillItem) {
  if (!current.value || !data.value || busy.value) return;
  formSequence++;
  resetComparison();
  formActor.value = actorKey.value;
  formError.value = "";
  itemDraft.value = item
    ? {
        id: item.id,
        name: item.name,
        categoryId: item.categoryId,
        description: item.description,
        active: item.active,
        version: item.version,
      }
    : {
        id: null,
        name: "",
        categoryId: null,
        description: "",
        active: true,
        version: 0,
      };
  itemOpen.value = true;
}
async function saveItem() {
  if (!formCurrent.value || busy.value || formStale.value || !validItem.value) return;
  const request = generation;
  const form = formSequence;
  writing = true;
  busy.value = true;
  formError.value = "";
  const draft = itemDraft.value;
  try {
    const saved = await skillsRequest<CapabilitySkillItem>(
      draft.id === null ? "/admin/items" : `/admin/items/${draft.id}`,
      draft.id === null ? "POST" : "PUT",
      {
        categoryId: draft.categoryId,
        name: draft.name.trim(),
        description: draft.description.trim(),
        active: draft.id === null ? true : draft.active,
        ...(draft.id === null ? {} : { version: draft.version }),
      }
    );
    if (form !== formSequence) return;
    itemOpen.value = false;
    if (!isCurrent(request) || !data.value) return;
    data.value.items = [...data.value.items.filter((item) => item.id !== saved.id), saved];
  } catch (cause) {
    if (isCurrent(request)) recordFailure(cause);
  } finally {
    writing = false;
    if (form === formSequence) busy.value = false;
  }
}
function clearFilters() {
  search.value = "";
  categoryId.value = 0;
  status.value = "active";
}
function clearCategoryFilters() {
  categorySearch.value = "";
  categoryStatus.value = "all";
}
function openCategory(category?: CapabilitySkillCategory) {
  if (!current.value || !data.value || busy.value) return;
  formSequence++;
  resetComparison();
  formActor.value = actorKey.value;
  formError.value = "";
  categoryDraft.value = category
    ? { ...category }
    : { id: null, name: "", active: true, version: 0 };
  categoryOpen.value = true;
}
async function saveCategory() {
  if (
    !formCurrent.value ||
    busy.value ||
    formStale.value ||
    !categoryDraft.value.name.trim() ||
    categoryDraft.value.name.trim().length > 100
  )
    return;
  const request = generation;
  const form = formSequence;
  writing = true;
  busy.value = true;
  formError.value = "";
  const draft = categoryDraft.value;
  try {
    const saved = await skillsRequest<CapabilitySkillCategory>(
      draft.id === null ? "/admin/categories" : `/admin/categories/${draft.id}`,
      draft.id === null ? "POST" : "PUT",
      {
        name: draft.name.trim(),
        active: draft.id === null ? true : draft.active,
        ...(draft.id === null ? {} : { version: draft.version }),
      }
    );
    if (form !== formSequence) return;
    categoryOpen.value = false;
    if (!isCurrent(request) || !data.value) return;
    data.value.categories = [
      ...data.value.categories.filter((category) => category.id !== saved.id),
      saved,
    ];
  } catch (cause) {
    if (isCurrent(request)) recordFailure(cause);
  } finally {
    writing = false;
    if (form === formSequence) busy.value = false;
  }
}
async function load() {
  const request = ++generation;
  comparisonVersion.value = null;
  comparisonSummary.value = "";
  data.value = null;
  loading.value = false;
  error.value = "";
  busy.value = writing;
  if (!current.value) return;
  loading.value = true;
  try {
    const result = await skillsRequest<CapabilitySkillsAdministration>("/admin");
    if (isCurrent(request)) data.value = result;
  } catch (cause) {
    if (isCurrent(request)) error.value = capabilityError(cause);
  } finally {
    if (isCurrent(request)) loading.value = false;
  }
}
watch([current, actorKey], load, { immediate: true, flush: "sync" });
onBeforeUnmount(() => {
  generation++;
  formSequence++;
});
</script>
