import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmailEventType, EmailTask } from "@nlistly/shared";
import { notificationFixture } from "../../__tests__/fixtures/domain.fixture.js";
import * as notificationDomain from "../domain.js";

vi.mock("../../db/index.js", () => {
  throw new Error("Push task domain must not import the configured DB");
});
vi.mock("dotenv", () => {
  throw new Error("Push task domain must not load environment files");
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

// Offer updates have separate real-engine coverage in offers.postgresql.test.ts.
const targets: Record<
  Exclude<EmailEventType, "offer_updates" | "induction_work">,
  EmailTask & { type: Exclude<EmailEventType, "induction_work"> }
> = {
  screen_cvs: { type: "screen_cvs", key: "10", recipientId: 1 },
  panel_assigned: { type: "panel_assigned", key: "20:30", recipientId: 3 },
  publish_notes: { type: "publish_notes", key: "21", recipientId: 3 },
  review_results: { type: "review_results", key: "21", recipientId: 2 },
  final_assessments: { type: "final_assessments", key: "10", recipientId: 2 },
};
const paths: Record<Exclude<EmailEventType, "induction_work">, string> = {
  screen_cvs: "/rar/10",
  panel_assigned: "/interviews/20",
  publish_notes: "/interviews/21",
  review_results: "/interview-review/soft-skills/101",
  final_assessments: "/final-assessments/10",
  offer_updates: "/offers/101",
};
function ready(f: ReturnType<typeof fixture>) {
  f.sqlite.exec(`
    UPDATE rar_applicants SET workflowStateId = 2 WHERE id = 101;
    INSERT INTO interview_review_overrides VALUES (1,21);
  `);
}

describe("transport-independent push task domain (hermetic SQL policy)", () => {
  it("rejects invalid recipient IDs and event types before reading any recipient", async () => {
    const f = fixture();
    const service = notificationDomain.createPushTaskDomain(f.database, { clock });
    for (const recipientId of [0, -1, 1.5, NaN, Infinity, 4294967296, "1", null, undefined]) {
      expect(await service.readTasks(recipientId as number, "screen_cvs")).toEqual([]);
      expect(f.queries).toEqual([]);
    }
    for (const type of ["unknown", " screen_cvs", "SCREEN_CVS", null, undefined, 1]) {
      expect(await service.readTasks(1, type as EmailEventType)).toEqual([]);
      expect(f.queries).toEqual([]);
    }
  });

  it("rejects malformed task identities before revalidation SQL without normalising them", async () => {
    const f = fixture();
    const service = notificationDomain.createPushTaskDomain(f.database, { clock });
    const task: EmailTask = { type: "screen_cvs", key: "10", recipientId: 1 };
    const invalid: unknown[] = [
      ...[0, -1, 1.5, NaN, Infinity, 4294967296, "1", null, undefined].map((recipientId) => ({
        ...task,
        recipientId,
      })),
      ...["unknown", " screen_cvs", "SCREEN_CVS", null, undefined, 1].map((type) => ({
        ...task,
        type,
      })),
      ...["010", "1e1", " 10", "+10", "10.0", "10/../12", "0", "4294967296", "10\n", 10, null].map(
        (key) => ({ ...task, key })
      ),
      ...[
        "20",
        "020:30",
        "20:030",
        "20:0",
        "20:4294967296",
        "20:3e1",
        "20:30\n",
        "20:30:1",
        "20:",
        ":30",
      ].map((key) => ({ type: "panel_assigned", key, recipientId: 3 })),
      { type: "publish_notes", key: "21:31", recipientId: 3 },
    ];
    for (const candidate of invalid) {
      expect(
        await service.revalidate(candidate as EmailTask),
        JSON.stringify(candidate)
      ).toBeNull();
      expect(f.queries).toEqual([]);
    }
  });

  it.each(Object.values(targets))(
    "returns the minimal current destination for $type",
    async (task) => {
      const f = fixture();
      ready(f);
      f.sqlite.exec("UPDATE employees SET email = NULL");
      const service = notificationDomain.createPushTaskDomain(f.database, { clock });
      expect(await service.readTasks(task.recipientId, task.type)).toEqual([task]);
      f.queries.length = 0;
      expect(await service.revalidate(task)).toEqual({ path: paths[task.type] });
      const recipientQuery = f.queries.find((query) => /^select/i.test(query.sql))!;
      expect(recipientQuery.sql).toContain('"employees"."id" =');
      expect(recipientQuery.params.at(-1)).toBe(task.recipientId);
      expect(f.queries[0]!.sql).toBe("begin isolation level repeatable read read only");
    }
  );

  it.each(
    Object.values(targets).flatMap((task) =>
      [
        ["disabled", "disabled = 1"],
        ["roleless", "securityRole = NULL"],
        ["unsupported role", "securityRole = 'unknown'"],
        ["missing namecode", "namecode = NULL"],
      ].map(([state, mutation]) => ({ task, state, mutation }))
    )
  )("refuses $task.type for a current $state recipient", async ({ task, mutation }) => {
    const f = fixture();
    ready(f);
    const service = notificationDomain.createPushTaskDomain(f.database, { clock });
    expect(await service.revalidate(task)).toEqual({ path: paths[task.type] });
    f.sqlite.exec(`UPDATE employees SET ${mutation} WHERE id = ${task.recipientId}`);
    expect(await service.readTasks(task.recipientId, task.type)).toEqual([]);
    expect(await service.revalidate(task)).toBeNull();
  });

  it.each([
    ["screen_cvs", "user"],
    ["review_results", "recruiter"],
    ["final_assessments", "recruiter"],
  ] as const)("refuses the lower %s action tier", async (type, role) => {
    const f = fixture();
    ready(f);
    const task = targets[type];
    const service = notificationDomain.createPushTaskDomain(f.database, { clock });
    expect(await service.revalidate(task)).not.toBeNull();
    f.sqlite
      .prepare("UPDATE employees SET securityRole = ? WHERE id = ?")
      .run(role, task.recipientId);
    expect(await service.readTasks(task.recipientId, type)).toEqual([]);
    expect(await service.revalidate(task)).toBeNull();
  });

  it("does not subscribe visible ancestors, administrators, unit grants or legacy creators", async () => {
    const f = fixture();
    ready(f);
    f.sqlite.exec("INSERT INTO employee_org_scope_grants VALUES (5,1,1)");
    const service = notificationDomain.createPushTaskDomain(f.database, { clock });
    for (const task of Object.values(targets)) {
      for (const recipientId of [4, 5]) {
        const forged = { ...task, recipientId };
        expect(await service.readTasks(recipientId, task.type)).not.toContainEqual(forged);
        expect(await service.revalidate(forged)).toBeNull();
      }
    }
    expect(await service.readTasks(4, "screen_cvs")).toEqual([
      { type: "screen_cvs", key: "12", recipientId: 4 },
    ]);
    expect(await service.revalidate({ type: "screen_cvs", key: "11", recipientId: 1 })).toBeNull();
    expect(await service.readTasks(999, "screen_cvs")).toEqual([]);
    expect(await service.revalidate({ ...targets.screen_cvs, recipientId: 999 })).toBeNull();
  });

  it("reloads grants and named owners without turning department employment into authority", async () => {
    const f = fixture();
    ready(f);
    const service = notificationDomain.createPushTaskDomain(f.database, { clock });
    f.sqlite.exec("INSERT INTO employee_org_scope_grants VALUES (1,2,0)");
    expect(await service.revalidate(targets.screen_cvs)).not.toBeNull();
    const taskQuery = () =>
      f.queries.filter((query) => /^select distinct/i.test(query.sql)).at(-1)!;
    expect(taskQuery().params).toContain(2);
    f.sqlite.exec("DELETE FROM employee_org_scope_grants WHERE employeeId = 1");
    expect(await service.revalidate(targets.screen_cvs)).not.toBeNull();
    expect(taskQuery().params).not.toContain(2);
    f.sqlite.exec("DELETE FROM rar_recruiters WHERE employeeId = 1");
    expect(await service.revalidate(targets.screen_cvs)).toBeNull();
    expect(await service.readTasks(1, "screen_cvs")).toEqual([]);
    f.sqlite.exec("UPDATE rars SET hiringManagerEmployeeId = 5 WHERE id = 10");
    for (const type of ["review_results", "final_assessments"] as const) {
      expect(await service.revalidate(targets[type])).toBeNull();
      expect(await service.readTasks(2, type)).toEqual([]);
      expect(await service.revalidate({ ...targets[type], recipientId: 5 })).toEqual({
        path: paths[type],
      });
    }
  });

  it.each([
    { task: targets.panel_assigned, applicationId: 100 },
    { task: targets.publish_notes, applicationId: 101 },
  ])(
    "retains explicit linked-candidate self-exclusion for $task.type",
    async ({ task, applicationId }) => {
      const f = fixture();
      const service = notificationDomain.createPushTaskDomain(f.database, { clock });
      f.sqlite.exec(
        `INSERT INTO applicants VALUES (3,NULL); UPDATE rar_applicants SET applicantId = 3 WHERE id = ${applicationId}`
      );
      expect(await service.readTasks(3, task.type)).toEqual([task]);
      expect(await service.revalidate(task)).not.toBeNull();
      f.sqlite.exec("UPDATE applicants SET employeeId = 3 WHERE id = 3");
      expect(await service.readTasks(3, task.type)).toEqual([]);
      expect(await service.revalidate(task)).toBeNull();
    }
  );

  it("requires the exact current panel revision after removal and re-addition", async () => {
    const f = fixture();
    const service = notificationDomain.createPushTaskDomain(f.database, { clock });
    const old = targets.panel_assigned;
    expect(await service.revalidate(old)).toEqual({ path: "/interviews/20" });
    for (const key of ["20:31", "21:30"])
      expect(await service.revalidate({ ...old, key })).toBeNull();
    expect(await service.revalidate({ ...old, recipientId: 4 })).toBeNull();
    f.sqlite.exec("DELETE FROM interview_panel_members WHERE id = 30");
    expect(await service.revalidate(old)).toBeNull();
    f.sqlite.exec("INSERT INTO interview_panel_members VALUES (32,20,3,0,NULL)");
    const current = { ...old, key: "20:32" };
    expect(await service.readTasks(3, "panel_assigned")).toEqual([current]);
    expect(await service.revalidate(old)).toBeNull();
    expect(await service.revalidate(current)).toEqual({ path: "/interviews/20" });
  });

  it.each([
    ["screen_cvs", "UPDATE rar_applicants SET workflowStateId = 3 WHERE rarId = 10"],
    ["screen_cvs", "UPDATE rars SET statusId = 2 WHERE id = 10"],
    ["panel_assigned", "UPDATE interview_panel_members SET published = 1 WHERE id = 30"],
    ["panel_assigned", "INSERT INTO interview_review_decisions VALUES (1,20,'PRIVATE DECISION')"],
    ["publish_notes", "UPDATE interview_panel_members SET published = 1 WHERE id = 31"],
    ["publish_notes", "INSERT INTO interview_review_decisions VALUES (1,21,'PRIVATE DECISION')"],
    ["review_results", "INSERT INTO interview_review_decisions VALUES (1,21,'PRIVATE DECISION')"],
    ["final_assessments", "UPDATE rar_applicants SET workflowStateId = 3 WHERE id = 101"],
  ] as const)("suppresses completed %s work after %s", async (type, mutation) => {
    const f = fixture();
    ready(f);
    const task = targets[type];
    const service = notificationDomain.createPushTaskDomain(f.database, { clock });
    expect(await service.revalidate(task)).not.toBeNull();
    f.sqlite.exec(mutation);
    expect(await service.readTasks(task.recipientId, type)).toEqual([]);
    expect(await service.revalidate(task)).toBeNull();
  });

  it.each([null, "invalid mailbox\r\nheader"])(
    "reads and revalidates only the requested recipient without a mailbox (%s)",
    async (email) => {
      const f = fixture();
      f.sqlite.prepare("UPDATE employees SET email = ? WHERE id = 1").run(email);
      expect(notificationDomain.createPushTaskDomain).toBeTypeOf("function");
      const service = notificationDomain.createPushTaskDomain(f.database, { clock });
      const task = { type: "screen_cvs" as const, key: "10", recipientId: 1 };

      expect(await service.readTasks(1, "screen_cvs")).toEqual([task]);
      const firstRecipientQuery = f.queries.find((query) => /^select/i.test(query.sql))!;
      expect(firstRecipientQuery.sql).toContain('"employees"."id" =');
      expect(firstRecipientQuery.params.at(-1)).toBe(1);
      expect(await service.revalidate(task)).toEqual({ path: "/rar/10" });
      expect(
        f.queries.filter((query) => query.sql === "begin isolation level repeatable read read only")
      ).toHaveLength(2);
      expect(f.queries.some((query) => /email_settings|email_outbox/.test(query.sql))).toBe(false);

      const emailDomain = notificationDomain.createNotificationDomain(f.database, { clock });
      expect(await emailDomain.readTasks("screen_cvs")).not.toContainEqual(task);
      expect(await emailDomain.revalidate(task)).toBeNull();
    }
  );
});
