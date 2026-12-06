import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { loadOrganisationScope } from "../../organisation/organisation.js";
import { withOperationalScope } from "../../scope/operationalScope.js";
import * as s from "../../schema.js";
import { createInductionStore } from "../store.js";

const state = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../../index.js", () => ({
  get db() {
    return state.database;
  },
  checkDatabase: async () => true,
}));

const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("induction preview snapshot authority on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let store: ReturnType<typeof createInductionStore>;
  let adminId: number;
  let coordinatorId: number;
  let inductionId: number;
  let teamId: number;

  beforeEach(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    state.database = f.database;
    store = createInductionStore(f.database);
    const [admin, coordinator, employee] = await f.database
      .insert(s.employees)
      .values([
        {
          namecode: "snapshot-admin",
          firstName: "Snapshot",
          lastName: "Administrator",
          securityRole: "admin",
        },
        {
          namecode: "snapshot-coordinator",
          firstName: "Snapshot",
          lastName: "Coordinator",
          securityRole: "induction",
        },
        { firstName: "Protected", lastName: "Starter" },
      ])
      .returning();
    adminId = admin.id;
    coordinatorId = coordinator.id;
    await f.database.insert(s.employeeOrgScopeGrants).values({
      employeeId: coordinatorId,
      orgUnitId: 1,
      includeDescendants: false,
    });
    const [team] = await f.database
      .insert(s.teams)
      .values({ name: "Protected squad", orgUnitId: 1 })
      .returning();
    teamId = team.id;
    const category = await store.saveCategory("snapshot-admin", {
      name: "Restricted setup",
      enabled: true,
      sortOrder: 10,
    });
    await store.saveTemplate("snapshot-admin", {
      title: "Restricted starter setup",
      description: null,
      phase: "pre-induction",
      categoryId: category.id,
      enabled: true,
      targets: { roleIds: [], disciplineIds: [], teamIds: [teamId] },
    });
    const cohort = await store.saveCohort("snapshot-admin", {
      name: "Snapshot cohort",
      plannedInductionStartDate: "2027-01-12",
    });
    const induction = await store.manual("snapshot-admin", {
      employeeId: employee.id,
      cohortId: cohort.id,
    });
    inductionId = induction.id;
  }, 120000);

  afterEach(async () => f?.cleanup());

  it.each(["department grant revoked", "administrator demoted"] as const)(
    "refuses a preview after %s even with detached pre-parser scope",
    async (change) => {
      const username =
        change === "administrator demoted" ? "snapshot-admin" : "snapshot-coordinator";
      const placement = { orgUnitId: 1, roleId: null, teamId };
      const control = await store.previewPlacement(username, inductionId, placement);
      expect(control.add).toHaveLength(1);
      expect(control.add[0].title).toBe("Restricted starter setup");

      // Ordinary POST middleware can capture this before parsing. The preview
      // opens its own later snapshot, after a separately committed revocation.
      const detachedScope = await loadOrganisationScope(f.database, username);
      if (change === "administrator demoted") {
        await f.database
          .update(s.employees)
          .set({ securityRole: "induction" })
          .where(eq(s.employees.id, adminId));
      } else {
        await f.database
          .delete(s.employeeOrgScopeGrants)
          .where(eq(s.employeeOrgScopeGrants.employeeId, coordinatorId));
      }
      await expect(
        withOperationalScope(detachedScope, () =>
          store.previewPlacement(username, inductionId, placement)
        )
      ).rejects.toMatchObject({ status: 404, code: "induction_not_found" });
    }
  );
});
