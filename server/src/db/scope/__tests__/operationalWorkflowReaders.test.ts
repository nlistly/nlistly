import { beforeEach, describe, expect, it, vi } from "vitest";
import { createInterviewStore } from "../../recruitment/interviews.js";
import { createReviewStore } from "../../recruitment/review.js";
import { createSuggestionStore } from "../../recruitment/suggestions.js";
import { createAdminStore } from "../../settings/admin.js";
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
describe("workflow and option SQL scope", () => {
  it.each([
    ["interview list", () => createInterviewStore().listAll()],
    ["RAR interviews", () => createInterviewStore().listByRar(999)],
    ["interview lookup", () => createInterviewStore().find(999, "technical")],
    ["interview count", () => createInterviewStore().countByApplicant(999)],
    [
      "interview own-question lookup",
      () => createInterviewStore().listQuestionsForInterview(999, 123),
    ],
    ["review lookup", () => createReviewStore().get(999, "technical")],
    ["panellist search", () => createInterviewStore().searchEmployees("Jane")],
    [
      "suggestions",
      () =>
        createSuggestionStore().suggest({
          applicantId: 999,
          typeName: "technical",
          locationId: 1,
          days: 1,
          now: new Date(),
        }),
    ],
    [
      "availability calendar",
      () =>
        createSuggestionStore().availabilityWeek({
          applicantId: 999,
          typeName: "technical",
          locationId: 1,
          now: new Date(),
        }),
    ],
  ] as const)("scopes %s at its SQL resource boundary", async (_name, read) => {
    await withOperationalScope<Promise<unknown>>(scope, read);
    expect(captured.queries[0]!.params).toContain(30);
  });
  it("projects only opaque busy markers for out-of-scope booking conflicts", async () => {
    await withOperationalScope(scope, () =>
      createInterviewStore().findConflicts({
        applicantId: 999,
        start: new Date("2026-11-01T00:00:00Z"),
        durationMinutes: 60,
        panelMemberIds: [8],
        roomId: 1,
      })
    );
    const occupancy = captured.queries.filter(
      (query) => query.sql.includes('"scheduledAt"') && query.sql.includes('from "interviews"')
    );
    expect(occupancy.length).toBeGreaterThan(0);
    for (const query of occupancy)
      expect(query.sql.slice(0, query.sql.indexOf(" from "))).toContain("case when");
  });
  it("scopes the question bank itself, not a filtered response after a global fetch", async () => {
    await withOperationalScope(scope, () => createAdminStore().list());
    const query = captured.queries.find((query) =>
      query.sql.includes('from "interview_questions"')
    )!;
    expect(query.sql).toContain("where");
    expect(query.params).toContain(30);
  });
});
