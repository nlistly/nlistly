import { describe, expect, it, vi } from "vitest";
import { createInterviewJobStore } from "../interviewJob.js";
import {
  expectedInterviewJob,
  interviewJobFixture,
} from "../../../__tests__/fixtures/interviewJobFixture.js";

vi.mock("../../index.js", () => ({ db: undefined }));

describe("panel-only job summary (real store, hermetic SQL driver)", () => {
  it("returns only the approved job context to an own-panel user outside ordinary RAR scope", async () => {
    const fixture = interviewJobFixture();
    const transaction = vi.spyOn(fixture.database, "transaction");
    const store = createInterviewJobStore(
      fixture.database as unknown as Parameters<typeof createInterviewJobStore>[0]
    );
    expect(await store.get(12, "panel-user")).toEqual(expectedInterviewJob);
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "repeatable read",
      accessMode: "read only",
    });
    expect(
      fixture.operations.every((operation) => ["select", "transaction"].includes(operation.kind))
    ).toBe(true);
  });

  it.each(["user", "recruiter", "manager", "admin"])(
    "permits a current %s panelist, never an unassigned same-role caller",
    async (role) => {
      const fixture = interviewJobFixture();
      const store = createInterviewJobStore(
        fixture.database as unknown as Parameters<typeof createInterviewJobStore>[0]
      );
      expect(await store.get(12, `panel-${role}`)).toEqual(expectedInterviewJob);
      expect(await store.get(12, `other-${role}`)).toBeUndefined();
      expect(await store.get(13, `panel-${role}`)).toBeUndefined();
      expect(await store.get(999, `panel-${role}`)).toBeUndefined();
    }
  );

  it.each([
    { disabled: true },
    { securityRole: null },
    { securityRole: "USER" },
    { securityRole: "user " },
    { securityRole: "unsupported" },
  ])("refuses current ineligible actor %j before reading job records", async (changes) => {
    const fixture = interviewJobFixture();
    Object.assign(fixture.rows.employees[0]!, changes);
    const store = createInterviewJobStore(
      fixture.database as unknown as Parameters<typeof createInterviewJobStore>[0]
    );
    expect(await store.get(12, "panel-user")).toBeUndefined();
    expect(
      fixture.operations
        .filter((operation) => operation.kind === "select")
        .map((operation) => operation.table)
    ).toEqual(["employees"]);
  });

  it("rechecks panel and explicit employee-candidate links on subsequent reads", async () => {
    const fixture = interviewJobFixture();
    const store = createInterviewJobStore(
      fixture.database as unknown as Parameters<typeof createInterviewJobStore>[0]
    );
    expect(await store.get(12, "panel-user")).toEqual(expectedInterviewJob);
    fixture.rows.applicants[0]!.employeeId = 1;
    expect(await store.get(12, "panel-user")).toBeUndefined();
    fixture.rows.applicants[0]!.employeeId = null;
    fixture.rows.interview_panel_members = fixture.rows.interview_panel_members!.filter(
      (row) => row.employeeId !== 1
    );
    expect(await store.get(12, "panel-user")).toBeUndefined();
  });

  it("takes parent context only from the interview's actual application, with no source-field leakage", async () => {
    const fixture = interviewJobFixture();
    const store = createInterviewJobStore(
      fixture.database as unknown as Parameters<typeof createInterviewJobStore>[0]
    );
    const first = await store.get(12, "panel-user");
    expect(Object.keys(first!).sort()).toEqual(Object.keys(expectedInterviewJob).sort());
    expect(JSON.stringify(first)).not.toContain("PRIVATE_");
    expect(
      fixture.operations
        .filter((operation) => operation.kind === "select")
        .map((operation) => operation.table)
    ).toEqual(["employees", "interviews"]);
    fixture.rows.rar_applicants[0]!.rarId = 21;
    expect(await store.get(12, "panel-user")).toMatchObject({
      rarId: 21,
      req: "PRIVATE_OTHER_REQ",
      roleName: "PRIVATE_OTHER_ROLE",
    });
  });

  it("does not infer access for unmatched/deleted identities or broken parent relationships", async () => {
    const fixture = interviewJobFixture();
    const store = createInterviewJobStore(
      fixture.database as unknown as Parameters<typeof createInterviewJobStore>[0]
    );
    expect(await store.get(12, "missing")).toBeUndefined();
    fixture.rows.rars = [];
    expect(await store.get(12, "panel-user")).toBeUndefined();
  });
});
