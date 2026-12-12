<template>
  <v-chip size="small" v-bind="lifecycleChips[lifecycle]">
    <span class="text-high-emphasis">{{ lifecycle }}</span>
  </v-chip>
</template>

<script setup lang="ts">
import type { InductionLifecycle } from "@nlistly/shared";

defineProps<{ lifecycle: InductionLifecycle }>();

const lifecycleChips = {
  open: { color: "info", prependIcon: "mdi-progress-clock" },
  completed: { color: "success", prependIcon: "mdi-check-circle-outline" },
  cancelled: { color: "error", prependIcon: "mdi-cancel" },
} satisfies Record<InductionLifecycle, { color: string; prependIcon: string }>;
</script>
