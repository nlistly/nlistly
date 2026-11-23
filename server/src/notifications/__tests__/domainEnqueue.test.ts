import { afterEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { notificationFixture } from "../../__tests__/fixtures/domain.fixture.js";
import { defaultEvent } from "../settings.js";
vi.mock("../../db/index.js", () => {
  throw new Error("Immediate producer must not import the configured DB");
});
const now = new Date("2026-11-12T00:00:00Z");
const fixtures: ReturnType<typeof notificationFixture>[] = [];
function fixture() {
  const f = notificationFixture();
  fixtures.push(f);
  return f;
}
afterEach(() => {
  fixtures.splice(0).forEach((f) => f.close());
});
function enable(f: ReturnType<typeof fixture>) {
  f.sqlite
    .prepare("INSERT INTO email_settings (setting_key,value,version) VALUES (?,?,1)")
    .run("panel_assigned", JSON.stringify({ ...defaultEvent("panel_assigned"), enabled: true }));
}

describe("transactional panel assignment producer", () => {
  it("enqueues the exact newly inserted membership in the same business transaction", async () => {
    const subject = await import("../domain.js");
    expect(
      subject.enqueuePanelAssignmentEmails,
      "transaction-bound concrete producer exists"
    ).toBeTypeOf("function");
    const f = fixture();
    enable(f);
    await f.database.transaction(async (tx) => {
      await tx.execute(
        sql`INSERT INTO interview_panel_members (id,interviewId,employeeId,published) VALUES (${32},${20},${1},${0})`
      );
      expect(
        await subject.enqueuePanelAssignmentEmails(tx, {
          interviewId: 20,
          assignments: [{ employeeId: 1, assignmentId: 32 }],
          now,
        })
      ).toBe(1);
      expect(f.sqlite.prepare("SELECT event_key,tasks FROM email_outbox").all()).toEqual([
        {
          event_key: "panel-assignment:32",
          tasks: JSON.stringify([{ key: "20:32", type: "panel_assigned", recipientId: 1 }]),
        },
      ]);
    });
    const insert = f.queries.find((q) => /INSERT INTO email_outbox/.test(q.sql))!;
    expect(insert.sql).toContain("$1");
    expect(insert.sql).not.toContain("panel-assignment:32");
    expect(insert.params).toContain("panel-assignment:32");
    expect(f.queries.filter((q) => q.sql === "begin")).toHaveLength(1);
    expect(f.queries.filter((q) => q.sql === "commit")).toHaveLength(1);
  });

  it("rolls back membership and outbox together after a later business failure", async () => {
    const { enqueuePanelAssignmentEmails } = await import("../domain.js");
    const f = fixture();
    enable(f);
    const failure = new Error("later business audit failed");
    await expect(
      f.database.transaction(async (tx) => {
        await tx.execute(
          sql`INSERT INTO interview_panel_members (id,interviewId,employeeId,published) VALUES (${32},${20},${1},${0})`
        );
        expect(
          await enqueuePanelAssignmentEmails(tx, {
            interviewId: 20,
            assignments: [{ employeeId: 1, assignmentId: 32 }],
            now,
          })
        ).toBe(1);
        throw failure;
      })
    ).rejects.toBe(failure);
    expect(f.sqlite.prepare("SELECT id FROM interview_panel_members WHERE id = 32").all()).toEqual(
      []
    );
    expect(f.sqlite.prepare("SELECT id FROM email_outbox").all()).toEqual([]);
    expect(f.queries.filter((q) => q.sql === "rollback")).toHaveLength(1);
  });

  it("deduplicates retries of an exact membership but permits a genuine remove/re-add revision", async () => {
    const { enqueuePanelAssignmentEmails } = await import("../domain.js");
    const f = fixture();
    enable(f);
    const input = { interviewId: 20, assignments: [{ employeeId: 3, assignmentId: 30 }], now };
    await f.database.transaction(async (tx) => {
      expect(await enqueuePanelAssignmentEmails(tx, input)).toBe(1);
      expect(await enqueuePanelAssignmentEmails(tx, input)).toBe(0);
      await tx.execute(sql`DELETE FROM interview_panel_members WHERE id = ${30}`);
      await tx.execute(
        sql`INSERT INTO interview_panel_members (id,interviewId,employeeId,published) VALUES (${33},${20},${3},${0})`
      );
      expect(
        await enqueuePanelAssignmentEmails(tx, {
          ...input,
          assignments: [{ employeeId: 3, assignmentId: 33 }],
        })
      ).toBe(1);
    });
    expect(f.sqlite.prepare("SELECT event_key FROM email_outbox ORDER BY id").all()).toEqual([
      { event_key: "panel-assignment:30" },
      { event_key: "panel-assignment:33" },
    ]);
  });

  it("suppresses the queued old assignment after the same employee is removed and re-added", async () => {
    const { enqueuePanelAssignmentEmails, createNotificationDomain } = await import("../domain.js");
    const f = fixture();
    enable(f);
    const service = createNotificationDomain(f.database, { clock: () => now });
    await f.database.transaction(async (tx) => {
      expect(
        await enqueuePanelAssignmentEmails(tx, {
          interviewId: 20,
          assignments: [{ employeeId: 3, assignmentId: 30 }],
          now,
        })
      ).toBe(1);
    });
    const queued = () =>
      f.sqlite
        .prepare("SELECT tasks FROM email_outbox ORDER BY id")
        .all()
        .map((row) => JSON.parse(String(row.tasks))[0] as import("@nlistly/shared").EmailTask);
    const oldTask = queued()[0]!;
    expect(await service.revalidate(oldTask)).not.toBeNull();
    await f.database.transaction(async (tx) => {
      await tx.execute(sql`DELETE FROM interview_panel_members WHERE id = ${30}`);
      await tx.execute(
        sql`INSERT INTO interview_panel_members (id,interviewId,employeeId,published) VALUES (${33},${20},${3},${0})`
      );
      expect(
        await enqueuePanelAssignmentEmails(tx, {
          interviewId: 20,
          assignments: [{ employeeId: 3, assignmentId: 33 }],
          now,
        })
      ).toBe(1);
    });
    expect(
      await service.revalidate(oldTask),
      "removed membership must not resurrect on the same employee's new membership"
    ).toBeNull();
    const newTask = queued()[1]!;
    expect(await service.revalidate(newTask)).not.toBeNull();
    expect([oldTask.key, newTask.key]).toEqual(["20:30", "20:33"]);
    expect(await service.readTasks("panel_assigned")).toEqual([newTask]);
  });

  it.each(["absent", "disabled", "scheduled"])(
    "skips %s settings without writing an outbox event",
    async (kind) => {
      const { enqueuePanelAssignmentEmails } = await import("../domain.js");
      const f = fixture();
      if (kind !== "absent")
        f.sqlite
          .prepare("INSERT INTO email_settings (setting_key,value,version) VALUES (?,?,1)")
          .run(
            "panel_assigned",
            JSON.stringify({
              ...defaultEvent("panel_assigned"),
              enabled: kind !== "disabled",
              cadence: kind === "scheduled" ? "daily" : "immediate",
            })
          );
      await f.database.transaction(async (tx) => {
        expect(
          await enqueuePanelAssignmentEmails(tx, {
            interviewId: 20,
            assignments: [{ employeeId: 3, assignmentId: 30 }],
            now,
          })
        ).toBe(0);
      });
      expect(f.sqlite.prepare("SELECT id FROM email_outbox").all()).toEqual([]);
    }
  );

  it("does no scan or enqueue for unchanged-panel/reschedule events", async () => {
    const { enqueuePanelAssignmentEmails } = await import("../domain.js");
    const f = fixture();
    enable(f);
    await f.database.transaction(async (tx) => {
      const before = f.queries.length;
      expect(
        await enqueuePanelAssignmentEmails(tx, { interviewId: 20, assignments: [], now })
      ).toBe(0);
      expect(f.queries).toHaveLength(before);
    });
  });

  it.each([
    ["missing membership", "DELETE FROM interview_panel_members WHERE id = 30"],
    [
      "another employee's membership",
      "UPDATE interview_panel_members SET employeeId = 4 WHERE id = 30",
    ],
    [
      "another interview's membership",
      "UPDATE interview_panel_members SET interviewId = 999 WHERE id = 30",
    ],
    ["inactive panellist", "UPDATE employees SET disabled = 1 WHERE id = 3"],
    ["roleless panellist", "UPDATE employees SET securityRole = NULL WHERE id = 3"],
    ["missing email", "UPDATE employees SET email = NULL WHERE id = 3"],
    ["completed notes", "UPDATE interview_panel_members SET published = 1 WHERE id = 30"],
  ])("skips %s", async (_name, mutation) => {
    const { enqueuePanelAssignmentEmails } = await import("../domain.js");
    const f = fixture();
    enable(f);
    f.sqlite.exec(mutation!);
    await f.database.transaction(async (tx) => {
      expect(
        await enqueuePanelAssignmentEmails(tx, {
          interviewId: 20,
          assignments: [{ employeeId: 3, assignmentId: 30 }],
          now,
        })
      ).toBe(0);
    });
    expect(f.sqlite.prepare("SELECT id FROM email_outbox").all()).toEqual([]);
  });

  it("preserves non-duplicate driver causes and aborts the business transaction", async () => {
    const { enqueuePanelAssignmentEmails } = await import("../domain.js");
    const f = fixture();
    enable(f);
    const failure = Object.assign(new Error("synthetic storage failure"), { code: "53100" });
    f.failOutbox(failure);
    await expect(
      f.database.transaction(async (tx) => {
        await tx.execute(
          sql`INSERT INTO interview_panel_members (id,interviewId,employeeId,published) VALUES (${32},${20},${1},${0})`
        );
        await enqueuePanelAssignmentEmails(tx, {
          interviewId: 20,
          assignments: [{ employeeId: 1, assignmentId: 32 }],
          now,
        });
      })
    ).rejects.toMatchObject({ cause: failure });
    expect(f.sqlite.prepare("SELECT id FROM interview_panel_members WHERE id = 32").all()).toEqual(
      []
    );
  });

  it("uses real builder bindings for hostile strings, dates and rejects binding arity mismatches", async () => {
    const { createDrizzleEmailSession } = await import("../domain.js");
    const f = fixture();
    const hostile = "'); DROP TABLE employees; -- ?";
    await f.database.transaction(async (tx) => {
      const session = createDrizzleEmailSession(tx);
      const { rows } = await session.query("SELECT $1 AS payload, $2 AS instant", [hostile, now]);
      expect(rows).toEqual([{ payload: hostile, instant: "2026-11-12T00:00:00.000Z" }]);
      const before = f.queries.length;
      await expect(session.query("SELECT $1", [])).rejects.toThrow("placeholder count");
      expect(f.queries).toHaveLength(before);
    });
    const query = f.queries.find((q) => q.sql === "SELECT $1 AS payload, $2 AS instant")!;
    expect(query.params).toEqual([hostile, now]);
    expect(f.sqlite.prepare("SELECT count(*) AS n FROM employees").get()).toEqual({ n: 5 });
  });

  it("rejects malformed producer identifiers before any settings or membership query", async () => {
    const { enqueuePanelAssignmentEmails } = await import("../domain.js");
    const f = fixture();
    enable(f);
    await f.database.transaction(async (tx) => {
      const before = f.queries.length;
      await expect(
        enqueuePanelAssignmentEmails(tx, {
          interviewId: 20,
          assignments: [{ employeeId: 3, assignmentId: 0 }],
          now,
        })
      ).rejects.toThrow("Invalid panel assignment email input");
      expect(f.queries).toHaveLength(before);
    });
  });
});
