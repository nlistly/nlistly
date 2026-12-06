<template>
  <page-header
    title="Applicants"
    subtitle="Applicant identities and their recruitment applications." />
  <notice-message type="error" v-if="pageError">{{ pageError }}</notice-message>
  <loading-indicator v-if="loading" />

  <v-card v-else>
    <v-card-text>
      <v-row class="align-center" density="compact">
        <v-col cols="12">
          <v-text-field
            v-model="search"
            label="Search"
            prepend-inner-icon="mdi-magnify"
            density="compact" />
        </v-col>
      </v-row>
      <v-btn color="warning" size="small" @click="clearFilters">Clear filters</v-btn>
      <p class="text-medium-emphasis text-body-medium mx-0 my-3 pa-0">
        Showing {{ filteredData.length }} of {{ applicantProfiles.length }} applicants
      </p>
    </v-card-text>

    <v-data-table
      v-model:sort-by="sortBy"
      :headers="headers"
      :items="filteredData"
      item-value="id"
      :items-per-page="10"
      density="comfortable"
      hover>
      <template #item="{ item }">
        <tr>
          <td>{{ item.firstName }}</td>
          <td>{{ item.lastName }}</td>
          <td>{{ item.applicationCount }}</td>
          <td>
            <v-btn
              v-if="item.employeeId !== null && can('manage:people')"
              size="small"
              :to="employeeLink(item.employeeId)">
              {{ item.employeeName ?? `Employee #${item.employeeId}` }}
            </v-btn>
            <span v-else>
              {{
                item.employeeName ??
                (item.employeeId !== null ? `Employee #${item.employeeId}` : "Not linked")
              }}
            </span>
          </td>
          <td class="text-right text-no-wrap">
            <v-btn size="small" color="primary" @click="openDetail(item.id)">Details</v-btn>
          </td>
        </tr>
      </template>

      <template #no-data>
        <div class="text-center py-10">
          <p class="text-body-large">No results.</p>
          <v-btn class="mt-2" color="warning" @click="clearFilters">Clear filters</v-btn>
        </div>
      </template>
    </v-data-table>
  </v-card>

  <v-dialog v-if="can('manage:applicants')" v-model="showDetail" max-width="760">
    <v-card>
      <v-card-title>Applicant details</v-card-title>
      <v-card-text>
        <notice-message v-if="detailError" type="error">{{ detailError }}</notice-message>
        <loading-indicator v-if="detailLoading" />
        <template v-else-if="detail">
          <v-row density="compact">
            <v-col cols="12" md="6">
              <v-text-field v-model="form.firstName" label="First name *" required readonly />
            </v-col>
            <v-col cols="12" md="6">
              <v-text-field v-model="form.lastName" label="Last name *" required readonly />
            </v-col>
            <v-col cols="12" md="6">
              <h3>Applications ({{ detail.applications.length }})</h3>
              <p v-if="!detail.applications.length">No applications yet.</p>
              <div
                v-for="application in detail.applications"
                :key="application.id"
                class="d-flex align-center mb-2">
                <v-btn
                  data-test="application-link"
                  variant="text"
                  :to="`/rar/${application.rarId}?applicantId=${application.id}`">
                  {{ application.rarReq ?? `RAR #${application.rarId}` }}
                </v-btn>
                <v-chip size="small" variant="outlined">
                  {{ application.workflowStateName ?? "No workflow state" }}
                </v-chip>
              </div>
            </v-col>
            <v-col cols="12" md="6">
              <h3>Linked employee</h3>
              <v-btn
                v-if="detail.employeeId !== null && can('manage:people')"
                variant="text"
                :to="employeeLink(detail.employeeId)">
                View employee
              </v-btn>
              <v-btn
                v-if="
                  detail.employeeId === null &&
                  detail.availableForEmployeeLink !== false &&
                  can('manage:people')
                "
                data-test="employee-action"
                variant="outlined"
                color="secondary"
                @click="showEmployee = true">
                Create or link employee
              </v-btn>
            </v-col>
          </v-row>
          <v-row>
            <v-col>
              <v-btn class="mr-2" @click="showDetail = false">Close</v-btn>
              <v-btn
                data-test="delete-applicant"
                color="error"
                :disabled="!!deleteBlockedReason"
                @click="requestDelete">
                Delete
              </v-btn>
            </v-col>
          </v-row>
        </template>
      </v-card-text>
    </v-card>
  </v-dialog>

  <confirm-dialog
    v-model="showDelete"
    title="Delete applicant?"
    message="This permanently removes this applicant identity. Applications and linked employees prevent deletion."
    confirm-label="Delete"
    confirm-color="error"
    :loading="saving"
    :error="deleteError"
    @confirm="deleteApplicant" />

  <ApplicantEmployeeDialog
    v-if="showEmployee && detail && showDetail && can('manage:people')"
    :key="detail.id"
    :profile-id="detail.id"
    :profile="detail"
    @close="showEmployee = false"
    @saved="employeeSaved" />
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import type {
  ApplicantProfile,
  ApplicantProfileDetail,
  ApplicantProfileInput,
} from "@nlistly/shared";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import ApplicantEmployeeDialog from "@/components/recruitment/ApplicantEmployeeDialog.vue";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";

const router = useRouter();
const { getMe, can } = useCurrentUser();
const applicantProfiles = ref<ApplicantProfile[]>([]);
const loading = ref(true);
const pageError = ref("");
const search = ref("");
const sortBy = ref<Array<{ key: string; order: "asc" | "desc" }>>([
  { key: "lastName", order: "asc" },
]);
const headers: Array<
  { title: string; key: string } | { title: string; key: string; sortable: false; fixed: "end" }
> = [
  { title: "First name", key: "firstName" },
  { title: "Last name", key: "lastName" },
  { title: "Applications", key: "applicationCount" },
  { title: "Linked employee", key: "employeeName" },
  { title: "Actions", key: "actions", sortable: false, fixed: "end" },
];
const filteredData = computed(() =>
  applicantProfiles.value.filter((candidate) =>
    `${candidate.firstName} ${candidate.lastName}`
      .toLowerCase()
      .includes((search.value ?? "").trim().toLowerCase())
  )
);
function clearFilters() {
  search.value = "";
}
const showDetail = ref(false);
const detail = ref<ApplicantProfileDetail | null>(null);
const detailLoading = ref(false);
const detailError = ref("");
const form = ref<ApplicantProfileInput>({ firstName: "", lastName: "" });
watch(showDetail, (isOpen) => {
  if (!isOpen) {
    ++detailSequence;
    showEmployee.value = false;
  }
});
const saving = ref(false);
const showDelete = ref(false);
const deleteError = ref("");
const deleteBlockedReason = computed(() =>
  detail.value?.employeeId != null
    ? "A linked employee prevents deletion."
    : (detail.value?.applicationCount ?? 0) > 0 || (detail.value?.applications.length ?? 0) > 0
      ? "Existing applications prevent deletion. Application history is retained."
      : ""
);
const employeeLink = (id: number) => `/employees?employeeId=${id}`;
const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;
async function read<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok)
    throw new Error((await response.json()).error ?? "Unable to complete the applicant request.");
  return (await response.json()) as T;
}
async function loadApplicantProfiles() {
  applicantProfiles.value = await read<ApplicantProfile[]>("/api/applicant-profiles");
}
let detailSequence = 0;
async function openDetail(id: number) {
  const sequence = ++detailSequence;
  detail.value = null;
  detailError.value = "";
  showDetail.value = true;
  detailLoading.value = true;
  try {
    const candidate = await read<ApplicantProfileDetail>(`/api/applicant-profiles/${id}`);
    if (sequence !== detailSequence) return;
    detail.value = candidate;
    form.value = { firstName: candidate.firstName, lastName: candidate.lastName };
  } catch (error) {
    if (sequence === detailSequence)
      detailError.value = errorMessage(error, "Unable to load applicant.");
  } finally {
    if (sequence === detailSequence) detailLoading.value = false;
  }
}
function requestDelete() {
  if (deleteBlockedReason.value || !detail.value) return;
  deleteError.value = "";
  showDelete.value = true;
}
async function deleteApplicant() {
  if (!detail.value || deleteBlockedReason.value || saving.value || !can("manage:applicants"))
    return;
  saving.value = true;
  try {
    const response = await fetch(`/api/applicant-profiles/${detail.value.id}`, {
      method: "DELETE",
    });
    if (!response.ok)
      throw new Error((await response.json()).error ?? "Unable to delete applicant.");
    await loadApplicantProfiles();
    showDelete.value = false;
    showDetail.value = false;
  } catch (error) {
    deleteError.value = errorMessage(error, "Unable to delete applicant.");
  } finally {
    saving.value = false;
  }
}
const showEmployee = ref(false);
async function employeeSaved(updated: ApplicantProfileDetail) {
  detail.value = updated;
  showEmployee.value = false;
  try {
    await loadApplicantProfiles();
  } catch (error) {
    detailError.value = errorMessage(error, "Unable to refresh applicants.");
  }
}
onMounted(async () => {
  try {
    if (!(await getMe()) || !can("manage:applicants")) {
      await router.replace("/");
      return;
    }
    await loadApplicantProfiles();
  } catch (error) {
    pageError.value = errorMessage(error, "Unable to load applicants.");
  } finally {
    loading.value = false;
  }
});
</script>
