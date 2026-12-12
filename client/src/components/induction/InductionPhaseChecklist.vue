<template>
  <v-card variant="flat" border rounded="lg">
    <v-card-title class="d-flex flex-wrap align-center ga-2 text-wrap pt-3 pb-1 pt-md-4 pb-md-2">
      <h2 class="text-title-large font-weight-bold ma-0">
        {{ inductionPhaseLabels[phase] }} checklist
      </h2>
      <v-chip v-if="pending > 0" size="small" color="amber" variant="flat" class="font-weight-bold">
        {{ pending }} pending
      </v-chip>
      <span v-else class="text-body-small text-medium-emphasis">0 pending</span>
    </v-card-title>
    <v-card-text class="pt-0 pb-2">
      <p v-if="!groups.length" class="ma-0">No assigned items in this phase.</p>
      <section v-for="group in groups" :key="group.id" class="mb-2">
        <div class="d-flex flex-wrap ga-2 align-center justify-space-between border-b py-1 py-md-2">
          <h3 class="text-title-medium font-weight-bold ma-0">{{ group.name }}</h3>
          <span v-if="group.total" class="text-body-small text-medium-emphasis">
            {{ group.done + group.notApplicable }} of {{ group.total }}
            {{ group.notApplicable ? "resolved" : "done" }}
          </span>
        </div>
        <div
          v-for="task in group.tasks"
          :key="task.id"
          class="task-row d-flex align-center ga-2 py-1 py-md-2">
          <v-checkbox-btn
            :id="`${checklistId}-task-${task.id}`"
            density="compact"
            color="primary"
            class="flex-grow-0 flex-shrink-0"
            :aria-label="`Mark ${task.title} done`"
            :model-value="task.state === 'done'"
            :indeterminate="task.state === 'not_applicable'"
            :disabled="blocked || !open || task.superseded"
            @update:model-value="emit('check', task, $event)" />
          <div class="checklist-copy flex-grow-1">
            <label
              :for="`${checklistId}-task-${task.id}`"
              :class="
                task.state === 'pending' && !task.superseded
                  ? 'font-weight-bold'
                  : 'text-medium-emphasis'
              ">
              {{ task.title }}
            </label>
            <span v-if="task.description" class="d-block text-body-small text-medium-emphasis">
              {{ task.description }}
            </span>
            <span v-if="task.superseded" class="d-block text-body-small">Superseded</span>
            <span v-if="task.state === 'not_applicable'" class="d-block text-body-small">
              Not applicable
            </span>
            <span v-if="task.reason" class="d-block text-body-small">
              Reason: {{ task.reason }}
            </span>
          </div>
          <v-btn
            v-if="open && !task.superseded"
            size="small"
            variant="text"
            color="primary"
            class="flex-shrink-0 px-1 px-sm-2"
            :disabled="blocked"
            :aria-label="
              task.state === 'not_applicable'
                ? `Mark ${task.title} pending`
                : `Mark ${task.title} not applicable`
            "
            @click="task.state === 'not_applicable' ? emit('restore', task) : emit('waive', task)">
            {{ task.state === "not_applicable" ? "Mark pending" : "Not applicable" }}
          </v-btn>
        </div>
      </section>
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
import { computed, useId } from "vue";
import { inductionPhaseLabels, type InductionPhase, type InductionTask } from "@nlistly/shared";

const checklistId = useId();
const props = defineProps<{
  phase: InductionPhase;
  tasks: InductionTask[];
  pending: number;
  open: boolean;
  blocked: boolean;
}>();
const emit = defineEmits<{
  check: [task: InductionTask, checked: unknown];
  restore: [task: InductionTask];
  waive: [task: InductionTask];
}>();

const groups = computed(() => {
  const categories = new Map<
    string,
    {
      id: string;
      name: string;
      sort: number;
      tasks: InductionTask[];
      total: number;
      done: number;
      notApplicable: number;
    }
  >();
  for (const task of props.tasks) {
    const id = `${task.categoryId}:${task.categoryVersion}`;
    let group = categories.get(id);
    if (!group) {
      group = {
        id,
        name: task.categoryName,
        sort: task.categorySortOrder,
        tasks: [],
        total: 0,
        done: 0,
        notApplicable: 0,
      };
      categories.set(id, group);
    }
    group.tasks.push(task);
    if (!task.superseded) {
      group.total++;
      if (task.state === "done") group.done++;
      if (task.state === "not_applicable") group.notApplicable++;
    }
  }
  return [...categories.values()].sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
});
</script>

<style scoped>
.checklist-copy {
  min-width: 0;
  overflow-wrap: anywhere;
}
.task-row + .task-row {
  border-top: thin solid rgba(var(--v-border-color), var(--v-border-opacity));
}
</style>
