import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "../..");
const scratch = process.env.TMPDIR;
assert.ok(scratch, "Use the configured owned scratch directory, not a system temp directory.");

function runIsolated(source: string, args: string[] = []) {
  const dir = mkdtempSync(join(scratch!, "postgresql-script-check-"));
  const preload = join(dir, "guard.mjs");
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, nextResolve) {
  if (['dotenv', 'mysql2', 'mysql2/promise', 'pg'].includes(specifier)) throw new Error('Infrastructure import blocked by supporting-script safety check');
  return nextResolve(specifier, context);
} });`
  );
  try {
    return spawnSync(
      process.execPath,
      ["--import", preload, "--import", "tsx", ...args, "--input-type=module", "--eval", source],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 20_000,
        env: {
          PATH: process.env.PATH,
          TMPDIR: scratch,
          NODE_ENV: "test",
          DATABASE_URL: "postgres://do_not_log:synthetic_secret@192.0.2.1:5432/not_owned",
        },
      }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const scriptUrl = (file: string) => pathToFileURL(join(root, file)).href;

test("historical configuration preview imports no SQL or dotenv; apply confirms a PostgreSQL target", () => {
  const result = runIsolated(`
    import assert from 'node:assert/strict';
    const { parseHistoricalConfigurationOptions } = await import(${JSON.stringify(scriptUrl("server/scripts/configure-historical-capability.mts"))});
    const preview = parseHistoricalConfigurationOptions(['--file', 'synthetic.xlsx'], {});
    assert.equal(preview.apply, false);
    assert.equal(preview.connectionString, undefined);
    const args = ['--file', 'synthetic.xlsx', '--apply', '--confirm-database', 'authorised_test'];
    const env = { DATABASE_URL: 'postgresql://fixture@127.0.0.1:35432/authorised_test' };
    assert.equal(parseHistoricalConfigurationOptions(args, env).apply, true);
    const separate = { DATABASE_HOST: '127.0.0.1', DATABASE_PORT: '35432', DATABASE_NAME: 'authorised_test', DATABASE_USERNAME: 'fixture', DATABASE_PASSWORD: ' synthetic $:@/%?# password ' };
    const native = parseHistoricalConfigurationOptions(args, separate);
    assert.equal(native.apply, true);
    assert.equal(native.connection.password === separate.DATABASE_PASSWORD, true);
    assert.equal(native.connection.database, 'authorised_test');
    assert.equal(native.connection.port, 35432);
    assert.throws(() => parseHistoricalConfigurationOptions(args, { ...separate, DATABASE_NAME: 'other_test' }));
    assert.throws(() => parseHistoricalConfigurationOptions(args, { ...separate, DATABASE_URL: env.DATABASE_URL }));
    assert.throws(() => parseHistoricalConfigurationOptions(args.slice(0, 3), env));
    assert.throws(() => parseHistoricalConfigurationOptions(args, {}));
    assert.throws(() => parseHistoricalConfigurationOptions(args, { DATABASE_URL: 'mysql://fixture@127.0.0.1:3306/authorised_test' }));
    assert.throws(() => parseHistoricalConfigurationOptions(args, { DATABASE_URL: 'postgres://fixture@127.0.0.1:35432/other_test' }));
    assert.throws(() => parseHistoricalConfigurationOptions(args.concat('--unknown'), env));
    console.log('historical configuration guards verified');
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /historical configuration guards verified/);
});

test("historical workbook preview runs with a forbidden SQL driver and no database", async () => {
  const { historicalWorkbook } =
    await import("../src/__tests__/fixtures/historicalWorkbookFixture.ts");
  const dir = mkdtempSync(join(scratch!, "postgresql-workbook-preview-"));
  const file = join(dir, "TEST.xlsx");
  writeFileSync(file, await historicalWorkbook());
  try {
    const result = runIsolated(`
      import assert from 'node:assert/strict';
      const { runHistoricalConfiguration } = await import(${JSON.stringify(scriptUrl("server/scripts/configure-historical-capability.mts"))});
      const result = await runHistoricalConfiguration(['--file', ${JSON.stringify(file)}], {});
      assert.equal(result.mode, 'preview');
      assert.equal(result.criteria, 2);
      assert.deepEqual(result.sourceScores, [0,1,2,3,4]);
      console.log('database-free workbook preview verified');
    `);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /database-free workbook preview verified/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "owned PostgreSQL 18 historical configuration persists JSONB and reuses immutable definitions",
  { skip: !process.env.POSTGRES_TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    const { createPostgresqlFixture } =
      await import("../src/__tests__/fixtures/postgresqlFixture.ts");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    const { historicalWorkbook } =
      await import("../src/__tests__/fixtures/historicalWorkbookFixture.ts");
    const fixture = await createPostgresqlFixture(process.env.POSTGRES_TEST_DATABASE_URL!);
    const dir = mkdtempSync(join(scratch!, "postgresql-workbook-apply-"));
    const file = join(dir, "TEST.xlsx");
    writeFileSync(file, await historicalWorkbook());
    try {
      await migrate(drizzle(fixture.pool), {
        migrationsFolder: join(root, "server/drizzle-postgresql"),
      });
      await fixture.pool.query(`
      INSERT INTO org_units(name) VALUES ('Synthetic department');
      INSERT INTO organisation_control(id,"timeZone",revision) VALUES (1,'Australia/Adelaide',1);
      INSERT INTO employees(namecode,"firstName","lastName","securityRole") VALUES ('appadmin','Fixture','Custodian','admin');
      INSERT INTO disciplines(name) VALUES ('Software');
      INSERT INTO competencies(name,"disciplineId") VALUES ('SwSER',1);
      INSERT INTO pay_bands(name) VALUES ('Fixture band');
      INSERT INTO roles(name,title,"payBandId","competencyId") VALUES ('Configured role','Fixture role',1,1),('Other role','Other role',1,1);
      INSERT INTO role_capability_settings("roleId","competencyRequirementRevision","analyticsBenchmarkRevision","analyticsBenchmarkSettings")
        VALUES (1,3,8,'[{"criterionId":7,"targetRank":2}]');
      ALTER SEQUENCE capability_criteria_id_seq INCREMENT BY 7;
      ALTER SEQUENCE competency_framework_versions_id_seq INCREMENT BY 7;
    `);
      const originalEmployees = (await fixture.pool.query("SELECT * FROM employees ORDER BY id"))
        .rows;
      const roleSettings = async () =>
        (await fixture.pool.query('SELECT * FROM role_capability_settings ORDER BY "roleId"')).rows;
      const originalSettings = await roleSettings();
      const apply = (components = false) =>
        spawnSync(
          process.execPath,
          [
            "--import",
            "tsx",
            "server/scripts/configure-historical-capability.mts",
            "--file",
            file,
            "--apply",
            "--confirm-database",
            fixture.database,
          ],
          {
            cwd: root,
            encoding: "utf8",
            timeout: 60_000,
            env: {
              PATH: process.env.PATH,
              TMPDIR: scratch,
              TZ: "America/Los_Angeles",
              ...(components
                ? {
                    DATABASE_HOST: fixture.url.hostname,
                    DATABASE_PORT: fixture.url.port,
                    DATABASE_NAME: fixture.database,
                    DATABASE_USERNAME: decodeURIComponent(fixture.url.username),
                    DATABASE_PASSWORD:
                      decodeURIComponent(fixture.url.password) || "synthetic-trust-fixture-only",
                  }
                : { DATABASE_URL: fixture.url.href }),
            },
          }
        );
      const first = apply(true);
      assert.equal(first.status, 0, first.stderr);
      const result = JSON.parse(first.stdout);
      assert.equal(result.committedTargetsVerified, true);
      assert.equal(result.employeeAssessmentsImported, false);
      assert.deepEqual(await roleSettings(), originalSettings);
      const snapshot = async () =>
        Promise.all(
          [
            "capability_scale_versions",
            "capability_criteria",
            "competency_framework_versions",
            "historical_capability_mappings",
          ].map(
            async (table) =>
              (
                await fixture.pool.query(
                  `SELECT row_to_json(row) AS data FROM ${table} row ORDER BY row_to_json(row)::text`
                )
              ).rows
          )
        );
      const definitions = await snapshot();
      const second = apply();
      assert.equal(second.status, 0, second.stderr);
      assert.deepEqual(await roleSettings(), originalSettings);
      assert.deepEqual(await snapshot(), definitions);
      assert.deepEqual(
        (await fixture.pool.query("SELECT * FROM employees ORDER BY id")).rows,
        originalEmployees
      );
      for (const table of ["historical_competency_assessments", "employee_competency_awards"])
        assert.equal(
          Number((await fixture.pool.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n),
          0
        );
      const criteria = (
        await fixture.pool.query("SELECT id,anchors FROM capability_criteria ORDER BY id")
      ).rows;
      assert.equal(Number(criteria[1].id) - Number(criteria[0].id), 7);
      assert.equal(criteria[0].anchors[0].rank, 1);
      const audit = (
        await fixture.pool.query(
          'SELECT "changedByEmployeeId",details FROM audit_events ORDER BY id DESC LIMIT 1'
        )
      ).rows[0];
      assert.equal(Number(audit.changedByEmployeeId), 1);
      assert.equal(audit.details.employeeAssessmentsImported, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await fixture.close();
    }
  }
);
