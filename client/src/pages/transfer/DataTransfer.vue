<template>
  <page-header title="Data transfer" subtitle="Choose a permitted data transfer tool." />
  <div class="d-flex flex-wrap ga-3">
    <v-btn
      v-if="can('import:employees')"
      color="primary"
      variant="tonal"
      to="/data-transfer/employee-import">
      Employee import
    </v-btn>
    <v-btn
      v-if="can('import:workday')"
      color="primary"
      variant="tonal"
      to="/data-transfer/workday-import">
      Workday import
    </v-btn>
    <v-btn
      v-if="historicalImportAllowed"
      color="primary"
      variant="tonal"
      to="/data-transfer/historical-import">
      Competency assessment import
    </v-btn>
    <v-btn v-if="can('export:data')" color="primary" variant="tonal" to="/data-transfer/export">
      Data export
    </v-btn>
  </div>
</template>

<script setup lang="ts">
import { watch } from "vue";
import PageHeader from "@/components/common/PageHeader.vue";
import { useCurrentUser } from "@/composables/platform/useCurrentUser.js";
import { useHistoricalImportAccess } from "@/composables/transfer/useHistoricalImportAccess";

const { can, user } = useCurrentUser();
const { allowed: historicalImportAllowed, ensure } = useHistoricalImportAccess();
watch(
  user,
  (me) => {
    void ensure(me);
  },
  { immediate: true, flush: "sync" }
);
</script>
