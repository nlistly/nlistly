<template>
  <v-card variant="outlined" class="mb-8">
    <template #title>
      <span class="text-wrap">{{ title }}</span>
    </template>
    <v-card-text v-if="hint">
      <p class="text-medium-emphasis text-body-medium mb-2">{{ hint }}</p>
    </v-card-text>
    <v-data-table
      :headers="headers"
      :items="items"
      :item-value="itemValue"
      :items-per-page="10"
      class="elevation-1">
      <template #item="{ item }">
        <slot name="item" :item="item" />
      </template>
      <template #no-data>
        <ActionItemsEmptyState />
      </template>
    </v-data-table>
  </v-card>
</template>

<script setup lang="ts" generic="Item extends object">
import type { DataTableHeader } from "vuetify";
import ActionItemsEmptyState from "./ActionItemsEmptyState.vue";

defineProps<{
  title: string;
  hint?: string;
  headers: DataTableHeader<Item>[];
  items: Item[];
  itemValue: keyof Item & string;
}>();
defineSlots<{ item(props: { item: Item }): unknown }>();
</script>
