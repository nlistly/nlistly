<template>
  <div class="login-page d-flex align-center justify-center pa-6">
    <v-card width="100%" max-width="440">
      <div class="text-center py-10 px-8">
        <brand-logo class="justify-center mb-6" />
        <page-header title="Sign in" subtitle="Please login to continue to nlistly." />
        <notice-message type="error" v-if="errorMessage">{{ errorMessage }}</notice-message>
        <v-btn
          v-if="provider === 'saml'"
          color="primary"
          size="large"
          block
          :loading="isSubmitting"
          @click="sso">
          Sign in with your organisation
        </v-btn>
        <v-form v-else-if="provider === 'ldap'" @submit.prevent="login">
          <v-text-field v-model="username" label="Username" autocomplete="username" required />
          <v-text-field
            v-model="password"
            label="Password"
            type="password"
            autocomplete="current-password"
            required />
          <v-btn
            color="primary"
            :loading="isSubmitting"
            type="submit"
            class="mt-2"
            size="large"
            block>
            Sign in
          </v-btn>
        </v-form>
      </div>
    </v-card>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  loadAuthenticationProvider,
  startSaml,
  type AuthenticationProvider,
} from "@/lib/platform/authentication";
import type { AuthenticatedUser } from "@nlistly/shared";
import { adoptSession } from "@/composables/platform/useCurrentUser";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import BrandLogo from "@/components/common/BrandLogo.vue";

const router = useRouter();
const route = useRoute();
const provider = ref<AuthenticationProvider | null>(null);
const username = ref("");
const password = ref("");
const errorMessage = ref("");
const isSubmitting = ref(false);

onMounted(async () => {
  if (route.query.error === "saml")
    errorMessage.value = "Organisation sign-in failed or expired. Please try again.";
  try {
    provider.value = await loadAuthenticationProvider();
  } catch (error) {
    errorMessage.value =
      error instanceof Error ? error.message : "Unable to load sign-in configuration.";
  }
});

async function sso() {
  if (isSubmitting.value) return;
  isSubmitting.value = true;
  errorMessage.value = "";
  try {
    await startSaml();
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : "Organisation sign-in failed.";
  } finally {
    isSubmitting.value = false;
  }
}

async function login() {
  errorMessage.value = "";
  isSubmitting.value = true;
  try {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: username.value, password: password.value }),
    });
    if (!response.ok) {
      let message = "Incorrect username and/or password.";
      try {
        const body = await response.json();
        if (typeof body.error === "string") message = body.error;
      } catch {}
      throw new Error(message);
    }
    const loginUser = (await response.json()) as AuthenticatedUser;
    adoptSession({
      ...loginUser,
      displayName: loginUser.displayName ?? null,
      preferredScheme: loginUser.preferredScheme ?? null,
      preferredMode: loginUser.preferredMode ?? null,
    });
    void router.push("/");
  } catch (error) {
    errorMessage.value =
      error instanceof Error ? error.message : "Incorrect username and/or password.";
  } finally {
    isSubmitting.value = false;
  }
}
</script>

<style scoped>
.login-page {
  min-height: calc(100vh - 64px);
}
</style>
