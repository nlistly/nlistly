import { describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/pg-proxy";
import { createInterviewCalendarStore } from "../../recruitment/interviewCalendar.js";
import { createCapabilityCatalogueStore } from "../../capability/capabilityCatalogue.js";
import { createAvailabilityStore } from "../availability.js";
import { withOperationalScope } from "../operationalScope.js";
const scope = { actorEmployeeId: 7, isAdministrator: false, employeeIds: [7, 8], orgUnitIds: [30] };
vi.mock("../../organisation/organisation.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../organisation/organisation.js")>()),
  loadOrganisationScope: async () => scope,
}));
vi.mock("../../capability/capabilityAppointments.js", () => ({
  createCapabilityAppointmentStore: () => ({ resolveActor: async () => ({ employeeId: 7 }) }),
}));
vi.mock("../../index.js", () => ({ db: undefined }));
function harness(actor = false) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const connection = drizzle(async (sql, params) => {
    queries.push({ sql, params });
    return {
      rows:
        actor && sql.includes('from "employees"') && !sql.includes("join")
          ? [[7, "recruiter", false]]
          : [],
    };
  });
  const database = Object.assign(connection, {
    transaction: async (callback: (tx: typeof connection) => unknown) => callback(connection),
  });
  return { queries, database };
}
describe("calendar, availability and non-basic directory scope", () => {
  it("scopes calendar reads in the same transaction as active actor resolution", async () => {
    const { queries, database } = harness(true);
    await createInterviewCalendarStore(database as never).get(99, "scheduler");
    const booking = queries.find((query) => query.sql.includes('from "interviews"'))!;
    expect(booking.params).toContain(30);
  });
  it("does not use company-wide basic Org permission for qualification directory data", async () => {
    const { queries, database } = harness();
    await createCapabilityCatalogueStore(database as never).directory("manager");
    const people = queries.find((query) => query.sql.includes('from "employees"'))!;
    expect(people.params).toContain(30);
    const awards = queries.find((query) =>
      query.sql.includes('from "employee_competency_awards"')
    )!;
    expect(awards.params).toContain(30);
  });
  it("scopes employee availability direct-ID reads", async () => {
    const { queries, database } = harness();
    await withOperationalScope(scope, () =>
      createAvailabilityStore(database as never).forEmployee(99)
    );
    expect(queries[0]!.params).toContain(30);
  });
});
