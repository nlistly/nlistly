import { hasAccessPermission } from "@nlistly/shared";
import {
  currentOperationalScope,
  operationalApplicationPredicate,
  operationalRarPredicate,
  operationalTransaction,
} from "../scope/operationalScope.js";
import { validateRarOwnership } from "../recruitment/rars.js";
import { and, asc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import { hasPermission, type SecurityRole, type WorkdayImportOptions } from "@nlistly/shared";
import type {
  RarStatusStage,
  WorkdayImportPreview,
  WorkdayImportSummary,
  WorkflowOptions,
  WorkflowStateSection,
} from "@nlistly/shared";
import { db } from "../index.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import {
  orgUnits,
  installationControl,
  organisationControl,
  employeeOrgScopeGrants,
  rarRecruiters,
  emailSettings,
  emailSettingAudit,
  emailOutbox,
  pushSubscriptions,
  pushDeliveries,
  graduateRars,
  graduateReviews,
  graduateRotations,
  graduateTemplates,
  graduates,
  inductions,
  inductionCategories,
  inductionCategoryVersions,
  inductionTemplates,
  inductionTemplateVersions,
  inductionTemplateRoleTargets,
  inductionTemplateDisciplineTargets,
  inductionTemplateTeamTargets,
  inductionTasks,
  inductionCohorts,
  inductionNotes,
  inductionEmailPreferences,
  inductionPushActivations,
  inductionPushReceipts,
  applicantNotes,
  offerEvents,
  offerReads,
  auditEvents,
  capabilityMobilityCoordinators,
  capabilityMobilityCoordinatorDepartments,
  capabilityScaleVersions,
  capabilityCriteria,
  competencyFrameworkVersions,
  competencyReviews,
  competencyAssessments,
  employeeCompetencyAwards,
  historicalCompetencyAssessments,
  historicalCapabilityMappings,
  capabilityCareerTargets,
  capabilityDevelopmentActions,
  capabilitySkillCategories,
  capabilitySkillItems,
  capabilityEmployeeSkills,
  capabilitySkillRequests,
  capabilityAssignmentExceptions,
  capabilityMobilityInterests,
  competencies,
  disciplines,
  interviewPanelMembers,
  interviewChatMessages,
  interviewPanelRequirements,
  interviewQuestionAnswers,
  interviewQuestionRoles,
  interviewQuestions,
  interviewQuestionSnapshot,
  interviewReviewDecisions,
  interviewReviewOverrides,
  interviewTypes,
  interviews,
  locationRooms,
  locations,
  payBands,
  applicantProfiles,
  employees,
  employeeAvailability,
  employeeRoleHistory,
  employeeTeamHistory,
  rarApplicants,
  rarStatuses,
  rars,
  generalSettings,
  userFeedback,
  roles,
  roleCapabilitySettings,
  teams,
  workflowStates,
  workdayImportControl,
} from "../schema.js";
import {
  planWorkdayImport,
  workdayRequisitionKey,
  type WorkdayImportContext,
} from "../../features/recruitment/workdayImport.js";

export type CsvDataset = {
  filename: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
};

export type WorkdayImportResult =
  | { status: "invalid"; preview: WorkdayImportPreview }
  | { status: "imported"; summary: WorkdayImportSummary };

export type DataTransferStore = {
  previewWorkday: (csv: string, options?: WorkdayImportOptions) => Promise<WorkdayImportPreview>;
  importWorkday: (
    csv: string,
    username: string,
    options?: WorkdayImportOptions
  ) => Promise<WorkdayImportResult>;
  exportAll: () => Promise<CsvDataset[]>;
  exportSensitive: (username: string) => Promise<SensitiveExport>;
};

export type ExportManifestEntry = { filename: string; columns: string[]; rows: number };
export type SensitiveExport = {
  datasets: CsvDataset[];
  manifest: ExportManifestEntry[];
  actor: string;
  generatedAt: string;
  auditId: number;
};
type ExportConnection = Pick<typeof db, "select">;

async function loadPlan(database: ExportConnection, csv: string, settings?: WorkdayImportOptions) {
  const [roleRows, locationRows, statusRows, stateRows, existingRars, existingApplicants] =
    await Promise.all([
      database
        .select({ id: roles.id, name: roles.name, title: roles.title })
        .from(roles)
        .orderBy(asc(roles.name)),
      database
        .select({ id: locations.id, name: locations.name })
        .from(locations)
        .orderBy(asc(locations.name)),
      database.select().from(rarStatuses).orderBy(asc(rarStatuses.sortOrder)),
      database.select().from(workflowStates).orderBy(asc(workflowStates.sortOrder)),
      database.select().from(rars).where(operationalRarPredicate()),
      database
        .select({
          rarId: rarApplicants.rarId,
          firstName: applicantProfiles.firstName,
          lastName: applicantProfiles.lastName,
        })
        .from(rarApplicants)
        .innerJoin(applicantProfiles, eq(rarApplicants.applicantProfileId, applicantProfiles.id))
        .where(operationalApplicationPredicate()),
    ]);
  const options: WorkdayImportContext["options"] = {
    roles: roleRows,
    locations: locationRows,
    statuses: statusRows.map((status) => ({ ...status, stage: status.stage as RarStatusStage })),
  };
  const workflow: WorkflowOptions = {
    states: stateRows.map((state) => ({
      ...state,
      section: state.section as WorkflowStateSection,
    })),
  };
  const context: WorkdayImportContext = {
    options,
    workflow,
    existingRars: existingRars.map((row) => ({
      id: row.id,
      req: row.req,
      input: {
        req: row.req,
        link: row.link,
        roleId: row.roleId,
        locationId: row.locationId,
        quantity: row.quantity,
        statusId: row.statusId,
        why: row.why,
        notes: row.notes,
        orgUnitId: row.orgUnitId,
        hiringManagerEmployeeId: row.hiringManagerEmployeeId,
      },
    })),
    existingApplicants,
  };
  const plan = planWorkdayImport(csv, context, settings);
  const keys = plan.requisitions.map((requisition) => requisition.key);
  // Existence-only collision guard: an out-of-scope REQ cannot be treated as a
  // new vacancy, linked by guessing, or disclosed through a detailed error.
  if (keys.length) {
    const [collision] = await database
      .select({ id: rars.id })
      .from(rars)
      .where(and(inArray(rars.req, keys), sql`not (${operationalRarPredicate()})`))
      .limit(1);
    if (collision)
      plan.preview.issues.push({
        row: 1,
        message: "One or more requisition references cannot be imported in your current scope.",
      });
  }
  return plan;
}

function summaryOf(preview: WorkdayImportPreview): WorkdayImportSummary {
  return {
    requisitions: preview.requisitions,
    applicants: preview.applicants,
    newRequisitions: preview.newRequisitions,
    existingRequisitions: preview.existingRequisitions,
    newApplicants: preview.newApplicants,
    existingApplicants: preview.existingApplicants,
  };
}

type ExportReader = {
  filename: string;
  columns: string[];
  read: (connection: ExportConnection) => Promise<Array<Record<string, unknown>>>;
};
const exportReaders: ExportReader[] = [
  {
    filename: "graduate_rars.csv",
    columns: Object.keys(getTableColumns(graduateRars)),
    read: (connection) => connection.select().from(graduateRars),
  },
  {
    filename: "graduate_reviews.csv",
    columns: Object.keys(getTableColumns(graduateReviews)),
    read: (connection) => connection.select().from(graduateReviews),
  },
  {
    filename: "graduate_rotations.csv",
    columns: Object.keys(getTableColumns(graduateRotations)),
    read: (connection) => connection.select().from(graduateRotations),
  },
  {
    filename: "graduate_templates.csv",
    columns: Object.keys(getTableColumns(graduateTemplates)),
    read: (connection) => connection.select().from(graduateTemplates),
  },
  {
    filename: "graduates.csv",
    columns: Object.keys(getTableColumns(graduates)),
    read: (connection) => connection.select().from(graduates),
  },
  {
    filename: "induction_members.csv",
    columns: Object.keys(getTableColumns(inductions)),
    read: (connection) => connection.select().from(inductions),
  },
  {
    filename: "induction_categories.csv",
    columns: Object.keys(getTableColumns(inductionCategories)),
    read: (connection) => connection.select().from(inductionCategories),
  },
  {
    filename: "induction_category_versions.csv",
    columns: Object.keys(getTableColumns(inductionCategoryVersions)),
    read: (connection) => connection.select().from(inductionCategoryVersions),
  },
  {
    filename: "induction_templates.csv",
    columns: Object.keys(getTableColumns(inductionTemplates)),
    read: (connection) => connection.select().from(inductionTemplates),
  },
  {
    filename: "induction_template_versions.csv",
    columns: Object.keys(getTableColumns(inductionTemplateVersions)),
    read: (connection) => connection.select().from(inductionTemplateVersions),
  },
  {
    filename: "induction_template_role_targets.csv",
    columns: Object.keys(getTableColumns(inductionTemplateRoleTargets)),
    read: (connection) => connection.select().from(inductionTemplateRoleTargets),
  },
  {
    filename: "induction_template_discipline_targets.csv",
    columns: Object.keys(getTableColumns(inductionTemplateDisciplineTargets)),
    read: (connection) => connection.select().from(inductionTemplateDisciplineTargets),
  },
  {
    filename: "induction_template_team_targets.csv",
    columns: Object.keys(getTableColumns(inductionTemplateTeamTargets)),
    read: (connection) => connection.select().from(inductionTemplateTeamTargets),
  },
  {
    filename: "induction_tasks.csv",
    columns: Object.keys(getTableColumns(inductionTasks)),
    read: (connection) => connection.select().from(inductionTasks),
  },
  {
    filename: "induction_cohorts.csv",
    columns: Object.keys(getTableColumns(inductionCohorts)),
    read: (connection) => connection.select().from(inductionCohorts),
  },
  {
    filename: "induction_notes.csv",
    columns: Object.keys(getTableColumns(inductionNotes)),
    read: (connection) => connection.select().from(inductionNotes),
  },
  {
    filename: "induction_email_preferences.csv",
    columns: Object.keys(getTableColumns(inductionEmailPreferences)),
    read: (connection) => connection.select().from(inductionEmailPreferences),
  },
  {
    filename: "user_feedback.csv",
    columns: Object.keys(getTableColumns(userFeedback)),
    read: (connection) => connection.select().from(userFeedback),
  },
  {
    filename: "induction_push_activations.csv",
    columns: Object.keys(getTableColumns(inductionPushActivations)),
    read: (connection) => connection.select().from(inductionPushActivations),
  },
  {
    filename: "induction_push_receipts.csv",
    columns: Object.keys(getTableColumns(inductionPushReceipts)),
    read: (connection) => connection.select().from(inductionPushReceipts),
  },
  {
    filename: "installation_control.csv",
    columns: Object.keys(getTableColumns(installationControl)),
    read: (connection) => connection.select().from(installationControl),
  },
  {
    filename: "historical_competency_assessments.csv",
    columns: Object.keys(getTableColumns(historicalCompetencyAssessments)),
    read: (connection) => connection.select().from(historicalCompetencyAssessments),
  },
  {
    filename: "historical_capability_mappings.csv",
    columns: Object.keys(getTableColumns(historicalCapabilityMappings)),
    read: (connection) => connection.select().from(historicalCapabilityMappings),
  },
  {
    filename: "email_settings.csv",
    columns: Object.keys(getTableColumns(emailSettings)),
    read: (connection) => connection.select().from(emailSettings),
  },
  {
    filename: "email_setting_audit.csv",
    columns: Object.keys(getTableColumns(emailSettingAudit)),
    read: (connection) => connection.select().from(emailSettingAudit),
  },
  {
    filename: "email_outbox.csv",
    columns: Object.keys(getTableColumns(emailOutbox)),
    read: (connection) => connection.select().from(emailOutbox),
  },
  {
    filename: "push_subscriptions.csv",
    columns: Object.keys(getTableColumns(pushSubscriptions)),
    read: (connection) => connection.select().from(pushSubscriptions),
  },
  {
    filename: "push_deliveries.csv",
    columns: Object.keys(getTableColumns(pushDeliveries)),
    read: (connection) => connection.select().from(pushDeliveries),
  },
  {
    filename: "org_units.csv",
    columns: Object.keys(getTableColumns(orgUnits)),
    read: (connection) => connection.select().from(orgUnits),
  },
  {
    filename: "organisation_control.csv",
    columns: Object.keys(getTableColumns(organisationControl)),
    read: (connection) => connection.select().from(organisationControl),
  },
  {
    filename: "employee_org_scope_grants.csv",
    columns: Object.keys(getTableColumns(employeeOrgScopeGrants)),
    read: (connection) => connection.select().from(employeeOrgScopeGrants),
  },
  {
    filename: "rar_recruiters.csv",
    columns: Object.keys(getTableColumns(rarRecruiters)),
    read: (connection) => connection.select().from(rarRecruiters),
  },
  {
    filename: "workday_import_control.csv",
    columns: Object.keys(getTableColumns(workdayImportControl)),
    read: (connection) => connection.select().from(workdayImportControl),
  },
  {
    filename: "general_settings.csv",
    columns: Object.keys(getTableColumns(generalSettings)),
    read: (connection) => connection.select().from(generalSettings),
  },
  {
    filename: "pay_bands.csv",
    columns: Object.keys(getTableColumns(payBands)),
    read: (connection) => connection.select().from(payBands),
  },
  {
    filename: "disciplines.csv",
    columns: Object.keys(getTableColumns(disciplines)),
    read: (connection) => connection.select().from(disciplines),
  },
  {
    filename: "competencies.csv",
    columns: Object.keys(getTableColumns(competencies)),
    read: (connection) => connection.select().from(competencies),
  },
  {
    filename: "roles.csv",
    columns: Object.keys(getTableColumns(roles)),
    read: (connection) => connection.select().from(roles),
  },
  {
    filename: "role_capability_settings.csv",
    columns: Object.keys(getTableColumns(roleCapabilitySettings)),
    read: (connection) => connection.select().from(roleCapabilitySettings),
  },
  {
    filename: "teams.csv",
    columns: Object.keys(getTableColumns(teams)),
    read: (connection) => connection.select().from(teams),
  },
  {
    filename: "employees.csv",
    columns: Object.keys(getTableColumns(employees)),
    read: (connection) => connection.select().from(employees),
  },
  {
    filename: "applicants.csv",
    columns: Object.keys(getTableColumns(applicantProfiles)),
    read: (connection) => connection.select().from(applicantProfiles),
  },
  {
    filename: "employee_availability.csv",
    columns: Object.keys(getTableColumns(employeeAvailability)),
    read: (connection) => connection.select().from(employeeAvailability),
  },
  {
    filename: "employee_team_history.csv",
    columns: Object.keys(getTableColumns(employeeTeamHistory)),
    read: (connection) => connection.select().from(employeeTeamHistory),
  },
  {
    filename: "employee_role_history.csv",
    columns: Object.keys(getTableColumns(employeeRoleHistory)),
    read: (connection) => connection.select().from(employeeRoleHistory),
  },
  {
    filename: "rar_statuses.csv",
    columns: Object.keys(getTableColumns(rarStatuses)),
    read: (connection) => connection.select().from(rarStatuses),
  },
  {
    filename: "locations.csv",
    columns: Object.keys(getTableColumns(locations)),
    read: (connection) => connection.select().from(locations),
  },
  {
    filename: "rooms.csv",
    columns: Object.keys(getTableColumns(locationRooms)),
    read: (connection) => connection.select().from(locationRooms),
  },
  {
    filename: "rars.csv",
    columns: Object.keys(getTableColumns(rars)),
    read: (connection) => connection.select().from(rars),
  },
  {
    filename: "workflow_states.csv",
    columns: Object.keys(getTableColumns(workflowStates)),
    read: (connection) => connection.select().from(workflowStates),
  },
  {
    filename: "rar_applicants.csv",
    columns: Object.keys(getTableColumns(rarApplicants)),
    read: (connection) => connection.select().from(rarApplicants),
  },
  {
    filename: "applicant_notes.csv",
    columns: Object.keys(getTableColumns(applicantNotes)),
    read: (connection) => connection.select().from(applicantNotes),
  },
  {
    filename: "offer_events.csv",
    columns: Object.keys(getTableColumns(offerEvents)),
    read: (connection) => connection.select().from(offerEvents),
  },
  {
    filename: "offer_reads.csv",
    columns: Object.keys(getTableColumns(offerReads)),
    read: (connection) => connection.select().from(offerReads),
  },
  {
    filename: "interview_types.csv",
    columns: Object.keys(getTableColumns(interviewTypes)),
    read: (connection) => connection.select().from(interviewTypes),
  },
  {
    filename: "interview_panel_requirements.csv",
    columns: Object.keys(getTableColumns(interviewPanelRequirements)),
    read: (connection) => connection.select().from(interviewPanelRequirements),
  },
  {
    filename: "interview_questions.csv",
    columns: Object.keys(getTableColumns(interviewQuestions)),
    read: (connection) => connection.select().from(interviewQuestions),
  },
  {
    filename: "interview_question_roles.csv",
    columns: Object.keys(getTableColumns(interviewQuestionRoles)),
    read: (connection) => connection.select().from(interviewQuestionRoles),
  },
  {
    filename: "interview_question_snapshot.csv",
    columns: Object.keys(getTableColumns(interviewQuestionSnapshot)),
    read: (connection) => connection.select().from(interviewQuestionSnapshot),
  },
  {
    filename: "interviews.csv",
    columns: Object.keys(getTableColumns(interviews)),
    read: (connection) => connection.select().from(interviews),
  },
  {
    filename: "interview_panel_members.csv",
    columns: Object.keys(getTableColumns(interviewPanelMembers)),
    read: (connection) => connection.select().from(interviewPanelMembers),
  },
  {
    filename: "interview_chat_messages.csv",
    columns: Object.keys(getTableColumns(interviewChatMessages)),
    read: (connection) => connection.select().from(interviewChatMessages),
  },
  {
    filename: "interview_question_answers.csv",
    columns: Object.keys(getTableColumns(interviewQuestionAnswers)),
    read: (connection) => connection.select().from(interviewQuestionAnswers),
  },
  {
    filename: "interview_review_decisions.csv",
    columns: Object.keys(getTableColumns(interviewReviewDecisions)),
    read: (connection) => connection.select().from(interviewReviewDecisions),
  },
  {
    filename: "interview_review_overrides.csv",
    columns: Object.keys(getTableColumns(interviewReviewOverrides)),
    read: (connection) => connection.select().from(interviewReviewOverrides),
  },
  {
    filename: "audit_events.csv",
    columns: Object.keys(getTableColumns(auditEvents)),
    read: (connection) => connection.select().from(auditEvents),
  },
  {
    filename: "capability_mobility_coordinators.csv",
    columns: Object.keys(getTableColumns(capabilityMobilityCoordinators)),
    read: (connection) => connection.select().from(capabilityMobilityCoordinators),
  },
  {
    filename: "capability_mobility_coordinator_departments.csv",
    columns: Object.keys(getTableColumns(capabilityMobilityCoordinatorDepartments)),
    read: (connection) => connection.select().from(capabilityMobilityCoordinatorDepartments),
  },
  {
    filename: "capability_scale_versions.csv",
    columns: Object.keys(getTableColumns(capabilityScaleVersions)),
    read: (connection) => connection.select().from(capabilityScaleVersions),
  },
  {
    filename: "capability_criteria.csv",
    columns: Object.keys(getTableColumns(capabilityCriteria)),
    read: (connection) => connection.select().from(capabilityCriteria),
  },
  {
    filename: "competency_framework_versions.csv",
    columns: Object.keys(getTableColumns(competencyFrameworkVersions)),
    read: (connection) => connection.select().from(competencyFrameworkVersions),
  },
  {
    filename: "competency_reviews.csv",
    columns: Object.keys(getTableColumns(competencyReviews)),
    read: (connection) => connection.select().from(competencyReviews),
  },
  {
    filename: "competency_assessments.csv",
    columns: Object.keys(getTableColumns(competencyAssessments)),
    read: (connection) => connection.select().from(competencyAssessments),
  },
  {
    filename: "employee_competency_awards.csv",
    columns: Object.keys(getTableColumns(employeeCompetencyAwards)),
    read: (connection) => connection.select().from(employeeCompetencyAwards),
  },
  {
    filename: "capability_career_targets.csv",
    columns: Object.keys(getTableColumns(capabilityCareerTargets)),
    read: (connection) => connection.select().from(capabilityCareerTargets),
  },
  {
    filename: "capability_development_actions.csv",
    columns: Object.keys(getTableColumns(capabilityDevelopmentActions)),
    read: (connection) => connection.select().from(capabilityDevelopmentActions),
  },
  {
    filename: "capability_skill_categories.csv",
    columns: Object.keys(getTableColumns(capabilitySkillCategories)),
    read: (connection) => connection.select().from(capabilitySkillCategories),
  },
  {
    filename: "capability_skill_items.csv",
    columns: Object.keys(getTableColumns(capabilitySkillItems)),
    read: (connection) => connection.select().from(capabilitySkillItems),
  },
  {
    filename: "capability_employee_skills.csv",
    columns: Object.keys(getTableColumns(capabilityEmployeeSkills)),
    read: (connection) => connection.select().from(capabilityEmployeeSkills),
  },
  {
    filename: "capability_skill_requests.csv",
    columns: Object.keys(getTableColumns(capabilitySkillRequests)),
    read: (connection) => connection.select().from(capabilitySkillRequests),
  },
  {
    filename: "capability_assignment_exceptions.csv",
    columns: Object.keys(getTableColumns(capabilityAssignmentExceptions)),
    read: (connection) => connection.select().from(capabilityAssignmentExceptions),
  },
  {
    filename: "capability_mobility_interests.csv",
    columns: Object.keys(getTableColumns(capabilityMobilityInterests)),
    read: (connection) => connection.select().from(capabilityMobilityInterests),
  },
];

async function readAll(connection: ExportConnection): Promise<CsvDataset[]> {
  const datasets: CsvDataset[] = [];
  for (const reader of exportReaders) {
    datasets.push({
      filename: reader.filename,
      columns: [...reader.columns],
      rows: await reader.read(connection),
    });
  }
  return datasets;
}

export function createDataTransferStore(database = db): DataTransferStore {
  return {
    async previewWorkday(csv, settings) {
      return (await loadPlan(database, csv, settings)).preview;
    },

    async importWorkday(csv, username, settings) {
      return operationalTransaction(database, username, "import:workday", async (transaction) => {
        // Acquire before the first snapshot read. Otherwise two identical
        // imports can both plan the same absent REQ and insert duplicates.
        const [control] = await transaction
          .select()
          .from(workdayImportControl)
          .where(eq(workdayImportControl.id, 1))
          .for("update");
        if (!control)
          throw new CapabilityError(
            409,
            "import_not_ready",
            "Workday import is not ready. Apply the current database migrations."
          );
        const [actor] = await transaction
          .select({
            securityRole: employees.securityRole,
            disabled: employees.disabled,
            specialistAssignments: employees.specialistAssignments,
          })
          .from(employees)
          .where(eq(employees.namecode, username))
          .for("share");
        if (
          !actor ||
          actor.disabled ||
          !hasAccessPermission(
            actor.securityRole as SecurityRole | null,
            "import:workday",
            actor.specialistAssignments
          )
        )
          throw new CapabilityError(
            403,
            "import_authority_required",
            "Active recruitment authority is required to import."
          );
        // Rebuild the plan on this transaction so stale previews cannot authorize writes.
        const plan = await loadPlan(transaction, csv, settings);
        if (plan.preview.issues.length > 0) return { status: "invalid", preview: plan.preview };

        const rarIds = new Map<string, number>();
        for (const existing of await transaction
          .select({ id: rars.id, req: rars.req })
          .from(rars)
          .where(operationalRarPredicate())) {
          const key = workdayRequisitionKey(existing.req ?? "");
          if (key) rarIds.set(key, existing.id);
        }
        for (const requisition of plan.requisitions) {
          const ownership = await validateRarOwnership(transaction, requisition.input);
          const { recruiterEmployeeIds: _recruiters, ...fields } = requisition.input;
          const [result] = await transaction
            .insert(rars)
            .values({
              ...fields,
              orgUnitId: ownership.orgUnitId,
              hiringManagerEmployeeId: ownership.hiringManagerEmployeeId,
              createdByEmployeeId: currentOperationalScope()!.actorEmployeeId,
            })
            .returning({ id: rars.id });
          const id = result.id;
          rarIds.set(requisition.key, id);
          await transaction
            .insert(rarRecruiters)
            .values(
              ownership.recruiterEmployeeIds!.map((employeeId) => ({ rarId: id, employeeId }))
            );
          await transaction.insert(auditEvents).values({
            entityType: "rar",
            entityId: id,
            action: "created",
            changedBy: username,
            changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
            details: { ...requisition.input, source: "Workday CSV import" },
          });
        }

        for (const candidate of plan.applicants) {
          const rarId = rarIds.get(candidate.requisitionKey);
          if (!rarId)
            throw new Error(
              `Imported requisition ${candidate.requisitionKey} could not be resolved.`
            );
          const [owningRar] = await transaction
            .select({ orgUnitId: rars.orgUnitId })
            .from(rars)
            .where(and(eq(rars.id, rarId), operationalRarPredicate()))
            .for("update");
          if (!owningRar)
            throw new CapabilityError(
              403,
              "import_scope_changed",
              "The requisition is no longer in your scope"
            );
          const [candidateResult] = await transaction
            .insert(applicantProfiles)
            .values({
              firstName: candidate.input.firstName,
              lastName: candidate.input.lastName,
              employeeId: null,
            })
            .returning({ id: applicantProfiles.id });
          const applicantProfileId = candidateResult.id;
          await transaction.insert(auditEvents).values({
            entityType: "applicant",
            entityId: applicantProfileId,
            action: "created",
            changedBy: username,
            changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
            details: {
              firstName: candidate.input.firstName,
              lastName: candidate.input.lastName,
              source: "Workday CSV import",
            },
          });
          const [applicantResult] = await transaction
            .insert(rarApplicants)
            .values({
              rarId,
              applicantProfileId,
              workflowStateId: candidate.workflowStateId,
              currentOrganisation: candidate.input.currentOrganisation,
              currentRole: candidate.input.currentRole,
              education: candidate.input.education,
              defenceClearance: candidate.input.defenceClearance,
              clearanceHeld: candidate.input.clearanceHeld,
              itarEligible: candidate.input.itarEligible,
              defenceExperience: candidate.input.defenceExperience,
              suitability: candidate.input.suitability,
            })
            .returning({ id: rarApplicants.id });
          const applicantId = applicantResult.id;
          await transaction.insert(auditEvents).values({
            entityType: "rar_applicant",
            entityId: applicantId,
            action: "created",
            changedBy: username,
            changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
            details: {
              ...candidate.input,
              workflowStateId: candidate.workflowStateId,
              source: "Workday CSV import",
            },
          });
        }
        return { status: "imported", summary: summaryOf(plan.preview) };
      });
    },

    async exportAll() {
      // Internal inventory/maintenance reader only. HTTP must use exportSensitive.
      return readAll(database);
    },

    async exportSensitive(username) {
      return database.transaction(
        async (transaction) => {
          // The first SELECT establishes one snapshot for authority and all tables.
          // No locking reads or read-only flag: the metadata audit must commit too.
          const [actor] = await transaction
            .select({
              id: employees.id,
              securityRole: employees.securityRole,
              disabled: employees.disabled,
            })
            .from(employees)
            .where(eq(employees.namecode, username))
            .limit(1);
          if (
            !actor ||
            actor.disabled ||
            !hasPermission(actor.securityRole as SecurityRole | null, "export:data")
          ) {
            throw new CapabilityError(
              403,
              "backup_custody_denied",
              "Administrator backup custody required."
            );
          }
          const generatedAt = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
          const datasets = await readAll(transaction);
          const manifest = datasets.map((dataset) => ({
            filename: dataset.filename,
            columns: [...dataset.columns],
            rows: dataset.rows.length,
          }));
          const [result] = await transaction
            .insert(auditEvents)
            .values({
              entityType: "data_export",
              entityId: 0,
              action: "sensitive_full_export",
              changedBy: username,
              changedByEmployeeId: actor.id,
              changedAt: new Date(generatedAt),
              details: { generatedAt, manifest },
            })
            .returning({ id: auditEvents.id });
          return { datasets, manifest, actor: username, generatedAt, auditId: result.id };
        },
        { isolationLevel: "repeatable read", accessMode: "read write" }
      );
    },
  };
}
