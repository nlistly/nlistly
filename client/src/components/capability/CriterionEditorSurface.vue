<template>
  <section v-if="embedded" aria-label="Reusable criterion editor"><slot /></section>
  <v-dialog
    v-else
    :model-value="true"
    max-width="840"
    persistent
    class="capability-dialog"
    aria-label="Reusable criterion editor">
    <slot />
  </v-dialog>
</template>

<script setup lang="ts">
defineProps<{ embedded?: boolean }>();
</script>
