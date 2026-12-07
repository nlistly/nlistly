<template>
  <v-dialog v-model="open" max-width="520">
    <v-card>
      <v-card-title class="text-body-large font-weight-bold text-wrap" data-test="confirm-title">
        {{ title }}
      </v-card-title>
      <v-card-text>
        <p v-if="message" class="mb-3">{{ message }}</p>
        <ul v-if="items.length > 0" class="ma-0 pl-5 text-body-medium text-medium-emphasis">
          <li v-for="item in items" :key="item">{{ item }}</li>
        </ul>
        <slot />
        <v-alert
          v-if="error"
          type="error"
          variant="tonal"
          density="compact"
          class="text-body-small"
          border="start">
          {{ error }}
        </v-alert>
      </v-card-text>
      <v-card-actions class="px-4 pb-4 pt-2">
        <v-spacer />
        <v-btn variant="text" @click="onCancel">Cancel</v-btn>
        <v-btn
          :color="confirmColor"
          :loading="loading"
          :disabled="loading || disabled"
          @click="onConfirm">
          {{ confirmLabel }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed } from "vue";

/** The caller owns the action and busy/error state; close only on success. */
const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    title: string;
    message?: string;

    items?: string[];
    confirmLabel?: string;
    confirmColor?: string;
    loading?: boolean;
    disabled?: boolean;
    error?: string;
  }>(),
  {
    message: "",
    items: () => [],
    confirmLabel: "Confirm",
    confirmColor: "primary",
    loading: false,
    disabled: false,
    error: "",
  }
);

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "confirm"): void;
  (e: "cancel"): void;
}>();

const open = computed({
  get: () => props.modelValue,
  set: (value) => emit("update:modelValue", value),
});

function onCancel() {
  emit("update:modelValue", false);
  emit("cancel");
}

function onConfirm() {
  if (props.loading || props.disabled) return;
  emit("confirm");
}
</script>
