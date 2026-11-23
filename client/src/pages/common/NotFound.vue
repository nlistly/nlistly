<template>
  <v-container class="py-12 text-center" max-width="600">
    <page-header title="404" subtitle="The requested page does not exist." />
    <v-btn color="primary" @click="returnHome">Return Home</v-btn>
  </v-container>
</template>

<script setup lang="ts">
import { useRouter } from "vue-router";
import PageHeader from "@/components/common/PageHeader.vue";

const router = useRouter();

function returnHome() {
  router.push("/");
}
</script>
