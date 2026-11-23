<template>
  <a
    v-if="href"
    :href="href"
    target="_blank"
    rel="noopener noreferrer"
    :title="`${kind.toUpperCase()} ${identifier} (opens in a new tab)`">
    {{ identifier }}
  </a>
  <span v-else>{{ identifier || fallback }}</span>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { requisitionUrl, type RequisitionLinkKind } from "@nlistly/shared";
const props = withDefaults(
  defineProps<{
    kind: RequisitionLinkKind;
    identifier?: string | null;
    template?: string | null;
    fallback?: string;
  }>(),
  { identifier: null, template: null, fallback: "-" }
);
const href = computed(() => requisitionUrl(props.template, props.kind, props.identifier));
</script>
