import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { readFile } from "node:fs/promises";
import { historicalCompetencyAssessments } from "../../db/schema.js";
import { createPostgresqlFixture } from "../../__tests__/fixtures/postgresqlFixture.js";
import { installationSchemaMetadata } from "../store.js";

const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
const historicalChecks = [
  { column: "selfAnswers", name: "historical_self_array" },
  { column: "assessorAnswers", name: "historical_assessor_array" },
  { column: "sourceRows", name: "historical_source_array" },
] as const;
it("preserves all three historical JSON-array checks in the PostgreSQL ORM", () => {
  const dialect = new PgDialect();
  expect(
    getTableConfig(historicalCompetencyAssessments)
      .checks.filter((check) => historicalChecks.some((entry) => entry.name === check.name))
      .map((check) => ({ name: check.name, expression: dialect.sqlToQuery(check.value).sql }))
  ).toEqual(
    historicalChecks.map(({ column, name }) => ({
      name,
      expression: `jsonb_typeof("${column}") = 'array'`,
    }))
  );
});

describe.skipIf(!explicit)("real PostgreSQL baseline and native-journal JSON integrity", () => {
  const fixtures: {
    fixture: Awaited<ReturnType<typeof createPostgresqlFixture>>;
    path: "baseline" | "native-journal";
  }[] = [];
  beforeAll(async () => {
    const journal = JSON.parse(
      await readFile(
        new URL("../../../drizzle-postgresql/meta/_journal.json", import.meta.url),
        "utf8"
      )
    );
    for (const path of ["baseline", "native-journal"] as const) {
      const fixture = await createPostgresqlFixture(explicit!);
      fixtures.push({ fixture, path });
      const sql = await readFile(
        path === "baseline"
          ? new URL("../../../installation/baseline.sql", import.meta.url)
          : new URL(`../../../drizzle-postgresql/${journal.entries[0].tag}.sql`, import.meta.url),
        "utf8"
      );
      for (const statement of sql
        .split("--> statement-breakpoint")
        .map((value) => value.trim())
        .filter(Boolean))
        await fixture.pool.query(statement);
      await fixture.pool
        .query(`INSERT INTO public.org_units (id,name) VALUES (42001,'Synthetic integrity organisation');
        INSERT INTO public.employees (id,"orgUnitId",namecode,"firstName","lastName") VALUES (42001,42001,'IntegrityFixture','Synthetic','Integrity');
        INSERT INTO public.disciplines (id,name) VALUES (42001,'Synthetic integrity discipline');
        INSERT INTO public.competencies (id,name,"disciplineId") VALUES (42001,'Synthetic integrity competency',42001);
        INSERT INTO public.competency_framework_versions (id,"competencyId",revision,snapshot,"createdByEmployeeId") VALUES (42001,42001,1,'{}'::jsonb,42001);
        INSERT INTO public.historical_competency_assessments
        (id,"employeeId","competencyId","frameworkVersionId","assessmentDate","assessorEmployeeId","assessorLabel","sourceFilename","fileHash","contentHash","selfAnswers","assessorAnswers","sourceRows","importedByEmployeeId")
        VALUES (42001,42001,42001,42001,'2026-01-01',42001,'Synthetic assessor','integrity-fixture.xlsx',repeat('a',64),repeat('b',64),'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,42001)`);
    }
  }, 60_000);
  afterAll(async () => {
    for (const { fixture } of fixtures) await fixture.close();
  }, 60_000);

  it("matches every baseline CHECK against the actually executed native PostgreSQL journal", async () => {
    const observed = [];
    for (const { fixture } of fixtures) {
      const client = await fixture.pool.connect();
      try {
        const metadata = await installationSchemaMetadata(client, fixture.database);
        const checks = metadata[3]!.filter((row) => row.type === "c");
        expect(checks).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              CONSTRAINT_NAME: "installation_control_singleton",
              enforced: true,
              validated: true,
            }),
          ])
        );
        expect(checks.every((row) => row.enforced === true && row.validated === true)).toBe(true);
        observed.push(checks);
      } finally {
        client.release();
      }
    }
    expect(observed[0]).toEqual(observed[1]);
  });
  for (const path of ["baseline", "native-journal"] as const) {
    it(`${path} accepts actual JSON arrays with genuine FK parents`, async () => {
      const { fixture } = fixtures.find((entry) => entry.path === path)!;
      expect(
        (
          await fixture.pool.query(
            'SELECT "selfAnswers","assessorAnswers","sourceRows" FROM public.historical_competency_assessments WHERE id=42001'
          )
        ).rows
      ).toEqual([{ selfAnswers: [], assessorAnswers: [], sourceRows: [] }]);
    });
    for (const { column, name } of historicalChecks)
      for (const [kind, value] of [
        ["object", "{}"],
        ["scalar", "7"],
      ] as const) {
        it(`${path} rejects a JSON ${kind} in ${column} and preserves the existing row`, async () => {
          const { fixture } = fixtures.find((entry) => entry.path === path)!;
          const client = await fixture.pool.connect();
          try {
            await client.query("BEGIN");
            const before = (
              await client.query(
                "SELECT * FROM public.historical_competency_assessments WHERE id=42001"
              )
            ).rows;
            await client.query("SAVEPOINT invalid_json");
            await expect(
              client.query(
                `UPDATE public.historical_competency_assessments SET "${column}"=$1::jsonb WHERE id=42001`,
                [value]
              )
            ).rejects.toMatchObject({ code: "23514", constraint: name });
            await client.query("ROLLBACK TO SAVEPOINT invalid_json");
            expect(
              (
                await client.query(
                  "SELECT * FROM public.historical_competency_assessments WHERE id=42001"
                )
              ).rows
            ).toEqual(before);
          } finally {
            try {
              await client.query("ROLLBACK");
            } finally {
              client.release();
            }
          }
        });
      }
  }
});
