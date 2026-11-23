<template>
  <v-chip variant="tonal" size="small" :color="capabilityStateColor(state)">
    {{ capabilityStateLabel(state) }}
  </v-chip>
</template>

<script setup lang="ts">
import { capabilityStateColor, capabilityStateLabel } from "@/lib/capability/capabilityDisplay";
defineProps<{ state: string }>();
</script>
