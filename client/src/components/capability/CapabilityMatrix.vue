<template>
  <section>
    <h3>Public qualification recognition</h3>
    <p>
      Public qualification facts only - all current active team employees, including those without a
      role. Awards overlap; columns must not be summed as unique people. Recognition is not an
      individual criterion rating.
    </p>
    <v-text-field
      v-model="search"
      label="Search public recognition matrix"
      density="compact"
      variant="outlined"
      clearable />
    <p>
      This search changes public rows only, not the selected private role cohort or its denominator.
      Use Tab / arrow keys to focus cells and Enter / Space to select context.
    </p>
    <div
      ref="viewport"
      class="matrix-viewport"
      tabindex="0"
      aria-label="Public qualification matrix, scroll horizontally for all columns">
      <table>
        <caption>
          {{ team.team.name }}
          · Current active team · As at
          {{ team.asAt }}
        </caption>
        <thead>
          <tr>
            <th scope="col">Employee / current role</th>
            <th v-for="q in team.matrix.qualifications" :key="q.id" scope="col">
              {{ q.disciplineName }} · {{ q.name }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(employee, row) in visible" :key="employee.id">
            <th scope="row">
              {{ employee.firstName }} {{ employee.lastName }}
              <small>
                {{
                  employee.role
                    ? `${employee.role.name} · ${employee.role.title}`
                    : "No role assigned"
                }}
              </small>
            </th>
            <td v-for="(q, col) in team.matrix.qualifications" :key="q.id">
              <v-btn
                variant="text"
                color="primary"
                class="text-wrap h-auto pa-2"
                :active="selected?.employeeId === employee.id && selected?.qualificationId === q.id"
                :data-cell="`${row}-${col}`"
                :aria-label="`${employee.firstName} ${employee.lastName}, ${q.name}, ${recognition(employee.activeCompetencyIds, q.id)}`"
                :aria-pressed="
                  selected?.employeeId === employee.id && selected?.qualificationId === q.id
                "
                @click="select(employee.id, q.id)"
                @keydown="move($event, row, col)">
                {{ recognition(employee.activeCompetencyIds, q.id) }}
              </v-btn>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="!visible.length">No current employees match the public search.</p>
    <aside data-test="qualification-context" aria-live="polite">
      <h4>Selected qualification context</h4>
      <p>{{ selectedText || "Select a public qualification cell." }}</p>
      <p>No private scores, assessment evidence or source-review links are available here.</p>
    </aside>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { CapabilityTeam } from "@nlistly/shared";
const props = defineProps<{ team: CapabilityTeam }>();
const search = ref<string | null>("");
const viewport = ref<HTMLElement | null>(null);
const selected = ref<{ employeeId: number; qualificationId: number } | null>(null);
const visible = computed(() =>
  props.team.matrix.employees.filter((e) =>
    `${e.firstName} ${e.lastName} ${e.role?.name ?? ""} ${e.role?.title ?? ""}`
      .toLowerCase()
      .includes((search.value ?? "").toLowerCase())
  )
);
function recognition(ids: number[], id: number) {
  return ids.includes(id) ? "Recognised" : "Not recorded";
}
function select(employeeId: number, qualificationId: number) {
  selected.value = { employeeId, qualificationId };
}
const selectedText = computed(() => {
  const e = visible.value.find((e) => e.id === selected.value?.employeeId);
  const q = props.team.matrix.qualifications.find((q) => q.id === selected.value?.qualificationId);
  return e && q
    ? `${e.firstName} ${e.lastName} · ${q.name} · ${recognition(e.activeCompetencyIds, q.id)}`
    : "";
});
function move(event: KeyboardEvent, row: number, col: number) {
  const columns = props.team.matrix.qualifications.length;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    select(visible.value[row]!.id, props.team.matrix.qualifications[col]!.id);
    return;
  }
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key))
    return;
  event.preventDefault();
  const nextRow = Math.max(
    0,
    Math.min(
      visible.value.length - 1,
      row + (event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0)
    )
  );
  const nextCol =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? columns - 1
        : Math.max(
            0,
            Math.min(
              columns - 1,
              col + (event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0)
            )
          );
  const cell = viewport.value?.querySelector<HTMLButtonElement>(
    `[data-cell="${nextRow}-${nextCol}"]`
  );
  cell?.focus();
  cell?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}
watch([() => props.team, search], () => {
  selected.value = null;
});
</script>

<style scoped>
p,
aside {
  margin: 12px 0;
}
.matrix-viewport {
  max-width: 100%;
  max-height: 480px;
  overflow: auto;
  position: relative;
}
table {
  border-collapse: separate;
  border-spacing: 0;
  width: max-content;
  min-width: 100%;
}
caption {
  text-align: left;
  padding: 8px;
}
th,
td {
  padding: 12px;
  border-bottom: thin solid rgba(var(--v-border-color), var(--v-border-opacity));
  border-right: thin solid rgba(var(--v-border-color), var(--v-border-opacity));
  text-align: left;
  min-width: 180px;
  max-width: 280px;
  overflow-wrap: anywhere;
}
thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  background: rgb(var(--v-theme-surface));
}
tr > th:first-child {
  position: sticky;
  left: 0;
  z-index: 1;
  background: rgb(var(--v-theme-surface));
  min-width: 230px;
}
thead tr > th:first-child {
  z-index: 3;
}
small {
  display: block;
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
}
.matrix-viewport:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: -2px;
}
</style>
