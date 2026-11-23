<template>
  <v-alert class="mb-4" :type="props.type" variant="tonal">
    <slot />
  </v-alert>
</template>

<script setup lang="ts">
const props = defineProps(["type"]);
</script>
