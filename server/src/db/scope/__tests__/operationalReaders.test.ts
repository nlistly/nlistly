import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRarStore } from "../../recruitment/rars.js";
import { createEmployeeStore } from "../../people/employees.js";
import { createApplicantStore } from "../../recruitment/applicants.js";
import { createApplicantNoteStore } from "../../recruitment/applicantNotes.js";
import { createApplicantProfileStore } from "../../recruitment/applicantProfiles.js";
import { createHomeActionStore, ACTION_IDS } from "../../recruitment/homeActions.js";
import { createReportStore } from "../../recruitment/reports.js";
import { withOperationalScope } from "../operationalScope.js";
const captured = vi.hoisted(() => ({ queries: [] as Array<{ sql: string; params: unknown[] }> }));
vi.mock("../../index.js", async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  return {
    db: drizzle(async (sql, params) => {
      captured.queries.push({ sql, params });
      return { rows: [] };
    }),
  };
});
const scope = { actorEmployeeId: 7, isAdministrator: false, employeeIds: [7, 8], orgUnitIds: [30] };
beforeEach(() => {
  captured.queries.length = 0;
});

describe("operational SQL readers", () => {
  it.each([
    ["RAR list", () => createRarStore().list()],
    ["employee list", () => createEmployeeStore().list()],
    ["employee lookup", () => createEmployeeStore().findById(900)],
    ["applications", () => createApplicantStore().list()],
    ["RAR application count", () => createApplicantStore().countByRar(900)],
    ["application lookup", () => createApplicantStore().get(900)],
    ["application history", () => createApplicantStore().history(900)],
    ["application notes", () => createApplicantNoteStore().list(900)],
    ["profile list", () => createApplicantProfileStore().list()],
    ["screening count/items", () => createHomeActionStore().items(ACTION_IDS.SCREEN_CVS, 7)],
    [
      "scheduling count/items",
      () => createHomeActionStore().items(ACTION_IDS.SCHEDULE_INTERVIEWS, 7),
    ],
    ["review queue", () => createHomeActionStore().items(ACTION_IDS.REVIEW_RESULTS, 7)],
  ] as const)("applies authorised scope in SQL for %s", async (_name, read) => {
    await withOperationalScope(scope, read);
    const query = captured.queries[0]!;
    expect(query.sql).toMatch(/where .*?(orgUnitId|exists)/s);
    expect(query.params).toContain(30);
  });
  it("scopes every business source before pipeline grouping or totals", async () => {
    await withOperationalScope(scope, () =>
      createReportStore().pipeline(new Date("2026-11-01T00:00:00Z"))
    );
    const business = captured.queries.filter((query) =>
      /(?:from|join) "(?:rars|rar_applicants|audit_events)"/.test(query.sql)
    );
    expect(business.length).toBeGreaterThan(5);
    for (const query of business) expect(query.params, query.sql).toContain(30);
  });
});
