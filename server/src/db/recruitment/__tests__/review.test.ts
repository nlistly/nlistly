import { afterEach, describe, expect, it, vi } from "vitest";
import { memorySql } from "../../../__tests__/fixtures/memoryScopeSql.js";
import { withOperationalScope } from "../../scope/operationalScope.js";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

// Exercise the real store with an injected db, not an engine transaction.
// Route tables by Drizzle singleton identity and fold writes into the final re-read.

import {
  orgUnits,
  organisationControl,
  employeeOrgScopeGrants,
  auditEvents,
  interviewQuestionSnapshot,
  interviewPanelMembers,
  interviewQuestionAnswers,
  interviewQuestions,
  interviewQuestionRoles,
  interviewReviewDecisions,
  interviewTypes,
  interviews,
  locations,
  employees,
  applicantProfiles,
  rarApplicants,
  rars,
  roles,
  workflowStates,
} from "../../schema.js";

const TABLE_NAME: Map<object, string> = new Map<object, string>([
  [orgUnits, "org_units"],
  [organisationControl, "organisation_control"],
  [employeeOrgScopeGrants, "employee_org_scope_grants"],
  [rarApplicants as unknown as object, "rar_applicants"],
  [employees as unknown as object, "employees"],
  [applicantProfiles as unknown as object, "applicants"],
  [rars as unknown as object, "rars"],
  [roles as unknown as object, "roles"],
  [workflowStates as unknown as object, "workflow_states"],
  [interviews as unknown as object, "interviews"],
  [interviewTypes as unknown as object, "interview_types"],
  [locations as unknown as object, "locations"],
  [interviewPanelMembers as unknown as object, "interview_panel_members"],
  [interviewQuestionRoles as unknown as object, "interview_question_roles"],
  [interviewQuestionAnswers as unknown as object, "interview_question_answers"],
  [interviewQuestions as unknown as object, "interview_questions"],
  [interviewQuestionSnapshot as unknown as object, "interview_question_snapshot"],
  [interviewReviewDecisions as unknown as object, "interview_review_decisions"],
  [auditEvents as unknown as object, "audit_events"],
]);
const nameOf = (t: unknown): string => (t ? (TABLE_NAME.get(t as object) ?? "") : "");

type Row = Record<string, unknown>;
type Rows = Record<string, Row[]>;

const { state, fakeDb } = vi.hoisted(() => {
  const state: {
    rows: Rows | null;
    inserts: Array<{ table: string; values: Row }>;
    updates: Array<{ table: string; set: Row }>;
    decisionAt: string | null;
  } = { rows: null, inserts: [], updates: [], decisionAt: null };

  const rowsFor = (name: string): Row[] => {
    if (!state.rows) return [];
    const rows = (state.rows[name] ?? []).map((r) => ({ ...r }));
    for (const u of state.updates.filter((u) => u.table === name)) {
      for (const r of rows) Object.assign(r, u.set);
    }
    if (name === "rar_applicants") {
      for (const r of rows) {
        const ws = state.rows["workflow_states"].find((w) => w.id === r.workflowStateId);
        if (ws) r.workflowStateName = ws.name;
      }
    }
    for (const ins of state.inserts.filter((i) => i.table === name)) {
      rows.push({
        ...ins.values,
        ...(name === "interview_review_decisions" ? { decidedByName: "Fresh Manager" } : {}),
      });
    }
    return rows;
  };

  const from = (table: object) => {
    const promise = Promise.resolve(rowsFor(nameOf(table)));
    const node = {
      then: promise.then.bind(promise),
      catch: promise.catch.bind(promise),
      join: () => node,
      leftJoin: () => node,
      innerJoin: () => node,
      where: (predicate: SQL) => {
        if (nameOf(table) === "employees") {
          const query = new PgDialect().sqlToQuery(predicate);
          const filtered = Promise.resolve(
            rowsFor("employees").filter((row) =>
              memorySql(query.sql, query.params, { employees: row }, state.rows ?? {})
            )
          );
          return {
            ...node,
            then: filtered.then.bind(filtered),
            for: () => ({ ...node, then: filtered.then.bind(filtered) }),
          };
        }
        if (nameOf(table) !== "workflow_states") return node;
        const { sql, params } = new PgDialect().sqlToQuery(predicate);
        const key = sql.includes('"id"') ? "id" : "name";
        const filtered = Promise.resolve(
          rowsFor("workflow_states").filter((row) => row[key] === params[0])
        );
        return {
          ...node,
          then: filtered.then.bind(filtered),
          for: () => ({ ...node, then: filtered.then.bind(filtered) }),
        };
      },
      orderBy: () => node,
      for: () => node,
    };
    return node;
  };

  const insert = (table: object) => ({
    values: (v: Row) => {
      const values = { ...v };
      if (nameOf(table) === "interview_review_decisions" && values.decidedAt === undefined) {
        values.decidedAt = new Date(state.decisionAt ?? "2026-10-05T02:00:00Z");
      }
      state.inserts.push({ table: nameOf(table), values });
    },
  });
  const update = (table: object) => ({
    set: (s: Row) => ({
      where: () => {
        state.updates.push({ table: nameOf(table), set: { ...s } });
      },
    }),
  });

  const select = vi.fn(() => ({ from }));
  const fakeDb = {
    select,
    insert,
    update,
    transaction: <T>(
      callback: (tx: {
        select: typeof select;
        insert: typeof insert;
        update: typeof update;
      }) => Promise<T>
    ) => callback({ select, insert, update }),
  };

  return { state, fakeDb };
});

vi.mock("../../index.js", () => ({ db: fakeDb }));

import { createReviewStore } from "../review.js";

function scopedReviewStore() {
  const store = createReviewStore();
  return new Proxy(store, {
    get(target, property: keyof typeof store) {
      const method = target[property] as (...args: unknown[]) => unknown;
      return (...args: unknown[]) =>
        withOperationalScope(
          { actorEmployeeId: 99, isAdministrator: false, employeeIds: [99], orgUnitIds: [1] },
          () => method(...args)
        );
    },
  });
}
function install(rows: Rows, decisionAt?: string) {
  fakeDb.select.mockClear();
  rows.organisation_control = [{ id: 1, revision: 1 }];
  rows.org_units = [{ id: 1, name: "SDG", parentId: null }];
  rows.employee_org_scope_grants = [{ employeeId: 99, orgUnitId: 1, includeDescendants: true }];
  rows.employees.push({
    id: 99,
    employeeId: 99,
    namecode: "jdoe",
    securityRole: "manager",
    disabled: false,
    orgUnitId: 1,
    lineManagerId: null,
  });
  rows.rars.forEach((row) => {
    row.orgUnitId = 1;
    row.hiringManagerEmployeeId = 99;
  });
  state.rows = rows;
  state.inserts.length = 0;
  state.updates.length = 0;
  state.decisionAt = decisionAt ?? null;
}

afterEach(() => {
  state.rows = null;
  state.inserts.length = 0;
  state.updates.length = 0;
  state.decisionAt = null;
});

const ALL_STATES = [
  { id: 3, name: "Technical interview" },
  { id: 5, name: "Soft-skills interview" },
  { id: 7, name: "Offer" },
  { id: 8, name: "Final assessment" },
  { id: 9, name: "Rejected - Technical interview" },
  { id: 10, name: "Rejected - Soft-skills interview" },
];

function stateNamed(name: string): Row {
  const found = ALL_STATES.find((state) => state.name === name);
  if (!found) throw new Error(`No seeded state called ${name}`);
  return found;
}

function seedRows(target: Row, type: string = "technical"): Rows {
  const targetId = (target as { id: number }).id;
  const beforeId = type === "soft-skills" ? 5 : 3;
  const beforeName = type === "soft-skills" ? "Soft-skills interview" : "Technical interview";
  return {
    rar_applicants: [
      {
        id: 42,
        rarId: 7,
        applicantProfileId: 5,
        workflowStateId: beforeId,
        firstName: "Ava",
        lastName: "Okafor",
        rarReq: "req-2026-041",
        roleId: 1,
        workflowStateName: beforeName,
      },
    ],
    applicants: [{ id: 5, firstName: "Ava", lastName: "Okafor", employeeId: null }],
    employees: [
      {
        id: 20,
        namecode: "bcarter",
        firstName: "Ben",
        lastName: "Carter",
        securityRole: "manager",
      },
      { id: 21, namecode: "dlee", firstName: "Dana", lastName: "Lee", securityRole: "manager" },
    ],
    rars: [{ id: 7, req: "req-2026-041", roleId: 1 }],
    roles: [
      {
        id: 1,
        name: "Software Engineer",
        title: "Software Engineer",
        payBandId: 1,
        competencyId: 1,
      },
    ],
    workflow_states: [target, ...ALL_STATES.filter((s) => s.id !== targetId)],
    interview_types: [{ id: 1, name: type }],
    locations: [{ id: 2, name: "Head Office" }],
    interviews: [
      {
        id: 101,
        rarApplicantId: 42,
        interviewTypeId: 1,
        locationId: 2,
        scheduledAt: new Date("2026-10-01T09:00:00Z"),
        room: "Room 3",
        locationName: "Head Office",
      },
    ],
    interview_panel_members: [
      {
        id: 10,
        panelMemberId: 10,
        employeeId: 20,
        firstName: "Ben",
        lastName: "Carter",
        namecode: "bcarter",
        finalSummary: "Solid technical fit.",
        published: true,
        interviewId: 101,
      },
      {
        id: 11,
        panelMemberId: 11,
        employeeId: 21,
        firstName: "Dana",
        lastName: "Lee",
        namecode: "dlee",
        finalSummary: "Good, needs more depth.",
        published: true,
        interviewId: 101,
      },
    ],
    interview_question_roles: [{ id: 1, roleId: 1, questionId: 11 }],
    interview_questions: [
      {
        id: 11,
        question: "Explain a process and a thread.",
        weight: 3,
        sortOrder: 1,
        appliesToAllRoles: true,
        interviewTypeId: 1,
      },
    ],
    interview_question_snapshot: [{ id: 1, interviewId: 101, questionId: 11 }],
    interview_question_answers: [
      {
        id: 1,
        questionId: 11,
        panelMemberId: 10,
        rating: 4,
        skipped: false,
        notes: "Clear example.",
      },
      {
        id: 2,
        questionId: 11,
        panelMemberId: 11,
        rating: 3,
        skipped: false,
        notes: "Right idea, some wobble.",
      },
    ],
    interview_review_decisions: [],
    audit_events: [],
  };
}

describe("scopedReviewStore().recordDecision (technical) - decision persistence, state transition, and audit logging", () => {
  it("uses the freshly rechecked actor rather than inherited scope or caller author fields", async () => {
    install(seedRows(stateNamed("Soft-skills interview")));
    await withOperationalScope(
      { actorEmployeeId: 20, isAdministrator: true, employeeIds: [20], orgUnitIds: [] },
      () =>
        createReviewStore().recordDecision(
          42,
          "technical",
          { decision: "proceed", note: null, employeeId: 20 } as never,
          "jdoe"
        )
    );
    const decision = state.inserts.find(
      (row) => row.table === "interview_review_decisions"
    )!.values;
    expect(decision).toMatchObject({ employeeId: 99 });
    expect(decision).not.toHaveProperty("decidedBy");
    expect(
      state.inserts.filter((row) => row.table === "audit_events").map((row) => row.values)
    ).toEqual([
      expect.objectContaining({ changedBy: "jdoe", changedByEmployeeId: 99 }),
      expect.objectContaining({ changedBy: "jdoe", changedByEmployeeId: 99 }),
    ]);
  });
  it("exposes the junction identity for sparse answers without changing employee identity", async () => {
    const rows = seedRows(stateNamed("Soft-skills interview"));
    rows.interview_question_answers = [rows.interview_question_answers[1]!];
    install(rows);
    const review = await scopedReviewStore().get(42, "technical");
    expect(
      review?.panelMembers.map((member) => ({
        id: member.id,
        employeeId: member.employeeId,
        panelMemberId: member.panelMemberId,
      }))
    ).toEqual([
      { id: 20, employeeId: 20, panelMemberId: 10 },
      { id: 21, employeeId: 21, panelMemberId: 11 },
    ]);
    expect(fakeDb.select).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeId: employees.id,
        panelMemberId: interviewPanelMembers.id,
      })
    );
    expect(review?.questions[0]?.answers).toEqual([
      { panelMemberId: 11, rating: 3, skipped: false, notes: "Right idea, some wobble." },
    ]);
  });

  it("keeps unpublished summaries and answers private while showing completed panel evidence", async () => {
    const rows = seedRows(stateNamed("Soft-skills interview"));
    rows.interview_panel_members[1]!.published = false;
    rows.interview_panel_members[1]!.finalSummary = "PRIVATE_UNPUBLISHED_SUMMARY";
    rows.interview_question_answers[1]!.notes = "PRIVATE_UNPUBLISHED_ANSWER";
    install(rows);
    const review = await scopedReviewStore().get(42, "technical");
    expect(review?.allSubmitted).toBe(false);
    expect(review?.panelMembers[0]?.finalSummary).toBe("Solid technical fit.");
    expect(review?.panelMembers[1]?.finalSummary).toBeNull();
    expect(review?.questions[0]?.answers).toHaveLength(1);
    expect(JSON.stringify(review)).not.toContain("PRIVATE_UNPUBLISHED");
  });

  it("proceed: records the decision, advances the applicant to Soft-skills interview, and writes both audit events", async () => {
    install(seedRows(stateNamed("Soft-skills interview")), "2026-10-05T02:00:00Z");
    const store = scopedReviewStore();

    const review = await store.recordDecision(
      42,
      "technical",
      { decision: "proceed", note: "Both panelists recommend moving to soft-skills." },
      "jdoe"
    );

    const before = "Technical interview";
    const after = "Soft-skills interview";

    expect(state.inserts.filter((i) => i.table === "interview_review_decisions")).toMatchObject([
      {
        table: "interview_review_decisions",
        values: {
          interviewId: 101,
          decision: "proceed",
          note: "Both panelists recommend moving to soft-skills.",
          employeeId: 99,
        },
      },
    ]);

    expect(state.updates.filter((u) => u.table === "rar_applicants")).toEqual([
      { table: "rar_applicants", set: { workflowStateId: 5 } },
    ]);

    const audit = state.inserts.filter((i) => i.table === "audit_events");
    expect(audit).toHaveLength(2);
    expect(audit[0].values).toMatchObject({
      entityType: "rar_applicant",
      entityId: 42,
      action: "workflow_state_changed",
      changedBy: "jdoe",
      changedByEmployeeId: 99,
      details: { before: { workflowState: before }, after: { workflowState: after } },
    });
    expect(audit[1].values).toMatchObject({
      entityType: "interview_review_decision",
      entityId: 101,
      action: "decided",
      changedBy: "jdoe",
      changedByEmployeeId: 99,
      details: {
        decision: "proceed",
        note: "Both panelists recommend moving to soft-skills.",
        workflowStateBefore: before,
        workflowStateAfter: after,
      },
    });

    expect(review?.workflowStateName).toBe(after);
    expect(review?.allSubmitted).toBe(true);
    // Require a nonempty snapshot matrix so a missing fixture cannot pass vacuously.
    expect(review?.questions.map((q) => q.questionId)).toEqual([11]);
    expect(review?.questions[0]?.answers.map((a) => a.rating)).toEqual([4, 3]);
    expect(review?.decision).toMatchObject({
      decision: "proceed",
      note: "Both panelists recommend moving to soft-skills.",
      employeeId: 99,
    });
    expect(review?.decision?.decidedAt).toBe("2026-10-05T02:00:00.000Z");
  });

  it("not_proceed: records the decision with a null note, stops the applicant (Rejected), and writes both audit events", async () => {
    install(seedRows(stateNamed("Rejected - Technical interview")), "2026-10-05T02:05:00Z");
    const store = scopedReviewStore();

    const review = await store.recordDecision(
      42,
      "technical",
      { decision: "not_proceed", note: null },
      "jdoe"
    );

    const before = "Technical interview";
    const after = "Rejected - Technical interview";

    expect(state.inserts.filter((i) => i.table === "interview_review_decisions")).toMatchObject([
      {
        table: "interview_review_decisions",
        values: { interviewId: 101, decision: "not_proceed", note: null, employeeId: 99 },
      },
    ]);

    expect(state.updates.filter((u) => u.table === "rar_applicants")).toEqual([
      {
        table: "rar_applicants",
        set: { workflowStateId: stateNamed("Rejected - Technical interview").id },
      },
    ]);

    const audit = state.inserts.filter((i) => i.table === "audit_events");
    expect(audit).toHaveLength(2);
    expect(audit[0].values).toMatchObject({
      entityType: "rar_applicant",
      entityId: 42,
      action: "workflow_state_changed",
      changedBy: "jdoe",
      changedByEmployeeId: 99,
      details: { before: { workflowState: before }, after: { workflowState: after } },
    });
    expect(audit[1].values).toMatchObject({
      entityType: "interview_review_decision",
      entityId: 101,
      action: "decided",
      changedBy: "jdoe",
      changedByEmployeeId: 99,
      details: {
        decision: "not_proceed",
        note: null,
        workflowStateBefore: before,
        workflowStateAfter: after,
      },
    });

    expect(review?.workflowStateName).toBe(after);
    expect(review?.decision).toMatchObject({ decision: "not_proceed", note: null, employeeId: 99 });
    expect(review?.decision?.decidedAt).toBe("2026-10-05T02:05:00.000Z");
  });
});

describe("scopedReviewStore().recordDecision (soft-skills) - decision persistence, state transition, and audit logging", () => {
  it("proceed: records the decision, advances the applicant to Final assessment, and writes both audit events", async () => {
    install(seedRows(stateNamed("Final assessment"), "soft-skills"), "2026-10-06T02:00:00Z");
    const store = scopedReviewStore();

    const review = await store.recordDecision(
      42,
      "soft-skills",
      { decision: "proceed", note: "Strong soft-skills fit - move to final assessment." },
      "jdoe"
    );

    const before = "Soft-skills interview";
    const after = "Final assessment";

    expect(state.inserts.filter((i) => i.table === "interview_review_decisions")).toMatchObject([
      {
        table: "interview_review_decisions",
        values: {
          interviewId: 101,
          decision: "proceed",
          note: "Strong soft-skills fit - move to final assessment.",
          employeeId: 99,
        },
      },
    ]);

    expect(state.updates.filter((u) => u.table === "rar_applicants")).toEqual([
      { table: "rar_applicants", set: { workflowStateId: 8 } },
    ]);

    const audit = state.inserts.filter((i) => i.table === "audit_events");
    expect(audit).toHaveLength(2);
    expect(audit[0].values).toMatchObject({
      entityType: "rar_applicant",
      entityId: 42,
      action: "workflow_state_changed",
      changedBy: "jdoe",
      changedByEmployeeId: 99,
      details: { before: { workflowState: before }, after: { workflowState: after } },
    });
    expect(audit[1].values).toMatchObject({
      entityType: "interview_review_decision",
      entityId: 101,
      action: "decided",
      changedBy: "jdoe",
      changedByEmployeeId: 99,
      details: {
        decision: "proceed",
        note: "Strong soft-skills fit - move to final assessment.",
        workflowStateBefore: before,
        workflowStateAfter: after,
      },
    });

    expect(review?.workflowStateName).toBe(after);
    expect(review?.allSubmitted).toBe(true);
    expect(review?.decision).toMatchObject({
      decision: "proceed",
      note: "Strong soft-skills fit - move to final assessment.",
      employeeId: 99,
    });
    expect(review?.decision?.decidedAt).toBe("2026-10-06T02:00:00.000Z");
  });

  it("not_proceed: records the decision with a null note, stops the applicant at that stage, and writes both audit events", async () => {
    install(
      seedRows(stateNamed("Rejected - Soft-skills interview"), "soft-skills"),
      "2026-10-06T02:05:00Z"
    );
    const store = scopedReviewStore();

    const review = await store.recordDecision(
      42,
      "soft-skills",
      { decision: "not_proceed", note: null },
      "jdoe"
    );

    const before = "Soft-skills interview";
    const after = "Rejected - Soft-skills interview";

    expect(state.inserts.filter((i) => i.table === "interview_review_decisions")).toMatchObject([
      {
        table: "interview_review_decisions",
        values: { interviewId: 101, decision: "not_proceed", note: null, employeeId: 99 },
      },
    ]);

    expect(state.updates.filter((u) => u.table === "rar_applicants")).toEqual([
      {
        table: "rar_applicants",
        set: { workflowStateId: stateNamed("Rejected - Soft-skills interview").id },
      },
    ]);

    const audit = state.inserts.filter((i) => i.table === "audit_events");
    expect(audit).toHaveLength(2);
    expect(audit[0].values).toMatchObject({
      entityType: "rar_applicant",
      entityId: 42,
      action: "workflow_state_changed",
      changedBy: "jdoe",
      changedByEmployeeId: 99,
      details: { before: { workflowState: before }, after: { workflowState: after } },
    });
    expect(audit[1].values).toMatchObject({
      entityType: "interview_review_decision",
      entityId: 101,
      action: "decided",
      changedBy: "jdoe",
      changedByEmployeeId: 99,
      details: {
        decision: "not_proceed",
        note: null,
        workflowStateBefore: before,
        workflowStateAfter: after,
      },
    });

    expect(review?.workflowStateName).toBe(after);
    expect(review?.decision).toMatchObject({ decision: "not_proceed", note: null, employeeId: 99 });
    expect(review?.decision?.decidedAt).toBe("2026-10-06T02:05:00.000Z");
  });
});
