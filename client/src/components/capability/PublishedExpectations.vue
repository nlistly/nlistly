<template>
  <v-card>
    <v-card-title class="text-wrap">{{ name }} · Expectations</v-card-title>
    <v-card-text>
      <loading-indicator v-if="loading" />
      <p v-if="!configured">Expectations not configured</p>
      <notice-message v-if="error" type="error">{{ error }}</notice-message>
      <template v-if="published">
        <p>
          Published revision {{ published.revision }} ·
          {{
            published.publishedAt
              ? capabilityDate(published.publishedAt)
              : "Publication date not recorded"
          }}
        </p>
        <expectation-criteria :snapshot="published.snapshot" />
      </template>
    </v-card-text>
    <v-card-actions v-if="$slots.actions"><slot name="actions" /></v-card-actions>
  </v-card>
</template>

<script setup lang="ts">
import type { CapabilityFramework } from "@nlistly/shared";

import { capabilityDate } from "@/lib/capability/capabilityDisplay";

import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import ExpectationCriteria from "./ExpectationCriteria.vue";

defineProps<{
  name: string;
  configured: boolean;
  published: CapabilityFramework | null;
  loading: boolean;
  error: string;
}>();
</script>
