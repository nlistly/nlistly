import { getTableName, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withOperationalScope } from "../../scope/operationalScope.js";

const { state, fakeDb } = vi.hoisted(() => {
  const state = {
    results: {} as Record<string, Array<Array<Record<string, unknown>>>>,
    joins: [] as string[],
    conditions: [] as SQL[],
  };
  function from(table: Parameters<typeof getTableName>[0]) {
    const promise = Promise.resolve(state.results[getTableName(table)]?.shift() ?? []);
    const query = {
      then: promise.then.bind(promise),
      where: (condition: SQL) => {
        state.conditions.push(condition);
        return query;
      },
      leftJoin: () => query,
      orderBy: () => query,
      limit: () => query,
      innerJoin: (joined: Parameters<typeof getTableName>[0]) => {
        state.joins.push(getTableName(joined));
        return query;
      },
    };
    return query;
  }
  return { state, fakeDb: { select: () => ({ from }), selectDistinct: () => ({ from }) } };
});
vi.mock("../../index.js", () => ({ db: fakeDb }));
import { createInterviewStore } from "../interviews.js";

afterEach(() => {
  state.results = {};
  state.joins.length = 0;
  state.conditions.length = 0;
});

describe("panel employee identities", () => {
  it("does not require team membership in the scoped panel picker query", async () => {
    state.results.employees = [
      [{ id: 2, firstName: "Panel", lastName: "Member", namecode: "panel", timeZone: "UTC" }],
    ];
    const result = await withOperationalScope(
      { actorEmployeeId: 99, isAdministrator: false, employeeIds: [99], orgUnitIds: [1] },
      () => createInterviewStore().searchEmployees("Panel")
    );
    expect(result.map((employee) => employee.id)).toEqual([2]);
    const condition = new PgDialect().sqlToQuery(state.conditions[0]!);
    expect(condition.sql).not.toContain('"teamId"');
    expect(condition.sql).toContain('"roleId" is not null');
    expect(condition.sql).toContain('"orgUnitId"');
    expect(condition.sql).toContain('"securityRole"');
    expect(condition.sql).toContain('"disabled"');
    expect(condition.params).toEqual(expect.arrayContaining([99, 1, false, "user"]));
  });

  it("rejects orphan panel IDs rather than treating every positive number as an employee", async () => {
    state.results.rar_applicants = [[{ applicantProfileId: 2, employeeId: null }], []];
    state.results.employees = [[{ id: 2 }]];
    const result = await createInterviewStore().panelEligibility({
      applicantId: 44,
      panelMemberIds: [2, 999],
    });
    expect(result).toEqual({ candidate: [], applicants: [], missing: [999] });
    expect(state.joins).toContain("applicants");
  });

  it("does not treat an applicant ID as an employee ID just because the numbers match", async () => {
    state.results.rar_applicants = [[{ applicantProfileId: 2, employeeId: null }], []];
    state.results.employees = [[{ id: 2 }]];
    expect(
      await createInterviewStore().panelEligibility({ applicantId: 44, panelMemberIds: [2] })
    ).toEqual({ candidate: [], applicants: [], missing: [] });
  });

  it("excludes the applicant themselves but keeps employees eligible despite retained recruitment history", async () => {
    state.results.rar_applicants = [
      [{ applicantProfileId: 2, employeeId: 7 }],
      [{ employeeId: 7 }, { employeeId: 8 }],
    ];
    state.results.employees = [[{ id: 7 }, { id: 8 }]];
    expect(
      await createInterviewStore().panelEligibility({ applicantId: 44, panelMemberIds: [7, 8] })
    ).toEqual({ candidate: [7], applicants: [], missing: [] });
  });
});
