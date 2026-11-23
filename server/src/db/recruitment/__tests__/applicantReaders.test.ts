import { beforeEach, describe, expect, it, vi } from "vitest";

import { createHomeActionStore, ACTION_IDS } from "../homeActions.js";
import { createApplicantNoteStore } from "../applicantNotes.js";
import { createReportStore } from "../reports.js";
const captured = vi.hoisted(() => ({ queries: [] as Array<{ sql: string; params: unknown[] }> }));
vi.mock("../../index.js", async () => {
  const { drizzle: createDatabase } = await import("drizzle-orm/pg-proxy");
  return {
    db: createDatabase(async (sql, params) => {
      captured.queries.push({ sql, params });
      return { rows: [] };
    }),
  };
});
beforeEach(() => {
  captured.queries.length = 0;
});
const now = new Date("2026-11-01T00:00:00Z");
describe("applicant/staff read SQL", () => {
  it.each([
    ACTION_IDS.SCHEDULE_INTERVIEWS,
    ACTION_IDS.OFFER_CANDIDATES,
    ACTION_IDS.UPCOMING_INTERVIEWS,
    ACTION_IDS.PUBLISH_NOTES,
    ACTION_IDS.REVIEW_RESULTS,
  ])("reads applicant names for %s, not employee names", async (action) => {
    await createHomeActionStore().items(action, 42, now);
    const query = captured.queries.at(-1)!;
    expect(query.sql).toContain('"applicants"."firstName"');
    expect(query.sql).toContain('"rar_applicants"."applicantId" = "applicants"."id"');
    expect(query.sql).not.toContain('"people"');
    if (
      [ACTION_IDS.UPCOMING_INTERVIEWS, ACTION_IDS.PUBLISH_NOTES].includes(
        action as typeof ACTION_IDS.UPCOMING_INTERVIEWS
      )
    ) {
      expect(query.sql).toMatch(/"interview_panel_members"\."employeeId" = \$\d+/);
      expect(query.params).toContain(42);
    }
  });
  it("resolves note author display names only through employees", async () => {
    await createApplicantNoteStore().list(71);
    const query = captured.queries.at(-1)!;
    expect(query.sql).toContain(
      'left join "employees" on "employees"."id" = "applicant_notes"."employeeId"'
    );
    expect(query.sql).not.toContain('"applicants"');
    expect(query.sql).not.toContain('"people"');
  });
  it("keeps recruitment reporting application-based, including historical Hired records", async () => {
    const report = await createReportStore().pipeline(now);
    expect(report.totals.applicants).toBe(0);
    const statements = captured.queries.map((q) => q.sql).join("\n");
    expect(statements).toContain('count("rar_applicants"."id")');
    expect(statements).not.toMatch(/"(?:people|employees|applicants)"/);
  });
});
