import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  hasAccessPermission,
  hasPermission,
  type SpecialistAssignment,
  type OrgScopeSnapshot,
} from "@nlistly/shared";
import { actionScope } from "../../db/scope/actionScope.js";
import { notificationScopePredicate } from "../../db/recruitment/notificationTasks.js";
import {
  operationalRarPredicate,
  withOperationalAction,
  withOperationalScope,
} from "../../db/scope/operationalScope.js";

describe("base access redesign", () => {
  it("lets managers operate graduate programmes, but not configure global settings", () => {
    expect(hasPermission("manager", "manage:graduates")).toBe(true);
    expect(hasPermission("manager", "manage:settings")).toBe(false);
  });
});

describe("specialist action and scope pairs", () => {
  const assignments: SpecialistAssignment[] = [
    { role: "recruiter", scope: "departments", departmentIds: [11] },
    { role: "induction", scope: "departments", departmentIds: [22] },
  ];
  const actor: OrgScopeSnapshot = {
    actorEmployeeId: 100,
    baseRole: "user",
    isAdministrator: false,
    employeeIds: [100, 101],
    orgUnitIds: [33],
    specialistAssignments: assignments,
  };

  it("never treats assignments alone as app access", () => {
    expect(hasAccessPermission(null, "manage:rar", assignments)).toBe(false);
  });

  it("does not combine a specialist's actions with a different assignment's departments", () => {
    expect(actionScope(actor, "manage:rar").orgUnitIds).toEqual([11]);
    expect(actionScope(actor, "manage:induction").orgUnitIds).toEqual([22]);
    expect(actionScope(actor, "view:org").orgUnitIds).toEqual([33]);
    expect(hasAccessPermission(actor.baseRole, "manage:people", assignments)).toBe(false);
  });

  it("adds recruitment scope to a manager without enlarging decision, team or graduate authority", () => {
    const manager = { ...actor, baseRole: "manager" } as const;
    expect(actionScope(manager, "manage:applicants").orgUnitIds).toEqual([33, 11]);
    expect(actionScope(manager, "manage:review-decisions").orgUnitIds).toEqual([33]);
    expect(actionScope(manager, "manage:teams").orgUnitIds).toEqual([33]);
    expect(actionScope(manager, "manage:graduates").orgUnitIds).toEqual([33]);
    expect(actionScope(manager, "manage:offer-outcomes").orgUnitIds).toEqual([11]);
  });

  it("keeps migrated access explicit and does not borrow ordinary scope for new assignments", () => {
    const migrated = {
      ...actor,
      specialistAssignments: [{ role: "recruiter", scope: "legacy", departmentIds: [] }],
    } satisfies OrgScopeSnapshot;
    expect(actionScope(migrated, "manage:rar").orgUnitIds).toEqual([33]);
    expect(actionScope(migrated, "manage:rar").employeeIds).toEqual([100, 101]);
    expect(actionScope(actor, "manage:rar").employeeIds).toEqual([]);
  });
});

it("keeps direct RAR recruitment assignments out of the manager decision predicate", () => {
  const scope: OrgScopeSnapshot = {
    actorEmployeeId: 100,
    baseRole: "manager",
    isAdministrator: false,
    employeeIds: [100],
    orgUnitIds: [33],
    specialistAssignments: [{ role: "recruiter", scope: "legacy", departmentIds: [] }],
  };
  const query = (action: "manage:applicants" | "manage:review-decisions") =>
    withOperationalScope(scope, () =>
      withOperationalAction(action, () => new PgDialect().sqlToQuery(operationalRarPredicate()))
    );
  expect(query("manage:applicants").sql).toContain('"rar_recruiters"');
  expect(query("manage:review-decisions").sql).not.toContain('"rar_recruiters"');
  expect(query("manage:review-decisions").params).not.toContain(11);
  expect(query("manage:review-decisions").params).toContain(33);
});

it("does not use retained recruiter rows to expand explicitly department-scoped recruitment", () => {
  const scope: OrgScopeSnapshot = {
    actorEmployeeId: 100,
    baseRole: "manager",
    isAdministrator: false,
    employeeIds: [100, 101],
    orgUnitIds: [33],
    specialistAssignments: [{ role: "recruiter", scope: "departments", departmentIds: [11] }],
  };
  const query = withOperationalScope(scope, () =>
    withOperationalAction("manage:applicants", () =>
      new PgDialect().sqlToQuery(operationalRarPredicate())
    )
  );
  expect(query.sql).not.toContain('"rar_recruiters"');
  expect(query.params).toEqual(expect.arrayContaining([11, 33, 101]));
  const decision = withOperationalScope(scope, () =>
    withOperationalAction("manage:review-decisions", () =>
      new PgDialect().sqlToQuery(operationalRarPredicate())
    )
  );
  expect(decision.sql).not.toContain('"rar_recruiters"');
  expect(decision.params).not.toContain(11);
  for (const type of ["screen_cvs", "offer_updates"] as const) {
    const notification = new PgDialect().sqlToQuery(notificationScopePredicate(scope, type));
    expect(notification.sql).not.toContain('"rar_recruiters"');
    expect(notification.params).toEqual(expect.arrayContaining([11, 33, 101]));
  }
  for (const type of ["review_results", "final_assessments"] as const) {
    const notification = new PgDialect().sqlToQuery(notificationScopePredicate(scope, type));
    expect(notification.sql).not.toContain('"rar_recruiters"');
    expect(notification.params).not.toContain(11);
    expect(notification.params).toEqual(expect.arrayContaining([33, 101]));
  }
});
