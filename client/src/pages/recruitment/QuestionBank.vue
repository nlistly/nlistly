<template>
  <page-header
    title="Question Bank"
    subtitle="Manage the interview questions used across the organisation." />
  <notice-message type="error" v-if="pageError">{{ pageError }}</notice-message>
  <loading-indicator v-if="loading" />

  <v-card v-else>
    <template #append>
      <v-btn color="primary" size="small" class="mr-2" @click="openReorder">Reorder</v-btn>
      <v-btn color="secondary" size="small" @click="startQuestion">Add question</v-btn>
    </template>

    <v-card-text>
      <v-row class="align-center" density="compact">
        <v-col cols="12" sm="3">
          <v-text-field v-model="search" label="Search Text" clearable density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="typeFilter"
            :items="typeOptions"
            item-title="title"
            item-value="value"
            label="Interview type"
            density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="roleFilter"
            :items="roleOptions"
            item-title="name"
            item-value="id"
            multiple
            label="Applicable Role"
            density="compact" />
        </v-col>
        <v-col cols="12" sm="3">
          <v-select
            v-model="activeFilter"
            :items="activeOptions"
            item-title="title"
            item-value="value"
            label="Status"
            density="compact"
            data-test="status-filter" />
        </v-col>
      </v-row>
      <v-btn color="warning" size="small" @click="clearFilters">Clear filters</v-btn>
      <p class="text-medium-emphasis text-body-medium mx-0 my-3 pa-0">
        Showing {{ filteredData.length }} of {{ questions.length }} questions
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
          <td>{{ item.sortOrder }}</td>
          <td class="note-cell text-no-wrap">{{ item.question }}</td>
          <td>{{ item.orgUnitName ?? "Unassigned" }}</td>
          <td>
            <v-chip
              size="small"
              :color="item.interviewType === 'technical' ? 'primary' : 'secondary'">
              {{ formatInterviewType(item.interviewType) }}
            </v-chip>
          </td>
          <td>
            <v-chip size="small" variant="outlined">
              <v-icon size="small" class="mr-1">mdi-scale-balance</v-icon>
              {{ item.weight }}
            </v-chip>
          </td>
          <td>
            <v-chip v-if="item.appliesToAllRoles" size="small" color="info">All roles</v-chip>
            <template v-else>
              <v-chip v-for="name in item.roleNames" :key="name" size="small" class="ma-1">
                {{ name }}
              </v-chip>
            </template>
          </td>
          <td>
            <v-chip size="small" :color="item.active ? 'success' : 'grey'">
              {{ item.active ? "Active" : "Inactive" }}
            </v-chip>
          </td>
          <td class="text-right text-no-wrap">
            <v-btn size="small" color="primary" class="mr-1" @click="editQuestion(item)">
              Edit
            </v-btn>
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

  <v-dialog v-model="questionFormVisible" max-width="720px">
    <v-card>
      <v-card-title class="text-headline-small">
        {{ questionId === null ? "Add question" : "Edit question" }}
      </v-card-title>
      <v-card-text>
        <notice-message type="error" v-if="questionFormError">
          {{ questionFormError }}
        </notice-message>
        <notice-message v-if="departmentError" type="error">
          {{ departmentError }}
          <v-btn variant="text" @click="loadDepartments">Retry department options</v-btn>
        </notice-message>
        <notice-message v-else-if="!departmentsLoading && !departmentChoices.length" type="warning">
          Explicit department scope is required to create a question. Ask an administrator to grant
          the appropriate scope.
        </notice-message>
        <v-form id="question-form" @submit.prevent="saveQuestion">
          <v-select
            v-model="selectedOrgUnitId"
            :items="departmentChoices"
            item-title="name"
            item-value="id"
            label="Department *"
            required
            density="compact"
            variant="outlined"
            :disabled="departmentsLoading || !!departmentError" />
          <v-text-field v-model="questionForm.question" label="Question" required autofocus />
          <v-row>
            <v-col cols="12" sm="4">
              <v-select
                v-model="questionForm.interviewType"
                label="Interview type"
                :items="typeOptions.slice(1)"
                required />
            </v-col>
            <v-col cols="12" sm="4">
              <v-select
                v-model="questionForm.weight"
                label="Weight (scoring)"
                :items="weightOptions"
                item-title="title"
                item-value="value"
                required />
            </v-col>
            <v-col cols="12" sm="4">
              <v-checkbox v-model="questionForm.appliesToAllRoles" label="Applies to all roles" />
            </v-col>
          </v-row>
          <p class="text-body-small text-medium-emphasis">
            Weights rank the importance of a question (1 = low, 5 = high). An applicant's score for
            the question is their 0–5 rating multiplied by this weight; skipped questions don't
            count toward the total.
          </p>
          <v-select
            v-if="!questionForm.appliesToAllRoles"
            v-model="questionForm.roleIds"
            label="Applies to roles"
            :items="roleOptions"
            item-title="name"
            item-value="id"
            multiple
            chips
            closable-chips
            :rules="[roleRequiredRule]" />
          <v-textarea v-model="questionForm.expectedAnswer" label="Expected answer" rows="4" />
          <v-switch
            v-if="editingQuestion"
            :model-value="editingQuestion.active"
            :disabled="togglingId !== null"
            color="success"
            label="Active"
            density="compact"
            hide-details
            inset
            :aria-label="`${editingQuestion.active ? 'Disable' : 'Enable'} question`"
            :data-test="`active-${editingQuestion.id}`"
            @update:model-value="
              (value: unknown) => editingQuestion && setActive(editingQuestion, value === true)
            " />
          <v-btn
            v-if="editingQuestion"
            class="mr-2"
            color="error"
            variant="tonal"
            :disabled="!can('delete:questions') || togglingId !== null"
            @click="askRemove(editingQuestion)">
            Delete
          </v-btn>
          <v-btn color="secondary" type="submit" :disabled="togglingId !== null">
            {{ questionId === null ? "Save question" : "Save changes" }}
          </v-btn>
          <v-btn class="ml-2" variant="text" @click="questionFormVisible = false">Cancel</v-btn>
        </v-form>
      </v-card-text>
    </v-card>
  </v-dialog>

  <v-dialog v-model="removeDialogVisible" max-width="480px">
    <v-card v-if="questionToRemove">
      <v-card-title class="text-headline-small">Delete question</v-card-title>
      <v-card-text class="text-body-large">
        Delete
        <strong>"{{ questionToRemove.question }}"</strong>
        <span>{{ "? " }}</span>
        Panel members will no longer see this question in new interviews. This cannot be undone.
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="removeDialogVisible = false">Cancel</v-btn>
        <v-btn color="error" @click="removeQuestion">Delete</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <v-dialog
    v-model="reorderDialogVisible"
    fullscreen
    scrollable
    persistent
    data-test="reorder-dialog">
    <v-card class="overflow-hidden">
      <v-card-title class="text-headline-small">Reorder questions</v-card-title>
      <div class="px-6 pb-4 flex-shrink-0">
        <v-row density="compact">
          <v-col cols="12" sm="6">
            <v-select
              :model-value="reorderType"
              :items="typeOptions.slice(1)"
              label="Interview type"
              density="compact"
              hide-details
              :disabled="isReordering"
              data-test="reorder-type"
              @update:model-value="selectReorderType" />
          </v-col>
          <v-col cols="12" sm="6">
            <v-select
              v-model="reorderRoleId"
              :items="reorderRoleOptions"
              item-title="name"
              item-value="id"
              label="Role"
              density="compact"
              hide-details
              :disabled="isReordering"
              data-test="reorder-role" />
          </v-col>
        </v-row>
        <notice-message v-if="reorderError" type="error" class="mt-3">
          {{ reorderError }}
        </notice-message>
        <span role="status" class="d-sr-only">{{ reorderAnnouncement }}</span>
      </div>
      <v-card-text data-test="reorder-scroll" @dragover.prevent="scrollReorder">
        <p v-if="!reorderType" class="text-body-medium text-medium-emphasis">
          Select an interview type to load its active questions.
        </p>
        <p v-else-if="!reorderList.length" class="text-body-medium text-medium-emphasis">
          No active questions for this interview type.
        </p>
        <p v-else id="reorder-instructions" class="text-body-medium text-medium-emphasis mb-4">
          Drag and drop cards to set the interview question order, then click Save. You can also
          focus a card and press Alt + Up or Alt + Down. Select a role to highlight applicable
          questions; dimmed cards can still be reordered.
        </p>
        <ol class="pa-0 ma-0" aria-label="Question order">
          <v-card
            v-for="(item, index) in reorderList"
            :key="item.id"
            tag="li"
            :variant="isReorderRoleApplicable(item) ? 'tonal' : 'outlined'"
            class="reorder-question d-flex align-center pa-3 mb-3"
            :class="{
              'opacity-50':
                draggedReorderId === item.id ||
                (reorderRoleId !== null && !isReorderRoleApplicable(item)),
            }"
            :color="
              reorderDropId === item.id || isReorderRoleApplicable(item) ? 'primary' : undefined
            "
            :draggable="!isReordering"
            :tabindex="isReordering ? -1 : 0"
            aria-describedby="reorder-instructions"
            :aria-label="`Question ${index + 1} of ${reorderList.length}: ${item.question}`"
            :aria-description="
              reorderRoleId === null
                ? undefined
                : isReorderRoleApplicable(item)
                  ? 'Applicable to the selected role.'
                  : 'Not applicable to the selected role; still reorderable.'
            "
            data-test="reorder-question"
            :data-question-id="item.id"
            @dragstart="startReorderDrag($event, item.id)"
            @dragover.prevent="hoverReorder($event, item.id)"
            @drop.prevent.stop="dropReorder(item.id)"
            @dragend="endReorderDrag"
            @keydown="reorderKeydown($event, item.id)">
            <v-icon class="mr-3 flex-shrink-0" aria-hidden="true">mdi-drag</v-icon>
            <span class="mr-3 text-medium-emphasis flex-shrink-0">{{ index + 1 }}.</span>
            <span>{{ item.question }}</span>
          </v-card>
        </ol>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" :disabled="isReordering" @click="reorderDialogVisible = false">
          Cancel
        </v-btn>
        <v-btn
          color="secondary"
          :loading="isReordering"
          :disabled="isReordering || !reorderDirty"
          data-test="save-order"
          @click="saveReorder">
          Save
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
  <confirm-dialog
    v-model="discardReorderVisible"
    title="Discard unsaved order changes?"
    message="Changing interview type will discard your unsaved question order. Continue?"
    confirm-label="Discard changes"
    confirm-color="warning"
    data-test="discard-reorder"
    @confirm="discardReorderChanges" />
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import type {
  InterviewQuestion,
  InterviewQuestionInput,
  InterviewType,
  OrganisationOptions,
  OrgUnit,
} from "@nlistly/shared";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import { compareQuestionAppliesTo } from "@/lib/common/tableSort";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";

type AdminData = {
  roles: Array<{ id: number; name: string }>;
  questions: InterviewQuestion[];
};

const questions = ref<InterviewQuestion[]>([]);
const { can, load: loadSession } = useCurrentUser();
const togglingId = ref<number | null>(null);
const roles = ref<AdminData["roles"]>([]);
const loading = ref(true);
const pageError = ref("");

const search = ref("");
const typeOptions = [
  { title: "All", value: "all" },
  { title: "Technical", value: "technical" },
  { title: "Soft skills", value: "soft-skills" },
];
const typeFilter = ref<string>("all");

const activeOptions = [
  { title: "All", value: "all" },
  { title: "Active", value: "active" },
  { title: "Inactive", value: "inactive" },
];
type ActiveFilter = "all" | "active" | "inactive";
const activeFilter = ref<ActiveFilter>("active");
const roleFilter = ref<number[]>([]);
const roleOptions = computed(() => roles.value.map((role) => ({ id: role.id, name: role.name })));

const sortBy = ref<Array<{ key: string; order: "asc" | "desc" }>>([
  { key: "sortOrder", order: "asc" },
]);
const headers: Array<
  | { title: string; key: string; width: string }
  | {
      title: string;
      key: string;
      width: string;
      sortRaw: (a: InterviewQuestion, b: InterviewQuestion) => number;
    }
  | { title: string; key: string; sortable: false; fixed: "end" }
> = [
  { title: "#", key: "sortOrder", width: "5%" },
  { title: "Question", key: "question", width: "27%" },
  { title: "Department", key: "orgUnitName", width: "12%" },
  { title: "Type", key: "interviewType", width: "10%" },
  { title: "Weight", key: "weight", width: "8%" },
  {
    title: "Applies to",
    key: "roleNames",
    width: "20%",
    sortRaw: compareQuestionAppliesTo,
  },
  { title: "Active", key: "active", width: "10%" },
  { title: "Actions", key: "actions", sortable: false, fixed: "end" },
];

const filteredData = computed(() => {
  const term = search.value.trim().toLowerCase();
  const type = typeFilter.value === "all" ? null : typeFilter.value;
  const roleIds = roleFilter.value;
  return questions.value.filter((question) => {
    if (activeFilter.value === "active" && !question.active) return false;
    if (activeFilter.value === "inactive" && question.active) return false;
    if (type && question.interviewType !== type) return false;
    if (
      roleIds.length > 0 &&
      !question.appliesToAllRoles &&
      !roleIds.some((id) => question.roleIds.includes(id))
    )
      return false;
    if (
      term &&
      !question.question.toLowerCase().includes(term) &&
      !(question.expectedAnswer ?? "").toLowerCase().includes(term)
    )
      return false;
    return true;
  });
});

function clearFilters() {
  search.value = "";
  typeFilter.value = "all";
  roleFilter.value = [];
  activeFilter.value = "active";
}

function formatInterviewType(type: InterviewType): string {
  return type === "technical" ? "Technical" : "Soft skills";
}

const questionFormVisible = ref(false);
const questionId = ref<number | null>(null);
const editingQuestion = computed(
  () => questions.value.find((question) => question.id === questionId.value) ?? null
);
const weightOptions = [
  { title: "1 - low importance", value: 1 },
  { title: "2", value: 2 },
  { title: "3 - moderate", value: 3 },
  { title: "4", value: 4 },
  { title: "5 - high importance", value: 5 },
];
const emptyQuestion = (): InterviewQuestionInput => ({
  question: "",
  interviewType: "technical",
  expectedAnswer: null,
  appliesToAllRoles: false,
  weight: 1,
  roleIds: [],
});
const questionForm = ref<InterviewQuestionInput>(emptyQuestion());
const questionFormError = ref("");
const selectedOrgUnitId = ref<number | null>(null);
const departmentUnits = ref<OrgUnit[]>([]);
const currentDepartment = ref<{ id: number; name: string } | null>(null);
const departmentChoices = computed(() =>
  currentDepartment.value &&
  !departmentUnits.value.some((unit) => unit.id === currentDepartment.value?.id)
    ? [...departmentUnits.value, currentDepartment.value]
    : departmentUnits.value
);
const departmentsLoading = ref(false);
const departmentError = ref("");
let departmentSequence = 0;

watch(questionFormVisible, (isOpen) => {
  if (!isOpen) ++departmentSequence;
});

async function loadDepartments() {
  const sequence = ++departmentSequence;
  departmentUnits.value = [];
  departmentError.value = "";
  departmentsLoading.value = true;
  try {
    const response = await fetch("/api/organisation/options");
    if (!response.ok)
      throw new Error((await response.json()).error ?? "Unable to load department options.");
    const payload = (await response.json()) as OrganisationOptions;
    if (sequence === departmentSequence && questionFormVisible.value)
      departmentUnits.value = payload.units;
  } catch (cause) {
    if (sequence === departmentSequence && questionFormVisible.value)
      departmentError.value =
        cause instanceof Error ? cause.message : "Unable to load department options.";
  } finally {
    if (sequence === departmentSequence) departmentsLoading.value = false;
  }
}

function startQuestion() {
  questionId.value = null;
  selectedOrgUnitId.value = null;
  currentDepartment.value = null;
  questionForm.value = emptyQuestion();
  questionFormError.value = "";
  questionFormVisible.value = true;
  void loadDepartments();
}

function editQuestion(question: InterviewQuestion) {
  questionId.value = question.id;
  selectedOrgUnitId.value = question.orgUnitId ?? null;
  currentDepartment.value = question.orgUnitId
    ? { id: question.orgUnitId, name: question.orgUnitName ?? `Department #${question.orgUnitId}` }
    : null;
  questionForm.value = {
    question: question.question,
    interviewType: question.interviewType,
    expectedAnswer: question.expectedAnswer,
    appliesToAllRoles: question.appliesToAllRoles,
    weight: question.weight,
    roleIds: [...question.roleIds],
  };
  questionFormError.value = "";
  questionFormVisible.value = true;
  void loadDepartments();
}

const removeDialogVisible = ref(false);
const questionToRemove = ref<InterviewQuestion | null>(null);

const reorderDialogVisible = ref(false);
const isReordering = ref(false);
const reorderType = ref<InterviewType | null>(null);
const reorderRoleId = ref<number | null>(null);
const reorderRoleOptions = computed(() => [{ id: null, name: "All roles" }, ...roleOptions.value]);
const reorderBank = ref<InterviewQuestion[]>([]);
const reorderList = ref<InterviewQuestion[]>([]);
const originalReorderIds = ref<number[]>([]);
const draggedReorderId = ref<number | null>(null);
const reorderDropId = ref<number | null>(null);
const reorderAnnouncement = ref("");
const discardReorderVisible = ref(false);
const pendingReorderType = ref<InterviewType | null>(null);
const reorderError = ref("");
const reorderDirty = computed(() =>
  reorderList.value.some((item, index) => item.id !== originalReorderIds.value[index])
);

function openReorder() {
  reorderBank.value = [...questions.value].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  reorderType.value = null;
  reorderRoleId.value = null;
  reorderList.value = [];
  originalReorderIds.value = [];
  endReorderDrag();
  reorderAnnouncement.value = "";
  discardReorderVisible.value = false;
  pendingReorderType.value = null;
  reorderError.value = "";
  reorderDialogVisible.value = true;
}

function isReorderRoleApplicable(question: InterviewQuestion): boolean {
  return (
    reorderRoleId.value !== null &&
    (question.appliesToAllRoles || question.roleIds.includes(reorderRoleId.value))
  );
}

function selectReorderType(type: InterviewType) {
  if (isReordering.value || (type !== "technical" && type !== "soft-skills")) return;
  if (type === reorderType.value) return;
  if (reorderDirty.value) {
    pendingReorderType.value = type;
    discardReorderVisible.value = true;
    return;
  }
  loadReorderType(type);
}

function loadReorderType(type: InterviewType) {
  endReorderDrag();
  reorderError.value = "";
  reorderType.value = type;
  reorderList.value = reorderBank.value.filter(
    (item) => item.active && item.interviewType === type
  );
  originalReorderIds.value = reorderList.value.map((item) => item.id);
  reorderAnnouncement.value = "";
}

function discardReorderChanges() {
  const type = pendingReorderType.value;
  discardReorderVisible.value = false;
  if (type) loadReorderType(type);
}

watch(discardReorderVisible, (visible) => {
  if (!visible) pendingReorderType.value = null;
});

function moveReorder(id: number, target: number) {
  if (isReordering.value) return;
  const index = reorderList.value.findIndex((item) => item.id === id);
  if (index < 0 || index === target) return;
  if (target < 0 || target >= reorderList.value.length) return;
  const [item] = reorderList.value.splice(index, 1);
  if (!item) return;
  reorderList.value.splice(target, 0, item);
  reorderAnnouncement.value = `Moved ${item.question} to position ${target + 1} of ${reorderList.value.length}.`;
}

function startReorderDrag(event: DragEvent, id: number) {
  if (isReordering.value) {
    event.preventDefault();
    return;
  }
  draggedReorderId.value = id;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(id));
  }
}

function hoverReorder(event: DragEvent, id: number) {
  if (isReordering.value || draggedReorderId.value === null) return;
  reorderDropId.value = id;
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
}

function scrollReorder(event: DragEvent) {
  if (draggedReorderId.value === null || isReordering.value) return;
  const container = event.currentTarget as HTMLElement;
  const bounds = container.getBoundingClientRect();
  if (event.clientY < bounds.top + 56) container.scrollBy(0, -24);
  else if (event.clientY > bounds.bottom - 56) container.scrollBy(0, 24);
}

function dropReorder(targetId: number) {
  if (draggedReorderId.value !== null)
    moveReorder(
      draggedReorderId.value,
      reorderList.value.findIndex((item) => item.id === targetId)
    );
  endReorderDrag();
}

function endReorderDrag() {
  draggedReorderId.value = null;
  reorderDropId.value = null;
}

function reorderKeydown(event: KeyboardEvent, id: number) {
  if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
  event.preventDefault();
  const index = reorderList.value.findIndex((item) => item.id === id);
  moveReorder(id, index + (event.key === "ArrowUp" ? -1 : 1));
}

async function saveReorder() {
  if (isReordering.value || !reorderDirty.value) return;
  // The API stores one global order. Replace only this type's active slots,
  // preserving the positions of inactive questions and every other type.
  const selectedIds = new Set(originalReorderIds.value);
  let next = 0;
  const order = reorderBank.value.map((item) =>
    selectedIds.has(item.id) ? reorderList.value[next++]!.id : item.id
  );
  isReordering.value = true;
  reorderError.value = "";
  try {
    const response = await fetch("/api/admin/questions/reorder", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order }),
    });
    if (!response.ok)
      throw new Error((await response.json()).error ?? "Unable to save the new order.");
    await load();
    reorderDialogVisible.value = false;
  } catch (cause) {
    reorderError.value = cause instanceof Error ? cause.message : "Unable to save the new order.";
  } finally {
    isReordering.value = false;
  }
}

function askRemove(question: InterviewQuestion) {
  if (!can("delete:questions") || togglingId.value !== null) return;
  questionToRemove.value = question;
  removeDialogVisible.value = true;
}

async function load() {
  const response = await fetch("/api/admin/question-bank");
  if (response.status === 403) throw new Error("Question bank access required.");
  if (!response.ok) throw new Error("Unable to load the question bank.");
  const payload = (await response.json()) as AdminData;
  roles.value = payload.roles;
  questions.value = payload.questions;
}

function roleRequiredRule(value: number[] | undefined): true | string {
  if (questionForm.value.appliesToAllRoles) return true;
  return (value?.length ?? 0) > 0 || "Select at least one role, or apply to all roles.";
}

async function saveQuestion() {
  const form = questionForm.value;
  questionFormError.value = "";
  if (!form.appliesToAllRoles && form.roleIds.length === 0) {
    questionFormError.value = 'Select at least one role, or tick "Applies to all roles".';
    return;
  }
  if (departmentsLoading.value || departmentError.value) return;
  if (!departmentChoices.value.some((unit) => unit.id === selectedOrgUnitId.value)) {
    questionFormError.value = "Choose a department.";
    return;
  }
  const body: InterviewQuestionInput = {
    orgUnitId: selectedOrgUnitId.value!,
    question: form.question,
    interviewType: form.interviewType,
    expectedAnswer: form.expectedAnswer && form.expectedAnswer.trim() ? form.expectedAnswer : null,
    appliesToAllRoles: form.appliesToAllRoles,
    weight: form.weight,
    roleIds: form.appliesToAllRoles ? [] : [...form.roleIds],
  };
  try {
    const response = await fetch(
      `/api/admin/questions${questionId.value ? `/${questionId.value}` : ""}`,
      {
        method: questionId.value ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    );
    if (!response.ok) throw new Error((await response.json()).error ?? "Unable to save question.");
    await load();
    questionFormVisible.value = false;
  } catch (error) {
    questionFormError.value = error instanceof Error ? error.message : "Unable to save question.";
  }
}

async function setActive(question: InterviewQuestion, active: boolean) {
  if (togglingId.value !== null) return;
  togglingId.value = question.id;
  await action(async () => {
    const response = await fetch(`/api/admin/questions/${question.id}/active`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active }),
    });
    if (!response.ok)
      throw new Error((await response.json()).error ?? "Unable to update the question.");
    await load();
  });
  togglingId.value = null;
}

async function removeQuestion() {
  const target = questionToRemove.value;
  if (!target || !can("delete:questions")) return;
  await action(async () => {
    const response = await fetch(`/api/admin/questions/${target.id}`, { method: "DELETE" });
    if (!response.ok)
      throw new Error((await response.json()).error ?? "Unable to delete question.");
    await load();
    if (questionId.value === target.id) questionFormVisible.value = false;
  });
  removeDialogVisible.value = false;
  questionToRemove.value = null;
}

async function action(operation: () => Promise<void>) {
  pageError.value = "";
  try {
    await operation();
  } catch (error) {
    pageError.value =
      error instanceof Error ? error.message : "Unable to update the question bank.";
  }
}

onMounted(async () => {
  try {
    // Resolve permissions before rendering row actions.
    await loadSession();
    await load();
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : "Unable to load the question bank.";
  } finally {
    loading.value = false;
  }
});
</script>

<style scoped>
.reorder-question {
  cursor: grab;
  overflow-wrap: anywhere;
  list-style: none;
}

.reorder-question:active {
  cursor: grabbing;
}

.note-cell {
  display: table-cell;
  vertical-align: middle;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
