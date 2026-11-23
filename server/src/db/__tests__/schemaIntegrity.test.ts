import { describe, expect, it } from "vitest";
import { getTableName, is, Table } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "../schema.js";

const tables = Object.values(schema).filter((value) => is(value, Table));
const expected: Record<string, Record<string, string>> = {
  applicant_notes: { rarApplicantId: "rar_applicants" },
  employee_role_history: { employeeId: "employees", roleId: "roles" },
  employee_team_history: { employeeId: "employees", teamId: "teams" },
  employees: { roleId: "roles", locationId: "locations" },
  interview_panel_members: { interviewId: "interviews" },
  interview_panel_requirements: { interviewTypeId: "interview_types", roleId: "roles" },
  interview_question_answers: {
    panelMemberId: "interview_panel_members",
    questionId: "interview_questions",
  },
  interview_question_roles: { questionId: "interview_questions", roleId: "roles" },
  interview_question_snapshot: { interviewId: "interviews", questionId: "interview_questions" },
  interview_questions: { interviewTypeId: "interview_types" },
  interview_review_decisions: { interviewId: "interviews" },
  interviews: {
    rarApplicantId: "rar_applicants",
    interviewTypeId: "interview_types",
    roomId: "rooms",
  },
  rooms: { locationId: "locations" },
  rar_applicants: { rarId: "rars", workflowStateId: "workflow_states" },
  rars: { roleId: "roles", locationId: "locations", statusId: "rar_statuses" },
};

describe("whole-schema integrity contract", () => {
  it("constrains every ordinary relational reference without cascading historical evidence", () => {
    for (const [name, columns] of Object.entries(expected)) {
      const table = tables.find((candidate) => getTableName(candidate) === name)!;
      const keys = getTableConfig(table).foreignKeys;
      for (const [column, target] of Object.entries(columns)) {
        const key = keys.find((candidate) => {
          const r = candidate.reference();
          return (
            r.columns.length === 1 &&
            r.columns[0]!.name === column &&
            getTableName(r.foreignTable) === target
          );
        });
        expect(key, `${name}.${column} -> ${target}`).toBeDefined();
        expect(key!.onDelete).toBe("restrict");
      }
    }
  });
  it("uses a room as the sole persisted interview location source", () => {
    expect(getTableConfig(schema.interviews).columns.map((column) => column.name)).not.toContain(
      "locationId"
    );
  });
  it("enforces the interview business key", () => {
    expect(
      getTableConfig(schema.interviews).indexes.some(
        (index) =>
          index.config.unique &&
          index.config.columns
            .map((column) => ("name" in column ? column.name : "expression"))
            .join(",") === "rarApplicantId,interviewTypeId"
      )
    ).toBe(true);
  });
  it("binds capability child identities to their canonical parent", () => {
    for (const [table, name] of [
      [schema.competencyReviews, "reviews_framework_competency_fk"],
      [schema.employeeCompetencyAwards, "awards_review_identity_fk"],
      [schema.employeeCompetencyAwards, "awards_historical_identity_fk"],
      [schema.historicalCompetencyAssessments, "historical_framework_identity_fk"],
      [schema.capabilityDevelopmentActions, "actions_target_owner_fk"],
      [schema.capabilityDevelopmentActions, "actions_review_owner_fk"],
    ] as const) {
      expect(getTableConfig(table).foreignKeys.map((key) => key.getName())).toContain(name);
    }
  });
  it("has database keys for conditional lifecycle uniqueness and normalized REQs", () => {
    for (const [table, name] of [
      [schema.rars, "rars_req_unique"],
      [schema.competencyReviews, "reviews_open_unique"],
      [schema.employeeCompetencyAwards, "awards_active_unique"],
      [schema.competencyAssessments, "assessments_current_unique"],
      [schema.competencyFrameworkVersions, "frameworks_draft_unique"],
      [schema.capabilityMobilityInterests, "mobility_active_unique"],
      [schema.employeeTeamHistory, "team_history_open_unique"],
      [schema.employeeRoleHistory, "role_history_open_unique"],
    ] as const) {
      expect(
        getTableConfig(table)
          .indexes.filter((index) => index.config.unique)
          .map((index) => index.config.name)
      ).toContain(name);
    }
  });
  it("constrains scalar ranges and retained history intervals", () => {
    for (const [table, name] of [
      [schema.employeeAvailability, "availability_valid_range"],
      [schema.interviewQuestionAnswers, "answers_valid_rating"],
      [schema.interviewQuestions, "questions_valid_weight"],
      [schema.interviews, "interviews_positive_duration"],
      [schema.interviewTypes, "types_positive_duration"],
      [schema.interviewPanelRequirements, "requirements_positive_count"],
      [schema.rars, "rars_positive_quantity"],
      [schema.employeeTeamHistory, "team_history_valid_interval"],
      [schema.employeeRoleHistory, "role_history_valid_interval"],
    ] as const) {
      expect(getTableConfig(table).checks.map((check) => check.name)).toContain(name);
    }
  });
});
