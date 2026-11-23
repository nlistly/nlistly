import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, QueryResultRow as RowDataPacket } from "pg";
import { getTableName, is, Table } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "../schema.js";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";

const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!explicit)("schema integrity on owned PostgreSQL 18", () => {
  let fixture: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let pool: Pool;
  async function insert(table: string, fields: Record<string, string | number | null>) {
    const columns = Object.keys(fields);
    if (![table, ...columns].every((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)))
      throw new Error("Unsafe fixture identifier");
    await pool.query(
      `INSERT INTO "${table}" (${columns.map((column) => '"' + column + '"').join(",")}) VALUES (${columns.map((_, i) => "$" + (i + 1)).join(",")})`,
      Object.values(fields)
    );
  }
  beforeAll(async () => {
    fixture = await createRecruitmentPostgresFixture(explicit!);
    pool = fixture.pool;
  }, 120000);
  afterAll(async () => {
    await fixture?.cleanup();
  });
  it("matches every declared foreign key, unique index, CHECK and generated column", async () => {
    for (const table of Object.values(schema).filter((value) => is(value, Table))) {
      const config = getTableConfig(table);
      const keys = (
        await pool.query<RowDataPacket>(
          `SELECT c.conname,
        ARRAY(SELECT a.attname FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum ORDER BY k.n)::text[] AS columns,
        f.relname AS target,
        ARRAY(SELECT a.attname FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum ORDER BY k.n)::text[] AS referenced
        FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace ns ON ns.oid=t.relnamespace
        JOIN pg_class f ON f.oid=c.confrelid WHERE ns.nspname='public' AND t.relname=$1 AND c.contype='f'`,
          [config.name]
        )
      ).rows;
      for (const key of config.foreignKeys) {
        const ref = key.reference();
        expect(
          keys.some(
            (key) =>
              key.columns.join(",") === ref.columns.map((column) => column.name).join(",") &&
              key.referenced.join(",") ===
                ref.foreignColumns.map((column) => column.name).join(",") &&
              key.target === getTableName(ref.foreignTable)
          ),
          config.name + "." + ref.columns.map((column) => column.name)
        ).toBe(true);
      }
      const indexes = (
        await pool.query<RowDataPacket>(
          "SELECT i.relname AS name FROM pg_index x JOIN pg_class t ON t.oid=x.indrelid JOIN pg_namespace ns ON ns.oid=t.relnamespace JOIN pg_class i ON i.oid=x.indexrelid WHERE ns.nspname='public' AND t.relname=$1 AND x.indisunique",
          [config.name]
        )
      ).rows;
      for (const index of config.indexes.filter((index) => index.config.unique))
        expect(
          indexes.map((row) => row.name),
          config.name
        ).toContain(index.config.name);
      const checks = (
        await pool.query<RowDataPacket>(
          "SELECT c.conname AS name FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace ns ON ns.oid=t.relnamespace WHERE ns.nspname='public' AND t.relname=$1 AND c.contype='c'",
          [config.name]
        )
      ).rows;
      for (const check of config.checks)
        expect(checks.map((row) => row.name)).toContain(check.name);
      const columns = (
        await pool.query<RowDataPacket>(
          "SELECT column_name,is_generated FROM information_schema.columns WHERE table_schema='public' AND table_name=$1",
          [config.name]
        )
      ).rows;
      for (const column of config.columns.filter((column) => column.generated))
        expect(
          columns.some((row) => row.column_name === column.name && row.is_generated === "ALWAYS")
        ).toBe(true);
    }
    for (const [table, column] of [
      ["interviews", "locationId"],
      ["applicants", "orgUnitId"],
      ["rars", "reqKey"],
    ])
      expect(
        (
          await pool.query(
            "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name=$2",
            [table, column]
          )
        ).rows
      ).toHaveLength(0);
    const req = (
      await pool.query(
        "SELECT collation_name FROM information_schema.columns WHERE table_schema='public' AND table_name='rars' AND column_name='req'"
      )
    ).rows;
    expect(req[0]!.collation_name).toBe("C");
  });
  it("enforces normalized global REQs, parent integrity, capability consistency and lifecycle keys", async () => {
    await insert("employees", {
      id: 10,
      namecode: "integrity",
      firstName: "Synthetic",
      lastName: "Actor",
      securityRole: "admin",
    });
    await insert("employees", {
      id: 11,
      namecode: "integrity-other",
      firstName: "Synthetic",
      lastName: "Other",
      securityRole: "user",
    });
    await insert("disciplines", { id: 10, name: "Integrity" });
    await insert("competencies", { id: 10, name: "Qualification A", disciplineId: 10 });
    await insert("competencies", { id: 11, name: "Qualification B", disciplineId: 10 });
    await insert("pay_bands", { id: 10, name: "Integrity" });
    await insert("roles", {
      id: 10,
      name: "Integrity",
      title: "Integrity",
      payBandId: 10,
      competencyId: 10,
    });
    await insert("locations", { id: 10, name: "Integrity" });
    await insert("rooms", { id: 10, name: "Integrity", locationId: 10 });
    await insert("rar_statuses", { id: 10, name: "Integrity", sortOrder: 10 });
    const rar = {
      roleId: 10,
      quantity: 1,
      locationId: 10,
      statusId: 10,
      createdByEmployeeId: 10,
      link: "SYNTHETIC",
    };
    await insert("rars", { ...rar, id: 10, req: "req-a" });
    await expect(insert("rars", { ...rar, id: 11, req: "req-a" })).rejects.toMatchObject({
      code: "23505",
    });
    await insert("rars", { ...rar, id: 12, req: null });
    await insert("rars", { ...rar, id: 13, req: null });
    for (const req of ["", " ", "REQ-A", " req-a ", "\u0085"])
      await expect(insert("rars", { ...rar, req })).rejects.toMatchObject({ code: "23514" });
    await expect(insert("rars", { ...rar, id: 14, roleId: 99999 })).rejects.toMatchObject({
      code: "23503",
    });
    await expect(pool.query("DELETE FROM locations WHERE id=10")).rejects.toMatchObject({
      code: "23001",
    });
    await insert("applicants", { id: 10, firstName: "Synthetic", lastName: "Applicant" });
    const { rows: states } = await pool.query<RowDataPacket>(
      "SELECT id FROM workflow_states LIMIT 1"
    );
    await insert("rar_applicants", {
      id: 10,
      rarId: 10,
      applicantId: 10,
      workflowStateId: states[0]!.id,
    });
    await insert("interview_types", { id: 10, name: "integrity" });
    const interview = {
      rarApplicantId: 10,
      interviewTypeId: 10,
      scheduledAt: "2026-01-01 00:00:00",
      roomId: 10,
    };
    await insert("interviews", { ...interview, id: 10 });
    await expect(insert("interviews", { ...interview, id: 11 })).rejects.toMatchObject({
      code: "23505",
    });
    await expect(pool.query("DELETE FROM rar_applicants WHERE id=10")).rejects.toMatchObject({
      code: "23001",
    });
    await insert("interview_questions", {
      id: 10,
      question: "Synthetic",
      interviewTypeId: 10,
      employeeId: 10,
    });
    await insert("interview_panel_members", { id: 10, interviewId: 10, employeeId: 10 });
    await insert("interview_question_answers", {
      id: 10,
      panelMemberId: 10,
      questionId: 10,
      notes: "Synthetic",
      rating: 0,
    });
    await expect(
      pool.query("UPDATE interview_question_answers SET skipped=true WHERE id=10")
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      pool.query('UPDATE interview_question_answers SET "panelMemberId"=99999 WHERE id=10')
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      pool.query("UPDATE interview_questions SET weight=0 WHERE id=10")
    ).rejects.toMatchObject({ code: "23514" });
    const framework = { competencyId: 10, snapshot: "{}", createdByEmployeeId: 10 };
    await insert("competency_framework_versions", { ...framework, id: 10, revision: 1 });
    await expect(
      insert("competency_framework_versions", { ...framework, id: 11, revision: 2 })
    ).rejects.toMatchObject({ code: "23505" });
    await pool.query("UPDATE competency_framework_versions SET state='published' WHERE id=10");
    const review = {
      employeeId: 10,
      competencyId: 10,
      frameworkVersionId: 10,
      createdByEmployeeId: 10,
    };
    await expect(
      insert("competency_reviews", { ...review, id: 12, competencyId: 11 })
    ).rejects.toMatchObject({ code: "23503" });
    await insert("competency_reviews", { ...review, id: 10 });
    await expect(insert("competency_reviews", { ...review, id: 11 })).rejects.toMatchObject({
      code: "23505",
    });
    await pool.query("UPDATE competency_reviews SET state='approved' WHERE id=10");
    await insert("competency_reviews", { ...review, id: 11 });
    const assessment = {
      reviewId: 10,
      phase: "reviewer",
      authorEmployeeId: 10,
      createdByEmployeeId: 10,
    };
    await insert("competency_assessments", { ...assessment, id: 10, attempt: 1 });
    await expect(
      insert("competency_assessments", { ...assessment, id: 11, attempt: 2 })
    ).rejects.toMatchObject({ code: "23505" });
    await pool.query("UPDATE competency_assessments SET \"supersededAt\"='2026-01-01' WHERE id=10");
    await insert("competency_assessments", { ...assessment, id: 11, attempt: 2 });
    const award = {
      employeeId: 10,
      competencyId: 10,
      reviewId: 10,
      awardedAt: "2026-01-01",
      awardedByEmployeeId: 10,
      createdByEmployeeId: 10,
    };
    await expect(
      insert("employee_competency_awards", { ...award, id: 12, employeeId: 11 })
    ).rejects.toMatchObject({ code: "23503" });
    await insert("employee_competency_awards", { ...award, id: 10 });
    await expect(
      insert("employee_competency_awards", { ...award, id: 11, reviewId: 11 })
    ).rejects.toMatchObject({ code: "23505" });
    await pool.query(
      "UPDATE employee_competency_awards SET \"revokedAt\"='2026-02-01' WHERE id=10"
    );
    await insert("employee_competency_awards", { ...award, id: 11, reviewId: 11 });
    await insert("capability_career_targets", {
      id: 10,
      employeeId: 11,
      competencyId: 10,
      createdByEmployeeId: 11,
    });
    await expect(
      insert("capability_development_actions", {
        employeeId: 10,
        careerTargetId: 10,
        proposedByEmployeeId: 10,
        title: "Synthetic",
        description: "Synthetic",
        createdByEmployeeId: 10,
      })
    ).rejects.toMatchObject({ code: "23503" });
    const interest = { employeeId: 10, roleId: 10, message: "Synthetic", createdByEmployeeId: 10 };
    await insert("capability_mobility_interests", { ...interest, id: 10 });
    await expect(
      insert("capability_mobility_interests", { ...interest, id: 11 })
    ).rejects.toMatchObject({ code: "23505" });
    await pool.query("UPDATE capability_mobility_interests SET state='withdrawn' WHERE id=10");
    await insert("capability_mobility_interests", { ...interest, id: 11 });
  });
});
