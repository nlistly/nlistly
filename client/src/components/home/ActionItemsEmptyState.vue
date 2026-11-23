<template>
  <v-card class="mb-8">
    <v-card-text class="text-center py-12">
      <v-icon size="56" color="success" class="mb-2">mdi-check-all</v-icon>
      <p :id="messageId" class="text-body-large">Nothing here right now. You're all caught up.</p>
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
defineProps<{ messageId?: string }>();
</script>
