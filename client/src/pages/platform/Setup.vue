<template>
  <v-container class="py-12" max-width="760">
    <v-card>
      <v-card-text class="pa-6 pa-sm-8">
        <brand-logo class="mb-6" />
        <h1 class="text-headline-large mb-2">Set up nlistly</h1>
        <v-alert
          v-if="state === 'blocked' || state === 'unavailable' || configuration?.issues.length"
          type="warning"
          variant="tonal"
          class="my-4">
          <h2 class="text-title-large mb-2">
            {{
              statusFailure
                ? "API unavailable"
                : configuration?.issues.length
                  ? "Deployment configuration required"
                  : state === "blocked"
                    ? "Operator recovery required"
                    : "Installation unavailable"
            }}
          </h2>
          <template v-if="statusFailure">
            <p>
              The browser cannot obtain installation status from the API. The API may have failed to
              start, or the API address/proxy may be incorrect.
            </p>
            <p class="mt-2">
              Check the server/container logs and deployment configuration, including the database
              settings. Start or restart the API, then retry. A token cannot be checked while the
              API is unavailable.
            </p>
          </template>
          <template v-else-if="configuration?.issues.length">
            <p>
              The API is reachable, but setup cannot continue with this deployment configuration:
            </p>
            <ul class="my-3 pl-6">
              <li v-for="issue in configuration.issues" :key="`${issue.key}-${issue.reason}`">
                <code>{{ issue.key }}</code>
                <span>
                  {{
                    `: ${issue.reason === "missing" ? "not configured" : "invalid configuration"}`
                  }}
                </span>
              </li>
            </ul>
            <p>
              Use .env.example as a guide. Configure these values in the server's .env file or
              Docker environment, then restart the API/container and retry. They cannot be set in
              this browser.
            </p>
            <p class="mt-2">
              There is no default installation token. Use the exact INSTALLATION_TOKEN configured by
              the deployment operator, not an invented token.
            </p>
          </template>
          <p v-else>
            No administrator will be created automatically.
            {{
              state === "blocked"
                ? "The configured database cannot be safely initialised. Ask the deployment operator to review its installation state; do not reset or overwrite it."
                : "Readiness could not be established. Check the deployment and database connection, then retry. An operator can unlock installation diagnostics below."
            }}
          </p>
          <p v-if="statusFailure || configuration?.issues.length" class="mt-2">
            Configure
            <code>DATABASE_HOST</code>
            <span>{{ ", " }}</span>
            <code>DATABASE_PORT</code>
            (defaults to 5432),
            <code>DATABASE_NAME</code>
            <span>{{ ", " }}</span>
            <code>DATABASE_USERNAME</code>
            and
            <code>DATABASE_PASSWORD</code>
            <span>{{ ", or use " }}</span>
            <code>DATABASE_URL</code>
            <span>{{ ", not both. " }}</span>
            Native settings use the literal password, including spaces and special characters. Do
            not URL-encode DATABASE_PASSWORD. To use DATABASE_URL, remove all five component entries
            and percent-encode credentials in the URL instead.
          </p>
        </v-alert>
        <v-alert
          v-if="error && !showInitialize"
          type="error"
          variant="tonal"
          class="mb-4"
          role="alert">
          {{ error }}
        </v-alert>
        <p v-if="starting" role="status">Checking installation…</p>
        <template v-else-if="state !== 'ready' && canUseInstaller">
          <v-form v-if="!stage" data-test="unlock" @submit.prevent="unlock">
            <h2 class="text-title-large mb-3">Unlock installation</h2>
            <p class="mb-4">
              Enter the INSTALLATION_TOKEN configured by your deployment operator in Docker. If it
              is missing, the operator must configure it first. There is no default token.
            </p>
            <v-text-field
              v-model="token"
              name="installation-token"
              label="Installation token"
              type="password"
              autocomplete="off"
              :disabled="busy"
              required />
            <v-btn type="submit" color="primary" :disabled="busy || !token" :loading="busy">
              Unlock installation
            </v-btn>
          </v-form>
          <section v-else-if="stage !== 'administrator'">
            <h2 class="text-title-large mb-3">Database</h2>
            <p class="mb-4">
              Check the environment-configured database connection and service account. This action
              creates and cleans up isolated temporary probe tables to verify read, write and
              schema-management privileges.
            </p>
            <v-btn color="primary" :disabled="busy" :loading="busy" @click="checkDatabase">
              Check connection and privileges
            </v-btn>
            <dl v-if="report" class="mt-4">
              <dt>Schema</dt>
              <dd class="mb-2">{{ report.schema }}</dd>
              <dt>Account</dt>
              <dd class="mb-2">{{ report.account }}</dd>
              <dt>PostgreSQL version</dt>
              <dd class="mb-2">{{ report.version }}</dd>
              <dt>Privileges</dt>
              <dd>Verified</dd>
            </dl>
            <v-form
              v-if="report && state === 'setup'"
              data-test="schema"
              class="mt-6"
              @submit.prevent="confirmInitialize">
              <h2 class="text-title-large mb-3">Initialise schema</h2>
              <p class="mb-4">
                Use an empty schema, or resume only installation work verified by the server. No
                sample employees or organisation data will be copied.
              </p>
              <v-text-field
                v-model="organisationName"
                name="organisation-name"
                label="Organisation root name"
                :disabled="busy"
                required />
              <v-text-field
                v-model="timeZone"
                name="time-zone"
                label="Organisation time zone (IANA)"
                hint="Use an IANA identifier such as Europe/London. The initial suggestion is from this device."
                persistent-hint
                :disabled="busy"
                required />
              <v-btn type="submit" color="primary" :disabled="busy" class="mt-3">
                Review schema initialisation
              </v-btn>
            </v-form>
          </section>
          <section v-else>
            <h2 class="text-title-large mb-3">First administrator</h2>
            <div v-if="provider === 'saml' && !identity">
              <p class="mb-4">
                Verify your organisation account before creating the first administrator.
                Verification alone grants no access.
              </p>
              <v-btn color="primary" :disabled="busy" :loading="busy" @click="verifySaml">
                Verify with your organisation
              </v-btn>
            </div>
            <v-form
              v-else-if="provider === 'ldap' && !identity"
              data-test="ldap"
              @submit.prevent="testLdap">
              <p class="mb-4">
                Test a real directory sign-in under the normal configured access policy. This test
                does not create an employee or grant administrator access.
              </p>
              <v-text-field
                v-model="username"
                name="username"
                label="Directory username"
                autocomplete="username"
                :disabled="busy"
                required />
              <v-text-field
                v-model="password"
                name="ldap-password"
                label="Directory password"
                type="password"
                autocomplete="current-password"
                :disabled="busy"
                required />
              <v-btn type="submit" color="primary" :disabled="busy" :loading="busy">
                Test directory sign-in
              </v-btn>
            </v-form>
            <v-form v-else-if="identity" data-test="complete" @submit.prevent="complete">
              <v-alert type="success" variant="tonal" class="mb-4">
                Sign-in verified. Account:
                <strong data-test="canonical-username">{{ identity.username }}</strong>
                <span v-if="identity.email">{{ ` · ${identity.email}` }}</span>
              </v-alert>
              <p v-if="provider === 'saml'" class="mb-4">
                Confirm the employee's first and last name. Sign in again with the same organisation
                account to create the first administrator.
              </p>
              <p v-else class="mb-4">
                Confirm the employee's first and last name. This exact directory account will become
                the first administrator. Enter its password again for a fresh sign-in and account
                creation.
              </p>
              <v-text-field
                v-model="firstName"
                name="first-name"
                label="First name"
                autocomplete="given-name"
                :disabled="busy"
                required />
              <v-text-field
                v-model="lastName"
                name="last-name"
                label="Last name"
                autocomplete="family-name"
                :disabled="busy"
                required />
              <v-text-field
                v-model="password"
                name="completion-password"
                v-if="provider === 'ldap'"
                label="Directory password (enter again)"
                type="password"
                autocomplete="current-password"
                :disabled="busy"
                required />
              <div class="d-flex flex-wrap ga-3">
                <v-btn type="submit" color="primary" :disabled="busy" :loading="busy">
                  Create administrator and sign in
                </v-btn>
                <v-btn variant="text" :disabled="busy" @click="changeAccount">
                  Use another account
                </v-btn>
              </div>
            </v-form>
          </section>
        </template>
      </v-card-text>
    </v-card>
  </v-container>
  <confirm-dialog
    v-model="showInitialize"
    title="Initialise this schema?"
    :message="`Initialise the exact configured schema “${report?.schema ?? ''}” for ${organisationName}? This creates the application tables and required system records using the configured service account.`"
    confirm-label="Initialise schema"
    :loading="busy"
    :error="error"
    @confirm="initialize" />
</template>

<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  loadAuthenticationProvider,
  type AuthenticationProvider,
} from "@/lib/platform/authentication";
import BrandLogo from "@/components/common/BrandLogo.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import { useInstallation, installationNavigation } from "@/composables/platform/useInstallation";
import type { InstallationDatabaseReport, InstallationIdentity } from "@nlistly/shared";

const installation = useInstallation();
const { stage, state, configuration, statusFailure } = installation;
const canUseInstaller = computed(
  () => state.value !== null && !statusFailure.value && configuration.value?.canUnlock !== false
);
const router = useRouter();
const route = useRoute();
const token = ref("");
const busy = ref(false);
const starting = ref(true);
const error = ref("");
const report = ref<InstallationDatabaseReport | null>(null);
const organisationName = ref("");
const timeZone = ref(Intl.DateTimeFormat().resolvedOptions().timeZone || "");
const showInitialize = ref(false);
const username = ref("");
const password = ref("");
const identity = ref<InstallationIdentity | null>(null);
const provider = ref<AuthenticationProvider | null>(null);
const firstName = ref("");
const lastName = ref("");
let active = true;
let credentialRevision = 0;

watch(
  username,
  () => {
    identity.value = null;
    password.value = "";
    ++credentialRevision;
  },
  { flush: "sync" }
);

watch(
  [password, firstName, lastName],
  () => {
    ++credentialRevision;
  },
  { flush: "sync" }
);

watch(
  stage,
  (value) => {
    if (!value) {
      identity.value = null;
      password.value = "";
      report.value = null;
      showInitialize.value = false;
    }
  },
  { flush: "sync" }
);

async function run(action: () => Promise<void>) {
  if (busy.value || !active) return;
  busy.value = true;
  error.value = "";
  try {
    await action();
  } catch (cause) {
    if (active) {
      password.value = "";
      error.value = cause instanceof Error ? cause.message : "Installation failed. Please retry.";
    }
  } finally {
    if (active) busy.value = false;
  }
}

onMounted(async () => {
  await run(async () => {
    const status = await installation.ensureStatus();
    if (status === "ready") {
      if (active && route.path === "/setup") await router.replace("/login");
      return;
    }
    if (!active) return;
    if (!canUseInstaller.value) {
      installation.clearInstaller();
      return;
    }
    await installation.resume();
    provider.value = await loadAuthenticationProvider();
    if (route.query.error === "saml")
      error.value = "Organisation sign-in failed or expired. Please retry.";
    if (provider.value === "saml" && stage.value === "administrator") {
      const result = await installation.samlIdentity();
      identity.value = result.identity;
      firstName.value = result.identity?.firstName ?? "";
      lastName.value = result.identity?.lastName ?? "";
    }
  });
  starting.value = false;
});

async function unlock() {
  if (!canUseInstaller.value) {
    token.value = "";
    return;
  }
  await run(async () => {
    const value = token.value;
    token.value = "";
    await installation.unlock(value);
  });
}

async function checkDatabase() {
  await run(async () => {
    report.value = null;
    showInitialize.value = false;
    report.value = await installation.checkDatabase();
  });
}

function confirmInitialize() {
  if (busy.value || !report.value || state.value !== "setup") return;
  error.value = "";
  if (!organisationName.value.trim()) {
    error.value = "Enter the organisation root name.";
    return;
  }
  try {
    const zone = timeZone.value.trim();
    if (!zone || /^[+-]/.test(zone)) throw new Error("IANA zone required");
    new Intl.DateTimeFormat("en", { timeZone: zone }).format();
  } catch {
    error.value = "Enter a valid IANA time zone.";
    return;
  }
  showInitialize.value = true;
}

async function initialize() {
  if (!showInitialize.value || !report.value || state.value !== "setup") return;
  await run(async () => {
    await installation.initialize({
      organisationName: organisationName.value.trim(),
      timeZone: timeZone.value.trim(),
      confirmSchema: report.value!.schema,
    });
    showInitialize.value = false;
  });
}

async function testLdap() {
  if (busy.value) return;
  if (!username.value.trim() || !password.value) {
    error.value = "Enter your directory username and password.";
    return;
  }
  await run(async () => {
    const credentials = { username: username.value.trim(), password: password.value };
    password.value = "";
    const revision = credentialRevision;
    const result = await installation.testLdap(credentials);
    if (!active || revision !== credentialRevision) return;
    identity.value = result;
    firstName.value = result.firstName ?? "";
    lastName.value = result.lastName ?? "";
  });
}

async function verifySaml() {
  await run(() => installation.startSaml());
}

function changeAccount() {
  identity.value = null;
  password.value = "";
  error.value = "";
}

async function complete() {
  if (busy.value || !identity.value) return;
  if (!firstName.value.trim() || !lastName.value.trim()) {
    password.value = "";
    error.value = "Confirm the employee's first and last name.";
    return;
  }
  if (provider.value === "saml") {
    await run(() =>
      installation.startSaml({
        complete: true,
        firstName: firstName.value.trim(),
        lastName: lastName.value.trim(),
      })
    );
    return;
  }
  if (!password.value) {
    error.value = "Enter the directory password again to create the administrator.";
    return;
  }
  await run(async () => {
    const input = {
      username: identity.value!.username,
      password: password.value,
      firstName: firstName.value.trim(),
      lastName: lastName.value.trim(),
    };
    password.value = "";
    const revision = credentialRevision;
    await installation.complete(input);
    if (!active || revision !== credentialRevision) {
      installation.clearInstaller();
      return;
    }
    installation.clearInstaller();
    installationNavigation.enterApp();
  });
}

onBeforeUnmount(() => {
  active = false;
  ++credentialRevision;
  token.value = "";
  password.value = "";
  installation.clearInstaller();
});
</script>
