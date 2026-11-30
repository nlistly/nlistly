<template>
  <notice-message v-if="error" type="error">{{ error }}</notice-message>
  <notice-message v-if="requestNotice" type="success">{{ requestNotice }}</notice-message>

  <v-row>
    <v-spacer />
    <v-btn
      v-if="!reportingTree && loaded && current"
      color="secondary"
      variant="text"
      class="mb-2"
      :disabled="busy"
      @click="openRequest">
      Request skill/interest
    </v-btn>
  </v-row>

  <notice-message v-if="!current" type="info">
    Current access is unavailable. Lists are hidden and unsaved text is retained.
  </notice-message>
  <loading-indicator v-if="loading" />

  <v-card v-if="reportingTree && loaded && people.length > 1" class="mb-6">
    <template #title>Find people in your reporting tree</template>
    <v-card-text>
      <p class="text-body-medium text-medium-emphasis mb-4">
        Only you and app-enabled employees in your reporting tree are searchable here.
      </p>
      <v-row density="compact">
        <v-col cols="12" sm="4">
          <v-select
            v-model="peopleRelationship"
            :items="allRelationships"
            label="Search for"
            density="compact"
            variant="outlined" />
        </v-col>
        <v-col cols="12" sm="4">
          <v-autocomplete
            v-model="filterCategories"
            :items="allCategories"
            item-title="name"
            item-value="id"
            label="Category"
            density="compact"
            variant="outlined" />
        </v-col>
        <v-col cols="12" sm="4">
          <v-autocomplete
            v-model="filterSkills"
            :items="allSkills"
            item-title="name"
            item-value="id"
            label="Skill/Interest"
            density="compact"
            variant="outlined" />
        </v-col>
      </v-row>
      <div class="d-flex align-center justify-space-between flex-wrap ga-2 mb-4">
        <p class="text-body-medium text-medium-emphasis">
          Showing {{ visiblePeople.length }} of {{ people.length }} employees
        </p>
        <v-btn size="small" variant="text" @click="clearPeopleFilters">Clear people filters</v-btn>
      </div>
      <v-data-table
        data-test="skills-people"
        :headers="peopleHeaders"
        :items="visiblePeople"
        item-value="id"
        :sort-by="[{ key: 'name', order: 'asc' }]"
        :items-per-page="10">
        <template #item="{ item }">
          <tr data-test="skills-person" class="cursor-pointer" @click="selectPerson(item.id)">
            <td>{{ item.name }}</td>
            <td>
              <v-btn
                size="small"
                color="primary"
                :variant="selectedEmployeeId === item.id ? 'tonal' : 'text'"
                :aria-label="`View skills and interests for ${item.name}`"
                :aria-pressed="selectedEmployeeId === item.id"
                :aria-expanded="selectedEmployeeId === item.id"
                :aria-controls="`skills-person-${item.id}`"
                @click.stop="selectPerson(item.id)">
                {{ selectedEmployeeId === item.id ? "Selected" : "View" }}
              </v-btn>
            </td>
          </tr>
          <tr
            v-if="selectedEmployeeId === item.id"
            :id="`skills-person-${item.id}`"
            data-test="skills-person-details">
            <td :colspan="peopleHeaders.length">
              <div class="pa-4" :aria-busy="profileLoading">
                <loading-indicator v-if="profileLoading" />
                <notice-message v-if="profileError" type="error">{{ profileError }}</notice-message>
                <div v-if="profile?.employeeId === item.id" data-test="skills-profile">
                  <p class="text-body-medium text-medium-emphasis mb-4">
                    {{ profile.name }} · Self-reported skills and interests, not assessed
                    proficiency or qualification awards.
                    <v-chip size="small" variant="tonal">Read-only</v-chip>
                  </p>
                  <v-row>
                    <v-col
                      v-for="section in profileSections"
                      :key="section.relationship"
                      :data-test="
                        section.relationship === 'skill' ? 'skills-list' : 'interests-list'
                      "
                      cols="12"
                      sm="6">
                      <h3 class="text-title-small mb-2">
                        {{ section.relationship === "skill" ? "Skills" : "Interests to develop" }}
                      </h3>
                      <div v-if="section.rows.length" class="d-flex flex-wrap ga-2">
                        <v-chip
                          v-for="entry in section.rows"
                          :key="entry.id"
                          data-test="skill-chip"
                          size="small"
                          variant="tonal"
                          :title="entry.categoryName">
                          {{ entry.name }}
                          <span v-if="!entry.available">(Archived)</span>
                        </v-chip>
                      </div>
                      <p v-else class="text-body-medium text-medium-emphasis">
                        No self-reported {{ section.plural }} recorded.
                      </p>
                    </v-col>
                  </v-row>
                </div>
              </div>
            </td>
          </tr>
        </template>
        <template #no-data>No employees match these filters</template>
      </v-data-table>
    </v-card-text>
  </v-card>

  <notice-message v-if="reportingTree && loaded && people.length <= 1" type="info">
    No other employees in your reporting tree to display.
  </notice-message>
  <loading-indicator v-if="!reportingTree && profileLoading" />
  <notice-message v-if="!reportingTree && profileError" type="error">
    {{ profileError }}
  </notice-message>

  <v-card v-if="!reportingTree && profile" data-test="skills-profile">
    <template #title>
      <span class="text-wrap">Skills &amp; Interests</span>
    </template>

    <v-card-text>
      <p class="text-body-medium text-medium-emphasis mb-4">
        {{ profile.name }} · Self-reported skills and interests, not assessed proficiency or
        qualification awards.
        <v-chip v-if="!ownProfile" size="small" variant="tonal">Read-only</v-chip>
      </p>
      <v-card
        v-for="section in profileSections"
        :key="section.relationship"
        :data-test="section.relationship === 'skill' ? 'skills-list' : 'interests-list'"
        class="mb-4"
        variant="outlined">
        <template #title>{{ ownProfile ? `My ${section.plural}` : section.label }}</template>
        <template #append>
          <v-btn
            v-if="ownProfile"
            color="primary"
            :disabled="!current || busy"
            @click="openAdd(section.relationship)">
            Add to my {{ section.plural }}
          </v-btn>
        </template>
        <v-card-text>
          <p class="text-body-medium text-medium-emphasis mb-4">{{ section.description }}</p>
          <v-row density="compact">
            <v-col cols="12" sm="6">
              <v-text-field
                v-model="profileFilters[section.relationship].search"
                :label="`Search ${section.plural}`"
                clearable
                density="compact"
                variant="outlined" />
            </v-col>
            <v-col cols="12" sm="6">
              <v-autocomplete
                v-model="profileFilters[section.relationship].categoryId"
                :items="allCategories"
                item-title="name"
                item-value="id"
                :label="`${section.label} category`"
                density="compact"
                variant="outlined" />
            </v-col>
          </v-row>
          <div class="d-flex align-center justify-space-between flex-wrap ga-2">
            <p class="text-body-medium text-medium-emphasis">
              Showing {{ section.rows.length }} of {{ section.total }} {{ section.plural }}
            </p>
            <v-btn size="small" variant="text" @click="clearProfileFilters(section.relationship)">
              Clear {{ section.plural }} filters
            </v-btn>
          </div>
        </v-card-text>
        <v-data-table
          :headers="profileHeaders"
          :items="section.rows"
          :sort-by="[{ key: 'name', order: 'asc' }]"
          :items-per-page="10"
          item-value="id">
          <template #item="{ item }">
            <tr>
              <td>
                {{ item.name }}
                <v-chip v-if="!item.available" size="small">Archived</v-chip>
              </td>
              <td>{{ item.categoryName }}</td>
              <td v-if="ownProfile">
                <v-btn
                  v-if="section.relationship === 'interest' && item.available"
                  size="small"
                  variant="text"
                  color="primary"
                  :aria-label="`Develop ${item.name}`"
                  :disabled="!current || busy"
                  @click="developInterest(item.id)">
                  Develop this
                </v-btn>
                <v-btn
                  size="small"
                  variant="text"
                  :aria-label="`Remove ${item.name}`"
                  :disabled="!current || busy"
                  @click="askRemove(item.id)">
                  Remove
                </v-btn>
              </td>
            </tr>
          </template>
          <template #no-data>
            <p class="pa-6 text-center">
              {{
                section.total
                  ? `No ${section.plural} match these filters.`
                  : `No self-reported ${section.plural} recorded.`
              }}
            </p>
          </template>
        </v-data-table>
      </v-card>
    </v-card-text>
  </v-card>

  <v-dialog v-model="addOpen" :persistent="busy" max-width="640" scrollable>
    <v-card>
      <v-card-title>
        Add to my {{ addRelationship === "skill" ? "skills" : "interests" }}
      </v-card-title>
      <v-card-text>
        <notice-message v-if="addError" type="error">{{ addError }}</notice-message>
        <p class="text-body-medium text-medium-emphasis mb-4">
          {{
            addRelationship === "skill"
              ? "Choose a skill you have."
              : "Choose a skill you want to develop."
          }}
          Entries already in either list are not available to add.
        </p>
        <v-autocomplete
          v-model="addItemId"
          :items="addChoices"
          item-title="name"
          item-value="id"
          label="Catalogue entry"
          density="compact"
          variant="outlined"
          :disabled="busy || !formCurrent || !ownProfile"
          no-data-text="No available entries. You can request a missing entry." />
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn :disabled="busy" @click="addOpen = false">Cancel</v-btn>
        <v-btn
          color="primary"
          :loading="busy"
          :disabled="
            busy || !formCurrent || !ownProfile || !addChoices.some((item) => item.id === addItemId)
          "
          @click="addEntry">
          Add entry
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <v-dialog v-model="requestOpen" :persistent="busy" max-width="640" scrollable>
    <v-card>
      <v-card-title>Request catalogue entry</v-card-title>
      <v-card-text>
        <notice-message v-if="requestError" type="error">{{ requestError }}</notice-message>
        <p class="text-body-medium mb-4">
          Approval adds a shared catalogue entry, not a skill or interest to your lists.
        </p>
        <notice-message v-if="formActor !== actorKey" type="info">
          This draft belongs to the previous employee. Close it before starting a new request.
        </notice-message>
        <p v-if="requestSavedId !== null" role="status" class="mb-4">
          Request saved. Refresh the saved request, not the submission.
        </p>
        <v-autocomplete
          v-model="requestCategoryId"
          :items="requestCategories"
          item-title="name"
          item-value="id"
          label="Requested category (optional)"
          :disabled="busy || !formCurrent"
          density="compact"
          variant="outlined"
          clearable />
        <v-text-field
          v-model="requestName"
          label="Requested name"
          :maxlength="100"
          :disabled="busy || !formCurrent"
          density="compact"
          variant="outlined" />
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn :disabled="busy" @click="requestOpen = false">Cancel</v-btn>
        <v-btn
          v-if="requestSavedId !== null"
          :disabled="busy || !formCurrent"
          @click="finishSavedRequest">
          Refresh saved request
        </v-btn>
        <v-btn
          v-else
          color="primary"
          :loading="busy"
          :disabled="busy || !formCurrent || !validRequest"
          @click="submitRequest">
          Submit request
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-model="removeOpen"
    title="Remove from your list?"
    message="This removes only your self-reported entry, not the shared catalogue item."
    confirm-label="Remove entry"
    confirm-color="error"
    :loading="busy"
    :disabled="!formCurrent || !ownProfile"
    :error="removeError"
    @confirm="removeEntry" />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  type CapabilitySkillRelationship,
  type CapabilitySkillRequest,
  type CapabilitySkillsCatalogue,
  type CapabilitySkillsPerson,
  type CapabilitySkillsProfile,
} from "@nlistly/shared";
import { capabilityError } from "@/composables/capability/useCapability";
import { useRoute, useRouter } from "vue-router";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import {
  filterSkillItems,
  filterSkillPeople,
  filterSkillProfileEntries,
  skillPickerItems,
  skillsRequest,
  useSkillsAccess,
} from "@/lib/capability/capabilitySkills";

const route = useRoute();
const router = useRouter();
const reportingTree = computed(() => route.path === "/capability/team/skills");
const { current, actorKey, employeeId } = useSkillsAccess();
const formActor = ref("");
const formCurrent = computed(
  () => current.value && loaded.value && formActor.value === actorKey.value
);
let generation = 0;
let profileGeneration = 0;
let formSequence = 0;
let writing = false;
const isCurrent = (request: number) => request === generation && current.value;
const catalogue = ref<CapabilitySkillsCatalogue>({ categories: [], items: [] });
const people = ref<CapabilitySkillsPerson[]>([]);

const loaded = ref(false);
const loading = ref(false);
const error = ref("");
const profile = ref<CapabilitySkillsProfile | null>(null);
const profileLoading = ref(false);
const profileError = ref("");
const selectedEmployeeId = ref<number | null>(null);
const ownProfile = computed(
  () => profile.value?.employeeId === employeeId.value && profile.value?.canEdit === true
);
function developInterest(entryId: number) {
  if (!current.value || busy.value || !ownProfile.value || reportingTree.value) return;
  const entry = profile.value?.entries.find(
    (entry) => entry.id === entryId && entry.relationship === "interest"
  );
  if (!entry || !activeItems.value.some((item) => item.id === entry.itemId)) return;
  void router.push({
    path: "/capability/development",
    query: { developInterest: String(entryId) },
  });
}
const peopleRelationship = ref<CapabilitySkillRelationship | "all">("all");
const filterCategories = ref(0);
const filterSkills = ref(0);
const allRelationships = [
  { title: "Any", value: "all" },
  { title: "Skills", value: "skill" },
  { title: "Interests to develop", value: "interest" },
];
const allCategories = computed(() => [
  { id: 0, name: "All categories" },
  ...catalogue.value.categories,
]);
const allSkills = computed(() => [
  { id: 0, name: "All entries" },
  ...skillPickerItems(
    filterSkillItems(catalogue.value, {
      categoryId: filterCategories.value,
    })
  ),
]);
const visiblePeople = computed(() =>
  filterSkillPeople(
    reportingTree.value
      ? people.value
      : people.value.filter((person) => person.id === employeeId.value),
    catalogue.value,
    {
      relationship: peopleRelationship.value,
      categoryId: filterCategories.value,
      itemId: filterSkills.value,
    }
  )
);
const peopleHeaders = [
  { title: "Employee", key: "name" },
  { title: "Action", key: "actions", sortable: false },
];
function selectPerson(id: number) {
  if (
    current.value &&
    reportingTree.value &&
    visiblePeople.value.some((person) => person.id === id)
  )
    selectedEmployeeId.value = id;
}
const profileFilters = ref<
  Record<CapabilitySkillRelationship, { search: string | null; categoryId: number }>
>({
  skill: { search: "", categoryId: 0 },
  interest: { search: "", categoryId: 0 },
});
const profileSections = computed(() =>
  (["skill", "interest"] as const).map((relationship) => ({
    relationship,
    plural: relationship === "skill" ? "skills" : "interests",
    label: relationship === "skill" ? "Skills" : "Interests",
    description:
      relationship === "skill" ? "Skills already held." : "Skills to develop, not yet held.",
    total:
      profile.value?.entries.filter((entry) => entry.relationship === relationship).length ?? 0,
    rows: filterSkillProfileEntries(profile.value?.entries ?? [], catalogue.value, {
      ...profileFilters.value[relationship],
      relationship,
    }),
  }))
);
function clearProfileFilters(relationship?: CapabilitySkillRelationship) {
  for (const list of relationship ? [relationship] : (["skill", "interest"] as const))
    profileFilters.value[list] = { search: "", categoryId: 0 };
}
const profileHeaders = computed(() => [
  { title: "Entry", key: "name" },
  { title: "Category", key: "categoryName" },
  ...(ownProfile.value ? [{ title: "Actions", key: "actions", sortable: false }] : []),
]);
const activeItems = computed(() => filterSkillItems(catalogue.value, { active: "active" }));
const busy = ref(false);
const addOpen = ref(false);
const addItemId = ref<number | null>(null);
const addRelationship = ref<CapabilitySkillRelationship>("skill");
const addError = ref("");
const addChoices = computed(() =>
  skillPickerItems(
    activeItems.value.filter(
      (item) => !profile.value?.entries.some((entry) => entry.itemId === item.id)
    )
  )
);
const removeOpen = ref(false);
const removeEntryId = ref<number | null>(null);
const removeError = ref("");

const requestOpen = ref(false);
const requestCategoryId = ref<number | null>(null);
const requestName = ref("");
const requestError = ref("");
const requestNotice = ref("");
const requestSavedId = ref<number | null>(null);
const requestCategories = computed(() => [
  { id: null, name: "No category suggested" },
  ...catalogue.value.categories.filter((category) => category.active),
]);

const validRequest = computed(
  () =>
    !!requestName.value.trim() &&
    requestName.value.trim().length <= 100 &&
    (requestCategoryId.value === null ||
      catalogue.value.categories.some(
        (category) => category.id === requestCategoryId.value && category.active
      ))
);

function openRequest() {
  if (!current.value || busy.value) return;
  formSequence++;
  formActor.value = actorKey.value;
  requestSavedId.value = null;
  requestCategoryId.value = null;
  requestName.value = "";
  requestNotice.value = "";
  requestError.value = "";
  requestOpen.value = true;
}
async function submitRequest() {
  if (!formCurrent.value || busy.value || requestSavedId.value !== null || !validRequest.value)
    return;
  const request = generation;
  const form = formSequence;
  busy.value = true;
  writing = true;
  requestError.value = "";
  try {
    const result = await skillsRequest<CapabilitySkillRequest>("/requests", "POST", {
      categoryId: requestCategoryId.value,
      name: requestName.value.trim(),
    });
    if (form !== formSequence) return;
    requestSavedId.value = result.id;
    if (!isCurrent(request)) return;
    requestNotice.value = "Catalogue entry request submitted for review.";
    requestOpen.value = false;
  } catch (cause) {
    if (isCurrent(request)) requestError.value = capabilityError(cause);
  } finally {
    writing = false;
    if (form === formSequence) busy.value = false;
  }
}
async function finishSavedRequest() {
  if (!formCurrent.value || busy.value || requestSavedId.value === null) return;
  const request = generation;
  busy.value = true;
  requestError.value = "";
  try {
    const result = await skillsRequest<CapabilitySkillRequest[]>("/requests");
    if (!isCurrent(request)) return;
    if (!result.some((entry) => entry.id === requestSavedId.value))
      throw new Error("Saved request is not yet available. Retry the read, not the request.");
    requestNotice.value = "Catalogue entry request submitted for review.";
    requestOpen.value = false;
  } catch (cause) {
    if (isCurrent(request)) requestError.value = capabilityError(cause);
  } finally {
    if (isCurrent(request)) busy.value = false;
  }
}

function openAdd(relationship: CapabilitySkillRelationship) {
  if (!current.value || !ownProfile.value || busy.value) return;
  formSequence++;
  formActor.value = actorKey.value;
  addItemId.value = null;
  addRelationship.value = relationship;
  addError.value = "";
  addOpen.value = true;
}
function applyProfile(result: CapabilitySkillsProfile) {
  if (selectedEmployeeId.value === result.employeeId) profile.value = result;
  people.value = people.value.map((person) =>
    person.id === result.employeeId
      ? {
          ...person,
          entries: result.entries.map(({ itemId, relationship }) => ({ itemId, relationship })),
        }
      : person
  );
}
async function addEntry() {
  if (
    !formCurrent.value ||
    !ownProfile.value ||
    busy.value ||
    !addChoices.value.some((item) => item.id === addItemId.value)
  )
    return;
  const request = generation;
  const form = formSequence;
  busy.value = true;
  writing = true;
  addError.value = "";
  try {
    const result = await skillsRequest<CapabilitySkillsProfile>(
      `/me/items/${addItemId.value}`,
      "PUT",
      { relationship: addRelationship.value }
    );
    if (form !== formSequence) return;
    addOpen.value = false;
    if (!isCurrent(request)) return;
    applyProfile(result);
  } catch (cause) {
    if (isCurrent(request)) addError.value = capabilityError(cause);
  } finally {
    writing = false;
    if (form === formSequence) busy.value = false;
  }
}

function askRemove(id: number) {
  if (!current.value || !ownProfile.value || busy.value) return;
  formSequence++;
  formActor.value = actorKey.value;
  removeEntryId.value = id;
  removeError.value = "";
  removeOpen.value = true;
}
async function removeEntry() {
  if (
    !formCurrent.value ||
    !ownProfile.value ||
    busy.value ||
    !profile.value?.entries.some((entry) => entry.id === removeEntryId.value)
  )
    return;
  const request = generation;
  const form = formSequence;
  busy.value = true;
  writing = true;
  removeError.value = "";
  try {
    const result = await skillsRequest<CapabilitySkillsProfile>(
      `/me/entries/${removeEntryId.value}`,
      "DELETE"
    );
    if (form !== formSequence) return;
    removeOpen.value = false;
    if (!isCurrent(request)) return;
    applyProfile(result);
  } catch (cause) {
    if (isCurrent(request)) removeError.value = capabilityError(cause);
  } finally {
    writing = false;
    if (form === formSequence) busy.value = false;
  }
}
function clearPeopleFilters() {
  peopleRelationship.value = "all";
  filterCategories.value = 0;
  filterSkills.value = 0;
}
watch(filterCategories, () => {
  filterSkills.value = 0;
});
watch(visiblePeople, (available) => {
  if (!available.some((person) => person.id === selectedEmployeeId.value))
    selectedEmployeeId.value = available[0]?.id ?? null;
});
async function loadProfile() {
  clearProfileFilters();
  const request = generation;
  const selection = ++profileGeneration;
  const selected = selectedEmployeeId.value;
  profile.value = null;
  profileError.value = "";
  profileLoading.value = false;
  if (!current.value || !selected || !people.value.some((person) => person.id === selected)) return;
  profileLoading.value = true;
  try {
    const result = await skillsRequest<CapabilitySkillsProfile>(`/profiles/${selected}`);
    if (isCurrent(request) && selection === profileGeneration && result.employeeId === selected)
      profile.value = result;
  } catch (cause) {
    if (isCurrent(request) && selection === profileGeneration)
      profileError.value = capabilityError(cause);
  } finally {
    if (isCurrent(request) && selection === profileGeneration) profileLoading.value = false;
  }
}
async function load() {
  const request = ++generation;
  profileGeneration++;
  profile.value = null;
  people.value = [];
  requestNotice.value = "";
  catalogue.value = { categories: [], items: [] };
  selectedEmployeeId.value = null;
  loaded.value = false;
  loading.value = false;
  profileLoading.value = false;
  busy.value = writing;
  error.value = "";
  profileError.value = "";
  if (!current.value) return;
  loading.value = true;
  error.value = "";
  try {
    const [vocabulary, scopedPeople] = await Promise.all([
      skillsRequest<CapabilitySkillsCatalogue>("/catalogue"),
      skillsRequest<CapabilitySkillsPerson[]>("/people"),
    ]);
    if (!isCurrent(request)) return;
    catalogue.value = vocabulary;
    people.value = scopedPeople;

    loaded.value = true;
    selectedEmployeeId.value =
      scopedPeople.find((person) => person.id === employeeId.value)?.id ?? null;
  } catch (cause) {
    if (isCurrent(request)) error.value = capabilityError(cause);
  } finally {
    if (isCurrent(request)) loading.value = false;
  }
}
watch(selectedEmployeeId, loadProfile);
watch(reportingTree, clearPeopleFilters, { flush: "sync" });
watch([current, actorKey, reportingTree], load, { immediate: true, flush: "sync" });
onBeforeUnmount(() => {
  generation++;
  profileGeneration++;
  formSequence++;
});
</script>
