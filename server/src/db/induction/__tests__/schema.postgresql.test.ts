import { describe, expect, it } from "vitest";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";

const explicit = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!explicit)("induction persistence through the native forward journal", () => {
  it("installs the induction table without manufacturing historical induction rows", async () => {
    const fixture = await createRecruitmentPostgresFixture(explicit!);
    try {
      const tables = await fixture.pool.query<{ tablename: string }>(
        "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public' ORDER BY tablename"
      );
      expect(tables.rows.map((row) => row.tablename)).toContain("induction_members");
      const rows = await fixture.pool.query<{ total: number }>(
        "SELECT count(*)::int AS total FROM induction_members"
      );
      expect(rows.rows).toEqual([{ total: 0 }]);
    } finally {
      await fixture.cleanup();
    }
  }, 120000);
});
