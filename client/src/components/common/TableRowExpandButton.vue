<template>
  <v-btn
    type="button"
    variant="tonal"
    color="on-surface"
    size="small"
    min-height="36"
    height="auto"
    max-width="100%"
    class="py-1 text-none"
    :prepend-icon="expanded ? 'mdi-chevron-down' : 'mdi-chevron-right'"
    :aria-expanded="expanded"
    :aria-controls="expanded ? controls : undefined">
    <span class="row-label text-start text-wrap">{{ label }}</span>
  </v-btn>
</template>

<script setup lang="ts">
defineProps<{ label: string; expanded: boolean; controls: string }>();
</script>

<style scoped>
.row-label {
  overflow-wrap: anywhere;
}
</style>
