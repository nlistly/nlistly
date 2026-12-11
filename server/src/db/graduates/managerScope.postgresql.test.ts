import { eq } from "drizzle-orm";
import type { GraduateCommand } from "@nlistly/shared";
import { describe, expect, it } from "vitest";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { createInductionStore } from "../induction/store.js";
import * as schema from "../schema.js";
import { createGraduateStore } from "./store.js";

const url = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!url)("department manager graduate operations on owned PostgreSQL", () => {
  it("manages only its delegated programmes even after an employee transfer, without a coordinator assignment", async () => {
    const fixture = await createRecruitmentPostgresFixture(url!);
    try {
      const db = fixture.database;
      const [engineering, operations] = await db
        .insert(schema.orgUnits)
        .values([
          { name: "Engineering", parentId: 1 },
          { name: "Operations", parentId: 1 },
        ])
        .returning();
      const [, manager, inScope, outOfScope, notEnrolled] = await db
        .insert(schema.employees)
        .values([
          { firstName: "Programme", lastName: "Admin", namecode: "admin", securityRole: "admin" },
          {
            firstName: "Department",
            lastName: "Manager",
            namecode: "manager",
            securityRole: "manager",
          },
          { firstName: "Engineering", lastName: "Graduate", orgUnitId: engineering.id },
          { firstName: "Operations", lastName: "Graduate", orgUnitId: operations.id },
          { firstName: "Operations", lastName: "New Starter", orgUnitId: operations.id },
        ])
        .returning();
      await db.insert(schema.employeeOrgScopeGrants).values({
        employeeId: manager.id,
        orgUnitId: engineering.id,
      });
      const store = createGraduateStore(db);
      const foreignGraduate = await store.run("admin", {
        kind: "enrol",
        employeeId: outOfScope.id,
      });
      const ownGraduate = await store.run("manager", { kind: "enrol", employeeId: inScope.id });

      await db
        .update(schema.employees)
        .set({ orgUnitId: operations.id })
        .where(eq(schema.employees.id, inScope.id));

      const workspace = await store.workspace("manager");
      expect(workspace.canConfigureTemplates).toBe(false);
      expect(
        workspace.graduates.map(({ id, programmeOrgUnitId }) => ({ id, programmeOrgUnitId }))
      ).toEqual([{ id: ownGraduate, programmeOrgUnitId: engineering.id }]);
      expect(workspace.graduates[0].inductionCohortAssignment).toBe("available");
      expect(workspace.employees.some(({ id }) => id === notEnrolled.id)).toBe(false);
      await expect(
        store.run("manager", { kind: "enrol", employeeId: notEnrolled.id })
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        store.run("manager", { kind: "withdraw", id: foreignGraduate, reason: "Outside scope" })
      ).rejects.toMatchObject({ status: 404 });
      const [cohort] = await db
        .insert(schema.inductionCohorts)
        .values({
          name: "Graduate intake",
          createdByEmployeeId: manager.id,
          updatedByEmployeeId: manager.id,
        })
        .returning();
      await expect(
        store.run("manager", {
          kind: "assign-induction-cohort",
          id: foreignGraduate,
          inductionCohortId: cohort.id,
        })
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        store.run("manager", {
          kind: "assign-induction-cohort",
          id: ownGraduate,
          inductionCohortId: cohort.id,
        })
      ).resolves.toBe(ownGraduate);
      const [induction] = await db
        .select()
        .from(schema.inductions)
        .where(eq(schema.inductions.sourceEmployeeId, inScope.id));
      expect(induction).toMatchObject({ cohortId: cohort.id, orgUnitId: operations.id });
      const inductionStore = createInductionStore(db);
      await expect(inductionStore.detail("manager", induction.id)).rejects.toMatchObject({
        status: 404,
      });
      await expect(
        inductionStore.cohort("manager", induction.id, {
          expectedRevision: induction.revision,
          cohortId: null,
        })
      ).rejects.toMatchObject({ status: 404 });
      const [unchanged] = await db
        .select()
        .from(schema.inductions)
        .where(eq(schema.inductions.id, induction.id));
      expect(unchanged).toEqual(induction);
      await expect(
        store.run("manager", { kind: "withdraw", id: ownGraduate, reason: "In scope" })
      ).resolves.toBe(ownGraduate);
      const templateCommand: GraduateCommand = {
        kind: "template",
        template: {
          orgUnitId: engineering.id,
          name: "Admin only",
          enabled: false,
          steps: [{ title: "First", months: 6 }],
        },
      };
      await expect(store.run("manager", templateCommand)).rejects.toMatchObject({ status: 403 });
      await db.insert(schema.employees).values({
        firstName: "Organisation",
        lastName: "Coordinator",
        namecode: "global-coordinator",
        securityRole: "user",
        specialistAssignments: [{ role: "graduate", scope: "organisation", departmentIds: [] }],
      });
      const global = await store.workspace("global-coordinator");
      expect(global.canConfigureTemplates).toBe(false);
      expect(global.graduates.map(({ id }) => id).sort()).toEqual(
        [foreignGraduate, ownGraduate].sort()
      );
      await expect(store.run("global-coordinator", templateCommand)).rejects.toMatchObject({
        status: 403,
      });
      const [foreign] = await db
        .select()
        .from(schema.graduates)
        .where(eq(schema.graduates.id, foreignGraduate));
      expect(foreign.withdrawnAt).toBeNull();
    } finally {
      await fixture.cleanup();
    }
  });
});
