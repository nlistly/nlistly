<template>
  <template v-for="item in items" :key="item.id">
    <v-list-group v-if="!item.to" :value="item.id" fluid style="--v-list-indent: 16px">
      <template #activator="{ props }">
        <v-list-item v-bind="props" :prepend-icon="item.icon">{{ item.title }}</v-list-item>
      </template>
      <MenuItems :items="item.children" @navigate="$emit('navigate')" />
    </v-list-group>
    <v-list-item
      v-else
      :to="item.to"
      :active="active(item.to)"
      :prepend-icon="item.icon"
      @click="$emit('navigate')">
      {{ item.title }}
    </v-list-item>
  </template>
</template>

<script setup lang="ts">
import { useRoute } from "vue-router";
import type { VisibleMenuNode } from "@nlistly/shared";
import { capabilityWorkspace } from "@/lib/capability/capabilityWorkspace";
defineProps<{ items: VisibleMenuNode[] }>();
defineEmits<{ navigate: [] }>();
const route = useRoute();
function active(to: string) {
  if (route.path.startsWith("/capability/")) {
    const workspace = capabilityWorkspace(route.path, route.query.workspace);
    if (to === "/capability/me") return workspace === "personal";
    if (to === "/capability/team") return workspace === "manager";
    if (to === "/capability/discipline") return workspace === "lead";
  }
  return (
    route.path === to ||
    (["/interviews", "/capability"].includes(to) && route.path.startsWith(`${to}/`))
  );
}
</script>
