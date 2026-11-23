import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { connectPostgres } from "../../../__tests__/fixtures/postgresFixture.js";
import type { AdminData } from "@nlistly/shared";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createPostgresSnapshotDatabase, type SnapshotDatabase } from "../../readSnapshot.js";
import { createOrganisationStore } from "../organisation.js";
import { createAdminStore } from "../../settings/admin.js";
import { createApplicantProfileStore } from "../../recruitment/applicantProfiles.js";
import * as s from "../../schema.js";
vi.mock("../../index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!url)("scoped department labels on actual PostgreSQL", () => {
  let fixture: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let database: SnapshotDatabase;
  beforeAll(async () => {
    fixture = await createRecruitmentPostgresFixture(url!);
    const connection = new URL(url!);
    connection.pathname = `/${fixture.schemaName}`;
    database = createPostgresSnapshotDatabase(fixture.pool, () =>
      connectPostgres({ connectionString: connection.href, connectionTimeoutMillis: 5000 })
    );
    await database
      .insert(s.orgUnits)
      .values([
        { id: 7, name: "R&D" },
        { id: 8, name: "Other department" },
      ])
      .returning();
    await database
      .insert(s.employees)
      .values({
        id: 1,
        namecode: "labels-manager",
        firstName: "Synthetic",
        lastName: "Manager",
        securityRole: "manager",
        orgUnitId: 7,
      })
      .returning();
    await database
      .insert(s.employeeOrgScopeGrants)
      .values({ employeeId: 1, orgUnitId: 7, includeDescendants: false })
      .returning();
    await database
      .insert(s.teams)
      .values([
        { id: 50, name: "Core team", orgUnitId: 7 },
        { id: 51, name: "Other team", orgUnitId: 8 },
      ])
      .returning();
    await database
      .insert(s.applicantProfiles)
      .values([
        { id: 11, firstName: "Visible", lastName: "Applicant" },
        { id: 12, firstName: "Other", lastName: "Applicant" },
      ])
      .returning();
    const [type] = await database
      .select()
      .from(s.interviewTypes)
      .where(eq(s.interviewTypes.name, "technical"));
    await database
      .insert(s.interviewQuestions)
      .values([
        {
          id: 21,
          question: "Visible question",
          interviewTypeId: type!.id,
          appliesToAllRoles: true,
          orgUnitId: 7,
          employeeId: 1,
        },
        {
          id: 22,
          question: "Other question",
          interviewTypeId: type!.id,
          appliesToAllRoles: true,
          orgUnitId: 8,
          employeeId: 1,
        },
      ])
      .returning();
  }, 120_000);
  afterAll(async () => fixture?.cleanup());

  it("keeps team and question department labels scoped while applicant identities are global", async () => {
    const organisation = createOrganisationStore(database);
    await organisation.readSnapshot("labels-manager", async () => {
      const settings = (await createAdminStore(database).list()) as AdminData;
      expect(settings.teams).toEqual([
        { id: 50, name: "Core team", orgUnitId: 7, orgUnitName: "R&D" },
      ]);
      expect(settings.questions).toMatchObject([{ id: 21, orgUnitId: 7, orgUnitName: "R&D" }]);
      const profiles = await createApplicantProfileStore(database).list();
      expect(profiles.map((profile) => profile.id).sort()).toEqual([11, 12]);
      for (const profile of profiles) {
        expect(profile).not.toHaveProperty("orgUnitId");
        expect(profile).not.toHaveProperty("orgUnitName");
      }
      expect(JSON.stringify([settings.teams, settings.questions])).not.toContain(
        "Other department"
      );
    });
  });
});
