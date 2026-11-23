<template>
  <page-header title="Administration" subtitle="Manage application settings." />

  <notice-message type="error" v-if="pageError">{{ pageError }}</notice-message>

  <v-tabs
    v-model="adminTab"
    class="mb-4"
    data-test="admin-tabs"
    color="primary"
    density="comfortable">
    <v-tab value="locations" prepend-icon="mdi-map-marker-outline">Locations</v-tab>
    <v-tab value="rooms" prepend-icon="mdi-door-open">Rooms</v-tab>
    <v-tab value="disciplines" prepend-icon="mdi-shape-outline">Disciplines</v-tab>
    <v-tab value="competencies" prepend-icon="mdi-school-outline">Competencies</v-tab>
    <v-tab value="payBands" prepend-icon="mdi-cash-multiple">Pay Bands</v-tab>
    <v-tab value="roles" prepend-icon="mdi-account-tie">Roles</v-tab>
    <v-tab value="statuses" prepend-icon="mdi-flag-outline">RAR Statuses</v-tab>
    <v-tab value="interviewTypes" prepend-icon="mdi-account-voice">Interview Types</v-tab>
    <v-tab value="generalSettings" prepend-icon="mdi-cog-outline">General settings</v-tab>
    <v-tab value="organisation" prepend-icon="mdi-domain">Organisation</v-tab>
    <v-tab value="emailNotifications" prepend-icon="mdi-email-outline">Email notifications</v-tab>
  </v-tabs>

  <v-window data-test="admin-panels" v-model="adminTab" class="mt-4">
    <v-window-item value="locations">
      <v-card>
        <template #title>
          <span>Locations</span>
        </template>
        <template #append>
          <v-btn color="secondary" size="small" @click="startLocation">Add location</v-btn>
        </template>
        <v-card-text v-if="locationFormVisible">
          <v-form @submit.prevent="saveLocation">
            <v-text-field v-model="locationForm.name" label="Name" required />
            <v-btn color="secondary" type="submit">Save Location</v-btn>
            <v-btn class="ml-2" variant="text" @click="locationFormVisible = false">Cancel</v-btn>
          </v-form>
        </v-card-text>
        <v-data-table
          v-model:sort-by="locationSort"
          :headers="locationHeaders"
          :items="data.locations"
          item-value="id"
          :items-per-page="-1"
          hide-default-footer
          hover>
          <template #item="{ item }">
            <tr>
              <td>{{ item.name }}</td>
              <td>{{ item.timeZone }}</td>
              <td>{{ clockLabel(item.opensAt) }} - {{ clockLabel(item.closesAt) }}</td>
              <td class="text-right text-no-wrap">
                <v-btn size="small" class="mr-2" @click="editLocation(item)">Edit</v-btn>
                <v-btn size="small" color="error" @click="remove('locations', item.id)">
                  Delete
                </v-btn>
              </td>
            </tr>
          </template>
          <template #no-data>
            <div class="text-center py-10">
              <p class="text-body-large">No locations configured.</p>
            </div>
          </template>
        </v-data-table>
      </v-card>
    </v-window-item>

    <v-window-item value="rooms">
      <v-card>
        <template #title>Rooms</template>
        <template #append>
          <v-btn :disabled="!roomsLocation" color="secondary" size="small" @click="startRoom">
            Add room
          </v-btn>
        </template>
        <v-card-text>
          <notice-message type="error" v-if="roomsError">{{ roomsError }}</notice-message>
          <v-select
            v-model="roomsLocationId"
            :items="data.locations"
            item-title="name"
            item-value="id"
            label="Location"
            clearable
            :disabled="isSavingRoom || isSavingRoomEdit || isRemovingRoom"
            @update:model-value="resetRoomsEditor" />
          <p v-if="!roomsLocation" class="text-medium-emphasis mb-0">
            Choose a location to manage its rooms.
          </p>
          <template v-else>
            <v-form v-if="roomFormVisible" @submit.prevent="saveRoom" class="mb-4">
              <v-text-field v-model="newRoomName" label="Name" required />
              <v-btn color="secondary" type="submit" :loading="isSavingRoom">Save Room</v-btn>
              <v-btn class="ml-2" @click="roomFormVisible = false">Cancel</v-btn>
            </v-form>
            <v-data-table
              v-model:sort-by="roomSort"
              :headers="roomHeaders"
              :items="roomsLocation.rooms"
              item-value="id"
              :items-per-page="-1"
              hide-default-footer
              hover>
              <template #item="{ item }">
                <tr>
                  <td>
                    <v-text-field
                      v-if="editingRoomId === item.id"
                      v-model="editingRoomName"
                      density="compact"
                      hide-details
                      @keyup.enter="saveRoomEdit(item.id)" />
                    <span v-else>{{ item.name }}</span>
                  </td>
                  <td class="text-right text-no-wrap">
                    <template v-if="editingRoomId === item.id">
                      <v-btn
                        size="small"
                        color="primary"
                        class="mr-2"
                        :loading="isSavingRoomEdit"
                        @click="saveRoomEdit(item.id)">
                        Save
                      </v-btn>
                      <v-btn size="small" @click="cancelRoomEdit">Cancel</v-btn>
                    </template>
                    <template v-else>
                      <v-btn size="small" class="mr-2" @click="startRoomEdit(item)">Edit</v-btn>
                      <v-btn size="small" color="error" @click="openRoomRemove(item)">Delete</v-btn>
                    </template>
                  </td>
                </tr>
              </template>
              <template #no-data>
                <div class="text-center py-10">
                  <p class="text-body-large">No rooms for this location yet.</p>
                </div>
              </template>
            </v-data-table>
          </template>
        </v-card-text>
      </v-card>
    </v-window-item>

    <v-window-item value="disciplines">
      <classification-settings
        entity="disciplines"
        :items="data.disciplines"
        :disciplines="data.disciplines"
        @changed="refreshClassifications" />
    </v-window-item>

    <v-window-item value="competencies">
      <classification-settings
        entity="competencies"
        :items="data.competencies"
        :disciplines="data.disciplines"
        @changed="refreshClassifications" />
    </v-window-item>

    <v-window-item value="payBands">
      <classification-settings
        entity="pay-bands"
        :items="data.payBands"
        :disciplines="data.disciplines"
        @changed="refreshClassifications" />
    </v-window-item>

    <v-window-item value="roles">
      <v-card>
        <template #title>Roles</template>
        <template #append>
          <v-btn color="secondary" size="small" @click="startRole">Add role</v-btn>
        </template>
        <v-dialog
          v-model="roleFormVisible"
          max-width="760"
          :persistent="isSavingRole || isRemoving">
          <v-card>
            <v-card-title>{{ roleId === null ? "Add role" : "Edit role" }}</v-card-title>
            <v-card-text>
              <notice-message v-if="roleError" type="error">{{ roleError }}</notice-message>
              <v-form @submit.prevent="requestRoleSave">
                <v-row>
                  <v-col cols="12" md="3">
                    <v-text-field v-model="roleForm.name" label="Name" required />
                  </v-col>
                  <v-col cols="12" md="5">
                    <v-text-field v-model="roleForm.title" label="Title" required />
                  </v-col>
                  <v-col cols="12" md="4">
                    <v-select
                      v-model="roleForm.payBandId"
                      :items="data.payBands"
                      item-title="name"
                      item-value="id"
                      label="Pay band *"
                      required />
                  </v-col>
                  <v-col cols="12" md="6">
                    <v-select
                      v-model="roleForm.disciplineId"
                      :items="data.disciplines"
                      item-title="name"
                      item-value="id"
                      label="Discipline *"
                      required
                      @update:model-value="clearCompetency" />
                  </v-col>
                  <v-col cols="12" md="6">
                    <v-select
                      v-model="roleForm.competencyId"
                      :items="competencyOptions"
                      item-title="name"
                      item-value="id"
                      label="Competency *"
                      required
                      :disabled="!roleForm.disciplineId"
                      :hint="
                        roleForm.disciplineId && competencyOptions.length === 0
                          ? 'Add a competency for this discipline in the Competencies tab first.'
                          : ''
                      "
                      persistent-hint />
                  </v-col>
                </v-row>
                <v-btn
                  v-if="roleId !== null"
                  color="error"
                  variant="text"
                  class="mr-4"
                  @click="remove('roles', roleId)">
                  Delete
                </v-btn>
                <v-btn color="secondary" type="submit" :disabled="isSavingRole">Save role</v-btn>
                <v-btn class="ml-2" variant="text" @click="roleFormVisible = false">Cancel</v-btn>
              </v-form>
            </v-card-text>
          </v-card>
        </v-dialog>
        <v-card-text>
          <v-row>
            <v-col cols="12">
              <v-text-field
                v-model="roleSearch"
                label="Search"
                density="compact"
                clearable
                hide-details />
            </v-col>
          </v-row>
          <p class="text-medium-emphasis text-body-medium mt-3 mb-0">
            Showing {{ filteredRoles.length }} of {{ data.roles.length }}
          </p>
        </v-card-text>
        <v-data-table
          v-model:sort-by="roleSort"
          :headers="roleHeaders"
          :items="filteredRoles"
          item-value="id"
          :items-per-page="-1"
          hide-default-footer
          hover>
          <template #item="{ item }">
            <tr>
              <td>{{ item.name }}</td>
              <td>{{ item.title }}</td>
              <td>{{ item.payBandName ?? "" }}</td>
              <td>{{ item.competencyName ?? "" }}</td>
              <td>{{ item.disciplineName ?? "" }}</td>
              <td class="text-right text-no-wrap">
                <v-btn size="small" @click="editRole(item)">Edit</v-btn>
              </td>
            </tr>
          </template>
          <template #no-data>
            <div class="text-center py-10">
              <p class="text-body-large">No roles found.</p>
              <v-btn v-if="roleSearch" variant="text" @click="roleSearch = ''">Clear filters</v-btn>
            </div>
          </template>
        </v-data-table>
      </v-card>
    </v-window-item>

    <v-window-item value="statuses">
      <v-card>
        <template #title>RAR Statuses</template>
        <template #append>
          <v-btn color="secondary" size="small" @click="startStatus">Add status</v-btn>
        </template>
        <v-card-text v-if="statusFormVisible">
          <v-form @submit.prevent="saveStatus">
            <v-row>
              <v-col cols="12" md="6">
                <v-text-field v-model="statusForm.name" label="Name" required />
              </v-col>
              <v-col cols="12" md="6">
                <v-text-field
                  v-model.number="statusForm.sortOrder"
                  label="Display order"
                  type="number"
                  min="0"
                  required />
              </v-col>
              <v-col cols="12" md="6">
                <v-select v-model="statusForm.stage" :items="stageOptions" label="Stage" required />
              </v-col>
              <v-col cols="12" md="6">
                <v-text-field v-model="statusForm.color" label="Colour" type="color" required />
              </v-col>
            </v-row>
            <v-btn color="primary" type="submit">Save status</v-btn>
            <v-btn class="ml-2" @click="statusFormVisible = false">Cancel</v-btn>
          </v-form>
        </v-card-text>
        <v-data-table
          v-model:sort-by="statusSort"
          :headers="statusHeaders"
          :items="data.statuses"
          item-value="id"
          :items-per-page="-1"
          hide-default-footer
          hover>
          <template #item="{ item }">
            <tr>
              <td>
                <v-chip :color="item.color || 'grey'">{{ item.name }}</v-chip>
              </td>
              <td>{{ item.sortOrder }}</td>
              <td>{{ stageLabels[item.stage] }}</td>
              <td class="text-right text-no-wrap">
                <v-btn size="small" class="mr-2" @click="editStatus(item)">Edit</v-btn>
                <v-btn size="small" color="error" @click="remove('statuses', item.id)">
                  Delete
                </v-btn>
              </td>
            </tr>
          </template>
          <template #no-data>
            <div class="text-center py-10">
              <p class="text-body-large">No RAR statuses configured.</p>
            </div>
          </template>
        </v-data-table>
      </v-card>
    </v-window-item>

    <v-window-item value="interviewTypes">
      <v-card>
        <template #title>Interview Types</template>
        <v-data-table
          v-model:sort-by="interviewTypeSort"
          :headers="interviewTypeHeaders"
          :items="data.interviewTypes"
          item-value="id"
          :items-per-page="-1"
          hide-default-footer
          hover>
          <template #item="{ item }">
            <tr>
              <td>{{ item.name }}</td>
              <td>{{ item.durationMinutes }} minutes</td>
              <td>
                <span v-if="item.panelRequirements.length === 0">Any two employees</span>
                <span v-else>
                  {{
                    item.panelRequirements
                      .map(
                        (requirement) => `${requirement.minCount} × ${requirement.roleName ?? "?"}`
                      )
                      .join(", ")
                  }}
                </span>
              </td>
              <td class="text-right text-no-wrap">
                <v-btn size="small" class="mr-2" @click="editInterviewType(item)">Duration</v-btn>
                <v-btn size="small" @click="editPanel(item)">Panel</v-btn>
              </td>
            </tr>
          </template>
          <template #no-data>
            <div class="text-center py-10">
              <p class="text-body-large">No interview types configured.</p>
            </div>
          </template>
        </v-data-table>
      </v-card>
    </v-window-item>

    <v-window-item value="generalSettings">
      <requisition-link-settings v-if="adminTab === 'generalSettings'" />
    </v-window-item>

    <v-window-item value="organisation">
      <organisation-settings v-if="adminTab === 'organisation'" />
    </v-window-item>

    <v-window-item value="emailNotifications">
      <email-notification-settings v-if="adminTab === 'emailNotifications'" />
    </v-window-item>
  </v-window>

  <v-dialog v-model="showLocationDialog" max-width="560">
    <v-card>
      <v-card-title>Edit location</v-card-title>
      <v-card-text>
        <notice-message type="error" v-if="locationDialogError">
          {{ locationDialogError }}
        </notice-message>
        <v-text-field v-model="locationHoursForm.name" label="Name" />
        <v-combobox
          v-model="locationHoursForm.timeZone"
          :items="commonTimeZones"
          label="Time zone (IANA)" />
        <v-row>
          <!-- Selects keep time fields full-width and avoid unthemed native time popups. -->
          <v-col cols="12" md="6">
            <v-select v-model="locationHoursForm.opensAt" :items="boundaries" label="Opens" />
          </v-col>
          <v-col cols="12" md="6">
            <v-select v-model="locationHoursForm.closesAt" :items="boundaries" label="Closes" />
          </v-col>
        </v-row>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="showLocationDialog = false">Cancel</v-btn>
        <v-btn color="secondary" :loading="isSavingLocation" @click="saveLocationHours">Save</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <v-dialog v-model="showDurationDialog" max-width="420">
    <v-card>
      <v-card-title>Duration - {{ interviewType?.name }}</v-card-title>
      <v-card-text>
        <notice-message type="error" v-if="durationError">{{ durationError }}</notice-message>
        <v-text-field
          v-model.number="durationForm.durationMinutes"
          label="Minutes"
          type="number"
          min="1"
          max="480" />
        <p class="text-body-small text-medium-emphasis mt-2">
          Interviews already scheduled keep the duration they were booked with.
        </p>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="showDurationDialog = false">Cancel</v-btn>
        <v-btn color="secondary" :loading="isSavingDuration" @click="saveDuration">Save</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <v-dialog v-model="showPanelDialog" max-width="560">
    <v-card>
      <v-card-title>Panel requirements - {{ interviewType?.name }}</v-card-title>
      <v-card-text>
        <notice-message type="error" v-if="panelError">{{ panelError }}</notice-message>
        <div
          v-for="requirement in interviewType?.panelRequirements ?? []"
          :key="requirement.id"
          class="d-flex align-center justify-space-between">
          <span>{{ requirement.minCount }} × {{ requirement.roleName ?? "?" }}</span>
          <v-btn
            size="small"
            color="error"
            variant="text"
            @click="removePanelRequirement(requirement.id)">
            Delete
          </v-btn>
        </div>
        <p
          v-if="(interviewType?.panelRequirements ?? []).length === 0"
          class="text-medium-emphasis">
          No requirements - any two employees may sit on this panel.
        </p>
        <v-row density="compact" class="mt-2">
          <v-col cols="12" md="8">
            <v-select
              v-model="panelForm.roleId"
              :items="data.roles"
              item-title="title"
              item-value="id"
              label="Job role" />
          </v-col>
          <v-col cols="12" md="4">
            <v-text-field
              v-model.number="panelForm.minCount"
              label="Needed"
              type="number"
              min="1"
              max="20" />
          </v-col>
        </v-row>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="showPanelDialog = false">Done</v-btn>
        <v-btn color="secondary" :loading="isSavingPanel" @click="addPanelRequirement">
          Add requirement
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-model="showRemoveDialog"
    title="Delete this setting?"
    message="This will permanently remove the setting. Any references to it may be affected."
    confirm-label="Delete"
    confirm-color="error"
    :loading="isRemoving"
    :error="removeError"
    @confirm="confirmRemove" />

  <confirm-dialog
    v-model="showRoleSave"
    title="Save role?"
    :message="`Save ${roleForm.name}?`"
    confirm-label="Save"
    :loading="isSavingRole"
    :error="roleError"
    @confirm="saveRole" />

  <confirm-dialog
    v-model="showRoomRemoveDialog"
    title="Delete this room?"
    :message="roomRemoveMessage"
    confirm-label="Delete"
    confirm-color="error"
    :loading="isRemovingRoom"
    :error="roomRemoveError"
    @confirm="confirmRoomRemove" />
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { clockBoundaries } from "@nlistly/shared";
import type { AdminData, LocationInput, RoleInput, StatusInput } from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import ClassificationSettings from "@/components/settings/ClassificationSettings.vue";
import RequisitionLinkSettings from "@/components/settings/RequisitionLinkSettings.vue";
import OrganisationSettings from "@/components/settings/OrganisationSettings.vue";
import EmailNotificationSettings from "@/components/platform/EmailNotificationSettings.vue";

type Entity = "roles" | "locations" | "statuses";
const emptyData: AdminData = {
  roles: [],
  locations: [],
  statuses: [],
  teams: [],
  questions: [],
  interviewTypes: [],
  disciplines: [],
  competencies: [],
  payBands: [],
};
const data = ref<AdminData>(emptyData);
const isLoading = ref(true);
const pageError = ref("");
const adminTab = ref("locations");
const roleFormVisible = ref(false);
const roleSearch = ref<string | null>("");
const filteredRoles = computed(() => {
  const term = (roleSearch.value ?? "").trim().toLowerCase();
  return data.value.roles.filter((role) =>
    [role.name, role.title, role.payBandName, role.competencyName, role.disciplineName]
      .join(" ")
      .toLowerCase()
      .includes(term)
  );
});
const locationFormVisible = ref(false);
const statusFormVisible = ref(false);

const roleId = ref<number | null>(null);
const locationId = ref<number | null>(null);
const statusId = ref<number | null>(null);

const roleError = ref("");
const showRoleSave = ref(false);
const isSavingRole = ref(false);
const roleForm = ref<
  Omit<RoleInput, "competencyId" | "payBandId"> & {
    competencyId: number | null;
    disciplineId: number | null;
    payBandId: number | null;
  }
>({
  name: "",
  title: "",
  payBandId: null,
  competencyId: null,
  disciplineId: null,
});
const locationForm = ref<LocationInput>({ name: "" });
const statusForm = ref<StatusInput>({
  name: "",
  sortOrder: 0,
  stage: "in_progress",
  color: "#9e9e9e",
});

const showRemoveDialog = ref(false);
const pendingRemoveEntity = ref<Entity | null>(null);
const pendingRemoveId = ref<number | null>(null);
const isRemoving = ref(false);
const removeError = ref("");

type AdminHeader =
  { title: string; key: string } | { title: string; key: string; sortable: false; fixed: "end" };

const roleHeaders: AdminHeader[] = [
  { title: "Name", key: "name" },
  { title: "Title", key: "title" },
  { title: "Pay band", key: "payBandName" },
  { title: "Competency", key: "competencyName" },
  { title: "Discipline", key: "disciplineName" },
  { title: "Actions", key: "actions", sortable: false, fixed: "end" },
];
const locationHeaders: AdminHeader[] = [
  { title: "Name", key: "name" },
  { title: "Time zone", key: "timeZone" },
  { title: "Hours", key: "hours", sortable: false },
  { title: "Actions", key: "actions", sortable: false, fixed: "end" },
];
const roomHeaders: AdminHeader[] = [
  { title: "Room", key: "name" },
  { title: "Actions", key: "actions", sortable: false, fixed: "end" },
];
const statusHeaders: AdminHeader[] = [
  { title: "Name", key: "name" },
  { title: "Display order", key: "sortOrder" },
  { title: "Stage", key: "stage", sortable: false },
  { title: "Actions", key: "actions", sortable: false, fixed: "end" },
];
const stageOptions = [
  { title: "Start (initial state)", value: "start" },
  { title: "In progress", value: "in_progress" },
  { title: "End (final state)", value: "end" },
];
const stageLabels: Record<AdminData["statuses"][number]["stage"], string> = {
  start: "Start",
  in_progress: "In progress",
  end: "End",
};
const roleSort = ref<Array<{ key: string; order: "asc" | "desc" }>>([
  { key: "name", order: "asc" },
]);
const competencyOptions = computed(() =>
  data.value.competencies.filter((c) => c.disciplineId === roleForm.value.disciplineId)
);
const clearCompetency = () => {
  roleForm.value.competencyId = null;
};
const locationSort = ref<Array<{ key: string; order: "asc" | "desc" }>>([
  { key: "name", order: "asc" },
]);

const roomSort = ref<Array<{ key: string; order: "asc" | "desc" }>>([
  { key: "name", order: "asc" },
]);
const statusSort = ref<Array<{ key: string; order: "asc" | "desc" }>>([
  { key: "sortOrder", order: "asc" },
]);
const interviewTypeHeaders: AdminHeader[] = [
  { title: "Round", key: "name" },
  { title: "Duration", key: "durationMinutes" },
  { title: "Panel", key: "panel", sortable: false },
  { title: "Actions", key: "actions", sortable: false, fixed: "end" },
];
const interviewTypeSort = ref<Array<{ key: string; order: "asc" | "desc" }>>([
  { key: "name", order: "asc" },
]);

// Suggestions only; the server validates typed IANA zones against its runtime.
const commonTimeZones = [
  "Australia/Adelaide",
  "Australia/Brisbane",
  "Australia/Darwin",
  "Australia/Hobart",
  "Australia/Melbourne",
  "Australia/Perth",
  "Australia/Sydney",
  "UTC",
];

const boundaries = clockBoundaries();

function clockLabel(clock: string): string {
  return clock.slice(0, 5);
}

const showLocationDialog = ref(false);
const locationDialogError = ref("");
const isSavingLocation = ref(false);
const locationHoursForm = ref({ name: "", timeZone: "", opensAt: "", closesAt: "" });
const editingLocationId = ref<number | null>(null);

const roomsError = ref("");
const isSavingRoom = ref(false);
const roomFormVisible = ref(false);
const newRoomName = ref("");
const roomsLocationId = ref<number | null>(null);
const roomsLocation = computed(
  () => data.value.locations.find((location) => location.id === roomsLocationId.value) ?? null
);
const editingRoomId = ref<number | null>(null);
const editingRoomName = ref("");
const isSavingRoomEdit = ref(false);
const showRoomRemoveDialog = ref(false);
const pendingRoomId = ref<number | null>(null);
const pendingRoomName = ref("");
const isRemovingRoom = ref(false);
const roomRemoveError = ref("");
const roomRemoveMessage = computed(() =>
  pendingRoomName.value
    ? `“${pendingRoomName.value}” will be removed permanently. A room cannot be deleted while an interview is booked in it.`
    : "This room will be removed permanently."
);

const showDurationDialog = ref(false);
const durationError = ref("");
const isSavingDuration = ref(false);
const durationForm = ref({ durationMinutes: 60 });
const editingTypeId = ref<number | null>(null);

const showPanelDialog = ref(false);
const panelError = ref("");
const isSavingPanel = ref(false);
const panelForm = ref<{ roleId: number | null; minCount: number }>({ roleId: null, minCount: 1 });

const interviewType = computed(
  () => data.value.interviewTypes.find((type) => type.id === editingTypeId.value) ?? null
);

async function load() {
  const response = await fetch("/api/admin");
  if (response.status === 403) throw new Error("Administrator access required.");
  if (!response.ok) throw new Error("Unable to load administration settings.");
  data.value = await response.json();
}
async function save(entity: Entity, id: number | null, body: unknown) {
  const response = await fetch(`/api/admin/${entity}${id ? `/${id}` : ""}`, {
    method: id ? "PATCH" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error((await response.json()).error ?? "Unable to save setting.");
  await load();
}
function startRole() {
  roleId.value = null;
  roleForm.value = { name: "", title: "", payBandId: null, competencyId: null, disciplineId: null };
  roleError.value = "";
  roleFormVisible.value = true;
}
function editRole(role: AdminData["roles"][number]) {
  roleId.value = role.id;
  roleForm.value = {
    name: role.name,
    title: role.title,
    payBandId: role.payBandId,
    competencyId: role.competencyId ?? null,
    disciplineId: role.disciplineId ?? null,
  };
  roleError.value = "";
  roleFormVisible.value = true;
}
function startLocation() {
  locationId.value = null;
  locationForm.value = { name: "" };
  locationFormVisible.value = true;
}
function editLocation(location: AdminData["locations"][number]) {
  editingLocationId.value = location.id;
  locationHoursForm.value = {
    name: location.name,
    timeZone: location.timeZone,
    opensAt: clockLabel(location.opensAt),
    closesAt: clockLabel(location.closesAt),
  };
  locationDialogError.value = "";
  isSavingLocation.value = false;
  showLocationDialog.value = true;
}

/** Name and hours have separate endpoints; send only changed fields so renaming cannot reset hours. */
async function saveLocationHours() {
  const id = editingLocationId.value;
  const form = locationHoursForm.value;
  const current = data.value.locations.find((location) => location.id === id);
  if (!id || !current) return;
  if (form.name.trim().length === 0) {
    locationDialogError.value = "A name is required.";
    return;
  }
  if (!form.timeZone.trim() || !form.opensAt || !form.closesAt) {
    locationDialogError.value = "A time zone and opening/closing times are required.";
    return;
  }
  isSavingLocation.value = true;
  locationDialogError.value = "";
  try {
    await action(async () => {
      if (form.name.trim() !== current.name) {
        await save("locations", id, { name: form.name.trim() });
      }
      const hours = {
        timeZone: form.timeZone.trim(),
        opensAt: form.opensAt,
        closesAt: form.closesAt,
      };
      if (
        hours.timeZone !== current.timeZone ||
        hours.opensAt !== current.opensAt ||
        hours.closesAt !== current.closesAt
      ) {
        const response = await fetch(`/api/admin/locations/${id}/hours`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(hours),
        });
        if (!response.ok) {
          throw new Error((await response.json()).error ?? "Unable to save business hours.");
        }
        await load();
      }
    });
    if (!pageError.value) showLocationDialog.value = false;
  } finally {
    isSavingLocation.value = false;
  }
}

function resetRoomsEditor() {
  newRoomName.value = "";
  roomsError.value = "";
  roomFormVisible.value = false;
  cancelRoomEdit();
}

function startRoom() {
  newRoomName.value = "";
  roomsError.value = "";
  roomFormVisible.value = true;
}

async function saveRoom() {
  const id = roomsLocationId.value;
  if (!id || newRoomName.value.trim().length === 0 || isSavingRoom.value) return;
  isSavingRoom.value = true;
  roomsError.value = "";
  try {
    const response = await fetch(`/api/admin/locations/${id}/rooms`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newRoomName.value.trim() }),
    });
    if (!response.ok) {
      roomsError.value = (await response.json()).error ?? "Unable to add the room.";
      return;
    }
    newRoomName.value = "";
    await load();
    roomFormVisible.value = false;
  } catch (error) {
    roomsError.value = error instanceof Error ? error.message : "Unable to add the room.";
  } finally {
    isSavingRoom.value = false;
  }
}

function startRoomEdit(room: { id: number; name: string }) {
  editingRoomId.value = room.id;
  editingRoomName.value = room.name;
  isSavingRoomEdit.value = false;
  roomsError.value = "";
}

function cancelRoomEdit() {
  editingRoomId.value = null;
  editingRoomName.value = "";
  isSavingRoomEdit.value = false;
}

async function saveRoomEdit(roomId: number) {
  const name = editingRoomName.value.trim();
  if (name.length === 0 || isSavingRoomEdit.value) return;
  isSavingRoomEdit.value = true;
  roomsError.value = "";
  try {
    const response = await fetch(`/api/admin/rooms/${roomId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!response.ok) {
      roomsError.value = (await response.json()).error ?? "Unable to rename the room.";
      return;
    }
    cancelRoomEdit();
    await load();
  } catch (error) {
    roomsError.value = error instanceof Error ? error.message : "Unable to rename the room.";
  } finally {
    isSavingRoomEdit.value = false;
  }
}

function openRoomRemove(room: { id: number; name: string }) {
  pendingRoomId.value = room.id;
  pendingRoomName.value = room.name;
  roomRemoveError.value = "";
  isRemovingRoom.value = false;
  showRoomRemoveDialog.value = true;
}

async function confirmRoomRemove() {
  const id = pendingRoomId.value;
  if (id === null || isRemovingRoom.value) return;
  isRemovingRoom.value = true;
  roomRemoveError.value = "";
  try {
    const response = await fetch(`/api/admin/rooms/${id}`, { method: "DELETE" });
    if (!response.ok) {
      roomRemoveError.value = (await response.json()).error ?? "Unable to delete the room.";
      return;
    }
    cancelRoomEdit();
    await load();
    showRoomRemoveDialog.value = false;
  } catch (error) {
    roomRemoveError.value = error instanceof Error ? error.message : "Unable to delete the room.";
  } finally {
    isRemovingRoom.value = false;
  }
}

function editInterviewType(type: AdminData["interviewTypes"][number]) {
  editingTypeId.value = type.id;
  durationForm.value = { durationMinutes: type.durationMinutes };
  durationError.value = "";
  isSavingDuration.value = false;
  showDurationDialog.value = true;
}

async function saveDuration() {
  const id = editingTypeId.value;
  if (!id || isSavingDuration.value) return;
  isSavingDuration.value = true;
  durationError.value = "";
  try {
    const response = await fetch(`/api/admin/interview-types/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ durationMinutes: durationForm.value.durationMinutes }),
    });
    if (!response.ok) {
      durationError.value = (await response.json()).error ?? "Unable to save the duration.";
      return;
    }
    await load();
    showDurationDialog.value = false;
  } catch (error) {
    durationError.value = error instanceof Error ? error.message : "Unable to save the duration.";
  } finally {
    isSavingDuration.value = false;
  }
}

function editPanel(type: AdminData["interviewTypes"][number]) {
  editingTypeId.value = type.id;
  panelForm.value = { roleId: null, minCount: 1 };
  panelError.value = "";
  isSavingPanel.value = false;
  showPanelDialog.value = true;
}

async function addPanelRequirement() {
  const id = editingTypeId.value;
  const { roleId, minCount } = panelForm.value;
  if (!id || !roleId || isSavingPanel.value) {
    if (!roleId) panelError.value = "Choose a job role.";
    return;
  }
  isSavingPanel.value = true;
  panelError.value = "";
  try {
    const response = await fetch(`/api/admin/interview-types/${id}/panel-requirements`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roleId, minCount }),
    });
    if (!response.ok) {
      panelError.value = (await response.json()).error ?? "Unable to add the requirement.";
      return;
    }
    panelForm.value = { roleId: null, minCount: 1 };
    await load();
  } catch (error) {
    panelError.value = error instanceof Error ? error.message : "Unable to add the requirement.";
  } finally {
    isSavingPanel.value = false;
  }
}

async function removePanelRequirement(requirementId: number) {
  panelError.value = "";
  try {
    const response = await fetch(`/api/admin/panel-requirements/${requirementId}`, {
      method: "DELETE",
    });
    if (!response.ok) {
      panelError.value = (await response.json()).error ?? "Unable to delete the requirement.";
      return;
    }
    await load();
  } catch (error) {
    panelError.value = error instanceof Error ? error.message : "Unable to delete the requirement.";
  }
}
function startStatus() {
  statusId.value = null;
  statusForm.value = { name: "", sortOrder: 0, stage: "in_progress", color: "#9e9e9e" };
  statusFormVisible.value = true;
}
function editStatus(status: AdminData["statuses"][number]) {
  statusId.value = status.id;
  statusForm.value = {
    name: status.name,
    sortOrder: status.sortOrder,
    stage: status.stage,
    color: status.color ?? "#9e9e9e",
  };
  statusFormVisible.value = true;
}
function requestRoleSave() {
  const form = roleForm.value;
  if (
    !form.name.trim() ||
    !form.title.trim() ||
    !data.value.payBands.some((b) => b.id === form.payBandId) ||
    !competencyOptions.value.some((c) => c.id === form.competencyId)
  ) {
    roleError.value =
      "Enter a name, title, pay band, discipline and a competency belonging to that discipline.";
    return;
  }
  roleError.value = "";
  showRoleSave.value = true;
}
async function saveRole() {
  if (
    isSavingRole.value ||
    roleForm.value.competencyId === null ||
    roleForm.value.payBandId === null
  )
    return;
  isSavingRole.value = true;
  roleError.value = "";
  try {
    const form = roleForm.value;
    await save("roles", roleId.value, {
      name: form.name.trim(),
      title: form.title.trim(),
      payBandId: form.payBandId,
      competencyId: form.competencyId,
    });
    showRoleSave.value = false;
    roleFormVisible.value = false;
  } catch (error) {
    roleError.value = error instanceof Error ? error.message : "Unable to save role.";
  } finally {
    isSavingRole.value = false;
  }
}
async function refreshClassifications() {
  await action(load);
}
async function saveLocation() {
  await action(() => save("locations", locationId.value, locationForm.value));
  locationFormVisible.value = false;
}
async function saveStatus() {
  await action(async () => {
    await save("statuses", statusId.value, statusForm.value);
    statusFormVisible.value = false;
  });
}

function remove(entity: Entity, id: number) {
  pendingRemoveEntity.value = entity;
  pendingRemoveId.value = id;
  removeError.value = "";
  isRemoving.value = false;
  showRemoveDialog.value = true;
}
async function confirmRemove() {
  const entity = pendingRemoveEntity.value;
  const id = pendingRemoveId.value;
  if (!entity || id === null || isRemoving.value) return;
  isRemoving.value = true;
  removeError.value = "";
  try {
    const response = await fetch(`/api/admin/${entity}/${id}`, { method: "DELETE" });
    if (!response.ok) {
      removeError.value = (await response.json()).error ?? "Unable to delete setting.";
      return;
    }
    await load();
    if (entity === "locations" && roomsLocationId.value === id) {
      roomsLocationId.value = null;
      cancelRoomEdit();
    }
    showRemoveDialog.value = false;
    if (entity === "roles") roleFormVisible.value = false;
  } catch (error) {
    removeError.value = error instanceof Error ? error.message : "Unable to delete setting.";
  } finally {
    isRemoving.value = false;
  }
}
async function action(operation: () => Promise<void>) {
  pageError.value = "";
  try {
    await operation();
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : "Unable to update setting.";
  }
}
onMounted(async () => {
  try {
    await load();
  } catch (error) {
    pageError.value =
      error instanceof Error ? error.message : "Unable to load administration settings.";
  } finally {
    isLoading.value = false;
  }
});
</script>
