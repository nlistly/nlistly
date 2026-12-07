import { describe, expect, it } from "vitest";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createInstallationStore, installationSchemaMetadata } from "../store.js";
import { createPostgresqlFixture } from "../../__tests__/fixtures/postgresqlFixture.js";
import { Pool, type PoolClient, type QueryConfig, type QueryResult } from "pg";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { setTimeout as delay } from "node:timers/promises";

const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
function intercept(
  pool: Pool,
  action: (
    client: PoolClient,
    query: QueryConfig,
    execute: () => Promise<QueryResult>
  ) => Promise<QueryResult>
): Pool {
  return new Proxy(pool, {
    get(target, property) {
      if (property === "connect")
        return async () => {
          const client = await target.connect();
          return new Proxy(client, {
            get(connection, method) {
              if (method === "query")
                return (query: QueryConfig) =>
                  action(connection, query, () => connection.query(query));
              const value: unknown = Reflect.get(connection, method);
              return typeof value === "function" ? value.bind(connection) : value;
            },
          });
        };
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
describe.skipIf(!explicit)("fresh installation on explicitly owned PostgreSQL 18", () => {
  it("applies additive feedback migrations before a fresh installation becomes ready", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    try {
      const store = createInstallationStore(fixture.pool);
      await store.initialize({
        organisationName: "Feedback Synthetic",
        timeZone: "UTC",
        confirmSchema: fixture.database,
      });
      expect(
        (await fixture.pool.query("SELECT to_regclass('public.user_feedback')::text AS table_name"))
          .rows
      ).toEqual([{ table_name: "user_feedback" }]);
      await store.complete({
        username: "Canonical",
        firstName: "Synthetic",
        lastName: "Administrator",
      });
      expect(await store.status()).toEqual({ state: "ready" });
    } finally {
      await fixture.close();
    }
  }, 30000);
  it("applies a pending forward migration when resuming administrator setup", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    const temporary = await mkdtemp(join(tmpdir(), "nlistly-pg-old-setup-"));
    try {
      const assetsDirectory = join(temporary, "installation"),
        migrationDirectory = join(temporary, "drizzle-postgresql");
      await cp(fileURLToPath(new URL("../../../installation/", import.meta.url)), assetsDirectory, {
        recursive: true,
      });
      await cp(
        fileURLToPath(new URL("../../../drizzle-postgresql/", import.meta.url)),
        migrationDirectory,
        { recursive: true }
      );
      const journalPath = join(migrationDirectory, "meta/_journal.json");
      const journal = JSON.parse(await readFile(journalPath, "utf8"));
      await createInstallationStore(fixture.pool, { assetsDirectory }).initialize({
        organisationName: "Synthetic Setup",
        timeZone: "UTC",
        confirmSchema: fixture.database,
      });
      expect(
        (await fixture.pool.query("SELECT to_regclass('public.resumed_setup') AS relation")).rows
      ).toEqual([{ relation: null }]);
      const tag = "0001_resumed_setup";
      const last = journal.entries.at(-1);
      journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1, tag });
      await writeFile(
        join(migrationDirectory, `${tag}.sql`),
        "CREATE TABLE public.resumed_setup (id integer PRIMARY KEY);"
      );
      await writeFile(journalPath, JSON.stringify(journal));
      const current = createInstallationStore(fixture.pool, { assetsDirectory });
      await current.complete({
        username: "Canonical",
        firstName: "Synthetic",
        lastName: "Administrator",
      });
      expect(
        (await fixture.pool.query("SELECT to_regclass('public.resumed_setup')::text AS relation"))
          .rows
      ).toEqual([{ relation: "resumed_setup" }]);
      expect(await current.status()).toEqual({ state: "ready" });
    } finally {
      await rm(temporary, { recursive: true, force: true });
      await fixture.close();
    }
  }, 30000);
  it("rolls back the employee, real failing audit trigger and completion marker as one transaction", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    try {
      const store = createInstallationStore(fixture.pool);
      await store.initialize({
        organisationName: "Audit Synthetic",
        timeZone: "UTC",
        confirmSchema: fixture.database,
      });
      const before = (await fixture.pool.query("SELECT * FROM public.installation_control")).rows;
      let triggerInstalled = false,
        auditRejected = false;
      const wrapped = intercept(fixture.pool, async (client, query, execute) => {
        if (query.text.startsWith("INSERT INTO public.employees")) {
          await client.query(`CREATE FUNCTION public.fail_install_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic-audit-failure'; END $$;
            CREATE TRIGGER fail_install_audit BEFORE INSERT ON public.audit_events FOR EACH ROW EXECUTE FUNCTION public.fail_install_audit()`);
          triggerInstalled = true;
        }
        try {
          return await execute();
        } catch (error) {
          if (
            query.text.includes("INSERT INTO public.audit_events") &&
            (error as { code?: string }).code === "P0001"
          )
            auditRejected = true;
          throw error;
        }
      });
      await expect(
        createInstallationStore(wrapped).complete({
          username: "Canonical",
          firstName: "Synthetic",
          lastName: "Administrator",
        })
      ).rejects.toMatchObject({ status: 503, message: "Database is unavailable." });
      expect(
        triggerInstalled && auditRejected,
        "the actual audit INSERT reached and failed the real PostgreSQL trigger"
      ).toBe(true);
      expect((await fixture.pool.query("SELECT * FROM public.installation_control")).rows).toEqual(
        before
      );
      expect((await fixture.pool.query("SELECT * FROM public.employees")).rows).toEqual([]);
      expect((await fixture.pool.query("SELECT * FROM public.audit_events")).rows).toEqual([]);
      expect(
        (
          await fixture.pool.query(
            "SELECT to_regprocedure('public.fail_install_audit()') AS function"
          )
        ).rows
      ).toEqual([{ function: null }]);
      expect(await createInstallationStore(fixture.pool).status()).toEqual({
        state: "setup",
        stage: "administrator",
      });
      await store.complete({
        username: "Canonical",
        firstName: "Synthetic",
        lastName: "Administrator",
      });
      expect(await store.status()).toEqual({ state: "ready" });
    } finally {
      await fixture.close();
    }
  }, 30_000);
  it("rolls back interrupted PostgreSQL DDL and safely restarts from a genuinely empty database", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    try {
      let interrupted = false;
      const wrapped = intercept(fixture.pool, async (_client, query, execute) => {
        const result = await execute();
        if (!interrupted && query.text.startsWith('CREATE TABLE "applicants"')) {
          interrupted = true;
          throw new Error("Synthetic lost DDL acknowledgement");
        }
        return result;
      });
      const input = {
        organisationName: "Restart Synthetic",
        timeZone: "UTC",
        confirmSchema: fixture.database,
      };
      await expect(createInstallationStore(wrapped).initialize(input)).rejects.toMatchObject({
        code: "database_unavailable",
      });
      expect(interrupted).toBe(true);
      const restarted = createInstallationStore(fixture.pool);
      expect(await restarted.status()).toEqual({ state: "setup", stage: "database" });
      expect(
        (
          await fixture.pool.query(
            "SELECT relname FROM pg_catalog.pg_class WHERE relnamespace='public'::regnamespace"
          )
        ).rows
      ).toEqual([]);
      await restarted.initialize(input);
      expect(await createInstallationStore(fixture.pool).status()).toEqual({
        state: "setup",
        stage: "administrator",
      });
    } finally {
      await fixture.close();
    }
  }, 30_000);
  it.each(["initialize", "complete"] as const)(
    "recovers durable %s after a lost COMMIT acknowledgement without replaying committed work",
    async (phase) => {
      const fixture = await createPostgresqlFixture(explicit!);
      try {
        const input = {
          organisationName: "Acknowledgement Synthetic",
          timeZone: "UTC",
          confirmSchema: fixture.database,
        };
        const admin = { username: "Canonical", firstName: "Synthetic", lastName: "Administrator" };
        if (phase === "complete") await createInstallationStore(fixture.pool).initialize(input);
        let interrupted = false;
        const wrapped = intercept(fixture.pool, async (_client, query, execute) => {
          const result = await execute();
          if (!interrupted && query.text === "COMMIT") {
            interrupted = true;
            throw new Error("Synthetic lost COMMIT acknowledgement");
          }
          return result;
        });
        const store = createInstallationStore(wrapped);
        await expect(
          phase === "initialize" ? store.initialize(input) : store.complete(admin)
        ).rejects.toMatchObject({ code: "database_unavailable" });
        expect(interrupted).toBe(true);
        const restarted = createInstallationStore(fixture.pool);
        expect(await restarted.status()).toEqual(
          phase === "initialize" ? { state: "setup", stage: "administrator" } : { state: "ready" }
        );
        if (phase === "initialize")
          await expect(restarted.initialize(input)).rejects.toMatchObject({ status: 409 });
        else {
          await expect(restarted.complete(admin)).rejects.toMatchObject({
            code: "installation_closed",
          });
          expect(
            (await fixture.pool.query("SELECT count(*)::int AS count FROM public.audit_events"))
              .rows
          ).toEqual([{ count: 1 }]);
          expect(
            (await fixture.pool.query("SELECT count(*)::int AS count FROM public.employees")).rows
          ).toEqual([{ count: 1 }]);
        }
      } finally {
        await fixture.close();
      }
    },
    30_000
  );
  it("executes only genuine newer PostgreSQL migrations transactionally and rolls back failed forward DDL", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    const temporary = await mkdtemp(join(tmpdir(), "nlistly-pg-forward-"));
    try {
      const store = createInstallationStore(fixture.pool);
      await store.initialize({
        organisationName: "Forward Synthetic",
        timeZone: "UTC",
        confirmSchema: fixture.database,
      });
      await store.complete({
        username: "Canonical",
        firstName: "Synthetic",
        lastName: "Administrator",
      });
      const employee = (await fixture.pool.query("SELECT * FROM public.employees")).rows;
      const ledger = (
        await fixture.pool.query("SELECT * FROM public.__drizzle_migrations ORDER BY id")
      ).rows;
      const assetsDirectory = join(temporary, "installation"),
        migrationDirectory = join(temporary, "drizzle-postgresql");
      await cp(fileURLToPath(new URL("../../../installation/", import.meta.url)), assetsDirectory, {
        recursive: true,
      });
      await cp(
        fileURLToPath(new URL("../../../drizzle-postgresql/", import.meta.url)),
        migrationDirectory,
        { recursive: true }
      );
      const journalPath = join(migrationDirectory, "meta/_journal.json");
      const journal = JSON.parse(await readFile(journalPath, "utf8"));
      journal.entries.push({
        idx: journal.entries.length,
        version: "7",
        when: journal.entries.at(-1).when + 1,
        tag: "9000_owned_forward",
        breakpoints: true,
      });
      await writeFile(journalPath, JSON.stringify(journal));
      await writeFile(
        join(migrationDirectory, "9000_owned_forward.sql"),
        "CREATE TABLE public.owned_forward (id integer PRIMARY KEY);\n--> statement-breakpoint\nINSERT INTO public.owned_forward VALUES (1);\n"
      );
      const upgraded = createInstallationStore(fixture.pool, { assetsDirectory });
      await upgraded.upgradeExisting();
      expect(await upgraded.status()).toEqual({ state: "ready" });
      expect((await fixture.pool.query("SELECT * FROM public.owned_forward")).rows).toEqual([
        { id: 1 },
      ]);
      expect((await fixture.pool.query("SELECT * FROM public.employees")).rows).toEqual(employee);
      const updated = (
        await fixture.pool.query("SELECT * FROM public.__drizzle_migrations ORDER BY id")
      ).rows;
      expect(updated.slice(0, -1)).toEqual(ledger);
      expect(updated).toHaveLength(ledger.length + 1);
      await upgraded.upgradeExisting();
      expect(
        (await fixture.pool.query("SELECT * FROM public.__drizzle_migrations ORDER BY id")).rows
      ).toEqual(updated);
      journal.entries.push({
        idx: journal.entries.length,
        version: "7",
        when: journal.entries.at(-1).when + 1,
        tag: "9001_owned_failure",
        breakpoints: true,
      });
      await writeFile(journalPath, JSON.stringify(journal));
      await writeFile(
        join(migrationDirectory, "9001_owned_failure.sql"),
        "CREATE TABLE public.owned_rolled_back (id integer);\n--> statement-breakpoint\nSELECT 1/0;\n"
      );
      const failed = createInstallationStore(fixture.pool, { assetsDirectory });
      await expect(failed.upgradeExisting()).rejects.toMatchObject({ code: "migration_recovery" });
      expect(
        (await fixture.pool.query("SELECT to_regclass('public.owned_rolled_back') AS relation"))
          .rows
      ).toEqual([{ relation: null }]);
      expect(
        (await fixture.pool.query("SELECT * FROM public.__drizzle_migrations ORDER BY id")).rows
      ).toEqual(updated);
      expect((await fixture.pool.query("SELECT * FROM public.employees")).rows).toEqual(employee);
      expect(await failed.status()).toEqual({ state: "ready" });
    } finally {
      await rm(temporary, { recursive: true, force: true });
      await fixture.close();
    }
  }, 30_000);
  it("serializes independent PostgreSQL pools and durably provisions exactly one first administrator and audit event", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    const second = new Pool({ connectionString: fixture.url.toString(), max: 2 });
    try {
      const store = createInstallationStore(fixture.pool);
      await store.initialize({
        organisationName: "Concurrent Synthetic",
        timeZone: "UTC",
        confirmSchema: fixture.database,
      });
      const holder = await fixture.pool.connect();
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        `nlistly:installation:${fixture.database}`,
      ]);
      const pending = Promise.allSettled([
        store.complete({
          username: "CanonicalOne",
          firstName: "First",
          lastName: "Synthetic",
          email: "first@example.invalid",
        }),
        createInstallationStore(second).complete({
          username: "CanonicalTwo",
          firstName: "Second",
          lastName: "Synthetic",
        }),
      ]);
      try {
        let waiting = 0;
        for (let retry = 0; retry < 100; retry++) {
          waiting = (
            await fixture.pool.query(
              "SELECT count(*)::int AS count FROM pg_catalog.pg_locks WHERE locktype='advisory' AND NOT granted AND database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())"
            )
          ).rows[0]!.count;
          if (waiting === 2) break;
          await delay(20);
        }
        expect(waiting, "two real PostgreSQL independently pooled advisory-lock waiters").toBe(2);
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
      const results = await pending;
      expect(
        results.filter((result) => result.status === "fulfilled"),
        JSON.stringify(results)
      ).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toEqual([
        expect.objectContaining({
          reason: expect.objectContaining({ code: "installation_closed" }),
        }),
      ]);
      const employees = (
        await fixture.pool.query(
          'SELECT id::int AS id,namecode,"securityRole","orgUnitId"::int AS "orgUnitId",disabled FROM public.employees'
        )
      ).rows;
      expect(employees).toEqual([
        expect.objectContaining({
          id: expect.any(Number),
          namecode: expect.stringMatching(/^Canonical(?:One|Two)$/u),
          securityRole: "admin",
          orgUnitId: 1,
          disabled: false,
        }),
      ]);
      expect(
        (
          await fixture.pool.query(
            'SELECT "entityType","entityId"::int AS "entityId",action,"changedByEmployeeId"::int AS "changedByEmployeeId",details FROM public.audit_events'
          )
        ).rows
      ).toEqual([
        {
          entityType: "installation",
          entityId: 1,
          action: "complete",
          changedByEmployeeId: employees[0]!.id,
          details: { firstAdminEmployeeId: employees[0]!.id },
        },
      ]);
      expect(await createInstallationStore(second).status()).toEqual({ state: "ready" });
      await fixture.pool.query('UPDATE public.employees SET disabled=true,"securityRole"=NULL');
      expect(await createInstallationStore(fixture.pool).status()).toEqual({ state: "ready" });
      await expect(
        store.complete({ username: "Later", firstName: "Not", lastName: "Promoted" })
      ).rejects.toMatchObject({ code: "installation_closed" });
    } finally {
      await second.end();
      await fixture.close();
    }
  }, 30_000);
  it("atomically installs the real baseline, seeds only system records and resumes administrator setup after restart", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    try {
      const store = createInstallationStore(fixture.pool);
      expect(await store.status()).toEqual({ state: "setup", stage: "database" });
      await store.initialize({
        organisationName: "Synthetic Organisation",
        timeZone: "Australia/Adelaide",
        confirmSchema: fixture.database,
      });
      expect(await createInstallationStore(fixture.pool).status()).toEqual({
        state: "setup",
        stage: "administrator",
      });
      expect((await fixture.pool.query("SELECT id FROM graduate_templates")).rows).toEqual([]);
      expect(
        (await fixture.pool.query("SELECT count(*)::int AS n FROM __drizzle_migrations")).rows
      ).toEqual([{ n: 6 }]);
      const manifest = JSON.parse(
        await readFile(new URL("../../../installation/manifest.json", import.meta.url), "utf8")
      );
      const client = await fixture.pool.connect();
      try {
        const metadata = await installationSchemaMetadata(client, fixture.database);
        type Metadata = Record<string, unknown>[][];
        const expected = structuredClone(manifest.expectedMetadata) as Metadata;
        for (const feature of ["offer", "induction"]) {
          const compatibility = JSON.parse(
            await readFile(
              new URL(
                `../../../installation/${feature}-schema-compatibility.json`,
                import.meta.url
              ),
              "utf8"
            )
          ) as { migrations: { before: Metadata; after: Metadata }[] };
          for (const change of compatibility.migrations) {
            for (const [index, group] of change.before.entries()) {
              for (const [offset, before] of group.entries()) {
                const position = expected[index]!.findIndex(
                  (row) => JSON.stringify(row) === JSON.stringify(before)
                );
                expect(position).toBeGreaterThanOrEqual(0);
                expected[index]![position] = change.after[index]![offset]!;
              }
            }
          }
        }
        const addedRelations = [
          "graduate_rars",
          "graduate_reviews",
          "graduate_rotations",
          "graduate_rotations_id_seq",
          "graduate_templates",
          "graduate_templates_id_seq",
          "graduates",
          "graduates_id_seq",
          "induction_categories",
          "induction_categories_id_seq",
          "induction_category_versions",
          "induction_cohorts",
          "induction_cohorts_id_seq",
          "induction_email_preferences",
          "induction_members",
          "induction_members_id_seq",
          "induction_notes",
          "induction_notes_id_seq",
          "induction_push_activations",
          "induction_push_receipts",
          "induction_tasks",
          "induction_tasks_id_seq",
          "induction_template_discipline_targets",
          "induction_template_role_targets",
          "induction_template_team_targets",
          "induction_template_versions",
          "induction_templates",
          "induction_templates_id_seq",
          "offer_events",
          "offer_events_id_seq",
          "offer_reads",
        ];
        expect(
          metadata.map((group) =>
            group.filter((row) => !addedRelations.includes(String(row.TABLE_NAME)))
          )
        ).toEqual(expected);
        expect(
          metadata[0]!
            .filter((row) => addedRelations.includes(String(row.TABLE_NAME)))
            .map((row) => row.TABLE_NAME)
        ).toEqual(addedRelations);
        expect(metadata[0]!.map((row) => row.TABLE_NAME)).toEqual(
          expect.arrayContaining(["user_feedback", "push_subscriptions", "capability_skill_items"])
        );
      } finally {
        client.release();
      }
      expect(
        (await fixture.pool.query('SELECT id::int AS id,name,"parentId" FROM public.org_units'))
          .rows
      ).toEqual([{ id: 1, name: "Synthetic Organisation", parentId: null }]);
      expect(
        (
          await fixture.pool.query(
            'SELECT "timeZone",revision::int AS revision FROM public.organisation_control'
          )
        ).rows
      ).toEqual([{ timeZone: "Australia/Adelaide", revision: 1 }]);
      const forward = readMigrationFiles({
        migrationsFolder: fileURLToPath(new URL("../../../drizzle-postgresql", import.meta.url)),
      }).filter((migration) => migration.folderMillis > manifest.coveredWhen);
      expect(
        (
          await fixture.pool.query(
            "SELECT hash,created_at FROM public.__drizzle_migrations ORDER BY created_at"
          )
        ).rows
      ).toEqual([
        { hash: manifest.baselineHash, created_at: String(manifest.coveredWhen) },
        ...forward.map((migration) => ({
          hash: migration.hash,
          created_at: String(migration.folderMillis),
        })),
      ]);
      expect(
        (await fixture.pool.query("SELECT count(*)::int AS count FROM public.workflow_states")).rows
      ).toEqual([{ count: 12 }]);
      expect(
        (await fixture.pool.query("SELECT name FROM public.interview_types ORDER BY id")).rows
      ).toEqual([{ name: "technical" }, { name: "soft-skills" }]);
      for (const table of manifest.expectedMetadata[0].filter(
        (entry: Record<string, unknown>) => entry.TABLE_TYPE === "r"
      )) {
        if (
          [
            "installation_control",
            "__drizzle_migrations",
            "workday_import_control",
            "workflow_states",
            "interview_types",
            "org_units",
            "organisation_control",
          ].includes(table.TABLE_NAME)
        )
          continue;
        expect(
          (
            await fixture.pool.query(
              `SELECT count(*)::int AS count FROM public."${table.TABLE_NAME}"`
            )
          ).rows,
          table.TABLE_NAME
        ).toEqual([{ count: 0 }]);
      }
      await expect(
        store.initialize({
          organisationName: "Other",
          timeZone: "UTC",
          confirmSchema: fixture.database,
        })
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      await fixture.close();
    }
  }, 30_000);
});
