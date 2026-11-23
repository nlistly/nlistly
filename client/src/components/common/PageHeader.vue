<template>
  <h1 class="text-headline-large font-weight-bold mt-0" :class="!props.subtitle ? 'mb-6' : 'mb-2'">
    {{ props.title }}
  </h1>
  <p v-if="props.subtitle" class="text-body-large text-medium-emphasis mt-0 mb-6">
    {{ props.subtitle }}
  </p>
</template>

<script setup lang="ts">
const props = defineProps<{ title: string; subtitle?: string }>();
</script>
