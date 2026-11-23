import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmailTask } from "@nlistly/shared";
import { notificationFixture } from "../../__tests__/fixtures/domain.fixture.js";
vi.mock("../../db/index.js", () => {
  throw new Error("Notification domain must not import the configured DB");
});
const clock = () => new Date("2026-11-12T00:00:00Z");
const fixtures: ReturnType<typeof notificationFixture>[] = [];
function fixture() {
  const f = notificationFixture();
  fixtures.push(f);
  return f;
}
afterEach(() => {
  fixtures.splice(0).forEach((f) => f.close());
});

async function domain() {
  return import("../domain.js");
}

describe("notification domain concrete queries", () => {
  it("includes explicitly opened review without publishing drafts and stops unfinished panel tasks at decision", async () => {
    const { createNotificationDomain } = await domain();
    const f = fixture();
    const service = createNotificationDomain(f.database, { clock });
    const review = { type: "review_results" as const, key: "21", recipientId: 2 };
    const notes = { type: "publish_notes" as const, key: "21", recipientId: 3 };
    expect(await service.revalidate(review)).toBeNull();
    f.sqlite.exec("INSERT INTO interview_review_overrides VALUES (1,21)");
    expect((await service.revalidate(review))?.item.path).toBe("/interview-review/soft-skills/101");
    expect(await service.readTasks("review_results")).toContainEqual(review);
    expect(await service.revalidate(notes)).not.toBeNull();
    f.sqlite.exec("INSERT INTO interview_review_decisions VALUES (1,21,'PRIVATE DECISION')");
    expect(await service.revalidate(review)).toBeNull();
    expect(await service.revalidate(notes)).toBeNull();
    expect(await service.readTasks("publish_notes")).not.toContainEqual(notes);
    const assigned = { type: "panel_assigned" as const, key: "20:30", recipientId: 3 };
    expect(await service.revalidate(assigned)).not.toBeNull();
    f.sqlite.exec("INSERT INTO interview_review_decisions VALUES (2,20,'PRIVATE DECISION')");
    expect(await service.revalidate(assigned)).toBeNull();
  });

  it("selects only named recruiters with outstanding CVs, never visible administrators or legacy creator fallback", async () => {
    const { createNotificationDomain } = await domain();
    const f = fixture();
    const service = createNotificationDomain(f.database, { clock });
    expect(await service.readTasks("screen_cvs")).toEqual([
      { type: "screen_cvs", key: "10", recipientId: 1 },
      { type: "screen_cvs", key: "12", recipientId: 4 },
    ]);
    expect(
      f.queries.filter((q) => q.sql === "begin isolation level repeatable read read only")
    ).toHaveLength(1);
    const taskQueries = f.queries.filter((q) => /from "rar_applicants"/.test(q.sql));
    expect(taskQueries.length).toBeGreaterThan(0);
    for (const q of taskQueries) {
      expect(q.sql).toContain("where");
      expect(q.sql).toContain("rar_recruiters");
      expect(q.params).toContain("New");
      expect(q.params).toContain("end");
    }
  });

  it("freshly revalidates stored mail and returns only minimal authenticated destinations with application IDs", async () => {
    const { createNotificationDomain } = await domain();
    const f = fixture();
    const service = createNotificationDomain(f.database, { clock });
    const screen = { type: "screen_cvs" as const, key: "10", recipientId: 1 };
    expect(await service.revalidate(screen)).toEqual({
      recipient: { id: 1, name: "Recruiter One", email: "recruiter@example.invalid", active: true },
      item: { title: "CVs to screen - RAR #10", path: "/rar/10" },
    });
    f.sqlite.exec("UPDATE employees SET email = 'changed@example.invalid' WHERE id = 1");
    expect((await service.revalidate(screen))?.recipient.email).toBe("changed@example.invalid");
    expect(
      (await service.revalidate({ type: "panel_assigned", key: "20:30", recipientId: 3 }))?.item
        .path
    ).toBe("/interviews/20");
    expect(
      (await service.revalidate({ type: "publish_notes", key: "21", recipientId: 3 }))?.item.path
    ).toBe("/interviews/21");
    f.sqlite.exec("UPDATE interview_panel_members SET published = 1 WHERE id = 31");
    expect(
      (await service.revalidate({ type: "review_results", key: "21", recipientId: 2 }))?.item.path
    ).toBe("/interview-review/soft-skills/101");
    f.sqlite.exec("UPDATE rar_applicants SET workflowStateId = 2 WHERE id = 101");
    expect(
      (await service.revalidate({ type: "final_assessments", key: "10", recipientId: 2 }))?.item
        .path
    ).toBe("/final-assessments/10");
    const selects = f.queries.filter((q) => /^select/i.test(q.sql));
    expect(
      selects.every(
        (q) =>
          !/finalSummary|notes|decidedBy|applicantProfileId|createdBy|why/.test(
            q.sql.split(/ from /i)[0]!
          )
      )
    ).toBe(true);
    expect(
      selects.filter((q) => /select distinct/.test(q.sql)).every((q) => /where/.test(q.sql))
    ).toBe(true);
  });

  it.each([
    [
      "recruiter removed",
      { type: "screen_cvs", key: "10", recipientId: 1 },
      "DELETE FROM rar_recruiters WHERE rarId = 10",
    ],
    [
      "screening resolved",
      { type: "screen_cvs", key: "10", recipientId: 1 },
      "UPDATE rar_applicants SET workflowStateId = 3 WHERE rarId = 10",
    ],
    [
      "RAR closed",
      { type: "screen_cvs", key: "10", recipientId: 1 },
      "UPDATE rars SET statusId = 2 WHERE id = 10",
    ],
    [
      "recruiter role revoked",
      { type: "screen_cvs", key: "10", recipientId: 1 },
      "UPDATE employees SET securityRole = 'user' WHERE id = 1",
    ],
    [
      "disabled recipient",
      { type: "panel_assigned", key: "20:30", recipientId: 3 },
      "UPDATE employees SET disabled = 1 WHERE id = 3",
    ],
    [
      "app access revoked",
      { type: "publish_notes", key: "21", recipientId: 3 },
      "UPDATE employees SET securityRole = NULL WHERE id = 3",
    ],
    [
      "missing stored email",
      { type: "screen_cvs", key: "10", recipientId: 1 },
      "UPDATE employees SET email = NULL WHERE id = 1",
    ],
    [
      "malformed stored email",
      { type: "screen_cvs", key: "10", recipientId: 1 },
      "UPDATE employees SET email = 'bad header' WHERE id = 1",
    ],
    [
      "missing app identity",
      { type: "panel_assigned", key: "20:30", recipientId: 3 },
      "UPDATE employees SET namecode = NULL WHERE id = 3",
    ],
    [
      "panel reassigned",
      { type: "panel_assigned", key: "20:30", recipientId: 3 },
      "UPDATE interview_panel_members SET employeeId = 4 WHERE id = 30",
    ],
    [
      "own notes completed",
      { type: "publish_notes", key: "21", recipientId: 3 },
      "UPDATE interview_panel_members SET published = 1 WHERE id = 31",
    ],
    [
      "notes rescheduled into future",
      { type: "publish_notes", key: "21", recipientId: 3 },
      "UPDATE interviews SET scheduledAt = '2026-11-14 00:00:00' WHERE id = 21",
    ],
  ] as const)("suppresses stale work after %s", async (_name, task, mutation) => {
    const { createNotificationDomain } = await domain();
    const f = fixture();
    const service = createNotificationDomain(f.database, { clock });
    expect(await service.revalidate(task)).not.toBeNull();
    f.sqlite.exec(mutation);
    expect(await service.revalidate(task)).toBeNull();
    expect(await service.readTasks(task.type)).not.toContainEqual(task);
  });

  it.each([
    [
      "manager role revoked",
      "review_results",
      "21",
      "UPDATE employees SET securityRole = 'recruiter' WHERE id = 2",
    ],
    [
      "one panel draft reopened",
      "review_results",
      "21",
      "UPDATE interview_panel_members SET published = 0 WHERE id = 31",
    ],
    [
      "empty panel",
      "review_results",
      "21",
      "DELETE FROM interview_panel_members WHERE interviewId = 21",
    ],
    [
      "ungated interview type",
      "review_results",
      "21",
      "INSERT INTO interview_types VALUES (3,'other'); UPDATE interviews SET interviewTypeId = 3 WHERE id = 21",
    ],
    [
      "final work resolved",
      "final_assessments",
      "10",
      "UPDATE rar_applicants SET workflowStateId = 3 WHERE id = 101",
    ],
    [
      "final manager reassigned",
      "final_assessments",
      "10",
      "UPDATE rars SET hiringManagerEmployeeId = 5 WHERE id = 10",
    ],
    [
      "legacy final manager unassigned",
      "final_assessments",
      "10",
      "UPDATE rars SET hiringManagerEmployeeId = NULL WHERE id = 10",
    ],
  ] as const)("freshly suppresses %s", async (_name, type, key, mutation) => {
    const { createNotificationDomain } = await domain();
    const f = fixture();
    const service = createNotificationDomain(f.database, { clock });
    f.sqlite.exec(
      "UPDATE interview_panel_members SET published = 1 WHERE id = 31; UPDATE rar_applicants SET workflowStateId = 2 WHERE id = 101"
    );
    const task = { type, key, recipientId: 2 };
    expect(await service.revalidate(task)).not.toBeNull();
    f.sqlite.exec(mutation);
    expect(await service.revalidate(task)).toBeNull();
    expect(await service.readTasks(type)).not.toContainEqual(task);
  });

  it("denies forged visible-but-unassigned work even with an explicit department grant", async () => {
    const { createNotificationDomain } = await domain();
    const f = fixture();
    const service = createNotificationDomain(f.database, { clock });
    f.sqlite.exec("INSERT INTO employee_org_scope_grants VALUES (5,1,1),(3,1,1)");
    expect(await service.revalidate({ type: "screen_cvs", key: "10", recipientId: 5 })).toBeNull();
    expect(
      await service.revalidate({ type: "publish_notes", key: "21", recipientId: 5 })
    ).toBeNull();
    expect(await service.revalidate({ type: "screen_cvs", key: "11", recipientId: 1 })).toBeNull();
    f.sqlite.exec("UPDATE interview_panel_members SET published = 1 WHERE id = 31");
    expect(
      await service.revalidate({ type: "review_results", key: "21", recipientId: 5 })
    ).toBeNull();
    expect(
      await service.revalidate({ type: "review_results", key: "21", recipientId: 4 })
    ).toBeNull();
    expect(
      await service.revalidate({ type: "review_results", key: "21", recipientId: 2 })
    ).not.toBeNull();
    f.sqlite.exec("UPDATE rars SET hiringManagerEmployeeId = 5 WHERE id = 10");
    expect(
      await service.revalidate({ type: "review_results", key: "21", recipientId: 2 })
    ).toBeNull();
    expect(
      await service.revalidate({ type: "review_results", key: "21", recipientId: 5 })
    ).not.toBeNull();
    f.sqlite.exec("INSERT INTO interview_review_decisions VALUES (1,21,'PRIVATE DECISION')");
    expect(
      await service.revalidate({ type: "review_results", key: "21", recipientId: 5 })
    ).toBeNull();
  });

  it("rejects noncanonical task references without normalising tokens or running SQL", async () => {
    const { createNotificationDomain } = await domain();
    const f = fixture();
    const service = createNotificationDomain(f.database, { clock });
    for (const key of ["010", "1e1", " 10", "+10", "10.0", "10/../12", "0", "4294967296"]) {
      const before = f.queries.length;
      expect(await service.revalidate({ type: "screen_cvs", key, recipientId: 1 }), key).toBeNull();
      expect(f.queries).toHaveLength(before);
    }
    expect(
      await service.revalidate({
        type: "unknown",
        key: "10",
        recipientId: 1,
      } as unknown as EmailTask)
    ).toBeNull();
    expect(await service.revalidate({ type: "screen_cvs", key: "10", recipientId: 0 })).toBeNull();
  });

  it("binds panel identity to the current membership, employee and interview, rejecting malformed compound keys before SQL", async () => {
    const { createNotificationDomain } = await domain();
    const f = fixture();
    const service = createNotificationDomain(f.database, { clock });
    for (const key of [
      "20",
      "20:",
      ":30",
      "020:30",
      "20:030",
      "20:0",
      "0:30",
      "20:4294967296",
      "4294967296:30",
      "20:9007199254740992",
      "20:3e1",
      "+20:30",
      "20:+30",
      "20:30.0",
      "20: 30",
      "20:30 ",
      "20:30:1",
      "20/30",
      "20:30\n",
      "２０:30",
    ]) {
      const before = f.queries.length;
      expect(
        await service.revalidate({ type: "panel_assigned", key, recipientId: 3 }),
        key
      ).toBeNull();
      expect(f.queries).toHaveLength(before);
    }
    for (const task of [
      { type: "panel_assigned" as const, key: "20:31", recipientId: 3 },
      { type: "panel_assigned" as const, key: "21:30", recipientId: 3 },
      { type: "panel_assigned" as const, key: "20:30", recipientId: 1 },
    ])
      expect(await service.revalidate(task)).toBeNull();
    expect(
      await service.revalidate({ type: "panel_assigned", key: "20:30", recipientId: 3 })
    ).not.toBeNull();
    const before = f.queries.length;
    expect(
      await service.revalidate({
        type: "panel_assigned",
        key: "4294967295:4294967295",
        recipientId: 3,
      })
    ).toBeNull();
    expect(f.queries.length).toBeGreaterThan(before);
    expect(
      await service.revalidate({ type: "publish_notes", key: "21:31", recipientId: 3 })
    ).toBeNull();
  });

  it("reloads revoked unit scopes without discarding a separate explicit workflow assignment", async () => {
    const { createNotificationDomain } = await domain();
    const f = fixture();
    const service = createNotificationDomain(f.database, { clock });
    const task = { type: "screen_cvs" as const, key: "10", recipientId: 1 };
    f.sqlite.exec("INSERT INTO employee_org_scope_grants VALUES (1,2,0)");
    expect(await service.revalidate(task)).not.toBeNull();
    const taskQuery = () => f.queries.filter((q) => /select distinct/.test(q.sql)).at(-1)!;
    expect(taskQuery().params).toContain(2);
    f.sqlite.exec("DELETE FROM employee_org_scope_grants WHERE employeeId = 1");
    expect(await service.revalidate(task)).not.toBeNull();
    expect(taskQuery().params).not.toContain(2);
    f.sqlite.exec("DELETE FROM rar_recruiters WHERE employeeId = 1");
    expect(await service.revalidate(task)).toBeNull();
  });

  it("keeps own cross-department panel work separate from RAR manager responsibility", async () => {
    const { createNotificationDomain } = await domain();
    const f = fixture();
    const service = createNotificationDomain(f.database, { clock });
    expect(await service.readTasks("panel_assigned")).toEqual([
      { type: "panel_assigned", key: "20:30", recipientId: 3 },
    ]);
    expect(await service.readTasks("publish_notes")).toEqual([
      { type: "publish_notes", key: "21", recipientId: 3 },
    ]);
    expect(await service.readTasks("review_results")).toEqual([]);
    f.sqlite.exec("UPDATE interview_panel_members SET published = 1 WHERE id = 31");
    expect(await service.readTasks("review_results")).toEqual([
      { type: "review_results", key: "21", recipientId: 2 },
    ]);
    f.sqlite.exec("UPDATE rar_applicants SET workflowStateId = 2 WHERE id = 101");
    expect(await service.readTasks("final_assessments")).toEqual([
      { type: "final_assessments", key: "10", recipientId: 2 },
    ]);
  });
});
