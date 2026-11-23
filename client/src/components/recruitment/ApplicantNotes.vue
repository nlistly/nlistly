<template>
  <div>
    <div ref="threadEl" class="notes-thread pa-2">
      <div v-if="loading" class="text-body-medium text-medium-emphasis py-3" data-test="notes-hint">
        Loading…
      </div>
      <div
        v-else-if="rows.length === 0"
        class="text-body-medium text-medium-emphasis py-3"
        data-test="notes-hint">
        No notes yet. Anything the rest of the team should know about this applicant?
      </div>
      <template v-else>
        <template v-for="row in rows" :key="row.key">
          <div
            v-if="row.kind === 'day'"
            class="text-label-small text-medium-emphasis mt-4 mb-2"
            data-test="notes-day">
            {{ row.label }}
          </div>
          <div v-else class="note" :class="{ grouped: row.grouped, mine: isOwn(row.note) }">
            <div class="note-gutter d-flex justify-center pt-1">
              <v-avatar
                v-if="row.startsGroup"
                class="text-label-small"
                data-test="note-avatar"
                color="primary"
                size="32"
                :title="row.note.authorName">
                {{ initialsFor(row.note.authorName) }}
              </v-avatar>
            </div>
            <div class="note-body">
              <div v-if="row.startsGroup" class="note-meta d-flex align-baseline ga-2">
                <span class="text-body-medium font-weight-bold" data-test="note-author">
                  {{ row.note.authorName }}
                </span>
                <span class="text-body-small text-medium-emphasis">{{ row.time }}</span>
              </div>

              <div v-if="editingId === row.note.id" class="note-edit">
                <v-textarea
                  :ref="setEditField"
                  v-model="editingBody"
                  rows="2"
                  auto-grow
                  density="compact"
                  hide-details
                  :maxlength="APPLICANT_NOTE_MAX_LENGTH"
                  @keydown.esc.prevent="cancelEdit" />
                <div class="d-flex justify-end ga-1 mt-1" data-test="note-edit-actions">
                  <v-btn size="x-small" variant="text" @click="cancelEdit">Cancel</v-btn>
                  <v-btn
                    size="x-small"
                    color="primary"
                    variant="tonal"
                    :loading="savingEdit"
                    :disabled="!canSaveEdit"
                    @click="saveEdit">
                    Save
                  </v-btn>
                </div>
              </div>
              <p v-else class="note-text text-body-medium ma-0">
                {{ row.note.body }}
                <span
                  v-if="row.edited"
                  class="text-body-small text-medium-emphasis pl-1"
                  data-test="note-edited"
                  title="This note was edited after it was written">
                  (edited)
                </span>
              </p>
              <div v-if="isOwn(row.note) && editingId !== row.note.id" class="note-actions">
                <v-btn
                  icon="mdi-pencil-outline"
                  size="x-small"
                  variant="text"
                  aria-label="Edit this note"
                  title="Edit"
                  @click="startEdit(row.note)" />
                <v-btn
                  icon="mdi-delete-outline"
                  size="x-small"
                  variant="text"
                  aria-label="Delete this note"
                  title="Delete"
                  @click="askDelete(row.note)" />
              </div>
            </div>
          </div>
        </template>
      </template>
    </div>

    <notice-message v-if="error" type="error">
      <span class="text-body-medium">{{ error }}</span>
    </notice-message>

    <div
      class="d-flex align-end ga-2 mt-3"
      data-test="notes-composer"
      @keydown.enter.exact.prevent="send">
      <v-textarea
        v-model="draft"
        placeholder="Write a note…"
        rows="1"
        auto-grow
        density="compact"
        variant="outlined"
        hide-details
        :maxlength="APPLICANT_NOTE_MAX_LENGTH"
        :disabled="sending" />
      <v-btn
        class="flex-0-0"
        color="primary"
        variant="flat"
        icon="mdi-send"
        aria-label="Send note"
        title="Send note"
        :loading="sending"
        :disabled="!canSend"
        @click="send" />
    </div>

    <div
      class="notes-composer-meta d-flex justify-space-between ga-2 mt-1 text-body-small text-medium-emphasis">
      <span>Enter to send · Shift+Enter for a new line</span>
      <span v-if="draft.length > APPLICANT_NOTE_MAX_LENGTH - 200">
        {{ draft.length }}/{{ APPLICANT_NOTE_MAX_LENGTH }}
      </span>
    </div>

    <confirm-dialog
      v-model="showDelete"
      title="Delete this note?"
      :message="deleteMessage"
      confirm-label="Delete"
      confirm-color="error"
      :loading="deleting"
      :error="deleteError"
      @confirm="confirmDelete" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { APPLICANT_NOTE_MAX_LENGTH, type ApplicantNote } from "@nlistly/shared";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import { groupNotes, isOwnNote, noteInitials } from "@/lib/recruitment/applicantNotes";

const props = defineProps<{ applicantId: number }>();

let generation = 0;
function currentVisit() {
  const applicantId = props.applicantId;
  const visit = generation;
  return () => visit === generation && applicantId === props.applicantId;
}

const notes = ref<ApplicantNote[]>([]);
const loading = ref(true);
const error = ref("");
const draft = ref("");
const sending = ref(false);
const threadEl = ref<HTMLElement | null>(null);

const editingId = ref<number | null>(null);
const editingBody = ref("");
const savingEdit = ref(false);

const showDelete = ref(false);
const deleting = ref(false);
const deleteError = ref("");
const pendingDelete = ref<ApplicantNote | null>(null);

const { user, getMe } = useCurrentUser();

const rows = computed(() => groupNotes(notes.value, new Date()));

const canSend = computed(() => draft.value.trim().length > 0 && !sending.value);
const canSaveEdit = computed(() => editingBody.value.trim().length > 0 && !savingEdit.value);
const deleteMessage = computed(() => {
  const note = pendingDelete.value;
  if (!note) return "";
  const body = note.body.length > 80 ? `${note.body.slice(0, 80)}…` : note.body;
  return `“${body}” will be removed from this applicant's notes for everyone.`;
});

const isOwn = (note: ApplicantNote) => isOwnNote(note, user.value?.employeeId);
const initialsFor = (name: string) => noteInitials(name);

let editFieldEl: { focus: () => void } | null = null;
function setEditField(el: unknown) {
  editFieldEl = (el ?? null) as { focus: () => void } | null;
}

async function scrollToNewest(isCurrent = currentVisit()) {
  await nextTick();
  if (!isCurrent()) return;
  const element = threadEl.value;
  if (element) element.scrollTop = element.scrollHeight;
}

async function load() {
  const isCurrent = currentVisit();
  const applicantId = props.applicantId;
  loading.value = true;
  error.value = "";
  try {
    const response = await fetch(`/api/applicants/${applicantId}/notes`);
    const payload = await response.json();
    if (!isCurrent()) return;
    if (!response.ok) {
      error.value = payload.error ?? "Unable to load the notes.";
      notes.value = [];
      return;
    }
    notes.value = payload as ApplicantNote[];
  } catch {
    if (!isCurrent()) return;
    error.value = "Unable to load the notes.";
    notes.value = [];
  } finally {
    if (isCurrent()) {
      loading.value = false;
      if (notes.value.length > 0) await scrollToNewest(isCurrent);
    }
  }
}

async function send() {
  const body = draft.value.trim();
  if (!body || sending.value) return;
  const isCurrent = currentVisit();
  const applicantId = props.applicantId;
  sending.value = true;
  error.value = "";
  try {
    const response = await fetch(`/api/applicants/${applicantId}/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    });
    const payload = await response.json();
    if (!isCurrent()) return;
    if (!response.ok) {
      error.value = payload.error ?? "Unable to add the note.";
      return;
    }
    const note = payload as ApplicantNote;
    notes.value = [...notes.value, note];
    draft.value = "";
    await scrollToNewest(isCurrent);
  } catch {
    if (isCurrent()) error.value = "Unable to add the note.";
  } finally {
    if (isCurrent()) sending.value = false;
  }
}

function startEdit(note: ApplicantNote) {
  editingId.value = note.id;
  editingBody.value = note.body;
  nextTick(() => {
    const field = editFieldEl as { focus?: () => void } | null;
    if (typeof field?.focus === "function") field.focus();
  });
}

function cancelEdit() {
  editingId.value = null;
  editingBody.value = "";
}

async function saveEdit() {
  const id = editingId.value;
  const body = editingBody.value.trim();
  if (id === null || !body || savingEdit.value) return;
  const isCurrent = currentVisit();
  savingEdit.value = true;
  error.value = "";
  try {
    const response = await fetch(`/api/applicant-notes/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    });
    const payload = await response.json();
    if (!isCurrent()) return;
    if (!response.ok) {
      error.value = payload.error ?? "Unable to save the note.";
      return;
    }
    const saved = payload as ApplicantNote;
    notes.value = notes.value.map((note) => (note.id === saved.id ? saved : note));
    cancelEdit();
  } catch {
    if (isCurrent()) error.value = "Unable to save the note.";
  } finally {
    if (isCurrent()) savingEdit.value = false;
  }
}

function askDelete(note: ApplicantNote) {
  pendingDelete.value = note;
  deleteError.value = "";
  showDelete.value = true;
}

async function confirmDelete() {
  const note = pendingDelete.value;
  if (!note || deleting.value) return;
  const isCurrent = currentVisit();
  deleting.value = true;
  deleteError.value = "";
  try {
    const response = await fetch(`/api/applicant-notes/${note.id}`, { method: "DELETE" });
    if (!response.ok) {
      const payload = await response.json();
      if (isCurrent()) deleteError.value = payload.error ?? "Unable to delete the note.";
      return;
    }
    if (!isCurrent()) return;
    notes.value = notes.value.filter((entry) => entry.id !== note.id);
    showDelete.value = false;
    pendingDelete.value = null;
  } catch {
    if (isCurrent()) deleteError.value = "Unable to delete the note.";
  } finally {
    if (isCurrent()) deleting.value = false;
  }
}

onMounted(async () => {
  const isCurrent = currentVisit();
  await getMe();
  if (isCurrent()) await load();
});

onBeforeUnmount(() => {
  generation += 1;
});

watch(
  () => props.applicantId,
  () => {
    generation += 1;
    notes.value = [];
    sending.value = false;
    savingEdit.value = false;
    deleting.value = false;
    deleteError.value = "";
    cancelEdit();
    pendingDelete.value = null;
    showDelete.value = false;
    draft.value = "";
    void load();
  },
  { flush: "sync" }
);
</script>

<style scoped>
.notes-thread {
  max-height: 22rem;
  overflow-y: auto;
}

.note {
  position: relative;
  display: grid;
  grid-template-columns: 2rem minmax(0, 1fr);
  gap: 0.5rem;
  padding: 0.4375rem 0.625rem;
  width: fit-content;
  max-width: 80%;
}

.note + .note {
  margin-top: 0.75rem;
}

.note.grouped {
  margin-top: 0.25rem;
}

.note.mine {
  grid-template-columns: minmax(0, 1fr) 2rem;
  margin-left: auto;
}

.note.mine .note-gutter {
  grid-column: 2;
  grid-row: 1;
}

.note.mine .note-body {
  grid-column: 1;
  grid-row: 1;
}

.note.mine .note-meta {
  justify-content: flex-end;
}

.note-body {
  min-width: 0;
  padding-top: 0.0625rem;
}

.note-text {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.note-actions {
  position: absolute;
  top: 0;
  right: 0;
  display: flex;
  gap: 0.125rem;
  padding: 0.125rem;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.12s ease;
}

.note:hover .note-actions,
.note:focus-within .note-actions {
  opacity: 1;
  pointer-events: auto;
}

.note.mine .note-actions {
  right: 100%;
  left: auto;
}

.note-edit {
  margin-top: 0.125rem;
}

.notes-composer-meta {
  min-height: 1rem;
}
</style>
