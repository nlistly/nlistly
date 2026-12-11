import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getTableColumns, getTableName, is, isTable, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { getTableConfig, PgDialect, PgTable } from "drizzle-orm/pg-core";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresqlFixture } from "../../__tests__/fixtures/postgresqlFixture.js";
import * as schema from "../schema.js";

const explicitKeys = [
  [
    schema.inductionCategories,
    ["id"],
    { id: "induction_category_id", version: "induction_category_version" },
  ],
  [
    schema.inductionCategoryVersions,
    ["categoryId", "version"],
    { version: "induction_category_snapshot_version" },
  ],
  [
    schema.inductionTemplates,
    ["id"],
    { id: "induction_template_id", version: "induction_template_version" },
  ],
  [
    schema.inductionTemplateVersions,
    ["templateId", "version"],
    { version: "induction_template_snapshot_version" },
  ],
  [schema.inductionTemplateRoleTargets, ["templateId", "templateVersion", "roleId"], {}],
  [
    schema.inductionTemplateDisciplineTargets,
    ["templateId", "templateVersion", "disciplineId"],
    {},
  ],
  [schema.inductionTemplateTeamTargets, ["templateId", "templateVersion", "teamId"], {}],
  [
    schema.inductionCohorts,
    ["id"],
    { id: "induction_cohort_id", revision: "induction_cohort_revision" },
  ],
  [
    schema.inductions,
    ["id"],
    { id: "induction_id", revision: "induction_revisions", workRevision: "induction_revisions" },
  ],
  [schema.inductionTasks, ["id"], { id: "induction_task_id" }],
  [schema.inductionNotes, ["id"], { id: "induction_note_id" }],
  [schema.inductionEmailPreferences, ["employeeId"], {}],
  [schema.inductionPushActivations, ["subscription_id"], {}],
  [schema.inductionPushReceipts, ["subscription_id", "activation_id", "induction_id"], {}],
  [schema.capabilityMobilityCoordinatorDepartments, ["employeeId", "orgUnitId"], {}],
  [schema.graduateRars, ["rarId"], {}],
  [schema.graduateReviews, ["rotationId", "authorId"], {}],
  [schema.graduateRotations, ["id"], { id: "graduate_rotation_id" }],
  [schema.graduateTemplates, ["id"], { id: "graduate_template_id" }],
  [schema.graduates, ["id"], { id: "graduate_id" }],
] as const satisfies readonly (readonly [PgTable, readonly string[], Record<string, string>])[];
const explicitKeyTables = new Set<PgTable>(explicitKeys.map(([table]) => table));

describe("PostgreSQL schema foundation", () => {
  it("defines every application table using the PostgreSQL dialect", () => {
    const tables = Object.values(schema).filter(isTable);
    expect(tables).toHaveLength(82);
    expect(tables.map(getTableName)).toEqual(
      expect.arrayContaining([
        "capability_skill_categories",
        "capability_skill_items",
        "capability_employee_skills",
        "capability_skill_requests",
        "push_subscriptions",
        "push_deliveries",
        "offer_events",
        "offer_reads",
        ...Array.from(explicitKeyTables, getTableName),
      ])
    );
    for (const table of tables) expect(is(table, PgTable), getTableName(table)).toBe(true);
  });

  it("uses one shared skill identity and keeps skill versus interest on each employee link", () => {
    const items = getTableColumns(schema.capabilitySkillItems);
    const entries = getTableColumns(schema.capabilityEmployeeSkills);
    const requests = getTableColumns(schema.capabilitySkillRequests);
    expect(Object.keys(items)).not.toContain("kind");
    expect(Object.keys(requests)).not.toContain("kind");
    expect(Object.keys(entries)).toContain("relationship");
    expect(entries.relationship.default).toBe("skill");
    expect(Object.keys(requests)).toContain("supersededByRequestId");
    const config = getTableConfig(schema.capabilitySkillItems);
    expect(
      config.indexes
        .filter((index) => index.config.unique)
        .map((index) => ({
          name: index.config.name,
          columns: index.config.columns.map((column) => ("name" in column ? column.name : null)),
        }))
    ).toEqual([{ name: "capability_skill_items_name_unique", columns: ["name"] }]);
  });

  it("keeps user-facing unique names accent/case-insensitive, independently of machine keys", () => {
    for (const column of [
      schema.roles.name,
      schema.payBands.name,
      schema.disciplines.name,
      schema.competencies.name,
      schema.orgUnits.name,
      schema.teams.name,
      schema.employees.namecode,
      schema.rarStatuses.name,
      schema.locations.name,
      schema.locationRooms.name,
      schema.workflowStates.name,
      schema.interviewTypes.name,
      schema.capabilityCriteria.code,
      schema.historicalCapabilityMappings.name,
      schema.capabilitySkillCategories.name,
      schema.capabilitySkillItems.name,
      schema.capabilitySkillRequests.name,
    ]) {
      expect(column.getSQLType()).toContain('COLLATE "nlistly_name_ci"');
    }
    for (const column of [
      schema.rars.req,
      schema.emailSettings.settingKey,
      schema.emailSettingAudit.settingKey,
      schema.emailOutbox.eventType,
      schema.emailOutbox.eventKey,
      schema.emailOutbox.windowKey,
    ])
      expect(column.getSQLType()).toContain('COLLATE "C"');
  });

  it("retains unsigned ranges explicitly rather than narrowing numeric IDs to signed int32", () => {
    for (const table of Object.values(schema).filter(isTable)) {
      if (explicitKeyTables.has(table as PgTable)) continue;
      const config = getTableConfig(table as PgTable);
      if (["push_subscriptions", "push_deliveries"].includes(config.name)) {
        expect(
          config.columns.find((column) => column.name === "id")?.getSQLType(),
          config.name
        ).toBe("uuid");
        expect(config.columns.filter((column) => column.generatedIdentity)).toHaveLength(0);
        expect(config.checks.map((constraint) => constraint.name)).toContain(
          config.name === "push_subscriptions"
            ? "push_subscription_employee"
            : "push_delivery_attempts"
        );
        continue;
      }
      expect(
        config.checks.some((constraint) => constraint.name === `${config.name}_unsigned`),
        config.name
      ).toBe(true);
      for (const column of config.columns.filter((column) => column.generatedIdentity)) {
        expect(column.getSQLType()).toBe("bigint");
        expect(column.dataType).toBe("number");
        expect(column.generatedIdentity?.type).toBe("byDefault");
      }
    }
  });

  it("uses explicit primary keys and bounds numeric keys locally or through foreign keys", () => {
    const dialect = new PgDialect();
    for (const [table, primaryKey, ranges] of explicitKeys) {
      const config = getTableConfig(table);
      expect(
        [
          ...config.columns.filter((column) => column.primary).map((column) => column.name),
          ...config.primaryKeys.flatMap((key) => key.columns.map((column) => column.name)),
        ],
        config.name
      ).toEqual(primaryKey);
      const identity = config.columns.filter((column) => column.generatedIdentity);
      expect(
        identity.map((column) => column.name),
        config.name
      ).toEqual(primaryKey[0] === "id" ? ["id"] : []);
      for (const column of identity) {
        expect(column.generatedIdentity?.type).toBe("byDefault");
        expect(column.generatedIdentity?.sequenceOptions?.maxValue).toBe(4294967295);
      }
      const checked = new Map(Object.entries<string>(ranges));
      const foreignColumns = new Set(
        config.foreignKeys.flatMap((key) => {
          const { columns, foreignColumns, foreignTable } = key.reference();
          const parentColumns = getTableConfig(foreignTable).columns;
          return columns.flatMap(({ name }, index) => {
            // Composite FK builders can return Drizzle's extra-config column wrappers.
            const child = config.columns.find((column) => column.name === name)!;
            const parent = parentColumns.find(
              (column) => column.name === foreignColumns[index].name
            )!;
            expect(child.getSQLType(), `${config.name}.${name}`).toBe(parent.getSQLType());
            if (child.dataType !== "number") return [];
            const cascadesWithParent =
              table === schema.graduateRars ||
              (table === schema.capabilityMobilityCoordinatorDepartments && name === "employeeId");
            expect(key.onDelete).toBe(cascadesWithParent ? "cascade" : "restrict");
            return [name];
          });
        })
      );
      for (const column of config.columns) {
        const checkName = checked.get(column.name);
        if (checkName || foreignColumns.has(column.name)) {
          expect(column.getSQLType(), `${config.name}.${column.name}`).toBe("bigint");
          expect(column.dataType).toBe("number");
        }
        if (column.getSQLType() === "bigint") {
          expect(
            Boolean(checkName) || foreignColumns.has(column.name),
            `${config.name}.${column.name}`
          ).toBe(true);
        }
        if (checkName) {
          const check = config.checks.find((candidate) => candidate.name === checkName);
          expect(check, checkName).toBeDefined();
          expect(dialect.sqlToQuery(check!.value).sql).toContain(
            dialect.sqlToQuery(sql`${column} between 1 and 4294967295`).sql
          );
          checked.delete(column.name);
        }
      }
      expect(checked.size, config.name).toBe(0);
    }

    for (const column of [
      schema.inductionPushActivations.subscriptionId,
      schema.inductionPushActivations.revision,
      schema.inductionPushActivations.activationId,
      schema.inductionPushReceipts.subscriptionId,
      schema.inductionPushReceipts.activationId,
    ])
      expect(column.getSQLType(), column.name).toBe("uuid");
  });
});

describe.skipIf(!process.env.POSTGRES_TEST_DATABASE_URL)("native PostgreSQL migration", () => {
  const folder = fileURLToPath(new URL("../../../drizzle-postgresql", import.meta.url));
  let fixture: Awaited<ReturnType<typeof createPostgresqlFixture>> | undefined;
  let pool: pg.Pool;

  beforeAll(async () => {
    fixture = await createPostgresqlFixture(process.env.POSTGRES_TEST_DATABASE_URL ?? "");
    pool = fixture.pool;
    await migrate(drizzle(pool), { migrationsFolder: folder });
  }, 60_000);

  afterAll(async () => {
    await fixture?.close();
  });

  it("installs every table, seeds only system lookups and repeats as a ledger no-op", async () => {
    const journal = JSON.parse(readFileSync(`${folder}/meta/_journal.json`, "utf8"));
    const snapshot = JSON.parse(readFileSync(`${folder}/meta/0000_snapshot.json`, "utf8"));
    expect(journal.dialect).toBe("postgresql");
    expect(journal.entries.map((entry: { tag: string }) => entry.tag)).toEqual([
      "0000_baseline",
      "0001_offer_workflow",
      "0002_induction_management",
      "0003_graduate_management",
      "0004_graduate_rotation_placement",
      "0005_graduate_department_templates",
      "0006_specialist_access",
      "0007_mobility_coordinator_departments",
    ]);
    expect(Object.keys(snapshot.tables)).toHaveLength(60);
    const tables = await pool.query(
      "select tablename from pg_tables where schemaname = 'public' order by tablename"
    );
    expect(tables.rows.map((row) => row.tablename)).toEqual(
      Object.values(schema).filter(isTable).map(getTableName).sort()
    );
    expect((await pool.query('select count(*)::int as n from "workflow_states"')).rows[0].n).toBe(
      12
    );
    expect((await pool.query('select count(*)::int as n from "interview_types"')).rows[0].n).toBe(
      2
    );
    expect((await pool.query('select * from "workday_import_control"')).rows).toEqual([{ id: 1 }]);
    for (const table of [
      "org_units",
      "organisation_control",
      "employees",
      "installation_control",
      "rars",
      "applicants",
      ...Array.from(explicitKeyTables, getTableName),
    ])
      expect((await pool.query(`select count(*)::int as n from "${table}"`)).rows[0].n).toBe(0);
    const ledger = "select * from drizzle.__drizzle_migrations order by id";
    const before = (await pool.query(ledger)).rows;
    expect(before).toHaveLength(journal.entries.length);
    expect(before.map((row) => Number(row.created_at))).toEqual(
      journal.entries.map((entry: { when: number }) => entry.when)
    );
    await migrate(drizzle(pool), { migrationsFolder: folder });
    expect((await pool.query(ledger)).rows).toEqual(before);
  });

  async function inFixture(work: (client: pg.PoolClient) => Promise<void>): Promise<void> {
    const client = await pool.connect();
    await client.query("BEGIN");
    try {
      await client.query(`
        INSERT INTO org_units (id, name) VALUES (1, 'Engineering'), (2, 'Operations');
        INSERT INTO organisation_control (id, "timeZone") VALUES (1, 'UTC');
        INSERT INTO pay_bands (id, name) VALUES (1, 'P1');
        INSERT INTO disciplines (id, name) VALUES (1, 'Software');
        INSERT INTO competencies (id, name, "disciplineId") VALUES (1, 'Senior', 1), (2, 'Junior', 1);
        INSERT INTO roles (id, name, title, "payBandId", "competencyId") VALUES (1, 'Developer', 'Developer', 1, 1);
        INSERT INTO teams (id, name, "orgUnitId") VALUES (1, 'One', 1), (2, 'Two', 2);
        INSERT INTO employees (id, "orgUnitId", namecode, "firstName", "lastName") VALUES (1, 1, 'actor', 'Act', 'Or'), (2, 1, 'subject', 'Sub', 'Ject');
        INSERT INTO locations (id, name) VALUES (1, 'Adelaide');
        INSERT INTO rooms (id, "locationId", name) VALUES (1, 1, 'Room');
        INSERT INTO rar_statuses (id, name, "sortOrder") VALUES (1, 'Open', 1);
        INSERT INTO rars (id, "orgUnitId", link, req, "roleId", quantity, "locationId", "statusId", "createdByEmployeeId") VALUES (1, 1, '', 'req-é', 1, 1, 1, 1, 1);
        INSERT INTO applicants (id, "firstName", "lastName") VALUES (1, 'App', 'Licant');
        INSERT INTO rar_applicants (id, "rarId", "applicantId", "workflowStateId") VALUES (1, 1, 1, 1);
        INSERT INTO interview_questions (id, "orgUnitId", question, "interviewTypeId", "employeeId") VALUES (1, 1, 'Question', 1, 1);
        INSERT INTO interviews (id, "rarApplicantId", "interviewTypeId", "scheduledAt", "roomId") VALUES (1, 1, 1, '2026-11-18T02:03:04Z', 1);
        INSERT INTO interview_panel_members (id, "interviewId", "employeeId") VALUES (1, 1, 2);
        INSERT INTO competency_framework_versions (id, "competencyId", revision, state, snapshot, "createdByEmployeeId") VALUES (1, 1, 1, 'published', '{}', 1), (2, 2, 1, 'published', '{}', 1);
        INSERT INTO competency_reviews (id, "employeeId", "competencyId", "frameworkVersionId", state, "createdByEmployeeId") VALUES (1, 2, 1, 1, 'approved', 1);
        INSERT INTO historical_competency_assessments (id, "employeeId", "competencyId", "frameworkVersionId", "assessmentDate", "assessorLabel", "sourceFilename", "fileHash", "contentHash", "selfAnswers", "assessorAnswers", "sourceRows", "importedByEmployeeId") VALUES (1, 2, 1, 1, '2026-01-01', 'Assessor', 'fixture.xlsx', 'file', 'content', '[]', '[]', '[]', 1);
        INSERT INTO capability_career_targets (id, "employeeId", "competencyId", "createdByEmployeeId") VALUES (1, 2, 1, 1);
      `);
      await client.query(
        "select setval(c.oid::regclass, 1000, false) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'S'"
      );
      await work(client);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }

  async function rejects(
    client: pg.PoolClient,
    statement: string,
    code: string | string[],
    constraint?: string
  ): Promise<void> {
    await client.query("SAVEPOINT expected_failure");
    let error: unknown;
    try {
      await client.query(statement);
    } catch (caught) {
      error = caught;
    }
    await client.query("ROLLBACK TO SAVEPOINT expected_failure");
    await client.query("RELEASE SAVEPOINT expected_failure");
    expect(error, statement).toMatchObject({ ...(constraint ? { constraint } : {}) });
    expect(Array.isArray(code) ? code : [code], statement).toContain(
      (error as { code: string }).code
    );
  }

  it("reconciles all physical columns, restrictive FK tuples, checks and generated columns", async () => {
    const configs = Object.values(schema)
      .filter(isTable)
      .map((table) => getTableConfig(table as PgTable));

    const columns = (
      await pool.query(
        `select table_name, column_name, is_generated, data_type from information_schema.columns where table_schema = 'public' order by table_name, ordinal_position`
      )
    ).rows;
    expect(columns.map((row) => `${row.table_name}.${row.column_name}`).sort()).toEqual(
      configs
        .flatMap((table) => table.columns.map((column) => `${table.name}.${column.name}`))
        .sort()
    );
    const generated = columns
      .filter((row) => row.is_generated === "ALWAYS")
      .map((row) => `${row.table_name}.${row.column_name}`)
      .sort();
    expect(generated).toEqual(
      configs
        .flatMap((table) =>
          table.columns
            .filter((column) => column.generated)
            .map((column) => `${table.name}.${column.name}`)
        )
        .sort()
    );
    expect(generated).toHaveLength(7);
    const timestamps = new Set(
      configs.flatMap((table) =>
        table.columns
          .filter((column) => column.getSQLType().startsWith("timestamp"))
          .map((column) => `${table.name}.${column.name}`)
      )
    );
    for (const column of columns.filter((row) =>
      timestamps.has(`${row.table_name}.${row.column_name}`)
    ))
      expect(column.data_type).toBe("timestamp with time zone");
    const foreignKeys = (
      await pool.query(`select child.relname as "table", parent.relname as "foreignTable", c.confdeltype as "onDelete", c.confupdtype as "onUpdate",
      array(select a.attname::text from unnest(c.conkey) with ordinality k(num, ord) join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.num order by k.ord) as columns,
      array(select a.attname::text from unnest(c.confkey) with ordinality k(num, ord) join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.num order by k.ord) as "foreignColumns"
      from pg_constraint c join pg_class child on child.oid = c.conrelid join pg_class parent on parent.oid = c.confrelid join pg_namespace ns on ns.oid = child.relnamespace where ns.nspname = 'public' and c.contype = 'f'`)
    ).rows;
    const expected = configs.flatMap((table) =>
      table.foreignKeys.map((foreignKey) => {
        const reference = foreignKey.reference();
        const action = (value: string | undefined) =>
          value === "restrict"
            ? "r"
            : value === "set null"
              ? "n"
              : value === "cascade"
                ? "c"
                : value === "set default"
                  ? "d"
                  : "a";
        return {
          table: table.name,
          foreignTable: getTableName(reference.foreignTable),
          columns: reference.columns.map((column) => column.name),
          foreignColumns: reference.foreignColumns.map((column) => column.name),
          onDelete: action(foreignKey.onDelete),
          onUpdate: action(foreignKey.onUpdate),
        };
      })
    );

    expect(foreignKeys.map((row) => JSON.stringify(row, Object.keys(row).sort())).sort()).toEqual(
      expected.map((row) => JSON.stringify(row, Object.keys(row).sort())).sort()
    );
    const checks = (
      await pool.query(
        `select t.relname as "table", c.conname as name from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace ns on ns.oid = t.relnamespace where ns.nspname = 'public' and c.contype = 'c'`
      )
    ).rows;

    expect(checks.map((row) => `${row.table}.${row.name}`).sort()).toEqual(
      configs.flatMap((table) => table.checks.map((check) => `${table.name}.${check.name}`)).sort()
    );
    const indexes = (
      await pool.query(`select t.relname as "table", c.relname as name, i.indisunique as "unique",
      array(select a.attname::text from unnest(i.indkey) with ordinality k(num, ord) join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.num order by k.ord) as columns
      from pg_index i join pg_class t on t.oid = i.indrelid join pg_class c on c.oid = i.indexrelid join pg_namespace ns on ns.oid = t.relnamespace where ns.nspname = 'public' and not i.indisprimary`)
    ).rows;
    const expectedIndexes = configs.flatMap((table) =>
      table.indexes.map((index) => ({
        table: table.name,
        name: index.config.name,
        unique: index.config.unique,
        columns: index.config.columns.map((column) => ("name" in column ? column.name : null)),
      }))
    );

    expect(indexes.map((row) => JSON.stringify(row, Object.keys(row).sort())).sort()).toEqual(
      expectedIndexes.map((row) => JSON.stringify(row, Object.keys(row).sort())).sort()
    );
    const primaryKeys = await pool.query<{ table: string; columns: string[] }>(
      `select t.relname as "table",
      array(select a.attname::text from unnest(c.conkey) with ordinality k(num, ord) join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.num order by k.ord) as columns
      from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace ns on ns.oid = t.relnamespace
      where ns.nspname = 'public' and c.contype = 'p' and t.relname = any($1::name[])`,
      [Array.from(explicitKeyTables, getTableName)]
    );
    expect(
      Object.fromEntries(primaryKeys.rows.map(({ table, columns }) => [table, columns]))
    ).toEqual(
      Object.fromEntries(explicitKeys.map(([table, columns]) => [getTableName(table), columns]))
    );
    const collations = (
      await pool.query(
        `select t.relname as "table", a.attname as "column", c.collname as collation from pg_attribute a join pg_class t on t.oid = a.attrelid join pg_namespace n on n.oid = t.relnamespace join pg_collation c on c.oid = a.attcollation where n.nspname = 'public' and a.attnum > 0 and not a.attisdropped`
      )
    ).rows;
    for (const table of configs)
      for (const column of table.columns) {
        const explicit = column.getSQLType().match(/COLLATE "([^"]+)"/);
        if (explicit)
          expect(
            collations.find((row) => row.table === table.name && row.column === column.name)
              ?.collation
          ).toBe(explicit[1]);
      }
    expect(
      (
        await pool.query(
          `select collprovider::text as provider, collisdeterministic as deterministic, colllocale as locale from pg_collation where oid = 'public.nlistly_name_ci'::regcollation`
        )
      ).rows
    ).toEqual([{ provider: "i", deterministic: false, locale: "und-u-ks-level1" }]);
  });

  it("round-trips the full unsigned32 ID range as JavaScript numbers and UTC instants", async () => {
    await inFixture(async (client) => {
      const db = drizzle(client);
      const rows = await db
        .insert(schema.orgUnits)
        .values([
          { id: 2147483648, name: "Above signed32" },
          { id: 4294967295, name: "Unsigned32 maximum" },
        ])
        .returning({ id: schema.orgUnits.id });
      expect(rows).toEqual([{ id: 2147483648 }, { id: 4294967295 }]);
      await rejects(
        client,
        `insert into org_units (id, name) values (-1, 'Negative')`,
        "23514",
        "org_units_unsigned"
      );
      await rejects(
        client,
        `insert into org_units (id, name) values (4294967296, 'Overflow')`,
        "23514",
        "org_units_unsigned"
      );
      await client.query(`set local time zone 'Pacific/Auckland'`);
      const interviews = await db
        .select({ scheduledAt: schema.interviews.scheduledAt })
        .from(schema.interviews);
      expect(interviews[0].scheduledAt.toISOString()).toBe("2026-11-18T02:03:04.000Z");
      const mutationNow = new Date("2026-11-18T02:03:04.999Z");
      mutationNow.setUTCMilliseconds(0);
      const [mutation] = await db
        .update(schema.interviews)
        .set({ scheduledAt: mutationNow })
        .returning({ scheduledAt: schema.interviews.scheduledAt });
      const [readback] = await db
        .select({ scheduledAt: schema.interviews.scheduledAt })
        .from(schema.interviews);
      expect(mutation.scheduledAt).toEqual(mutationNow);
      expect(readback.scheduledAt).toEqual(mutation.scheduledAt);
      const settings = await db
        .insert(schema.roleCapabilitySettings)
        .values({ roleId: 1 })
        .returning();
      expect(settings[0].analyticsBenchmarkSettings).toEqual([]);
      expect(typeof settings[0].competencyRequirementRevision).toBe("number");
    });
  });

  it("retains case/accent-insensitive unique names but byte-distinct canonical REQs and email keys", async () => {
    await inFixture(async (client) => {
      await rejects(
        client,
        `insert into org_units (name) values ('ENGINEERING')`,
        "23505",
        "org_units_name_unique"
      );
      await rejects(
        client,
        `insert into org_units (name) values ('Éngineering')`,
        "23505",
        "org_units_name_unique"
      );
      await rejects(
        client,
        `insert into employees (id, "orgUnitId", namecode, "firstName", "lastName") values (3, 1, 'ACTOR', 'X', 'Y')`,
        "23505",
        "employees_namecode_unique"
      );
      await client.query(
        `insert into rars (id, "orgUnitId", link, req, "roleId", quantity, "locationId", "statusId", "createdByEmployeeId") values (2, 1, '', 'req-e', 1, 1, 1, 1, 1), (3, 1, '', 'reqé', 1, 1, 1, 1, 1), (4, 1, '', null, 1, 1, 1, 1, 1)`
      );
      await rejects(
        client,
        `update rars set req = 'req-é' where id = 2`,
        "23505",
        "rars_req_unique"
      );
      for (const value of [
        "",
        "REQ-é",
        " req-é",
        "\t\nreq-é",
        "\u00a0req-é",
        "\u0085req-é",
        "\uFEFFreq-é",
      ]) {
        await rejects(
          client,
          `update rars set req = '${value}' where id = 2`,
          "23514",
          "rars_req_canonical"
        );
      }
      await client.query(`insert into email_settings (setting_key, value, version, updated_by_employee_id, updated_at) values ('event:A', '{}', 1, 1, now()), ('event:a', '{}', 1, 1, now());
        insert into email_setting_audit (setting_key, version, actor_employee_id, before_value, after_value, created_at) values ('event:A', 1, 1, '{}', '{}', now()), ('event:a', 1, 1, '{}', '{}', now());
        insert into email_outbox (event_type, recipient_id, event_key, window_key, tasks, available_at, message_id, created_at, updated_at) values
        ('Event', 1, 'Key', 'Window', '[]', now(), 'one', now(), now()),
        ('event', 1, 'Key', 'Window', '[]', now(), 'two', now(), now()),
        ('Event', 1, 'key', 'Window', '[]', now(), 'three', now(), now()),
        ('Event', 1, 'Key', 'window', '[]', now(), 'four', now(), now());`);
      await rejects(
        client,
        `insert into email_outbox (event_type, recipient_id, event_key, window_key, tasks, available_at, message_id, created_at, updated_at) values ('Event', 1, 'Key', 'Window', '[]', now(), 'retry', now(), now())`,
        "23505",
        "email_outbox_dedupe"
      );
      expect((await client.query("select count(*)::int as n from email_outbox")).rows[0].n).toBe(4);
    });
  });

  it("enforces every retained scalar and JSON-array CHECK with valid FK parents", async () => {
    await inFixture(async (client) => {
      const cases: Array<[string, string]> = [
        [
          "installation_control_singleton",
          `insert into installation_control (id, "installationId", "baselineHash", "baselineWhen", phase) values (2, 'fixture', 'hash', 1, 'ready')`,
        ],
        ["organisation_control_singleton", `insert into organisation_control (id) values (2)`],
        [
          "availability_valid_range",
          `insert into employee_availability ("employeeId", weekday, "startTime", "endTime") values (1, 0, '09:00', '10:00')`,
        ],
        [
          "team_history_valid_interval",
          `insert into employee_team_history ("employeeId", "startedAt", "endedAt", "createdByEmployeeId") values (2, '2026-02-01Z', '2026-01-01Z', 1)`,
        ],
        [
          "role_history_valid_interval",
          `insert into employee_role_history ("employeeId", "startedAt", "endedAt", "createdByEmployeeId") values (2, '2026-02-01Z', '2026-01-01Z', 1)`,
        ],
        ["rars_positive_quantity", `update rars set quantity = 0 where id = 1`],
        [
          "types_positive_duration",
          `update interview_types set "durationMinutes" = 0 where id = 1`,
        ],
        [
          "requirements_positive_count",
          `insert into interview_panel_requirements ("interviewTypeId", "roleId", "minCount") values (1, 1, 0)`,
        ],
        ["questions_valid_weight", `update interview_questions set weight = 6 where id = 1`],
        [
          "answers_valid_rating",
          `insert into interview_question_answers ("panelMemberId", "questionId", notes, rating) values (1, 1, '', 6)`,
        ],
        [
          "answers_valid_rating",
          `insert into interview_question_answers ("panelMemberId", "questionId", notes, rating, skipped) values (1, 1, '', 1, true)`,
        ],
        [
          "interviews_positive_duration",
          `update interviews set "durationMinutes" = 0 where id = 1`,
        ],
        [
          "interview_chat_nonempty",
          `insert into interview_chat_messages ("interviewId", "employeeId", "clientMessageId", body) values (1, 1, 'uuid', ' ')`,
        ],
        [
          "interview_review_override_reason",
          `insert into interview_review_overrides ("interviewId", "employeeId", reason, "bypassedPanelMemberIds") values (1, 1, ' ', '[1]')`,
        ],
        [
          "interview_review_override_members",
          `insert into interview_review_overrides ("interviewId", "employeeId", reason, "bypassedPanelMemberIds") values (1, 1, 'Override', '[]')`,
        ],
        [
          "interview_review_override_members",
          `insert into interview_review_overrides ("interviewId", "employeeId", reason, "bypassedPanelMemberIds") values (1, 1, 'Override', '{}')`,
        ],
        [
          "historical_self_array",
          `update historical_competency_assessments set "selfAnswers" = '{}' where id = 1`,
        ],
        [
          "historical_assessor_array",
          `update historical_competency_assessments set "assessorAnswers" = '{}' where id = 1`,
        ],
        [
          "historical_source_array",
          `update historical_competency_assessments set "sourceRows" = '{}' where id = 1`,
        ],
        [
          "awards_exact_source",
          `insert into employee_competency_awards ("employeeId", "competencyId", "awardedAt", "awardedByEmployeeId", "createdByEmployeeId") values (2, 1, now(), 1, 1)`,
        ],
        [
          "awards_exact_source",
          `insert into employee_competency_awards ("employeeId", "competencyId", "reviewId", "historicalAssessmentId", "awardedAt", "awardedByEmployeeId", "createdByEmployeeId") values (2, 1, 1, 1, now(), 1, 1)`,
        ],
      ];
      for (const [constraint, statement] of cases)
        await rejects(client, statement, "23514", constraint);
    });
  });

  it("physically rejects cross-owner composite relationships and restrictive deletes", async () => {
    await inFixture(async (client) => {
      const cases = [
        `update employees set "teamId" = 2 where id = 2`,
        `update competency_reviews set "frameworkVersionId" = 2 where id = 1`,
        `update historical_competency_assessments set "frameworkVersionId" = 2 where id = 1`,
        `insert into employee_competency_awards ("employeeId", "competencyId", "reviewId", "awardedAt", "awardedByEmployeeId", "createdByEmployeeId") values (1, 1, 1, now(), 1, 1)`,
        `insert into employee_competency_awards ("employeeId", "competencyId", "historicalAssessmentId", "awardedAt", "awardedByEmployeeId", "createdByEmployeeId") values (1, 1, 1, now(), 1, 1)`,
        `insert into capability_development_actions ("employeeId", "careerTargetId", "proposedByEmployeeId", title, description, "createdByEmployeeId") values (1, 1, 1, 'Action', '', 1)`,
        `insert into capability_development_actions ("employeeId", "reviewId", "proposedByEmployeeId", title, description, "createdByEmployeeId") values (1, 1, 1, 'Action', '', 1)`,
      ];
      for (const statement of cases) await rejects(client, statement, "23503");
      for (const statement of [
        `delete from employees where id = 1`,
        `delete from rooms where id = 1`,
        `delete from applicants where id = 1`,
      ])
        await rejects(client, statement, ["23503", "23001"]);
    });
  });

  it("recomputes all seven conditional unique keys and permits only closed historical duplicates", async () => {
    await inFixture(async (client) => {
      for (const [table, field, unique] of [
        ["employee_team_history", "teamId", "team_history_open_unique"],
        ["employee_role_history", "roleId", "role_history_open_unique"],
      ]) {
        await client.query(
          `insert into "${table}" (id, "employeeId", "${field}", "startedAt", "createdByEmployeeId") values (1, 2, 1, now(), 1)`
        );
        await rejects(
          client,
          `insert into "${table}" ("employeeId", "startedAt", "createdByEmployeeId") values (2, now(), 1)`,
          "23505",
          unique
        );
        await client.query(
          `update "${table}" set "endedAt" = "startedAt" where id = 1; insert into "${table}" ("employeeId", "startedAt", "endedAt", "createdByEmployeeId") values (2, now(), now(), 1), (2, now(), now(), 1); insert into "${table}" ("employeeId", "startedAt", "createdByEmployeeId") values (2, now(), 1)`
        );
      }
      await client.query(
        `insert into competency_framework_versions (id, "competencyId", revision, snapshot, "createdByEmployeeId") values (3, 1, 2, '{}', 1)`
      );
      await rejects(
        client,
        `insert into competency_framework_versions ("competencyId", revision, snapshot, "createdByEmployeeId") values (1, 3, '{}', 1)`,
        "23505",
        "frameworks_draft_unique"
      );
      await client.query(
        `update competency_framework_versions set state = 'published' where id = 3; insert into competency_framework_versions ("competencyId", revision, snapshot, "createdByEmployeeId") values (1, 3, '{}', 1)`
      );
      await client.query(
        `insert into competency_reviews (id, "employeeId", "competencyId", "frameworkVersionId", "createdByEmployeeId") values (2, 2, 1, 1, 1)`
      );
      await rejects(
        client,
        `insert into competency_reviews ("employeeId", "competencyId", "frameworkVersionId", "createdByEmployeeId") values (2, 1, 1, 1)`,
        "23505",
        "reviews_open_unique"
      );
      await client.query(
        `update competency_reviews set state = 'rejected' where id = 2; insert into competency_reviews ("employeeId", "competencyId", "frameworkVersionId", "createdByEmployeeId") values (2, 1, 1, 1)`
      );
      await client.query(
        `insert into competency_assessments (id, "reviewId", phase, "authorEmployeeId", attempt, "createdByEmployeeId") values (1, 1, 'self', 2, 1, 1)`
      );
      expect(
        (await client.query("select answers from competency_assessments where id = 1")).rows[0]
          .answers
      ).toEqual([]);
      await rejects(
        client,
        `insert into competency_assessments ("reviewId", phase, "authorEmployeeId", attempt, "createdByEmployeeId") values (1, 'self', 2, 2, 1)`,
        "23505",
        "assessments_current_unique"
      );
      await client.query(
        `update competency_assessments set "supersededAt" = now() where id = 1; insert into competency_assessments ("reviewId", phase, "authorEmployeeId", attempt, "createdByEmployeeId") values (1, 'self', 2, 2, 1)`
      );
      await client.query(
        `insert into employee_competency_awards (id, "employeeId", "competencyId", "reviewId", "awardedAt", "awardedByEmployeeId", "createdByEmployeeId") values (1, 2, 1, 1, now(), 1, 1)`
      );
      await rejects(
        client,
        `insert into employee_competency_awards ("employeeId", "competencyId", "historicalAssessmentId", "awardedAt", "awardedByEmployeeId", "createdByEmployeeId") values (2, 1, 1, now(), 1, 1)`,
        "23505",
        "awards_active_unique"
      );
      await client.query(
        `update employee_competency_awards set "revokedAt" = now() where id = 1; insert into employee_competency_awards ("employeeId", "competencyId", "historicalAssessmentId", "awardedAt", "awardedByEmployeeId", "createdByEmployeeId") values (2, 1, 1, now(), 1, 1)`
      );
      await client.query(
        `insert into capability_mobility_interests (id, "employeeId", "roleId", message, "createdByEmployeeId") values (1, 2, 1, 'Interest', 2)`
      );
      await rejects(
        client,
        `insert into capability_mobility_interests ("employeeId", "roleId", message, "createdByEmployeeId") values (2, 1, 'Again', 2)`,
        "23505",
        "mobility_active_unique"
      );
      await client.query(
        `update capability_mobility_interests set state = 'closed' where id = 1; insert into capability_mobility_interests ("employeeId", "roleId", message, "createdByEmployeeId") values (2, 1, 'Again', 2)`
      );
    });
  });
});
