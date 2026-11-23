<template>
  <section class="capability-workspace" aria-label="Capability workspace">
    <page-header
      v-if="!route.params.id"
      :title="context ? heading.title : 'Capability'"
      :subtitle="heading.subtitle" />
    <loading-indicator v-if="loading && !context" />
    <notice-message v-if="error" type="error">{{ error }}</notice-message>
    <template v-if="context">
      <div v-if="!route.params.id" class="capability-navigation mb-6">
        <v-tabs
          density="comfortable"
          :model-value="section"
          color="primary"
          show-arrows
          aria-label="Capability sections">
          <v-tab v-for="item in sections" :key="item.to" :value="item.value" :to="item.to" exact>
            {{ item.title }}
          </v-tab>
        </v-tabs>
      </div>
      <nav
        v-if="section === 'mobility' && context.mobilityCoordinator"
        class="capability-subnav d-flex flex-wrap ga-2 mb-6"
        aria-label="Mobility views">
        <v-btn
          to="/capability/mobility"
          :variant="route.path.endsWith('/inbox') ? 'text' : 'tonal'"
          size="small"
          color="primary">
          Role pathways
        </v-btn>
        <v-btn
          to="/capability/mobility/inbox"
          :variant="route.path.endsWith('/inbox') ? 'tonal' : 'text'"
          size="small"
          color="primary">
          Coordinator inbox
        </v-btn>
      </nav>
      <div class="mt-4"><router-view /></div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, watch } from "vue";
import "@/styles/capability.css";
import { useRoute } from "vue-router";
import PageHeader from "@/components/common/PageHeader.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import { provideCapability } from "@/composables/capability/useCapability";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import { capabilityWorkspace } from "@/lib/capability/capabilityWorkspace";
const route = useRoute();
const { user } = useCurrentUser();
const { context, loading, error, refreshContext } = provideCapability();
const workspace = computed(() => capabilityWorkspace(route.path, route.query.workspace));
const heading = computed(
  () =>
    ({
      personal: {
        title: "My Capability",
        subtitle: "Your next steps, development and recognised qualifications",
      },
      manager: {
        title: "My Team",
        subtitle: "Assess assigned reviews and understand your team's capability",
      },
      lead: {
        title: "My Discipline",
        subtitle: "Make review decisions and maintain your discipline's expectations",
      },
    })[workspace.value]
);
const sections = computed(() => {
  if (workspace.value === "lead")
    return [
      { title: "Reviews", to: "/capability/discipline", value: "discipline" },
      { title: "Expectations", to: "/capability/discipline/expectations", value: "expectations" },
      {
        title: "Qualifications",
        to: "/capability/discipline/qualifications",
        value: "qualifications",
      },
      { title: "Exceptions", to: "/capability/discipline/exceptions", value: "exceptions" },
    ];
  if (workspace.value === "manager")
    return [
      { title: "Assigned reviews", to: "/capability/team", value: "team" },
      { title: "Skills & interests", to: "/capability/team/skills", value: "skills" },
      ...(context.value?.teamIds.length
        ? [
            {
              title: "Team insights",
              to: `/capability/teams/${context.value.teamIds[0]}`,
              value: "teams",
            },
          ]
        : []),
    ];
  return [
    { title: "Overview", to: "/capability/me", value: "me" },
    { title: "Development", to: "/capability/development", value: "development" },
    { title: "Skills & interests", to: "/capability/skills", value: "skills" },
    { title: "My reviews", to: "/capability/reviews", value: "reviews" },
    { title: "Role pathways", to: "/capability/mobility", value: "mobility" },
    { title: "Expectations", to: "/capability/frameworks", value: "frameworks" },
  ];
});
const section = computed(() => {
  const parts = route.path.split("/");
  return workspace.value === "lead" || parts[2] === "team" ? (parts[3] ?? parts[2]) : parts[2];
});
watch(
  [
    () => route.path,
    () => user.value?.username,
    () => user.value?.employeeId,
    () => user.value?.role,
  ],
  () => {
    void refreshContext();
  },
  { immediate: true }
);
</script>
