<template>
  <page-header
    title="Applicant Board"
    subtitle="Screen applicants and move them through the recruitment pipeline." />

  <notice-message type="error" v-if="pageError">{{ pageError }}</notice-message>

  <loading-indicator v-if="isLoading" />

  <template v-else>
    <div class="d-flex flex-wrap align-center justify-space-between mb-2">
      <v-btn
        size="small"
        prepend-icon="mdi-arrow-left"
        :to="homeActionBackLink('/recruitment', route)">
        {{ homeActionBackLabel("Recruitment", route) }}
      </v-btn>
      <v-btn size="small" prepend-icon="mdi-pencil-outline" @click="openRarEditDialog">
        Edit RAR
      </v-btn>
    </div>

    <v-card class="mb-2">
      <v-card-text class="py-2">
        <div class="d-flex flex-wrap align-center ga-2">
          <v-chip :color="selectedRar?.statusColor || 'grey'">
            {{ selectedRar?.statusName }}
          </v-chip>
          <requisition-identifier
            kind="rar"
            class="mx-1"
            :identifier="selectedRar?.link"
            :template="rarOptions.requisitionLinks?.rar" />
          <requisition-identifier
            kind="req"
            class="mx-1"
            :identifier="selectedRar?.req"
            :template="rarOptions.requisitionLinks?.req" />
          <div>
            <span class="text-body-large">{{ `${selectedRar?.quantity}x ` }}</span>
            <span class="text-body-large text-secondary">{{ selectedRar?.roleName }}</span>
            <span class="text-body-large">{{ " in " }}</span>
            <span class="text-body-large text-secondary">{{ selectedRar?.locationName }}</span>
          </div>
          <v-spacer />
          <v-divider v-if="!isDesktop" />
          <v-alert
            class="py-1 px-2"
            density="compact"
            type="info"
            variant="tonal"
            max-height="3.2em">
            {{ selectedRar?.why ?? "-" }}
          </v-alert>
        </div>
      </v-card-text>
    </v-card>

    <template v-if="isDesktop">
      <v-card
        v-if="entryState && (!isLoading || applicants.length > 0)"
        variant="flat"
        class="rejected-strip new-strip mt-0"
        :class="{
          'drop-target': dropTargetStateId === entryState.id,
          'drop-blocked': draggedApplicant !== null && !allowedDropStateIds.has(entryState.id),
        }"
        :style="{ '--stage-color': stageHex(entryState.name) }"
        :aria-label="`${entryState.name} section, ${applicantsByState(entryState.id).length} applicants`"
        @dragover.prevent="hoverDropZone(entryState)"
        @dragleave="dropTargetStateId = null"
        @drop.prevent="dropApplicant(entryState.id)">
        <div class="column-accent w-100"></div>
        <div class="column-header d-flex align-center justify-space-between">
          <div class="d-flex align-center ga-2">
            <span class="font-weight-bold text-body-medium">New</span>
            <v-chip size="x-small" :color="stageColor(entryState.name)" variant="tonal">
              {{ applicantsByState(entryState.id).length }}
            </v-chip>
          </div>
          <v-btn
            v-if="can('manage:applicants')"
            color="primary"
            size="small"
            prepend-icon="mdi-plus"
            @click="openCreateDialog">
            Add applicant
          </v-btn>
        </div>
        <div class="rejected-body d-flex flex-wrap">
          <applicant-card
            v-for="applicant in applicantsByState(entryState.id)"
            :key="applicant.id"
            :applicant="applicant"
            stage-name="New"
            :dragging="draggedApplicant?.id === applicant.id"
            :chips="cardChips('New', applicant)"
            @open="openDrawer(applicant)"
            @dragstart="startDragging(applicant)"
            @dragend="endDragging" />
          <div
            v-if="applicantsByState(entryState.id).length === 0"
            class="column-empty text-center text-medium-emphasis text-body-medium">
            <span>No new applicants</span>
          </div>
        </div>
      </v-card>

      <div
        class="board-wrap"
        ref="boardWrap"
        @dragover.prevent="handleBoardDragOver"
        @dragleave="handleBoardDragLeave"
        @drop.prevent>
        <div class="workflow-board d-flex w-100" ref="board" @scroll="updateScrollEdges">
          <v-card
            v-for="state in activeStates"
            :key="state.id"
            class="workflow-column"
            :class="{
              'drop-target': dropTargetStateId === state.id,
              'drop-blocked': draggedApplicant !== null && !allowedDropStateIds.has(state.id),
            }"
            :style="{ '--stage-color': stageHex(state.name) }"
            :aria-label="`${state.name} column, ${applicantsByState(state.id).length} applicants`"
            @dragover.prevent="hoverDropZone(state)"
            @dragleave="dropTargetStateId = null"
            @drop.prevent="dropApplicant(state.id)">
            <div class="column-accent w-100"></div>
            <div class="column-header d-flex align-center justify-space-between">
              <span class="font-weight-bold text-body-medium">{{ state.name }}</span>
              <v-chip size="x-small" :color="stageColor(state.name)" variant="tonal">
                {{ applicantsByState(state.id).length }}
              </v-chip>
            </div>
            <div class="column-body d-flex flex-column">
              <applicant-card
                v-for="applicant in applicantsByState(state.id)"
                :key="applicant.id"
                :applicant="applicant"
                :stage-name="state.name"
                :dragging="draggedApplicant?.id === applicant.id"
                :interview-type="interviewType(state.name)"
                :interview-label="
                  interviewFor(applicant.id, interviewType(state.name)!)
                    ? 'Edit interview'
                    : 'Schedule interview'
                "
                :chips="cardChips(state.name, applicant)"
                @open="openDrawer(applicant)"
                @dragstart="startDragging(applicant)"
                @dragend="endDragging" />
              <div
                v-if="applicantsByState(state.id).length === 0"
                class="column-empty text-center text-medium-emphasis text-body-medium">
                <span>No applicants</span>
              </div>
            </div>
          </v-card>
        </div>
        <v-btn
          icon
          size="small"
          v-show="!isLoading || applicants.length > 0"
          v-if="canScrollLeft"
          type="button"
          class="board-scroll-btn board-scroll-btn-left d-inline-flex align-center justify-center cursor-pointer"
          aria-label="Scroll board left"
          @click="scrollByColumn(-1)">
          <v-icon>mdi-chevron-left</v-icon>
        </v-btn>
        <v-btn
          icon
          size="small"
          v-show="!isLoading || applicants.length > 0"
          v-if="canScrollRight"
          type="button"
          class="board-scroll-btn board-scroll-btn-right d-inline-flex align-center justify-center cursor-pointer"
          aria-label="Scroll board right"
          @click="scrollByColumn(1)">
          <v-icon>mdi-chevron-right</v-icon>
        </v-btn>
      </div>

      <div
        class="rejected-columns d-flex flex-wrap"
        v-if="rejectedStates.length > 0 && (!isLoading || applicants.length > 0)">
        <v-card
          v-for="state in rejectedStates"
          :key="state.id"
          variant="flat"
          class="workflow-column"
          :class="{
            'drop-target': dropTargetStateId === state.id,
            'drop-blocked': draggedApplicant !== null && !allowedDropStateIds.has(state.id),
          }"
          :style="{ '--stage-color': stageHex(state.name) }"
          :aria-label="`${state.name} column, ${applicantsByState(state.id).length} applicants`"
          @dragover.prevent="hoverDropZone(state)"
          @dragleave="dropTargetStateId = null"
          @drop.prevent="dropApplicant(state.id)">
          <div class="column-accent w-100"></div>
          <div class="column-header d-flex align-center justify-space-between">
            <span class="font-weight-bold text-body-medium">{{ state.name }}</span>
            <v-chip size="x-small" :color="stageColor(state.name)" variant="tonal">
              {{ applicantsByState(state.id).length }}
            </v-chip>
          </div>
          <div class="column-body d-flex flex-column">
            <applicant-card
              v-for="applicant in applicantsByState(state.id)"
              :key="applicant.id"
              :applicant="applicant"
              :stage-name="state.name"
              :dragging="draggedApplicant?.id === applicant.id"
              :chips="cardChips(state.name, applicant)"
              @open="openDrawer(applicant)"
              @dragstart="startDragging(applicant)"
              @dragend="endDragging" />
            <div
              v-if="applicantsByState(state.id).length === 0"
              class="column-empty text-center text-medium-emphasis text-body-medium">
              <span>No applicants</span>
            </div>
          </div>
        </v-card>
      </div>
    </template>

    <template v-else>
      <v-btn
        v-if="entryState && can('manage:applicants')"
        class="mb-2"
        color="primary"
        size="small"
        prepend-icon="mdi-plus"
        @click="openCreateDialog">
        Add applicant
      </v-btn>
      <v-list class="mobile-applicant-list w-100" v-if="!isLoading || applicants.length > 0">
        <template v-for="state in workflowOptions.states" :key="state.id">
          <v-list-subheader class="mobile-state-label">
            {{ state.name }} ({{ applicantsByState(state.id).length }})
          </v-list-subheader>
          <v-list-item
            v-for="applicant in applicantsByState(state.id)"
            :key="applicant.id"
            class="mobile-applicant-item"
            tabindex="-1">
            <applicant-card
              :applicant="applicant"
              :stage-name="state.name"
              :chips="[]"
              @open="openDrawer(applicant)" />
          </v-list-item>
        </template>
        <div
          v-if="applicants.length === 0"
          class="column-empty text-center text-medium-emphasis text-body-medium">
          <span>No applicants for this RAR</span>
        </div>
      </v-list>
    </template>

    <div
      v-if="drawerOpen && drawerApplicant"
      class="drawer-scrim"
      @click="drawerOpen = false"></div>
    <Transition name="drawer-slide">
      <aside
        v-if="drawerOpen && drawerApplicant"
        class="drawer-panel d-flex flex-column bg-surface"
        role="dialog"
        aria-modal="true"
        :aria-label="`Profile for ${drawerApplicant.firstName} ${drawerApplicant.lastName}`"
        @keydown.esc="drawerOpen = false">
        <div class="drawer-header d-flex align-center">
          <span
            class="applicant-avatar applicant-avatar-lg rounded-circle d-inline-flex align-center justify-center font-weight-bold text-body-medium"
            :style="{ background: stageHex(drawerApplicant.workflowStateName) }">
            {{ initials(drawerApplicant) }}
          </span>
          <div class="drawer-name-wrap">
            <div class="font-weight-bold text-title-large" data-test="drawer-name">
              {{ drawerApplicant.firstName }} {{ drawerApplicant.lastName }}
            </div>
            <div class="drawer-sub">
              <span
                class="stage-pill d-inline-flex align-center text-body-small font-weight-bold"
                :style="{
                  color: stageHex(drawerApplicant.workflowStateName),
                  background: `color-mix(in srgb, ${stageHex(drawerApplicant.workflowStateName)} 14%, transparent)`,
                }">
                {{ drawerApplicant.workflowStateName ?? "No stage" }}
              </span>
            </div>
          </div>
          <v-btn
            icon
            size="small"
            variant="text"
            class="ml-auto"
            @click="drawerOpen = false"
            aria-label="Close profile">
            <v-icon>mdi-close</v-icon>
          </v-btn>
        </div>
        <v-btn
          v-if="
            can('manage:applicants') &&
            ['Offer', 'Hired', 'Rejected - Offer'].includes(drawerApplicant.workflowStateName ?? '')
          "
          class="mx-5 my-2 flex-0-0"
          :to="`/hiring-decisions/${drawerApplicant.rarId}?applicantId=${drawerApplicant.id}`"
          prepend-icon="mdi-handshake-outline">
          {{ drawerApplicant.workflowStateName === "Offer" ? "Manage offer" : "Offer history" }}
        </v-btn>
        <v-select
          class="mx-5 my-2 flex-0-0"
          :model-value="null"
          :items="drawerMoveStates"
          item-title="name"
          item-value="id"
          label="Move to…"
          :disabled="workflowMovePending || drawerMoveStates.length === 0"
          :loading="workflowMovePending"
          hide-details
          density="compact"
          @update:model-value="moveApplicant(drawerApplicant, $event)" />
        <notice-message
          v-if="workflowMoveFailure?.applicantId === drawerApplicant.id"
          type="error"
          class="mx-5 mb-3 flex-0-0"
          data-test="drawer-move-error">
          {{ workflowMoveFailure.message }}
        </notice-message>
        <v-tabs
          v-model="drawerTab"
          class="flex-shrink-0 mx-5 mb-3"
          color="primary"
          density="comfortable">
          <v-tab value="details" prepend-icon="mdi-card-account-details-outline">Details</v-tab>
          <v-tab value="history" prepend-icon="mdi-history">History</v-tab>
        </v-tabs>

        <div class="drawer-body" ref="drawerBody">
          <v-window v-model="drawerTab">
            <v-window-item value="details">
              <div class="drawer-section">
                <div
                  class="drawer-section-title text-body-small font-weight-bold text-uppercase text-medium-emphasis">
                  Background
                </div>
                <div class="kv-row d-flex align-baseline text-body-medium">
                  <span class="kv-label text-medium-emphasis">Current role</span>
                  <span class="kv-value">{{ drawerApplicant.currentRole || "-" }}</span>
                </div>
                <div class="kv-row d-flex align-baseline text-body-medium">
                  <span class="kv-label text-medium-emphasis">Organisation</span>
                  <span class="kv-value">{{ drawerApplicant.currentOrganisation || "-" }}</span>
                </div>
                <div class="kv-row d-flex align-baseline text-body-medium align-start">
                  <span class="kv-label text-medium-emphasis">Education</span>
                  <span class="kv-value">{{ drawerApplicant.education || "-" }}</span>
                </div>
              </div>
              <div class="drawer-section">
                <div
                  class="drawer-section-title text-body-small font-weight-bold text-uppercase text-medium-emphasis">
                  Clearance &amp; eligibility
                </div>
                <div class="kv-row d-flex align-baseline text-body-medium">
                  <span class="kv-label text-medium-emphasis">Defence clearance</span>
                  <span class="kv-value">{{ drawerApplicant.defenceClearance || "-" }}</span>
                </div>
                <div class="kv-row d-flex align-baseline text-body-medium">
                  <span class="kv-label text-medium-emphasis">Clearance held</span>
                  <span class="kv-value">{{ drawerApplicant.clearanceHeld || "-" }}</span>
                </div>
                <div class="kv-row d-flex align-baseline text-body-medium">
                  <span class="kv-label text-medium-emphasis">Defence experience</span>
                  <span class="kv-value">{{ drawerApplicant.defenceExperience || "-" }}</span>
                </div>
                <div class="kv-row d-flex align-baseline text-body-medium">
                  <span class="kv-label text-medium-emphasis">ITAR</span>
                  <span class="kv-value">
                    {{
                      drawerApplicant.itarEligible === null
                        ? "-"
                        : drawerApplicant.itarEligible
                          ? "Eligible"
                          : "Not eligible"
                    }}
                  </span>
                </div>
              </div>
              <div class="drawer-section" v-if="drawerStageName !== 'New'">
                <div
                  class="drawer-section-title text-body-small font-weight-bold text-uppercase text-medium-emphasis">
                  Screening
                </div>
                <div class="kv-row d-flex align-baseline text-body-medium">
                  <span class="kv-label text-medium-emphasis">Suitability</span>
                  <span
                    v-if="drawerApplicant.suitability"
                    class="stage-pill d-inline-flex align-center text-body-small font-weight-bold"
                    :style="{
                      color: suitabilityHex(drawerApplicant.suitability),
                      background: `color-mix(in srgb, ${suitabilityHex(drawerApplicant.suitability)} 14%, transparent)`,
                    }">
                    {{ drawerApplicant.suitability }}
                  </span>
                  <span v-else class="kv-value text-medium-emphasis">Not yet scored</span>
                </div>
              </div>
              <div class="drawer-section" v-if="drawerInterviewType">
                <div
                  class="drawer-section-title text-body-small font-weight-bold text-uppercase text-medium-emphasis">
                  Interview
                </div>
                <div class="kv-row d-flex align-baseline text-body-medium" v-if="drawerInterview">
                  <span class="kv-label text-medium-emphasis">
                    {{ drawerInterviewType === "technical" ? "Technical" : "Soft-skills" }}
                  </span>
                  <span class="kv-value">{{ interviewScheduledAt(drawerInterview) }}</span>
                </div>
                <div class="kv-row d-flex align-baseline text-body-medium" v-else>
                  <span class="kv-label text-medium-emphasis">Status</span>
                  <span class="kv-value text-medium-emphasis">Not scheduled yet</span>
                </div>
                <div class="drawer-interview-actions">
                  <v-tooltip location="bottom" :disabled="!scheduleBlockedReason">
                    <template #activator="{ props }">
                      <v-btn
                        v-bind="props"
                        size="small"
                        color="primary"
                        variant="outlined"
                        :disabled="scheduleBlockedReason !== ''"
                        :prepend-icon="drawerInterview ? 'mdi-calendar-edit' : 'mdi-calendar-plus'"
                        @click="openInterviewDialog(drawerApplicant, drawerInterviewType!)">
                        {{ drawerInterview ? "Reschedule Interview" : "Schedule Interview" }}
                      </v-btn>
                    </template>
                    <span>{{ scheduleBlockedReason }}</span>
                  </v-tooltip>
                  <v-tooltip
                    location="bottom"
                    :disabled="drawerInterview ? isPanelMemberOfDrawerInterview : false">
                    <template #activator="{ props }">
                      <v-btn
                        v-bind="props"
                        v-if="drawerInterview"
                        size="small"
                        color="secondary"
                        variant="outlined"
                        :disabled="!isPanelMemberOfDrawerInterview"
                        prepend-icon="mdi-open-in-new"
                        @click="goToInterview(drawerInterview)">
                        Interview Notes
                      </v-btn>
                    </template>
                    <span>You are not on this interview's panel</span>
                  </v-tooltip>

                  <v-tooltip location="bottom" :disabled="!drawerInterviewLocked">
                    <template #activator="{ props }">
                      <v-btn
                        v-bind="props"
                        v-if="drawerInterview && can('manage:interviews')"
                        size="small"
                        color="error"
                        variant="outlined"
                        :disabled="drawerInterviewLocked"
                        prepend-icon="mdi-calendar-remove-outline"
                        @click="openCancelDialog">
                        Cancel Interview
                      </v-btn>
                    </template>
                    <span>
                      {{ interviewLockReason }}
                    </span>
                  </v-tooltip>

                  <v-btn
                    size="small"
                    color="primary"
                    variant="outlined"
                    :disabled="!canReviewDrawerInterview"
                    prepend-icon="mdi-clipboard-check-outline"
                    @click="goToReview(drawerApplicant)">
                    Review Interview
                  </v-btn>
                </div>
              </div>

              <div class="drawer-section" v-if="canOpenFinalAssessments">
                <div
                  class="drawer-section-title text-body-small font-weight-bold text-uppercase text-medium-emphasis">
                  Final assessment
                </div>
                <div class="drawer-interview-actions">
                  <v-btn
                    size="small"
                    color="primary"
                    variant="outlined"
                    prepend-icon="mdi-clipboard-list-outline"
                    @click="goToFinalAssessments">
                    Manage Assessment
                  </v-btn>
                </div>
              </div>

              <div class="drawer-section">
                <div
                  class="drawer-section-title text-body-small font-weight-bold text-uppercase text-medium-emphasis">
                  Notes
                </div>
                <applicant-notes :applicant-id="drawerApplicant.id" />
              </div>
            </v-window-item>
            <v-window-item value="history">
              <div class="drawer-section">
                <div
                  class="drawer-section-title text-body-small font-weight-bold text-uppercase text-medium-emphasis">
                  Workflow history
                </div>
                <div v-if="historyLoading" class="text-body-medium text-medium-emphasis py-2">
                  Loading…
                </div>
                <notice-message v-else-if="historyError" type="error">
                  {{ historyError }}
                </notice-message>
                <v-list v-else-if="historyEvents.length" density="compact" nav>
                  <v-list-item v-for="event in historyEvents" :key="event.id" class="history-item">
                    <template #prepend>
                      <v-icon
                        :icon="event.icon"
                        size="small"
                        :color="event.iconColor ?? 'medium-emphasis'" />
                    </template>
                    <v-list-item-title class="text-body-medium" data-test="history-text">
                      {{ event.text }}
                    </v-list-item-title>
                    <v-list-item-subtitle class="text-body-small text-medium-emphasis">
                      {{ formatEventTime(event.changedAt) }} ·
                      {{ event.changedBy }}
                    </v-list-item-subtitle>
                    <ul
                      v-if="event.changes.length"
                      class="pl-4 text-body-small text-wrap"
                      data-test="history-changes">
                      <li v-for="change in event.changes" :key="change">{{ change }}</li>
                    </ul>
                  </v-list-item>
                </v-list>
                <div v-else class="text-body-medium text-medium-emphasis py-2">
                  No recorded history yet.
                </div>
              </div>
            </v-window-item>
          </v-window>
        </div>

        <div v-if="drawerTab === 'details'" class="drawer-footer d-flex align-center ga-2">
          <v-btn
            size="small"
            variant="tonal"
            prepend-icon="mdi-pencil-outline"
            @click="openEditDialog(drawerApplicant)">
            Edit details
          </v-btn>
          <v-tooltip location="bottom" :disabled="!deleteBlockedReason">
            <template #activator="{ props }">
              <v-btn
                v-bind="props"
                size="small"
                color="error"
                variant="tonal"
                prepend-icon="mdi-delete-outline"
                class="ml-auto"
                :disabled="deleteBlockedReason !== ''"
                @click="deleteFromDrawer">
                Delete
              </v-btn>
            </template>
            <span>{{ deleteBlockedReason }}</span>
          </v-tooltip>
        </div>
      </aside>
    </Transition>

    <v-dialog v-model="showDialog" max-width="720">
      <v-card>
        <v-card-title>
          {{ editingApplicant === null ? "Add applicant" : "Edit applicant" }}
        </v-card-title>
        <v-card-text>
          <notice-message type="error" v-if="dialogError">{{ dialogError }}</notice-message>
          <v-form data-test="applicant-form" @submit.prevent="saveApplicant">
            <v-row density="compact">
              <v-col v-if="editingApplicant === null" cols="12">
                <v-autocomplete
                  v-model="selectedApplicantProfileId"
                  :items="applicantProfileChoices"
                  item-title="title"
                  item-value="id"
                  label="Existing applicant (optional)"
                  data-test="existing-applicant"
                  persistent-hint
                  clearable
                  @update:model-value="chooseApplicant" />
              </v-col>
              <v-col cols="12" md="6">
                <v-text-field
                  v-model="form.firstName"
                  :readonly="selectedApplicantProfileId !== null"
                  label="First name *"
                  required />
              </v-col>
              <v-col cols="12" md="6">
                <v-text-field
                  v-model="form.lastName"
                  :readonly="selectedApplicantProfileId !== null"
                  label="Surname *"
                  required />
              </v-col>
              <v-col cols="12" md="6">
                <v-text-field
                  v-model="form.currentOrganisation"
                  label="Current organisation *"
                  required />
              </v-col>
              <v-col cols="12" md="6">
                <v-text-field v-model="form.currentRole" label="Current role *" required />
              </v-col>
              <v-col cols="12">
                <v-textarea v-model="form.education" label="Education *" rows="2" required />
              </v-col>
              <v-col cols="12" md="6">
                <v-select
                  v-model="form.defenceClearance"
                  :items="defenceClearanceOptions"
                  label="Defence clearance *"
                  required
                  @update:model-value="clearClearanceHeld" />
              </v-col>
              <v-col cols="12" md="6">
                <v-select
                  :disabled="!requiresClearanceLevel"
                  v-model="form.clearanceHeld"
                  :items="clearanceLevelOptions"
                  label="Clearance held *"
                  required />
              </v-col>
              <v-col cols="12" md="6">
                <v-select
                  v-model="form.itarEligible"
                  :items="itarEligibilityOptions"
                  item-title="title"
                  item-value="value"
                  label="ITAR eligibility *"
                  required />
              </v-col>
              <v-col cols="12" md="6">
                <v-select
                  v-model="form.defenceExperience"
                  :items="defenceExperienceOptions"
                  label="Defence experience *"
                  required />
              </v-col>
              <v-col cols="12" md="6">
                <v-select
                  v-model="form.suitability"
                  :items="suitabilityOptions"
                  label="Suitability *"
                  required />
              </v-col>
            </v-row>
            <v-btn color="primary" :loading="isSaving" type="submit">Save applicant</v-btn>
            <v-btn class="ml-2" @click="showDialog = false">Cancel</v-btn>
          </v-form>
        </v-card-text>
      </v-card>
    </v-dialog>

    <v-dialog v-model="showInterviewDialog" :max-width="calendarMode ? 1100 : 720">
      <v-card>
        <v-card-title class="d-flex align-center ga-3 flex-wrap">
          <span>Schedule {{ interviewTypeLabel }} interview</span>
          <v-spacer />
          <v-btn
            variant="tonal"
            color="primary"
            :prepend-icon="calendarMode ? 'mdi-form-textbox' : 'mdi-calendar-week'"
            @click="setCalendarMode(!calendarMode)">
            {{ calendarMode ? "Form Mode" : "Calendar Mode" }}
          </v-btn>
        </v-card-title>
        <v-card-text>
          <notice-message type="error" v-if="interviewError">{{ interviewError }}</notice-message>

          <loading-indicator v-if="isLoadingInterview" />

          <div v-if="currentInterview && rebookSummary.length > 0">
            <p class="text-body-small text-medium-emphasis mb-1">Currently: {{ rebookSummary }}</p>
            <notice-message type="warning" v-if="durationChanged">
              The duration changes from {{ currentInterview.durationMinutes }} to
              {{ schedulingDurationMinutes }} minutes.
            </notice-message>
            <notice-message type="warning" v-if="panelChanges.length > 0">
              {{ panelChanges.join(" · ") }}
            </notice-message>
          </div>
          <v-form @submit.prevent="scheduleInterview">
            <v-row density="compact">
              <v-col cols="12" md="6" v-if="!calendarMode">
                <v-text-field
                  v-model="interviewForm.date"
                  :disabled="isLoadingInterview"
                  label="Date *"
                  type="date"
                  required />
              </v-col>
              <v-col cols="12" md="6" v-if="!calendarMode">
                <v-select
                  v-model="interviewForm.time"
                  :items="startTimeOptions"
                  :disabled="isLoadingInterview || !interviewForm.locationId"
                  :append-icon="locks.time ? 'mdi-lock' : 'mdi-lock-open-variant'"
                  label="Time *"
                  no-data-text="No times left in this location's hours for that date"
                  @click:append="toggleLock('time')"
                  required />
              </v-col>
              <v-col cols="12" md="6">
                <v-select
                  v-model="interviewForm.locationId"
                  :items="rarOptions.locations"
                  item-title="name"
                  item-value="id"
                  :disabled="isLoadingInterview"
                  label="Location *"
                  required />
              </v-col>
              <v-col cols="12" md="6" v-if="!calendarMode">
                <v-select
                  v-model="interviewForm.roomId"
                  :items="schedulingRooms"
                  item-title="name"
                  item-value="id"
                  :disabled="isLoadingInterview || !interviewForm.locationId"
                  :append-icon="locks.room ? 'mdi-lock' : 'mdi-lock-open-variant'"
                  label="Room *"
                  @click:append="toggleLock('room')"
                  required />
              </v-col>
              <v-col cols="12" v-if="!calendarMode">
                <v-autocomplete
                  v-model="interviewForm.panelMembers"
                  :disabled="isLoadingInterview"
                  :items="panelEmployees"
                  item-title="label"
                  item-value="id"
                  label="Interview panel *"
                  multiple
                  chips
                  :loading="isSearchingEmployees"
                  :rules="[panelMemberRule]"
                  @update:search="searchEmployees" />
                <p class="suggestion-title font-weight-bold" v-if="selectedEmployees().length > 0">
                  Panel rationale
                </p>
                <ul
                  class="suggestion-list ma-0 text-body-medium text-medium-emphasis"
                  v-if="selectedEmployees().length > 0">
                  <li v-for="person in selectedEmployees()" :key="person.id">
                    <span class="font-weight-bold">{{ person.label }}</span>
                    <span v-if="panelHint(person.id).length > 0">
                      - {{ panelHint(person.id).join(" · ") }}
                    </span>
                  </li>
                </ul>
                <p
                  class="text-body-small text-medium-emphasis local-times"
                  v-if="localTimes.length > 0">
                  {{ localTimes.join(" · ") }}
                </p>
              </v-col>
            </v-row>

            <div class="mt-5" v-if="calendarMode">
              <work-week-calendar
                v-if="availabilityCalendar"
                :time-zone-label="availabilityCalendar.timeZone"
                :week-start="availabilityCalendar.weekStart"
                :week-end="availabilityCalendar.weekEnd"
                :hours="availabilityCalendar.hours"
                :days="availabilityCalendar.days"
                :cells="calendarCells"
                :selected-key="selectedBlockKey"
                :loading="isLoadingCalendar"
                empty-text="This location has no bookable hour block for the interview."
                @pick="pickCalendarBlock"
                @step="stepCalendarWeek"
                @today="goToCurrentWeek" />
              <p
                class="text-body-small text-medium-emphasis"
                v-else-if="!isLoadingCalendar && !calendarError">
                This location has no bookable hour block for a
                {{ schedulingDurationMinutes }}-minute interview.
              </p>

              <div class="calendar-detail" v-if="selectedBlock">
                <p class="calendar-detail-title font-weight-bold">
                  {{ selectedBlockLabel }} · {{ selectedBlock.block.panelists.length }} available
                </p>
                <notice-message type="warning" v-if="selectedBlock.block.applicantBusy">
                  {{ schedulingApplicant?.firstName ?? "The applicant" }} already has another
                  interview then.
                </notice-message>
                <v-list density="compact" class="mb-2">
                  <v-list-item
                    v-for="person in selectedBlock.block.panelists"
                    :key="person.employeeId"
                    :active="interviewForm.panelMembers.includes(person.employeeId)"
                    color="secondary"
                    @click="toggleCalendarPanelist(person.employeeId)">
                    <v-list-item-title>
                      {{ calendarPersonName(person) }}
                      <span class="text-body-medium text-medium-emphasis" v-if="person.roleName">
                        · {{ person.roleName }}
                      </span>
                    </v-list-item-title>
                    <v-list-item-subtitle v-if="person.reasons.length > 0">
                      {{ person.reasons.join(" · ") }}
                    </v-list-item-subtitle>
                  </v-list-item>
                </v-list>
                <v-select
                  v-model="interviewForm.roomId"
                  :items="calendarRoomOptions"
                  item-title="name"
                  item-value="id"
                  :disabled="calendarRoomOptions.length === 0"
                  label="Room *"
                  no-data-text="Every room is taken at that time"
                  required />
                <p
                  class="text-body-small text-medium-emphasis"
                  v-if="selectedBlock.block.busyRoomIds.length > 0">
                  Rooms already booked at that time are not offered.
                </p>
              </div>
            </div>

            <div class="d-flex flex-column align-start ga-4 pt-5">
              <div class="d-flex flex-column align-start ga-3" v-if="!calendarMode">
                <p class="text-body-small text-medium-emphasis ma-0" v-if="lockNote">
                  {{ lockNote }}
                </p>
                <v-btn
                  variant="tonal"
                  color="primary"
                  prepend-icon="mdi-auto-fix"
                  :disabled="isLoadingInterview || !interviewForm.locationId"
                  :loading="isSuggesting"
                  @click="suggestPanelAndSlot">
                  Suggest panel &amp; slot
                </v-btn>

                <div class="d-flex flex-column ga-2" v-if="suggestion">
                  <notice-message type="warning" v-if="suggestion.bestEffort">
                    Nothing in the next {{ suggestion.days }} days fits every panellist's
                    availability - these are the closest, and each says who is being asked to flex.
                  </notice-message>
                  <notice-message type="info" v-for="note in suggestion.notes" :key="note">
                    {{ note }}
                  </notice-message>
                  <ul
                    class="suggestion-list suggestion-warnings ma-0 text-body-medium text-medium-emphasis"
                    v-if="suggestionWarnings.length > 0">
                    <li v-for="warning in suggestionWarnings" :key="warning">{{ warning }}</li>
                  </ul>
                </div>
              </div>

              <div class="d-flex align-center ga-2">
                <v-btn
                  color="primary"
                  :disabled="isLoadingInterview"
                  :loading="isSchedulingInterview"
                  type="submit">
                  {{ currentInterview ? "Save interview" : "Schedule interview" }}
                </v-btn>
                <v-btn @click="showInterviewDialog = false">Cancel</v-btn>
                <v-spacer />
                <interview-calendar-download
                  v-if="currentInterview"
                  :interview-id="currentInterview.id"
                  :disabled="isLoadingInterview || isSchedulingInterview" />
              </div>
            </div>
          </v-form>
        </v-card-text>
      </v-card>
    </v-dialog>

    <confirm-dialog
      v-model="showCancelDialog"
      title="Cancel this interview?"
      message="The interview is removed from every panel member's queue, together with their unpublished notes. The application stays at its current stage and can be rescheduled."
      confirm-label="Cancel interview"
      confirm-color="error"
      :loading="isCancelling"
      :error="cancelError"
      @confirm="cancelInterview" />

    <confirm-dialog
      v-model="showWarningsDialog"
      title="Book anyway?"
      message="Nothing is booked until you confirm."
      :items="pendingWarnings"
      confirm-label="Book anyway"
      :loading="isSchedulingInterview"
      :error="interviewError"
      @confirm="confirmBookingAnyway" />

    <rar-form-dialog
      v-model="showRarDialog"
      :rar="selectedRar"
      :options="rarOptions"
      @saved="onRarSaved"
      @deleted="onRarDeleted" />

    <confirm-dialog
      v-model="showDeleteApplicant"
      :title="
        pendingDeleteApplicant
          ? `Delete applicant ${pendingDeleteApplicant.firstName} ${pendingDeleteApplicant.lastName}?`
          : 'Delete applicant?'
      "
      message="This will permanently remove this applicant from the pipeline."
      confirm-label="Delete"
      confirm-color="error"
      :loading="isDeletingApplicant"
      :error="deleteApplicantError"
      @confirm="confirmDeleteApplicant" />
  </template>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  carryHomeActionContext,
  homeActionBackLink,
  homeActionBackLabel,
} from "@/lib/home/homeActionNavigation";
import ApplicantCard from "@/components/recruitment/ApplicantCard.vue";
import ApplicantNotes from "@/components/recruitment/ApplicantNotes.vue";
import { useCurrentUser, isPanelMember } from "@/composables/platform/useCurrentUser";
import { useDisplay } from "@/composables/common/useDisplay";
import type {
  Applicant,
  ApplicantProfile,
  ApplicantHistoryEvent,
  ApplicantInput,
  AvailabilityCalendar,
  CalendarBlock,
  CalendarPanelist,
  Interview,
  InterviewSuggestions,
  PanelHistory,
  EmployeeSummary,
  Rar,
  RarOptions,
  WorkflowOptions,
} from "@nlistly/shared";
import PageHeader from "@/components/common/PageHeader.vue";
import NoticeMessage from "@/components/common/NoticeMessage.vue";
import LoadingIndicator from "@/components/common/LoadingIndicator.vue";
import RarFormDialog from "@/components/recruitment/RarFormDialog.vue";
import RequisitionIdentifier from "@/components/recruitment/RequisitionIdentifier.vue";
import InterviewCalendarDownload from "@/components/recruitment/InterviewCalendarDownload.vue";
import ConfirmDialog from "@/components/common/ConfirmDialog.vue";
import WorkWeekCalendar from "@/components/recruitment/WorkWeekCalendar.vue";
import {
  canDragBetween,
  describeAuditDetails,
  DEFAULT_TIME_ZONE,
  FINAL_ASSESSMENT_STATE,
  instantAt,
  panelHistoryReasons,
  ROTATION_WINDOW_MONTHS,
  shiftIsoDate,
  startTimesForDay,
  wallClockIn,
  zonedParts,
} from "@nlistly/shared";
import { stageHex, initials } from "@/lib/recruitment/applicantDisplay";
import {
  calendarCellKey,
  calendarDayHeading,
  calendarDateLabel,
  type WorkWeekCell,
} from "@/lib/recruitment/weekCalendar";

type ApplicantForm = ApplicantInput;

const router = useRouter();
const route = useRoute();
const { mdAndUp: isDesktop } = useDisplay();
const applicants = ref<Applicant[]>([]);
const rars = ref<Rar[]>([]);
const workflowOptions = ref<WorkflowOptions>({ states: [] });
const rarOptions = ref<RarOptions>({ roles: [], locations: [], statuses: [] });
const isLoading = ref(true);
const isSaving = ref(false);
const pageError = ref("");
const dialogError = ref("");
const showDialog = ref(false);
const editingApplicant = ref<Applicant | null>(null);
const applicantProfiles = ref<ApplicantProfile[]>([]);
const selectedApplicantProfileId = ref<number | null>(null);
const applicantProfileChoices = computed(() =>
  applicantProfiles.value.map((applicant) => ({
    id: applicant.id,
    title: `${applicant.firstName} ${applicant.lastName} - #${applicant.id}`,
  }))
);
function chooseApplicant(id: number | null) {
  const applicant = applicantProfiles.value.find((item) => item.id === id);
  selectedApplicantProfileId.value = applicant?.id ?? null;
  form.value.firstName = applicant?.firstName ?? "";
  form.value.lastName = applicant?.lastName ?? "";
}
const form = ref<ApplicantForm>({
  firstName: "",
  lastName: "",
  currentOrganisation: "",
  currentRole: "",
  education: "",
  defenceClearance: "No/None Stated",
  clearanceHeld: null,
  itarEligible: false,
  defenceExperience: "None",
  suitability: "no",
});
const rarId = Number(route.params.rarId);
const deepApplicantId = route.query.applicantId ? Number(route.query.applicantId) : null;
const board = ref<HTMLElement | null>(null);
const boardWrap = ref<HTMLElement | null>(null);
const canScrollLeft = ref(false);
const canScrollRight = ref(false);
const autoScrollDir = ref<-1 | 0 | 1>(0);
let scrollFrame: number | null = null;
const EDGE_MARGIN = 70;

function updateScrollEdges() {
  const el = board.value;
  if (!el) return;
  canScrollLeft.value = el.scrollLeft > 2;
  canScrollRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
}

function scrollByColumn(direction: -1 | 1) {
  const el = board.value;
  if (!el) return;
  const step = Math.min(el.clientWidth * 0.9, 300);
  el.scrollBy({ left: direction * step, behavior: "smooth" });
}

function tickScroll() {
  const el = board.value;
  if (!el || autoScrollDir.value === 0) return;
  el.scrollLeft += autoScrollDir.value * 12;
  scrollFrame = requestAnimationFrame(tickScroll);
}

function startAutoScroll() {
  if (scrollFrame === null) {
    scrollFrame = requestAnimationFrame(tickScroll);
  }
}

function stopAutoScroll() {
  if (scrollFrame !== null) {
    cancelAnimationFrame(scrollFrame);
    scrollFrame = null;
  }
}

function handleBoardDragOver(event: DragEvent) {
  if (!draggedApplicant.value) return;
  const wrap = boardWrap.value;
  if (!wrap) return;
  const rect = wrap.getBoundingClientRect();
  const overLeft = event.clientX - rect.left < EDGE_MARGIN;
  const overRight = rect.right - event.clientX < EDGE_MARGIN;
  autoScrollDir.value = overLeft ? -1 : overRight ? 1 : 0;
  if (autoScrollDir.value !== 0) startAutoScroll();
}

function handleBoardDragLeave() {
  autoScrollDir.value = 0;
  stopAutoScroll();
}
const selectedRar = ref<Rar | null>(null);
const draggedApplicant = ref<Applicant | null>(null);
const dropTargetStateId = ref<number | null>(null);
const showInterviewDialog = ref(false);
const schedulingApplicant = ref<Applicant | null>(null);
const schedulingInterviewType = ref<"technical" | "soft-skills" | null>(null);
const interviewForm = ref({
  date: "",
  time: "",
  locationId: null as number | null,
  roomId: null as number | null,
  panelMembers: [] as number[],
});
const panelEmployees = ref<Array<EmployeeSummary & { label: string }>>([]);
let employeeSearchSeq = 0;
const isSearchingEmployees = ref(false);
const isSchedulingInterview = ref(false);
const isLoadingInterview = ref(false);
const isSuggesting = ref(false);
const interviewError = ref("");
const panelDetails = ref<Record<number, { timeZone: string | null; reasons: string[] }>>({});
const locks = ref({ time: false, room: false });
const showCancelDialog = ref(false);
const isCancelling = ref(false);
const cancelError = ref("");
const showWarningsDialog = ref(false);
const pendingWarnings = ref<string[]>([]);
const acknowledgeWarnings = ref(false);
const suggestion = ref<InterviewSuggestions | null>(null);
const scheduledInterviews = ref<Interview[]>([]);

const calendarMode = ref(false);
const availabilityCalendar = ref<AvailabilityCalendar | null>(null);
const calendarWeek = ref<string | null>(null);
const selectedBlockKey = ref<string | null>(null);
const isLoadingCalendar = ref(false);
const calendarError = ref("");
// Prevent stale location/week responses from replacing the current sheet.
let calendarRequestSeq = 0;
const itarEligibilityOptions = [
  { title: "Eligible", value: true },
  { title: "Not eligible", value: false },
];
const defenceClearanceOptions = ["No/None Stated", "Previously Held", "Yes"];
const clearanceLevelOptions = ["Baseline", "NV1", "NV2", "PV"];
const defenceExperienceOptions = ["None", "Some", "Experienced"];
const suitabilityOptions = ["no", "low", "medium", "high"];
const requiresClearanceLevel = computed(
  () => form.value.defenceClearance === "Previously Held" || form.value.defenceClearance === "Yes"
);

function applicantsByState(workflowStateId: number) {
  return applicants.value.filter((applicant) => applicant.workflowStateId === workflowStateId);
}

const activeStates = computed(() =>
  workflowOptions.value.states.filter((state) => state.section === "active")
);
const entryState = computed(() =>
  workflowOptions.value.states.find((state) => state.section === "entry")
);
const rejectedStates = computed(() =>
  workflowOptions.value.states.filter((state) => state.section === "rejected")
);

function interviewType(stateName: string): "technical" | "soft-skills" | undefined {
  if (stateName === "Technical interview") return "technical";
  if (stateName === "Soft-skills interview") return "soft-skills";
  return undefined;
}

const interviewTypes = ref<Array<{ id: number; name: string; durationMinutes: number }>>([]);
const schedulingDurationMinutes = computed(
  () =>
    interviewTypes.value.find((t) => t.name === schedulingInterviewType.value)?.durationMinutes ??
    60
);

const schedulingLocation = computed(
  () => rarOptions.value.locations.find((l) => l.id === interviewForm.value.locationId) ?? null
);

const schedulingRooms = computed(() => schedulingLocation.value?.rooms ?? []);

watch(
  () => interviewForm.value.locationId,
  () => {
    if (!schedulingRooms.value.some((room) => room.id === interviewForm.value.roomId)) {
      interviewForm.value.roomId = null;
    }
    // Hours, time zone and room availability are location-specific.
    if (calendarMode.value) void loadAvailabilityCalendar();
  }
);

const startTimeOptions = computed(() => {
  const location = schedulingLocation.value;
  const date = interviewForm.value.date;
  if (!location || !date) return [];
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return [];
  return startTimesForDay(year, month, day, schedulingDurationMinutes.value, {
    timeZone: location.timeZone,
    opensAt: location.opensAt,
    closesAt: location.closesAt,
  }).map((instant) => {
    const parts = zonedParts(instant, location.timeZone);
    return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
  });
});

const interviewTypeLabel = computed(() =>
  schedulingInterviewType.value === "technical" ? "technical" : "soft-skills"
);
const currentInterview = computed(() =>
  schedulingApplicant.value && schedulingInterviewType.value
    ? interviewFor(schedulingApplicant.value.id, schedulingInterviewType.value)
    : undefined
);

function openCancelDialog() {
  if (!drawerInterview.value) return;
  cancelError.value = "";
  showCancelDialog.value = true;
}

async function cancelInterview() {
  const applicant = drawerApplicant.value;
  const type = drawerInterviewType.value;
  if (!applicant || !type) return;
  isCancelling.value = true;
  cancelError.value = "";
  try {
    const response = await fetch(`/api/applicants/${applicant.id}/interviews/${type}`, {
      method: "DELETE",
    });
    if (!response.ok) {
      cancelError.value = (await response.json()).error ?? "Unable to cancel the interview.";
      return;
    }
    showCancelDialog.value = false;
    await loadPage();
    if (drawerApplicant.value) await loadHistory();
    drawerApplicant.value =
      applicants.value.find((entry) => entry.id === applicant.id) ?? drawerApplicant.value;
  } catch (error) {
    cancelError.value = error instanceof Error ? error.message : "Unable to cancel the interview.";
  } finally {
    isCancelling.value = false;
  }
}

/** Interpret the form's wall-clock time in the location's zone, never the browser's. */
function scheduledAtIso(): string {
  const location = schedulingLocation.value;
  const [year, month, day] = interviewForm.value.date.split("-").map(Number);
  const [hour, minute] = interviewForm.value.time.split(":").map(Number);
  if (
    !location ||
    year == null ||
    month == null ||
    day == null ||
    hour == null ||
    minute == null ||
    Number.isNaN(hour) ||
    Number.isNaN(minute)
  ) {
    return new Date(`${interviewForm.value.date}T${interviewForm.value.time}`).toISOString();
  }
  return instantAt(year, month, day, hour, minute, location.timeZone).toISOString();
}

async function confirmBookingAnyway() {
  acknowledgeWarnings.value = true;
  showWarningsDialog.value = false;
  await scheduleInterview();
}

// Warning acknowledgement applies only to the exact booking that was confirmed.
watch(
  interviewForm,
  () => {
    acknowledgeWarnings.value = false;
  },
  { deep: true }
);

const rebookSummary = computed(() => {
  const current = currentInterview.value;
  if (!current) return "";
  const when = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(current.scheduledAt));
  const room = current.roomName ? ` · ${current.roomName}` : "";
  return `${when}${room}`;
});

const durationChanged = computed(
  () =>
    currentInterview.value !== undefined &&
    currentInterview.value.durationMinutes !== schedulingDurationMinutes.value
);

const panelChanges = computed(() => {
  const current = currentInterview.value;
  if (!current) return [];
  const oldIds = current.panelMembers.map((member) => member.id);
  const newIds = interviewForm.value.panelMembers;
  const labelFor = (employeeId: number) =>
    panelEmployees.value.find((person) => person.id === employeeId)?.label ??
    `employee #${employeeId}`;
  const changes: string[] = [];
  const added = newIds.filter((employeeId) => !oldIds.includes(employeeId));
  const removed = oldIds.filter((employeeId) => !newIds.includes(employeeId));
  if (added.length > 0) changes.push(`Added: ${added.map(labelFor).join(", ")}`);
  if (removed.length > 0) changes.push(`Removed: ${removed.map(labelFor).join(", ")}`);
  return changes;
});

/** Textual lock state supplements the icon. */
const lockNote = computed(() => {
  const locked = [
    locks.value.time ? "the date and time" : null,
    locks.value.room ? "the room" : null,
  ].filter((entry): entry is string => entry !== null);
  if (locked.length === 0) return "";
  return `Locked: Suggest will keep ${locked.join(" and ")} and search the rest around it.`;
});

function toggleLock(field: "time" | "room") {
  locks.value[field] = !locks.value[field];
}

function panelHint(employeeId: number): string[] {
  return panelDetails.value[employeeId]?.reasons ?? [];
}

const localTimes = computed(() => {
  const location = schedulingLocation.value;
  if (!location || !interviewForm.value.date || !interviewForm.value.time) return [];
  const instant = scheduledAtIso();
  const local = wallClockIn(instant, location.timeZone).time;
  return selectedEmployees()
    .map((person) => {
      const zone = panelDetails.value[person.id]?.timeZone ?? null;
      if (!zone || zone === location.timeZone) return null;
      const theirs = wallClockIn(instant, zone).time;
      return theirs === local ? null : `${theirs} for ${person.label}`;
    })
    .filter((entry): entry is string => entry !== null);
});

function blockKey(date: string, hour: string): string {
  return `${date}#${hour}`;
}

function calendarBlock(date: string, hour: string): CalendarBlock | undefined {
  return availabilityCalendar.value?.days
    .find((day) => day.date === date)
    ?.blocks.find((block) => block.hour === hour);
}

const selectedBlock = computed<{ date: string; block: CalendarBlock } | null>(() => {
  const key = selectedBlockKey.value;
  if (!key) return null;
  const [date, hour] = key.split("#");
  if (!date || !hour) return null;
  const block = calendarBlock(date, hour);
  return block ? { date, block } : null;
});

const selectedBlockLabel = computed(() => {
  const picked = selectedBlock.value;
  if (!picked) return "";
  return `${calendarDateLabel(picked.date)} · ${picked.block.hour}`;
});

function calendarPersonName(person: CalendarPanelist): string {
  const name = `${person.firstName ?? ""} ${person.lastName ?? ""}`.trim();
  return name.length > 0 ? name : (person.namecode ?? `employee #${person.employeeId}`);
}

function toggleCalendarPanelist(employeeId: number) {
  const chosen = interviewForm.value.panelMembers;
  interviewForm.value.panelMembers = chosen.includes(employeeId)
    ? chosen.filter((id) => id !== employeeId)
    : [...chosen, employeeId];
}

const calendarCells = computed<Record<string, WorkWeekCell>>(() => {
  const calendar = availabilityCalendar.value;
  const cells: Record<string, WorkWeekCell> = {};
  if (!calendar) return cells;
  for (const day of calendar.days) {
    for (const block of day.blocks) {
      const key = calendarCellKey(day.date, block.hour);
      const when = `${calendarDayHeading(day.date)} ${block.hour}`;
      cells[key] = {
        state: block.count === 0 ? "none" : block.count === 1 ? "single" : "plenty",
        count: block.count,
        title:
          block.count === 0
            ? `${when}: nobody available`
            : `${when}: ${block.panelists.map((person) => calendarPersonName(person)).join(", ")}`,
      };
    }
  }
  return cells;
});

function pickCalendarBlock(key: string) {
  const [date, hour] = key.split("#");
  if (date && hour) selectCalendarBlock(date, hour);
}

const calendarRoomOptions = computed(() => {
  const calendar = availabilityCalendar.value;
  if (!calendar) return [];
  const busy = selectedBlock.value?.block.busyRoomIds ?? [];
  return calendar.rooms.filter((room) => !busy.includes(room.id));
});

async function loadAvailabilityCalendar() {
  const applicant = schedulingApplicant.value;
  const type = schedulingInterviewType.value;
  const locationId = interviewForm.value.locationId;
  const previous = selectedBlockKey.value;
  const seq = ++calendarRequestSeq;
  availabilityCalendar.value = null;
  selectedBlockKey.value = null;
  if (!applicant || !type) return;
  if (!locationId) {
    calendarError.value = "Choose a location first - the week is drawn in its hours and clock.";
    return;
  }
  isLoadingCalendar.value = true;
  calendarError.value = "";
  try {
    const params = new URLSearchParams({ locationId: String(locationId) });
    if (calendarWeek.value) params.set("weekOf", calendarWeek.value);
    const response = await fetch(
      `/api/applicants/${applicant.id}/interviews/${type}/availability-calendar?${params.toString()}`
    );
    if (!response.ok) {
      throw new Error((await response.json()).error ?? "Unable to load availability.");
    }
    const result: AvailabilityCalendar | null = await response.json();
    if (seq !== calendarRequestSeq) return;
    if (!result) throw new Error("Unable to load availability.");
    availabilityCalendar.value = result;
    calendarWeek.value = result.weekStart;
    if (previous) {
      const [date, hour] = previous.split("#");
      const block = date && hour ? calendarBlock(date, hour) : undefined;
      if (block && date) applyCalendarBlock(date, block);
    }
  } catch (error) {
    if (seq !== calendarRequestSeq) return;
    calendarError.value = error instanceof Error ? error.message : "Unable to load availability.";
  } finally {
    if (seq === calendarRequestSeq) isLoadingCalendar.value = false;
  }
}

function selectCalendarBlock(date: string, hour: string) {
  const block = calendarBlock(date, hour);
  if (!block || block.count === 0) return;
  applyCalendarBlock(date, block);
}

function applyCalendarBlock(date: string, block: CalendarBlock) {
  selectedBlockKey.value = blockKey(date, block.hour);
  const location = schedulingLocation.value;
  const { date: wallDate, time } = wallClockIn(
    block.start,
    location?.timeZone ?? DEFAULT_TIME_ZONE
  );
  interviewForm.value.date = wallDate;
  interviewForm.value.time = time;
  // Retain only panellists available in the newly selected block.
  const available = block.panelists.map((person) => person.employeeId);
  interviewForm.value.panelMembers = interviewForm.value.panelMembers.filter((employeeId) =>
    available.includes(employeeId)
  );
  if (interviewForm.value.roomId && block.busyRoomIds.includes(interviewForm.value.roomId)) {
    interviewForm.value.roomId = null;
  }
  if (!interviewForm.value.roomId) {
    const free = availabilityCalendar.value?.rooms.find(
      (room) => !block.busyRoomIds.includes(room.id)
    );
    interviewForm.value.roomId = free?.id ?? null;
  }
}

function stepCalendarWeek(weeks: number) {
  const base = availabilityCalendar.value?.weekStart ?? calendarWeek.value;
  if (!base) return;
  calendarWeek.value = shiftIsoDate(base, weeks * 7);
  void loadAvailabilityCalendar();
}

function goToCurrentWeek() {
  calendarWeek.value = null;
  void loadAvailabilityCalendar();
}

function setCalendarMode(on: boolean) {
  calendarMode.value = on;
  calendarError.value = "";
  if (on) void loadAvailabilityCalendar();
}

function panelMemberRule(value: number[]) {
  return (value.length >= 1 && value.length <= 9) || "Select between 1 and 9 panel members.";
}

function interviewFor(applicantId: number, type: "technical" | "soft-skills") {
  return scheduledInterviews.value.find(
    (interview) => interview.rarApplicantId === applicantId && interview.interviewType === type
  );
}

function goToInterview(interview: Interview) {
  router.push(carryHomeActionContext(`/interviews/${interview.id}`, route));
}

const interviewLockReason = computed(() => {
  if (drawerInterview.value?.reviewDecided)
    return "This interview cannot be rescheduled or cancelled because a review decision has been recorded.";
  if (drawerInterview.value?.reviewOpened)
    return "This interview cannot be rescheduled or cancelled because review has been opened.";
  if (drawerInterview.value?.panelMembers.some((member) => member.published))
    return "This interview cannot be rescheduled or cancelled because a panel member has published their notes.";
  return "";
});
const drawerInterviewLocked = computed(() => interviewLockReason.value !== "");

const deleteBlockedReason = computed(() => {
  const applicant = drawerApplicant.value;
  if (!applicant) return "";
  const state = workflowOptions.value.states.find(
    (option) => option.id === applicant.workflowStateId
  );
  // Preserve pipeline history once the applicant leaves the entry band.
  if (!state || state.section !== "entry") {
    return "An applicant can only be deleted while they are in the New state.";
  }
  const count = scheduledInterviews.value.filter(
    (interview) => interview.rarApplicantId === applicant.id
  ).length;
  if (count > 0) {
    return `This applicant has ${count} interview${count === 1 ? "" : "s"} and cannot be deleted.`;
  }
  return "";
});

const scheduleBlockedReason = computed(() => {
  if (!can("manage:interviews")) return "Only recruiters and above can schedule interviews";
  if (drawerInterviewLocked.value) {
    return interviewLockReason.value;
  }
  return "";
});

const canOpenFinalAssessments = computed(
  () => drawerStageName.value === FINAL_ASSESSMENT_STATE && can("manage:applicants")
);

function goToFinalAssessments() {
  const rarId = selectedRar.value?.id ?? route.params.rarId;
  if (!rarId) return;
  router.push(
    carryHomeActionContext(
      `/hiring-decisions/${rarId}${drawerApplicant.value ? `?applicantId=${drawerApplicant.value.id}` : ""}`,
      route
    )
  );
}

function goToReview(applicant: Applicant) {
  const type = drawerInterviewType.value;
  if (!type) return;
  router.push(carryHomeActionContext(`/interview-review/${type}/${applicant.id}`, route));
}

function interviewScheduledAt(interview: Interview) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(interview.scheduledAt)
  );
}

function locationDateAndTime(value: string, locationId: number | null) {
  const location = rarOptions.value.locations.find((option) => option.id === locationId) ?? null;
  return wallClockIn(value, location?.timeZone ?? DEFAULT_TIME_ZONE);
}

async function openInterviewDialog(applicant: Applicant, type: "technical" | "soft-skills") {
  schedulingApplicant.value = applicant;
  schedulingInterviewType.value = type;

  interviewForm.value = {
    date: "",
    time: "",
    locationId: selectedRar.value?.locationId ?? null,
    roomId: null,
    panelMembers: [],
  };
  panelEmployees.value = [];
  interviewError.value = "";
  suggestion.value = null;
  panelDetails.value = {};
  acknowledgeWarnings.value = false;
  locks.value = { time: false, room: false };
  showInterviewDialog.value = true;
  calendarWeek.value = null;
  if (calendarMode.value) void loadAvailabilityCalendar();
  const interview = interviewFor(applicant.id, type);
  if (!interview) return;
  isLoadingInterview.value = true;
  try {
    const response = await fetch(`/api/applicants/${applicant.id}/interviews/${type}`);
    if (!response.ok) throw new Error((await response.json()).error ?? "Unable to load interview.");
    const loadedInterview: Interview = await response.json();
    const { date, time } = locationDateAndTime(
      loadedInterview.scheduledAt,
      loadedInterview.locationId
    );
    interviewForm.value = {
      date,
      time,
      locationId: loadedInterview.locationId,
      roomId: loadedInterview.roomId,
      panelMembers: loadedInterview.panelMembers.map((member) => member.id),
    };
    panelEmployees.value = loadedInterview.panelMembers.map((member) => ({
      ...member,
      label: `${member.firstName} ${member.lastName}${member.namecode ? ` (${member.namecode})` : ""}`,
    }));
  } catch (error) {
    interviewError.value = error instanceof Error ? error.message : "Unable to load interview.";
  } finally {
    isLoadingInterview.value = false;
  }
}

/** Suggestions fill the form only; Save/Schedule performs the booking. */
async function suggestPanelAndSlot() {
  const applicant = schedulingApplicant.value;
  const type = schedulingInterviewType.value;
  const locationId = interviewForm.value.locationId;
  if (!applicant || !type) return;
  if (!locationId) {
    interviewError.value = "Choose a location first - the search uses its hours, zone and rooms.";
    return;
  }

  if (locks.value.time && (!interviewForm.value.date || !interviewForm.value.time)) {
    interviewError.value = "Set a date and time before locking them.";
    return;
  }
  if (locks.value.room && !interviewForm.value.roomId) {
    interviewError.value = "Choose a room before locking it.";
    return;
  }
  isSuggesting.value = true;
  interviewError.value = "";
  suggestion.value = null;
  try {
    const params = new URLSearchParams({ locationId: String(locationId) });

    if (locks.value.time) params.set("pinnedStart", scheduledAtIso());
    if (locks.value.room) params.set("pinnedRoomId", String(interviewForm.value.roomId));
    const response = await fetch(
      `/api/applicants/${applicant.id}/interviews/${type}/suggestions?${params.toString()}`
    );
    if (!response.ok) {
      throw new Error((await response.json()).error ?? "Unable to suggest a panel.");
    }
    const result: InterviewSuggestions = await response.json();
    suggestion.value = result;
    interviewForm.value.panelMembers = result.panel.map((person) => person.employeeId);

    panelDetails.value = Object.fromEntries(
      result.panel.map((person) => [
        person.employeeId,
        { timeZone: person.timeZone, reasons: person.reasons },
      ])
    );
    panelEmployees.value = result.panel.map((person) => ({
      id: person.employeeId,
      firstName: person.firstName ?? "",
      lastName: person.lastName ?? "",
      namecode: person.namecode,
      label: `${person.firstName ?? ""} ${person.lastName ?? ""}${
        person.namecode ? ` (${person.namecode})` : ""
      }`.trim(),
    }));
    // Preserve pinned fields; the search was constrained around their values.
    const slot = result.slots[0];
    if (slot && !locks.value.time) {
      const { date, time } = locationDateAndTime(slot.scheduledAt, result.locationId);
      interviewForm.value.date = date;
      interviewForm.value.time = time;
    }
    if (slot && !locks.value.room) {
      interviewForm.value.roomId = slot.roomId;
    }
  } catch (error) {
    interviewError.value = error instanceof Error ? error.message : "Unable to suggest a panel.";
  } finally {
    isSuggesting.value = false;
  }
}

const suggestionWarnings = computed(() => suggestion.value?.slots[0]?.warnings ?? []);

function selectedEmployees() {
  return panelEmployees.value.filter((person) =>
    interviewForm.value.panelMembers.includes(person.id)
  );
}

async function searchEmployees(query: string) {
  if (query.trim().length < 2) {
    panelEmployees.value = selectedEmployees();
    return;
  }
  isSearchingEmployees.value = true;
  const seq = ++employeeSearchSeq;
  try {
    const response = await fetch(`/api/employee-search?query=${encodeURIComponent(query.trim())}`);
    if (!response.ok) throw new Error("Unable to search employees.");
    const results = (await response.json()).map((person: EmployeeSummary) => ({
      ...person,
      label: `${person.firstName} ${person.lastName}${person.namecode ? ` (${person.namecode})` : ""}`,
    }));
    if (seq !== employeeSearchSeq) return;
    const retainedSelected = selectedEmployees().filter(
      (person) => !results.some((result: EmployeeSummary) => result.id === person.id)
    );
    panelEmployees.value = [...retainedSelected, ...results];

    const location = schedulingLocation.value;
    for (const result of results) {
      panelDetails.value[result.id] = {
        timeZone: result.timeZone,
        reasons: panelHistoryReasons(result as PanelHistory, {
          windowMonths: ROTATION_WINDOW_MONTHS,
          timeZone: location?.timeZone ?? DEFAULT_TIME_ZONE,
        }),
      };
    }
  } catch (error) {
    if (seq !== employeeSearchSeq) return;
    interviewError.value = error instanceof Error ? error.message : "Unable to search employees.";
  } finally {
    if (seq === employeeSearchSeq) {
      isSearchingEmployees.value = false;
    }
  }
}

async function scheduleInterview() {
  interviewError.value = "";
  if (
    !schedulingApplicant.value ||
    !schedulingInterviewType.value ||
    !interviewForm.value.date ||
    !interviewForm.value.time ||
    !interviewForm.value.locationId ||
    !interviewForm.value.roomId ||
    panelMemberRule(interviewForm.value.panelMembers) !== true
  ) {
    interviewError.value =
      "Complete all interview details and select between 1 and 9 panel members.";
    return;
  }
  isSchedulingInterview.value = true;
  try {
    const response = await fetch(
      `/api/applicants/${schedulingApplicant.value.id}/interviews/${schedulingInterviewType.value}`,
      {
        method: currentInterview.value ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scheduledAt: scheduledAtIso(),
          locationId: interviewForm.value.locationId,
          roomId: interviewForm.value.roomId,
          panelMemberIds: interviewForm.value.panelMembers,
          // Send only after explicit confirmation of these booking warnings.
          ...(acknowledgeWarnings.value ? { acknowledgeWarnings: true } : {}),
        }),
      }
    );
    if (response.status === 409) {
      const body = await response.json();
      if (Array.isArray(body.warnings) && body.warnings.length > 0) {
        pendingWarnings.value = body.warnings;
        showWarningsDialog.value = true;
        return;
      }
      throw new Error(body.error ?? "Unable to schedule interview.");
    }
    if (!response.ok)
      throw new Error((await response.json()).error ?? "Unable to schedule interview.");
    const savedInterview: Interview = await response.json();
    scheduledInterviews.value = [
      ...scheduledInterviews.value.filter((interview) => interview.id !== savedInterview.id),
      savedInterview,
    ];
    showInterviewDialog.value = false;
    acknowledgeWarnings.value = false;
    if (drawerApplicant.value?.id === schedulingApplicant.value.id) {
      drawerApplicant.value =
        applicants.value.find((a) => a.id === schedulingApplicant.value!.id) ??
        drawerApplicant.value;
    }
  } catch (error) {
    interviewError.value = error instanceof Error ? error.message : "Unable to schedule interview.";
  } finally {
    isSchedulingInterview.value = false;
  }
}

async function openCreateDialog() {
  if (!can("manage:applicants")) return;
  editingApplicant.value = null;
  selectedApplicantProfileId.value = null;
  applicantProfiles.value = [];
  form.value = {
    firstName: "",
    lastName: "",
    currentOrganisation: "",
    currentRole: "",
    education: "",
    defenceClearance: "No/None Stated",
    clearanceHeld: null,
    itarEligible: false,
    defenceExperience: "None",
    suitability: "no",
  };
  dialogError.value = "";
  showDialog.value = true;
  try {
    const response = await fetch("/api/applicant-profiles");
    if (!response.ok)
      throw new Error("Unable to load existing applicants. You can still create a new identity.");
    applicantProfiles.value = await response.json();
  } catch (error) {
    dialogError.value =
      error instanceof Error ? error.message : "Unable to load existing applicants.";
  }
}

function openEditDialog(applicant: Applicant) {
  selectedApplicantProfileId.value = null;
  editingApplicant.value = applicant;
  form.value = {
    firstName: applicant.firstName ?? "",
    lastName: applicant.lastName ?? "",
    currentOrganisation: applicant.currentOrganisation ?? "",
    currentRole: applicant.currentRole ?? "",
    education: applicant.education ?? "",
    defenceClearance: applicant.defenceClearance ?? "No/None Stated",
    clearanceHeld: applicant.clearanceHeld ?? null,
    itarEligible: applicant.itarEligible ?? false,
    defenceExperience: applicant.defenceExperience ?? "None",
    suitability: applicant.suitability ?? "no",
  };
  dialogError.value = "";
  showDialog.value = true;
}

async function loadPage() {
  const [
    applicantsResponse,
    rarsResponse,
    optionsResponse,
    rarOptionsResponse,
    interviewsResponse,
    interviewTypesResponse,
  ] = await Promise.all([
    fetch(`/api/rars/${rarId}/applicants`),
    fetch("/api/rars"),
    fetch("/api/workflow-options"),
    fetch("/api/rar-options"),
    fetch(`/api/rars/${rarId}/interviews`),
    fetch("/api/interview-types"),
  ]);
  if (
    !applicantsResponse.ok ||
    !rarsResponse.ok ||
    !optionsResponse.ok ||
    !rarOptionsResponse.ok ||
    !interviewsResponse.ok ||
    !interviewTypesResponse.ok
  )
    throw new Error("Unable to load applicant data.");
  applicants.value = await applicantsResponse.json();
  rars.value = await rarsResponse.json();
  selectedRar.value = rars.value.find((rar) => rar.id === rarId) ?? null;
  if (!selectedRar.value) throw new Error("The requested RAR could not be found.");
  workflowOptions.value = await optionsResponse.json();
  rarOptions.value = await rarOptionsResponse.json();
  scheduledInterviews.value = await interviewsResponse.json();
  interviewTypes.value = await interviewTypesResponse.json();
  if (drawerApplicant.value) {
    drawerApplicant.value =
      applicants.value.find((a) => a.id === drawerApplicant.value!.id) ?? drawerApplicant.value;
  }
}

const showRarDialog = ref(false);

function openRarEditDialog() {
  showRarDialog.value = true;
}

async function onRarSaved() {
  try {
    await loadPage();
  } catch {
    // The RAR is already saved; retain any refreshed data despite a partial reload failure.
  }
}

async function onRarDeleted() {
  await router.replace("/recruitment");
}

async function saveApplicant() {
  dialogError.value = "";
  if (
    !form.value.firstName ||
    !form.value.lastName ||
    !form.value.currentOrganisation ||
    !form.value.currentRole ||
    !form.value.education ||
    (requiresClearanceLevel.value && !form.value.clearanceHeld)
  ) {
    dialogError.value = "All applicant details are required.";
    return;
  }
  isSaving.value = true;
  try {
    const isNew = editingApplicant.value === null;
    const applicantId = editingApplicant.value?.id;
    if (!isNew && applicantId === undefined) throw new Error("No applicant selected.");
    const response = await fetch(
      isNew ? `/api/rars/${rarId}/applicants` : `/api/applicants/${applicantId}`,
      {
        method: isNew ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form.value,
          ...(isNew && selectedApplicantProfileId.value !== null
            ? { applicantProfileId: selectedApplicantProfileId.value }
            : {}),
        }),
      }
    );
    if (!response.ok) throw new Error((await response.json()).error ?? "Unable to save applicant.");
    await loadPage();
    if (drawerApplicant.value?.id === applicantId) {
      await loadHistory();
    }
    showDialog.value = false;
  } catch (error) {
    dialogError.value = error instanceof Error ? error.message : "Unable to save applicant.";
  } finally {
    isSaving.value = false;
  }
}

const showDeleteApplicant = ref(false);
const pendingDeleteApplicant = ref<Applicant | null>(null);
const isDeletingApplicant = ref(false);
const deleteApplicantError = ref("");

function openDeleteApplicant(applicant: Applicant) {
  pendingDeleteApplicant.value = applicant;
  deleteApplicantError.value = "";
  isDeletingApplicant.value = false;
  showDeleteApplicant.value = true;
}

async function confirmDeleteApplicant() {
  const applicant = pendingDeleteApplicant.value;
  if (!applicant || isDeletingApplicant.value) return;
  isDeletingApplicant.value = true;
  deleteApplicantError.value = "";
  try {
    const response = await fetch(`/api/applicants/${applicant.id}`, { method: "DELETE" });
    if (!response.ok)
      throw new Error((await response.json()).error ?? "Unable to delete applicant.");
    if (drawerApplicant.value?.id === applicant.id) {
      drawerApplicant.value = null;
      drawerOpen.value = false;
    }
    await loadPage();
    showDeleteApplicant.value = false;
  } catch (error) {
    deleteApplicantError.value =
      error instanceof Error ? error.message : "Unable to delete applicant.";
  } finally {
    isDeletingApplicant.value = false;
  }
}

function deleteFromDrawer() {
  const applicant = drawerApplicant.value;
  if (!applicant) return;
  openDeleteApplicant(applicant);
}

function clearClearanceHeld() {
  if (!requiresClearanceLevel.value) form.value.clearanceHeld = null;
}

function startDragging(applicant: Applicant) {
  draggedApplicant.value = applicant;
  if (autoScrollDir.value !== 0) startAutoScroll();
}

function endDragging() {
  draggedApplicant.value = null;
  dropTargetStateId.value = null;
  autoScrollDir.value = 0;
  stopAutoScroll();
}

const workflowMovePending = ref(false);
const workflowMoveFailure = ref<{ applicantId: number; message: string } | null>(null);
function moveStates(applicant: Applicant | null) {
  return workflowOptions.value.states.filter(
    (state) => can("manage:applicants") && canDragBetween(applicant?.workflowStateName, state.name)
  );
}

const drawerMoveStates = computed(() => moveStates(drawerApplicant.value));
const allowedDropStateIds = computed(
  () =>
    new Set(
      (workflowMovePending.value ? [] : moveStates(draggedApplicant.value)).map((state) => state.id)
    )
);

/** The wrapper prevents dragover navigation; highlight only permitted targets. */
function hoverDropZone(state: { id: number }) {
  dropTargetStateId.value = allowedDropStateIds.value.has(state.id) ? state.id : null;
}

async function dropApplicant(workflowStateId: number) {
  const applicant = draggedApplicant.value;
  draggedApplicant.value = null;
  dropTargetStateId.value = null;
  await moveApplicant(applicant, workflowStateId);
}

async function moveApplicant(applicant: Applicant | null, workflowStateId: number | null) {
  if (workflowMovePending.value || !can("manage:applicants")) return;
  if (!applicant || workflowStateId === null || applicant.workflowStateId === workflowStateId)
    return;
  const target = workflowOptions.value.states.find((option) => option.id === workflowStateId);
  if (!canDragBetween(applicant.workflowStateName, target?.name)) return;
  workflowMovePending.value = true;
  workflowMoveFailure.value = null;
  pageError.value = "";
  try {
    const response = await fetch(`/api/applicants/${applicant.id}/workflow-state`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workflowStateId }),
    });
    if (!response.ok)
      throw new Error((await response.json()).error ?? "Unable to update workflow state.");
    await loadPage();
    if (drawerApplicant.value?.id === applicant.id) {
      await loadHistory();
    }
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : "Unable to update workflow state.";
    workflowMoveFailure.value = { applicantId: applicant.id, message: pageError.value };
  } finally {
    workflowMovePending.value = false;
  }
}

const stageColorMap: Record<string, string> = {
  New: "blue",
  Screened: "indigo",
  "Technical interview": "deep-purple",
  "Soft-skills interview": "purple",
  "Final assessment": "cyan",
  Offer: "teal",
  Hired: "success",

  "Rejected - Screened": "error",
  "Rejected - Technical interview": "error",
  "Rejected - Soft-skills interview": "error",
  "Rejected - Final assessment": "error",
  "Rejected - Offer": "error",
};
function stageColor(name: string | null | undefined) {
  if (!name) return "medium-emphasis";
  return stageColorMap[name] ?? "medium-emphasis";
}

const suitabilityColorMap: Record<string, string> = {
  no: "error",
  low: "warning",
  medium: "info",
  high: "success",
};
const suitabilityHexMap: Record<string, string> = {
  no: "#e53935",
  low: "#ef6c00",
  medium: "#1976d2",
  high: "#43a047",
};
function suitabilityColor(value: string) {
  return suitabilityColorMap[value.toLowerCase()] ?? "medium-emphasis";
}
function suitabilityHex(value: string) {
  return suitabilityHexMap[value.toLowerCase()] ?? "#94a3b8";
}

function cardChips(stateName: string, applicant: Applicant) {
  const chips: Array<{ label: string; color: string; icon?: string }> = [];
  if (stateName !== "New" && applicant.suitability) {
    chips.push({
      label: `Suitability: ${applicant.suitability}`,
      color: suitabilityColor(applicant.suitability),
    });
  }
  if (applicant.itarEligible === false) {
    chips.push({ label: "Not ITAR", color: "medium-emphasis", icon: "mdi-shield-off-outline" });
  }
  const type = interviewType(stateName);
  if (type) {
    const interview = interviewFor(applicant.id, type);
    if (interview) {
      chips.push({
        label: `Interview · ${interviewScheduledAt(interview)}`,
        color: stageHex(stateName),
        icon: "mdi-calendar-check-outline",
      });
    }
  }
  return chips;
}

const drawerOpen = ref(false);
const drawerApplicant = ref<Applicant | null>(null);
const drawerTab = ref<"details" | "history">("details");
const drawerBody = ref<HTMLElement | null>(null);
const historyRaw = ref<ApplicantHistoryEvent[]>([]);
const historyError = ref("");
let historyRequest = 0;
watch(
  drawerOpen,
  (open) => {
    if (!open) historyRequest++;
  },
  { flush: "sync" }
);
onBeforeUnmount(() => {
  historyRequest++;
});
const historyLoading = ref(false);

const drawerStageName = computed(() => drawerApplicant.value?.workflowStateName ?? "");
const drawerInterviewType = computed(
  () => interviewType(drawerStageName.value) as "technical" | "soft-skills" | undefined
);
const drawerInterview = computed(() =>
  drawerApplicant.value && drawerInterviewType.value
    ? interviewFor(drawerApplicant.value.id, drawerInterviewType.value)
    : undefined
);

const { employeeId, can, getMe } = useCurrentUser();

const isPanelMemberOfDrawerInterview = computed(() =>
  drawerInterview.value
    ? isPanelMember(employeeId.value, drawerInterview.value.panelMembers)
    : false
);

/** Managers need neither panel membership nor submitted notes to review a nonempty panel.
 * The backend enforces operational application scope. */
const canReviewDrawerInterview = computed(
  () =>
    drawerInterviewType.value !== undefined &&
    (drawerInterview.value?.panelMembers.length ?? 0) > 0 &&
    can("manage:review-decisions")
);

function formatEventTime(iso: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(iso)
  );
}

function stateNameFor(id: unknown) {
  if (typeof id !== "number") return undefined;
  return workflowOptions.value.states.find((s) => s.id === id)?.name;
}

function historyStateName(snapshot: unknown) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return undefined;
  const state = snapshot as Record<string, unknown>;
  // Prefer historical names; resolve numeric IDs only for older audit payloads.
  return typeof state.workflowState === "string" && state.workflowState.trim().length > 0
    ? state.workflowState
    : stateNameFor(state.workflowStateId);
}

const applicantAuditLabels = {
  firstName: "First name",
  lastName: "Last name",
  currentOrganisation: "Current organisation",
  currentRole: "Current role",
  education: "Education",
  defenceClearance: "Defence clearance",
  clearanceHeld: "Clearance held",
  itarEligible: "ITAR eligible",
  defenceExperience: "Defence experience",
  suitability: "Suitability",
};

function mapHistoryEvent(event: ApplicantHistoryEvent) {
  const details = event.details ?? {};
  let icon = "mdi-history";
  let iconColor: string | undefined = undefined;
  let text: string;
  if (event.action === "workflow_state_changed") {
    const beforeName = historyStateName(details.before);
    const afterName = historyStateName(details.after);
    icon = "mdi-swap-horizontal";
    iconColor = "primary";
    text =
      beforeName && afterName
        ? `Moved from ${beforeName} to ${afterName}`
        : `Changed to ${afterName ?? "a new stage"}`;
  } else if (event.action === "created") {
    icon = "mdi-account-plus";
    iconColor = "success";
    text = "Added to this recruitment";
  } else if (event.action === "deleted") {
    icon = "mdi-account-remove";
    iconColor = "error";
    const prior = (details as Record<string, unknown>).workflowState;
    text = `Removed${typeof prior === "string" ? ` while in ${prior}` : ""}`;
  } else {
    icon = "mdi-pencil";
    text = "Updated details";
  }
  return {
    id: event.id,
    icon,
    iconColor,
    text,
    changes: event.action === "updated" ? describeAuditDetails(details, applicantAuditLabels) : [],
    changedBy: event.changedBy,
    changedAt: event.changedAt,
  };
}

const historyEvents = computed(() =>
  [...historyRaw.value]
    .sort((a, b) => new Date(b.changedAt).getTime() - new Date(a.changedAt).getTime())
    .map(mapHistoryEvent)
);

async function openDrawer(applicant: Applicant) {
  drawerApplicant.value = applicant;
  historyRaw.value = [];

  drawerTab.value = "details";
  drawerOpen.value = true;
  await loadHistory();
}

async function loadHistory() {
  const applicant = drawerApplicant.value;
  if (!drawerOpen.value || !applicant) return;
  const request = ++historyRequest;
  const current = () => request === historyRequest && drawerApplicant.value?.id === applicant.id;
  historyLoading.value = true;
  historyError.value = "";
  try {
    const response = await fetch(`/api/applicants/${applicant.id}/history`);
    if (!response.ok) throw new Error("Unable to load applicant history.");
    const history = (await response.json()) as ApplicantHistoryEvent[];
    if (current()) historyRaw.value = history;
  } catch {
    if (current()) {
      historyRaw.value = [];
      historyError.value = "Unable to load applicant history.";
    }
  } finally {
    if (current()) historyLoading.value = false;
  }
}

watch(
  () => applicants.value.length,
  () => {
    nextTick(updateScrollEdges);
  }
);

// Shared scrolling must reset on tab changes so History does not inherit Details' offset.
watch(drawerTab, async () => {
  await nextTick();
  if (drawerBody.value) drawerBody.value.scrollTop = 0;
});

onMounted(async () => {
  window.addEventListener("resize", updateScrollEdges);
  try {
    const me = await getMe();
    if (!me) {
      await router.replace("/");
      return;
    }
    if (!Number.isSafeInteger(rarId) || rarId < 1) {
      await router.replace("/");
      return;
    }
    await loadPage();
    // Consume applicantId only after a successful load; refresh/back must not reopen the drawer.
    if (deepApplicantId != null) {
      const match = applicants.value.find((a) => a.id === deepApplicantId);
      if (match) openDrawer(match);
      const query = { ...route.query };
      delete query.applicantId;
      await router.replace({ path: route.path, query, hash: route.hash });
    }
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : "Unable to load applicant data.";
  } finally {
    isLoading.value = false;
    nextTick(updateScrollEdges);
  }
});

onBeforeUnmount(() => {
  stopAutoScroll();
  window.removeEventListener("resize", updateScrollEdges);
});
</script>

<style scoped>
.workflow-board {
  gap: 0.875rem;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  padding: 0.5rem 0.375rem 1.25rem;
  scrollbar-width: thin;
}

.board-wrap {
  position: relative;
}

.mobile-applicant-list {
  padding: 0.25rem 0.375rem 1.25rem;
}

.mobile-applicant-list .mobile-state-label {
  margin-top: 0.5rem;
}

.mobile-applicant-list .mobile-applicant-item {
  padding: 0.25rem 0;
}

.mobile-applicant-list .applicant-card {
  margin: 0;
}

.board-scroll-btn {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 3;
}

.board-scroll-btn-left {
  left: 10px;
}

.board-scroll-btn-right {
  right: 10px;
}

.workflow-column {
  flex: 0 0 264px;
  min-height: 240px;
  overflow: hidden;
  position: relative;
}

.column-accent {
  height: 4px;
  background: var(--stage-color);
}

.column-header {
  padding: 0.75rem 0.875rem 0.5rem;
}

.column-body {
  padding: 0.25rem 0.625rem 0.625rem;
  gap: 0.5rem;
  min-height: 8rem;
}

.column-empty {
  border: 1.5px dashed rgba(var(--v-theme-on-surface), 0.2);
  padding: 1.5rem 0.5rem;
}

.workflow-column.drop-blocked,
.rejected-strip.drop-blocked {
  opacity: 0.5;
  cursor: not-allowed;
}

.workflow-column.drop-target,
.rejected-strip.drop-target {
  outline: 2px solid var(--stage-color);
}

.rejected-strip {
  overflow: hidden;
  margin-top: 0.875rem;
  position: relative;
}

.new-strip {
  margin-bottom: 0.875rem;
}

.rejected-body {
  padding: 0.25rem 0.625rem 0.625rem;
  gap: 0.5rem;
}

.rejected-body .applicant-card {
  width: 252px;
}

.rejected-columns {
  gap: 0.875rem;
  margin-top: 0.875rem;
  padding: 0 0.375rem;
}

.applicant-avatar {
  color: #fff;
  flex: 0 0 auto;
}

.applicant-avatar-lg {
  width: 44px;
  height: 44px;
}

.drawer-scrim {
  position: fixed;
  inset: 0;
  z-index: 1040;
  background: rgba(0, 0, 0, 0.45);
}

.drawer-panel {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 1041;
  width: min(600px, 100vw);
  border-left: 0;
}

.drawer-header {
  gap: 0.75rem;
  padding: 1rem 1.25rem;
  border-bottom: 1px solid rgba(var(--v-theme-on-surface), 0.12);
}

.stage-pill {
  padding: 0.125rem 0.625rem;
}

.drawer-name-wrap {
  min-width: 0;
}

.drawer-sub {
  margin-top: 0.25rem;
}

.drawer-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 0.5rem 1.25rem 1.5rem;
}

.drawer-section {
  margin-bottom: 1.25rem;
  padding-bottom: 1rem;
  border-bottom: 1px solid rgba(var(--v-theme-on-surface), 0.12);
}

.drawer-section:last-child {
  border-bottom: none;
  margin-bottom: 0;
}

.drawer-section-title {
  margin-bottom: 0.5rem;
}

.drawer-interview-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.5rem;
  margin-top: 0.5rem;
}

.drawer-interview-actions > :only-child {
  grid-column: 1 / -1;
}

.kv-row {
  gap: 0.75rem;
  padding: 0.175rem 0;
}

.kv-label {
  flex: 0 0 9.5rem;
}

.kv-value {
  flex: 1 1 auto;
  min-width: 0;
  word-break: break-word;
}

.history-item {
  padding-top: 0.375rem;
  padding-bottom: 0.375rem;
}

.drawer-footer {
  padding: 0.75rem 1.25rem;
  border-top: 1px solid rgba(var(--v-theme-on-surface), 0.12);
}

.drawer-slide-enter-active,
.drawer-slide-leave-active {
  transition: transform 260ms cubic-bezier(0.22, 0.61, 0.36, 1);
}

.drawer-slide-enter-from,
.drawer-slide-leave-to {
  transform: translateX(100%);
}

.suggestion-title {
  margin: 12px 0 4px;
}

.suggestion-list {
  padding-left: 18px;
}

.local-times {
  margin-top: 6px;
}

.suggestion-warnings {
  color: rgb(var(--v-theme-warning));
}

.suggestion-warnings li {
  color: rgb(var(--v-theme-on-surface));
}

.calendar-detail {
  margin-top: 10px;
}

.calendar-detail-title {
  margin: 0 0 4px;
}
</style>
