<template>
  <v-card>
    <v-card-title>Email notifications</v-card-title>
    <v-card-text>
      <v-alert v-if="loadError" type="error" variant="tonal" density="compact">
        {{ loadError }}
      </v-alert>
      <p v-if="loading" role="status">Loading email settings…</p>
      <template v-if="settings">
        <p class="mb-3">
          Delivery:
          <strong>{{ settings.mode }}</strong>
          · Organisation time zone:
          <strong>{{ settings.timeZone }}</strong>
        </p>
        <v-table density="compact">
          <thead>
            <tr>
              <th>Event</th>
              <th>Enabled</th>
              <th>Cadence</th>
              <th>Next run</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="event in settings.events" :key="event.type">
              <td>{{ labels[event.type] }}</td>
              <td>{{ event.enabled ? "Yes" : "No" }}</td>
              <td>{{ event.cadence }}{{ event.includeInDigest ? " + digest" : "" }}</td>
              <td>{{ formatRun(settings.nextRuns[event.type]) }}</td>
              <td class="text-right text-no-wrap">
                <v-btn size="small" :data-edit-event="event.type" @click="editEvent(event)">
                  Edit
                </v-btn>
              </td>
            </tr>
          </tbody>
        </v-table>
        <div class="d-flex align-center mt-4 mb-5">
          <p>
            Digest: {{ settings.template.digest.cadence }} at {{ settings.template.digest.time }} ·
            {{ settings.timeZone }} · Next {{ formatRun(settings.nextRuns.digest) }}
          </p>
          <v-spacer />
          <v-btn size="small" color="secondary" @click="editTemplate">
            Template, Logo &amp; Digest
          </v-btn>
        </div>
        <h3>Recent delivery status</h3>
        <v-table v-if="deliveries.length" density="compact">
          <thead>
            <tr>
              <th>Event</th>
              <th>Recipient ID</th>
              <th>Status</th>
              <th>Attempts</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="delivery in deliveries" :key="delivery.id">
              <td>{{ delivery.eventType === "digest" ? "Digest" : labels[delivery.eventType] }}</td>
              <td>{{ delivery.recipientId }}</td>
              <td>
                {{ delivery.state }}
                <span v-if="delivery.reason">· {{ delivery.reason }}</span>
              </td>
              <td>{{ delivery.attempts }}</td>
              <td>{{ formatRun(delivery.updatedAt) }}</td>
            </tr>
          </tbody>
        </v-table>
        <p v-else>No notification attempts yet.</p>
      </template>
    </v-card-text>
  </v-card>

  <v-dialog v-model="eventOpen" max-width="760" :persistent="saving">
    <v-card v-if="eventDraft">
      <v-card-title class="text-body-large">{{ labels[eventDraft.type] }}</v-card-title>
      <v-card-text>
        <p class="text-body-small mb-3">
          All scheduled times use {{ settings?.timeZone }}. No per-event or recipient time-zone
          override.
        </p>
        <v-row density="compact">
          <v-col cols="12" sm="6">
            <v-switch
              v-model="eventDraft.enabled"
              :label="
                eventDraft.type === 'induction_work'
                  ? 'Include in the global digest'
                  : 'Enable event'
              "
              color="primary"
              density="compact"
              hide-details />
          </v-col>
          <v-col v-if="eventDraft.type !== 'induction_work'" cols="12" sm="6">
            <v-select
              v-model="eventDraft.cadence"
              :items="cadences"
              label="Cadence"
              density="compact" />
          </v-col>
          <v-col v-if="['daily', 'weekly'].includes(eventDraft.cadence)" cols="6">
            <v-text-field
              v-model="eventDraft.time"
              label="Send time"
              type="time"
              density="compact" />
          </v-col>
          <v-col v-if="eventDraft.cadence === 'weekly'" cols="6">
            <v-select
              v-model="eventDraft.weekday"
              :items="weekdays"
              label="Weekday"
              density="compact" />
          </v-col>
        </v-row>
        <v-switch
          v-if="eventDraft.type !== 'induction_work'"
          v-model="eventDraft.includeInDigest"
          label="Also include in the global digest"
          color="primary"
          density="compact"
          hide-details
          class="mb-4" />
        <v-text-field
          v-model="eventDraft.subject"
          label="Subject"
          :maxlength="998"
          density="compact" />
        <v-textarea
          v-model="eventDraft.bodyHtml"
          label="Body HTML"
          rows="5"
          :maxlength="65536"
          density="compact" />
        <p class="text-body-small">
          Supported variables:
          <code v-text="variables" />
          <span>{{ ". Values are escaped; " }}</span>
          only safe HTML and HTTPS links are retained. No private notes or assessment narratives.
        </p>
        <v-alert v-if="editorError" type="error" variant="tonal" density="compact" class="mt-3">
          {{ editorError }}
        </v-alert>
        <div v-if="preview" class="mt-3">
          <strong>{{ preview.subject }}</strong>
          <iframe
            title="Fictional email preview"
            sandbox=""
            :srcdoc="preview.html"
            referrerpolicy="no-referrer" />
          <details>
            <summary>Plain text</summary>
            <pre>{{ preview.text }}</pre>
          </details>
        </div>
      </v-card-text>
      <v-card-actions class="px-4 pb-4">
        <v-btn data-preview :loading="previewing" @click="showPreview">Fictional preview</v-btn>
        <v-spacer />
        <v-btn :disabled="saving" @click="eventOpen = false">Cancel</v-btn>
        <v-btn data-save-event color="primary" :disabled="saving" @click="confirmSave('event')">
          Save event
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <v-dialog v-model="templateOpen" max-width="760" :persistent="saving">
    <v-card v-if="templateDraft">
      <v-card-title class="text-body-large">Global email template, logo &amp; digest</v-card-title>
      <v-card-text>
        <v-row density="compact">
          <v-col cols="8">
            <v-text-field
              v-model="templateDraft.brandName"
              label="Brand name"
              :maxlength="100"
              density="compact" />
          </v-col>
          <v-col cols="4">
            <v-text-field
              v-model="templateDraft.accentColor"
              label="Accent colour"
              type="color"
              density="compact" />
          </v-col>
        </v-row>
        <v-textarea
          v-model="templateDraft.headerHtml"
          label="Header HTML"
          rows="3"
          density="compact"
          :maxlength="65536" />
        <v-textarea
          v-model="templateDraft.footerHtml"
          label="Footer HTML"
          rows="3"
          density="compact"
          :maxlength="65536" />
        <p class="text-body-small mb-3">
          Supported variables:
          <code v-text="variables" />
        </p>
        <v-file-input
          label="Logo (PNG or JPEG, maximum 128 KiB, 1024×512)"
          accept="image/png,image/jpeg"
          density="compact"
          @update:model-value="readLogo" />
        <v-text-field
          v-if="templateDraft.logo"
          v-model="templateDraft.logo.alt"
          label="Logo alternative text"
          :maxlength="150"
          density="compact" />
        <v-btn
          v-if="templateDraft.logo"
          size="small"
          variant="text"
          class="mb-3"
          @click="removeLogo">
          Remove logo
        </v-btn>
        <h3 class="text-title-small mb-2">Global digest schedule · {{ settings?.timeZone }}</h3>
        <v-row density="compact">
          <v-col cols="4">
            <v-select
              v-model="templateDraft.digest.cadence"
              :items="digestCadences"
              label="Digest cadence"
              density="compact" />
          </v-col>
          <v-col cols="4">
            <v-text-field
              v-model="templateDraft.digest.time"
              type="time"
              label="Digest send time"
              density="compact" />
          </v-col>
          <v-col v-if="templateDraft.digest.cadence === 'weekly'" cols="4">
            <v-select
              v-model="templateDraft.digest.weekday"
              :items="weekdays"
              label="Digest weekday"
              density="compact" />
          </v-col>
        </v-row>
        <p class="text-body-small">
          Time zone is maintained once in Organisation settings. Header and footer apply to every
          message. Logos are embedded bytes, never fetched from a URL.
        </p>
        <v-alert v-if="editorError" type="error" variant="tonal" density="compact" class="mt-3">
          {{ editorError }}
        </v-alert>
        <div v-if="preview" class="mt-3">
          <strong>{{ preview.subject }}</strong>
          <iframe
            title="Fictional template preview"
            sandbox=""
            :srcdoc="preview.html"
            referrerpolicy="no-referrer" />
          <details>
            <summary>Plain text</summary>
            <pre>{{ preview.text }}</pre>
          </details>
        </div>
      </v-card-text>
      <v-card-actions class="px-4 pb-4">
        <v-btn :loading="previewing" @click="showPreview">Fictional preview</v-btn>
        <v-spacer />
        <v-btn :disabled="saving" @click="templateOpen = false">Cancel</v-btn>
        <v-btn color="primary" :disabled="saving" @click="confirmSave('template')">
          Save template &amp; digest
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>

  <ConfirmDialog
    v-model="confirmOpen"
    :title="
      pending === 'event'
        ? 'Save email event settings?'
        : 'Save global email template and digest schedule?'
    "
    message="Changes are versioned and audited. Environment delivery mode is unchanged."
    confirm-label="Save settings"
    :loading="saving"
    :error="saveError"
    @confirm="save" />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type {
  EmailSettings,
  EmailEventSetting,
  EmailEventType,
  EmailTemplate,
  EmailDelivery,
  EmailPreview,
} from "@nlistly/shared";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
const settings = ref<EmailSettings | null>(null);
const deliveries = ref<EmailDelivery[]>([]);
const loading = ref(false);
const loadError = ref("");
const editorError = ref("");
const saveError = ref("");
const eventOpen = ref(false);
const templateOpen = ref(false);
const confirmOpen = ref(false);
const saving = ref(false);
const previewing = ref(false);
const eventDraft = ref<EmailEventSetting | null>(null);
const templateDraft = ref<EmailTemplate | null>(null);
const preview = ref<EmailPreview | null>(null);
const pending = ref<"event" | "template">("event");
let previewGeneration = 0;
let logoGeneration = 0;
let editorGeneration = 0;
function invalidatePreview() {
  ++editorGeneration;
  ++previewGeneration;
  preview.value = null;
  previewing.value = false;
  editorError.value = "";
  confirmOpen.value = false;
  saveError.value = "";
}
watch([eventOpen, templateOpen, eventDraft, templateDraft], invalidatePreview, {
  deep: true,
  flush: "sync",
});
watch(
  [templateOpen, templateDraft],
  () => {
    ++logoGeneration;
  },
  { flush: "sync" }
);
onBeforeUnmount(() => {
  invalidatePreview();
  ++logoGeneration;
});
const variables =
  "{{recipientName}}, {{eventName}}, {{count}}, {{items}}, {{appUrl}}, {{brandName}}";
const labels: Record<EmailEventType, string> = {
  panel_assigned: "Panel assigned",
  screen_cvs: "Screen CVs",
  publish_notes: "Publish interview notes",
  review_results: "Review results",
  final_assessments: "Final assessments",
  offer_updates: "Offer updates",
  induction_work: "Outstanding induction work",
};
const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map(
  (title, i) => ({ title, value: i + 1 })
);
const digestCadences = [
  { title: "Daily", value: "daily" },
  { title: "Weekly", value: "weekly" },
];
const cadences = computed(() => [
  { title: "Disabled", value: "disabled" },
  ...(eventDraft.value?.type === "panel_assigned"
    ? [{ title: "Immediate", value: "immediate" }]
    : []),
  ...digestCadences,
  { title: "Global digest only", value: "digest" },
]);
function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}
function formatRun(value: string | null | undefined) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: settings.value?.timeZone ?? "Australia/Adelaide",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}
async function json(url: string, options?: RequestInit) {
  const res = await fetch(url, options);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "Unable to process email settings.");
  return data;
}
async function load() {
  loading.value = true;
  loadError.value = "";
  try {
    const [s, d] = await Promise.all([
      json("/api/admin/email/settings"),
      json("/api/admin/email/deliveries"),
    ]);
    settings.value = s;
    deliveries.value = d.deliveries;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : "Unable to load email settings.";
  } finally {
    loading.value = false;
  }
}
function editEvent(event: EmailEventSetting) {
  templateOpen.value = false;
  eventDraft.value = clone(event);
  templateDraft.value = null;
  preview.value = null;
  editorError.value = "";
  eventOpen.value = true;
}
function editTemplate() {
  if (!settings.value) return;
  eventOpen.value = false;
  templateDraft.value = clone(settings.value.template);
  eventDraft.value = null;
  preview.value = null;
  editorError.value = "";
  templateOpen.value = true;
}
function confirmSave(kind: "event" | "template") {
  pending.value = kind;
  saveError.value = "";
  confirmOpen.value = true;
}
async function save() {
  if (saving.value || !settings.value || !confirmOpen.value) return;
  const generation = editorGeneration;
  saving.value = true;
  saveError.value = "";
  try {
    const event = pending.value === "event";
    const draft = event ? eventDraft.value : templateDraft.value;
    if (!draft) return;
    const path = event ? `events/${eventDraft.value!.type}` : "template";
    const saved = await json(`/api/admin/email/${path}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft),
    });
    if (event)
      settings.value.events = settings.value.events.map((e) => (e.type === saved.type ? saved : e));
    else settings.value.template = saved;
    if (generation === editorGeneration) {
      confirmOpen.value = false;
      eventOpen.value = false;
      templateOpen.value = false;
      await load();
    }
  } catch (error) {
    if (generation === editorGeneration)
      saveError.value = error instanceof Error ? error.message : "Unable to save settings.";
  } finally {
    saving.value = false;
  }
}
async function showPreview() {
  if (!settings.value || previewing.value || (!eventOpen.value && !templateOpen.value)) return;
  const generation = ++previewGeneration;
  previewing.value = true;
  editorError.value = "";
  try {
    const type = eventDraft.value?.type ?? settings.value.events[0]?.type;
    const result = await json("/api/admin/email/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type,
        ...(eventDraft.value ? { event: eventDraft.value } : {}),
        ...(templateDraft.value ? { template: templateDraft.value } : {}),
      }),
    });
    if (generation === previewGeneration) preview.value = result;
  } catch (error) {
    if (generation === previewGeneration)
      editorError.value = error instanceof Error ? error.message : "Unable to preview email.";
  } finally {
    if (generation === previewGeneration) previewing.value = false;
  }
}
async function readLogo(value: File | File[] | null) {
  const generation = ++logoGeneration;
  const draft = templateDraft.value;
  const file = Array.isArray(value) ? value[0] : value;
  if (!file || !draft || !templateOpen.value) return;
  editorError.value = "";
  if (file.size > 131072 || !["image/png", "image/jpeg"].includes(file.type)) {
    editorError.value = "Choose a PNG or JPEG no larger than 128 KiB.";
    return;
  }
  try {
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    if (generation === logoGeneration && templateDraft.value === draft && templateOpen.value)
      draft.logo = { mime: file.type as "image/png" | "image/jpeg", base64, alt: draft.brandName };
  } catch {
    if (generation === logoGeneration && templateDraft.value === draft && templateOpen.value)
      editorError.value = "Unable to read logo.";
  }
}
function removeLogo() {
  ++logoGeneration;
  if (templateDraft.value) templateDraft.value.logo = null;
}
onMounted(load);
</script>

<style scoped>
iframe {
  display: block;
  width: 100%;
  min-height: 300px;
  border: 0;
  margin-top: 8px;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
code {
  overflow-wrap: anywhere;
}
</style>
