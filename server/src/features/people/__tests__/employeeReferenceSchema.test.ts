import { describe, expect, it } from "vitest";
import { getTableColumns, getTableName, is, Table } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "../../../db/schema.js";

const tables = Object.values(schema).filter((value) => is(value, Table));
describe("durable employee references across the complete schema", () => {
  it("stores business author, decision and publisher relationships as employee IDs, not directory names", () => {
    const legacy = new Set([
      "createdBy",
      "decidedBy",
      "publishedBy",
      "awardedBy",
      "revokedBy",
      "requestedBy",
      "updatedBy",
      "actor",
    ]);
    const remaining = tables.flatMap((table) =>
      Object.entries(getTableColumns(table))
        .filter(([key]) => legacy.has(key))
        .map(([key]) => `${getTableName(table)}.${key}`)
    );
    expect(remaining).toEqual([]);
  });
  it("targets only employees.id with integer-valued physical employee foreign keys", () => {
    const references = tables
      .flatMap((table) => getTableConfig(table).foreignKeys.map((key) => key.reference()))
      .filter((reference) => getTableName(reference.foreignTable) === "employees");
    expect(references).toHaveLength(82);
    for (const [table, column] of [
      [schema.capabilitySkillCategories, "createdByEmployeeId"],
      [schema.capabilitySkillItems, "createdByEmployeeId"],
      [schema.capabilityEmployeeSkills, "employeeId"],
      [schema.capabilitySkillRequests, "employeeId"],
      [schema.capabilitySkillRequests, "decidedByEmployeeId"],
      [schema.pushSubscriptions, "employee_id"],
      [schema.offerEvents, "employeeId"],
      [schema.offerReads, "employeeId"],
      [schema.inductionCategoryVersions, "createdByEmployeeId"],
      [schema.inductionTemplateVersions, "createdByEmployeeId"],
      [schema.inductionCohorts, "createdByEmployeeId"],
      [schema.inductionCohorts, "updatedByEmployeeId"],
      [schema.inductions, "sourceEmployeeId"],
      [schema.inductions, "createdByEmployeeId"],
      [schema.inductions, "closedByEmployeeId"],
      [schema.inductionTasks, "changedByEmployeeId"],
      [schema.inductionNotes, "employeeId"],
      [schema.inductionEmailPreferences, "employeeId"],
      [schema.graduates, "sourceEmployeeId"],
      [schema.graduates, "workforceEmployeeId"],
      [schema.graduates, "createdByEmployeeId"],
      [schema.graduates, "finalManagerId"],
      [schema.graduateRotations, "leadId"],
      [schema.graduateReviews, "authorId"],
      [schema.graduateReviews, "subjectId"],
    ] as const)
      expect(
        getTableConfig(table).foreignKeys.some(
          (key) =>
            key.reference().foreignTable === schema.employees &&
            key.reference().columns[0]?.name === column &&
            key.onDelete === "restrict"
        )
      ).toBe(true);
    expect(
      getTableConfig(schema.userFeedback).foreignKeys.some(
        (key) => key.reference().foreignTable === schema.employees && key.onDelete === "set null"
      )
    ).toBe(true);
    expect(
      getTableConfig(schema.installationControl).foreignKeys.some(
        (key) =>
          key.reference().foreignTable === schema.employees &&
          key.reference().columns[0]?.name === "firstAdminEmployeeId"
      )
    ).toBe(true);
    for (const column of ["employeeId", "assessorEmployeeId", "importedByEmployeeId"]) {
      expect(
        getTableConfig(schema.historicalCompetencyAssessments).foreignKeys.some(
          (key) =>
            key.reference().foreignTable === schema.employees &&
            key.reference().columns[0]?.name === column
        )
      ).toBe(true);
    }
    expect(
      getTableConfig(schema.historicalCapabilityMappings).foreignKeys.some(
        (key) =>
          key.reference().foreignTable === schema.employees &&
          key.reference().columns[0]?.name === "updatedByEmployeeId"
      )
    ).toBe(true);
    expect(
      getTableConfig(schema.interviewChatMessages).foreignKeys.some(
        (key) =>
          key.reference().foreignTable === schema.employees &&
          key.reference().columns[0]?.name === "employeeId"
      )
    ).toBe(true);
    expect(
      getTableConfig(schema.interviewReviewOverrides).foreignKeys.some(
        (key) =>
          key.reference().foreignTable === schema.employees &&
          key.reference().columns[0]?.name === "employeeId"
      )
    ).toBe(true);
    for (const reference of references) {
      expect(reference.foreignColumns.map((column) => column.name)).toEqual(["id"]);
      expect(reference.columns.every((column) => column.dataType === "number")).toBe(true);
    }
  });
});
